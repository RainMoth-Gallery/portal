export type AuditEntry = {
  personId?: number | null;
  deviceId?: number | null;
  action: string;
  entity?: string;
  entityId?: string | number | null;
  before?: unknown;
  after?: unknown;
};

/** Every change worth knowing about is written here: who, what, when, old and new values. */
export async function audit(db: D1Database, e: AuditEntry) {
  const str = (v: unknown) => (v === undefined || v === null ? null : typeof v === 'string' ? v : JSON.stringify(v));
  await db
    .prepare('INSERT INTO audit_log (person_id, device_id, action, entity, entity_id, before, after) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(e.personId ?? null, e.deviceId ?? null, e.action, e.entity ?? null, e.entityId == null ? null : String(e.entityId), str(e.before), str(e.after))
    .run();
}
