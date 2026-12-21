// Pravidlá aplikácie bez závislosti od databázy.
export const GOALS = { chud: 'Schudnúť', sila: 'Nabrať silu a svaly', beh: 'Zlepšiť vytrvalosť', kon: 'Zlepšiť kondíciu' };
export const EXP = ['Začiatočník', 'Mierne pokročilý', 'Pokročilý'];
export const DAYS = ['Pondelok', 'Utorok', 'Streda', 'Štvrtok', 'Piatok', 'Sobota', 'Nedeľa'];
export const str = (v, n) => String(v ?? '').trim().slice(0, n);
export const num = (v, a, b) => { const n = Number(String(v ?? '').replace(',', '.')); return Math.min(b, Math.max(a, Number.isFinite(n) ? n : 0)); };
export const weekday = day => (new Date(day + 'T12:00:00Z').getUTCDay() + 6) % 7;
export const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Bratislava' }).format(new Date());
export const validDay = d => /^\d{4}-\d\d-\d\d$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d);

export const hour = h => (/^([01]\d|2[0-3]):[0-5]\d$/.test(h ?? '') ? h : '');
export const FEE = 10, GRACE = 60; // pokuta v € a minúty na potvrdenie fotkou
export const ACTIVITIES = [
  { n: 'Otužovanie', t: 'Krátky pobyt v studenej vode alebo sprche. Mnohým pomáha cítiť sa sviežo a zmierniť svalovicu. Po silovom tréningu na objem si nechaj niekoľko hodín odstup. Začni pomaly a nikdy nie osamote vo vode. Pri chorobách srdca, vysokom tlaku alebo v tehotenstve sa najprv poraď s lekárom.' },
  { n: 'Sauna', t: 'Teplo uvoľní svaly a pomáha oddýchnuť si. Dopĺňaj tekutiny a po alkohole do sauny nechoď. Pri chorobách srdca, nízkom tlaku alebo v tehotenstve sa najprv poraď s lekárom.' },
  { n: 'Masáž', t: 'Krátkodobo zmierni napätie a svalovicu. Vynechaj ju pri čerstvom zranení, zápale alebo horúčke.' },
  { n: 'Strečing', t: 'Udržiava rozsah pohybu. Dlhšie výdrže nechaj na čas po tréningu a naťahuj sa len do mierneho ťahu, nie do bolesti.' },
];
export const cleanActivities = a => (Array.isArray(a) ? a : []).slice(0, 15).map(x => ({ n: str(x?.n, 60) || 'Aktivita', t: str(x?.t, 800) }));
// Podrobný dotazník. Všetko zdravotné sa spája do health, od ktorého závisí schválenie trénerom.
export const HEALTH_Q = [['ill', 'Choroby a diagnózy'], ['meds', 'Lieky a doplnky'], ['pain', 'Zranenia, operácie a bolesti'], ['other', 'Iné ťažkosti']];
export const MORE_Q = [['reason', 'Dôvod'], ['target', 'Cieľový stav a termín'], ['tried', 'Čo doteraz nefungovalo'], ['place', 'Kde bude cvičiť'], ['work', 'Práca a pohyb cez deň'], ['sleep', 'Spánok a stres'], ['meals', 'Koľko jedál denne'], ['like', 'Obľúbené jedlá'], ['hate', 'Čo nejedáva']];
const joinQ = (list, i) => list.map(([k, l]) => [l, str(i?.[k], 400)]).filter(x => x[1]).map(x => x.join(': ')).join('. ');
export const NONE = /^(nie|nič|nemám|žiadne|žiadny|ziadne|nemam|nic|-|0|x)\.?$/i;
export function answers(i) {
  const v = Object.fromEntries(Object.entries(i ?? {}).map(([k, x]) => [k, NONE.test(str(x, 20)) ? '' : x]));
  return { diet: joinQ([['allergy', 'Alergie'], ['intol', 'Intolerancie'], ['diet', 'Spôsob stravovania']], v), health: joinQ(HEALTH_Q, v), more: Object.fromEntries(MORE_Q.map(([k]) => [k, str(v[k], 400)]).filter(x => x[1])) };
}
export const localTime = (t = new Date()) => new Intl.DateTimeFormat('sk-SK', { timeZone: 'Europe/Bratislava', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(t);
export function cleanPlan(plan) {
  const seen = new Set();
  return (Array.isArray(plan) ? plan : []).filter(s => s && Number.isInteger(s.d) && s.d >= 0 && s.d < 7 && !seen.has(s.d) && seen.add(s.d)).map(s => ({
    d: s.d, h: hour(s.h), n: str(s.n, 60) || 'Tréning', km: num(s.km, 0, 300), min: Math.round(num(s.min, 0, 600)),
    ex: (Array.isArray(s.ex) ? s.ex : []).slice(0, 15).map(e => ({ n: str(e?.n, 80) || 'Cvik', s: Math.round(num(e?.s, 1, 10)), r: Math.round(num(e?.r, 1, 300)), w: num(e?.w, 0, 500) })),
  })).sort((a, b) => a.d - b.d);
}
// k kcal, p bielkoviny, c sacharidy, f tuky, l vláknina
export const macros = m => ({ k: Math.round(num(m?.k, 0, 5000)), p: Math.round(num(m?.p, 0, 400)), c: Math.round(num(m?.c, 0, 800)), f: Math.round(num(m?.f, 0, 400)), l: Math.round(num(m?.l, 0, 150)) });
export const total = a => a.reduce((s, m) => { for (const k of 'kpcfl') s[k] += m[k] || 0; return s; }, { k: 0, p: 0, c: 0, f: 0, l: 0 });
// Cieľ zadaný ručne má prednosť, inak je to súčet jedálnička na daný druh dňa.
export const goalOf = (c, day) => c.goal ?? (d => (d.length ? total(d) : null))(c.food[c.plan.some(s => s.d === weekday(day)) ? 't' : 'v']);
export function videoUrl(v) {
  v = str(v, 500); if (!v) return '';
  let u; try { u = new URL(v); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const h = u.hostname.replace(/^(www|m)\./, ''), yt = h === 'youtu.be' ? u.pathname.slice(1) : h === 'youtube.com' ? u.searchParams.get('v') ?? u.pathname.match(/^\/(?:shorts|embed)\/([\w-]+)/)?.[1] : '';
  if (/^[\w-]{11}$/.test(yt ?? '')) return 'https://www.youtube-nocookie.com/embed/' + yt;
  const vm = h === 'vimeo.com' && u.pathname.match(/^\/(\d+)/)?.[1];
  return vm ? 'https://player.vimeo.com/video/' + vm : u.href;
}
export function cleanFood(food) {
  const f = a => (Array.isArray(a) ? a : []).slice(0, 8).map(m => ({ n: str(m?.n, 30) || 'Jedlo', t: str(m?.t, 300), ...macros(m) }));
  return { t: f(food?.t), v: f(food?.v) };
}
export const cleanPackages = p => (Array.isArray(p) ? p : []).slice(0, 8).map(k => ({ n: str(k?.n, 60) || 'Balík', t: str(k?.t, 300), c: (Array.isArray(k?.c) ? k.c : []).slice(0, 8).map(c => ({ l: str(c?.l, 40), e: c?.e === '' || c?.e == null ? '' : num(c.e, 0, 99999) })) }));
// Zdravotné správy nikdy nerieši AI. Radšej jedna navyše ako jedna prehliadnutá.
const HEALTH = /bol[ieí]|bolest|zran|uraz|zavrat|mdl|liek|tehot|opuch|dych|srdc|hrud|operac|zlomen|natrh|krc|\bkrv|horuck|cukrovk|bulim|anorex|zvraca|nejem|samovra|ublizi/;
export const isHealth = t => HEALTH.test(String(t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''));

// Po splnení všetkých sérií pridá 2,5 kg, ak tréning nebol ťažký.
export function progress(plan, day, log) {
  const s = plan.find(p => p.d === weekday(day)), up = [];
  if (!s || log.feel === 'hard') return up;
  s.ex.forEach((e, i) => {
    const w = log.w?.[i] == null ? e.w : num(log.w[i], 0, 500);
    if (e.w > 0 && w >= e.w && Array.from({ length: e.s }).every((_, k) => log.s?.[`${i}-${k}`])) {
      up.push({ d: s.d, n: e.n, o: e.w, w: w + 2.5 });
      e.w = w + 2.5;
    }
  });
  return up;
}
export function revert(plan, up = []) {
  for (const u of up) for (const e of plan.find(p => p.d === u.d)?.ex ?? []) if (e.n === u.n && e.w === u.w) e.w = u.o;
}
export function cleanLog(b) {
  const keep = (o, f) => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).slice(0, 150).filter(([k]) => /^\d{1,2}(-\d{1,2})?$/.test(k)).map(([k, v]) => [k, f(v)]));
  return { s: keep(b?.s, Boolean), w: keep(b?.w, v => num(v, 0, 500)) };
}
