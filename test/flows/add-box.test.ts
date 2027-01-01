import { describe, it, expect } from 'vitest';
import { testPortal, sent, type Portal } from '../support/portal';
import { freezeDate } from '../support/clock';

freezeDate('2027-01-05T00:00:00Z');

describe('the add box', () => {
  /** Answer the questions one after another, as the box does. Returns the questions asked and the last screen. */
  async function walk(t: Portal, start: Record<string, string>, answers: Record<string, string>[]) {
    let q = new URLSearchParams({ ...start, box: '2027-01' });
    const asked: string[] = [];
    let html = '';
    for (const a of [...answers, null]) {
      html = await (await t.committee.get(`/committee/add?${q}`)).text();
      expect(html).toContain('class="shift-body"');
      expect(html).not.toContain('<html');
      asked.push(/<h2[^>]*>([^<]*)/.exec(html)![1]);
      if (!a) break;
      q = new URLSearchParams([...html.matchAll(/type="hidden" name="(\w+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
      for (const [k, v] of Object.entries(a)) q.append(k, v);
      q.set('box', '2027-01');
    }
    return { asked, html, fields: Object.fromEntries([...html.matchAll(/type="hidden" name="(\w+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]])) };
  }

  it('adds a closed day', async () => {
    const t = await testPortal();
    const w = await walk(t, { date: '2027-01-20' }, [{ kind: 'closed' }, { name: 'Painting' }, { last: '2027-01-21' }, { banner: 'no' }, { notify: 'no' }]);
    expect(w.asked).toEqual(['What are you adding?', 'Why is the gallery closed?', 'Last day closed?', 'Show a banner on the website?', 'Email the volunteers on those days?', 'Painting']);
    const r = sent(await t.committee.post('/committee/add', w.fields));
    expect(r).toEqual({ path: '/committee/roster', msg: 'Closure added.' });
    expect(t.rows('SELECT date_from, date_to, reason, show_banner FROM closures')).toEqual([{ date_from: '2027-01-20', date_to: '2027-01-21', reason: 'Painting', show_banner: 0 }]);
    expect(t.emails).toHaveLength(0);
  });

  it('adds an extra shift with someone lined up', async () => {
    const t = await testPortal();
    const w = await walk(t, { kind: 'shift' }, [{ name: 'Bus group' }, { date: '2027-01-19' }, { start: '10:00', end: '12:00' }, { public: 'no' }, { count: '2' }, { who: '2' }, { nonote: '1' }, { notify: 'yes' }]);
    expect(w.asked).toHaveLength(9);
    expect(w.html).toContain('Val Volunteer, all other volunteers');
    await t.committee.post('/committee/add', w.fields);
    expect(t.rows('SELECT label, date, start, "end", volunteers, max, public FROM extra_shifts')).toEqual([{ label: 'Bus group', date: '2027-01-19', start: '10:00', end: '12:00', volunteers: 2, max: 2, public: 0 }]);
    expect(t.rows('SELECT person_id FROM shift_signups')).toEqual([{ person_id: 2 }]);
    expect(t.emails.map((e) => e.to).sort()).toEqual(['chris@example.org', 'val@example.org', 'vic@example.org']);
  });

  it('adds a note', async () => {
    const t = await testPortal();
    const w = await walk(t, { date: '2027-01-12' }, [{ kind: 'note' }, { name: 'Committee meeting' }, { start: '16:15', end: '17:15' }]);
    await t.committee.post('/committee/add', w.fields);
    expect(t.rows('SELECT text FROM day_notes')).toEqual([{ text: 'Committee meeting, 4:15pm – 5:15pm' }]);
  });

  it('says what to fix, and leaves an event’s own questions to the full page', async () => {
    const t = await testPortal();
    const late = await (await t.committee.get('/committee/add?box=1&kind=note&name=Tea&date=2027-01-12&start=16:00&end=15:00')).text();
    expect(late).toContain('The finish must be after the start.');
    expect(late).toContain('value="16:00"');
    const r = await t.committee.get('/committee/add?box=1&kind=event&name=Talk&date=2027-01-12&start=10:00&end=11:00');
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).not.toContain('box');
    expect(await (await t.committee.get(r.headers.get('location')!)).text()).toContain('What kind?');
  });
});
