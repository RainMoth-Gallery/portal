/** @jsxImportSource hono/jsx */
// The roster's List view: everything coming up, soonest first, under its month.
import type { Context } from 'hono';
import { raw } from 'hono/html';
import type { AppEnv } from '../env';
import { canEditCalendar } from '../lib/calendar';
import { entryUrl, loadComingUp, type ComingUp } from '../lib/comingup';
import { msg } from '../lib/page';
import { monthName, prettyDate, today } from '../lib/time';
import { Pill } from '../views/ui';
import { BOX_SCRIPT, NeedButton, ViewSwitch, WebsiteChanges } from './roster_month';
import { shiftUrl } from './roster_shift';
import { canApprove as canPublish } from './website';

const KIND = {
  entry: { label: 'Event', color: 'dark' },
  closure: { label: 'Closed', color: 'red' },
  workshop: { label: 'Workshop', color: 'mustard' },
  shift: { label: 'Extra shift', color: 'olive' },
  note: { label: 'Note', color: 'grey' },
  event: { label: 'Website event', color: 'dark' },
} as const;

export async function RosterList({ c }: { c: Context<AppEnv> }) {
  const s = c.get('settings');
  const now = today(s.gallery.timezone);
  const edit = canEditCalendar(c);
  const { items, websiteRead } = await loadComingUp(c.env, s, now);
  const months = new Map<string, ComingUp[]>();
  for (const x of items) {
    // Something already under way belongs to this month.
    const m = (x.from < now ? now : x.from).slice(0, 7);
    months.set(m, [...(months.get(m) ?? []), x]);
  }
  // A change in the box that didn't work opens it again, saying what to fix.
  const { shift, day } = c.req.query();
  const again = edit && shift && day ? shiftUrl(day, shift, msg(c) ?? undefined) : undefined;
  return (
    <div class="roster-month" id="roster-month" data-month="list" data-again={again}>
      <div class="cal-bar">
        <ViewSwitch view="list" />
        <NeedButton c={c} />
        <WebsiteChanges c={c} small />
        {edit ? <a class="btn btn-sm btn-danger" href="/committee/entry/close-today">Close today</a> : null}
        {edit ? <a class="btn btn-sm btn-primary" href="/committee/add" data-box>Add to calendar</a> : null}
      </div>
      {websiteRead ? null : <p class="notice notice-warn">Website events are missing.</p>}
      {items.length ? null : <p>Nothing coming up.</p>}
      {[...months].map(([m, list]) => (
        <section class="todo-group" aria-label={`${monthName(`${m}-01`)} ${m.slice(0, 4)}`}>
          <h2>{monthName(`${m}-01`)} {m.slice(0, 4)}</h2>
          {list.map((x) => {
            const waiting = x.entry?.web === 'pending' ? 'Not on the website yet' : x.entry?.web === 'leaving' ? 'Still on the website' : null;
            return (
              <div class="todo">
                <div>
                  <span class="list-when"><b>{prettyDate(x.from, true)}{x.to !== x.from ? ` to ${prettyDate(x.to, true)}` : ''}</b> <Pill color={KIND[x.kind].color}>{KIND[x.kind].label}</Pill></span>
                  <span class="list-title">{x.title}</span>
                  {x.detail ? <small class="muted">{x.detail}</small> : null}
                  {waiting ? <small class="list-waiting">{waiting}</small> : null}
                </div>
                <div class="row">
                  {waiting && canPublish(c) ? <form method="post" action={`/committee/entry/event/${x.id}/publish`}><button class="btn btn-sm">{x.entry!.web === 'pending' ? 'Put on website' : 'Take off website'}</button></form> : null}
                  {edit && x.needs ? <a class="btn btn-sm" href={shiftUrl(x.needs.date, x.needs.slot)} data-box aria-label={`Put someone on ${x.title}`}>Put someone on</a> : null}
                  <a class="btn btn-sm" href={`${entryUrl(x)}?from=list`} aria-label={`Open ${x.title}`}>Open</a>
                </div>
              </div>
            );
          })}
        </section>
      ))}
      <dialog class="shift-box" id="cal-box" aria-labelledby="shift-title" />
      {raw(`<script>${BOX_SCRIPT}</script>`)}
    </div>
  );
}
