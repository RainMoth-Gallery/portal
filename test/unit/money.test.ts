import { describe, it, expect } from 'vitest';
import { toCents, money, likelyTendered, artistShare } from '../../src/lib/money';
import { draftTotal, amountDue } from '../../src/routes/sales';

describe('money', () => {
  it('parses amounts to cents', () => {
    expect(toCents('12.50')).toBe(1250);
    expect(toCents('$1,200')).toBe(120000);
    expect(toCents('7.5')).toBe(750);
    expect(toCents('-0.50')).toBe(-50);
    expect(toCents('abc')).toBeNull();
    expect(toCents('1.234')).toBeNull();
    expect(toCents('')).toBeNull();
  });
  it('formats cents', () => {
    expect(money(123456)).toBe('$1,234.56');
    expect(money(-500)).toBe('-$5.00');
    expect(money(null)).toBe('');
  });
  it('suggests likely notes', () => {
    expect(likelyTendered(1250)).toEqual([1250, 1500, 2000, 5000]);
    expect(likelyTendered(8500)).toEqual([8500, 9000, 10000]);
    expect(likelyTendered(4700)).toEqual([4700, 5000, 6000, 10000]);
    expect(likelyTendered(300)).toEqual([300, 500, 1000, 2000]);
    expect(likelyTendered(15000)).toEqual([15000, 16000, 20000]);
    expect(likelyTendered(5000)[0]).toBe(5000);
  });
  it('works out the artist share', () => {
    expect(artistShare(85000, 25)).toBe(63750);
    expect(artistShare(999, 30)).toBe(699);
  });
});

describe('sales cart', () => {
  it('totals lines and applies a voucher', () => {
    const d = { lines: [{ key: 'a', itemId: 1, kind: 'shop' as const, description: 'Card', priceCents: 600, qty: 3 }, { key: 'b', itemId: 2, kind: 'artwork' as const, description: 'Art', priceCents: 10000, qty: 1 }], voucher: { code: 'GV-1', cents: 5000 } };
    expect(draftTotal(d)).toBe(11800);
    expect(amountDue(d)).toBe(6800);
    expect(amountDue({ ...d, voucher: { code: 'GV-1', cents: 20000 } })).toBe(0);
  });
});
