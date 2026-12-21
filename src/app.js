import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rate from '@fastify/rate-limit';
import files from '@fastify/static';
import { randomBytes, createHash, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { q, one, tx } from './db.js';
import { GOALS, EXP, FEE, ACTIVITIES, HEALTH_Q, MORE_Q, answers, cleanActivities, hour, str, num, cleanPlan, cleanFood, cleanPackages, macros, goalOf, videoUrl, cleanLog, isHealth, progress, revert, today, validDay, weekday } from './domain.js';
import { vapid, pushHost } from './sched.js';
import { enqueue, note, estimate, escalate, aiReady } from './ai.js';

const sc = promisify(scrypt), sha = t => createHash('sha256').update(String(t)).digest('hex'), token = () => randomBytes(32).toString('base64url');
export const hashPass = async p => { const s = randomBytes(16); return s.toString('hex') + ':' + (await sc(p, s, 64)).toString('hex'); };
// Účet správcu z ADMIN_EMAIL a ADMIN_PASSWORD. Pri zmene hesla v nastaveniach servera sa zmení aj tu.
export async function ensureAdmin(e, p) {
  e = String(e ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || !p || p.length < 10 || p.length > 200) return false;
  const u = await one(`select id,pass from users where role='admin' and email=$1`, [e]);
  if (!u) await q(`insert into users(role,email,pass) values('admin',$1,$2)`, [e, await hashPass(p)]);
  else if (!(await checkPass(p, u.pass))) { await q('update users set pass=$2 where id=$1', [u.id, await hashPass(p)]); await q('delete from sessions where user_id=$1', [u.id]); }
  return true;
}
const DUMMY = await hashPass(token());
const checkPass = async (p, h) => { const [s, k] = h.split(':'); return timingSafeEqual(await sc(p, Buffer.from(s, 'hex'), 64), Buffer.from(k, 'hex')); };
const fail = (code, msg) => { throw Object.assign(new Error(msg), { statusCode: code, expose: true }); };
const pass = p => (typeof p === 'string' && p.length >= 10 && p.length <= 200 ? p : fail(400, 'Heslo musí mať aspoň 10 znakov.'));
const mail = e => { e = str(e, 200).toLowerCase(); return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : fail(400, 'Skontrolujte e-mail.'); };
const uuid = v => (/^[0-9a-f-]{36}$/.test(v) ? v : fail(404, 'Nenašlo sa.'));
const image = (d, max) => { // skutočný typ sa overuje podľa obsahu, nie podľa prípony
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(d ?? ''), b = m && Buffer.from(m[2], 'base64');
  const ok = b && (b.subarray(1, 4).toString() === 'PNG' || (b[0] === 0xff && b[1] === 0xd8) || b.subarray(8, 12).toString() === 'WEBP');
  return ok && b.length <= max ? { type: 'image/' + m[1], b } : fail(400, 'Fotka musí byť PNG, JPG alebo WebP a primerane veľká.');
};
const BILL = ['monthly', 'lifetime', 'client', 'share'];
const SERVICES = ['plan', 'food', 'chat', 'ai', 'sale'], services = s => Object.fromEntries(SERVICES.map(k => [k, !!s?.[k]]));
const PUB = `id,slug,name,color,logo_rev,(logo is not null) has_logo,active,services`;
const pubBrand = t => ({ slug: t.slug, name: t.name, color: t.color, logo: t.has_logo ? `/brand/${t.slug}/logo?v=${t.logo_rev}` : '' });

export async function build(opts = {}) {
  const base = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || 'http://localhost:3000').replace(/\/$/, ''), secure = base.startsWith('https:');
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: process.env.TRUST_PROXY === '1', bodyLimit: 1_500_000 });
  app.removeContentTypeParser('text/plain'); // prijímame iba JSON, cudzí formulár tak nič neodošle
  await app.register(cookie);
  await app.register(rate, { global: true, max: 600, timeWindow: '1 minute' });
  const strict = { config: { rateLimit: { max: Number(process.env.LOGIN_RATE || 10), timeWindow: '5 minutes' } } };
  app.decorateRequest('user', null);
  app.addHook('onRequest', async (req, rep) => {
    rep.headers({ 'content-security-policy': "default-src 'self';img-src 'self' data: blob:;frame-src https://www.youtube-nocookie.com https://player.vimeo.com;style-src 'self' 'unsafe-inline';frame-ancestors 'none';base-uri 'none';form-action 'self'", 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin', ...(secure && { 'strict-transport-security': 'max-age=31536000' }) });
    if (!req.url.startsWith('/api/')) return;
    rep.header('cache-control', 'no-store');
    if (req.method !== 'GET' && req.headers.origin && new URL(req.headers.origin).host !== req.host) fail(403, 'Požiadavka z cudzej stránky.');
    const t = req.cookies.sid;
    if (t) req.user = await one(`select u.id,u.role,u.trainer_id,u.email,c.id client_id,c.ended_at,t.active,t.services from sessions s join users u on u.id=s.user_id
      left join clients c on c.user_id=u.id left join trainers t on t.id=u.trainer_id where s.hash=$1 and s.expires>now()`, [sha(t)]) ?? null;
  });
  app.setErrorHandler((e, req, rep) => {
    const code = e.statusCode ?? 500;
    if (code >= 500) console.error(req.method, req.routeOptions?.url, e);
    rep.code(code).send({ error: e.expose ? e.message : code === 429 ? 'Priveľa pokusov. Skúste to o chvíľu.' : code < 500 ? 'Neplatná požiadavka.' : 'Niečo sa pokazilo. Skúste to znova.' });
  });
  const need = role => async req => {
    if (!req.user) fail(401, 'Prihláste sa.');
    if (req.user.role !== role) fail(403, 'Sem nemáte prístup.');
    if (role !== 'admin' && !req.user.active) fail(403, 'Táto zóna je pozastavená.');
    if (req.user.ended_at) fail(403, 'Spolupráca je ukončená. Napíš svojmu trénerovi, ak chceš pokračovať.');
  };
  const signIn = async (rep, userId) => {
    const t = token();
    await q(`insert into sessions values($1,$2,now()+interval '30 days')`, [sha(t), userId]);
    rep.setCookie('sid', t, { path: '/', httpOnly: true, sameSite: 'lax', secure, maxAge: 2592000 });
  };
  const link = async (kind, trainerId, userId, days) => {
    const t = token();
    await q(`insert into links(hash,kind,trainer_id,user_id,expires) values($1,$2,$3,$4,now()+$5*interval '1 day')`, [sha(t), kind, trainerId, userId, days]);
    return `${base}/pozvanka/${t}`;
  };
  const byHost = async req => one(`select ${PUB} from trainers where domain=$1`, [req.hostname.toLowerCase()]);
  const bySlug = slug => one(`select ${PUB} from trainers where slug=$1`, [str(slug, 40)]);

  // --- verejné
  app.get('/healthz', async () => { await q('select 1'); return { ok: true }; });
  // Caddy sa pýta, pre ktoré domény smie vydať certifikát.
  app.get('/domain-ok', async (req, rep) => { const d = str(req.query.domain, 200).toLowerCase(); return d === new URL(base).hostname || await one('select 1 from trainers where domain=$1 and active', [d]) ? 'ok' : rep.code(404).send('nie'); });
  app.get('/api/me', async req => {
    if (req.user) { const t = req.user.trainer_id && await one(`select ${PUB} from trainers where id=$1`, [req.user.trainer_id]); return { role: req.user.role, email: req.user.email, brand: t ? pubBrand(t) : null }; }
    const t = req.query.slug ? await bySlug(req.query.slug) : await byHost(req);
    return { role: null, brand: t ? pubBrand(t) : null };
  });
  app.get('/brand/:slug/logo', async (req, rep) => {
    const t = await one('select logo,logo_type from trainers where slug=$1', [req.params.slug]);
    if (!t?.logo) return rep.code(404).send();
    return rep.type(t.logo_type).header('cache-control', 'public,max-age=31536000,immutable').send(t.logo);
  });
  app.get('/brand/:slug/manifest.json', async (req, rep) => {
    const t = await bySlug(req.params.slug); if (!t) return rep.code(404).send();
    const b = pubBrand(t);
    return rep.type('application/manifest+json').send(JSON.stringify({ name: b.name, short_name: b.name.slice(0, 12), start_url: `/t/${b.slug}/app`, scope: '/', display: 'standalone', background_color: '#ffffff', theme_color: b.color, icons: b.logo ? [{ src: b.logo, sizes: 'any', purpose: 'any' }] : [] }));
  });
  const siteOf = async (req, slug) => { const t = slug ? await bySlug(slug) : await byHost(req); return t?.active ? one('select id,tag,bio,packages,services from trainers where id=$1', [t.id]).then(s => ({ ...s, brand: pubBrand(t) })) : fail(404, 'Stránka sa nenašla.'); };
  app.get('/api/site', async req => { const { id, services: s, ...t } = await siteOf(req, req.query.slug); return { ...t, sale: !!s.sale }; });
  app.post('/api/site', strict, async req => {
    const b = req.body ?? {}, t = await siteOf(req, b.slug), k = !!b.mkt;
    if (!t.services.sale) fail(403, 'Formulár nie je zapnutý.');
    await q(`insert into leads(trainer_id,name,email,goal,package,mkt,mkt_at) values($1,$2,$3,$4,$5,$6,case when $6 then now() end) on conflict(trainer_id,email) do update set
      name=excluded.name,goal=excluded.goal,package=excluded.package,status='new',touched_at=now(),mkt=leads.mkt or excluded.mkt,mkt_at=coalesce(leads.mkt_at,excluded.mkt_at)`, [t.id, str(b.name, 80) || fail(400, 'Vyplňte meno.'), mail(b.email), str(b.goal, 60), str(b.package, 60), k]);
    return { ok: true };
  });
  app.post('/api/login', strict, async (req, rep) => {
    const b = req.body ?? {}, email = mail(b.email), t = b.admin ? null : b.slug ? await bySlug(b.slug) : await byHost(req);
    const u = b.admin ? await one(`select * from users where role='admin' and email=$1`, [email]) : t && await one('select * from users where trainer_id=$1 and email=$2', [t.id, email]);
    if (b.admin && !u && !await one(`select 1 from users where role='admin'`)) fail(409, 'Správca ešte nie je vytvorený. Na serveri nastavte ADMIN_EMAIL a ADMIN_PASSWORD (aspoň 10 znakov) a appku reštartujte.');
    if (!(await checkPass(String(b.password ?? '').slice(0, 200), u?.pass ?? DUMMY)) || !u) fail(401, 'E-mail alebo heslo nesedí.');
    await signIn(rep, u.id); return { ok: true };
  });
  app.post('/api/logout', async (req, rep) => { if (req.cookies.sid) await q('delete from sessions where hash=$1', [sha(req.cookies.sid)]); rep.clearCookie('sid', { path: '/' }); return { ok: true }; });
  const openLink = (run, t, lock = '') => run(`select l.*,t.slug from links l join trainers t on t.id=l.trainer_id where l.hash=$1 and l.used_at is null and l.expires>now() and t.active ${lock}`, [sha(t)]).then(r => r[0] ?? fail(404, 'Odkaz už neplatí. Vyžiadajte si nový.'));
  app.get('/api/link/:token', strict, async req => { const l = await openLink(q, req.params.token); return { kind: l.kind, brand: pubBrand(await bySlug(l.slug)), goals: GOALS, exp: EXP }; });
  app.post('/api/link/:token', strict, async (req, rep) => {
    const b = req.body ?? {}, hash = await hashPass(pass(b.password));
    const r = await tx(async run => {
      const l = await openLink(run, req.params.token, 'for update of l');
      await run('update links set used_at=now() where hash=$1', [l.hash]);
      if (l.kind === 'reset') { await run('update users set pass=$2 where id=$1', [l.user_id, hash]); await run('delete from sessions where user_id=$1', [l.user_id]); return { id: l.user_id, slug: l.slug }; }
      const [u] = await run('insert into users(trainer_id,role,email,pass) values($1,$2,$3,$4) on conflict do nothing returning id', [l.trainer_id, l.kind, mail(b.email), hash]);
      if (!u) fail(409, 'Účet s týmto e-mailom už existuje.');
      if (l.kind === 'client') {
        const name = str(b.name, 80) || fail(400, 'Vyplňte meno.'), i = b.q ?? {};
        if (b.consent !== true) fail(400, 'Bez súhlasu so spracovaním zdravotných údajov nevieme pripraviť plán.');
        if (!GOALS[i.goal] || !EXP.includes(i.exp)) fail(400, 'Vyberte cieľ a skúsenosti.');
        const range = (v, a, z, n) => (Number(v) >= a && Number(v) <= z ? Number(v) : fail(400, `${n} musí byť od ${a} do ${z}.`));
        const an = answers(i), qq = { goal: i.goal, exp: i.exp, days: Math.round(range(i.days, 1, 7, 'Počet tréningov')), age: Math.round(range(i.age, 18, 90, 'Vek')), h: range(i.h, 130, 230, 'Výška'), kg: range(i.kg, 35, 300, 'Hmotnosť'), ...an };
        const [t] = await run('select services from trainers where id=$1', [l.trainer_id]), ai = t.services.ai && aiReady();
        const [c] = await run('insert into clients(trainer_id,user_id,name,q,ai,ask,mkt) values($1,$2,$3,$4,$5,$6,$7) returning id', [l.trainer_id, u.id, name, qq, t.services.ai, ai ? '' : 'Vyplnil(a) dotazník a čaká na plán.', !!b.mkt]);
        await run(`update leads set status='won',touched_at=now() where trainer_id=$1 and email=$2`, [l.trainer_id, mail(b.email)]);
        await run('insert into weights values($1,$2,$3)', [c.id, today(), qq.kg]);
        if (ai) await enqueue(run, c.id, 'plan', '', true);
      }
      return { id: u.id, slug: l.slug };
    });
    await signIn(rep, r.id); return { slug: r.slug };
  });

  app.get('/api/media/:id', async (req, rep) => {
    const u = req.user; if (!u || (u.role !== 'admin' && (!u.active || u.ended_at))) fail(401, 'Prihláste sa.');
    const m = await one(`select type,data from media where id=$1 and trainer_id=$2 and ($3='trainer' or client_id is null or client_id=$4)`, [uuid(req.params.id), u.trainer_id, u.role, u.client_id]);
    return m ? rep.type(m.type).header('cache-control', 'private,max-age=86400').send(m.data) : fail(404, 'Nenašlo sa.');
  });
  app.get('/api/push', async () => ({ key: (await vapid()).publicKey }));
  app.post('/api/push', async req => {
    const b = req.body ?? {}; if (!req.user) fail(401, 'Prihláste sa.');
    if (!pushHost(b.endpoint) || !/^[\w-]{60,120}=*$/.test(b.keys?.p256dh ?? '') || !/^[\w-]{16,40}=*$/.test(b.keys?.auth ?? '')) fail(400, 'Tento prehliadač upozornenia nepodporuje.');
    await q('insert into subs values($1,$2,$3) on conflict(endpoint) do update set user_id=excluded.user_id,keys=excluded.keys', [b.endpoint, req.user.id, { p256dh: b.keys.p256dh, auth: b.keys.auth }]); return { ok: true };
  });

  // --- správca platformy
  app.register(async a => {
    a.addHook('preHandler', need('admin'));
    a.get('/trainers', async () => ({ ai: aiReady(), trainers: await q(`select t.id,t.slug,t.domain,t.name,t.color,t.services,t.billing,t.fee_eur,t.share_pct,t.active,
      (select count(*)::int from clients where trainer_id=t.id and ended_at is null) clients,(select count(*)::int from ai_usage where trainer_id=t.id and at>=date_trunc('month',now())) ai_calls,
      exists(select 1 from users where trainer_id=t.id and role='trainer') joined from trainers t order by t.created_at desc`) }));
    a.post('/trainers', async req => {
      const b = req.body ?? {}, slug = str(b.slug, 40).toLowerCase();
      if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(slug)) fail(400, 'Adresa môže mať len malé písmená bez diakritiky, čísla a pomlčky.');
      const t = await one('insert into trainers(slug,name,services,billing,fee_eur,share_pct) values($1,$2,$3,$4,$5,$6) on conflict do nothing returning id', [slug, str(b.name, 60) || fail(400, 'Vyplňte názov.'), services(b.services), BILL.includes(b.billing) ? b.billing : 'monthly', num(b.fee_eur, 0, 99999), num(b.share_pct, 0, 100)]);
      if (!t) fail(409, 'Táto adresa je už obsadená.');
      return { link: await link('trainer', t.id, null, 14) };
    });
    a.patch('/trainers/:id', async req => {
      const b = req.body ?? {}, t = await one('select * from trainers where id=$1', [uuid(req.params.id)]) ?? fail(404, 'Nenašlo sa.');
      const domain = 'domain' in b ? str(b.domain, 200).toLowerCase() || null : t.domain;
      if (domain && !/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(domain)) fail(400, 'Skontrolujte doménu, napríklad app.trener.sk.');
      if (domain && await one('select 1 from trainers where domain=$1 and id<>$2', [domain, t.id])) fail(409, 'Túto doménu už používa iný tréner.');
      await q('update trainers set services=$2,active=$3,billing=$4,fee_eur=$5,domain=$6,share_pct=$7 where id=$1', [t.id, services(b.services ?? t.services), typeof b.active === 'boolean' ? b.active : t.active, BILL.includes(b.billing) ? b.billing : t.billing, 'fee_eur' in b ? num(b.fee_eur, 0, 99999) : t.fee_eur, domain, 'share_pct' in b ? num(b.share_pct, 0, 100) : t.share_pct]);
      return { ok: true };
    });
    a.post('/trainers/:id/link', async req => { const id = uuid(req.params.id), u = await one(`select id from users where trainer_id=$1 and role='trainer' limit 1`, [id]); return { link: await link(u ? 'reset' : 'trainer', id, u?.id ?? null, u ? 2 : 14) }; });
  }, { prefix: '/api/admin' });

  // --- tréner
  const CL = `id,name,q,goal,ai,plan,food,draft,ask,hold,rev,ended_at,checkin,checkin_ok,exists(select 1 from jobs j where j.client_id=clients.id and j.kind='plan') working`;
  const detail = async (where, args) => {
    const cs = await q(`select ${CL} from clients where ${where} order by created_at`, args), ids = cs.map(c => c.id);
    const [l, w, m, eat, mv] = await Promise.all([q(`select client_id,day,data from logs where client_id=any($1) and day>current_date-120`, [ids]), q('select client_id,day d,kg,waist from weights where client_id=any($1) order by day', [ids]), q('select distinct on(client_id) client_id,f,t,at from messages where client_id=any($1) order by client_id,id desc', [ids]),
      q('select client_id,day,sum(k)::int k,sum(p)::int p from intake where client_id=any($1) and day>current_date-95 group by 1,2', [ids]), q('select id,client_id,day,n,min,kind from moves where client_id=any($1) and day>current_date-95 order by day', [ids])]);
    const ck = await q(`select client_id,day,status,media_id,reason,fee,settled from checkins where client_id=any($1) and day>current_date-60 order by day desc`, [ids]);
    const of = (a, c) => a.filter(x => x.client_id === c.id).map(({ client_id, ...x }) => x);
    for (const c of cs) { c.logs = Object.fromEntries(l.filter(x => x.client_id === c.id).map(x => [x.day, x.data])); c.w = of(w, c); c.eat = Object.fromEntries(of(eat, c).map(x => [x.day, x])); c.moves = of(mv, c); c.target = goalOf(c, today()); c.checkins = of(ck, c); c.last = m.find(x => x.client_id === c.id) ?? null; }
    return cs;
  };
  const lib = id => q('select id,n,body,video,media_id from exercises where trainer_id=$1 order by lower(n)', [id]);
  const acts = async id => (await one('select activities from trainers where id=$1', [id])).activities ?? ACTIVITIES;
  const posts = id => q('select id,title,body,video,at from posts where trainer_id=$1 order by at desc limit 50', [id]);
  const setGoal = (id, b) => { if (b === null) return q('update clients set goal=null where id=$1', [id]); const g = macros(b); if (g.k < 1200 || g.k > 6000) fail(400, 'Denný cieľ musí byť od 1 200 do 6 000 kcal.'); return q('update clients set goal=$2 where id=$1', [id, g]); };
  const msgs = async id => (await q('select id,f,t,at from messages where client_id=$1 order by id desc limit 200', [id])).reverse();
  app.register(async a => {
    a.addHook('preHandler', need('trainer'));
    const mine = async req => (await one('select id,trainer_id from clients where id=$1 and trainer_id=$2', [uuid(req.params.id), req.user.trainer_id])) ?? fail(404, 'Klient sa nenašiel.');
    a.get('/state', async req => {
      const id = req.user.trainer_id, t = await one('select rules,samples,services,tag,bio,packages from trainers where id=$1', [id]);
      return { ...t, ai: aiReady(), clients: await detail('trainer_id=$1', [id]), posts: await posts(id), exercises: await lib(id), activities: await acts(id), questions: [...HEALTH_Q, ...MORE_Q],
        challenges: await q(`select h.id,h.title,h.body,h.days,coalesce((select json_agg(json_build_object('c',j.client_id,'n',(select count(*) from ticks where challenge_id=h.id and client_id=j.client_id))) from joins j where j.challenge_id=h.id),'[]') members from challenges h where trainer_id=$1 order by at desc`, [id]), leads: await q(`select id,name,email,goal,package,status,mkt,touched_at from leads where trainer_id=$1 and status<>'won' order by touched_at desc limit 500`, [id]), events: await q('select e.id,e.client_id,e.t,e.at from events e where trainer_id=$1 order by id desc limit 12', [id]) };
    });
    a.patch('/settings', async req => {
      const b = req.body ?? {}, id = req.user.trainer_id;
      if ('name' in b) await q('update trainers set name=$2 where id=$1', [id, str(b.name, 60) || fail(400, 'Vyplňte názov.')]);
      if ('color' in b) await q('update trainers set color=$2 where id=$1', [id, /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : fail(400, 'Neplatná farba.')]);
      if ('packages' in b) await q('update trainers set packages=$2 where id=$1', [id, JSON.stringify(cleanPackages(b.packages))]);
      if ('activities' in b) await q('update trainers set activities=$2 where id=$1', [id, JSON.stringify(cleanActivities(b.activities))]);
      for (const k of ['rules', 'samples', 'tag', 'bio']) if (k in b) await q(`update trainers set ${k}=$2 where id=$1`, [id, str(b[k], 6000)]);
      if ('logo' in b) {
        const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(b.logo ?? ''), buf = m && Buffer.from(m[2], 'base64');
        const ok = buf && (buf.subarray(1, 4).toString() === 'PNG' || buf[0] === 0xff && buf[1] === 0xd8 || buf.subarray(8, 12).toString() === 'WEBP');
        if (b.logo && (!ok || buf.length > 600_000)) fail(400, 'Logo musí byť PNG, JPG alebo WebP do 600 kB.');
        await q('update trainers set logo=$2,logo_type=$3,logo_rev=logo_rev+1 where id=$1', [id, buf || null, m ? 'image/' + m[1] : null]);
      }
      return { ok: true };
    });
    a.post('/invite', async req => ({ link: await link('client', req.user.trainer_id, null, 14) }));
    a.get('/clients/:id/messages', async req => msgs((await mine(req)).id));
    a.post('/clients/:id/messages', async req => {
      const c = await mine(req), t = str(req.body?.t, 2000) || fail(400, 'Napíšte správu.');
      if (!req.user.services.chat) fail(403, 'Chat nemáte zapnutý.');
      await tx(async run => { await run('select 1 from clients where id=$1 for update', [c.id]); await run(`insert into messages(client_id,f,t) values($1,'t',$2)`, [c.id, t]); await run(`update clients set ask='',hold=false where id=$1`, [c.id]); await note(run, c.id, 'Tréner ti napísal.', 'chat'); });
      return { ok: true };
    });
    a.patch('/clients/:id', async req => {
      const c = await mine(req), b = req.body ?? {};
      if (typeof b.ai === 'boolean') await q('update clients set ai=$2 where id=$1', [c.id, b.ai]);
      if (typeof b.checkin === 'boolean') { await q('update clients set checkin=$2,checkin_ok=null where id=$1 and checkin<>$2', [c.id, b.checkin]); if (b.checkin) await note(q, c.id, 'Tréner chce zapnúť potvrdenie tréningu fotkou. Pozri si podmienky.', 'plan'); }
      if (typeof b.ended === 'boolean') await tx(async run => {
        const [r] = await run('update clients set ended_at=case when $2 then now() end where id=$1 returning name,q,mkt,user_id', [c.id, b.ended]), [u] = await run('select email from users where id=$1', [r.user_id]);
        if (b.ended && r.mkt) await run(`insert into leads(trainer_id,name,email,goal,status,mkt,mkt_at) values($1,$2,$3,$4,'old',true,now()) on conflict(trainer_id,email) do update set status='old',touched_at=now()`, [c.trainer_id, r.name, u.email, GOALS[r.q.goal]]);
        if (!b.ended) await run(`update leads set status='won' where trainer_id=$1 and email=$2`, [c.trainer_id, u.email]);
      });
      if (b.done) await q(`update clients set ask='',hold=false where id=$1`, [c.id]);
      return { ok: true };
    });
    a.put('/clients/:id/goal', async req => { const c = await mine(req); await setGoal(c.id, req.body?.goal ?? null); return { ok: true }; });
    a.post('/posts', async req => {
      const b = req.body ?? {}, title = str(b.title, 120) || fail(400, 'Vyplňte nadpis.'), video = videoUrl(b.video), body = str(b.body, 4000);
      if (video === null) fail(400, 'Odkaz na video musí začínať https://');
      if (!video && !body) fail(400, 'Pridajte text alebo odkaz na video.');
      await tx(async run => { const [p] = await run('insert into posts(trainer_id,title,body,video) values($1,$2,$3,$4) returning id', [req.user.trainer_id, title, body, video]); await run(`insert into notes(client_id,key,t,tab) select id,$2,$3,'moti' from clients where trainer_id=$1 and ended_at is null`, [req.user.trainer_id, 'post:' + p.id, 'Nové od trénera: ' + title]); });
      return { ok: true };
    });
    a.delete('/posts/:id', async req => { const id = uuid(req.params.id); await tx(async run => { const [p] = await run('delete from posts where id=$1 and trainer_id=$2 returning id', [id, req.user.trainer_id]); if (p) await run('delete from notes where key=$1', ['post:' + id]); }); return { ok: true }; });
    a.post('/exercises', async req => {
      const b = req.body ?? {}, t = req.user.trainer_id, n = str(b.n, 80) || fail(400, 'Vyplňte názov cviku.'), video = videoUrl(b.video), body = str(b.body, 2000), old = b.id && await one('select media_id from exercises where id=$1 and trainer_id=$2', [uuid(b.id), t]);
      if (video === null) fail(400, 'Odkaz na video musí začínať https://');
      if (b.id && !old) fail(404, 'Cvik sa nenašiel.');
      if (await one('select 1 from exercises where trainer_id=$1 and lower(n)=lower($2) and id is distinct from $3', [t, n, b.id || null])) fail(409, 'Cvik s týmto názvom už máte.');
      const im = b.photo ? image(b.photo, 1_000_000) : null;
      await tx(async run => {
        const m = im ? (await run('insert into media(trainer_id,type,data) values($1,$2,$3) returning id', [t, im.type, im.b]))[0].id : old?.media_id ?? null;
        if (old) { await run('update exercises set n=$2,body=$3,video=$4,media_id=$5 where id=$1', [b.id, n, body, video, m]); if (im && old.media_id) await run('delete from media where id=$1', [old.media_id]); }
        else await run('insert into exercises(trainer_id,n,body,video,media_id) values($1,$2,$3,$4,$5)', [t, n, body, video, m]);
      });
      return { ok: true };
    });
    a.delete('/exercises/:id', async req => { await tx(async run => { const [e] = await run('delete from exercises where id=$1 and trainer_id=$2 returning media_id', [uuid(req.params.id), req.user.trainer_id]); if (e?.media_id) await run('delete from media where id=$1', [e.media_id]); }); return { ok: true }; });
    a.post('/challenges', async req => {
      const b = req.body ?? {}, title = str(b.title, 100) || fail(400, 'Vyplňte názov výzvy.'), days = [30, 60, 90].includes(+b.days) ? +b.days : fail(400, 'Vyberte 30, 60 alebo 90 dní.');
      await tx(async run => { const [h] = await run('insert into challenges(trainer_id,title,body,days) values($1,$2,$3,$4) returning id', [req.user.trainer_id, title, str(b.body, 2000), days]); await run(`insert into notes(client_id,key,t,tab) select id,$2,$3,'moti' from clients where trainer_id=$1 and ended_at is null`, [req.user.trainer_id, 'post:' + h.id, `Nová výzva na ${days} dní: ${title}`]); });
      return { ok: true };
    });
    a.delete('/challenges/:id', async req => { await q('delete from challenges where id=$1 and trainer_id=$2', [uuid(req.params.id), req.user.trainer_id]); return { ok: true }; });
    a.patch('/clients/:id/checkins/:day', async req => { const c = await mine(req), s = req.body?.settled; if (!['', 'paid', 'waived'].includes(s) || !validDay(req.params.day)) fail(400, 'Neplatná požiadavka.'); await q('update checkins set settled=$3 where client_id=$1 and day=$2', [c.id, req.params.day, s]); if (s === 'waived') await note(q, c.id, 'Tréner ti odpustil pokutu.', 'plan'); return { ok: true }; });
    a.patch('/leads/:id', async req => { const s = req.body?.status; if (!['new', 'sent', 'old', 'won'].includes(s)) fail(400, 'Neplatný stav.'); await q('update leads set status=$3,touched_at=now() where id=$1 and trainer_id=$2', [uuid(req.params.id), req.user.trainer_id, s]); return { ok: true }; });
    a.delete('/leads/:id', async req => { await q('delete from leads where id=$1 and trainer_id=$2', [uuid(req.params.id), req.user.trainer_id]); return { ok: true }; });
    a.put('/clients/:id/plan', async req => {
      const c = await mine(req), b = req.body ?? {}, v = { plan: cleanPlan(b.plan), food: cleanFood(b.food) };
      const r = await one(b.draft ? `update clients set draft=$3,rev=rev+1 where id=$1 and rev=$2 and draft is not null returning rev` : `update clients set plan=($3::jsonb)->'plan',food=($3::jsonb)->'food',rev=rev+1 where id=$1 and rev=$2 and draft is null returning rev`, [c.id, num(b.rev, 0, 2e9), JSON.stringify(v)]);
      return r ?? fail(409, 'Plán sa medzitým zmenil. Načítal sa aktuálny, skúste úpravu znova.');
    });
    a.post('/clients/:id/draft', async req => {
      const c = await mine(req);
      const r = await one(req.body?.ok === true ? `update clients set plan=draft->'plan',food=draft->'food',draft=null,rev=rev+1 where id=$1 and rev=$2 and draft is not null returning id` : `update clients set draft=null,rev=rev+1 where id=$1 and rev=$2 and draft is not null returning id`, [c.id, num(req.body?.rev, 0, 2e9)]);
      if (!r) fail(409, 'Návrh sa medzitým zmenil. Skontrolujte ho ešte raz.');
      if (req.body?.ok === true) await note(q, c.id, 'Tréner ti pripravil plán a jedálniček.', 'plan');
      return { ok: true };
    });
    a.post('/clients/:id/generate', async req => { const c = await mine(req); if (!req.user.services.ai) fail(403, 'AI nemáte zapnutú.'); if (!aiReady()) fail(503, 'AI ešte nie je pripojená.'); await enqueue(q, c.id, 'plan', str(req.body?.note, 500)); return { ok: true }; });
    a.post('/clients/:id/link', async req => { const c = await mine(req), u = await one('select user_id from clients where id=$1', [c.id]); return { link: await link('reset', c.trainer_id, u.user_id, 2) }; });
    a.delete('/clients/:id', async req => { const c = await mine(req); await q('delete from users where id=(select user_id from clients where id=$1)', [c.id]); return { ok: true }; });
  }, { prefix: '/api/trainer' });

  // --- klient
  app.register(async a => {
    a.addHook('preHandler', need('client'));
    const day = req => { const d = req.params.day; if (!validDay(d) || Date.parse(d) > Date.now() + 864e5 || Date.parse(d) < Date.now() - 60 * 864e5) fail(400, 'Tento deň sa zapísať nedá.'); return d; };
    a.get('/state', async req => {
      const [c] = await detail('id=$1', [req.user.client_id]); const s = c.plan.find(p => p.d === weekday(today()));
      if (s && req.user.services.plan && !c.logs[today()]?.done) await note(q, c.id, 'Dnes máš v pláne: ' + s.n, 'plan', 'den:' + today());
      c.waiting = !!c.draft; delete c.draft; delete c.ask; delete c.hold;
      return { services: req.user.services, client: c, messages: await msgs(c.id), posts: await posts(req.user.trainer_id), exercises: await lib(req.user.trainer_id), activities: await acts(req.user.trainer_id), fee: FEE,
        challenges: await q(`select h.id,h.title,h.body,h.days,j.start,coalesce((select array_agg(day::text order by day) from ticks where challenge_id=h.id and client_id=$2),'{}') done from challenges h left join joins j on j.challenge_id=h.id and j.client_id=$2 where h.trainer_id=$1 order by h.at desc`, [req.user.trainer_id, c.id]), notes: await q('select id,t,tab,at,read_at from notes where client_id=$1 order by id desc limit 40', [c.id]), intake: await q('select id,day,n,plan,k,p,c,f,l from intake where client_id=$1 and day>current_date-15 order by at', [c.id]), ai: aiReady() && req.user.services.ai, typing: !!(await one(`select 1 from jobs where client_id=$1 and kind='reply'`, [c.id])) };
    });
    a.post('/messages', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async req => {
      const t = str(req.body?.t, 2000) || fail(400, 'Napíš správu.');
      if (!req.user.services.chat) fail(403, 'Chat nie je zapnutý.');
      await tx(async run => {
        const [c] = await run('select id,trainer_id,ai,hold,ask from clients where id=$1 for update', [req.user.client_id]);
        await run(`insert into messages(client_id,f,t) values($1,'k',$2)`, [c.id, t]);
        if (isHealth(t)) await escalate(run, c, t);
        else if (c.ai && !c.hold && req.user.services.ai) await enqueue(run, c.id, 'reply');
        else if (!c.hold) await run('update clients set ask=$2 where id=$1', [c.id, 'Čaká na odpoveď: ' + t.slice(0, 200)]);
      });
      return { ok: true };
    });
    a.put('/logs/:day', async req => { await q(`insert into logs values($1,$2,$3) on conflict(client_id,day) do update set data=logs.data||excluded.data where not coalesce((logs.data->>'done')::boolean,false)`, [req.user.client_id, day(req), cleanLog(req.body)]); return { ok: true }; });
    a.post('/logs/:day/finish', async req => {
      const d = day(req), b = req.body ?? {};
      return tx(async run => {
        const [c] = await run('select * from clients where id=$1 for update', [req.user.client_id]), s = c.plan.find(p => p.d === weekday(d)) ?? fail(400, 'V tento deň nemáš tréning.');
        const [old] = await run('select data from logs where client_id=$1 and day=$2', [c.id, d]); if (old?.data.done) return { up: old.data.up };
        const log = { ...cleanLog(b), done: true, n: s.n, km: s.km ? num(b.km, 0, 500) : 0, min: Math.round(num(b.min, 1, 900)), feel: ['easy', 'ok', 'hard'].includes(b.feel) ? b.feel : 'ok' };
        log.up = c.ai && req.user.services.ai ? progress(c.plan, d, log) : [];
        await run('insert into logs values($1,$2,$3) on conflict(client_id,day) do update set data=excluded.data', [c.id, d, log]);
        if (log.up.length) {
          await run('update clients set plan=$2,rev=rev+1 where id=$1', [c.id, JSON.stringify(c.plan)]);
          await run('insert into events(trainer_id,client_id,t) values($1,$2,$3)', [c.trainer_id, c.id, 'po splnenom tréningu pridala váhu: ' + log.up.map(u => `${u.n} ${String(u.w).replace('.', ',')} kg`).join(', ')]);
        }
        return { up: log.up };
      });
    });
    a.post('/logs/:day/reopen', async req => {
      const d = day(req);
      await tx(async run => {
        const [c] = await run('select id,plan from clients where id=$1 for update', [req.user.client_id]), [l] = await run('select data from logs where client_id=$1 and day=$2', [c.id, d]);
        if (!l?.data.done) return;
        revert(c.plan, l.data.up);
        await run('update clients set plan=$2,rev=rev+1 where id=$1', [c.id, JSON.stringify(c.plan)]);
        await run('update logs set data=$3 where client_id=$1 and day=$2', [c.id, d, { ...l.data, done: false, up: [] }]);
      });
      return { ok: true };
    });
    a.post('/intake/:day', async req => {
      const d = day(req), b = req.body ?? {}, me = req.user.client_id;
      if (b.plan) { // jedlo z jedálnička, napríklad "t0"
        const [, k, i] = /^([tv])(\d)$/.exec(b.plan) ?? fail(400, 'Neplatné jedlo.'), c = await one('select food from clients where id=$1', [me]), m = c.food[k][i] ?? fail(404, 'Jedálniček sa zmenil.'), x = macros(m);
        await q('insert into intake(client_id,day,n,plan,k,p,c,f,l) values($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict do nothing', [me, d, m.n, b.plan, x.k, x.p, x.c, x.f, x.l]);
      } else {
        const x = macros(b), n = str(b.n, 80) || fail(400, 'Opíš jedlo.');
        await q('insert into intake(client_id,day,n,k,p,c,f,l) values($1,$2,$3,$4,$5,$6,$7,$8)', [me, d, n, x.k, x.p, x.c, x.f, x.l]);
      }
      return { ok: true };
    });
    a.delete('/intake/:id', async req => { await q('delete from intake where id=$1 and client_id=$2', [uuid(req.params.id), req.user.client_id]); return { ok: true }; });
    a.post('/estimate', { config: { rateLimit: { max: 15, timeWindow: '1 minute' } } }, async req => {
      const t = str(req.body?.t, 400) || fail(400, 'Opíš jedlo.');
      if (!aiReady() || !req.user.services.ai) fail(503, 'Odhad nie je dostupný, vyplň hodnoty ručne.');
      const r = await estimate(req.user.trainer_id, t).catch(e => { console.error('Odhad jedla:', e.message); fail(503, 'Odhad sa nepodaril. Vyplň hodnoty ručne.'); });
      return r.n ? r : fail(400, 'V texte som nenašiel jedlo. Skús ho opísať inak.');
    });
    a.post('/moves/:day', async req => { await q('insert into moves(client_id,day,n,min,kind) values($1,$2,$3,$4,$5)', [req.user.client_id, day(req), str(req.body?.n, 60) || fail(400, 'Vyplň aktivitu.'), Math.round(num(req.body?.min, 1, 900)), req.body?.care ? 'care' : 'move']); return { ok: true }; });
    a.delete('/moves/:id', async req => { await q('delete from moves where id=$1 and client_id=$2', [uuid(req.params.id), req.user.client_id]); return { ok: true }; });
    a.put('/time', async req => tx(async run => {
      const b = req.body ?? {}, [c] = await run('select plan from clients where id=$1 for update', [req.user.client_id]), s = c.plan.find(p => p.d === b.d) ?? fail(400, 'V tento deň nemáš tréning.');
      s.h = hour(b.h); await run('update clients set plan=$2,rev=rev+1 where id=$1', [req.user.client_id, JSON.stringify(c.plan)]); return { ok: true };
    }));
    a.post('/challenges/:id', async req => {
      const id = uuid(req.params.id), me = req.user.client_id, d = today(); if (!await one('select 1 from challenges where id=$1 and trainer_id=$2', [id, req.user.trainer_id])) fail(404, 'Výzva sa nenašla.');
      if (req.body?.leave) await q('delete from joins where challenge_id=$1 and client_id=$2', [id, me]);
      else if (req.body?.join) await q('insert into joins values($1,$2,$3) on conflict do nothing', [id, me, d]);
      else if (!(await q('delete from ticks where challenge_id=$1 and client_id=$2 and day=$3 returning 1', [id, me, d])).length) await q('insert into ticks select challenge_id,client_id,$3 from joins j join challenges h on h.id=j.challenge_id where challenge_id=$1 and client_id=$2 and $3::date<start+h.days on conflict do nothing', [id, me, d]);
      return { ok: true };
    });
    a.post('/checkin/agree', async req => { const ok = req.body?.ok === true; await q(ok ? 'update clients set checkin_ok=now() where id=$1 and checkin' : 'update clients set checkin_ok=null,checkin=false where id=$1', [req.user.client_id]); return { ok: true }; });
    a.post('/checkin', async req => {
      const b = req.body ?? {}, me = req.user.client_id, d = today(), c = await one('select plan from clients where id=$1', [me]), s = c.plan.find(p => p.d === weekday(d)) ?? fail(400, 'Dnes nemáš tréning.');
      if (b.photo) {
        const im = image(b.photo, 1_000_000);
        await tx(async run => { const [m] = await run('insert into media(trainer_id,client_id,type,data) values($1,$2,$3,$4) returning id', [req.user.trainer_id, me, im.type, im.b]); await run(`insert into checkins(client_id,day,status,media_id) values($1,$2,'ok',$3) on conflict(client_id,day) do update set media_id=excluded.media_id,status=case when checkins.status='missed' then 'missed' else 'ok' end`, [me, d, m.id]); });
      } else {
        const reason = str(b.reason, 300) || fail(400, 'Napíš dôvod.');
        if (await one(`select 1 from notes where client_id=$1 and key=$2`, [me, 'cas:' + d])) fail(400, 'Tréning už začal. Napíš trénerovi do chatu.');
        await tx(async run => { const [k] = await run(`insert into checkins(client_id,day,status,reason) values($1,$2,'excused',$3) on conflict do nothing returning day`, [me, d, reason]); const [z] = await run('select id,trainer_id,ask,hold from clients where id=$1', [me]); if (k && isHealth(reason)) await escalate(run, z, reason); else if (k && !z.hold) await run('update clients set ask=$2 where id=$1', [me, `Dnes nepríde na tréning ${s.n}: ${reason}`]); });
      }
      return { ok: true };
    });
    a.put('/goal', async req => { await setGoal(req.user.client_id, req.body?.goal ?? null); return { ok: true }; });
    a.post('/notes/read', async req => { await q('update notes set read_at=now() where client_id=$1 and read_at is null and id<=$2', [req.user.client_id, num(req.body?.id, 0, 9e15)]); return { ok: true }; });
    a.post('/weight', async req => { const kg = Number(req.body?.kg); if (!(kg >= 35 && kg <= 300)) fail(400, 'Skontroluj hmotnosť.'); const waist = req.body.waist ? num(req.body.waist, 40, 250) : null; await q('insert into weights(client_id,day,kg,waist) values($1,$2,$3,$4) on conflict(client_id,day) do update set kg=excluded.kg,waist=coalesce(excluded.waist,weights.waist)', [req.user.client_id, today(), kg, waist]); return { ok: true }; });
    a.get('/export', async (req, rep) => { const [c] = await detail('id=$1', [req.user.client_id]); rep.header('content-disposition', 'attachment; filename="moje-udaje.json"'); return { email: req.user.email, ...c, intake: await q('select day,n,k,p,c,f,l from intake where client_id=$1 order by day', [c.id]), messages: await msgs(c.id) }; });
  }, { prefix: '/api/client' });

  const root = p => fileURLToPath(new URL(p, import.meta.url));
  await app.register(files, { root: root('../public'), cacheControl: false, setHeaders: r => r.setHeader?.('cache-control', 'no-cache') });
  await app.register(files, { root: root('../node_modules/@fontsource-variable/geist/files'), prefix: '/fonts/', decorateReply: false });
  app.setNotFoundHandler((req, rep) => (req.method === 'GET' && !/^\/(api|brand|fonts)\//.test(req.url) && !/\.\w+$/.test(req.url.split('?')[0]) ? rep.header('cache-control', 'no-cache').sendFile('index.html') : rep.code(404).send({ error: 'Nenašlo sa.' })));
  return app;
}
