import { describe, it, expect, vi } from 'vitest';
import { runJobs } from '../../src/lib/jobs';
import type { Bindings } from '../../src/env';
import { DEFAULTS } from '../../src/lib/defaults';
import { testDb } from '../support/db';

describe('urgent "nobody on tomorrow" email', () => {
  // Wednesday 9 December 2026, 10am in Adelaide. Thursday has a 10–1 and a 1–4 shift.
  const at = new Date('2026-12-08T23:30:00Z');

  async function run(filled: string[] = [], needed = 1) {
    const { sqlite, db } = testDb();
    if (needed !== 1) {
      const hours = structuredClone(DEFAULTS.hours);
      for (const day of hours) for (const s of day.shifts) s.volunteers = needed;
      sqlite.prepare(`INSERT INTO settings (key, value) VALUES ('hours', ?)`).run(JSON.stringify(hours));
    }
    sqlite.exec(`INSERT INTO people (id, name, email) VALUES (1, 'Test One', 'one@example.org'), (2, 'Test Two', 'two@example.org')`);
    for (const slot of filled) sqlite.prepare(`INSERT INTO shift_signups (date, slot, person_id) VALUES ('2026-12-10', ?, 1)`).run(slot);
    const sent: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((m: string) => void (m.includes('subject=URGENT') && sent.push(m)));
    const env = { DB: db, BASE_URL: 'https://portal.example', SESSION_SECRET: 'test' } as Bindings;
    await runJobs(env, at);
    await runJobs(env, new Date(at.getTime() + 5 * 60000));
    return sent;
  }

  it('sends each volunteer one email covering every empty shift', async () => {
    const sent = await run();
    expect(sent.map((m) => m.match(/to=(\S+)/)![1]).sort()).toEqual(['one@example.org', 'two@example.org']);
    expect(sent[0]).toContain('10am–1pm and 1pm–4pm');
    expect(sent[0]).toContain('/roster/take?date=2026-12-10&slot=am');
    expect(sent[0]).toContain('/roster/take?date=2026-12-10&slot=pm');
  });

  it('does not call a short-staffed shift urgent', async () => {
    expect(await run(['am', 'pm'], 2)).toEqual([]);
    const sent = await run(['am'], 2);
    expect(sent).toHaveLength(2);
    expect(sent[0]).not.toContain('10am–1pm');
  });

  it('names only the empty shift when the other is covered', async () => {
    const sent = await run(['am']);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toContain('I can do it: https://portal.example/roster/take?date=2026-12-10&slot=pm');
    expect(sent[0]).not.toContain('10am–1pm');
  });
});
