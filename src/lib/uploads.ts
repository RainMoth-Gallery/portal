// Uploaded files (R2). The browser's claimed file type can't be trusted: a file called
// "receipt.jpg" can really be a web page, and if the portal served it as one it would run
// with the signed-in person's access. So only known-safe types are stored, and every file is
// served with headers that stop the browser treating it as a page.

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif'];
const DOC_TYPES = ['application/pdf'];

export type UploadKind = 'image' | 'image_or_pdf';

/** The type to store for an upload, or null if it isn't allowed. SVG is never allowed (it can carry scripts). */
export function safeUploadType(claimed: string, kind: UploadKind): string | null {
  const t = (claimed || '').toLowerCase().split(';')[0].trim();
  if (IMAGE_TYPES.includes(t)) return t;
  if (kind === 'image_or_pdf' && DOC_TYPES.includes(t)) return t;
  return null;
}

/** Serve a stored upload safely, whatever type it was saved with (older files included). */
export function serveUpload(obj: R2ObjectBody, cacheControl: string): Response {
  const stored = (obj.httpMetadata?.contentType ?? '').toLowerCase().split(';')[0].trim();
  const type = safeUploadType(stored, 'image_or_pdf');
  const headers: Record<string, string> = {
    'content-type': type ?? 'application/octet-stream',
    'cache-control': cacheControl,
    'x-content-type-options': 'nosniff',
    // Even if a browser did treat it as a page, it gets no scripts and no access to the portal.
    'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
  };
  // Anything that isn't a plain image downloads instead of opening in the portal's tab.
  if (!type || !IMAGE_TYPES.includes(type)) headers['content-disposition'] = 'attachment';
  return new Response(obj.body, { headers });
}
