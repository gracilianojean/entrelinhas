'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
process.env.SUPABASE_URL='https://project.test';
process.env.SUPABASE_ANON_KEY='public-anon-test-key';
process.env.SUPABASE_REDIRECT_URL='https://app.example.test/reset?source=mail';
const { handle } = require('../server');
const nativeFetch=global.fetch;

test('Supabase Auth, recuperação e notas PostgREST usam o token do usuário', async (t) => {
  const calls=[]; let notes=[]; const user={id:'11111111-1111-4111-8111-111111111111',email:'ana@example.test'};
  global.fetch=async (url,options={})=>{
    const u=new URL(url); const body=options.body?JSON.parse(options.body):null;
    calls.push({url:u,options,body});
    let status=200,data={};
    if(u.pathname==='/auth/v1/token'&&u.searchParams.get('grant_type')==='password') data={access_token:'user-access-token',refresh_token:'user-refresh-token',expires_in:3600,user};
    else if(u.pathname==='/auth/v1/user'&&options.method==='GET')data=user;
    else if(u.pathname==='/auth/v1/user'&&options.method==='PUT')data=user;
    else if(u.pathname==='/auth/v1/recover'){status=204;}
    else if(u.pathname==='/rest/v1/notes'&&options.method==='GET')data=notes;
    else if(u.pathname==='/rest/v1/notes'&&options.method==='POST'){const n={id:1,...body,updated_at:new Date().toISOString()};notes.push(n);data=[n];status=201;}
    else if(u.pathname==='/rest/v1/notes'&&options.method==='PATCH'){notes=notes.map(n=>String(n.id)===u.searchParams.get('id').replace('eq.','')?{...n,...body}:n);data=notes;}
    else if(u.pathname==='/rest/v1/notes'&&options.method==='DELETE'){data=notes;notes=[];}
    else {status=404;data={message:'Mock route missing'};}
    return new Response(status===204?null:JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
  };
  const server=http.createServer(handle); await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin=`http://127.0.0.1:${server.address().port}`; let cookie='',lastSetCookie='';
  async function request(path,{method='GET',body,auth=true}={}){const headers={};if(['POST','PUT','PATCH','DELETE'].includes(method))headers.Origin=origin;if(body!==undefined)headers['Content-Type']='application/json';if(auth&&cookie)headers.Cookie=cookie;const r=await nativeFetch(origin+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});const set=r.headers.get('set-cookie');if(set){lastSetCookie=set;cookie=set.split(';')[0];}return {status:r.status,data:r.status===204?{}:await r.json()};}
  try{
    let r=await request('/api/auth/login',{method:'POST',body:{email:user.email,password:'password-123'}});assert.equal(r.status,200);assert.equal(r.data.user.id,user.id);assert.match(lastSetCookie,/HttpOnly/);
    r=await request('/api/auth/me');assert.equal(r.status,200);assert.equal(r.data.user.email,user.email);
    r=await request('/api/notes',{method:'POST',body:{title:'Teste',content:'Conteúdo'}});assert.equal(r.status,201);assert.equal(r.data.note.title,'Teste');
    r=await request('/api/notes');assert.equal(r.status,200);assert.equal(r.data.notes.length,1);
    r=await request('/api/notes/1',{method:'PUT',body:{title:'Alterada',content:'Texto'}});assert.equal(r.status,200);
    r=await request('/api/notes/1',{method:'DELETE'});assert.equal(r.status,200);
    r=await request('/api/auth/recover',{method:'POST',body:{email:user.email}});assert.equal(r.status,200);
    const recoveryCall=calls.find(c=>c.url.pathname==='/auth/v1/recover');assert.equal(recoveryCall.url.searchParams.get('redirect_to'),process.env.SUPABASE_REDIRECT_URL);
    r=await request('/api/auth/reset',{method:'POST',body:{access_token:'recovery-token',email:'untrusted@example.test',password:'new-password-123'}});assert.equal(r.status,200);assert.equal(r.data.ok,true);
    assert.equal(calls.some(c=>c.url.pathname==='/auth/v1/token'&&c.url.searchParams.get('grant_type')==='password'&&c.body?.email==='untrusted@example.test'),false);
    const restCalls=calls.filter(c=>c.url.pathname==='/rest/v1/notes');assert.ok(restCalls.length>=4);
    for(const c of restCalls){assert.equal(c.options.headers.apikey,'public-anon-test-key');assert.equal(c.options.headers.Authorization,'Bearer user-access-token');}
    assert.ok(calls.some(c=>c.url.pathname==='/auth/v1/user'&&c.options.headers.Authorization==='Bearer recovery-token'));
  }finally{global.fetch=nativeFetch;}
});

test('token vencido é renovado e login de outro usuário preserva ambas as sessões', async (t) => {
  const tokenUsers = new Map(); let refreshes = 0;
  global.fetch = async (url, options = {}) => {
    const u = new URL(url), body = options.body ? JSON.parse(options.body) : {};
    let data = {}, status = 200;
    if (u.pathname === '/auth/v1/token' && u.searchParams.get('grant_type') === 'password') {
      const ana = body.email.startsWith('ana'), suffix = ana ? 'ana' : 'bia';
      data = { access_token: `${suffix}-access`, refresh_token: `${suffix}-refresh`, expires_in: ana ? 1 : 3600, user: { id: `${suffix}-id`, email: body.email } };
      tokenUsers.set(data.access_token, data.user);
    } else if (u.pathname === '/auth/v1/token' && u.searchParams.get('grant_type') === 'refresh_token') {
      assert.equal(body.refresh_token, 'ana-refresh'); refreshes++;
      data = { access_token: 'ana-access-renewed', refresh_token: 'ana-refresh-renewed', expires_in: 3600, user: { id: 'ana-id', email: 'ana@example.test' } };
      tokenUsers.set(data.access_token, data.user);
    } else if (u.pathname === '/auth/v1/user' && options.method === 'GET') {
      data = tokenUsers.get(String(options.headers.Authorization).replace('Bearer ', '')) || {};
      if (!data.id) status = 401;
    } else { status = 404; data = { message: 'Mock route missing' }; }
    return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  };
  const server = http.createServer(handle); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function login(email) {
    const r = await nativeFetch(origin + '/api/auth/login', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'password-123' }) });
    assert.equal(r.status, 200); return r.headers.get('set-cookie').split(';')[0];
  }
  try {
    const anaCookie = await login('ana@example.test');
    await new Promise(resolve => setTimeout(resolve, 1150));
    const refreshed = await nativeFetch(origin + '/api/auth/me', { headers: { Cookie: anaCookie } });
    assert.equal(refreshed.status, 200); assert.equal((await refreshed.json()).user.id, 'ana-id'); assert.equal(refreshes, 1);
    const biaCookie = await login('bia@example.test');
    const [anaAgain, bia] = await Promise.all([
      nativeFetch(origin + '/api/auth/me', { headers: { Cookie: anaCookie } }),
      nativeFetch(origin + '/api/auth/me', { headers: { Cookie: biaCookie } })
    ]);
    assert.equal(anaAgain.status, 200); assert.equal((await anaAgain.json()).user.email, 'ana@example.test');
    assert.equal(bia.status, 200); assert.equal((await bia.json()).user.email, 'bia@example.test');
  } finally { global.fetch = nativeFetch; }
});
