import { migrate, pool, q } from './db.js';
import { build } from './app.js';
import { startWorker, aiReady } from './ai.js';
await migrate();
const app = await build({ logger: { level: 'warn' } }), stop = startWorker();
setInterval(() => q('delete from sessions where expires<now()').catch(() => {}), 36e5).unref();
await app.listen({ port: Number(process.env.PORT || 3000), host: '0.0.0.0' });
console.log(`AI tréner beží na porte ${process.env.PORT || 3000}. AI: ${aiReady() ? 'pripojená' : 'nepripojená'}`);
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, async () => { stop(); await app.close(); await pool.end(); process.exit(0); });
