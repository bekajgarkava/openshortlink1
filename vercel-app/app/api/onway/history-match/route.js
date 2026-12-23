import { createHash, timingSafeEqual } from "node:crypto";
import { get, list } from "@vercel/blob";
import { NextResponse } from "next/server";
export const runtime="nodejs";
export const maxDuration=60;
const since=Date.parse("2026-12-22T00:00:00+04:00");
const policy="gelens-delay-history-2026-12-22-v1";
const exact="მოგესალმებით, გაცნობებთ, რომ თქვენი ავეჯის დამზადება დასკვნით ეტაპზეა. შეკვეთა ჩაგბარდებათ მიმდინარე კვირის ბოლომდე. მადლობა მოთმინებისთვის და ბოდიშს გიხდით დაგვიანებისთვის.";
const norm=s=>typeof s==="string"?s.normalize("NFKC").replace(/\s+/gu," ").trim():"";
const reply=(status,body)=>NextResponse.json(body,{status,headers:{"cache-control":"no-store"}});
function auth(request){
 const k=request.headers.get("authorization")?.match(/^Bearer ([0-9a-f]{64})$/)?.[1],h=process.env.ONWAY_REVIEW_TOKEN_SHA256;
 return !!(k&&/^[0-9a-f]{64}$/.test(h||"")&&timingSafeEqual(createHash("sha256").update(k).digest(),Buffer.from(h,"hex")));
}
async function all(prefix){
 let cursor;const out=[];let pages=0;
 do{if(++pages>100)throw Error("incomplete");const r=await list({prefix,limit:1000,...(cursor?{cursor}:{})});out.push(...r.blobs);cursor=r.cursor;if(r.hasMore&&!cursor)throw Error("incomplete");}while(cursor);
 return out;
}
async function read(path){
 const f=await get(path,{access:"private",useCache:false});if(!f?.stream)throw Error("missing");return JSON.parse(await new Response(f.stream).text());
}
export async function POST(request){
 if(!auth(request))return reply(401,{status:"unauthorized"});
 let b;try{const raw=await request.text();if(raw.length>16000)return reply(413,{status:"body-limit"});b=JSON.parse(raw)}catch{return reply(400,{status:"invalid-request"})}
 if(!Array.isArray(b?.numbers)||b.numbers.length>1000||b.numbers.some(n=>typeof n!=="string"||!/^5\d{8}$/.test(n)))return reply(400,{status:"invalid-request"});
 const candidates=new Set(b.numbers),sent=new Set(),uncertain=new Set(),campaigns=new Map();
 try{
  const now=Date.now(),prefixes=["sms/results/","sms/claims/"];
  for(const prefix of prefixes){
   for(const blob of await all(prefix)){
    const at=Date.parse(blob.uploadedAt);if(!Number.isFinite(at))throw Error("date");
    if(at<since||at>now)continue;
    const m=blob.pathname.slice(prefix.length).match(/^([a-f0-9-]{36})\/(\d+)\.(?:json|txt)$/i);
    if(!m)throw Error("path");
    if(!campaigns.has(m[1]))campaigns.set(m[1],{results:new Set(),claims:new Set()});
    campaigns.get(m[1])[prefix===prefixes[0]?"results":"claims"].add(Number(m[2]));
   }
  }
  let matchingCampaigns=0,matchingCompletedBatches=0,matchingUncertainBatches=0;
  const items=[...campaigns];
  for(let i=0;i<items.length;i+=8)await Promise.all(items.slice(i,i+8).map(async([id,batch])=>{
   const c=await read("sms/campaigns/"+id+".json");
   if(typeof c.text!=="string")throw Error("format");
   if(norm(c.text)!==norm(exact))return;
   matchingCampaigns++;
   if(!Array.isArray(c.numbers)||!Number.isSafeInteger(c.batches)||c.batches!==Math.ceil(c.numbers.length/25))throw Error("format");
   for(const index of new Set([...batch.results,...batch.claims])){
    if(!Number.isSafeInteger(index)||index<0||index>=c.batches)throw Error("batch");
    const completed=batch.results.has(index);
    if(completed)matchingCompletedBatches++;else matchingUncertainBatches++;
    for(const n of c.numbers.slice(index*25,(index+1)*25)){
     if(typeof n!=="string"||!/^\+9955\d{8}$/.test(n))throw Error("number");
     const local=n.slice(4);if(candidates.has(local))(completed?sent:uncertain).add(local);
    }
   }
  }));
  for(const n of sent)uncertain.delete(n);
  return reply(200,{status:"complete",policy,since:new Date(since).toISOString(),checkedCampaigns:campaigns.size,matchingCampaigns,matchingCompletedBatches,matchingUncertainBatches,uniqueCandidates:candidates.size,matched:[...sent],uncertain:[...uncertain]});
 }catch{return reply(503,{status:"history-unavailable",policy})}
}
