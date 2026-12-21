// Budík na tréning, kontrola potvrdení a posielanie upozornení na telefón.
import { generateVAPIDKeys, sendNotification } from 'web-push';
import { q, one } from './db.js';
import { FEE, GRACE, today, weekday, localTime } from './domain.js';
import { note } from './ai.js';

const HOSTS = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([\w-]+\.)*push\.apple\.com|([\w-]+\.)*notify\.windows\.com)$/;
export const pushHost = e => { try { const u = new URL(e); return u.protocol === 'https:' && !u.port && HOSTS.test(u.hostname); } catch { return false; } };
export async function vapid() {
  await q(`insert into kv values('vapid',$1) on conflict do nothing`, [generateVAPIDKeys()]);
  return (await one(`select v from kv where k='vapid'`)).v;
}
export async function tick() {
  const d = today(), hm = localTime();
  const cs = await q(`select c.id,c.plan,c.checkin,c.checkin_ok,c.hold,(select at from notes where client_id=c.id and key=$1) rung,
      exists(select 1 from checkins where client_id=c.id and day=$2) checked,coalesce((select (data->>'done')::boolean from logs where client_id=c.id and day=$2),false) done
    from clients c join trainers t on t.id=c.trainer_id where t.active and c.ended_at is null and (t.services->>'plan')::boolean and c.plan<>'[]'`, ['cas:' + d, d]);
  for (const c of cs) {
    const s = c.plan.find(p => p.d === weekday(d));
    const on = c.checkin && c.checkin_ok; // so zapnutým potvrdením nestačí tréning odkliknúť
    if (!s?.h || s.h > hm || c.checked || (c.done && !on) || c.hold) continue;
    if (!c.rung) await note(q, c.id, on ? `Čas na tréning: ${s.n}. Do ${GRACE} minút potvrď fotkou, že si vo fitku.` : `Čas na tréning: ${s.n}`, 'plan', 'cas:' + d);
    // Pokuta len vtedy, keď klient súhlasil vopred a upozornenie naozaj dostal.
    else if (on && new Date(c.checkin_ok) < new Date(c.rung) && Date.now() - new Date(c.rung) > GRACE * 6e4) {
      const r = await one(`insert into checkins(client_id,day,status,fee) values($1,$2,'missed',$3) on conflict do nothing returning day`, [c.id, d, FEE]);
      if (r) await note(q, c.id, `Tréning si nepotvrdil(a). Zapísala sa pokuta ${FEE} €, tréner ju môže odpustiť.`, 'plan');
    }
  }
}
export async function push(send = sendNotification) {
  const ns = await q(`update notes set pushed_at=now() where id in(select id from notes where pushed_at is null and at>now()-interval '10 minutes' order by id limit 100 for update skip locked) returning client_id,t,tab`);
  if (!ns.length) return;
  const k = await vapid(), vapidDetails = { subject: [process.env.PUBLIC_URL, process.env.RENDER_EXTERNAL_URL].find(u => u?.startsWith('https:')) ?? 'https://localhost', ...k };
  for (const n of ns) for (const s of await q(`select s.endpoint,s.keys,t.name,t.slug from subs s join clients c on c.user_id=s.user_id join trainers t on t.id=c.trainer_id where c.id=$1`, [n.client_id])) {
    await send({ endpoint: s.endpoint, keys: s.keys }, JSON.stringify({ title: s.name, body: n.t, url: `/t/${s.slug}/app` }), { vapidDetails, TTL: 3600, urgency: 'high', timeout: 8000 })
      .catch(e => ([404, 410].includes(e.statusCode) ? q('delete from subs where endpoint=$1', [s.endpoint]) : console.error('Upozornenie:', e.statusCode ?? e.message)));
  }
}
export function startSched() {
  const every = (ms, f) => { let busy = false; return setInterval(async () => { if (busy) return; busy = true; try { await f(); } catch (e) { console.error('Plánovač:', e.message); } busy = false; }, ms); };
  const t = [every(30_000, tick), every(5_000, () => push()), every(36e5, () => q(`delete from media where client_id is not null and at<now()-interval '30 days'`))];
  return () => t.forEach(clearInterval);
}
