import {createHash,timingSafeEqual} from "node:crypto";
import {get,put} from "@vercel/blob";
import {NextResponse} from "next/server";
export const runtime="nodejs";
export const maxDuration=60;
const id="c78357de-3962-43d1-ba40-89b22fb2e15f", expected="9a6fd852be3bf107713018a22e762a2c1369e1e0f896394635b1b608856250b2", count=286, size=25, batches=Math.ceil(count/size);
const text="მოგესალმებით, გაცნობებთ, რომ თქვენი ავეჯის დამზადება დასკვნით ეტაპზეა. შეკვეთა ჩაგბარდებათ მიმდინარე წლის ბოლომდე. მადლობა მოთმინებისთვის და ბოდიშს გიხდით დაგვიანებისთვის.";
const start=Date.parse("2026-12-23T11:00:00+04:00"),end=Date.parse("2026-12-23T21:00:00+04:00");
const windowOpen=()=>Date.now()>=start && Date.now()+60000<end;
const reply=(status,body)=>NextResponse.json(body,{status,headers:{"cache-control":"no-store"}});
const path="sms/campaigns/"+id+".json";
const claim=i=>"sms/claims/"+id+"/"+i+".txt", receipt=i=>"sms/results/"+id+"/"+i+".json";
const duplicate=e=>e?.name==="BlobAlreadyExistsError"||e?.code==="BLOB_ALREADY_EXISTS"||/already exists/i.test(e?.message||"");
function auth(request){
 const k=request.headers.get("authorization")?.match(/^Bearer ([0-9a-f]{64})$/)?.[1],h=process.env.ONWAY_REVIEW_TOKEN_SHA256;
 return !!(k&&/^[0-9a-f]{64}$/.test(h||"")&&timingSafeEqual(createHash("sha256").update(k).digest(),Buffer.from(h,"hex")));
}
function valid(n){return Array.isArray(n)&&n.length===count&&new Set(n).size===count&&n.every(v=>typeof v==="string"&&/^5\d{8}$/.test(v)&&v!=="551514547"&&v!=="555555555")&&createHash("sha256").update([...n].sort().join(",")).digest("hex")===expected;}
async function read(path){const f=await get(path,{access:"private",useCache:false});return f?JSON.parse(await new Response(f.stream).text()):null;}
async function write(path,data){await put(path,JSON.stringify(data),{access:"private",addRandomSuffix:false,allowOverwrite:false,contentType:"application/json"});}
function validCampaign(c){return c?.id===id&&c.text===text&&c.unicode===1&&c.recipientCount===count&&c.batches===batches&&Array.isArray(c.numbers)&&c.numbers.every(n=>typeof n==="string"&&/^\+9955\d{8}$/.test(n))&&valid(c.numbers.map(n=>n.slice(4)));}
async function sendOne(n){
 const q=new URLSearchParams({username:process.env.SMSREKLAMA_USERNAME,password:process.env.SMSREKLAMA_PASSWORD,brand:process.env.SMSREKLAMA_BRAND||"1",numbers:n.slice(4),text,unicode:"1"});
 try{
  const r=await fetch("https://api2.smsreklama.ge/sms/send/?"+q,{method:"GET",cache:"no-store",redirect:"error",signal:AbortSignal.timeout(8000)});
  const body=(await r.text()).slice(0,500).trim();
  if((!r.ok&&r.status<500)||/^(error|failed|false|invalid|unauthorized|forbidden|\-\d+)/i.test(body)||/"success"\s*:\s*false/i.test(body))return "rejected";
  return "uncertain";
 }catch{return "uncertain";}
}
export async function POST(request){
 if(!auth(request))return reply(401,{status:"unauthorized"});
 let b;try{const s=await request.text();if(s.length>20000)return reply(413,{status:"body-limit"});b=JSON.parse(s)}catch{return reply(400,{status:"invalid"});}
 try{
  if(b.mode==="prepare"){
   if(!windowOpen()||!valid(b.numbers))return reply(400,{status:"invalid-or-expired"});
   let c=await read(path);
   if(!c){const numbers=[...b.numbers].sort().map(n=>"+995"+n);
    c={id,createdAt:new Date().toISOString(),text,unicode:1,numbers,recipientCount:count,batches,duplicates:0};
    try{await write(path,c);}catch(e){if(!duplicate(e))throw e;c=await read(path);}
   }
   if(!validCampaign(c))return reply(409,{status:"invalid-campaign"});
   return reply(200,{status:"prepared",id,count,batches});
  }
  const c=await read(path);
  if(!validCampaign(c))return reply(409,{status:"invalid-campaign"});
  if(b.mode==="status"){
   const results=[];
   for(let i=0;i<batches;i++){const r=await read(receipt(i));if(r)results.push(r);else if(await get(claim(i),{access:"private",useCache:false}))results.push({batchIndex:i,status:"claimed-without-receipt"});}
   return reply(200,{status:"status",id,count,batches,results});
  }
  if(b.mode!=="send"||!Number.isInteger(b.batchIndex)||b.batchIndex<0||b.batchIndex>=batches)return reply(400,{status:"invalid"});
  const i=b.batchIndex;
  if(await read(receipt(i)))return reply(409,{status:"already-processed",batchIndex:i});
  if(!windowOpen()||!process.env.SMSREKLAMA_USERNAME||!process.env.SMSREKLAMA_PASSWORD)return reply(403,{status:"not-ready"});
  try{await put(claim(i),new Date().toISOString(),{access:"private",addRandomSuffix:false,allowOverwrite:false,contentType:"text/plain"});}
  catch(e){if(duplicate(e))return reply(409,{status:"already-claimed",batchIndex:i});throw e;}
  const numbers=c.numbers.slice(i*size,(i+1)*size),outcomes=Array(numbers.length);
  let next=0;
  async function worker(){while(next<numbers.length){const j=next++;outcomes[j]=await sendOne(numbers[j]);}}
  await Promise.all(Array.from({length:Math.min(5,numbers.length)},()=>worker()));
  const record={batchIndex:i,attempted:numbers.length,accepted:0,rejected:outcomes.filter(x=>x==="rejected").length,uncertain:outcomes.filter(x=>x==="uncertain").length,finishedAt:new Date().toISOString()};
  await write(receipt(i),record);return reply(200,{status:"processed",id,...record});
 }catch{return reply(503,{status:"unknown-do-not-retry"});}
}
