import { DEFAULTS, type ExtraShift, type Settings, type SettingsKey } from './defaults';
import { audit } from './audit';

/** Load all settings: defaults merged with whatever the committee has saved. */
export async function loadSettings(db: D1Database): Promise<Settings> {
  const rows = await db.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>();
  const out: Record<string, unknown> = structuredClone(DEFAULTS);
  for (const r of rows.results ?? []) {
    if (!(r.key in out)) continue;
    try {
      const saved = JSON.parse(r.value);
      const base = out[r.key];
      out[r.key] = isPlainObject(base) && isPlainObject(saved) ? { ...base, ...saved } : saved;
    } catch {
      /* ignore a broken row; defaults stand */
    }
  }
  out.extras = (await db.prepare('SELECT id, date, start, "end", label, volunteers, max, note, public FROM extra_shifts ORDER BY date, start').all<ExtraShift>().catch(() => ({ results: [] }))).results ?? [];
  return out as Settings;
}

export async function saveSetting<K extends SettingsKey>(db: D1Database, key: K, value: Settings[K], personId: number | null) {
  const before = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>();
  await db
    .prepare(`INSERT INTO settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, datetime('now'))
              ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .bind(key, JSON.stringify(value), personId)
    .run();
  await audit(db, { personId, action: 'settings.update', entity: 'settings', entityId: key, before: before?.value ?? null, after: JSON.stringify(value) });
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
