// Vytvorí správcu platformy: ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run admin
import { migrate, pool, q } from './db.js';
import { hashPass } from './app.js';
const { ADMIN_EMAIL: e, ADMIN_PASSWORD: p } = process.env;
if (!e || !p || p.length < 10) { console.error('Nastavte ADMIN_EMAIL a ADMIN_PASSWORD (aspoň 10 znakov).'); process.exit(1); }
await migrate();
await q('delete from users where trainer_id is null and email=$1', [e.toLowerCase()]);
await q(`insert into users(role,email,pass) values('admin',$1,$2)`, [e.toLowerCase(), await hashPass(p)]);
console.log('Správca je pripravený.'); await pool.end();
