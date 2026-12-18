const http=require('http'),fs=require('fs'),path=require('path'),webpush=require('web-push');
const DB=process.env.DATA||'data.json',UP=process.env.UPSTASH_URL,UT=process.env.UPSTASH_TOKEN;
let db={users:{},subs:{},inbox:{}},timer=null;
async function up(cmd){const r=await fetch(UP,{method:'POST',headers:{Authorization:'Bearer '+UT},body:JSON.stringify(cmd)});return (await r.json()).result}
async function flush(){if(timer)clearTimeout(timer);timer=null;const v=JSON.stringify(db);try{if(UP)await up(['SET','mmdb',v]);else fs.writeFileSync(DB,v)}catch(e){console.log('save failed',e.message)}}
const save=()=>{if(!timer)timer=setTimeout(flush,1500)};
process.on('SIGTERM',async()=>{await flush();process.exit(0)});
async function boot(){
  try{if(UP){const v=await up(['GET','mmdb']);if(v)db=JSON.parse(v)}else db=JSON.parse(fs.readFileSync(DB,'utf8'))}catch(e){}
  db.users=db.users||{};db.subs=db.subs||{};db.inbox=db.inbox||{};
  if(process.env.VAPID_PUBLIC&&process.env.VAPID_PRIVATE)db.vapid={publicKey:process.env.VAPID_PUBLIC,privateKey:process.env.VAPID_PRIVATE};
  if(!db.vapid)db.vapid=webpush.generateVAPIDKeys();
  webpush.setVapidDetails(process.env.CONTACT||'mailto:admin@example.com',db.vapid.publicKey,db.vapid.privateKey);
  await flush();server.listen(process.env.PORT||3000,()=>console.log('listening'));
}
const live={};
const auth=(me,tok)=>{me=String(me||'');if(!/^\d{7,15}$/.test(me)||typeof tok!=='string'||tok.length<16)return false;
  if(!db.users[me]){db.users[me]=tok;save();return true}return db.users[me]===tok};
const MIME={'.html':'text/html;charset=utf-8','.js':'text/javascript','.json':'application/json','.svg':'image/svg+xml'};
function body(req){return new Promise(r=>{let s='';req.on('data',c=>{s+=c;if(s.length>20000)req.destroy()});req.on('end',()=>{try{r(JSON.parse(s))}catch(e){r({})}})})}
async function pushTo(to,m){
  const sub=db.subs[to];if(!sub)return;
  try{await webpush.sendNotification(sub,JSON.stringify({title:m.name||('+'+m.from),body:String(m.text).slice(0,200),tag:'mm'+m.from}),{TTL:2419200,urgency:'high'})}
  catch(e){if(e.statusCode===404||e.statusCode===410){delete db.subs[to];save()}}
}
const server=http.createServer(async(req,res)=>{
  const u=new URL(req.url,'http://x');
  if(req.method==='GET'&&u.pathname==='/vapid'){res.end(db.vapid.publicKey);return}
  if(req.method==='GET'&&u.pathname==='/stream'){
    const me=u.searchParams.get('me');if(!auth(me,u.searchParams.get('tok'))){res.writeHead(403).end();return}
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','X-Accel-Buffering':'no'});
    (live[me]=live[me]||new Set()).add(res);
    (db.inbox[me]||[]).forEach(m=>res.write('event: m\ndata: '+JSON.stringify(m)+'\n\n'));
    const t=setInterval(()=>res.write(': ping\n\n'),25000);
    req.on('close',()=>{clearInterval(t);live[me]&&live[me].delete(res)});return;
  }
  if(req.method==='POST'){
    const b=await body(req);if(!auth(b.me,b.tok)){res.writeHead(403).end();return}
    if(u.pathname==='/send'){
      const to=String(b.to||'');if(!/^\d{7,15}$/.test(to)||typeof b.text!=='string'||!b.id){res.writeHead(400).end();return}
      const m={from:b.me,name:String(b.name||'').slice(0,30),id:String(b.id).slice(0,40),text:b.text.slice(0,4000),ts:+b.ts||Date.now()};
      const box=db.inbox[to]=db.inbox[to]||[];
      if(!box.some(x=>x.id===m.id&&x.from===m.from)){box.push(m);if(box.length>200)box.shift();save();
        (live[to]||[]).forEach(r=>r.write('event: m\ndata: '+JSON.stringify(m)+'\n\n'));pushTo(to,m)}
      res.end('ok');return}
    if(u.pathname==='/ack'){const ids=new Set(b.ids||[]);db.inbox[b.me]=(db.inbox[b.me]||[]).filter(m=>!ids.has(m.id));save();res.end('ok');return}
    if(u.pathname==='/sub'){if(b.sub&&b.sub.endpoint){db.subs[b.me]=b.sub;save()}res.end('ok');return}
    res.writeHead(404).end();return;
  }
  const nm=u.pathname==='/'?'index.html':path.basename(u.pathname);
  if(!['index.html','sw.js','manifest.json'].includes(nm)){res.writeHead(404).end('not found');return}
  const f=path.join(__dirname,nm);
  fs.readFile(f,(e,d)=>{if(e){res.writeHead(404).end('not found');return}res.writeHead(200,{'Content-Type':MIME[path.extname(f)]||'application/octet-stream','Cache-Control':'no-cache'});res.end(d)});
});
boot();
