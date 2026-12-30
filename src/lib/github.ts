// Saves files to the website's GitHub project. The website rebuilds itself after every save.
// Uses the gallery's own GitHub App (GITHUB_APP_ID and GITHUB_APP_KEY secrets), installed on the website project only.
import { appJwt } from './githubapp';
import type { Bindings } from '../env';
import type { Settings } from './defaults';

/** A problem with a message that is fine to show on screen. */
export class WebsiteError extends Error {}

export type FileChange = { path: string; text: string } | { path: string; base64: string } | { path: string; remove: true };

export const websiteConnected = (env: Bindings) => !!env.GITHUB_APP_ID && !!env.GITHUB_APP_KEY;

const encPath = (p: string) => p.split('/').map(encodeURIComponent).join('/');

type Init = { method: string; body: unknown };

async function send(env: Bindings, path: string, auth: string, init?: Init): Promise<Response> {
  try {
    return await fetch(`${env.GITHUB_API_URL || 'https://api.github.com'}${path}`, {
      method: init?.method ?? 'GET',
      headers: { Authorization: `Bearer ${auth}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'rainmoth-portal', ...(init ? { 'Content-Type': 'application/json' } : {}) },
      body: init ? JSON.stringify(init.body) : undefined,
    });
  } catch (e) {
    console.error('github unreachable', e);
    throw new WebsiteError('The website’s files couldn’t be reached. Please try again in a few minutes.');
  }
}

/** The current one-hour pass, kept while this copy of the portal is running. */
let pass: { for: string; token: string; until: number } | null = null;

async function getPass(env: Bindings, s: Settings, fresh = false): Promise<string> {
  if (!websiteConnected(env)) throw new WebsiteError('The website isn’t connected to the portal yet.');
  const repo = s.website.repo;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new WebsiteError('The website’s GitHub project name isn’t right. Check Settings › Website.');
  const id = `${env.GITHUB_APP_ID}:${repo}`;
  if (!fresh && pass?.for === id && pass.until > Date.now() + 5 * 60000) return pass.token;
  pass = null;
  let jwt: string;
  try {
    jwt = await appJwt(env.GITHUB_APP_ID!, env.GITHUB_APP_KEY!);
  } catch (e) {
    console.error('github app key unusable', e instanceof Error ? e.message : '');
    throw new WebsiteError('The website key (GITHUB_APP_KEY) isn’t a complete key file. Paste the whole file in again.');
  }
  const found = await send(env, `/repos/${repo}/installation`, jwt);
  if (found.status === 401) throw new WebsiteError('GitHub didn’t accept the website key. Check that GITHUB_APP_ID and GITHUB_APP_KEY belong to the same app.');
  if (found.status === 404) throw new WebsiteError('The gallery’s GitHub App isn’t installed on the website project.');
  const { id: installation } = await ok<{ id: number }>(found);
  // Ask for the website project and its files only, even if the app is ever given more.
  const made = await send(env, `/app/installations/${installation}/access_tokens`, jwt, { method: 'POST', body: { repositories: [repo.split('/')[1]], permissions: { contents: 'write' } } });
  if (made.status === 403 || made.status === 422) throw new WebsiteError('The gallery’s GitHub App can’t change the website’s files. Its Contents permission needs to be Read and write.');
  const t = await ok<{ token: string; expires_at: string }>(made);
  pass = { for: id, token: t.token, until: Date.parse(t.expires_at) };
  return t.token;
}

async function call(env: Bindings, s: Settings, path: string, init?: Init): Promise<Response> {
  const url = `/repos/${s.website.repo}${path}`;
  let res = await send(env, url, await getPass(env, s), init);
  if (res.status === 401) res = await send(env, url, await getPass(env, s, true), init); // the pass was cancelled early: get another
  if (res.status === 401 || res.status === 403 || res.status === 429) {
    console.error('github refused', path, res.status, (await res.text()).slice(0, 500));
    throw new WebsiteError('GitHub refused the change to the website. Please try again in a few minutes.');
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

/** The name and text of every file in a folder, in one request however many there are (a missing folder is empty). */
export async function readFolder(env: Bindings, s: Settings, dir: string): Promise<{ name: string; text: string }[]> {
  const [owner, name] = s.website.repo.split('/');
  const body = {
    query: 'query($owner:String!,$name:String!,$ref:String!,$dir:String!){repository(owner:$owner,name:$name){ref(qualifiedName:$ref){name} object(expression:$dir){... on Tree{entries{name object{... on Blob{text}}}}}}}',
    variables: { owner, name, ref: `refs/heads/${s.website.branch}`, dir: `${s.website.branch}:${dir}` },
  };
  const ask = async (fresh: boolean) => send(env, '/graphql', await getPass(env, s, fresh), { method: 'POST', body });
  let res = await ask(false);
  if (res.status === 401) res = await ask(true); // the pass was cancelled early: get another
  type Entry = { name: string; object: { text?: string | null } | null };
  const reply = await ok<{ data?: { repository: { ref: unknown; object: { entries?: Entry[] } | null } | null }; errors?: unknown }>(res);
  const repo = reply.data?.repository;
  if (reply.errors || !repo?.ref) {
    console.error('github folder unreadable', dir, JSON.stringify(reply.errors ?? 'no such branch').slice(0, 500));
    throw new WebsiteError('The website’s files couldn’t be reached. Please try again in a few minutes.');
  }
  return (repo.object?.entries ?? []).flatMap((e) => (typeof e.object?.text === 'string' ? [{ name: e.name, text: e.object.text }] : []));
}

/** Throws, with what to fix, unless the portal can change the website's files right now. */
export async function checkConnection(env: Bindings, s: Settings): Promise<void> {
  await getPass(env, s, true);
  const res = await call(env, s, `/git/ref/heads/${encPath(s.website.branch)}`);
  if (res.status === 404) throw new WebsiteError(`The website project has no branch called ${s.website.branch}. Check Settings › Website.`);
  await ok(res);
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
