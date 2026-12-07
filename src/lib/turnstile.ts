// Cloudflare Turnstile: a free, usually invisible "are you a person?" check for public forms.
// Off until both TURNSTILE_SITE_KEY (in wrangler.jsonc vars) and the TURNSTILE_SECRET secret are set.

export async function turnstileOk(secret: string | undefined, token: string, ip: string | undefined): Promise<boolean> {
  if (!secret) return true;
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: new URLSearchParams({ secret, response: token, ...(ip ? { remoteip: ip } : {}) }) });
  return ((await res.json()) as { success: boolean }).success;
}
