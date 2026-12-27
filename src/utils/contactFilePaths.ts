/**
 * Path and signed-URL helpers for the private `contact-files` storage bucket.
 *
 * Object paths are `<owner user id>/<contact id>/<timestamp>-<random>-<safe file name>`; the
 * storage policies scope access by the first folder. Rows created before the bucket was made
 * private hold either `contacts/<contact id>/...` paths or full public URLs; both are resolved
 * to a bucket path here and signed at read time.
 */

export const CONTACT_FILES_BUCKET = 'contact-files';
export const SIGNED_URL_TTL_SECONDS = 300;

const PUBLIC_MARKER = `/storage/v1/object/public/${CONTACT_FILES_BUCKET}/`;
const SIGNED_MARKER = `/storage/v1/object/sign/${CONTACT_FILES_BUCKET}/`;

export function sanitizeFileName(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '');
  return cleaned.slice(-120) || 'file';
}

export function buildContactFilePath(
  userId: string,
  contactId: string,
  fileName: string,
  now: number = Date.now(),
  random: string = Math.random().toString(36).slice(2, 11)
): string {
  if (!userId || !contactId) throw new Error('A signed-in user and a contact are required to store a file');
  if (userId.includes('/') || contactId.includes('/')) throw new Error('Invalid path segment');
  return `${userId}/${contactId}/${now}-${random}-${sanitizeFileName(fileName)}`;
}

/** Turns a stored value (bucket path or legacy public/signed URL) into a bucket path, or null. */
export function toStoragePath(stored: string | null | undefined): string | null {
  if (!stored) return null;
  const value = stored.trim();
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) {
    for (const marker of [PUBLIC_MARKER, SIGNED_MARKER]) {
      const at = value.indexOf(marker);
      if (at !== -1) {
        const rest = value.slice(at + marker.length).split('?')[0] ?? '';
        try {
          return decodeURIComponent(rest) || null;
        } catch {
          return null;
        }
      }
    }
    return null;
  }
  return value.replace(/^\/+/, '');
}

interface SigningBucket {
  createSignedUrl(path: string, expiresIn: number): Promise<{ data: { signedUrl: string } | null; error: unknown }>;
}
export interface SigningClient {
  storage: { from(bucket: string): SigningBucket };
}

/** Returns a short-lived signed URL for a stored value, or null when it cannot be signed. */
export async function signContactFileUrl(
  client: SigningClient,
  stored: string | null | undefined,
  expiresIn: number = SIGNED_URL_TTL_SECONDS
): Promise<string | null> {
  const path = toStoragePath(stored);
  if (!path) return null;
  const { data, error } = await client.storage.from(CONTACT_FILES_BUCKET).createSignedUrl(path, expiresIn);
  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}
