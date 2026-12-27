import { describe, it, expect, vi } from 'vitest';
import {
  buildContactFilePath,
  sanitizeFileName,
  toStoragePath,
  signContactFileUrl,
  CONTACT_FILES_BUCKET,
  SIGNED_URL_TTL_SECONDS,
} from '../utils/contactFilePaths';

describe('buildContactFilePath', () => {
  it('puts the owner id first, then the contact id', () => {
    expect(buildContactFilePath('u1', 'c1', 'My File.pdf', 123, 'abc')).toBe('u1/c1/123-abc-My_File.pdf');
  });
  it('rejects missing ids and path separators', () => {
    expect(() => buildContactFilePath('', 'c1', 'a.pdf')).toThrow();
    expect(() => buildContactFilePath('u1', '', 'a.pdf')).toThrow();
    expect(() => buildContactFilePath('u/1', 'c1', 'a.pdf')).toThrow();
    expect(() => buildContactFilePath('u1', '../c1', 'a.pdf')).toThrow();
  });
  it('sanitises file names', () => {
    expect(sanitizeFileName('../../etc/pass wd')).toBe('_.._etc_pass_wd');
    expect(sanitizeFileName('...')).toBe('file');
  });
});

describe('toStoragePath', () => {
  it('passes bucket paths through', () => {
    expect(toStoragePath('u1/c1/f.pdf')).toBe('u1/c1/f.pdf');
    expect(toStoragePath('contacts/c1/f.pdf')).toBe('contacts/c1/f.pdf');
    expect(toStoragePath('/u1/c1/f.pdf')).toBe('u1/c1/f.pdf');
  });
  it('extracts the path from legacy public and signed URLs', () => {
    expect(toStoragePath('https://x.supabase.co/storage/v1/object/public/contact-files/contacts/c1/a%20b.pdf')).toBe('contacts/c1/a b.pdf');
    expect(toStoragePath('https://x.supabase.co/storage/v1/object/sign/contact-files/u1/c1/f.pdf?token=t')).toBe('u1/c1/f.pdf');
  });
  it('returns null for empty values and foreign URLs', () => {
    expect(toStoragePath('')).toBeNull();
    expect(toStoragePath(null)).toBeNull();
    expect(toStoragePath('https://evil.example/file.pdf')).toBeNull();
  });
});

describe('signContactFileUrl', () => {
  const clientWith = (result: { data: { signedUrl: string } | null; error: unknown }) => {
    const createSignedUrl = vi.fn(async () => result);
    const from = vi.fn(() => ({ createSignedUrl }));
    return { client: { storage: { from } }, createSignedUrl, from };
  };

  it('signs the path in the private bucket with a short expiry', async () => {
    const { client, createSignedUrl, from } = clientWith({ data: { signedUrl: 'https://signed' }, error: null });
    expect(await signContactFileUrl(client, 'u1/c1/f.pdf')).toBe('https://signed');
    expect(from).toHaveBeenCalledWith(CONTACT_FILES_BUCKET);
    expect(createSignedUrl).toHaveBeenCalledWith('u1/c1/f.pdf', SIGNED_URL_TTL_SECONDS);
    expect(SIGNED_URL_TTL_SECONDS).toBeLessThanOrEqual(600);
  });
  it('signs legacy public URLs by their path', async () => {
    const { client, createSignedUrl } = clientWith({ data: { signedUrl: 's' }, error: null });
    await signContactFileUrl(client, 'https://x.supabase.co/storage/v1/object/public/contact-files/contacts/c1/f.pdf');
    expect(createSignedUrl).toHaveBeenCalledWith('contacts/c1/f.pdf', SIGNED_URL_TTL_SECONDS);
  });
  it('returns null on error, missing value, or unsignable input', async () => {
    const failing = clientWith({ data: null, error: new Error('nope') });
    expect(await signContactFileUrl(failing.client, 'u1/c1/f.pdf')).toBeNull();
    const ok = clientWith({ data: { signedUrl: 's' }, error: null });
    expect(await signContactFileUrl(ok.client, '')).toBeNull();
    expect(await signContactFileUrl(ok.client, 'https://evil.example/x')).toBeNull();
    expect(ok.createSignedUrl).not.toHaveBeenCalled();
  });
});
