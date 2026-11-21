import type { Settings } from './defaults';

/** Format an item code from the committee's item-number settings, e.g. RM-0143. */
export function formatCode(prefix: string, digits: number, n: number): string {
  return `${prefix}${String(n).padStart(digits, '0')}`;
}

/**
 * Reserve the next item (or voucher) number. Uses a single UPDATE … RETURNING on the settings row
 * so two tablets can never get the same number.
 */
export async function nextNumber(db: D1Database, settings: Settings, kind: 'item' | 'voucher'): Promise<string> {
  const field = kind === 'item' ? 'next' : 'voucher_next';
  const cfg = settings.item_numbers;
  // Make sure the row exists with the current values.
  await db
    .prepare(`INSERT INTO settings (key, value) VALUES ('item_numbers', ?) ON CONFLICT(key) DO NOTHING`)
    .bind(JSON.stringify(cfg))
    .run();
  const row = await db
    .prepare(
      `UPDATE settings SET value = json_set(value, '$.${field}', COALESCE(json_extract(value, '$.${field}'), 1) + 1), updated_at = datetime('now')
       WHERE key = 'item_numbers' RETURNING json_extract(value, '$.${field}') - 1 AS n`,
    )
    .first<{ n: number }>();
  const n = row?.n ?? 1;
  return kind === 'item' ? formatCode(cfg.prefix, cfg.digits, n) : formatCode(cfg.voucher_prefix, cfg.digits, n);
}
