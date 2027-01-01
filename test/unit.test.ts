import { describe, it, expect, vi } from 'vitest';
import { toCents, money, likelyTendered, artistShare } from '../src/lib/money';
import { formatCode } from '../src/lib/numbers';
import { sanitizeHtml, textToHtml } from '../src/lib/sanitize';
import { addDays, weekday, startOfWeek, prettyTime, daysBetween } from '../src/lib/time';
import { shiftsForDate, canDrop, currentSlot } from '../src/lib/roster';
import { DEFAULTS } from '../src/lib/defaults';
import { draftTotal, amountDue } from '../src/routes/sales';
import { toCsv } from '../src/routes/committee';
import { folderIdFrom, findOrCreate } from '../src/lib/google';
import { fill } from '../src/lib/email';
import { appJwt } from '../src/lib/githubapp';
import { comingUp } from '../src/lib/comingup';
import { nextStep, outsideHours, problem, steps, type Answers } from '../src/lib/addflow';
import { upcomingEvents, readEvent, writeEvent, checkStep, webAddress, slug, cleanJpeg, hoursForWebsite, type EventData } from '../src/lib/website';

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
    // 10:30am on Tuesday 5 January in Adelaide. Drops need 3 days' notice.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-05T00:00:00Z'));
    try {
      expect(canDrop(s, '2027-01-08')).toEqual({ ok: true });
      for (const date of ['2027-01-07', '2027-01-05']) {
        expect(canDrop(s, date)).toMatchObject({ ok: false, reason: expect.stringContaining('3 or more days ahead') });
      }
      expect(canDrop(s, '2027-01-04')).toEqual({ ok: false, reason: 'That shift has passed.' });
    } finally {
      vi.useRealTimers();
    }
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

import { quote, periodEnd, periodStart, memberStatus, lapseDate, addMonths, monthsCovered } from '../src/lib/membership';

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

import { receiptText, receiptNo } from '../src/lib/receipt';
describe('receipts', () => {
  const sale = { id: 42, date: '2026-11-23', total_cents: 9000, method: 'cash', voucher_code: null, voucher_cents: 0, cash_received_cents: 10000, change_cents: 1000 };
  const lines = [{ description: 'Bowl', price_cents: 8000, qty: 1, kind: 'custom' }, { description: 'Donation', price_cents: 1000, qty: 1, kind: 'donation' }];
  it('is a plain receipt when not registered for GST, with full date and ABN', () => {
    const s = { ...DEFAULTS, receipts: { ...DEFAULTS.receipts, abn: '12 345 678 901' } };
    const t = receiptText(s, sale, lines).rows.join('\n');
    expect(receiptNo(s, 42)).toBe('R-00042');
    expect(t).toContain('Receipt R-00042');
    expect(t).toContain('ABN 12 345 678 901');
    expect(t).toContain('23 November 2026');
    expect(t).not.toMatch(/GST|Tax invoice/);
    expect(t).toContain('Donations are not tax deductible.');
  });
  it('becomes a tax invoice over $82.50 only when GST-registered, and a gift receipt when a DGR', () => {
    const s = { ...DEFAULTS, receipts: { ...DEFAULTS.receipts, gst_registered: true, dgr: true } };
    const t = receiptText(s, sale, lines).rows.join('\n');
    expect(t).toContain('Tax invoice R-00042');
    expect(t).toContain('includes GST of $8.18');
    expect(t).toContain('is a gift to');
  });
});

import { areasFor } from '../src/views/ui';
import { prefsFromForm } from '../src/routes/phone';
import { permissionsOf } from '../src/lib/auth';

describe('areas for people with more than one role', () => {
  const person = (roles: string[]) => ({ id: 1, name: 'A', email: null, phone: null, roles, active: 1, inducted: 1, tips_hidden: [] });
  it('volunteer, artist and committee get all three, in order', () => {
    expect(areasFor(permissionsOf(person(['artist', 'committee', 'volunteer']), DEFAULTS as any))).toEqual(['volunteer', 'artist', 'committee']);
  });
  it('an artist only has one area', () => {
    expect(areasFor(permissionsOf(person(['artist']), DEFAULTS as any))).toEqual(['artist']);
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

import { sanitizeHtml as _san } from '../src/lib/sanitize';
import { toCsv as _csv } from '../src/routes/committee';
describe('security fixes', () => {
  it('guide cleaner cannot be tricked into making a script', () => {
    for (const bad of ['<<x>script>alert(1)<</x>/script>', '<<x>img src=x onerror=alert(1)>', '<scr<script>ipt>alert(1)</script>']) {
      const out = _san(bad);
      expect(out).not.toMatch(/<script|onerror/i);
    }
    expect(_san('<p>Hello <b>there</b></p>')).toBe('<p>Hello <b>there</b></p>');
  });
  it('guide cleaner leaves no unfinished tag behind', () => {
    for (const bad of ['<img src=x onerror=alert(1) ', '<script', '<!-- <img src=x onerror=alert(1)', '<iframe src=//evil', '</p', '<']) {
      const out = _san(`<p>hi</p>${bad}`);
      expect(out.replace('<p>hi</p>', '')).not.toContain('<');
    }
    expect(_san('<p>2 < 3</p>')).toBe('<p>2 &lt; 3</p>');
  });
  it('escapes backslashes and quotes in Drive searches', async () => {
    const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify({ files: [{ id: 'f1' }] })));
    vi.stubGlobal('fetch', fetchMock);
    try {
      await findOrCreate('token', 'parent', "a\\' or b", 'text/plain');
      const q = new URL(fetchMock.mock.calls[0][0]).searchParams.get('q');
      expect(q).toContain("name = 'a\\\\\\' or b' and");
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('CSV marks formulas as text', () => {
    expect(_csv([{ name: '=HYPERLINK("x")', n: -5 }])).toContain(`"'=HYPERLINK(""x"")"`);
    expect(_csv([{ name: '=1+1', n: -5 }]).split('\n')[1]).toBe("'=1+1,-5");
  });
});

import { shiftMax } from '../src/lib/defaults';
describe('optional extra places', () => {
  const base = { id: 'am', label: '10–1', start: '10:00', end: '13:00' };
  it('defaults to the number needed', () => {
    expect(shiftMax({ ...base, volunteers: 1 })).toBe(1);
  });
  it('allows extra places', () => {
    expect(shiftMax({ ...base, volunteers: 1, max: 2 })).toBe(2);
  });
  it('is never fewer than the number needed', () => {
    expect(shiftMax({ ...base, volunteers: 3, max: 1 })).toBe(3);
  });
});

import { safeUploadType, serveUpload } from '../src/lib/uploads';
import { sessionSecret } from '../src/lib/crypto';

describe('uploads', () => {
  it('only stores safe types', () => {
    expect(safeUploadType('image/jpeg', 'image')).toBe('image/jpeg');
    expect(safeUploadType('IMAGE/PNG; charset=x', 'image')).toBe('image/png');
    expect(safeUploadType('text/html', 'image_or_pdf')).toBeNull();
    expect(safeUploadType('image/svg+xml', 'image_or_pdf')).toBeNull();
    expect(safeUploadType('application/pdf', 'image')).toBeNull();
    expect(safeUploadType('application/pdf', 'image_or_pdf')).toBe('application/pdf');
    expect(safeUploadType('', 'image')).toBeNull();
  });
  it('serves old unsafe files as downloads, never as pages', () => {
    const obj = (type?: string) => ({ body: null, httpMetadata: type ? { contentType: type } : {} }) as unknown as R2ObjectBody;
    const bad = serveUpload(obj('text/html'), 'private');
    expect(bad.headers.get('content-type')).toBe('application/octet-stream');
    expect(bad.headers.get('content-disposition')).toBe('attachment');
    expect(bad.headers.get('x-content-type-options')).toBe('nosniff');
    expect(bad.headers.get('content-security-policy')).toContain('sandbox');
    const img = serveUpload(obj('image/jpeg'), 'private');
    expect(img.headers.get('content-type')).toBe('image/jpeg');
    expect(img.headers.get('content-disposition')).toBeNull();
    expect(serveUpload(obj(), 'private').headers.get('content-type')).toBe('application/octet-stream');
  });
});

describe('sessionSecret', () => {
  it('never falls back outside demo mode', () => {
    expect(sessionSecret({ SESSION_SECRET: 'abc' })).toBe('abc');
    expect(sessionSecret({ DEMO_MODE: 'true' })).toBe('dev-secret');
    expect(() => sessionSecret({})).toThrow();
    expect(() => sessionSecret({ DEMO_MODE: 'false' })).toThrow();
  });
});

describe('website', () => {
  const file = '---\ntitle: Old & new\ntype: Market\ndate: 2027-03-01\nstartTime: 11:00\nsummary: Long text that\n  runs over two lines.\nextra: keep me\ndraft: false\n---\nBody stays\n';
  const e: EventData = { title: 'No', type: 'Other', date: '2027-02-14', startTime: '10:00', endTime: '', price: '', summary: 'He said "hi": #1\nLine two', bookingLink: '', image: '' };
  it('reads what the admin page writes', () => {
    expect(readEvent(file)).toMatchObject({ title: 'Old & new', date: '2027-03-01', startTime: '11:00', summary: 'Long text that runs over two lines.', draft: false });
    expect(readEvent('no front matter')).toBeNull();
  });
  it('writes a file that reads back the same and keeps unknown parts', () => {
    expect(readEvent(writeEvent(null, e))).toEqual({ ...e, draft: false });
    const out = writeEvent(file, { ...readEvent(file)!, title: '2027-01-01' });
    expect(out).toContain('extra: keep me');
    expect(out.endsWith('---\nBody stays\n')).toBe(true);
    expect(out).toContain('title: "2027-01-01"');
    expect(readEvent(out)!.title).toBe('2027-01-01');
  });
  it('checks answers', () => {
    expect(checkStep('when', e, '2027-01-01')).toBeNull();
    expect(checkStep('when', { ...e, date: '2027-02-30' }, '2027-01-01')).toBeTruthy();
    expect(checkStep('when', { ...e, date: '2026-02-01' }, '2027-01-01')).toBeTruthy();
    expect(checkStep('when', { ...e, endTime: '09:00' }, '2027-01-01')).toBeTruthy();
    expect(webAddress('javascript:alert(1)')).toBe(false);
    expect(webAddress('https://events.humanitix.com/x')).toBe(true);
    expect(slug('Enchanted Forests & Café’s!')).toBe('enchanted-forests-and-cafes');
  });
  it('only takes photos the phone has re-saved', () => {
    const j = new Uint8Array(200); j.set([0xff, 0xd8, 0xff, 0xe0]);
    expect(cleanJpeg(j)).toBe(true);
    j.set([0x45, 0x78, 0x69, 0x66, 0], 6);
    expect(cleanJpeg(j)).toBe(false);
    expect(cleanJpeg(new TextEncoder().encode('<svg>'.repeat(50)))).toBe(false);
  });
  it('sends hours Monday first, and keeps private closures private', () => {
    const s = structuredClone(DEFAULTS);
    const h = hoursForWebsite(s, [{ date_from: '2027-01-05', date_to: '2027-01-05', reason: 'extreme heat.', show_banner: 1 }, { date_from: '2027-01-06', date_to: '2027-01-06', reason: 'secret', show_banner: 0 }], '2027-01-01');
    expect(h.hours).toHaveLength(7);
    expect(h.hours[0].day).toBe('Monday');
    expect(h.closures).toHaveLength(1);
    expect(h.closures[0].showFrom).toBe('2027-01-02');
    expect(h.closures[0].message).toContain('(extreme heat).');
    expect(JSON.stringify(h)).not.toContain('secret');
  });
});

describe('github app key', () => {
  it('signs with the key file GitHub gives, however it was pasted', async () => {
    // @ts-expect-error node types aren't installed; the tests run in Node
    const { generateKeyPairSync, createVerify } = await import('node:crypto');
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    for (const pem of [privateKey, privateKey.replace(/\n/g, ' '), privateKey.replace(/\n/g, '\\n'), `"${privateKey}"`]) {
      const [h, b, sig] = (await appJwt(' 12345 ', pem)).split('.');
      expect(createVerify('RSA-SHA256').update(`${h}.${b}`).verify(publicKey, sig, 'base64url')).toBe(true);
      expect(JSON.parse(Buffer.from(b, 'base64url').toString()).iss).toBe('12345');
    }
    await expect(appJwt('1', 'half a key')).rejects.toThrow();
  });
});

describe('coming up', () => {
  const rows = {
    closures: [{ id: 1, date_from: '2026-12-28', date_to: '2027-01-01', reason: 'Summer break', show_banner: 1 }],
    notes: [{ id: 1, date_from: '2027-01-17', date_to: '2027-01-17', text: 'Pageant in town' }, { id: 2, date_from: '2026-12-01', date_to: '2026-12-02', text: 'Gone' }],
    shifts: [{ id: 3, date: '2027-01-01', start: '15:00', end: '16:00', label: 'Bus group', volunteers: 2, max: null, note: null, public: 0, people: 1 }],
    workshops: [{ id: 4, title: 'Watercolour', date: '2027-01-17', start_time: '13:00', end_time: null, places: 10, booked: 3 }],
    events: [{ title: 'Exhibition opening night', date: '2027-01-17', startTime: '18:00', endTime: '20:00', type: 'Exhibition opening' }],
  };
  const list = comingUp(rows, '2026-12-29');

  it('lists soonest first, keeps what is under way and drops what has finished', () => {
    expect(list.map((x) => x.title)).toEqual(['Summer break', 'Bus group', 'Watercolour', 'Exhibition opening night', 'Pageant in town']);
  });
  it('describes shifts and workshops', () => {
    expect(list[1].detail).toContain('1 of 2 volunteers');
    expect(list[1].detail).toContain('not on the roster: gallery closed');
    expect(list[2].detail).toContain('3 of 10 booked');
  });
  it('includes website events', () => {
    expect(list[3]).toMatchObject({ kind: 'event', from: '2027-01-17', start: '18:00' });
    expect(list[3].detail).toContain('Exhibition opening');
  });
});

describe('coming up: reading website events', () => {
  const s = { ...DEFAULTS, website: { ...DEFAULTS.website, repo: 'owner/site', branch: 'main' } };
  const event = (title: string, date: string, extra = '') => `---\ntitle: "${title}"\ndate: ${date}\nstartTime: "9:00"\n${extra}---\n`;
  const folder = (files: Record<string, string>) => ({ data: { repository: { ref: { name: 'main' }, object: { entries: Object.entries(files).map(([name, text]) => ({ name, object: { text } })) } } } });
  async function env() {
    // @ts-expect-error node types aren't installed; the tests run in Node
    const { generateKeyPairSync } = await import('node:crypto');
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    return { GITHUB_APP_ID: '1', GITHUB_APP_KEY: privateKey } as any;
  }
  const github = (graphql: () => Promise<Response>) => vi.fn(async (url: string) =>
    url.endsWith('/installation') ? new Response('{"id":1}')
    : url.endsWith('/access_tokens') ? new Response('{"token":"t","expires_at":"2000-01-01T00:00:00Z"}')
    : graphql());

  it('keeps published events from today on, in one request for the files', async () => {
    const fetchMock = github(async () => new Response(JSON.stringify(folder({
      // Named for an earlier date than it is now on: the date inside the file counts.
      '2026-01-01-moved.md': event('Moved', '2027-02-01'),
      '2026-12-29-today.md': event('Today', '2026-12-29'),
      '2026-12-01-old.md': event('Old', '2026-12-01'),
      '2027-03-01-draft.md': event('Draft', '2027-03-01', 'draft: true\n'),
      'sample-x.md': event('Sample', '2027-03-01'),
    }))));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const found = await upcomingEvents(await env(), s, '2026-12-29');
      expect(found.map((e) => e.title)).toEqual(['Moved', 'Today']);
      expect(found[0].startTime).toBe('09:00');
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally { vi.unstubAllGlobals(); }
  });
  it('fails rather than showing nothing when the website can’t be read', async () => {
    const e = await env();
    try {
      vi.stubGlobal('fetch', github(async () => { throw new Error('offline'); }));
      await expect(upcomingEvents(e, s, '2026-12-29')).rejects.toThrow();
      vi.stubGlobal('fetch', github(async () => new Response('{"data":{"repository":{"ref":null,"object":null}}}')));
      await expect(upcomingEvents(e, s, '2026-12-29')).rejects.toThrow();
      vi.stubGlobal('fetch', github(() => new Promise<Response>(() => {})));
      await expect(upcomingEvents(e, s, '2026-12-29', 20)).rejects.toThrow('too long');
      await expect(upcomingEvents({} as any, s, '2026-12-29')).rejects.toThrow('connected');
    } finally { vi.unstubAllGlobals(); }
  });
});

describe('add to calendar', () => {
  const day = { open: true, shifts: [{ id: 'd', label: 'Day', start: '10:00', end: '14:30', volunteers: 1 }] };
  const bus: Answers = { kind: 'shift', name: 'Bus of 30', date: '2027-01-13', start: '15:00', end: '16:00', public: 'no' };

  it('suggests a shift that joins onto closing', () => {
    expect(outsideHours(day, '2027-01-13', '15:00', '16:00')).toEqual({ outside: 'The gallery closes at 2:30pm.', from: '14:30', to: '16:30' });
    expect(outsideHours(day, '2027-01-13', '09:00', '10:30')).toEqual({ outside: 'The gallery opens at 10am.', from: '09:00', to: '10:00' });
    expect(outsideHours(day, '2027-01-13', '09:00', '15:00')).toMatchObject({ from: '09:00', to: '15:30' });
    expect(outsideHours(day, '2027-01-13', '11:00', '12:00').outside).toBeNull();
    expect(outsideHours({ open: false, shifts: [] }, '2027-01-10', '14:00', '16:00')).toEqual({ outside: 'The gallery is not open on Sundays.', from: '14:00', to: '16:00' });
  });
  it('asks one thing at a time about a closed day', () => {
    const a: Answers = { kind: 'closed', name: 'Heat', date: '2027-01-13' };
    expect(steps(a)).toEqual(['kind', 'name', 'date', 'last', 'banner', 'email', 'check']);
    expect(nextStep({ ...a, last: '2027-01-14', banner: 'no' })).toBe('email');
  });
  it('asks how many, who and a note for an extra shift', () => {
    expect(nextStep(bus)).toBe('count');
    expect(nextStep({ ...bus, count: '2', who: 'none' })).toBe('note');
    expect(nextStep({ ...bus, count: '2', who: 'none', nonote: '1', notify: 'yes' })).toBe('check');
  });
  it('asks when volunteers are needed for an event only if they are', () => {
    const talk: Answers = { ...bus, kind: 'event', type: 'Workshop', about: 'x', photo: 'none', price: '0', book: 'no' };
    expect(nextStep(talk)).toBe('vol');
    expect(nextStep({ ...talk, vol: 'no' })).toBe('check');
    expect(nextStep({ ...talk, vol: 'yes' })).toBe('hours');
    expect(problem({ ...talk, vol: 'yes', from: '16:00', to: '15:00' }, '2026-12-29')?.step).toBe('hours');
  });
  it('keeps a note with no set time short', () => {
    const a: Answers = { kind: 'note', name: 'Pageant', date: '2027-01-13', notime: '1' };
    expect(nextStep(a)).toBe('last');
    expect(nextStep({ ...a, last: '2027-01-15' })).toBe('check');
    expect(problem({ ...a, last: '2027-06-01' }, '2026-12-29')?.step).toBe('last');
    // Only a note can have no set time.
    expect(nextStep({ kind: 'shift', name: 'Bus', date: '2027-01-13', notime: '1' })).toBe('time');
  });
  it('sends bad answers back to their question', () => {
    expect(problem({ ...bus, date: '2026-01-01' }, '2026-12-29')?.step).toBe('date');
    expect(problem({ ...bus, end: '14:00' }, '2026-12-29')?.step).toBe('time');
    expect(problem(bus, '2026-12-29')).toBeNull();
  });
});
