import { describe, it, expect, vi } from 'vitest';
import { upcomingEvents, readEvent, writeEvent, checkStep, webAddress, slug, cleanJpeg, hoursForWebsite, type EventData } from '../../src/lib/website';
import { appJwt } from '../../src/lib/githubapp';
import { DEFAULTS } from '../../src/lib/defaults';
import { privateKey, publicKey } from '../support/keys';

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
    const { createVerify } = await import('node:crypto');
    for (const pem of [privateKey, privateKey.replace(/\n/g, ' '), privateKey.replace(/\n/g, '\\n'), `"${privateKey}"`]) {
      const [h, b, sig] = (await appJwt(' 12345 ', pem)).split('.');
      expect(createVerify('RSA-SHA256').update(`${h}.${b}`).verify(publicKey, sig, 'base64url')).toBe(true);
      expect(JSON.parse(Buffer.from(b, 'base64url').toString()).iss).toBe('12345');
    }
    await expect(appJwt('1', 'half a key')).rejects.toThrow();
  });
});

describe('coming up: reading website events', () => {
  const s = { ...DEFAULTS, website: { ...DEFAULTS.website, repo: 'owner/site', branch: 'main' } };
  const event = (title: string, date: string, extra = '') => `---\ntitle: "${title}"\ndate: ${date}\nstartTime: "9:00"\n${extra}---\n`;
  const folder = (files: Record<string, string>) => ({ data: { repository: { ref: { name: 'main' }, object: { entries: Object.entries(files).map(([name, text]) => ({ name, object: { text } })) } } } });
  const env = { GITHUB_APP_ID: '1', GITHUB_APP_KEY: privateKey } as any;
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
    const found = await upcomingEvents(env, s, '2026-12-29');
    expect(found.map((e) => e.title)).toEqual(['Moved', 'Today']);
    expect(found[0].startTime).toBe('09:00');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
  it('fails rather than showing nothing when the website can’t be read', async () => {
    vi.stubGlobal('fetch', github(async () => { throw new Error('offline'); }));
    await expect(upcomingEvents(env, s, '2026-12-29')).rejects.toThrow();
    vi.stubGlobal('fetch', github(async () => new Response('{"data":{"repository":{"ref":null,"object":null}}}')));
    await expect(upcomingEvents(env, s, '2026-12-29')).rejects.toThrow();
    vi.stubGlobal('fetch', github(() => new Promise<Response>(() => {})));
    await expect(upcomingEvents(env, s, '2026-12-29', 20)).rejects.toThrow('too long');
    await expect(upcomingEvents({} as any, s, '2026-12-29')).rejects.toThrow('connected');
  });
});
