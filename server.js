const http=require('http'),fs=require('fs'),path=require('path'),webpush=require('web-push'),crypto=require('crypto');
const DB=process.env.DATA||'data.json',UP=process.env.UPSTASH_URL,UT=process.env.UPSTASH_TOKEN;
// PHOTO_STORAGE_V1: private Supabase Storage; the secret key stays on this server.
const SB=String(process.env.SUPABASE_URL||'').replace(/\/$/,''),SBK=process.env.SUPABASE_SECRET_KEY||process.env.SUPABASE_SERVICE_ROLE_KEY,PHOTO_BUCKET='chat-photos',AUDIO_BUCKET='chat-photos';
let db={users:{},subs:{},inbox:{},presence:{},photos:{},videos:{}},timer=null,dirty=false,flushing=null,vapidKeys=null;
const rate=new Map();
const hashToken=t=>crypto.createHash('sha256').update(String(t)).digest('hex');
const passwordHash=(p,s)=>new Promise((resolve,reject)=>crypto.scrypt(p,s,64,(e,k)=>e?reject(e):resolve(k.toString('hex'))));
const validPhone=m=>/^\d{7,15}$/.test(String(m||''));
async function limited(key,max=8,windowMs=15*60*1000){
  if(UP){
    try{
      const script="local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('PEXPIRE',KEYS[1],ARGV[1]); end; return n";
      const count=Number(await up(['EVAL',script,'1','snichat:rate:'+String(key),String(windowMs)]));
      return Number.isFinite(count)&&count<=max;
    }catch(e){console.log('distributed rate limiter unavailable:',e.message);return false}
  }
  const now=Date.now();
  if(rate.size>5000){for(const [k,v] of rate)if(!v.length||now-v[v.length-1]>windowMs)rate.delete(k)}
  const a=(rate.get(key)||[]).filter(t=>now-t<windowMs);
  if(a.length>=max){rate.set(key,a);return false}
  a.push(now);rate.set(key,a);return true;
}
async function sb(path,options={}){
  if(!SB||!SBK)throw new Error('Supabase не настроен: проверьте SUPABASE_URL и SUPABASE_SECRET_KEY');
  const r=await fetch(SB+'/storage/v1'+path,{...options,headers:{apikey:SBK,Authorization:'Bearer '+SBK,...(options.headers||{})}});
  const raw=await r.text();let data={};try{data=raw?JSON.parse(raw):{}}catch(_){}
  if(!r.ok)throw new Error('Supabase Storage error '+r.status+': '+String(data.message||data.error||raw).slice(0,180));
  return data;
}
const chatKey=(a,b)=>[String(a),String(b)].sort().join('_');
const groupChatKey=id=>'group_'+String(id);
const groupMember=(id,phone)=>{const g=db.groups&&db.groups[String(id)];return !!(g&&Array.isArray(g.members)&&g.members.includes(String(phone)))};
async function cleanupPhotos(){
  if(!SB||!SBK)return;
  const now=Date.now(),expired=Object.values(db.photos||{}).filter(p=>p&&p.expiresAt&&p.expiresAt<=now&&p.path);
  for(let i=0;i<expired.length;i+=100){
    const batch=expired.slice(i,i+100);
    try{await sb('/object/'+PHOTO_BUCKET,{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({prefixes:batch.map(p=>p.path)})});
      batch.forEach(p=>delete db.photos[p.id]);save();
    }catch(e){console.log('photo cleanup deferred:',e.message);break}
  }
}

async function cleanupVideos(){
  if(!SB||!SBK)return;
  const now=Date.now(),expired=Object.values(db.videos||{}).filter(v=>v&&v.expiresAt&&v.expiresAt<=now&&v.path);
  for(let i=0;i<expired.length;i+=100){
    const batch=expired.slice(i,i+100);
    try{await sb('/object/'+PHOTO_BUCKET,{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({prefixes:batch.map(v=>v.path)})});batch.forEach(v=>delete db.videos[v.id]);save()}
    catch(e){console.log('video cleanup deferred:',e.message);break}
  }
}
async function cleanupAudios(){
  if(!SB||!SBK)return;
  const now=Date.now(),expired=Object.values(db.audios||{}).filter(a=>a&&a.expiresAt&&a.expiresAt<=now&&a.path);
  for(let i=0;i<expired.length;i+=100){const batch=expired.slice(i,i+100);try{await sb('/object/'+AUDIO_BUCKET,{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({prefixes:batch.map(a=>a.path)})});batch.forEach(a=>delete db.audios[a.id]);save()}catch(e){console.log('audio cleanup deferred:',e.message);break}}
}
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
  db.users=db.users||{};db.subs=db.subs||{};db.inbox=db.inbox||{};db.messageHistory=db.messageHistory||{};db.presence=db.presence||{};db.profiles=db.profiles||{};db.blocks=db.blocks||{};db.photos=db.photos||{};db.audios=db.audios||{};db.videos=db.videos||{};db.fcmTokens=db.fcmTokens||{};db.groups=db.groups||{};
  if(Boolean(process.env.VAPID_PUBLIC)!==Boolean(process.env.VAPID_PRIVATE))throw new Error('VAPID_PUBLIC и VAPID_PRIVATE должны задаваться вместе');
  vapidKeys=(process.env.VAPID_PUBLIC&&process.env.VAPID_PRIVATE)?{publicKey:process.env.VAPID_PUBLIC,privateKey:process.env.VAPID_PRIVATE}:((db.vapid&&db.vapid.publicKey&&db.vapid.privateKey)?{publicKey:db.vapid.publicKey,privateKey:db.vapid.privateKey}:webpush.generateVAPIDKeys());
  db.vapid={publicKey:vapidKeys.publicKey};
  webpush.setVapidDetails(process.env.CONTACT||'mailto:admin@example.com',vapidKeys.publicKey,vapidKeys.privateKey);
  await flush();if(SB&&SBK){await cleanupPhotos().catch(e=>console.log('photo cleanup at boot:',e.message));await cleanupAudios().catch(e=>console.log('audio cleanup at boot:',e.message));await cleanupVideos().catch(e=>console.log('video cleanup at boot:',e.message));setInterval(()=>{cleanupPhotos().catch(e=>console.log('photo cleanup:',e.message));cleanupAudios().catch(e=>console.log('audio cleanup:',e.message));cleanupVideos().catch(e=>console.log('video cleanup:',e.message))},30*60*1000)}server.listen(Number(process.env.PORT)||10000,'0.0.0.0',()=>console.log('listening on '+(process.env.PORT||10000)));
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
const live={},livePresence={};let lastMessageTs=0;
const auth=(me,tok)=>{me=String(me||'');if(!validPhone(me)||typeof tok!=='string'||tok.length<32)return false;const u=db.users[me];if(typeof u==='string')return u===tok;return !!(u&&((u.tokenHash&&u.tokenHash===hashToken(tok))||(Array.isArray(u.tokenHashes)&&u.tokenHashes.includes(hashToken(tok)))));};
const MIME={'.html':'text/html;charset=utf-8','.js':'text/javascript','.json':'application/json','.svg':'image/svg+xml'};
function body(req){return new Promise(r=>{let s='';req.on('data',c=>{s+=c;if(s.length>200000)req.destroy()});req.on('end',()=>{try{r(JSON.parse(s))}catch(e){r({})}})})}
let firebaseAccessToken='',firebaseAccessExpires=0;
function firebaseServiceAccount(){
  const raw=process.env.FIREBASE_SERVICE_ACCOUNT;
  if(!raw)return null;
  try{const a=JSON.parse(raw);return a&&a.client_email&&a.private_key&&a.project_id?a:null}catch(e){console.log('Firebase service account JSON is invalid');return null}
}
function b64url(value){return Buffer.from(value).toString('base64url')}
async function getFirebaseAccessToken(account){
  if(firebaseAccessToken&&Date.now()<firebaseAccessExpires-60000)return firebaseAccessToken;
  const now=Math.floor(Date.now()/1000);
  const unsigned=b64url(JSON.stringify({alg:'RS256',typ:'JWT'}))+'.'+b64url(JSON.stringify({iss:account.client_email,scope:'https://www.googleapis.com/auth/firebase.messaging',aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+3600}));
  const signature=crypto.sign('RSA-SHA256',Buffer.from(unsigned),account.private_key).toString('base64url');
  const assertion=unsigned+'.'+signature;
  const response=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})});
  const data=await response.json().catch(()=>({}));
  if(!response.ok||!data.access_token)throw new Error('Firebase OAuth failed ('+response.status+')');
  firebaseAccessToken=data.access_token;firebaseAccessExpires=Date.now()+(Number(data.expires_in)||3600)*1000;
  return firebaseAccessToken;
}
async function sendFirebasePush(to,m){
  const tokens=Array.isArray(db.fcmTokens&&db.fcmTokens[to])?db.fcmTokens[to]:[];
  if(!tokens.length)return;
  const account=firebaseServiceAccount();
  if(!account){console.log('FCM delivery skipped: FIREBASE_SERVICE_ACCOUNT is not configured');return}
  let access;
  try{access=await getFirebaseAccessToken(account)}catch(e){console.log('FCM authentication failed:',e.message);return}
  const bodyText=m.photoId?'📷 Фото':m.audioId?'🎤 Голосовое сообщение':String(m.text||'').slice(0,200);
  const endpoint='https://fcm.googleapis.com/v1/projects/'+encodeURIComponent(account.project_id)+'/messages:send';
  const keep=[];
  for(const token of tokens){
    try{
      const response=await fetch(endpoint,{method:'POST',headers:{Authorization:'Bearer '+access,'Content-Type':'application/json'},body:JSON.stringify({message:{token,notification:{title:m.name||('+'+m.from),body:bodyText},android:{priority:'high',notification:{channel_id:'snichat_messages',sound:'default'}}}})});
      const data=await response.json().catch(()=>({}));
      if(response.ok){keep.push(token);continue}
      const errorCode=data&&data.error&&data.error.details&&data.error.details.find(x=>x.errorCode)?.errorCode;
      if(errorCode!=='UNREGISTERED'&&response.status!==404)keep.push(token);
      console.log('FCM send failed:',response.status,errorCode||'provider error');
    }catch(e){keep.push(token);console.log('FCM send error:',e.message)}
  }
  if(keep.length!==tokens.length){db.fcmTokens[to]=keep;save()}
}
async function pushTo(to,m){
  const sub=db.subs[to];
  if(sub){
    try{await webpush.sendNotification(sub,JSON.stringify({title:m.name||('+'+m.from),body:m.photoId?'📷 Фото':m.audioId?'🎤 Голосовое сообщение':String(m.text).slice(0,200),tag:'mm'+m.from}),{TTL:2419200,urgency:'high'})}
    catch(e){if(e.statusCode===404||e.statusCode===410){delete db.subs[to];save()}}
  }
  await sendFirebasePush(to,m);
}
const server=http.createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Frame-Options','DENY');res.setHeader('Permissions-Policy','camera=(), microphone=(self), geolocation=()');
  const u=new URL(req.url,'http://x');
  const im=/^\/icon-(192|512)\.png$/.exec(u.pathname);
  if(req.method==='GET'&&im){res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'public,max-age=86400'});res.end(icon(+im[1]));return}
  if(req.method==='GET'&&u.pathname==='/__snichat_health'){res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({ok:true,service:'snichat',databaseConfigured:!!(UP&&UT),mediaConfigured:!!(SB&&SBK),pushConfigured:!!(vapidKeys&&vapidKeys.publicKey),sse:true,uptimeSeconds:Math.floor(process.uptime())}));return}
  if(req.method==='GET'&&u.pathname==='/vapid'){res.end(vapidKeys.publicKey);return}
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
    if(u.pathname==='/contacts/find'){
      if(!auth(b.me,b.tok)){res.writeHead(403,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Сессия недействительна'}));return}
      const phone=String(b.phone||'').replace(/\D/g,'');
      if(!validPhone(phone)||phone===String(b.me)){res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Введите полный номер с кодом страны'}));return}
      if(!await limited('contact-find|'+String(b.me),20,15*60*1000)){res.writeHead(429,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Слишком много поисков. Попробуйте через 15 минут.'}));return}
      const user=db.users[phone],profile=db.profiles[phone]||{};
      if(!user){res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({found:false}));return}
      const name=String(profile.name||(user&&typeof user==='object'?user.name:'')||'').trim().slice(0,30);
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({found:true,contact:{phone,name}}));return;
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
      if(!await limited(ip+'|'+me,8)){res.writeHead(429,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Слишком много попыток. Попробуйте позже.'}));return}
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
      const token=crypto.randomBytes(32).toString('hex');user.tokenHashes=Array.isArray(user.tokenHashes)?user.tokenHashes:[];user.tokenHashes.push(hashToken(token));user.lastLogin=Date.now();save();
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({ok:true,token,mode:'login',name:user.name||''}));return;
    }
    if(u.pathname==='/vpn/profiles'){
      const forwarded=String(req.headers['x-forwarded-for']||'').split(',')[0].trim();
      const clientIp=forwarded||req.socket.remoteAddress||'unknown';
      const installId=String(req.headers['x-snichat-install-id']||'').trim().toLowerCase();
      if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(installId)){
        res.writeHead(400,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:'Некорректный идентификатор установки'}));return;
      }
      const ipKey=crypto.createHash('sha256').update(clientIp).digest('hex').slice(0,24);
      const installKey=crypto.createHash('sha256').update(installId).digest('hex').slice(0,24);
      // Mobile carrier NATs can serve many legitimate devices; apply a broad IP ceiling
      // and a tighter per-installation ceiling instead of blocking the entire shared IP.
      if(!await limited('vpn-bootstrap-ip|'+ipKey,1000,60*60*1000)
          || !await limited('vpn-bootstrap-install|'+installKey,20,60*60*1000)){
        res.writeHead(429,{'Content-Type':'application/json','Cache-Control':'no-store','Retry-After':'3600'}).end(JSON.stringify({error:'Слишком частые запросы VPN-профиля'}));return;
      }
      const raw=process.env.SNICHAT_AVS_PROFILE_DE_LTE_2;
      if(!raw){res.writeHead(503,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:'VPN-профиль пока не настроен на сервере'}));return}
      try{
        const profile=JSON.parse(raw);
        const remarks=String(profile.remarks||'').toLowerCase();
        const outbounds=Array.isArray(profile.outbounds)?profile.outbounds:[];
        const compatible=outbounds.some(o=>o&&String(o.protocol||'').toLowerCase()==='vless'&&o.streamSettings&&String(o.streamSettings.network||'tcp').toLowerCase()==='tcp'&&String(o.streamSettings.security||'').toLowerCase()==='reality');
        if(!remarks.includes('германия')||!remarks.includes('lte')||!remarks.includes('№2')||!compatible)throw new Error('invalid profile');
        res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store, no-cache, must-revalidate','Pragma':'no-cache','X-Content-Type-Options':'nosniff'}).end(JSON.stringify({profiles:{de_lte_2:profile}}));return;
      }catch(e){
        res.writeHead(503,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:'VPN-профиль сервера не прошёл проверку'}));return;
      }
    }
    if(!auth(b.me,b.tok)){res.writeHead(403).end();return}
    if(u.pathname==='/fcm/register'){
      const token=String(b.token||'').trim();
      if(token.length<40||token.length>4096){res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Некорректный FCM-токен'}));return}
      const tokens=Array.isArray(db.fcmTokens[b.me])?db.fcmTokens[b.me]:[];
      db.fcmTokens[b.me]=[token,...tokens.filter(x=>x!==token)].slice(0,5);save();
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({ok:true}));return;
    }
    if(u.pathname==='/auth/password/change'){
      if(!auth(b.me,b.tok)){res.writeHead(403,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:'Сессия недействительна'}));return}
      const current=String(b.currentPassword||''),next=String(b.newPassword||'');
      const user=db.users[b.me];
      if(!user||typeof user!=='object'||!user.passwordHash||!user.salt){res.writeHead(404,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Аккаунт не найден или требует восстановления'}));return}
      if(next.length<10||next.length>128){res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Новый пароль должен содержать от 10 до 128 символов'}));return}
      if(!await limited('password-change|'+String(b.me),5,60*60*1000)){res.writeHead(429,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Слишком много попыток смены пароля. Попробуйте позже.'}));return}
      const candidate=await passwordHash(current,user.salt);
      if(!crypto.timingSafeEqual(Buffer.from(candidate,'hex'),Buffer.from(user.passwordHash,'hex'))){res.writeHead(401,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Текущий пароль неверен'}));return}
      const salt=crypto.randomBytes(16).toString('hex'),passwordHashValue=await passwordHash(next,salt),token=crypto.randomBytes(32).toString('hex');
      user.salt=salt;user.passwordHash=passwordHashValue;user.tokenHashes=[hashToken(token)];delete user.tokenHash;user.passwordChangedAt=Date.now();save();
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({ok:true,token,revokedOtherSessions:true}));return;
    }
    if(u.pathname==='/auth/account/delete'){
      if(!auth(b.me,b.tok)){res.writeHead(403,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:'Сессия недействительна'}));return}
      const password=String(b.password||''),user=db.users[b.me];
      if(!user||typeof user!=='object'||!user.passwordHash||!user.salt){res.writeHead(404,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Аккаунт не найден или требует восстановления'}));return}
      if(!await limited('account-delete|'+String(b.me),3,60*60*1000)){res.writeHead(429,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Слишком много попыток удаления аккаунта'}));return}
      const candidate=await passwordHash(password,user.salt);
      if(!crypto.timingSafeEqual(Buffer.from(candidate,'hex'),Buffer.from(user.passwordHash,'hex'))){res.writeHead(401,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Пароль неверен'}));return}
      const me=String(b.me),ownedGroups=Object.values(db.groups||{}).filter(g=>g&&g.owner===me).map(g=>g.id),ownedGroupSet=new Set(ownedGroups);
      const mediaDeletes={};
      for(const [store,bucket] of [[db.photos,PHOTO_BUCKET],[db.videos,PHOTO_BUCKET],[db.audios,AUDIO_BUCKET]]){
        for(const [id,item] of Object.entries(store||{})){
          const dm=item&&typeof item.chat==='string'&&item.chat.split('_').includes(me);
          const ownGroup= item&&item.groupId&&ownedGroupSet.has(item.groupId);
          const sentByMe=item&&item.from===me;
          if(dm||ownGroup||sentByMe){
            if(item.path)(mediaDeletes[bucket]||(mediaDeletes[bucket]=[])).push(item.path);
            delete store[id];
          }
        }
      }
      delete db.users[me];delete db.profiles[me];delete db.inbox[me];delete db.subs[me];delete db.fcmTokens[me];delete db.presence[me];delete db.blocks[me];delete livePresence[me];(live[me]||[]).forEach(connection=>{try{connection.end()}catch(_){}});delete live[me];
      for(const [owner,blocked] of Object.entries(db.blocks||{}))if(blocked)delete blocked[me];
      for(const [owner,messages] of Object.entries(db.inbox||{}))db.inbox[owner]=(messages||[]).filter(m=>String(m.from)!==me&&!ownedGroupSet.has(String(m.groupId||'')));
      for(const [key,item] of Object.entries(db.messageHistory||{})){
        const dm=item&&typeof item.chat==='string'&&!item.chat.startsWith('g:')&&item.chat.split('_').includes(me);
        if(dm||item&&item.from===me||item&&item.chat&&item.chat.startsWith('g:')&&ownedGroupSet.has(item.chat.slice(2)))delete db.messageHistory[key];
      }
      for(const id of ownedGroups)delete db.groups[id];
      for(const g of Object.values(db.groups||{}))if(g&&Array.isArray(g.members))g.members=g.members.filter(x=>x!==me);
      save();
      try{await flush()}catch(e){console.log('account deletion persistence failed:',e.message);res.writeHead(503,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:'Не удалось надёжно сохранить удаление. Повторите попытку позже.'}));return}
      if(SB&&SBK)for(const [bucket,paths] of Object.entries(mediaDeletes))for(let i=0;i<paths.length;i+=100){
        try{await sb('/object/'+bucket,{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({prefixes:paths.slice(i,i+100)})})}
        catch(e){console.log('account media cleanup deferred:',e.message)}
      }
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({ok:true,accountDeleted:true}));return;
    }
    if(u.pathname==='/backup/export'){
      if(!auth(b.me,b.tok)){res.writeHead(403,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:'Сессия недействительна'}));return}
      const me=String(b.me),user=db.users[me]&&typeof db.users[me]==='object'?db.users[me]:{};
      const {salt,passwordHash,tokenHash,tokenHashes,...safeAccount}=user;
      const groups=Object.values(db.groups||{}).filter(g=>g&&Array.isArray(g.members)&&g.members.includes(me));
      const groupIds=new Set(groups.map(g=>String(g.id)));
      const inMyDm=chat=>typeof chat==='string'&&!chat.startsWith('g:')&&chat.split('_').includes(me);
      const history=Object.values(db.messageHistory||{}).filter(m=>m&&(inMyDm(m.chat)||typeof m.chat==='string'&&m.chat.startsWith('g:')&&groupIds.has(m.chat.slice(2))));
      const media=store=>Object.values(store||{}).filter(m=>m&&(inMyDm(m.chat)||m.groupId&&groupIds.has(String(m.groupId))));
      const exportData={createdAt:new Date().toISOString(),formatVersion:2,account:safeAccount,profile:db.profiles[me]||{},inbox:db.inbox[me]||[],messageHistory:history,groups,blockedPhones:Object.keys(db.blocks[me]||{}),photos:media(db.photos),videos:media(db.videos),audios:media(db.audios)};
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Content-Disposition':'attachment; filename="snichat-export-'+new Date().toISOString().slice(0,10)+'.json"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      res.end(JSON.stringify(exportData));
      return;
    }
    if(u.pathname==='/audio/prepare'){
      if(!SB||!SBK){res.writeHead(503,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Хранилище аудио пока не настроено'}));return}
      const to=String(b.to||''),mime=String(b.mime||''),size=Number(b.size)||0;
      if(!validPhone(to)||to===String(b.me)||!Object.prototype.hasOwnProperty.call(db.users,to)){res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Контакт не найден'}));return}
      if((db.blocks[b.me]&&db.blocks[b.me][to])||(db.blocks[to]&&db.blocks[to][b.me])){res.writeHead(403,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Нельзя отправить голосовое сообщение этому контакту'}));return}
      if(!/^audio\/(webm|ogg|mp4|mpeg|wav|x-m4a)(;.*)?$/i.test(mime)||size<1||size>15*1024*1024){res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Запись должна быть аудио до 15 МБ'}));return}
      const ext=/mp4|m4a/.test(mime)?'m4a':/ogg/.test(mime)?'ogg':/mpeg/.test(mime)?'mp3':/wav/.test(mime)?'wav':'webm';
      const id=crypto.randomUUID(),now=Date.now(),path=chatKey(b.me,to)+'/audio/'+id+'.'+ext;
      try{
        const signed=await sb('/object/upload/sign/'+AUDIO_BUCKET+'/'+path.split('/').map(encodeURIComponent).join('/'),{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
        let uploadUrl=String(signed.url||'');if(!uploadUrl)throw new Error('Supabase не вернул адрес загрузки');
        if(!/^https?:\/\//i.test(uploadUrl))uploadUrl=SB+'/storage/v1'+(uploadUrl.startsWith('/')?uploadUrl:'/'+uploadUrl);
        if(signed.token&&!uploadUrl.includes('token='))uploadUrl+=(uploadUrl.includes('?')?'&':'?')+'token='+encodeURIComponent(signed.token);
        db.audios[id]={id,path,chat:chatKey(b.me,to),from:String(b.me),to,mime:mime.split(';')[0],size,createdAt:now,expiresAt:now+86400000,uploaded:false};save();
        res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({id,uploadUrl,expiresAt:db.audios[id].expiresAt}));return;
      }catch(e){res.writeHead(502,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Не удалось подготовить загрузку аудио'}));console.log('audio prepare:',e.message);return}
    }
    if(u.pathname==='/audio/complete'){
      const id=String(b.id||''),a=db.audios[id];if(!a||a.from!==String(b.me)){res.writeHead(404).end();return}
      a.uploaded=true;a.uploadedAt=Date.now();save();res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({ok:true,id}));return;
    }
    if(u.pathname==='/audio/url'){
      const id=String(b.id||''),a=db.audios[id],who=String(b.me);
      if(!a||!a.uploaded||a.expiresAt<=Date.now()||![a.from,a.to].includes(who)){res.writeHead(404).end();return}
      try{const signed=await sb('/object/sign/'+AUDIO_BUCKET+'/'+a.path.split('/').map(encodeURIComponent).join('/'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({expiresIn:3600})});const raw=String(signed.signedURL||signed.signedUrl||''),url=/^https?:\/\//i.test(raw)?raw:SB+'/storage/v1'+(raw.startsWith('/')?raw:'/'+raw);res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({url}));return}
      catch(e){res.writeHead(502).end();console.log('audio url:',e.message);return}
    }

    if(u.pathname==='/videos/prepare'){
      if(!SB||!SBK){res.writeHead(503,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Хранилище видео пока не настроено'}));return}
      const to=String(b.to||''),retention=['week','day'].includes(b.retention)?b.retention:'day',mime=String(b.mime||''),size=Number(b.size)||0;
      if(!validPhone(to)||to===String(b.me)||!Object.prototype.hasOwnProperty.call(db.users,to)){res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Контакт не найден'}));return}
      if((db.blocks[b.me]&&db.blocks[b.me][to])||(db.blocks[to]&&db.blocks[to][b.me])){res.writeHead(403,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Нельзя отправить видео этому контакту'}));return}
      if(!/^video\/(mp4|webm|quicktime|3gpp|x-m4v)$/i.test(mime)||size<1||size>50*1024*1024){res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Поддерживаются MP4, WEBM, MOV и 3GP до 50 МБ'}));return}
      const ext={'video/mp4':'mp4','video/webm':'webm','video/quicktime':'mov','video/3gpp':'3gp','video/x-m4v':'m4v'}[mime],id=crypto.randomUUID(),now=Date.now(),ck=chatKey(b.me,to),path=ck+'/videos/'+id+'.'+ext;
      try{
        const signed=await sb('/object/upload/sign/'+PHOTO_BUCKET+'/'+path.split('/').map(encodeURIComponent).join('/'),{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
        let uploadUrl=String(signed.url||'');if(!uploadUrl)throw new Error('Supabase не вернул адрес загрузки');
        if(!/^https?:\/\//i.test(uploadUrl))uploadUrl=SB+'/storage/v1'+(uploadUrl.startsWith('/')?uploadUrl:'/'+uploadUrl);
        if(signed.token&&!uploadUrl.includes('token='))uploadUrl+=(uploadUrl.includes('?')?'&':'?')+'token='+encodeURIComponent(signed.token);
        db.videos[id]={id,path,chat:ck,from:String(b.me),to,retention,mime,size,createdAt:now,expiresAt:now+(retention==='week'?7:1)*86400000,uploaded:false};save();
        res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({id,uploadUrl,expiresAt:db.videos[id].expiresAt}));return;
      }catch(e){res.writeHead(502,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Не удалось подготовить загрузку видео'}));console.log('video prepare:',e.message);return}
    }
    if(u.pathname==='/videos/complete'){
      const id=String(b.id||''),v=db.videos[id];if(!v||v.from!==String(b.me)){res.writeHead(404).end();return}
      v.uploaded=true;v.uploadedAt=Date.now();save();res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({ok:true,id}));return;
    }
    if(u.pathname==='/videos/url'){
      const id=String(b.id||''),v=db.videos[id],who=String(b.me);
      if(!v||!v.uploaded||v.expiresAt<=Date.now()||![v.from,v.to].includes(who)){res.writeHead(404).end();return}
      try{
        const signed=await sb('/object/sign/'+PHOTO_BUCKET+'/'+v.path.split('/').map(encodeURIComponent).join('/'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({expiresIn:3600})});
        const raw=String(signed.signedURL||signed.signedUrl||''),url=/^https?:\/\//i.test(raw)?raw:SB+'/storage/v1'+(raw.startsWith('/')?raw:'/'+raw);
        res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({url}));return;
      }catch(e){res.writeHead(502).end();console.log('video url:',e.message);return}
    }
    if(u.pathname==='/photos/prepare'){
      if(!SB||!SBK){res.writeHead(503,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Хранилище фотографий пока не настроено'}));return}
      const to=String(b.to||''),retention=['permanent','week','day'].includes(b.retention)?b.retention:'day';
      const mime=String(b.mime||''),size=Number(b.size)||0;
      if(!validPhone(to)||to===String(b.me)||!Object.prototype.hasOwnProperty.call(db.users,to)){res.writeHead(400).end(JSON.stringify({error:'Контакт не найден'}));return}
      if((db.blocks[b.me]&&db.blocks[b.me][to])||(db.blocks[to]&&db.blocks[to][b.me])){res.writeHead(403).end(JSON.stringify({error:'Нельзя отправить фотографию этому контакту'}));return}
      if(!/^image\/(jpeg|png|webp|gif)$/.test(mime)||size<1||size>8*1024*1024){res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Можно отправить изображение JPG, PNG, WEBP или GIF размером до 8 МБ'}));return}
      await cleanupPhotos();
      const ck=chatKey(b.me,to),now=Date.now(),active=Object.values(db.photos).filter(p=>p&&p.chat===ck&&(!p.expiresAt||p.expiresAt>now));
      if(retention==='permanent'&&active.filter(p=>p.retention==='permanent').length>=5){res.writeHead(409,{'Content-Type':'application/json'}).end(JSON.stringify({error:'В этом чате уже есть 5 постоянных фотографий'}));return}
      if(retention==='week'&&active.filter(p=>p.retention==='week').length>=5){res.writeHead(409,{'Content-Type':'application/json'}).end(JSON.stringify({error:'В этом чате уже есть 5 фотографий на неделю'}));return}
      const ext={ 'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif'}[mime],id=crypto.randomUUID(),path=ck+'/'+id+'.'+ext;
      try{
        const signed=await sb('/object/upload/sign/'+PHOTO_BUCKET+'/'+path.split('/').map(encodeURIComponent).join('/'),{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
        let uploadUrl=String(signed.url||'');
        if(!uploadUrl)throw new Error('Supabase не вернул адрес загрузки');
        if(!/^https?:\/\//i.test(uploadUrl))uploadUrl=SB+'/storage/v1'+(uploadUrl.startsWith('/')?uploadUrl:'/'+uploadUrl);
        if(signed.token&&!uploadUrl.includes('token=')){uploadUrl+=(uploadUrl.includes('?')?'&':'?')+'token='+encodeURIComponent(signed.token)}
        db.photos[id]={id,path,chat:ck,from:String(b.me),to,retention,mime,size,createdAt:now,expiresAt:retention==='permanent'?null:now+(retention==='week'?7:1)*86400000,uploaded:false};
        save();
        res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({id,path,uploadUrl,expiresAt:db.photos[id].expiresAt}));return;
      }catch(e){res.writeHead(502,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Не удалось подготовить загрузку фотографии'}));console.log('photo prepare:',e.message);return}
    }
    if(u.pathname==='/photos/complete'){
      const id=String(b.id||''),p=db.photos[id];
      if(!p||p.from!==String(b.me)){res.writeHead(404).end();return}
      p.uploaded=true;p.uploadedAt=Date.now();save();
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({ok:true,id}));return;
    }
    if(u.pathname==='/photos/url'){
      const id=String(b.id||''),p=db.photos[id],who=String(b.me);
      if(!p||!p.uploaded||p.expiresAt&&p.expiresAt<=Date.now()||![p.from,p.to].includes(who)){res.writeHead(404).end();return}
      try{
        const signed=await sb('/object/sign/'+PHOTO_BUCKET+'/'+p.path.split('/').map(encodeURIComponent).join('/'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({expiresIn:3600})});
        const u2=String(signed.signedURL||signed.signedUrl||'');
        const url=/^https?:\/\//i.test(u2)?u2:SB+'/storage/v1'+(u2.startsWith('/')?u2:'/'+u2);
        res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({url}));return;
      }catch(e){res.writeHead(502).end();console.log('photo url:',e.message);return}
    }
    if(u.pathname==='/photos/delete'){
      const id=String(b.id||''),p=db.photos[id];
      if(!p||p.from!==String(b.me)){res.writeHead(404).end();return}
      try{await sb('/object/'+PHOTO_BUCKET,{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({prefixes:[p.path]})});delete db.photos[id];save();res.end('ok');return}
      catch(e){res.writeHead(502).end();console.log('photo delete:',e.message);return}
    }
    if(u.pathname==='/auth/logout'){
      const u=db.users[b.me],h=hashToken(b.tok);if(u&&typeof u==='object'&&Array.isArray(u.tokenHashes)){u.tokenHashes=u.tokenHashes.filter(x=>x!==h);save()}res.end('ok');return;
    }
    if(u.pathname==='/profile/get'){
      const phone=String(b.phone||'');if(!validPhone(phone)){res.writeHead(400).end();return}
      const profile=db.profiles[phone]||{},user=db.users[phone];
      const name=String(profile.name||(user&&typeof user==='object'?user.name:'')||'').slice(0,30);
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({phone,name,avatar:typeof profile.avatar==='string'?profile.avatar:'',about:typeof profile.about==='string'?profile.about:''}));return;
    }
    if(u.pathname==='/profile/update'){
      const name=String(b.name||'').trim().slice(0,30),avatar=String(b.avatar||''),about=String(b.about||'').trim().slice(0,160);
      if(avatar.length>120000||(avatar&&!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(avatar))){res.writeHead(400).end('invalid avatar');return}
      db.profiles[b.me]={...(db.profiles[b.me]||{}),name,avatar,about,updatedAt:Date.now()};
      if(db.users[b.me]&&typeof db.users[b.me]==='object')db.users[b.me].name=name;
      save();res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({phone:b.me,name,avatar,about}));return;
    }
    if(u.pathname==='/presence'){
      const now=Date.now();livePresence[b.me]=now;
      const saved=Number(db.presence[b.me])||0;
      if(now-saved>=5*60*1000){db.presence[b.me]=now;save()}
      res.end('ok');return;
    }
    if(u.pathname==='/presence/list'){
      const phones=Array.isArray(b.phones)?b.phones.slice(0,100).map(String).filter(x=>validPhone(x)&&x!==b.me):[];
      const now=Date.now(),out={};for(const phone of phones){const liveTs=Number(livePresence[phone])||0,ts=Math.max(Number(db.presence[phone])||0,liveTs);out[phone]={lastSeen:ts,online:!!liveTs&&now-liveTs<90000};}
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

    if(u.pathname==='/groups/create'){
      const name=String(b.name||'').trim().slice(0,40);
      const members=Array.isArray(b.members)?[...new Set(b.members.map(x=>String(x)).filter(x=>validPhone(x)&&x!==String(b.me)))].slice(0,49):[];
      if(name.length<2||members.length<1){res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Укажите название и хотя бы одного участника'}));return}
      if(members.some(phone=>!Object.prototype.hasOwnProperty.call(db.users,phone))){res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Некоторые участники ещё не зарегистрированы в Snichat'}));return}
      const id=crypto.randomUUID(),now=Date.now();
      db.groups[id]={id,name,owner:String(b.me),members:[String(b.me),...members],createdAt:now,updatedAt:now};
      save();res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({group:db.groups[id]}));return;
    }
    if(u.pathname==='/groups/list'){
      const groups=Object.values(db.groups||{}).filter(g=>g&&Array.isArray(g.members)&&g.members.includes(String(b.me)));
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({groups}));return;
    }
    if(u.pathname==='/groups/manage'){
      const id=String(b.groupId||''),g=db.groups[id],action=String(b.action||'');
      if(!g||!Array.isArray(g.members)||!g.members.includes(String(b.me))){res.writeHead(404).end();return}
      if(action==='leave'){
        if(String(g.owner).replace(/\D/g,'')===String(b.me).replace(/\D/g,'')){res.writeHead(403,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Создатель группы не может выйти'}));return}
        g.members=g.members.filter(x=>x!==String(b.me));g.updatedAt=Date.now();save();
        res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({ok:true,group:g}));return;
      }
      if(String(g.owner).replace(/\D/g,'')!==String(b.me).replace(/\D/g,'')){res.writeHead(403,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Управлять группой может только создатель'}));return}
      if(action==='delete'){
        const mediaStores=[db.photos,db.videos,db.audios],paths={};
        for(const store of mediaStores)for(const [assetId,asset] of Object.entries(store||{})){
          if(asset&&asset.groupId===id){const bucket=store===db.audios?AUDIO_BUCKET:PHOTO_BUCKET;(paths[bucket]||(paths[bucket]=[])).push(asset.path);delete store[assetId]}
        }
        delete db.groups[id];save();
        if(SB&&SBK)for(const [bucket,items] of Object.entries(paths))for(let n=0;n<items.length;n+=100){
          try{await sb('/object/'+bucket,{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({prefixes:items.slice(n,n+100)})})}
          catch(e){console.log('group media cleanup deferred:',e.message)}
        }
        res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({ok:true}));return;
      }
      if(action==='rename'){
        const name=String(b.name||'').trim().slice(0,40);
        if(name.length<2){res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Название должно содержать хотя бы 2 символа'}));return}
        g.name=name;
      }else if(action==='add'){
        const phone=String(b.phone||'');
        if(!validPhone(phone)||!Object.prototype.hasOwnProperty.call(db.users,phone)){res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Пользователь не найден в Snichat'}));return}
        if(!g.members.includes(phone)){if(g.members.length>=50){res.writeHead(409,{'Content-Type':'application/json'}).end(JSON.stringify({error:'В группе максимум 50 участников'}));return}g.members.push(phone)}
      }else if(action==='remove'){
        const phone=String(b.phone||'');
        if(phone===g.owner){res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Нельзя удалить создателя группы'}));return}
        g.members=g.members.filter(x=>x!==phone);
      }else{res.writeHead(400).end();return}
      g.updatedAt=Date.now();save();
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({ok:true,group:g}));return;
    }
    if(u.pathname==='/groups/media/prepare'){
      const gid=String(b.groupId||''),from=String(b.me||''),kind=String(b.kind||''),mime=String(b.mime||''),size=Number(b.size)||0,retention=['week','day','permanent'].includes(b.retention)?b.retention:'day';
      if(!groupMember(gid,from)){res.writeHead(403).end();return}
      if(!SB||!SBK){res.writeHead(503,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Хранилище медиа не настроено'}));return}
      const rules={photo:{bucket:PHOTO_BUCKET,store:db.photos,max:8*1024*1024,ok:/^image\/(jpeg|png|webp|gif)$/i,ext:{'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif'}},video:{bucket:PHOTO_BUCKET,store:db.videos,max:50*1024*1024,ok:/^video\/(mp4|webm|quicktime|3gpp|x-m4v)$/i,ext:{'video/mp4':'mp4','video/webm':'webm','video/quicktime':'mov','video/3gpp':'3gp','video/x-m4v':'m4v'}},audio:{bucket:AUDIO_BUCKET,store:db.audios,max:15*1024*1024,ok:/^audio\/(webm|ogg|mp4|mpeg|wav|x-m4a)(;.*)?$/i,ext:null}};
      const rule=rules[kind];if(!rule||!rule.ok.test(mime)||size<1||size>rule.max){res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Неподдерживаемый формат или размер файла'}));return}
      const ext=kind==='audio'?(/mp4|m4a/.test(mime)?'m4a':/ogg/.test(mime)?'ogg':/mpeg/.test(mime)?'mp3':/wav/.test(mime)?'wav':'webm'):rule.ext[mime];
      const id=crypto.randomUUID(),now=Date.now(),path=groupChatKey(gid)+'/'+kind+'s/'+id+'.'+ext,expiresAt=kind==='audio'?now+86400000:kind==='photo'&&retention==='permanent'?null:now+(retention==='week'?7:1)*86400000;
      try{const signed=await sb('/object/upload/sign/'+rule.bucket+'/'+path.split('/').map(encodeURIComponent).join('/'),{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});let uploadUrl=String(signed.url||'');if(!uploadUrl)throw new Error('No upload URL');if(!/^https?:\/\//i.test(uploadUrl))uploadUrl=SB+'/storage/v1'+(uploadUrl.startsWith('/')?uploadUrl:'/'+uploadUrl);if(signed.token&&!uploadUrl.includes('token='))uploadUrl+=(uploadUrl.includes('?')?'&':'?')+'token='+encodeURIComponent(signed.token);
      rule.store[id]={id,path,chat:groupChatKey(gid),groupId:gid,from,mime:mime.split(';')[0],size,retention,createdAt:now,expiresAt,uploaded:false};save();res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({id,uploadUrl}));return}catch(e){res.writeHead(502).end(JSON.stringify({error:'Не удалось подготовить загрузку'}));console.log('group media prepare:',e.message);return}
    }
    if(u.pathname==='/groups/media/complete'){
      const gid=String(b.groupId||''),from=String(b.me||''),id=String(b.id||''),kind=String(b.kind||''),store=kind==='photo'?db.photos:kind==='video'?db.videos:kind==='audio'?db.audios:null,asset=store&&store[id];
      if(!groupMember(gid,from)||!asset||asset.groupId!==gid||asset.from!==from){res.writeHead(404).end();return}asset.uploaded=true;asset.uploadedAt=Date.now();save();res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({ok:true,id}));return
    }
    if(u.pathname==='/groups/media/url'){
      const gid=String(b.groupId||''),who=String(b.me||''),id=String(b.id||''),kind=String(b.kind||''),store=kind==='photo'?db.photos:kind==='video'?db.videos:kind==='audio'?db.audios:null,asset=store&&store[id];
      if(!groupMember(gid,who)||!asset||!asset.uploaded||asset.groupId!==gid||asset.expiresAt&&asset.expiresAt<=Date.now()){res.writeHead(404).end();return}
      const bucket=kind==='audio'?AUDIO_BUCKET:PHOTO_BUCKET;try{const signed=await sb('/object/sign/'+bucket+'/'+asset.path.split('/').map(encodeURIComponent).join('/'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({expiresIn:3600})});const raw=String(signed.signedURL||signed.signedUrl||''),url=/^https?:\/\//i.test(raw)?raw:SB+'/storage/v1'+(raw.startsWith('/')?raw:'/'+raw);res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({url}));return}catch(e){res.writeHead(502).end();console.log('group media url:',e.message);return}
    }
    if(u.pathname==='/groups/send'){
      const id=String(b.groupId||''),g=db.groups[id],from=String(b.me||''),text=typeof b.text==='string'?b.text.slice(0,1000):'';
      if(!g||!Array.isArray(g.members)||!g.members.includes(from)){res.writeHead(403,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Вы больше не состоите в этой группе'}));return}
      const media=['photoId','videoId','audioId'].filter(k=>b[k]);if(media.length>1){res.writeHead(400).end();return}
      for(const k of media){const store=k==='photoId'?db.photos:k==='videoId'?db.videos:db.audios,asset=store&&store[String(b[k])];if(!asset||!asset.uploaded||asset.groupId!==id||asset.from!==from||asset.expiresAt&&asset.expiresAt<=Date.now()){res.writeHead(400).end();return}}
      if(!b.id||(!text.trim()&&!media.length)){res.writeHead(400).end();return}
      if(!await limited('group-send|'+from,120,60*1000)){res.writeHead(429,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Слишком часто отправляете сообщения. Подождите минуту.'}));return}
      lastMessageTs=Math.max(Date.now(),lastMessageTs+1);
      const m={from,name:String(b.name||'').slice(0,30),id:String(b.id).slice(0,40),text,photoId:b.photoId||null,videoId:b.videoId||null,audioId:b.audioId||null,replyTo:b.replyTo&&typeof b.replyTo==='object'?{id:String(b.replyTo.id||'').slice(0,60),text:String(b.replyTo.text||'').slice(0,180)}:null,groupId:id,groupName:g.name,ts:lastMessageTs};
      const historyKey=JSON.stringify(['g:'+id,from,m.id]);
      if(!db.messageHistory[historyKey])db.messageHistory[historyKey]={chat:'g:'+id,from,id:m.id,text:m.text,photoId:m.photoId,videoId:m.videoId,audioId:m.audioId,ts:m.ts,deleted:false};
      for(const to of g.members){
        if(to===from)continue;
        const box=db.inbox[to]=db.inbox[to]||[];
        if(!box.some(x=>x.id===m.id&&x.from===from&&x.groupId===id)){
          box.push(m);if(box.length>300)box.shift();
          (live[to]||[]).forEach(r=>r.write('event: m\\ndata: '+JSON.stringify(m)+'\\n\\n'));
          pushTo(to,m);
        }
      }
      save();res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({ok:true,ts:m.ts}));return;
    }

    if(u.pathname==='/send'){
      const to=String(b.to||''),from=String(b.me||'');
      if(!validPhone(to)||(!b.photoId&&!b.audioId&&!b.videoId&&typeof b.text!=='string')||!b.id){res.writeHead(400).end();return}
      if(b.photoId){const ph=db.photos[String(b.photoId)];if(!ph||!ph.uploaded||ph.chat!==chatKey(from,to)||ph.expiresAt&&ph.expiresAt<=Date.now()||![ph.from,ph.to].includes(from)){res.writeHead(400).end();return}}
      if(b.audioId){const au=db.audios[String(b.audioId)];if(!au||!au.uploaded||au.chat!==chatKey(from,to)||au.expiresAt<=Date.now()||![au.from,au.to].includes(from)){res.writeHead(400).end();return}}
      if(b.videoId){const v=db.videos[String(b.videoId)];if(!v||!v.uploaded||v.chat!==chatKey(from,to)||v.expiresAt<=Date.now()||![v.from,v.to].includes(from)){res.writeHead(400).end();return}}
      db.blocks=db.blocks||{};
      if((db.blocks[from]&&db.blocks[from][to])||(db.blocks[to]&&db.blocks[to][from])){res.writeHead(403,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Нельзя отправить сообщение этому контакту'}));return}
      lastMessageTs=Math.max(Date.now(),lastMessageTs+1);const m={from:b.me,name:String(b.name||'').slice(0,30),id:String(b.id).slice(0,40),text:typeof b.text==='string'?b.text.slice(0,4000):'',photoId:b.photoId?String(b.photoId):null,audioId:b.audioId?String(b.audioId):null,videoId:b.videoId?String(b.videoId):null,replyTo:b.replyTo&&typeof b.replyTo==='object'?{id:String(b.replyTo.id||'').slice(0,60),text:String(b.replyTo.text||'').slice(0,180)}:null,ts:lastMessageTs};
      const historyKey=JSON.stringify([chatKey(from,to),from,m.id]);
      if(!db.messageHistory[historyKey])db.messageHistory[historyKey]={chat:chatKey(from,to),from,id:m.id,text:m.text,photoId:m.photoId,videoId:m.videoId,audioId:m.audioId,ts:m.ts,deleted:false};
      const box=db.inbox[to]=db.inbox[to]||[];
      if(!box.some(x=>x.id===m.id&&x.from===m.from)){box.push(m);if(box.length>200)box.shift();save();
        (live[to]||[]).forEach(r=>r.write('event: m\ndata: '+JSON.stringify(m)+'\n\n'));pushTo(to,m)}
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({ok:true,ts:m.ts}));return}
    if(u.pathname==='/ack'){const ids=new Set((b.ids||[]).map(String));const from=String(b.from||''),groupId=String(b.groupId||'');db.inbox[b.me]=(db.inbox[b.me]||[]).filter(m=>!(ids.has(m.id)&&(groupId?m.groupId===groupId:!m.groupId&&String(m.from)===from)));if(validPhone(from)){(live[from]||[]).forEach(r=>ids.forEach(id=>r.write('event: d\ndata: '+JSON.stringify({phone:groupId?'g:'+groupId:b.me,id})+'\n\n')))}save();res.end('ok');return}
    if(u.pathname==='/message/edit'||u.pathname==='/message/delete'){
      const from=String(b.me||''),id=String(b.id||'').slice(0,40),groupId=String(b.groupId||''),to=String(b.to||'');
      const chat=groupId?'g:'+groupId:chatKey(from,to),key=JSON.stringify([chat,from,id]),item=db.messageHistory[key];
      const fail=(status,msg)=>{res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify({error:msg}))};
      if(!id||(!groupId&&!validPhone(to)))return fail(400,'Некорректное сообщение');
      if(groupId){const g=db.groups[groupId];if(!g||!g.members.includes(from))return fail(403,'Нет доступа к группе')}
      else if((db.blocks[from]&&db.blocks[from][to])||(db.blocks[to]&&db.blocks[to][from]))return fail(403,'Нет доступа к переписке');
      if(!item||item.deleted)return fail(404,'Сообщение не найдено');
      if(item.from!==from||item.photoId||item.videoId||item.audioId)return fail(403,'Можно изменять только свои текстовые сообщения');
      const deleting=u.pathname==='/message/delete';
      if(deleting){item.deleted=true;item.text='';}
      else{const next=typeof b.text==='string'?b.text.trim().slice(0,1000):'';if(!next)return fail(400,'Введите текст');item.text=next;item.edited=true;}
      const recipients=groupId?(db.groups[groupId].members||[]):[from,to];
      for(const member of recipients){
        (db.inbox[member]||[]).forEach(m=>{if(m.id===id&&m.from===from&&(groupId?m.groupId===groupId:!m.groupId)){m.text=item.text;m.deleted=item.deleted;m.edited=!!item.edited}});
        (live[member]||[]).forEach(r=>r.write('event: '+(deleting?'x':'e')+'\ndata: '+JSON.stringify({chat,id,from,text:item.text,deleted:item.deleted,edited:!!item.edited})+'\n\n'));
      }
      save();res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({ok:true}));return;
    }
    if(u.pathname==='/read'){const phone=String(b.phone||''),ids=(Array.isArray(b.ids)?b.ids:[]).map(String).slice(0,200);if(phone.startsWith('g:')){const g=db.groups[phone.slice(2)];if(g&&g.members.includes(String(b.me))){g.members.filter(x=>x!==String(b.me)).forEach(member=>(live[member]||[]).forEach(r=>r.write('event: r\ndata: '+JSON.stringify({phone,ids})+'\n\n')))}}else if(validPhone(phone)&&ids.length){(live[phone]||[]).forEach(r=>r.write('event: r\ndata: '+JSON.stringify({phone:b.me,ids})+'\n\n'))}res.end('ok');return}
    if(u.pathname==='/sub'){if(b.sub&&b.sub.endpoint){db.subs[b.me]=b.sub;save()}res.end('ok');return}
    res.writeHead(404).end();return;
  }
  if(req.method==='GET'&&u.pathname==='/.well-known/assetlinks.json'){fs.readFile(path.join(__dirname,'assetlinks.json'),(e,d)=>{if(e){res.writeHead(404).end('not found');return}res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-cache'});res.end(d)});return}
  const nm=u.pathname==='/'?'index.html':path.basename(u.pathname);
  if(!['index.html','sw.js','manifest.json','backup.html','keygen.html'].includes(nm)){res.writeHead(404).end('not found');return}
  const f=path.join(__dirname,nm);
  fs.readFile(f,(e,d)=>{if(e){res.writeHead(404).end('not found');return}res.writeHead(200,{'Content-Type':MIME[path.extname(f)]||'application/octet-stream','Cache-Control':'no-cache'});res.end(d)});
});
boot();
