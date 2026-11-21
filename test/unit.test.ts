import { describe, it, expect } from 'vitest';
import { toCents, money, likelyTendered, artistShare } from '../src/lib/money';
import { formatCode } from '../src/lib/numbers';
import { sanitizeHtml, textToHtml } from '../src/lib/sanitize';
import { addDays, weekday, startOfWeek, prettyTime, daysBetween } from '../src/lib/time';
import { shiftsForDate, canDrop, currentSlot } from '../src/lib/roster';
import { DEFAULTS } from '../src/lib/defaults';
import { draftTotal, amountDue } from '../src/routes/sales';
import { toCsv } from '../src/routes/committee';
import { folderIdFrom } from '../src/lib/google';
import { fill } from '../src/lib/email';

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
    expect(money(null)).toBe('—');
  });
  it('suggests likely notes', () => {
    expect(likelyTendered(1250)).toEqual([1250, 1500, 2000, 5000, 10000, 20000]);
    expect(likelyTendered(5000)[0]).toBe(5000);
  });
  it('works out the artist share', () => {
    expect(artistShare(85000, 25)).toBe(63750);
    expect(artistShare(999, 30)).toBe(699);
  });
});

describe('item numbers', () => {
  it('formats from settings', () => {
    expect(formatCode('RM-', 4, 42)).toBe('RM-0042');
    expect(formatCode('', 3, 7)).toBe('007');
    expect(formatCode('GV-', 2, 123)).toBe('GV-123');
  });
});

describe('sanitiser', () => {
  it('removes scripts, handlers and unsafe links', () => {
    const out = sanitizeHtml('<p onclick="x()">Hi<script>alert(1)</script></p><a href="javascript:alert(1)">x</a><img src="http://x/a.png" onerror="y()"><iframe src="https://evil"></iframe>');
    expect(out).not.toMatch(/script|onclick|onerror|javascript|iframe|http:\/\/x/);
    expect(out).toContain('<p>Hi</p>');
  });
  it('keeps safe links and unwraps Google redirects', () => {
    const out = sanitizeHtml('<a href="https://www.google.com/url?q=https://rainmoth.org/&sa=D">site</a>');
    expect(out).toContain('href="https://rainmoth.org/"');
    expect(out).toContain('rel="noopener noreferrer"');
  });
  it('turns committee text into escaped HTML', () => {
    expect(textToHtml('# Title\n\n- one\n- <b>two</b>\n\n1. a\n2. b\n\nPlain line')).toBe('<h2>Title</h2>\n<ul><li>one</li><li>&lt;b&gt;two&lt;/b&gt;</li></ul>\n<ol><li>a</li><li>b</li></ol>\n<p>Plain line</p>');
  });
});

describe('dates', () => {
  it('adds days and finds week start (Sunday)', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(weekday('2026-11-22')).toBe(0);
    expect(startOfWeek('2026-11-25')).toBe('2026-11-22');
    expect(daysBetween('2026-11-21', '2026-12-01')).toBe(10);
    expect(prettyTime('13:30')).toBe('1:30pm');
    expect(prettyTime('10:00')).toBe('10am');
  });
});

describe('roster rules', () => {
  const s = structuredClone(DEFAULTS);
  it('uses committee hours', () => {
    expect(shiftsForDate(s, '2026-11-22').map((x) => x.id)).toEqual(['am', 'pm']); // Sunday open
    expect(shiftsForDate(s, '2026-11-23')).toEqual([]); // Monday closed
    s.hours[1] = { open: true, shifts: [{ id: 'x', label: '11–3', start: '11:00', end: '15:00', volunteers: 2 }] };
    expect(shiftsForDate(s, '2026-11-23')[0].volunteers).toBe(2);
  });
  it('picks the current slot', () => {
    expect(currentSlot(s, '2026-11-22', 9 * 60)?.id).toBe('am');
    expect(currentSlot(s, '2026-11-22', 14 * 60)?.id).toBe('pm');
  });
  it('blocks late drops', () => {
    const far = addDays(new Date().toISOString().slice(0, 10), 30);
    expect(canDrop(s, far).ok).toBe(true);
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

describe('misc', () => {
  it('writes CSV safely', () => {
    expect(toCsv([{ a: 'x,y', b: 'he said "hi"', c: null }])).toBe('a,b,c\n"x,y","he said ""hi""",');
  });
  it('reads a Drive folder id from a link', () => {
    expect(folderIdFrom('https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp?usp=sharing')).toBe('1AbCdEfGhIjKlMnOp');
    expect(folderIdFrom('1AbCdEfGhIjKlMnOp')).toBe('1AbCdEfGhIjKlMnOp');
  });
  it('fills email templates', () => {
    expect(fill('Hi {{name}}, {{missing}}!', { name: 'Joan' })).toBe('Hi Joan, !');
  });
});
