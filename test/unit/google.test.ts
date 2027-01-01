import { describe, it, expect, vi } from 'vitest';
import { folderIdFrom, findOrCreate } from '../../src/lib/google';

describe('Google Drive', () => {
  it('reads a Drive folder id from a link', () => {
    expect(folderIdFrom('https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp?usp=sharing')).toBe('1AbCdEfGhIjKlMnOp');
    expect(folderIdFrom('1AbCdEfGhIjKlMnOp')).toBe('1AbCdEfGhIjKlMnOp');
  });
  it('escapes backslashes and quotes in Drive searches', async () => {
    const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify({ files: [{ id: 'f1' }] })));
    vi.stubGlobal('fetch', fetchMock);
    await findOrCreate('token', 'parent', "a\\' or b", 'text/plain');
    const q = new URL(fetchMock.mock.calls[0][0]).searchParams.get('q');
    expect(q).toContain("name = 'a\\\\\\' or b' and");
  });
});
