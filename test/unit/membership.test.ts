import { describe, it, expect } from 'vitest';
import { quote, periodEnd, periodStart, memberStatus, lapseDate, addMonths, monthsCovered } from '../../src/lib/membership';
import { DEFAULTS } from '../../src/lib/defaults';

describe('membership', () => {
  const s = structuredClone(DEFAULTS);
  s.membership.types = [{ id: 'ordinary', name: 'Ordinary', fee_cents: 2400 }];
  const base = { id: 1, member_no: 'M-0001', name: 'A', email: null, phone: null, address: null, town: null, type: 'ordinary', person_id: null, applied_at: '', approved_at: '2026-01-10', meeting_date: null, nominated_by: null, seconded_by: null, declined_at: null, paid_until: null as string | null, honorary: 0, reinstate_pending: 0, ended_at: null, end_kind: null, end_reason: null, notes: null };
  it('works out membership years', () => {
    expect(periodEnd('2026-11-21', 1)).toBe('2026-12-31');
    expect(periodEnd('2026-11-21', 7)).toBe('2027-06-30');
    expect(periodStart('2026-03-01', 7)).toBe('2025-07-01');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(monthsCovered('2026-11-21', '2026-12-31')).toBe(2);
  });
  it('charges new members pro rata (rule 6.2)', () => {
    const q = quote(s, { ...base, paid_until: null }, '2026-11-21');
    expect([q.from, q.to, q.months, q.amount]).toEqual(['2026-11-21', '2026-12-31', 2, 400]);
  });
  it('charges a full year on renewal, even when paid late', () => {
    expect(quote(s, { ...base, paid_until: '2026-12-31' }, '2026-12-10')).toMatchObject({ from: '2027-01-01', to: '2027-12-31', amount: 2400 });
    expect(quote(s, { ...base, paid_until: '2026-12-31' }, '2027-02-15')).toMatchObject({ from: '2027-01-01', to: '2027-12-31', amount: 2400 });
  });
  it('lines everyone up when the year moves to 1 July', () => {
    const july = structuredClone(s); july.membership.year_start_month = 7;
    expect(quote(july, { ...base, paid_until: '2026-12-31' }, '2026-12-20')).toMatchObject({ from: '2027-01-01', to: '2027-06-30', months: 6, amount: 1200 });
    expect(quote(july, { ...base, paid_until: '2027-06-30' }, '2027-06-20')).toMatchObject({ from: '2027-07-01', to: '2028-06-30', amount: 2400 });
  });
  it('prices re-joining after lapsing like a new member (no arrears)', () => {
    expect(quote(s, { ...base, paid_until: '2023-12-31' }, '2026-05-01')).toMatchObject({ from: '2026-05-01', to: '2026-12-31', months: 8, amount: 1600 });
    // still within the 3 months' grace: a normal renewal of the year that is due
    expect(quote(s, { ...base, paid_until: '2025-12-31' }, '2026-03-15')).toMatchObject({ from: '2026-01-01', to: '2026-12-31', amount: 2400 });
  });
  it('honorary life members pay nothing', () => {
    expect(quote(s, { ...base, honorary: 1 }, '2026-05-01').amount).toBe(0);
  });
  it('follows rule 9.3 for overdue and lapsed', () => {
    expect(lapseDate('2026-12-31', 3)).toBe('2027-04-01');
    expect(memberStatus({ ...base, paid_until: '2026-12-31' }, '2026-12-31', 3)).toBe('current');
    expect(memberStatus({ ...base, paid_until: '2026-12-31' }, '2027-03-31', 3)).toBe('overdue');
    expect(memberStatus({ ...base, paid_until: '2026-12-31' }, '2027-04-01', 3)).toBe('lapsed');
    expect(memberStatus({ ...base, approved_at: null }, '2026-05-01', 3)).toBe('applied');
    expect(memberStatus({ ...base, approved_at: null, paid_until: '2026-12-31' }, '2026-05-01', 3)).toBe('applied_paid');
  });
});
