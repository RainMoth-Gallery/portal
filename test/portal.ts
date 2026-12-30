// The whole portal for tests: the real migrations on Node's SQLite, storage in memory,
// a stand-in for GitHub, and someone signed in.
import { vi } from 'vitest';
// @ts-ignore: Node built-ins for tests only; the project is typed for Workers.
import { readFileSync, readdirSync } from 'node:fs';
// @ts-ignore
import { DatabaseSync } from 'node:sqlite';
// @ts-ignore
import { createHash, generateKeyPairSync } from 'node:crypto';
import { app } from '../src/index';
import type { Bindings } from '../src/env';
import { fakeGithub } from './fake-github';

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });

function testDb() {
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

function testBucket() {
  const files = new Map<string, Uint8Array>();
  const object = (key: string) => {
    const bytes = files.get(key);
    return bytes ? { key, body: bytes, arrayBuffer: async () => bytes.slice().buffer, httpMetadata: { contentType: 'image/jpeg' }, uploaded: new Date() } : null;
  };
  return {
    files,
    bucket: {
      get: async (k: string) => object(k),
      head: async (k: string) => object(k),
      put: async (k: string, v: Uint8Array) => { files.set(k, v); },
      delete: async (k: string) => { files.delete(k); },
      list: async ({ prefix }: { prefix: string }) => ({ objects: [...files.keys()].filter((k) => k.startsWith(prefix)).map((k) => object(k)!) }),
    } as unknown as R2Bucket,
  };
}

export async function testPortal(start: Record<string, string> = {}) {
  const { sqlite, db } = testDb();
  const { files: uploads, bucket } = testBucket();
  const github = fakeGithub(start);
  const emails: { to: string; subject: string }[] = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation((m: string) => {
    const x = /to=(\S+) subject=(.*)/.exec(String(m));
    if (x) emails.push({ to: x[1], subject: x[2] });
  });
  vi.stubGlobal('fetch', (url: string, init?: any) => github.fetch(url, init));
  sqlite.exec(`INSERT INTO people (id, name, email, roles, inducted) VALUES
    (1, 'Chris Committee', 'chris@example.org', '["committee","volunteer"]', 1),
    (2, 'Val Volunteer', 'val@example.org', '["volunteer"]', 1),
    (3, 'Vic Volunteer', 'vic@example.org', '["volunteer"]', 1),
    (4, 'Wendy Editor', 'wendy@example.org', '["website_editor"]', 0)`);
  const env = { DB: db, UPLOADS: bucket, BASE_URL: 'http://localhost', SESSION_SECRET: 'test', GITHUB_APP_ID: '1', GITHUB_APP_KEY: privateKey } as Bindings;

  const signIn = (person: number) => {
    const token = `session-${person}`;
    sqlite.prepare(`INSERT OR IGNORE INTO sessions (id, person_id, expires_at) VALUES (?, ?, '2099-01-01')`).run(createHash('sha256').update(token).digest('hex'), person);
    return `rm_session=${token}`;
  };
  const as = (person: number) => {
    const cookie = signIn(person);
    return {
      get: (path: string) => app.request(`http://localhost${path}`, { headers: { cookie } }, env),
      post: (path: string, fields: Record<string, string | string[] | Blob> = {}) => {
        const body = new FormData();
        for (const [k, v] of Object.entries(fields)) for (const one of Array.isArray(v) ? v : [v]) body.append(k, one);
        return app.request(`http://localhost${path}`, { method: 'POST', headers: { cookie, origin: 'http://localhost' }, body }, env);
      },
    };
  };
  const rows = <T = any>(sql: string) => sqlite.prepare(sql).all() as T[];
  return { sqlite, db, env, github, uploads, emails, as, rows, committee: as(1) };
}

/** Where a redirect goes, and the message it carries. */
export const sent = (r: Response) => {
  const to = new URL(r.headers.get('location') ?? '', 'http://localhost');
  return { path: to.pathname, msg: to.searchParams.get('msg') ?? '' };
};
