import { createHash, timingSafeEqual } from "node:crypto";
import { put } from "@vercel/blob";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const maxDuration = 30;
const claimPath = "sms/onway-owner-test/v1.claim";
const recipient = "551514547";
const message = "https://g.page/r/CYFWHWwPTpnHEAE/review გთხოვთ, შეაფასოთ ჩვენი მომსახურება. მადლობა წინასწარ!";
const reply = (status, body) => NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });

export async function POST(request) {
  const key = request.headers.get("authorization")?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
  const config = process.env.ONWAY_OWNER_TEST_GATE?.match(/^([0-9a-f]{64}):(\d{13})$/);
  if (!key || !config || Date.now() >= Number(config[2]) ||
      !timingSafeEqual(createHash("sha256").update(key).digest(), Buffer.from(config[1], "hex"))) {
    return reply(401, { status: "unauthorized" });
  }
  if (!process.env.SMSREKLAMA_USERNAME || !process.env.SMSREKLAMA_PASSWORD || !process.env.BLOB_READ_WRITE_TOKEN) {
    return reply(503, { status: "not-configured" });
  }
  try {
    if (await request.text() !== "") return reply(400, { status: "no-body-allowed" });
  } catch {
    return reply(400, { status: "invalid-request" });
  }
  try {
    await put(claimPath, new Date().toISOString(), { access: "private", addRandomSuffix: false, allowOverwrite: false, contentType: "text/plain" });
  } catch (err) {
    if (err?.name === "BlobAlreadyExistsError" || err?.code === "BLOB_ALREADY_EXISTS" || err?.message?.includes("already exists")) {
      return reply(409, { status: "already-attempted" });
    }
    return reply(503, { status: "claim-unavailable" });
  }
  const query = new URLSearchParams({
    username: process.env.SMSREKLAMA_USERNAME,
    password: process.env.SMSREKLAMA_PASSWORD,
    brand: process.env.SMSREKLAMA_BRAND || "1",
    numbers: recipient,
    text: message,
    unicode: "1"
  });
  let status = "uncertain";
  try {
    const response = await fetch("https://api2.smsreklama.ge/sms/send/?" + query.toString(), {
      method: "GET", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(12000)
    });
    const body = (await response.text()).trim().slice(0, 500);
    if ((!response.ok && response.status < 500) ||
        /^(error|failed|false|invalid|unauthorized|forbidden|-\d+)/i.test(body) ||
        /"success"\s*:\s*false/i.test(body)) status = "rejected";
  } catch { /* Unknown outcomes are not retried. */ }
  try {
    await put("sms/onway-owner-test/v1.result.json", JSON.stringify({ status, at: new Date().toISOString() }), {
      access: "private", addRandomSuffix: false, allowOverwrite: false, contentType: "application/json"
    });
  } catch { /* The durable claim already prevents repeat sends. */ }
  return reply(status === "rejected" ? 502 : 202, { status });
}
