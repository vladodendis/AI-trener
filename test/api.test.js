import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
// Náhrada za Claude API: overuje tvar požiadavky a vracia pripravené odpovede.
let answer, seen = [];
const stub = http.createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => { const j = JSON.parse(b); seen.push(j); const a = answer(j); res.writeHead(a.status ?? 200, { 'content-type': 'application/json' }); res.end(JSON.stringify(a.status ? { type: 'error', error: { type: 'api_error', message: 'x' } } : { id: 'm', type: 'message', role: 'assistant', model: j.model, stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 }, content: [{ type: 'text', text: JSON.stringify(a) }] })); }); });
await new Promise(r => stub.listen(0, r));
Object.assign(process.env, { ANTHROPIC_API_KEY: 'test', ANTHROPIC_BASE_URL: `http://localhost:${stub.address().port}`, LOGIN_RATE: '1000' });
const { q, one, pool, migrate } = await import('../src/db.js'), { build, ensureAdmin } = await import('../src/app.js'), { work } = await import('../src/ai.js'), { today, weekday, isHealth } = await import('../src/domain.js');
const meals = [{ n: 'Raňajky', t: 'Kaša 70 g', k: 400, p: 20, c: 60, f: 9, l: 8 }], PLAN = { plan: [{ d: weekday(today()), n: 'Drep', km: 0, min: 50, ex: [{ n: 'Drep', s: 2, r: 5, w: 60 }] }], food: { t: meals, v: meals } };
const Q = { goal: 'sila', exp: 'Začiatočník', days: 1, age: 30, h: 180, kg: 80, diet: '', health: '' };
let app;
const as = cookie => async (method, url, payload, headers = {}) => { const r = await app.inject({ method, url, payload, headers: { ...(cookie && { cookie }), ...headers } }); return { code: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body, cookie: r.cookies[0] && `sid=${r.cookies[0].value}` }; };
const anon = as(), tok = l => l.split('/').pop();
const drain = async () => { while (await work()); };
let admin, tA, tB, cl;
before(async () => {
  await q('drop schema public cascade'); await q('create schema public'); await migrate(); await migrate(); app = await build();
  assert.equal((await anon('POST', '/api/login', { admin: true, email: 'a@a.sk', password: 'x' })).code, 409); assert.equal(await ensureAdmin('a@a.sk', 'kratke'), false);
  await ensureAdmin('a@a.sk', 'stare-heslo-1'); await ensureAdmin(' A@a.sk ', 'heslo-admin-1'); await ensureAdmin('a@a.sk', 'heslo-admin-1'); assert.equal((await q(`select 1 from users where role='admin'`)).length, 1);
  admin = as((await anon('POST', '/api/login', { admin: true, email: 'A@a.sk', password: 'heslo-admin-1' })).cookie);
  const mk = async slug => { const r = await admin('POST', '/api/admin/trainers', { slug, name: slug, services: { plan: true, food: true, chat: true, ai: true, sale: true } }); return as((await anon('POST', '/api/link/' + tok(r.body.link), { email: slug + '@t.sk', password: 'heslo-trener-1' })).cookie); };
  tA = await mk('alfa'); tB = await mk('beta'); answer = () => PLAN;
});
after(async () => { await app.close(); await pool.end(); stub.close(); });
const join = async (t, email, extra = {}) => { const l = (await t('POST', '/api/trainer/invite')).body.link; const r = await anon('POST', '/api/link/' + tok(l), { name: 'Klient', email, password: 'heslo-klient-1', consent: true, q: { ...Q, ...extra } }); return { r, l, c: as(r.cookie) }; };

test('pozvánka, prvý plán od AI a jednorazový odkaz', async () => {
  const j = await join(tA, 'k@k.sk'); assert.equal(j.r.code, 200); cl = j.c;
  assert.equal((await anon('GET', '/api/link/' + tok(j.l))).code, 404);
  await drain(); const s = (await cl('GET', '/api/client/state')).body; assert.equal(s.client.plan[0].n, 'Drep');
  assert.equal(seen[0].model, 'claude-opus-5-6'); assert.ok(!JSON.stringify(seen[0]).includes('k@k.sk') && !JSON.stringify(seen[0]).includes('"Klient"'));
});
test('bez súhlasu sa účet nevytvorí a odkaz ostáva platný', async () => {
  const l = (await tA('POST', '/api/trainer/invite')).body.link;
  assert.equal((await anon('POST', '/api/link/' + tok(l), { name: 'X', email: 'x@x.sk', password: 'heslo-klient-1', q: Q })).code, 400);
  assert.equal((await anon('GET', '/api/link/' + tok(l))).code, 200);
});
test('tréner nevidí ani nezmení klienta iného trénera', async () => {
  const id = (await tA('GET', '/api/trainer/state')).body.clients[0].id;
  assert.equal((await tB('GET', '/api/trainer/state')).body.clients.length, 0);
  for (const [m, u, b] of [['GET', '/messages'], ['POST', '/messages', { t: 'x' }], ['PATCH', '', { ai: false }], ['PUT', '/plan', { rev: 1, plan: [], food: {} }], ['POST', '/draft', { ok: true, rev: 1 }], ['POST', '/generate', {}], ['POST', '/link', {}], ['DELETE', '']]) assert.equal((await tB(m, `/api/trainer/clients/${id}${u}`, b)).code, 404, m + u);
  assert.equal((await cl('GET', '/api/trainer/state')).code, 403); assert.equal((await tA('GET', '/api/admin/trainers')).code, 403); assert.equal((await anon('GET', '/api/client/state')).code, 401);
});
test('zdravotné obmedzenie čaká na schválenie trénera', async () => {
  const { c } = await join(tA, 'z@k.sk', { health: 'koleno' }); await drain();
  let s = (await c('GET', '/api/client/state')).body.client; assert.equal(s.plan.length, 0); assert.equal(s.waiting, true); assert.ok(!('draft' in s));
  const k = (await tA('GET', '/api/trainer/state')).body.clients.find(x => x.draft);
  assert.equal((await tA('POST', `/api/trainer/clients/${k.id}/draft`, { ok: true, rev: k.rev - 1 })).code, 409);
  assert.equal((await tA('POST', `/api/trainer/clients/${k.id}/draft`, { ok: true, rev: k.rev })).code, 200);
  assert.equal((await c('GET', '/api/client/state')).body.client.plan.length, 1);
});
test('AI odpovedá v chate, zdravotnú správu odovzdá a stíchne', async () => {
  answer = () => ({ trener: false, text: 'Jasné.' }); await cl('POST', '/api/client/messages', { t: 'Môžem ryžu?' }); await drain();
  assert.equal((await cl('GET', '/api/client/state')).body.messages.at(-1).f, 'ai');
  const n = seen.length; await cl('POST', '/api/client/messages', { t: 'Bolí ma koleno' }); await cl('POST', '/api/client/messages', { t: 'A čo večera?' }); await drain();
  assert.equal(seen.length, n); let k = (await tA('GET', '/api/trainer/state')).body.clients[0]; assert.match(k.ask, /koleno/); assert.equal(k.hold, true);
  await tA('POST', `/api/trainer/clients/${k.id}/messages`, { t: 'Volám ti.' }); k = (await tA('GET', '/api/trainer/state')).body.clients[0]; assert.equal(k.hold, false);
});
test('zápis tréningu pridá váhu raz a oprava ju vráti', async () => {
  const d = today(), w = async () => (await cl('GET', '/api/client/state')).body.client.plan[0].ex[0].w, b = { s: { '0-0': true, '0-1': true }, min: 50, feel: 'ok' };
  await cl('POST', `/api/client/logs/${d}/finish`, b); await cl('POST', `/api/client/logs/${d}/finish`, b); assert.equal(await w(), 62.5);
  await cl('POST', `/api/client/logs/${d}/reopen`); assert.equal(await w(), 60);
  await cl('POST', `/api/client/logs/${d}/finish`, { ...b, feel: 'hard' }); assert.equal(await w(), 60);
  assert.equal((await cl('PUT', '/api/client/logs/2099-01-01', {})).code, 400);
});
test('jedlo, cieľ, pohyb, motivácia a upozornenia', async () => {
  const d = today(), st = async () => (await cl('GET', '/api/client/state')).body; let s = await st(); assert.deepEqual(s.client.target, { k: 400, p: 20, c: 60, f: 9, l: 8 });
  await cl('POST', '/api/client/intake/' + d, { plan: 't0' }); await cl('POST', '/api/client/intake/' + d, { plan: 't0' }); answer = () => ({ n: 'Banán', k: 105, p: 1, c: 27, f: 0, l: 3 });
  const e = (await cl('POST', '/api/client/estimate', { t: 'banán' })).body; await cl('POST', '/api/client/intake/' + d, e); s = await st(); assert.equal(s.client.eat[d].k, 505); assert.equal(s.intake.length, 2);
  assert.equal((await cl('PUT', '/api/client/goal', { goal: { k: 800 } })).code, 400); await cl('PUT', '/api/client/goal', { goal: { k: 2200, p: 150 } }); assert.equal((await st()).client.target.k, 2200); await cl('PUT', '/api/client/goal', { goal: null });
  assert.equal((await tA('POST', '/api/trainer/posts', { title: 'X', video: 'javascript:alert(1)' })).code, 400); await tA('POST', '/api/trainer/posts', { title: 'Vydrž', video: 'https://youtu.be/dQw4w9WgXcQ?t=3' });
  s = await st(); assert.equal(s.posts[0].video, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'); assert.match(s.notes[0].t, /Vydrž/); assert.equal(s.notes.filter(n => /Dnes máš/.test(n.t)).length <= 1, true);
  await cl('POST', '/api/client/notes/read', { id: s.notes[0].id }); assert.ok((await st()).notes.every(n => n.read_at));
  await tB('DELETE', '/api/trainer/posts/' + s.posts[0].id); assert.equal((await st()).posts.length, 1); assert.equal((await tB('GET', '/api/trainer/state')).body.posts.length, 0);
  await cl('POST', '/api/client/moves/' + d, { n: 'Chôdza', min: 30 }); assert.equal((await st()).client.moves[0].min, 30);
  const other = as((await join(tA, 'o@k.sk')).r.cookie); await other('DELETE', '/api/client/intake/' + s.intake[0].id); assert.equal((await st()).intake.length, 2);
});
test('výpadok AI upozorní trénera', async () => {
  answer = () => ({ status: 400 }); await cl('POST', '/api/client/messages', { t: 'Ahoj' });
  for (let i = 0; i < 3; i++) { await drain(); await q('update jobs set run_at=now()'); }
  assert.equal((await one('select count(*)::int n from jobs')).n, 0); assert.match((await tA('GET', '/api/trainer/state')).body.clients[0].ask, /AI neodpovedala/);
});
test('značka, vlastná doména a pozastavenie', async () => {
  const png = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2]).toString('base64');
  assert.equal((await tA('PATCH', '/api/trainer/settings', { name: 'Alfa Gym', color: '#c2185b', logo: png })).code, 200);
  assert.equal((await tA('PATCH', '/api/trainer/settings', { logo: 'data:image/svg+xml;base64,PHN2Zz4=' })).code, 400);
  const t = (await admin('GET', '/api/admin/trainers')).body.trainers.find(x => x.slug === 'alfa'); await admin('PATCH', '/api/admin/trainers/' + t.id, { domain: 'app.alfa.sk' });
  const b = (await anon('GET', '/api/me', undefined, { host: 'app.alfa.sk' })).body.brand; assert.equal(b.name, 'Alfa Gym'); assert.equal((await anon('GET', b.logo)).code, 200);
  await admin('PATCH', '/api/admin/trainers/' + t.id, { active: false }); assert.equal((await tA('GET', '/api/trainer/state')).code, 403); assert.equal((await cl('GET', '/api/client/state')).code, 403);
  await admin('PATCH', '/api/admin/trainers/' + t.id, { active: true });
});
test('cudzia stránka a zlé heslo neprejdú, vymazanie zmaže údaje', async () => {
  assert.equal((await cl('POST', '/api/client/weight', { kg: 80 }, { origin: 'https://zla.sk' })).code, 403);
  assert.equal((await anon('POST', '/api/login', { slug: 'alfa', email: 'k@k.sk', password: 'nespravne-1' })).code, 401);
  assert.equal((await anon('POST', '/api/login', { slug: 'beta', email: 'k@k.sk', password: 'heslo-klient-1' })).code, 401);
  const id = (await tA('GET', '/api/trainer/state')).body.clients[0].id; await tA('DELETE', '/api/trainer/clients/' + id);
  assert.equal((await one('select count(*)::int n from messages where client_id=$1', [id])).n, 0); assert.equal((await cl('GET', '/api/client/state')).code, 401);
});
test('stránka, záujemca, súhlas a bývalý klient', async () => {
  await tA('PATCH', '/api/trainer/settings', { tag: 'Online', packages: [{ n: 'Vedenie', t: 'x', c: [{ l: '1 mesiac', e: 100 }, { l: '2 mesiace naraz', e: '165' }] }] });
  const s = (await anon('GET', '/api/site?slug=alfa')).body; assert.equal(s.packages[0].c[1].e, 165); assert.ok(!('id' in s) && !('rules' in s));
  await anon('POST', '/api/site', { slug: 'alfa', name: 'Eva', email: 'Eva@x.sk', goal: 'Schudnúť', mkt: false }); await anon('POST', '/api/site', { slug: 'alfa', name: 'Eva', email: 'eva@x.sk', mkt: true });
  const l = (await tA('GET', '/api/trainer/state')).body.leads; assert.equal(l.length, 1); assert.equal(l[0].mkt, true); assert.equal((await tB('GET', '/api/trainer/state')).body.leads.length, 0);
  await tB('PATCH', '/api/trainer/leads/' + l[0].id, { status: 'won' }); assert.equal((await tA('GET', '/api/trainer/state')).body.leads.length, 1);
  answer = () => PLAN; const inv = (await tA('POST', '/api/trainer/invite')).body.link, r = await anon('POST', '/api/link/' + tok(inv), { name: 'Eva', email: 'eva@x.sk', password: 'heslo-klient-1', consent: true, mkt: true, q: Q }), c = as(r.cookie); await drain();
  let st = (await tA('GET', '/api/trainer/state')).body; assert.equal(st.leads.length, 0); await tA('PATCH', '/api/trainer/clients/' + st.clients.find(x => x.name === 'Eva').id, { ended: true });
  assert.equal((await c('GET', '/api/client/state')).code, 403); st = (await tA('GET', '/api/trainer/state')).body; assert.equal(st.leads[0].status, 'old');
});
test('rozpoznanie zdravotných správ', () => { for (const t of ['BOLÍ ma chrbát', 'mám závraty', 'pichá ma na hrudi', 'beriem lieky', 'som tehotná']) assert.ok(isHealth(t), t); assert.ok(!isHealth('Koľko bielkovín mám zjesť?')); });
