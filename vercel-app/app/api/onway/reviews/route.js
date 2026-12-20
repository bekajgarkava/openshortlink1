import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { get, list, put } from "@vercel/blob";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const maxDuration = 60;
const start = 0;
const historyPolicy="all-available-review-only-shared-v2";
const owner = "551514547";
const texts = Object.freeze({
 onway:"https://g.page/r/CYFWHWwPTpnHEAE/review გთხოვთ, შეაფასოთ ჩვენი მომსახურება. მადლობა წინასწარ!",
 barbarosa:"https://g.page/r/CYFWHWwPTpnHEAE/review გთხოვთ, შეაფასოთ ოპერატორის მომსახურება. მადლობა წინასწარ!"
});
function reviewMessage(value){
 if(typeof value!=="string")throw Error("history-text");
 return /(?:^|[^\p{L}])გთხოვთ[^\p{L}\p{N}]+შეაფასოთ(?:$|[^\p{L}])/u.test(value.normalize("NFKC"));
}
const reply = (status, body) => NextResponse.json(body, {status, headers:{"cache-control":"no-store"}});
const dup = e => e?.name==="BlobAlreadyExistsError" || e?.code==="BLOB_ALREADY_EXISTS" || /already exists/i.test(e?.message||"");
const phone = s => typeof s==="string" && /^5\d{8}$/.test(s) ? s : null;
const fmt = new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Tbilisi",year:"numeric",month:"2-digit",day:"2-digit",weekday:"short",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
function local(now=new Date()){
 const p=Object.fromEntries(fmt.formatToParts(now).map(x=>[x.type,x.value]));
 const seconds=Number(p.hour)*3600+Number(p.minute)*60+Number(p.second);
 return {date:p.year+"-"+p.month+"-"+p.day,seconds,first:p.weekday==="Sun"?43200:39600};
}
function windowAllows(source,reserve=0){
 const t=local();
 return source==="barbarosa"
  ? t.date>="2026-12-20"&&t.seconds>=39600&&t.seconds+reserve<69000
  : t.seconds>=t.first&&t.seconds+reserve<=75600;
}
function auth(request){
 const k=request.headers.get("authorization")?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
 const h=process.env.ONWAY_REVIEW_TOKEN_SHA256;
 return !!(k&&/^[0-9a-f]{64}$/.test(h||"")&&timingSafeEqual(createHash("sha256").update(k).digest(),Buffer.from(h,"hex")));
}
async function all(prefix){
 let cursor;const out=[];let pages=0;
 do {if(++pages>100)throw Error("history-incomplete");const r=await list({prefix,cursor,limit:1000});out.push(...r.blobs);cursor=r.cursor;if(r.hasMore&&!cursor)throw Error("history-incomplete");}while(cursor);
 return out;
}
async function json(path){
 let o;
 try{o=await get(path,{access:"private"});}catch(e){throw Error("history-campaign-read:"+(e?.name??"unknown"));}
 if(!o||!o.stream)throw Error("history-campaign-unavailable");
 try{return JSON.parse(await new Response(o.stream).text());}catch(e){throw Error("history-campaign-json:"+(e?.name??"unknown"));}
}
async function history(candidates){
 const prefix="sms/onway-review/review-index-v3/";
 const snapshots=(await all(prefix)).map(b=>b.pathname);
 if(snapshots.some(n=>!/^\d{13}-\d{6}\.json$/.test(n.slice(prefix.length))))throw Error("history-index");
 const latest=snapshots.sort().at(-1);
 const saved=await get(latest??"sms/onway-review/review-history-index-v2.json",{access:"private",useCache:false});
 if(latest&&!saved)throw Error("history-index");
 const snap=saved?JSON.parse(await new Response(saved.stream).text()):{through:start,keys:[]};
 const now=Date.now();
 if(!Number.isFinite(snap.through)||snap.through<start||snap.through>now||!Array.isArray(snap.keys)||snap.keys.some(k=>typeof k!=="string"||!/^[a-f0-9]{64}$/.test(k)))throw Error("history-index");
 const bootstrap=snap.through===start;
 const target=bootstrap?(snap.target??now):now;
 const after=bootstrap?(snap.after??""):"";
 if(!Number.isFinite(target)||target>now||target<start||typeof after!=="string"||(after&&!/^[a-f0-9-]{36}$/i.test(after)))throw Error("history-index");
 const since=Math.max(start,snap.through-300000);
 const known=new Set(snap.keys);
 const byCampaign=new Map();
 for(const prefix of ["sms/claims/","sms/results/"]){
  for(const b of await all(prefix)){
   if(!Number.isFinite(Date.parse(b.uploadedAt)))throw Error("history-date");
   if(Date.parse(b.uploadedAt)<since||Date.parse(b.uploadedAt)>target)continue;
   const m=b.pathname.slice(prefix.length).match(/^([a-f0-9-]{36})\/(\d+)\.(?:txt|json)$/i);
   if(!m)throw Error("history-key");
   if(bootstrap&&m[1]<=after)continue;
   if(!byCampaign.has(m[1]))byCampaign.set(m[1],new Set());byCampaign.get(m[1]).add(Number(m[2]));
  }
 }
 if(!bootstrap&&byCampaign.size>500)throw Error("history-time-budget");
 const matched=new Set();
 const ordered=[...byCampaign].sort(([a],[b])=>a<b?-1:a>b?1:0);
 const partial=bootstrap&&ordered.length>140;
 const ids=partial?ordered.slice(0,140):ordered;
 for(let k=0;k<ids.length;k+=10)await Promise.all(ids.slice(k,k+10).map(async([id,batches])=>{
  const c=await json("sms/campaigns/"+id+".json");
  if(!reviewMessage(c.text))return;
  if(!Array.isArray(c.numbers)||!Number.isSafeInteger(c.batches))throw Error("history-format");
  for(const ix of batches){
   if(ix<0||ix>=c.batches||ix*25>=c.numbers.length)throw Error("history-incomplete");
   for(const n of c.numbers.slice(ix*25,(ix+1)*25)){
    if(typeof n!=="string"||!/^\+9955\d{8}$/.test(n))throw Error("history-number");
    known.add(hashPhone(n.slice(4)));
   }
  }
 }));
 if(bootstrap||now-snap.through>3600000){
  const next=partial?{through:start,target,after:ids.at(-1)[0],keys:[...known]}:{through:target,keys:[...known]};
  const seq=partial?(latest?Number(latest.slice(prefix.length+14,prefix.length+20))+1:1):0;
  const path=prefix+String(next.through).padStart(13,"0")+"-"+String(seq).padStart(6,"0")+".json";
  try{
   await put(path,JSON.stringify(next),{access:"private",addRandomSuffix:false,allowOverwrite:false,contentType:"application/json"});
  }catch(e){if(!dup(e))throw Error("history-index-write:"+(e?.name??"unknown"));}
 }
 if(bootstrap)throw Error("history-backfill");
 for(const n of candidates)if(known.has(hashPhone(n)))matched.add(n);
 return {matched,historical:known.size,campaignCount:ids.length};
}
async function blockClaims(numbers){
 const set=new Set();for(let k=0;k<numbers.length;k+=12)await Promise.all(numbers.slice(k,k+12).map(async n=>{
  if(await get(claimPath(n),{access:"private"}))set.add(n);
 }));return set;
}
function hashPhone(n){return createHmac("sha256",process.env.ONWAY_REVIEW_LEDGER_KEY).update(n).digest("hex");}
function claimPath(n){return "sms/onway-review/claims/"+hashPhone(n)+".json";}
async function send(n,source){
 if(!windowAllows(source))return "outside-window";
 const args=new URLSearchParams({username:process.env.SMSREKLAMA_USERNAME,password:process.env.SMSREKLAMA_PASSWORD,brand:process.env.SMSREKLAMA_BRAND||"1",numbers:n,text:texts[source],unicode:"1"});
 try{
  const r=await fetch("https://api2.smsreklama.ge/sms/send/?"+args,{method:"GET",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(8000)});
  const body=(await r.text()).trim().slice(0,500);
  if((!r.ok&&r.status<500)||/^(error|failed|false|invalid|unauthorized|forbidden|-\d+)/i.test(body)||/"success"\s*:\s*false/i.test(body))return "rejected";
 } catch { /* Once a request is initiated, never retry an uncertain outcome. */ }
 return "attempted";
}
export async function POST(request){
 if(!auth(request))return reply(401,{status:"unauthorized"});
 if(!process.env.BLOB_READ_WRITE_TOKEN||!process.env.ONWAY_REVIEW_LEDGER_KEY)return reply(503,{status:"not-configured"});
 let body;try{const raw=await request.text();if(raw.length>8192)return reply(413,{status:"body-limit"});body=JSON.parse(raw);}catch{return reply(400,{status:"invalid-request"});}
 const mode=body?.mode;
 const source=body?.source??"onway";
 if(!Object.hasOwn(texts,source))return reply(400,{status:"invalid-source"});
 if(mode==="send"&&body?.requireHistoryPolicy!==historyPolicy)return reply(409,{status:"history-policy-required"});
 if(!["audit","send"].includes(mode)||!Array.isArray(body?.numbers)||body.numbers.length>(mode==="send"?10:250)||body.numbers.some(x=>!phone(x)))return reply(400,{status:"invalid-request"});
 if(mode==="send"&&(!process.env.SMSREKLAMA_USERNAME||!process.env.SMSREKLAMA_PASSWORD))return reply(503,{status:"sender-not-configured"});
 if(mode==="send"&&!windowAllows(source,20))return reply(403,{status:"outside-window"});
 const candidates=new Set(body.numbers.filter(n=>n!==owner));
 try{
  const {matched,historical,campaignCount}=await history(candidates);
  const pending=[...candidates].filter(n=>!matched.has(n));
  const previous=await blockClaims(pending);
  const eligible=pending.filter(n=>!previous.has(n));
  const summary={historyPolicy,source,scopedHistoryRecords:historical,scopedCampaigns:campaignCount,uniqueCandidates:candidates.size,historySkipped:matched.size,previouslyClaimed:previous.size,eligible:eligible.length};
  if(mode==="audit")return reply(200,{status:"audit",...summary});
  const results={attempted:0,rejected:0,ownerCopiesAttempted:0,ownerCopiesRejected:0,duplicatesAtClaim:0,notStarted:0};
  for(let i=0;i<eligible.length;i+=3){
   if(!windowAllows(source,20)){results.notStarted+=eligible.length-i;break;}
   await Promise.all(eligible.slice(i,i+3).map(async n=>{
    if(!windowAllows(source,20)){results.notStarted++;return;}
    const t=local();
    try{await put(claimPath(n),JSON.stringify({at:new Date().toISOString(),date:t.date,source}),{access:"private",addRandomSuffix:false,allowOverwrite:false,contentType:"application/json"});}
    catch(e){if(dup(e)){results.duplicatesAtClaim++;return;}results.notStarted++;return;}
    const outcome=await send(n,source);
    if(outcome==="outside-window"){results.notStarted++;return;}
    results[outcome]++;
    if(source==="onway"&&outcome!=="rejected"&&(t.date==="2026-12-20"||t.date==="2026-12-21")){
     const copy=await send(owner,source);
     if(copy==="attempted")results.ownerCopiesAttempted++;
     if(copy==="rejected")results.ownerCopiesRejected++;
    }
   }));
  }
  return reply(200,{status:"completed",...summary,...results});
 }catch(error){
  const reason=new Set(["history-incomplete","history-backfill","history-campaign-unavailable","history-text","history-index","history-date","history-key","history-time-budget","history-format","history-number","history-index-missing-etag"]).has(error?.message)
   ? error.message : /^history-(?:campaign-read|campaign-json|index-write):[A-Za-z]{1,60}$/.test(error?.message??"") ? error.message : "storage-read-or-write-failed";
  return reply(503,{status:"history-or-ledger-unavailable",...(mode==="audit"?{reason}:{})});
 }
}
