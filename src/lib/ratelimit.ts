// Simple rate limits stored in D1. Each call counts one try; over the limit means "refuse".

/** Count one try for `key`. Returns true if there were already `max` tries in the last `minutes`. */
export async function overLimit(db: D1Database, key: string, max: number, minutes: number): Promise<boolean> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM rate_hits WHERE key = ? AND at > datetime('now', ?)`)
    .bind(key, `-${minutes} minutes`)
    .first<{ n: number }>();
  if ((row?.n ?? 0) >= max) return true;
  await db.prepare('INSERT INTO rate_hits (key) VALUES (?)').bind(key).run();
  return false;
}

/** How many tries for `key` in the last `minutes`, without counting a new one. */
export async function hits(db: D1Database, key: string, minutes: number): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM rate_hits WHERE key = ? AND at > datetime('now', ?)`)
    .bind(key, `-${minutes} minutes`)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function addHit(db: D1Database, key: string) {
  await db.prepare('INSERT INTO rate_hits (key) VALUES (?)').bind(key).run();
}

/** The visitor's internet address (Cloudflare adds this header). */
export function clientIp(c: { req: { header: (n: string) => string | undefined } }): string {
  return c.req.header('cf-connecting-ip') ?? 'unknown';
}

/** Nightly tidy-up. */
export async function clearOldHits(db: D1Database) {
  await db.prepare(`DELETE FROM rate_hits WHERE at < datetime('now', '-2 days')`).run();
}
