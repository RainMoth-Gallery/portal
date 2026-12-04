// The cash tin: every movement is recorded, so the expected balance is always the sum.

export async function tinBalance(db: D1Database): Promise<number> {
  return (await db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS n FROM cash_movements').first<{ n: number }>())?.n ?? 0;
}

/** Has anything ever been recorded in the tin? (False before the very first count.) */
export async function tinHasHistory(db: D1Database): Promise<boolean> {
  return !!(await db.prepare('SELECT 1 FROM cash_movements LIMIT 1').first());
}

/**
 * Record a physical count of the tin. The ledger is moved to match what was actually counted,
 * with the difference kept as its own entry (kind 'count_adjust') so the treasurer can see it.
 * Returns the difference (counted − expected) in cents.
 */
export async function recordCount(db: D1Database, m: { counted: number; note: string; personId?: number | null; deviceId?: number | null }): Promise<number> {
  const expected = await tinBalance(db);
  const diff = m.counted - expected;
  if (diff !== 0) await addCash(db, { kind: 'count_adjust', amount: diff, note: m.note, personId: m.personId, deviceId: m.deviceId });
  return diff;
}

export async function addCash(db: D1Database, m: { kind: string; amount: number; ref?: string | null; note?: string | null; receiptKey?: string | null; personId?: number | null; deviceId?: number | null }) {
  await db
    .prepare('INSERT INTO cash_movements (kind, amount_cents, ref, note, receipt_key, person_id, device_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(m.kind, m.amount, m.ref ?? null, m.note ?? null, m.receiptKey ?? null, m.personId ?? null, m.deviceId ?? null)
    .run();
}

/** EFTPOS takings since a moment (UTC 'YYYY-MM-DD HH:MM:SS'). */
export async function eftposSince(db: D1Database, sinceUtc: string): Promise<{ cents: number; count: number }> {
  const r = await db
    .prepare(`SELECT COALESCE(SUM(eftpos_cents), 0) AS cents, COUNT(*) AS count FROM sales WHERE eftpos_cents > 0 AND status = 'ok' AND at >= ?`)
    .bind(sinceUtc)
    .first<{ cents: number; count: number }>();
  return r ?? { cents: 0, count: 0 };
}

export async function cashSalesSince(db: D1Database, sinceUtc: string): Promise<{ cents: number; count: number }> {
  const r = await db
    .prepare(`SELECT COALESCE(SUM(amount_cents), 0) AS cents, COUNT(*) AS count FROM cash_movements WHERE kind = 'sale' AND at >= ?`)
    .bind(sinceUtc)
    .first<{ cents: number; count: number }>();
  return r ?? { cents: 0, count: 0 };
}
