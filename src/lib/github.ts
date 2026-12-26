// Saves files to the website's GitHub project. The website rebuilds itself after every save.
// The key (GITHUB_TOKEN secret) should reach the website project only, with "Contents: read and write".
import type { Bindings } from '../env';
import type { Settings } from './defaults';

/** A problem with a message that is fine to show on screen. */
export class WebsiteError extends Error {}

export type FileChange = { path: string; text: string } | { path: string; base64: string } | { path: string; remove: true };

export const websiteConnected = (env: Bindings) => !!env.GITHUB_TOKEN;

const encPath = (p: string) => p.split('/').map(encodeURIComponent).join('/');

async function call(env: Bindings, s: Settings, path: string, init?: { method: string; body: unknown }): Promise<Response> {
  if (!env.GITHUB_TOKEN) throw new WebsiteError('The website isn’t connected to the portal yet.');
  if (!/^[\w.-]+\/[\w.-]+$/.test(s.website.repo)) throw new WebsiteError('The website’s GitHub project name isn’t right. Check Settings › Website.');
  let res: Response;
  try {
    res = await fetch(`${env.GITHUB_API_URL || 'https://api.github.com'}/repos/${s.website.repo}${path}`, {
      method: init?.method ?? 'GET',
      headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'rainmoth-portal', ...(init ? { 'Content-Type': 'application/json' } : {}) },
      body: init ? JSON.stringify(init.body) : undefined,
    });
  } catch (e) {
    console.error('github unreachable', e);
    throw new WebsiteError('The website’s files couldn’t be reached. Please try again in a few minutes.');
  }
  if (res.status === 401) throw new WebsiteError('The portal’s key to the website has run out or is wrong. The committee needs to put in a new one.');
  if (res.status === 403 || res.status === 429) {
    console.error('github refused', path, res.status, await res.text());
    throw new WebsiteError('The website refused the change. The portal’s key may not have the right access.');
  }
  return res;
}

async function ok<T>(res: Response): Promise<T> {
  if (!res.ok) {
    console.error('github error', res.url, res.status, (await res.text()).slice(0, 500));
    throw new WebsiteError('The website’s files couldn’t be reached. Please try again in a few minutes.');
  }
  return res.json() as Promise<T>;
}

function fromBase64(b64: string): string {
  const bin = atob(b64.replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

/** File names in a folder (a missing folder is empty). */
export async function listFiles(env: Bindings, s: Settings, dir: string): Promise<string[]> {
  const res = await call(env, s, `/contents/${encPath(dir)}?ref=${encodeURIComponent(s.website.branch)}`);
  if (res.status === 404) return [];
  return (await ok<{ name: string; type: string }[]>(res)).filter((x) => x.type === 'file').map((x) => x.name);
}

/** A text file, or null if it isn't there. */
export async function readFile(env: Bindings, s: Settings, path: string, ref = s.website.branch): Promise<string | null> {
  const res = await call(env, s, `/contents/${encPath(path)}?ref=${encodeURIComponent(ref)}`);
  if (res.status === 404) return null;
  return fromBase64((await ok<{ content: string }>(res)).content);
}

/** Can the key see the project, may it save, and when does it run out? */
export async function checkConnection(env: Bindings, s: Settings): Promise<{ canSave: boolean; expires: string | null }> {
  const res = await call(env, s, '');
  if (res.status === 404) throw new WebsiteError('The portal’s key can’t see the website’s GitHub project.');
  const repo = await ok<{ permissions?: { push?: boolean } }>(res);
  return { canSave: repo.permissions?.push !== false, expires: res.headers.get('github-authentication-token-expiration')?.slice(0, 10) ?? null };
}

/**
 * Save several files as one change, so the website never shows half of it.
 * `expect` is what a file must still contain (null = must not exist). If someone changed it
 * in the meantime nothing is saved.
 */
export async function saveFiles(env: Bindings, s: Settings, message: string, changes: FileChange[], expect?: { path: string; text: string | null }): Promise<void> {
  const post = async <T>(path: string, body: unknown) => ok<T>(await call(env, s, path, { method: 'POST', body }));
  const blobs = new Map<string, string>();
  for (const f of changes) if ('base64' in f) blobs.set(f.path, (await post<{ sha: string }>('/git/blobs', { content: f.base64, encoding: 'base64' })).sha);
  const branch = encPath(s.website.branch);
  // Someone else may save at the same moment: then start again from their version.
  for (let attempt = 0; attempt < 3; attempt++) {
    const head = (await ok<{ object: { sha: string } }>(await call(env, s, `/git/ref/heads/${branch}`))).object.sha;
    if (expect && (await readFile(env, s, expect.path, head)) !== expect.text) {
      throw new WebsiteError('Someone else has changed this on the website since. Open it again from “Change or remove an event” so their change isn’t lost.');
    }
    const base = (await ok<{ tree: { sha: string } }>(await call(env, s, `/git/commits/${head}`))).tree.sha;
    const tree = (await post<{ sha: string }>('/git/trees', {
      base_tree: base,
      tree: changes.map((f) => ({ path: f.path, mode: '100644', type: 'blob', ...('remove' in f ? { sha: null } : 'text' in f ? { content: f.text } : { sha: blobs.get(f.path) }) })),
    })).sha;
    if (tree === base) return; // already like this
    const commit = (await post<{ sha: string }>('/git/commits', { message, tree, parents: [head] })).sha;
    const moved = await call(env, s, `/git/refs/heads/${branch}`, { method: 'PATCH', body: { sha: commit, force: false } });
    if (moved.ok) return;
    if (moved.status !== 422 && moved.status !== 409) await ok(moved);
  }
  throw new WebsiteError('The website is busy with another change. Please try again in a minute.');
}
