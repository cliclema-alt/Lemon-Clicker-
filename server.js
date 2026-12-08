// Lemon Clicker server: Roblox OAuth (PKCE), server-side game logic, SQLite, support/refund tickets, admin API.
const express=require('express'),Database=require('better-sqlite3'),crypto=require('crypto'),path=require('path');
const {PORT=3000,BASE_URL='http://localhost:3000',ROBLOX_CLIENT_ID,ROBLOX_CLIENT_SECRET,ADMIN_ROBLOX_ID,DB_PATH='./lemon.db',DEV_LOGIN}=process.env;
const db=new Database(DB_PATH);db.pragma('journal_mode=WAL');
db.exec(`create table if not exists users(id integer primary key,roblox_id text unique,username text,coins real default 0,total real default 0,click_lvl int default 0,cps_lvl int default 0,rebirths int default 0,equipped text default '[]',settings text default '{}',autoclick int default 0,autorebirth int default 0,ac_on int default 0,ar_on int default 0,ar_seen int default 0,last_tick integer,bucket real default 25,bucket_ts integer,last_seen integer,created integer,pet_slots int default 3,banned int default 0,last_gift integer);
create table if not exists pets(user_id int,pet text,n int,primary key(user_id,pet));
create table if not exists sessions(sid text primary key,user_id int,ts integer);
create table if not exists oauth(state text primary key,verifier text,ts integer);
create table if not exists tickets(id integer primary key autoincrement,user_id int,kind text,category text,subject text,status text,data text,created integer,updated integer,user_unread int default 0);
create table if not exists messages(id integer primary key autoincrement,ticket_id int,user_id int,name text,is_admin int,body text,internal int default 0,ts integer);
create table if not exists audit(id integer primary key autoincrement,ts integer,actor text,action text,detail text);
create table if not exists kv(k text primary key,v text);`);
const E=(c,m)=>Object.assign(new Error(m),{code:c});
const kvGet=(k,d)=>{const r=db.prepare('select v from kv where k=?').get(k);return r?JSON.parse(r.v):d};
const kvSet=(k,v)=>db.prepare('insert into kv values(?,?) on conflict(k) do update set v=excluded.v').run(k,JSON.stringify(v));
const log=(actor,action,detail)=>db.prepare('insert into audit(ts,actor,action,detail) values(?,?,?,?)').run(Date.now(),actor,action,detail);

// ---------- Game config (admin-editable, stored in DB) ----------
const DEF={clickBase:50,clickGrowth:1.6,cpsBase:75,cpsGrowth:1.65,rebirthBase:100000,rebirthGrowth:5,rebirthBonus:0.5,autoClickRate:5,
eggs:[
{id:'meadow',name:'Meadow Egg',cost:500,color:'#8ee06a',pets:[['Lemon Bunny','Common',50,0.05],['Sprout Cat','Common',30,0.06],['Mint Fox','Uncommon',12,0.15],['Honey Bear','Rare',6,0.4],['Dew Dragon','Epic',1.8,1.2],['Sun Griffin','Legendary',0.2,4]]},
{id:'golden',name:'Golden Egg',cost:25000,color:'#ffcf33',pets:[['Zest Pup','Uncommon',45,0.3],['Citrus Owl','Rare',30,0.9],['Pulp Panda','Epic',17,2.5],['Rind Phoenix','Legendary',7.5,8],['Lemonade Titan','Mythic',0.5,30]]}]};
const cfg=()=>({...DEF,...kvGet('cfg',{})});
const petInfo=()=>{const m={};for(const e of cfg().eggs)for(const [name,rarity,w,bonus] of e.pets)m[name]={rarity,bonus};return m};
const CI=[1,2,5,10],SI=[1,3,7,15],MAXL=100;
const inc=(t,l)=>l<=4?t[l-1]:Math.round(t[3]*Math.pow(2,l-4));
const sumInc=(t,n)=>{let v=0;for(let i=1;i<=n;i++)v+=inc(t,i);return v};
const baseClick=u=>1+sumInc(CI,u.click_lvl),baseCps=u=>sumInc(SI,u.cps_lvl);
const upCost=(u,t)=>Math.floor(t==='click'?cfg().clickBase*Math.pow(cfg().clickGrowth,u.click_lvl):cfg().cpsBase*Math.pow(cfg().cpsGrowth,u.cps_lvl));
const rebCost=u=>Math.floor(cfg().rebirthBase*Math.pow(cfg().rebirthGrowth,u.rebirths));
const event=()=>{const e=kvGet('event',null);return e&&e.until>Date.now()?e:null};
const petBonus=u=>JSON.parse(u.equipped).reduce((s,p)=>s+(petInfo()[p]?.bonus||0),0);
const mult=u=>(1+cfg().rebirthBonus*u.rebirths)*(1+petBonus(u))*(event()?.mult||1);
const save=u=>db.prepare(`update users set coins=@coins,total=@total,click_lvl=@click_lvl,cps_lvl=@cps_lvl,rebirths=@rebirths,equipped=@equipped,settings=@settings,autoclick=@autoclick,autorebirth=@autorebirth,ac_on=@ac_on,ar_on=@ar_on,ar_seen=@ar_seen,last_tick=@last_tick,bucket=@bucket,bucket_ts=@bucket_ts,last_seen=@last_seen,pet_slots=@pet_slots,banned=@banned,last_gift=@last_gift,username=@username where id=@id`).run(u);
function doRebirth(u){u.coins=0;u.click_lvl=0;u.cps_lvl=0;u.rebirths++}
function tick(u){const now=Date.now(),dt=Math.min(Math.max((now-(u.last_tick||now))/1000,0),43200),m=mult(u);
 let rate=baseCps(u)*m;if(u.autoclick&&u.ac_on)rate+=cfg().autoClickRate*baseClick(u)*m;
 u.coins+=rate*dt;u.total+=rate*dt;u.last_tick=now;u.last_seen=now;
 if(u.autorebirth&&u.ar_on&&u.coins>=rebCost(u))doRebirth(u);return rate}
const userPets=u=>db.prepare('select pet,n from pets where user_id=?').all(u.id).map(r=>({name:r.pet,n:r.n,...(petInfo()[r.pet]||{rarity:'Common',bonus:0})}));
function addPet(uid,pet,n){db.prepare('insert into pets values(?,?,?) on conflict(user_id,pet) do update set n=max(0,n+excluded.n)').run(uid,pet,n);db.prepare('delete from pets where user_id=? and n<=0').run(uid)}
const isAdmin=u=>!!ADMIN_ROBLOX_ID&&u.roblox_id===String(ADMIN_ROBLOX_ID);
function pub(u){const c=cfg(),m=mult(u),GIFT=300000,now=Date.now();
 return{username:u.username,coins:u.coins,total:u.total,clickVal:baseClick(u)*m,cps:baseCps(u)*m+(u.autoclick&&u.ac_on?c.autoClickRate*baseClick(u)*m:0),mult:m,
 rebirths:u.rebirths,rebCost:rebCost(u),nextRebMult:1+c.rebirthBonus*(u.rebirths+1),curRebMult:1+c.rebirthBonus*u.rebirths,
 click:{lvl:u.click_lvl,cost:upCost(u,'click'),next:inc(CI,u.click_lvl+1)},cps_up:{lvl:u.cps_lvl,cost:upCost(u,'cps'),next:inc(SI,u.cps_lvl+1)},
 pets:userPets(u),equipped:JSON.parse(u.equipped),slots:u.pet_slots,autoclick:!!u.autoclick,autorebirth:!!u.autorebirth,ac_on:!!u.ac_on,ar_on:!!u.ar_on,ar_seen:!!u.ar_seen,
 settings:JSON.parse(u.settings),giftIn:Math.max(0,(u.last_gift||now)+GIFT-now),event:event(),announce:kvGet('announce',null),
 unread:db.prepare('select count(*) c from tickets where user_id=? and user_unread=1').get(u.id).c,isAdmin:isAdmin(u),serverTime:now,
 eggs:c.eggs.map(e=>{const t=e.pets.reduce((s,p)=>s+p[2],0);return{id:e.id,name:e.name,cost:e.cost,color:e.color,pets:e.pets.map(p=>({name:p[0],rarity:p[1],bonus:p[3],chance:+(p[2]/t*100).toFixed(2)}))}})}}

// ---------- HTTP plumbing ----------
const app=express();app.disable('x-powered-by');app.set('trust proxy',1);app.get('/health',(q,s)=>s.send('ok'));app.use(express.json({limit:'20kb'}));
app.use((q,s,n)=>{s.set({'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'same-origin','Content-Security-Policy':"default-src 'self';style-src 'self' 'unsafe-inline';img-src 'self' data:;script-src 'self' 'unsafe-inline';connect-src 'self'"});n()});
const ck=h=>Object.fromEntries((h||'').split(';').map(s=>s.trim().split('=')).filter(a=>a[0]).map(a=>[a[0],a.slice(1).join('=')]));
const A=fn=>(q,s)=>{try{if(q.method!=='GET'&&q.get('X-LC')!=='1')throw E(403,'Bad request');const r=fn(q,s);if(r!==undefined)s.json(r)}catch(e){s.status(e.code>=400&&e.code<600?e.code:500).json({error:e.code?e.message:'Server error'});if(!e.code)console.error(e)}};
const P=fn=>A((q,s)=>{const sid=ck(q.headers.cookie).sid;const r=sid&&db.prepare('select user_id,ts from sessions where sid=?').get(sid);if(!r||Date.now()-r.ts>30*864e5)throw E(401,'Not signed in');
 const u=db.prepare('select * from users where id=?').get(r.user_id);if(!u||u.banned)throw E(403,'Account blocked');return fn(q,u,s)});
const AD=fn=>P((q,u,s)=>{if(!isAdmin(u))throw E(403,'Forbidden');return fn(q,u,s)});
const T=db.transaction.bind(db);
const num=(v,min,max)=>{v=Number(v);if(!Number.isFinite(v)||v<min||v>max)throw E(400,'Invalid number');return v};

// ---------- Roblox OAuth (official, PKCE) ----------
const b64=b=>b.toString('base64url');
function startSession(res,uid){const sid=b64(crypto.randomBytes(32));db.prepare('insert into sessions values(?,?,?)').run(sid,uid,Date.now());
 res.append('Set-Cookie',`sid=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${30*86400}${BASE_URL.startsWith('https')?'; Secure':''}`)}
function upsertUser(rid,name){const now=Date.now();let u=db.prepare('select * from users where roblox_id=?').get(rid);
 if(!u){const i=db.prepare('insert into users(roblox_id,username,created,last_tick,last_seen,bucket_ts,last_gift) values(?,?,?,?,?,?,?)').run(rid,name,now,now,now,now,now);u=db.prepare('select * from users where id=?').get(i.lastInsertRowid)}
 else db.prepare('update users set username=? where id=?').run(name,u.id);return u}
app.get('/auth/login',(q,s)=>{if(!ROBLOX_CLIENT_ID)return s.status(500).send('Roblox OAuth is not configured. See README.');
 const state=b64(crypto.randomBytes(16)),ver=b64(crypto.randomBytes(32));db.prepare('delete from oauth where ts<?').run(Date.now()-6e5);db.prepare('insert into oauth values(?,?,?)').run(state,ver,Date.now());
 const p=new URLSearchParams({client_id:ROBLOX_CLIENT_ID,redirect_uri:BASE_URL+'/auth/callback',scope:'openid profile',response_type:'code',state,code_challenge:b64(crypto.createHash('sha256').update(ver).digest()),code_challenge_method:'S256'});
 s.append('Set-Cookie',`oauth_state=${state}; HttpOnly; SameSite=Lax; Path=/auth; Max-Age=600${BASE_URL.startsWith('https')?'; Secure':''}`);
 s.redirect('https://apis.roblox.com/oauth/v1/authorize?'+p)});
app.get('/auth/callback',async(q,s)=>{try{const row=db.prepare('select * from oauth where state=?').get(String(q.query.state||''));if(!row||!q.query.code||ck(q.headers.cookie).oauth_state!==row.state)return s.status(400).send('Login failed');
 db.prepare('delete from oauth where state=?').run(row.state);
 s.append('Set-Cookie','oauth_state=; HttpOnly; SameSite=Lax; Path=/auth; Max-Age=0');
 const tr=await fetch('https://apis.roblox.com/oauth/v1/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:ROBLOX_CLIENT_ID,client_secret:ROBLOX_CLIENT_SECRET,grant_type:'authorization_code',code:String(q.query.code),code_verifier:row.verifier,redirect_uri:BASE_URL+'/auth/callback'})});
 const tok=await tr.json();if(!tok.access_token)return s.status(400).send('Login failed');
 const info=await(await fetch('https://apis.roblox.com/oauth/v1/userinfo',{headers:{Authorization:'Bearer '+tok.access_token}})).json();if(!info.sub)return s.status(400).send('Login failed');
 const u=upsertUser(String(info.sub),String(info.preferred_username||info.name||'Player').slice(0,40));startSession(s,u.id);s.redirect('/')}catch(e){console.error(e);s.status(500).send('Login failed')}});
if(DEV_LOGIN==='1')app.get('/auth/dev',(q,s)=>{const u=upsertUser('dev-'+String(q.query.id||1),String(q.query.name||'Tester').slice(0,40));startSession(s,u.id);s.redirect('/')});
app.post('/auth/logout',A((q,s)=>{const sid=ck(q.headers.cookie).sid;if(sid)db.prepare('delete from sessions where sid=?').run(sid);s.append('Set-Cookie','sid=; Max-Age=0; Path=/');return{ok:1}}));

// ---------- Game API ----------
app.get('/api/state',P((q,u)=>{tick(u);save(u);return pub(u)}));
app.post('/api/click',P((q,u)=>{tick(u);const now=Date.now();u.bucket=Math.min(25,u.bucket+(now-u.bucket_ts)/1000*20);u.bucket_ts=now;
 const n=Math.min(Math.floor(num(q.body.n??0,0,500)),Math.floor(u.bucket));u.bucket-=n;const g=n*baseClick(u)*mult(u);u.coins+=g;u.total+=g;save(u);return pub(u)}));
app.post('/api/buy',P((q,u)=>{const t=q.body.type;if(t!=='click'&&t!=='cps')throw E(400,'Bad type');tick(u);const k=t==='click'?'click_lvl':'cps_lvl';
 if(u[k]>=MAXL)throw E(400,'Max level');const c=upCost(u,t);if(u.coins<c)throw E(400,'Not enough lemons');u.coins-=c;u[k]++;save(u);return pub(u)}));
app.post('/api/rebirth',P((q,u)=>{tick(u);if(u.coins<rebCost(u))throw E(400,'Not enough lemons');doRebirth(u);save(u);return pub(u)}));
app.post('/api/egg',P((q,u)=>{tick(u);const e=cfg().eggs.find(x=>x.id===q.body.id);if(!e)throw E(400,'Unknown egg');const n=Math.floor(num(q.body.count||1,1,10));
 const cost=e.cost*n;if(u.coins<cost)throw E(400,'Not enough lemons');const tot=e.pets.reduce((s,p)=>s+p[2],0),res=[];
 for(let i=0;i<n;i++){let r=crypto.randomInt(0,1e9)/1e9*tot,pick=e.pets[e.pets.length-1];for(const p of e.pets){if(r<p[2]){pick=p;break}r-=p[2]}res.push({name:pick[0],rarity:pick[1],bonus:pick[3]})}
 T(()=>{u.coins-=cost;res.forEach(p=>addPet(u.id,p.name,1));save(u)})();return{results:res,state:pub(u)}}));
app.post('/api/equip',P((q,u)=>{const name=String(q.body.pet),row=db.prepare('select n from pets where user_id=? and pet=?').get(u.id,name);if(!row)throw E(400,'You do not own this pet');
 const eq=JSON.parse(u.equipped);if(q.body.on){if(eq.length>=u.pet_slots)throw E(400,'No free pet slots');if(eq.filter(x=>x===name).length>=row.n)throw E(400,'All copies equipped');eq.push(name)}
 else{const i=eq.indexOf(name);if(i>=0)eq.splice(i,1)}u.equipped=JSON.stringify(eq);tick(u);save(u);return pub(u)}));
app.post('/api/toggle',P((q,u)=>{const on=q.body.on?1:0;tick(u);if(q.body.k==='ac'){if(!u.autoclick)throw E(403,'Auto Click is not unlocked');u.ac_on=on}
 else if(q.body.k==='ar'){if(!u.autorebirth)throw E(403,'Auto Rebirth is not unlocked');if(on)u.ar_seen=1;u.ar_on=on}else throw E(400,'Bad key');save(u);return pub(u)}));
app.post('/api/settings',P((q,u)=>{const b=q.body,s={music:num(b.music??.5,0,1),sfx:num(b.sfx??.7,0,1),muteMusic:!!b.muteMusic,muteSfx:!!b.muteSfx,quality:['low','medium','high'].includes(b.quality)?b.quality:'high',showPets:!!b.showPets,compact:!!b.compact};
 u.settings=JSON.stringify(s);save(u);return{ok:1}}));
app.post('/api/gift',P((q,u)=>{tick(u);const now=Date.now();if(now-u.last_gift<300000)throw E(400,'Gift not ready');const m=mult(u);const g=Math.max(200,baseCps(u)*m*300+baseClick(u)*m*30);
 u.coins+=g;u.total+=g;u.last_gift=now;save(u);return{gift:g,state:pub(u)}}));
app.get('/api/leaderboard',P((q,u)=>{const o={coins:'total desc',rebirths:'rebirths desc,total desc',best:'rebirths desc,total desc'}[q.query.cat]||'total desc';
 return db.prepare(`select username,total,rebirths from users where banned=0 order by ${o} limit 10`).all()}));

// ---------- Support & refund tickets ----------
const CATS=['Account Issues','Missing Progress','Bug Report','Purchase Issues','Other'],BUYS=['Game Pass "Auto Clicker"','Game Pass "+ Pet Slots"','Lemon Plus Access','Other'];
const ST={support:['Open','In Progress','Waiting for User','Resolved'],refund:['Pending','Under Review','Approved','Rejected','Completed']};
const str=(v,max,req=true)=>{v=String(v??'').trim();if(req&&!v)throw E(400,'Please fill in all required fields');if(v.length>max)throw E(400,'Text too long');return v};
const code=t=>(t.kind==='refund'?'LR-':'LC-')+String(t.id).padStart(6,'0');
const tview=(t,extra)=>({id:t.id,code:code(t),kind:t.kind,category:t.category,subject:t.subject,status:t.status,created:t.created,updated:t.updated,unread:!!t.user_unread,...extra});
app.post('/api/tickets',P((q,u)=>{const b=q.body,kind=b.kind==='refund'?'refund':'support',now=Date.now();
 if(db.prepare('select count(*) c from tickets where user_id=? and created>?').get(u.id,now-36e5).c>=5)throw E(429,'Too many requests. Please try again later.');
 let category,subject,body,data={};
 if(kind==='support'){category=CATS.includes(b.category)?b.category:null;if(!category)throw E(400,'Choose a category');subject=str(b.subject,100);body=str(b.body,3000)}
 else{category='Purchase Refund Request';const p=Array.isArray(b.purchases)?b.purchases.filter(x=>BUYS.includes(x)):[];if(!p.length)throw E(400,'Select at least one purchase');
  data={purchases:[...new Set(p)],robloxUsername:str(b.robloxUsername,40)};subject='Refund review: '+data.purchases.join(', ').slice(0,80);body=str(b.body,3000,false)||'(no additional information)'}
 const id=T(()=>{const i=db.prepare('insert into tickets(user_id,kind,category,subject,status,data,created,updated) values(?,?,?,?,?,?,?,?)').run(u.id,kind,category,subject,ST[kind][0],JSON.stringify(data),now,now).lastInsertRowid;
  db.prepare('insert into messages(ticket_id,user_id,name,is_admin,body,ts) values(?,?,?,?,?,?)').run(i,u.id,u.username,0,body,now);return i})();
 return{id,code:code({id,kind}),status:ST[kind][0]}}));
app.get('/api/tickets',P((q,u)=>db.prepare('select * from tickets where user_id=? order by updated desc limit 50').all(u.id).map(t=>tview(t))));
const thread=(id,admin)=>db.prepare(`select name,is_admin,body,ts${admin?',internal':''} from messages where ticket_id=? ${admin?'':'and internal=0'} order by id`).all(id);
app.get('/api/tickets/:id',P((q,u)=>{const t=db.prepare('select * from tickets where id=? and user_id=?').get(+q.params.id,u.id);if(!t)throw E(404,'Not found');
 db.prepare('update tickets set user_unread=0 where id=?').run(t.id);return tview(t,{data:JSON.parse(t.data),messages:thread(t.id,false),statuses:ST[t.kind]})}));
app.post('/api/tickets/:id/reply',P((q,u)=>{const t=db.prepare('select * from tickets where id=? and user_id=?').get(+q.params.id,u.id);if(!t)throw E(404,'Not found');const body=str(q.body.body,3000),now=Date.now();
 if(db.prepare('select count(*) c from messages where ticket_id=? and is_admin=0 and ts>?').get(t.id,now-6e4).c>=5)throw E(429,'Slow down a little');
 db.prepare('insert into messages(ticket_id,user_id,name,is_admin,body,ts) values(?,?,?,?,?,?)').run(t.id,u.id,u.username,0,body,now);
 db.prepare('update tickets set updated=?,status=case when status=? then ? else status end where id=?').run(now,'Waiting for User','Open',t.id);return{ok:1}}));

// ---------- Admin API (server-side check by Roblox User ID) ----------
app.get('/api/admin/stats',AD(()=>({players:db.prepare('select count(*) c from users').get().c,active:db.prepare('select count(*) c from users where last_seen>?').get(Date.now()-3e5).c,
 coins:db.prepare('select coalesce(sum(coins),0) s from users').get().s,rebirths:db.prepare('select coalesce(sum(rebirths),0) s from users').get().s,
 openTickets:db.prepare("select count(*) c from tickets where status in ('Open','Pending','In Progress','Under Review')").get().c,
 recent:db.prepare('select * from audit order by id desc limit 15').all(),config:cfg(),event:event()})));
app.get('/api/admin/players',AD(q=>db.prepare('select id,roblox_id,username,coins,rebirths,last_seen from users where username like ? or roblox_id=? order by last_seen desc limit 30').all('%'+String(q.query.q||'').replace(/[%_]/g,'')+'%',String(q.query.q||''))));
app.get('/api/admin/player/:id',AD(q=>{const u=db.prepare('select * from users where id=?').get(+q.params.id);if(!u)throw E(404,'Not found');
 return{user:u,pets:userPets(u),tickets:db.prepare('select * from tickets where user_id=? order by id desc').all(u.id).map(t=>tview(t))}}));
app.post('/api/admin/player/:id',AD((q,a)=>{const u=db.prepare('select * from users where id=?').get(+q.params.id);if(!u)throw E(404,'Not found');const b=q.body;tick(u);let d='';
 if(b.op==='coins'){const n=num(b.amount,0,1e30);if(b.mode==='give')u.coins+=n;else if(b.mode==='take')u.coins=Math.max(0,u.coins-n);else if(b.mode==='set')u.coins=n;else throw E(400,'Bad mode');d=`${b.mode} ${n}`}
 else if(b.op==='pet'){const n=Math.floor(num(b.n||1,1,1000));if(!petInfo()[b.pet])throw E(400,'Unknown pet');addPet(u.id,b.pet,b.mode==='remove'?-n:n);
  if(b.mode==='remove'){const row=db.prepare('select n from pets where user_id=? and pet=?').get(u.id,b.pet);const have=row?row.n:0,eq=JSON.parse(u.equipped);while(eq.filter(x=>x===b.pet).length>have)eq.splice(eq.indexOf(b.pet),1);u.equipped=JSON.stringify(eq)}d=`${b.mode} ${n}x ${b.pet}`}
 else if(b.op==='stats'){u.click_lvl=Math.floor(num(b.click_lvl,0,MAXL));u.cps_lvl=Math.floor(num(b.cps_lvl,0,MAXL));u.rebirths=Math.floor(num(b.rebirths,0,1e6));u.pet_slots=Math.floor(num(b.pet_slots,1,50));d=`stats ${JSON.stringify(b)}`}
 else if(b.op==='access'){u.autoclick=b.autoclick?1:0;u.autorebirth=b.autorebirth?1:0;if(!u.autoclick)u.ac_on=0;if(!u.autorebirth)u.ar_on=0;d=`autoclick=${u.autoclick} autorebirth=${u.autorebirth}`}
 else if(b.op==='ban'){u.banned=b.on?1:0;d=`banned=${u.banned}`}else throw E(400,'Bad op');
 save(u);log(a.username,'player:'+b.op,`${u.username} (${u.roblox_id}) ${d}`);return{ok:1}}));
app.get('/api/admin/tickets',AD(q=>db.prepare(`select t.*,u.username from tickets t join users u on u.id=t.user_id where t.kind=? order by t.updated desc limit 100`).all(q.query.kind==='refund'?'refund':'support').map(t=>tview(t,{username:t.username}))));
app.get('/api/admin/tickets/:id',AD(q=>{const t=db.prepare('select t.*,u.username,u.roblox_id from tickets t join users u on u.id=t.user_id where t.id=?').get(+q.params.id);if(!t)throw E(404,'Not found');
 return tview(t,{username:t.username,robloxId:t.roblox_id,data:JSON.parse(t.data),messages:thread(t.id,true),statuses:ST[t.kind]})}));
app.post('/api/admin/tickets/:id/reply',AD((q,a)=>{const t=db.prepare('select * from tickets where id=?').get(+q.params.id);if(!t)throw E(404,'Not found');const internal=q.body.internal?1:0,now=Date.now();
 db.prepare('insert into messages(ticket_id,user_id,name,is_admin,body,internal,ts) values(?,?,?,?,?,?,?)').run(t.id,a.id,'Lemon Clicker Team',1,str(q.body.body,3000),internal,now);
 db.prepare('update tickets set updated=?,user_unread=case when ?=1 then user_unread else 1 end where id=?').run(now,internal,t.id);log(a.username,'ticket:reply',code(t)+(internal?' (internal)':''));return{ok:1}}));
app.post('/api/admin/tickets/:id/status',AD((q,a)=>{const t=db.prepare('select * from tickets where id=?').get(+q.params.id);if(!t||!ST[t.kind].includes(q.body.status))throw E(400,'Bad status');
 db.prepare('update tickets set status=?,updated=?,user_unread=1 where id=?').run(q.body.status,Date.now(),t.id);log(a.username,'ticket:status',code(t)+' -> '+q.body.status);return{ok:1}}));
app.post('/api/admin/config',AD((q,a)=>{const c=q.body.config;if(!c||!Array.isArray(c.eggs)||!c.eggs.length)throw E(400,'Invalid config');
 for(const e of c.eggs){if(!e.id||!e.name||!(e.cost>0)||!Array.isArray(e.pets)||!e.pets.length||e.pets.some(p=>!(p[2]>0)||!(p[3]>=0)))throw E(400,'Invalid egg: '+e.id)}
 for(const k of ['clickBase','clickGrowth','cpsBase','cpsGrowth','rebirthBase','rebirthGrowth','rebirthBonus','autoClickRate'])if(!(c[k]>0))throw E(400,'Invalid '+k);
 kvSet('cfg',c);log(a.username,'config:update','game config changed');return{ok:1}}));
app.post('/api/admin/abuse',AD((q,a)=>{const b=q.body;if(b.confirm!==true)throw E(400,'Confirmation required');const now=Date.now();let d='';
 if(b.type==='multiplier'){const m=num(b.mult,1.1,100),min=num(b.minutes,1,120);kvSet('event',{name:str(b.name||'Lemon Rush',40),mult:m,until:now+min*6e4});d=`x${m} for ${min}min`}
 else if(b.type==='announce'){kvSet('announce',{id:now,text:str(b.text,140),fx:null,ts:now});d=b.text}
 else if(b.type==='fx'){if(!['confetti','lemonrain','golden'].includes(b.fx))throw E(400,'Bad effect');kvSet('announce',{id:now,text:b.text?str(b.text,140):'',fx:b.fx,ts:now});d='fx '+b.fx}
 else if(b.type==='bonus'){const n=num(b.amount,1,1e15);db.prepare('update users set coins=coins+?,total=total+? where banned=0').run(n,n);d='bonus '+n+' to everyone'}
 else throw E(400,'Bad type');log(a.username,'ABUSE:'+b.type,d);return{ok:1}}));
app.get('/api/admin/abuse-log',AD(()=>db.prepare("select * from audit where action like 'ABUSE:%' order by id desc limit 50").all()));
app.get('/api/admin/audit',AD(()=>db.prepare('select * from audit order by id desc limit 100').all()));

app.use(express.static(path.join(__dirname,'public')));
app.get('/',(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
app.listen(PORT,()=>console.log('Lemon Clicker on '+BASE_URL));
