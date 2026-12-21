import pg from 'pg';
import { readFile } from 'node:fs/promises';
pg.types.setTypeParser(1082, v => v); // date ako YYYY-MM-DD
pg.types.setTypeParser(1700, Number);
export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 10 });
pool.on('error', e => console.error('Databáza:', e.message));
export const q = async (sql, args) => (await pool.query(sql, args)).rows;
export const one = async (sql, args) => (await q(sql, args))[0];
export async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    const run = async (sql, args) => (await c.query(sql, args)).rows;
    const r = await fn(run);
    await c.query('commit');
    return r;
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
}
export const migrate = async () => tx(async run => {
  await run('select pg_advisory_xact_lock(7295)');
  await run(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
});
