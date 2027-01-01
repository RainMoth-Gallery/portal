// The real migrations on Node's SQLite, looking enough like D1.
// @ts-ignore: Node built-ins for tests only; the project is typed for Workers.
import { readFileSync, readdirSync } from 'node:fs';
// @ts-ignore
import { DatabaseSync } from 'node:sqlite';

export function testDb() {
  const sqlite = new DatabaseSync(':memory:');
  for (const f of readdirSync('migrations').sort()) sqlite.exec(readFileSync(`migrations/${f}`, 'utf8'));
  // D1 takes numbered parameters (?1, ?2); Node's SQLite wants one value per "?".
  const prepared = (sql: string, args: any[]) => {
    const used = [...sql.matchAll(/\?(\d+)/g)].map((m) => args[Number(m[1]) - 1]);
    const query = sqlite.prepare(used.length ? sql.replace(/\?\d+/g, '?') : sql);
    return { query, values: used.length ? used : args };
  };
  const statement = (sql: string, args: any[] = []) => ({
    bind: (...a: any[]) => statement(sql, a),
    all: async () => { const p = prepared(sql, args); return { results: p.query.all(...p.values) }; },
    first: async () => { const p = prepared(sql, args); return p.query.get(...p.values) ?? null; },
    run: async () => {
      const p = prepared(sql, args);
      const r = p.query.run(...p.values);
      return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    },
  });
  const db = { prepare: (sql: string) => statement(sql), batch: async (list: { run(): Promise<unknown> }[]) => { for (const s of list) await s.run(); return []; } };
  return { sqlite, db: db as unknown as D1Database };
}
