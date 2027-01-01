/** @jsxImportSource hono/jsx */
// Pieces used by both the phone and the tablet: messages and guides.
import type { Context } from 'hono';
import type { AppEnv, Person } from '../env';
import { form, withMsg } from '../lib/page';
import { Pill } from '../views/ui';
import { prettyStamp } from '../lib/time';
import { audit } from '../lib/audit';
import { sendTemplate, recipientsFor } from '../lib/email';
import { fetchDocHtml, googleConfigured } from '../lib/google';
import { can, getPerson } from '../lib/auth';

/** Add a query string to a path that may already have one. */
export function withQuery(path: string, q: string): string {
  if (!q) return path;
  return `${path}${path.includes('?') ? '&' : '?'}${q}`;
}

type C = Context<AppEnv>;

// ---------- Messages ----------
type Msg = { id: number; audience: string; body: string; author_id: number; author: string; created_at: string; edited_at: string | null };

/** The start of a message, so the confirm box shows which one is going. */
const quoted = (body: string) => `“${body.length > 120 ? `${body.slice(0, 120)}…` : body}”`;

/**
 * The message list. On the tablet, `reader` is the volunteer who picked their name ("Who's reading?"):
 * read ticks, "You", edit/delete and posting are all theirs. `query` (e.g. "as=3") is kept on every link and form.
 */
export async function MessageList({ c, tab, base, compact = false, authorId, reader, query = '' }: { c: C; tab: 'shift' | 'committee'; base: string; compact?: boolean; authorId?: number; reader?: Person; query?: string }) {
  const me = reader?.id ?? authorId ?? c.get('person')?.id ?? 0;
  const asField = query ? Object.fromEntries(new URLSearchParams(query)) : {};
  const Hidden = () => <>{Object.entries(asField).map(([k, v]) => <input type="hidden" name={k} value={v} />)}</>;
  const tz = c.get('settings').gallery.timezone;
  const audienceSql = tab === 'committee' ? `m.audience = 'committee'` : `m.audience IN ('shift','volunteers')`;
  const rows = (await c.env.DB.prepare(`SELECT m.id, m.audience, m.body, m.author_id, p.name AS author, m.created_at, m.edited_at FROM messages m JOIN people p ON p.id = m.author_id
      WHERE m.deleted_at IS NULL AND m.done_at IS NULL AND ${audienceSql} ORDER BY m.created_at DESC LIMIT 50`).all<Msg>()).results ?? [];
  const counts = (await c.env.DB.prepare(`SELECT SUM(audience IN ('shift','volunteers')) AS shift, SUM(audience = 'committee') AS committee FROM messages WHERE deleted_at IS NULL AND done_at IS NULL`).first<{ shift: number; committee: number }>()) ?? { shift: 0, committee: 0 };
  // Mark as read
  for (const r of rows) if (me) await c.env.DB.prepare('INSERT OR IGNORE INTO message_reads (message_id, person_id) VALUES (?, ?)').bind(r.id, me).run();
  const isCommittee = can(c, 'committee.edit', reader ?? c.get('person'));
  return (
    <div class="stack">
      <div class="grid2">
        <a class={`btn btn-sm ${tab === 'shift' ? 'btn-dark' : ''}`} href={withQuery(`${base}?tab=shift`, query)}>Shift notes ({counts.shift ?? 0})</a>
        <a class={`btn btn-sm ${tab === 'committee' ? 'btn-dark' : ''}`} href={withQuery(`${base}?tab=committee`, query)}>Committee ({counts.committee ?? 0})</a>
      </div>
      {rows.length === 0 ? <p class="muted">No messages here.</p> : null}
      {rows.map((m) => {
        const mine = m.author_id === me;
        return (
          <article class="card stack">
            <div class="row">
              <b>{m.author}</b>{mine ? <Pill color="cream">You</Pill> : null}
              {m.audience === 'committee' ? <Pill color="red">Committee</Pill> : m.audience === 'volunteers' ? <Pill color="olive">From the committee</Pill> : null}
              <span class="small muted">{prettyStamp(m.created_at, tz)}{m.edited_at ? ' · edited' : ''}</span>
            </div>
            <p style="white-space:pre-line">{m.body}</p>
            {mine || isCommittee ? (
              <details><summary class="btn btn-sm">Change or remove</summary>
                <div class="stack" style="margin-top:12px">
                  <form method="post" action={`${base}/${m.id}/edit`} class="stack">
                    <Hidden />
                    <label class="field">Message<textarea name="body" required>{m.body}</textarea></label><button class="btn btn-sm btn-primary">Save changes</button>
                  </form>
                  <form method="post" action={`${base}/${m.id}/done`}><Hidden /><button class="btn btn-sm btn-block btn-danger" data-confirm="Remove this message for everyone?" data-confirm-text={quoted(m.body)} data-confirm-yes="Yes, remove it">Finished with. Remove it for everyone</button></form>
                  <form method="post" action={`${base}/${m.id}/delete`}><Hidden /><button class="btn btn-sm btn-block btn-danger" data-confirm="Delete this message?" data-confirm-text={quoted(m.body)} data-confirm-yes="Yes, delete it">Posted by mistake. Delete it</button></form>
                </div>
              </details>
            ) : null}
          </article>
        );
      })}
      <form method="post" action={base} class={compact ? 'card stack' : 'panel stack'}>
        <Hidden />
        <h2>Leave a message{reader ? <small class="muted" style="font-weight:400">, from {reader.name}</small> : null}</h2>
        <fieldset style="border:0;padding:0;margin:0" class="stack">
          <legend class="field" style="font-weight:500">Who is it for?</legend>
          <div class="choices" style="grid-template-columns:repeat(2,minmax(0,1fr))">
            <label class="choice"><input type="radio" name="audience" value="shift" checked={tab === 'shift'} /><span>Next shift</span></label>
            <label class="choice"><input type="radio" name="audience" value="committee" checked={tab === 'committee'} /><span>Committee</span></label>
            {isCommittee ? <label class="choice" style="grid-column:span 2"><input type="radio" name="audience" value="volunteers" /><span>All volunteers (from the committee)</span></label> : null}
          </div>
        </fieldset>
        <label class="field">Message<textarea name="body" required placeholder="Type your message" /></label>
        <button class="btn btn-primary btn-big">Post message</button>
      </form>
    </div>
  );
}

export async function postMessage(c: C, authorId: number, base: string) {
  const f = await form(c);
  const audience = ['shift', 'committee', 'volunteers'].includes(f.audience) ? f.audience : 'shift';
  if (!f.body) return c.redirect(base);
  const r = await c.env.DB.prepare('INSERT INTO messages (audience, body, author_id) VALUES (?, ?, ?)').bind(audience, f.body, authorId).run();
  await audit(c.env.DB, { personId: authorId, action: 'message.create', entity: 'message', entityId: r.meta.last_row_id });
  if (audience === 'committee') {
    const s = c.get('settings');
    const author = await c.env.DB.prepare('SELECT name FROM people WHERE id = ?').bind(authorId).first<{ name: string }>();
    await sendTemplate(c.env, s, await recipientsFor(c.env.DB, s.alerts.committee_messages), 'committee_flag', { name: author?.name ?? '', body: f.body });
  }
  return c.redirect(withMsg(withQuery(base, `tab=${audience === 'committee' ? 'committee' : 'shift'}`), 'Message posted.'));
}

async function canChange(c: C, id: number, personId: number): Promise<boolean> {
  const m = await c.env.DB.prepare('SELECT author_id FROM messages WHERE id = ?').bind(id).first<{ author_id: number }>();
  if (!m) return false;
  if (m.author_id === personId) return true;
  return can(c, 'committee.edit', await getPerson(c.env.DB, personId));
}

export async function editMessage(c: C, personId: number, base: string) {
  const id = Number(c.req.param('id'));
  const f = await form(c);
  if (!(await canChange(c, id, personId))) return c.redirect(withMsg(base, 'You can only edit your own messages.'));
  const before = await c.env.DB.prepare('SELECT body FROM messages WHERE id = ?').bind(id).first<{ body: string }>();
  await c.env.DB.prepare(`UPDATE messages SET body = ?, edited_at = datetime('now') WHERE id = ?`).bind(f.body, id).run();
  await audit(c.env.DB, { personId, action: 'message.edit', entity: 'message', entityId: id, before: before?.body, after: f.body });
  return c.redirect(withMsg(base, 'Message updated.'));
}

export async function deleteMessage(c: C, personId: number, base: string) {
  const id = Number(c.req.param('id'));
  if (!(await canChange(c, id, personId))) return c.redirect(withMsg(base, 'You can only delete your own messages.'));
  await c.env.DB.prepare(`UPDATE messages SET deleted_at = datetime('now') WHERE id = ?`).bind(id).run();
  await audit(c.env.DB, { personId, action: 'message.delete', entity: 'message', entityId: id });
  return c.redirect(withMsg(base, 'Message deleted.'));
}

export async function markDone(c: C, personId: number, base: string) {
  const id = Number(c.req.param('id'));
  // Done hides the message for everyone, so only its author or the committee can do it.
  if (!(await canChange(c, id, personId))) return c.redirect(withMsg(base, 'Only the person who wrote it, or the committee, can remove a message.'));
  await c.env.DB.prepare(`UPDATE messages SET done_at = datetime('now'), done_by = ? WHERE id = ?`).bind(personId, id).run();
  await audit(c.env.DB, { personId, action: 'message.done', entity: 'message', entityId: id });
  return c.redirect(withMsg(base, 'Message removed.'));
}

export async function unreadMessages(db: D1Database, personId: number): Promise<number> {
  return (await db.prepare(`SELECT COUNT(*) AS n FROM messages m WHERE deleted_at IS NULL AND done_at IS NULL AND author_id != ? AND NOT EXISTS (SELECT 1 FROM message_reads r WHERE r.message_id = m.id AND r.person_id = ?)`).bind(personId, personId).first<{ n: number }>())?.n ?? 0;
}

// ---------- Guides ----------
export type GuideRow = { id: number; title: string; category: string; must_read: number; version: number; state: 'read' | 'updated' | 'new' };

export async function guidesFor(db: D1Database, personId: number): Promise<GuideRow[]> {
  const rows = (await db.prepare(`SELECT g.id, g.title, g.category, g.must_read, g.version, r.version AS read_version FROM guides g
      LEFT JOIN guide_reads r ON r.guide_id = g.id AND r.person_id = ? ORDER BY g.must_read DESC, g.category, g.title`).bind(personId).all<{ id: number; title: string; category: string; must_read: number; version: number; read_version: number | null }>()).results ?? [];
  return rows.map((r) => ({ ...r, state: r.read_version == null ? 'new' : r.read_version < r.version ? 'updated' : 'read' }));
}

export async function mustReadCount(db: D1Database, personId: number): Promise<number> {
  return (await guidesFor(db, personId)).filter((g) => g.must_read && g.state !== 'read').length;
}

/** True while a new volunteer still has induction steps they can do themselves: their details, the must-read guides. */
export async function ownInductionStepsLeft(db: D1Database, steps: { id: string }[], personId: number): Promise<boolean> {
  const ids = new Set(steps.map((x) => x.id));
  if (ids.has('details') && !(await db.prepare(`SELECT 1 FROM induction_steps WHERE person_id = ? AND step = 'details'`).bind(personId).first())) return true;
  return ids.has('guides') && (await mustReadCount(db, personId)) > 0;
}

export async function ackGuide(db: D1Database, guideId: number, personId: number) {
  const g = await db.prepare('SELECT version FROM guides WHERE id = ?').bind(guideId).first<{ version: number }>();
  if (!g) return;
  await db.prepare(`INSERT INTO guide_reads (guide_id, person_id, version, read_at) VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(guide_id, person_id) DO UPDATE SET version = excluded.version, read_at = excluded.read_at`).bind(guideId, personId, g.version).run();
  // Induction: all must-reads read?
  const left = (await guidesFor(db, personId)).filter((x) => x.must_read && x.state !== 'read').length;
  if (left === 0) await db.prepare(`INSERT OR IGNORE INTO induction_steps (person_id, step) VALUES (?, 'guides')`).bind(personId).run();
}

export async function guideBody(c: C, id: number, personId: number) {
  const g = await c.env.DB.prepare('SELECT id, title, category, doc_id, body_html, must_read, version, changes_note, updated_at FROM guides WHERE id = ?').bind(id).first<{
    id: number; title: string; category: string; doc_id: string | null; body_html: string | null; must_read: number; version: number; changes_note: string | null; updated_at: string;
  }>();
  if (!g) return null;
  let html = g.body_html ?? '';
  if (g.doc_id && googleConfigured(c.env, c.get('settings'))) {
    try {
      html = await fetchDocHtml(c.env, g.doc_id);
      await c.env.DB.prepare('UPDATE guides SET body_html = ? WHERE id = ?').bind(html, id).run();
    } catch {
      /* fall back to the cached copy */
    }
  }
  if (!html) html = '<p>This guide has no content yet.</p>';
  const read = await c.env.DB.prepare('SELECT version FROM guide_reads WHERE guide_id = ? AND person_id = ?').bind(id, personId).first<{ version: number }>();
  const state: GuideRow['state'] = !read ? 'new' : read.version < g.version ? 'updated' : 'read';
  return { ...g, html, state };
}
