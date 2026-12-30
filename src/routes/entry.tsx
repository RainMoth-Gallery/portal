/** @jsxImportSource hono/jsx */
// One calendar entry.
import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { withMsg } from '../lib/page';
import { requireSignIn, requirePerm } from '../lib/auth';
import { getChange } from '../lib/entries';
import { canApprove as canPublish, publishChange } from './website';

const DONE = '/committee/roster/coming-up';

export const entries = new Hono<AppEnv>();
entries.use('*', requireSignIn, requirePerm('committee.view'));

/** "Try again" for an event that didn't reach the website. */
entries.post('/:id/publish', async (c) => {
  if (!canPublish(c)) return c.redirect(DONE);
  const row = await c.env.DB.prepare('SELECT title, change_id FROM calendar_entries WHERE id = ?').bind(Number(c.req.param('id'))).first<{ title: string; change_id: number }>();
  const change = row ? await getChange(c.env.DB, row.change_id) : null;
  if (!row || !change || change.status === 'published') return c.redirect(DONE);
  const error = await publishChange(c, change);
  return c.redirect(withMsg(DONE, error ? `Not on the website yet. ${error}` : `${row.title} is on the website.`));
});
