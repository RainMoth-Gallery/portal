import { describe, it, expect } from 'vitest';
import { sanitizeHtml, textToHtml } from '../../src/lib/sanitize';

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
  it('guide cleaner cannot be tricked into making a script', () => {
    for (const bad of ['<<x>script>alert(1)<</x>/script>', '<<x>img src=x onerror=alert(1)>', '<scr<script>ipt>alert(1)</script>']) {
      const out = sanitizeHtml(bad);
      expect(out).not.toMatch(/<script|onerror/i);
    }
    expect(sanitizeHtml('<p>Hello <b>there</b></p>')).toBe('<p>Hello <b>there</b></p>');
  });
  it('guide cleaner leaves no unfinished tag behind', () => {
    for (const bad of ['<img src=x onerror=alert(1) ', '<script', '<!-- <img src=x onerror=alert(1)', '<iframe src=//evil', '</p', '<']) {
      const out = sanitizeHtml(`<p>hi</p>${bad}`);
      expect(out.replace('<p>hi</p>', '')).not.toContain('<');
    }
    expect(sanitizeHtml('<p>2 < 3</p>')).toBe('<p>2 &lt; 3</p>');
  });
});
