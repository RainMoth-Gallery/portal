import { describe, it, expect } from 'vitest';
import { fill } from '../../src/lib/email';
import { prefsFromForm } from '../../src/routes/phone';

describe('email templates', () => {
  it('fills email templates', () => {
    expect(fill('Hi {{name}}, {{missing}}!', { name: 'Joan' })).toBe('Hi Joan, !');
  });
});

describe('email settings', () => {
  it('unticked boxes turn emails off; ticked ones back on', () => {
    const after = prefsFromForm({ pref_reminder: '1' }, { reminder: false, swap: true }, ['volunteer']);
    expect(after.reminder).toBeUndefined();
    expect(after.swap).toBe(false);
    expect(after.urgent).toBe(false);
  });
  it('leaves committee emails alone when only volunteer ones are shown', () => {
    const after = prefsFromForm({}, { weekly_digest: false }, ['volunteer']);
    expect(after.weekly_digest).toBe(false);
    expect(prefsFromForm({ pref_weekly_digest: '1' }, {}, ['committee']).weekly_digest).toBeUndefined();
  });
});
