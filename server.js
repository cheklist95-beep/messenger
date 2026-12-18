const http=require('http'),fs=require('fs'),path=require('path'),webpush=require('web-push'),crypto=require('crypto');
const DB=process.env.DATA||'data.json',UP=process.env.UPSTASH_URL,UT=process.env.UPSTASH_TOKEN;
let db={users:{},subs:{},inbox:{},presence:{}},timer=null,dirty=false,flushing=null;
const rate=new Map();
const hashToken=t=>crypto.createHash('sha256').update(String(t)).digest('hex');
const passwordHash=(p,s)=>new Promise((resolve,reject)=>crypto.scrypt(p,s,64,(e,k)=>e?reject(e):resolve(k.toString('hex'))));
const validPhone=m=>/^\d{7,15}$/.test(String(m||''));
function limited(key,max=8,windowMs=15*60*1000){const now=Date.now();if(rate.size>5000){for(const [k,v] of rate)if(!v.length||now-v[v.length-1]>windowMs)rate.delete(k)}const a=(rate.get(key)||[]).filter(t=>now-t<windowMs);if(a.length>=max){rate.set(key,a);return false}a.push(now);rate.set(key,a);return true;}
async function up(cmd){if(!UP||!UT)throw new Error('UPSTASH_URL и UPSTASH_TOKEN обязательны');const r=await fetch(UP,{method:'POST',headers:{Authorization:'Bearer '+UT,'Content-Type':'application/json'},body:JSON.stringify(cmd)});let data;try{data=await r.json()}catch(e){throw new Error('Upstash вернул некорректный ответ')}if(!r.ok||data.error)throw new Error('Upstash error: '+(data.error||r.status));return data.result}
function scheduleFlush(delay=1500){
  if(timer)return;
  timer=setTimeout(()=>{timer=null;flush().catch(e=>{console.log('save failed; retry scheduled:',e.message);scheduleFlush(5000)})},delay);
}
async function flush(){
  if(timer){clearTimeout(timer);timer=null}
  if(flushing){await flushing;if(dirty)return flush();return}
  dirty=false;
  const snapshot=JSON.stringify(db);
  flushing=(async()=>{if(UP)await up(['SET','mmdb',snapshot]);else fs.writeFileSync(DB,snapshot)})();
  try{await flushing}catch(e){dirty=true;throw e}
  finally{flushing=null}
  if(dirty)return flush();
}
const save=()=>{dirty=true;scheduleFlush()};
process.on('SIGTERM',async()=>{try{await flush()}catch(e){console.log('final save failed:',e.message)}process.exit(0)});
async function boot(){
  if(Boolean(UP)!==Boolean(UT))throw new Error('Нужно задать обе переменные UPSTASH_URL и UPSTASH_TOKEN');
  if((process.env.RENDER==='true'||process.env.RENDER_SERVICE_ID)&&!UP)throw new Error('На Render требуется постоянная база Upstash: задайте UPSTASH_URL и UPSTASH_TOKEN');
  if(UP){const v=await up(['GET','mmdb']);if(v)db=JSON.parse(v)}
  else{try{db=JSON.parse(fs.readFileSync(DB,'utf8'))}catch(e){if(e.code!=='ENOENT')throw e}}
  db.users=db.users||{};db.subs=db.subs||{};db.inbox=db.inbox||{};db.presence=db.presence||{};db.profiles=db.profiles||{};db.blocks=db.blocks||{};
  if(Boolean(process.env.VAPID_PUBLIC)!==Boolean(process.env.VAPID_PRIVATE))throw new Error('VAPID_PUBLIC и VAPID_PRIVATE должны задаваться вместе');
  if(process.env.VAPID_PUBLIC&&process.env.VAPID_PRIVATE)db.vapid={publicKey:process.env.VAPID_PUBLIC,privateKey:process.env.VAPID_PRIVATE};
  if(!db.vapid||typeof db.vapid.publicKey!=='string'||!db.vapid.publicKey||typeof db.vapid.privateKey!=='string'||!db.vapid.privateKey)db.vapid=webpush.generateVAPIDKeys();
  webpush.setVapidDetails(process.env.CONTACT||'mailto:admin@example.com',db.vapid.publicKey,db.vapid.privateKey);
  await flush();server.listen(Number(process.env.PORT)||10000,'0.0.0.0',()=>console.log('listening on '+(process.env.PORT||10000)));
}

const zlib=require('zlib');
const CRC=(()=>{const t=[];for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;t[n]=c>>>0}return t})();
const crc=b=>{let c=0xffffffff;for(const x of b)c=CRC[(c^x)&255]^(c>>>8);return(c^0xffffffff)>>>0};
function chunk(t,d){const l=Buffer.alloc(4);l.writeUInt32BE(d.length);const td=Buffer.concat([Buffer.from(t),d]);const c=Buffer.alloc(4);c.writeUInt32BE(crc(td));return Buffer.concat([l,td,c])}
const iconCache={};
function icon(n){
  if(iconCache[n])return iconCache[n];
  const raw=Buffer.alloc((n*4+1)*n);
  const tri=(x,y,a,b,c)=>{const s=(p,q,r)=>(p[0]-r[0])*(q[1]-r[1])-(q[0]-r[0])*(p[1]-r[1]);const p=[x,y];const d1=s(p,a,b),d2=s(p,b,c),d3=s(p,c,a);return !((d1<0||d2<0||d3<0)&&(d1>0||d2>0||d3>0))};
  for(let y=0;y<n;y++){raw[y*(n*4+1)]=0;for(let x=0;x<n;x++){
    const u=x/n,v=y/n,g=(u+v)/2;let r=79+(123-79)*g,gg=140+(92-140)*g,b=255;
    const e=((u-.5)/.27)**2+((v-.45)/.2)**2<=1,t=tri(u,v,[.36,.58],[.33,.75],[.52,.64]);
    if(e||t){r=gg=b=255;if([.4,.5,.6].some(cx=>(u-cx)**2+(v-.45)**2<=.032**2)){r=79;gg=140;b=255}}
    const o=y*(n*4+1)+1+x*4;raw[o]=r;raw[o+1]=gg;raw[o+2]=b;raw[o+3]=255}}
  const ih=Buffer.alloc(13);ih.writeUInt32BE(n,0);ih.writeUInt32BE(n,4);ih[8]=8;ih[9]=6;
  return iconCache[n]=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ih),chunk('IDAT',zlib.deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}
const live={};
const auth=(me,tok)=>{me=String(me||'');if(!validPhone(me)||typeof tok!=='string'||tok.length<32)return false;const u=db.users[me];if(typeof u==='string')return u===tok;return !!(u&&((u.tokenHash&&u.tokenHash===hashToken(tok))||(Array.isArray(u.tokenHashes)&&u.tokenHashes.includes(hashToken(tok)))));};
const MIME={'.html':'text/html;charset=utf-8','.js':'text/javascript','.json':'application/json','.svg':'image/svg+xml'};
function body(req){return new Promise(r=>{let s='';req.on('data',c=>{s+=c;if(s.length>200000)req.destroy()});req.on('end',()=>{try{r(JSON.parse(s))}catch(e){r({})}})})}
async function pushTo(to,m){
  const sub=db.subs[to];if(!sub)return;
  try{await webpush.sendNotification(sub,JSON.stringify({title:m.name||('+'+m.from),body:String(m.text).slice(0,200),tag:'mm'+m.from}),{TTL:2419200,urgency:'high'})}
  catch(e){if(e.statusCode===404||e.statusCode===410){delete db.subs[to];save()}}
}
const server=http.createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Frame-Options','DENY');res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
  const u=new URL(req.url,'http://x');
  const im=/^\/icon-(192|512)\.png$/.exec(u.pathname);
  if(req.method==='GET'&&im){res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'public,max-age=86400'});res.end(icon(+im[1]));return}
  if(req.method==='GET'&&u.pathname==='/vapid'){res.end(db.vapid.publicKey);return}
  if(req.method==='GET'&&u.pathname==='/stream'){
    const me=u.searchParams.get('me');if(!auth(me,u.searchParams.get('tok'))){res.writeHead(403).end();return}
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','X-Accel-Buffering':'no'});
  res.write(': connected\n\n');
    (live[me]=live[me]||new Set()).add(res);
    (db.inbox[me]||[]).forEach(m=>res.write('event: m\ndata: '+JSON.stringify(m)+'\n\n'));
    const t=setInterval(()=>res.write(': ping\n\n'),25000);
    req.on('close',()=>{clearInterval(t);live[me]&&live[me].delete(res)});return;
  }
  if(req.method==='POST'){
    const b=await body(req);
    if(u.pathname==='/auth/verify'){
      if(!auth(b.me,b.tok)){res.writeHead(403,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Сессия недействительна'}));return}
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({ok:true}));return;
    }
    if(u.pathname==='/contacts/match'){
      if(!auth(b.me,b.tok)){res.writeHead(403,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Сессия недействительна'}));return}
      const phones=Array.isArray(b.phones)?[...new Set(b.phones.slice(0,100).map(x=>String(x)).filter(x=>validPhone(x)&&x!==String(b.me)))]:[];
      const contacts=phones.filter(phone=>Object.prototype.hasOwnProperty.call(db.users,phone)).map(phone=>{
        const user=db.users[phone],profile=db.profiles[phone]||{};
        const name=String(profile.name||(user&&typeof user==='object'?user.name:'')||'').trim().slice(0,30);
        return {phone,name};
      });
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({contacts}));return;
    }
    if(u.pathname==='/auth/register'||u.pathname==='/auth/login'){
      const me=String(b.me||''),pw=String(b.password||''),ip=req.socket.remoteAddress||'unknown';
      if(!validPhone(me)||pw.length<10||pw.length>128){res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Введите корректный номер и пароль от 10 до 128 символов'}));return}
      if(!limited(ip+'|'+me,8)){res.writeHead(429,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Слишком много попыток. Попробуйте позже.'}));return}
      let user=db.users[me];
      if(u.pathname==='/auth/register'){
        if(user&&typeof user!=='string'){res.writeHead(409,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Аккаунт уже существует. Войдите.'}));return}
        if(typeof user==='string'&&b.legacyTok!==user){res.writeHead(409,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Этот номер уже занят старым аккаунтом. Войдите на прежнем устройстве и создайте пароль там.'}));return}
        const salt=crypto.randomBytes(16).toString('hex'),ph=await passwordHash(pw,salt),token=crypto.randomBytes(32).toString('hex');
        db.users[me]={salt,passwordHash:ph,tokenHashes:[hashToken(token)],name:String(b.name||'').trim().slice(0,30),createdAt:Date.now()};save();
        res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({ok:true,token,mode:'registered',name:db.users[me].name}));return;
      }
      if(!user||typeof user==='string'||!user.passwordHash){res.writeHead(401,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Неверный номер или пароль. Если это старый аккаунт, откройте его на прежнем устройстве и создайте пароль.'}));return}
      const candidate=await passwordHash(pw,user.salt);
      if(!crypto.timingSafeEqual(Buffer.from(candidate,'hex'),Buffer.from(user.passwordHash,'hex'))){res.writeHead(401,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Неверный номер или пароль'}));return}
      const token=crypto.randomBytes(32).toString('hex');user.tokenHashes=Array.isArray(user.tokenHashes)?user.tokenHashes:[];user.tokenHashes.push(hashToken(token));if(user.tokenHashes.length>10)user.tokenHashes=user.tokenHashes.slice(-10);user.lastLogin=Date.now();save();
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({ok:true,token,mode:'login',name:user.name||''}));return;
    }
    if(!auth(b.me,b.tok)){res.writeHead(403).end();return}
    if(u.pathname==='/auth/logout'){
      const u=db.users[b.me],h=hashToken(b.tok);if(u&&typeof u==='object'&&Array.isArray(u.tokenHashes)){u.tokenHashes=u.tokenHashes.filter(x=>x!==h);save()}res.end('ok');return;
    }
    if(u.pathname==='/profile/get'){
      const phone=String(b.phone||'');if(!validPhone(phone)){res.writeHead(400).end();return}
      const profile=db.profiles[phone]||{},user=db.users[phone];
      const name=String(profile.name||(user&&typeof user==='object'?user.name:'')||'').slice(0,30);
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({phone,name,avatar:typeof profile.avatar==='string'?profile.avatar:''}));return;
    }
    if(u.pathname==='/profile/update'){
      const name=String(b.name||'').trim().slice(0,30),avatar=String(b.avatar||'');
      if(avatar.length>120000||(avatar&&!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(avatar))){res.writeHead(400).end('invalid avatar');return}
      db.profiles[b.me]={name,avatar,updatedAt:Date.now()};
      if(db.users[b.me]&&typeof db.users[b.me]==='object')db.users[b.me].name=name;
      save();res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({phone:b.me,name,avatar}));return;
    }
    if(u.pathname==='/presence'){
      db.presence[b.me]=Date.now();save();res.end('ok');return;
    }
    if(u.pathname==='/presence/list'){
      const phones=Array.isArray(b.phones)?b.phones.slice(0,100).map(String).filter(x=>validPhone(x)&&x!==b.me):[];
      const now=Date.now(),out={};for(const phone of phones){const ts=Number(db.presence[phone])||0;out[phone]={lastSeen:ts,online:!!ts&&now-ts<90000};}
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(out));return;
    }
    if(u.pathname==='/chat/delete'){
      const peer=String(b.phone||'');
      if(!validPhone(peer)||peer===String(b.me)){res.writeHead(400).end();return}
      db.inbox[b.me]=(db.inbox[b.me]||[]).filter(m=>String(m.from)!==peer);
      save();res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({ok:true}));return;
    }
    if(u.pathname==='/contacts/blocked'){
      db.blocks=db.blocks||{};
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({phones:Object.keys(db.blocks[b.me]||{})}));return;
    }
    if(u.pathname==='/contacts/block'){
      const peer=String(b.phone||'');
      if(!validPhone(peer)||peer===String(b.me)){res.writeHead(400).end();return}
      db.blocks=db.blocks||{};db.blocks[b.me]=db.blocks[b.me]||{};
      if(b.blocked){db.blocks[b.me][peer]=Date.now();db.inbox[b.me]=(db.inbox[b.me]||[]).filter(m=>String(m.from)!==peer)}else delete db.blocks[b.me][peer];
      save();res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({ok:true,blocked:!!b.blocked}));return;
    }
    if(u.pathname==='/send'){
      const to=String(b.to||''),from=String(b.me||'');
      if(!validPhone(to)||typeof b.text!=='string'||!b.id){res.writeHead(400).end();return}
      db.blocks=db.blocks||{};
      if((db.blocks[from]&&db.blocks[from][to])||(db.blocks[to]&&db.blocks[to][from])){res.writeHead(403,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Нельзя отправить сообщение этому контакту'}));return}
      const m={from:b.me,name:String(b.name||'').slice(0,30),id:String(b.id).slice(0,40),text:b.text.slice(0,4000),ts:+b.ts||Date.now()};
      const box=db.inbox[to]=db.inbox[to]||[];
      if(!box.some(x=>x.id===m.id&&x.from===m.from)){box.push(m);if(box.length>200)box.shift();save();
        (live[to]||[]).forEach(r=>r.write('event: m\ndata: '+JSON.stringify(m)+'\n\n'));pushTo(to,m)}
      res.end('ok');return}
    if(u.pathname==='/ack'){const ids=new Set(b.ids||[]);db.inbox[b.me]=(db.inbox[b.me]||[]).filter(m=>!ids.has(m.id));save();res.end('ok');return}
    if(u.pathname==='/sub'){if(b.sub&&b.sub.endpoint){db.subs[b.me]=b.sub;save()}res.end('ok');return}
    res.writeHead(404).end();return;
  }
  if(req.method==='GET'&&u.pathname==='/.well-known/assetlinks.json'){fs.readFile(path.join(__dirname,'assetlinks.json'),(e,d)=>{if(e){res.writeHead(404).end('not found');return}res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-cache'});res.end(d)});return}
  const nm=u.pathname==='/'?'index.html':path.basename(u.pathname);
  if(!['index.html','sw.js','manifest.json'].includes(nm)){res.writeHead(404).end('not found');return}
  const f=path.join(__dirname,nm);
  fs.readFile(f,(e,d)=>{if(e){res.writeHead(404).end('not found');return}res.writeHead(200,{'Content-Type':MIME[path.extname(f)]||'application/octet-stream','Cache-Control':'no-cache'});res.end(d)});
});
boot();
