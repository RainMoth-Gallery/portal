import { describe, it, expect } from 'vitest';
import { safeUploadType, serveUpload } from '../../src/lib/uploads';

describe('uploads', () => {
  it('only stores safe types', () => {
    expect(safeUploadType('image/jpeg', 'image')).toBe('image/jpeg');
    expect(safeUploadType('IMAGE/PNG; charset=x', 'image')).toBe('image/png');
    expect(safeUploadType('text/html', 'image_or_pdf')).toBeNull();
    expect(safeUploadType('image/svg+xml', 'image_or_pdf')).toBeNull();
    expect(safeUploadType('application/pdf', 'image')).toBeNull();
    expect(safeUploadType('application/pdf', 'image_or_pdf')).toBe('application/pdf');
    expect(safeUploadType('', 'image')).toBeNull();
  });
  it('serves old unsafe files as downloads, never as pages', () => {
    const obj = (type?: string) => ({ body: null, httpMetadata: type ? { contentType: type } : {} }) as unknown as R2ObjectBody;
    const bad = serveUpload(obj('text/html'), 'private');
    expect(bad.headers.get('content-type')).toBe('application/octet-stream');
    expect(bad.headers.get('content-disposition')).toBe('attachment');
    expect(bad.headers.get('x-content-type-options')).toBe('nosniff');
    expect(bad.headers.get('content-security-policy')).toContain('sandbox');
    const img = serveUpload(obj('image/jpeg'), 'private');
    expect(img.headers.get('content-type')).toBe('image/jpeg');
    expect(img.headers.get('content-disposition')).toBeNull();
    expect(serveUpload(obj(), 'private').headers.get('content-type')).toBe('application/octet-stream');
  });
});
