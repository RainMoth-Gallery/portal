// A stand-in for the parts of GitHub the portal uses, so nothing ever touches the real website.
// Used by the tests, and can be served on localhost and pointed at with GITHUB_API_URL.
export function fakeGithub(start: Record<string, string> = {}) {
  const trees = new Map<string, Record<string, string>>();
  const commits = new Map<string, string>();
  const blobs = new Map<string, string>();
  let n = 0;
  const addCommit = (files: Record<string, string>) => {
    const tree = `t${++n}`;
    trees.set(tree, files);
    const sha = `c${++n}`;
    commits.set(sha, tree);
    return sha;
  };
  let head = addCommit({ ...start });
  const files = (ref: string) => trees.get(commits.get(ref === 'main' ? head : ref)!)!;
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
  const b64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));

  const fake = {
    /** True: the website can't be reached. */
    down: false,
    /** True: the next save happens, but the answer is lost on the way back. */
    loseReply: false,
    saves: 0,
    get files() { return files('main'); },
    /** A change made some other way (Pages CMS, another person). */
    edit(path: string, text: string | null) {
      const next = { ...files('main') };
      if (text === null) delete next[path]; else next[path] = text;
      head = addCommit(next);
    },
    async fetch(input: string, init?: { method?: string; body?: unknown }): Promise<Response> {
      if (fake.down) throw new Error('offline');
      const url = new URL(input);
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const path = url.pathname;
      if (path.endsWith('/installation')) return json({ id: 1 });
      if (path.endsWith('/access_tokens')) return json({ token: 'test', expires_at: new Date(Date.now() + 3600000).toISOString() });
      if (path === '/graphql') {
        const dir = `${String(body.variables.dir).split(':')[1]}/`;
        const entries = Object.entries(files('main')).filter(([p]) => p.startsWith(dir)).map(([p, text]) => ({ name: p.slice(dir.length), object: { text } }));
        return json({ data: { repository: { ref: { name: 'main' }, object: { entries } } } });
      }
      const rest = decodeURIComponent(path.replace(/^\/repos\/[^/]+\/[^/]+/, ''));
      if (rest.startsWith('/contents/')) {
        const want = rest.slice('/contents/'.length);
        const all = files(url.searchParams.get('ref') ?? 'main');
        if (all[want] !== undefined) return json({ content: b64(all[want]) });
        const inside = Object.keys(all).filter((p) => p.startsWith(`${want}/`));
        return inside.length ? json(inside.map((p) => ({ name: p.slice(want.length + 1), type: 'file' }))) : json({}, 404);
      }
      if (rest === '/git/ref/heads/main') return json({ object: { sha: head } });
      if (rest.startsWith('/git/commits/')) return json({ tree: { sha: commits.get(rest.split('/').pop()!) } });
      if (rest === '/git/blobs') {
        const sha = `b${++n}`;
        blobs.set(sha, `binary:${body.content.length}`);
        return json({ sha });
      }
      if (rest === '/git/trees') {
        const next = { ...trees.get(body.base_tree)! };
        for (const f of body.tree) {
          if (f.sha === null) delete next[f.path];
          else next[f.path] = f.content ?? blobs.get(f.sha)!;
        }
        if (JSON.stringify(next) === JSON.stringify(trees.get(body.base_tree))) return json({ sha: body.base_tree });
        const sha = `t${++n}`;
        trees.set(sha, next);
        return json({ sha });
      }
      if (rest === '/git/commits' && method === 'POST') {
        const sha = `c${++n}`;
        commits.set(sha, body.tree);
        return json({ sha });
      }
      if (rest === '/git/refs/heads/main') {
        head = body.sha;
        fake.saves++;
        if (fake.loseReply) { fake.loseReply = false; throw new Error('connection lost'); }
        return json({});
      }
      return json({ message: `not in the stand-in: ${method} ${rest}` }, 404);
    },
  };
  return fake;
}
