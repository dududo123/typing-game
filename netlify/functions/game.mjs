import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import QRCode from 'qrcode';
const env=process.env, ttl=43200;
const equal=(a,b)=>timingSafeEqual(createHash('sha256').update(a).digest(),createHash('sha256').update(b).digest());
const sign=s=>createHmac('sha256',env.ORAC_SESSION_SECRET).update(s).digest('hex');
const actions=new Set(['login','logout','join','status','submit','start','close','next','adminState','people','qr']);
const admin=new Set(['start','close','next','adminState','people','qr']);
const out=(o,statusCode=200,c)=>({statusCode,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...(c?{'Set-Cookie':c}:{})},body:JSON.stringify(o)});
function token(kind,id){const s=kind+'.'+id+'.'+(Date.now()+ttl*1000);return s+'.'+sign(s);}
function read(e,kind){const prefix='orac_v3_'+kind+'=';const c=(e.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(prefix));if(!c)return null;const p=c.slice(prefix.length).split('.');if(p.length!==4||p[0]!==kind||!p[1]||!/^\d+$/.test(p[2])||Number(p[2])<=Date.now()||!equal(p[3],sign(p.slice(0,3).join('.'))))return null;return p[1];}
const cookie=(e,k,v,age=ttl)=>`orac_v3_${k}=${v}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(e.headers.host||'')?'':'; Secure'}`;
export async function handler(e){try{
 if(e.httpMethod!=='POST')return out({error:'invalid'},405);
 if(!e.headers['content-type']?.startsWith('application/json')||e.headers['sec-fetch-site']==='cross-site')return out({error:'invalid'},403);
 if(!env.SUPABASE_URL||!env.SUPABASE_SECRET_KEY||!(env.ORAC_ADMIN_PASSWORD?.length>=16)||!(env.ORAC_SESSION_SECRET?.length>=32))return out({error:'config'},503);
 if(!e.body||e.body.length>6000)return out({error:'invalid'},400);
 let b;try{b=JSON.parse(e.body);}catch{return out({error:'invalid'},400);}
 const a=b?.action;if(!actions.has(a))return out({error:'invalid'},400);
 if(a==='login'){if(typeof b.password!=='string'||!equal(b.password,env.ORAC_ADMIN_PASSWORD))return out({error:'password'},401);return out({ok:true},200,cookie(e,'admin',token('admin','host')));}
 if(a==='logout')return out({ok:true},200,cookie(e,'admin','',0));
 if(admin.has(a)&&!read(e,'admin'))return out({error:'admin'},401);
 if(a==='qr'){const site=env.ORAC_PUBLIC_URL||env.URL;if(!site)return out({error:'config'},503);const u=new URL(site);if(u.protocol!=='https:'||u.username||u.password)return out({error:'config'},503);u.pathname='/';u.search='';u.hash='';return out({url:u.href,image:await QRCode.toDataURL(u.href,{width:360,margin:4,errorCorrectionLevel:'M'})});}
 const d={};
 if(a==='join'){for(const k of ['dept','emp','name']){if(typeof b[k]!=='string'||b[k].includes('\0'))return out({error:'fields'},400);d[k]=b[k].trim().normalize('NFC');}const id=read(e,'player');if(id)d.existing=id;}
 if(a==='submit'||a==='status'){d.player=read(e,'player');if(!d.player)return out({error:'session'},401);if(a==='submit'){if(typeof b.answer!=='string'||b.answer.includes('\0')||typeof b.round!=='string')return out({error:'fields'},400);d.answer=b.answer.normalize('NFC');d.round=b.round;}}
 const res=await fetch(env.SUPABASE_URL.replace(/\/$/,'')+'/rest/v1/rpc/orac_v3_action',{method:'POST',headers:{apikey:env.SUPABASE_SECRET_KEY,'Content-Type':'application/json'},body:JSON.stringify({a,d}),signal:AbortSignal.timeout(8000)});
 if(!res.ok)return out({error:'database'},502);const v=await res.json();
 if(a==='join'&&v.id)return out({ok:true},200,cookie(e,'player',token('player',v.id)));
 return out(v,v.error?409:200);
 }catch{return out({error:'network'},503);}}
