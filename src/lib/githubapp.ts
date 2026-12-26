// Signs in to GitHub as the gallery's own GitHub App. The app belongs to the gallery's GitHub
// organisation, not to a person, and its key never runs out. GitHub swaps it for a pass that
// lasts an hour and only reaches the website project; a new one is fetched when needed.

function der(tag: number, ...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const size = len < 128 ? [len] : len < 256 ? [0x81, len] : [0x82, len >> 8, len & 255];
  const out = new Uint8Array(1 + size.length + len);
  out.set([tag, ...size]);
  let at = 1 + size.length;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/**
 * The key file as GitHub gives it ("BEGIN RSA PRIVATE KEY"), in the form the browser-style crypto here needs.
 * Forgiving about how it was pasted: lost line breaks and stray quotes are fine.
 */
export function keyBytes(pem: string): Uint8Array<ArrayBuffer> {
  const m = /-----BEGIN (RSA )?PRIVATE KEY-----([\s\S]+?)-----END (?:RSA )?PRIVATE KEY-----/.exec(pem);
  if (!m) throw new Error('not a private key file');
  const raw = Uint8Array.from(atob(m[2].replace(/\\[rn]/g, '').replace(/\s/g, '')), (c) => c.charCodeAt(0));
  if (!m[1]) return raw;
  const rsa = new Uint8Array([0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00]);
  return der(0x30, new Uint8Array([0x02, 0x01, 0x00]), der(0x30, rsa), der(0x04, raw));
}

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** A signed note saying "I am this app", good for a few minutes. */
export async function appJwt(appId: string, pem: string, now = Date.now()): Promise<string> {
  const key = await crypto.subtle.importKey('pkcs8', keyBytes(pem), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const text = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const t = Math.floor(now / 1000);
  // A minute back, in case the clocks differ.
  const body = `${text({ alg: 'RS256', typ: 'JWT' })}.${text({ iat: t - 60, exp: t + 480, iss: appId.trim() })}`;
  return `${body}.${b64url(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(body))))}`;
}
