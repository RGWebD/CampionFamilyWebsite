// Local stand-in for Supabase: real Postgres + PostgREST for data, small shims for sign-in and storage (storage checks real RLS).
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
const require = createRequire(process.env.MODS + '/'); const { Client, Pool } = require('pg'); const jwt = require('jsonwebtoken');
const SECRET = 'local-test-secret-local-test-secret-1234', ROOT = new URL('../docs/', import.meta.url).pathname;
const pool = new Pool({ host: '/tmp/pgsock', user: 'postgres', database: 'fam' }); const files = new Map(), signed = new Map();
const types = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', png: 'image/png', woff2: 'font/woff2' };
const as = async (tok, sql, args) => { const c = await pool.connect(); try { const cl = tok ? jwt.verify(tok, SECRET) : { role: 'anon' }; await c.query('begin'); await c.query(`set local role ${cl.role === 'authenticated' ? 'authenticated' : 'anon'}`); await c.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify(cl)]); const r = await c.query(sql, args); await c.query('commit'); return r; } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); } };
http.createServer(async (q, s) => {
  const u = new URL(q.url, 'http://x'), chunks = []; for await (const c of q) chunks.push(c); const body = Buffer.concat(chunks);
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
  const send = (c, b, h = {}) => { s.writeHead(c, { 'content-type': 'application/json', ...cors, ...h }); s.end(Buffer.isBuffer(b) || typeof b === 'string' ? b : JSON.stringify(b)); };
  if (q.method === 'OPTIONS') return send(200, '');
  const bearer = (q.headers.authorization || '').replace('Bearer ', ''), tok = bearer.split('.').length === 3 ? bearer : null;
  try {
    if (u.pathname.startsWith('/rest/v1')) {
      const h = { ...q.headers }; delete h.host; delete h.connection; delete h['content-length']; if (!tok) delete h.authorization;
      const r = await fetch('http://127.0.0.1:3999' + u.pathname.slice(8) + u.search, { method: q.method, headers: h, body: body.length ? body : undefined });
      return send(r.status, Buffer.from(await r.arrayBuffer()), { 'content-type': r.headers.get('content-type') || 'application/json' });
    }
    if (u.pathname === '/auth/v1/token') {
      const b = JSON.parse(body); const r = b.refresh_token ? await pool.query('select id,email from auth.users where id=$1', [b.refresh_token]) : await pool.query('select id,email from auth.users where email=$1 and encrypted_password=extensions.crypt($2,encrypted_password)', [b.email, b.password]);
      if (!r.rows[0]) return send(400, { code: 'invalid_credentials', error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
      const user = { ...r.rows[0], aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} };
      return send(200, { access_token: jwt.sign({ sub: user.id, role: 'authenticated', email: user.email, session_id: 'x' }, SECRET, { expiresIn: 3600 }), token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: user.id, user });
    }
    if (u.pathname === '/auth/v1/user') { const c = jwt.verify(tok, SECRET); if (q.method === 'PUT') await pool.query(`update auth.users set encrypted_password=extensions.crypt($1,extensions.gen_salt('bf')) where id=$2`, [JSON.parse(body).password, c.sub]); return send(200, { id: c.sub, email: c.email, aud: 'authenticated' }); }
    if (u.pathname === '/auth/v1/logout') return send(204, '');
    let m;
    if (m = /^\/storage\/v1\/object\/sign\/family$/.exec(u.pathname)) { const out = []; for (const p of JSON.parse(body).paths) { const r = await as(tok, 'select 1 from storage.objects where bucket_id=$1 and name=$2', ['family', p]); if (r.rowCount) { const t = Math.random().toString(36).slice(2); signed.set(t, p); out.push({ path: p, signedURL: `/object/sign/family/${p}?token=${t}`, error: null }); } else out.push({ path: p, signedURL: null, error: 'Either the object does not exist or you do not have access to it' }); } return send(200, out); }
    if (m = /^\/storage\/v1\/object\/sign\/family\/(.+)$/.exec(u.pathname)) { const f = files.get(signed.get(u.searchParams.get('token'))); return f ? send(200, f.b, { 'content-type': f.t, 'accept-ranges': 'none' }) : send(400, {}); }
    if (u.pathname === '/storage/v1/object/family' && q.method === 'DELETE') { for (const p of JSON.parse(body).prefixes) { const r = await as(tok, 'delete from storage.objects where name=$1', [p]); if (r.rowCount) files.delete(p); } return send(200, []); }
    if (m = /^\/storage\/v1\/object\/(?:authenticated\/)?family\/(.+)$/.exec(u.pathname)) {
      const p = decodeURIComponent(m[1]);
      if (q.method === 'GET') { const r = await as(tok, 'select 1 from storage.objects where name=$1', [p]); return r.rowCount ? send(200, files.get(p).b, { 'content-type': files.get(p).t }) : send(404, { message: 'Object not found' }); }
      await as(tok, 'insert into storage.objects(bucket_id,name) values($1,$2)', ['family', p]);
      let b = body, t = q.headers['content-type'] || ''; if (t.includes('multipart')) { const fd = await new Response(body, { headers: { 'content-type': t } }).formData(); for (const v of fd.values()) if (typeof v !== 'string') { b = Buffer.from(await v.arrayBuffer()); t = v.type; } }
      files.set(p, { b, t }); return send(200, { Key: 'family/' + p, path: p, Id: 'x' });
    }
    if (u.pathname.endsWith('/config.js')) return send(200, `window.FAMILY={url:'http://localhost:4000',key:'local'}`, { 'content-type': 'text/javascript' });
    const f = path.join(ROOT, u.pathname === '/' ? 'index.html' : u.pathname); return fs.existsSync(f) ? send(200, fs.readFileSync(f), { 'content-type': types[f.split('.').pop()] || 'text/plain' }) : send(404, '');
  } catch (e) { send(e.code === '42501' ? 403 : 500, { message: e.message, statusCode: '403', error: 'x' }); }
}).listen(4000);
