'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const ROOT = __dirname, PUBLIC_DIR = path.join(ROOT, 'public'), DATA_DIR = path.join(ROOT, 'data');
const PORT = Number(process.env.PORT) || 4173;
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || '';
const COOKIE_NAME = 'entrelinhas_session', SESSION_TTL_SECONDS = 30 * 86400, MAX_BODY_BYTES = 65536;
const MAX_EMAIL_LENGTH = 254, MAX_PASSWORD_BYTES = 1024, MAX_TITLE_LENGTH = 200, MAX_CONTENT_LENGTH = 20000;
const authAttempts = new Map(), refreshFlights = new Map(), AUTH_WINDOW_MS = 15 * 60 * 1000;
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
try { fs.chmodSync(DATA_DIR, 0o700); } catch {}
const db = new DatabaseSync(path.join(DATA_DIR, 'entrelinhas.sqlite'));
db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS cloud_sessions (token_hash TEXT PRIMARY KEY, access_token TEXT NOT NULL, refresh_token TEXT NOT NULL, expires_at INTEGER NOT NULL, user_id TEXT NOT NULL, email TEXT NOT NULL, created_at INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS cloud_sessions_expiry_idx ON cloud_sessions(expires_at);`);
const statements = {
 getSession: db.prepare('SELECT * FROM cloud_sessions WHERE token_hash=? AND created_at+? > ?'),
 putSession: db.prepare('INSERT OR REPLACE INTO cloud_sessions VALUES(?,?,?,?,?,?,?)'),
 delSession: db.prepare('DELETE FROM cloud_sessions WHERE token_hash=?'),
 rotateSession: db.prepare('UPDATE cloud_sessions SET access_token=?,refresh_token=?,expires_at=? WHERE token_hash=? AND refresh_token=?'),
 purge: db.prepare('DELETE FROM cloud_sessions WHERE created_at+? <= ?')
};
function json(res, status, data, headers={}) { const body=JSON.stringify(data); res.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Content-Length':Buffer.byteLength(body),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}); res.end(body); }
function fail(res,status,error) { return json(res,status,{error}); }
function isHttps(req) { return String(req.headers['x-forwarded-proto']||'').split(',')[0].trim()==='https'||!!req.socket.encrypted; }
function cookie(req,token,age) { return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${isHttps(req)?'; Secure':''}`; }
function cookies(header='') { const out={}; for(const p of header.split(';')) { const i=p.indexOf('='); if(i>0) out[p.slice(0,i).trim()]=p.slice(i+1).trim(); } return out; }
function digest(v) { return crypto.createHash('sha256').update(v).digest('hex'); }
function checkOrigin(req) { if(!req.headers.origin)return false; try { const u=new URL(req.headers.origin), proto=String(req.headers['x-forwarded-proto']||'').split(',')[0].trim()==='https'||req.socket.encrypted?'https:':'http:'; return u.host.toLowerCase()===String(req.headers.host||'').toLowerCase()&&u.protocol===proto; } catch { return false; } }
function readBody(req) { return new Promise((resolve,reject)=>{ let n=0,chunks=[]; req.on('data',c=>{n+=c.length;if(n>MAX_BODY_BYTES){reject(Object.assign(Error('Corpo da requisição muito grande.'),{status:413}));req.destroy();}else chunks.push(c);}); req.on('end',()=>{try{resolve(chunks.length?JSON.parse(Buffer.concat(chunks).toString('utf8')):{});}catch{reject(Object.assign(Error('JSON inválido.'),{status:400}));}});req.on('error',reject);}); }
function validCredentials(b) { if(!b||typeof b.email!=='string'||typeof b.password!=='string')return 'Informe email e senha.'; const e=b.email.trim(); if(!e||Buffer.byteLength(e)>MAX_EMAIL_LENGTH||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))return 'Informe um email válido.'; if(!b.password||Buffer.byteLength(b.password)>MAX_PASSWORD_BYTES)return 'Senha inválida.'; return null; }
function validNote(b) { if(!b||typeof b.title!=='string'||typeof b.content!=='string')return 'Informe título e conteúdo como texto.'; if(b.title.length>MAX_TITLE_LENGTH||b.content.length>MAX_CONTENT_LENGTH)return 'A nota excede o limite permitido.'; return null; }
function noteId(p) { const m=/^\/api\/notes\/(\d+)$/.exec(p); if(!m)return null; const n=Number(m[1]); return Number.isSafeInteger(n)&&n>0?n:null; }
function allowAuth(req) { const now=Date.now(), key=req.socket.remoteAddress||'unknown'; for(const [k,v] of authAttempts)if(v.until<=now)authAttempts.delete(k); let x=authAttempts.get(key);if(!x){x={count:0,until:now+AUTH_WINDOW_MS};authAttempts.set(key,x);}return ++x.count<=40; }
function requireConfig() { if(!SUPABASE_URL||!SUPABASE_ANON_KEY)throw Object.assign(Error('Integração ainda não configurada. Defina SUPABASE_URL e SUPABASE_ANON_KEY.'),{status:503}); }
async function sb(pathname,{method='GET',token,body,prefer}={}) { requireConfig(); const headers={'apikey':SUPABASE_ANON_KEY,'Authorization':`Bearer ${token||SUPABASE_ANON_KEY}`,'Accept':'application/json'}; if(body!==undefined)headers['Content-Type']='application/json';if(prefer)headers.Prefer=prefer;
 let r;try{r=await fetch(`${SUPABASE_URL}${pathname}`,{method,headers,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});}catch{throw Object.assign(Error('Não foi possível conectar ao serviço de autenticação.'),{status:502});}
 const text=await r.text();let data={};try{data=text?JSON.parse(text):{};}catch{}
 if(!r.ok){const msg=data.msg||data.message||data.error_description||data.error||'Não foi possível concluir. Verifique os dados e tente novamente.'; const status=r.status===400||r.status===422?400:r.status===401?401:r.status===409?409:r.status===429?429:r.status>=500?502:r.status; throw Object.assign(Error(String(msg)),{status});}return data;
}
function saveSession(req,res,data) { const user=data.user, access=data.access_token, refresh=data.refresh_token;if(!user?.id||!user?.email||!access||!refresh)throw Object.assign(Error('Resposta de autenticação inválida.'),{status:502}); const raw=crypto.randomBytes(32).toString('base64url'),now=Math.floor(Date.now()/1000);statements.purge.run(SESSION_TTL_SECONDS,now);statements.putSession.run(digest(raw),access,refresh,now+Math.min(Number(data.expires_in)||3600,SESSION_TTL_SECONDS),String(user.id),user.email,now);res.setHeader('Set-Cookie',cookie(req,raw,SESSION_TTL_SECONDS)); return {id:user.id,email:user.email}; }
async function refreshSession(req,res,raw,row) {
 const key=digest(raw); let flight=refreshFlights.get(key);
 if(!flight) {
  flight=(async()=>{
   const latest=statements.getSession.get(key,SESSION_TTL_SECONDS,Math.floor(Date.now()/1000)); if(!latest)return null;
   const now=Math.floor(Date.now()/1000);
   if(latest.expires_at>=now+60)return latest;
   try {
    const d=await sb('/auth/v1/token?grant_type=refresh_token',{method:'POST',body:{refresh_token:latest.refresh_token}});
    if(!d.access_token||!d.refresh_token)throw Error('Resposta de renovação inválida.');
    const expiry=now+Math.min(Number(d.expires_in)||3600,SESSION_TTL_SECONDS);
    const changed=statements.rotateSession.run(d.access_token,d.refresh_token,expiry,key,latest.refresh_token);
    return changed.changes ? statements.getSession.get(key,SESSION_TTL_SECONDS,Math.floor(Date.now()/1000)) : statements.getSession.get(key,SESSION_TTL_SECONDS,Math.floor(Date.now()/1000));
   } catch(e) {
    // A rejected/expired refresh token ends the session; network/server errors do not.
    const current=statements.getSession.get(key,SESSION_TTL_SECONDS,Math.floor(Date.now()/1000));
    if(current && current.refresh_token!==latest.refresh_token)return current;
    if(e?.status===400||e?.status===401){if(current)statements.delSession.run(key);return null;}
    throw e;
   }
  })(); refreshFlights.set(key,flight);
 }
 try { const s=await flight; if(s&&s.expires_at>=Math.floor(Date.now()/1000)&&s.created_at+SESSION_TTL_SECONDS>Math.floor(Date.now()/1000))return s; res.setHeader('Set-Cookie',cookie(req,'',0)); return null; }
 finally { if(refreshFlights.get(key)===flight)refreshFlights.delete(key); }
}
async function currentSession(req,res) { const raw=cookies(req.headers.cookie)[COOKIE_NAME];if(!raw||raw.length>128)return null;const now=Math.floor(Date.now()/1000),row=statements.getSession.get(digest(raw),SESSION_TTL_SECONDS,now);if(!row)return null;if(row.expires_at<now+60)return refreshSession(req,res,raw,row);return row; }

function publicUser(s) { return {id:s.user_id,email:s.email}; }
async function serveStatic(req,res,p) { let decoded;try{decoded=decodeURIComponent(p);}catch{return fail(res,400,'Caminho inválido.');}if(decoded.includes('\0')||decoded.includes('\\'))return fail(res,400,'Caminho inválido.');const f=path.resolve(PUBLIC_DIR,decoded==='/'?'index.html':decoded.replace(/^\/+/,''));if(f!==PUBLIC_DIR&&!f.startsWith(PUBLIC_DIR+path.sep))return fail(res,403,'Acesso negado.');try{const st=await fs.promises.stat(f);if(!st.isFile())throw 0;const ext=path.extname(f).toLowerCase(),types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon'};res.writeHead(200,{'Content-Type':types[ext]||'application/octet-stream','Content-Length':st.size,'X-Content-Type-Options':'nosniff','Cache-Control':'no-cache'});fs.createReadStream(f).pipe(res);}catch{return fail(res,404,'Arquivo não encontrado.');} }
async function handle(req,res) { let pathname;try{pathname=new URL(req.url,'http://localhost').pathname;}catch{return fail(res,400,'URL inválida.');}if(!pathname.startsWith('/api/')){if(!['GET','HEAD'].includes(req.method)){res.writeHead(405,{Allow:'GET, HEAD'});return res.end();}return serveStatic(req,res,pathname);}if(req.method==='OPTIONS'){res.writeHead(204,{Allow:'GET, POST, PUT, DELETE, OPTIONS'});return res.end();}if(['POST','PUT','PATCH','DELETE'].includes(req.method)&&!checkOrigin(req))return fail(res,403,'Origem da requisição não permitida.');
 try{
 if(req.method==='POST'&&pathname.startsWith('/api/auth/')&&!allowAuth(req))return fail(res,429,'Muitas tentativas. Aguarde alguns minutos e tente novamente.');
 if(req.method==='POST'&&['/api/auth/register','/api/auth/login'].includes(pathname)){const b=await readBody(req),invalid=validCredentials(b);if(invalid)return fail(res,400,invalid);if(pathname.endsWith('register')&&b.password.length<8)return fail(res,400,'A senha deve ter pelo menos 8 caracteres.');const d=await sb(pathname.endsWith('register')?'/auth/v1/signup':'/auth/v1/token?grant_type=password',{method:'POST',body:{email:b.email.trim().toLowerCase(),password:b.password}});if(!d.access_token){if(pathname.endsWith('register'))return json(res,201,{confirmationRequired:true,message:'Cadastro iniciado. Confirme seu email pelo link enviado; depois, entre com seu email e senha.'});return fail(res,401,'Não foi possível iniciar a sessão. Entre novamente.');}const user=saveSession(req,res,d);return json(res,pathname.endsWith('register')?201:200,{user});}
 if(req.method==='POST'&&pathname==='/api/auth/recover'){const b=await readBody(req);if(typeof b.email!=='string'||!b.email.trim())return fail(res,400,'Informe seu email.');requireConfig();await sb(`/auth/v1/recover${process.env.SUPABASE_REDIRECT_URL?'?'+new URLSearchParams({redirect_to:process.env.SUPABASE_REDIRECT_URL}):''}`,{method:'POST',body:{email:b.email.trim().toLowerCase()}});return json(res,200,{ok:true,message:'Se houver uma conta para este email, você receberá instruções de recuperação.'});}
 if(req.method==='POST'&&pathname==='/api/auth/reset'){const b=await readBody(req);if(typeof b.access_token!=='string'||!b.access_token||typeof b.password!=='string'||Buffer.byteLength(b.password)<8||Buffer.byteLength(b.password)>MAX_PASSWORD_BYTES)return fail(res,400,'Link inválido ou senha com menos de 8 caracteres. Solicite uma nova recuperação.');const d=await sb('/auth/v1/user',{method:'PUT',token:b.access_token,body:{password:b.password}});return json(res,200,{ok:true,message:'Senha atualizada. Entre com sua nova senha.'});}
 if(req.method==='POST'&&pathname==='/api/auth/logout'){const raw=cookies(req.headers.cookie)[COOKIE_NAME];if(raw)statements.delSession.run(digest(raw));res.setHeader('Set-Cookie',cookie(req,'',0));return json(res,200,{ok:true});}
 if(req.method==='GET'&&pathname==='/api/auth/me'){const s=await currentSession(req,res);if(!s)return fail(res,401,'Autenticação necessária.');try{const d=await sb('/auth/v1/user',{token:s.access_token});return json(res,200,{user:{id:d.id,email:d.email}});}catch(e){if(e?.status!==401&&e?.status!==400)throw e;const raw=cookies(req.headers.cookie)[COOKIE_NAME];if(raw)statements.delSession.run(digest(raw));res.setHeader('Set-Cookie',cookie(req,'',0));return fail(res,401,'Sessão expirada. Entre novamente.');}}
 if(pathname==='/api/notes'||pathname.startsWith('/api/notes/')){const s=await currentSession(req,res);if(!s)return fail(res,401,'Autenticação necessária.');const headers={'apikey':SUPABASE_ANON_KEY,'Authorization':`Bearer ${s.access_token}`,'Accept':'application/json'};
 if(req.method==='GET'&&pathname==='/api/notes'){const notes=await sb('/rest/v1/notes?select=id,title,content,updated_at&order=updated_at.desc',{token:s.access_token});return json(res,200,{notes});}
 if(req.method==='POST'&&pathname==='/api/notes'){const b=await readBody(req),invalid=validNote(b);if(invalid)return fail(res,400,invalid);const rows=await sb('/rest/v1/notes?select=id,title,content,updated_at',{method:'POST',token:s.access_token,body:{title:b.title,content:b.content},prefer:'return=representation'});return json(res,201,{note:Array.isArray(rows)?rows[0]:rows});}
 const id=noteId(pathname);if(!id)return fail(res,400,'Identificador de nota inválido.');const filter=`/rest/v1/notes?id=eq.${id}&select=id,title,content,updated_at`;
 if(req.method==='PUT'){const b=await readBody(req),invalid=validNote(b);if(invalid)return fail(res,400,invalid);const rows=await sb(`/rest/v1/notes?id=eq.${id}&select=id,title,content,updated_at`,{method:'PATCH',token:s.access_token,body:{title:b.title,content:b.content,updated_at:new Date().toISOString()},prefer:'return=representation'});if(!Array.isArray(rows)||!rows.length)return fail(res,404,'Nota não encontrada.');return json(res,200,{note:rows[0]});}
 if(req.method==='DELETE'){const rows=await sb(filter,{method:'DELETE',token:s.access_token,prefer:'return=representation'});return Array.isArray(rows)&&rows.length?json(res,200,{ok:true}):fail(res,404,'Nota não encontrada.');}}
 return fail(res,404,'Rota não encontrada.');
 }catch(e){if(e?.status)return fail(res,e.status,e.message);console.error('Erro em requisição API:',e?.message||'desconhecido');return fail(res,500,'Erro interno do servidor.');}}
const server=http.createServer((req,res)=>{handle(req,res).catch(()=>{if(!res.headersSent)fail(res,500,'Erro interno do servidor.');else res.destroy();});});
if(require.main===module)server.listen(PORT,'0.0.0.0',()=>console.log(`Servidor Entrelinhas ouvindo na porta ${PORT}`));
module.exports={server,handle};
