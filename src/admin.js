// Vytvorí správcu platformy: ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run admin
import { migrate, pool } from './db.js';
import { ensureAdmin } from './app.js';
await migrate();
const ok = await ensureAdmin(process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD);
console.log(ok ? 'Správca je pripravený.' : 'Nastavte ADMIN_EMAIL a ADMIN_PASSWORD (aspoň 10 znakov).');
await pool.end(); if (!ok) process.exitCode = 1;
