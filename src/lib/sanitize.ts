// Small allow-list HTML sanitiser for guide content (Google Docs exports and committee-written text).
// Only simple formatting tags survive; every attribute is dropped except safe href/src/alt.

const ALLOWED = new Set(['p', 'br', 'h1', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'b', 'strong', 'i', 'em', 'u', 'a', 'img', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'hr', 'span', 'div', 'blockquote']);
const DROP_WITH_CONTENT = /<(script|style|iframe|object|embed|noscript|template|svg|math|head|title)[\s\S]*?<\/\1\s*>/gi;

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function attr(raw: string, name: string): string | null {
  const m = raw.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  if (!m) return null;
  return (m[2] ?? m[3] ?? m[4] ?? '').replace(/&amp;/g, '&');
}

function safeUrl(u: string | null, images = false): string | null {
  if (!u) return null;
  const t = u.trim();
  // Google Docs wraps links as https://www.google.com/url?q=REAL&...
  const g = t.match(/^https:\/\/www\.google\.com\/url\?q=([^&]+)/);
  const real = g ? decodeURIComponent(g[1]) : t;
  if (/^https:\/\//i.test(real)) return real;
  if (!images && (/^http:\/\//i.test(real) || /^mailto:/i.test(real) || /^tel:/i.test(real))) return real;
  return null;
}

export function sanitizeHtml(html: string): string {
  // Run until nothing changes, so removing one tag can't join the pieces of another (e.g. <<x>script>).
  let out = html;
  for (let i = 0; i < 10; i++) {
    const next = sanitizeOnce(out);
    if (next === out) return escapeStrayLt(out);
    out = next;
  }
  return escapeHtml(out);
}

// A "<" that is not part of a complete tag (e.g. an unfinished "<img ...") is shown as text.
// Only safe on settled output, where every complete tag has already been rewritten.
function escapeStrayLt(html: string): string {
  return html.replace(/(<\/?[a-zA-Z0-9]+[^>]*>)|</g, (_, tag: string | undefined) => tag ?? '&lt;');
}

function sanitizeOnce(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(DROP_WITH_CONTENT, '')
    .replace(/<\/?([a-zA-Z0-9]+)([^>]*)>/g, (whole, tagRaw: string, rest: string) => {
      const tag = tagRaw.toLowerCase();
      if (!ALLOWED.has(tag)) return '';
      if (whole.startsWith('</')) return `</${tag}>`;
      if (tag === 'a') {
        const href = safeUrl(attr(rest, 'href'));
        return href ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">` : '<a>';
      }
      if (tag === 'img') {
        const src = safeUrl(attr(rest, 'src'), true);
        const alt = attr(rest, 'alt') ?? '';
        return src ? `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" loading="lazy">` : '';
      }
      return `<${tag}>`;
    })
    .replace(/<(span|div)>([\s\S]*?)<\/\1>/g, '$2');
}

/**
 * Turn plain text written by the committee into safe HTML.
 * Blank line = new paragraph · "# " heading · "- " bullet · "1. " numbered step.
 */
export function textToHtml(text: string): string {
  const blocks = text.replace(/\r\n/g, '\n').split(/\n{2,}/);
  return blocks
    .map((b) => {
      const lines = b.split('\n').filter((l) => l.trim());
      if (!lines.length) return '';
      if (lines.every((l) => /^\s*[-*]\s+/.test(l))) return `<ul>${lines.map((l) => `<li>${escapeHtml(l.replace(/^\s*[-*]\s+/, ''))}</li>`).join('')}</ul>`;
      if (lines.every((l) => /^\s*\d+[.)]\s+/.test(l))) return `<ol>${lines.map((l) => `<li>${escapeHtml(l.replace(/^\s*\d+[.)]\s+/, ''))}</li>`).join('')}</ol>`;
      if (lines.length === 1 && /^#{1,3}\s+/.test(lines[0])) return `<h2>${escapeHtml(lines[0].replace(/^#{1,3}\s+/, ''))}</h2>`;
      return `<p>${lines.map(escapeHtml).join('<br>')}</p>`;
    })
    .join('\n');
}
