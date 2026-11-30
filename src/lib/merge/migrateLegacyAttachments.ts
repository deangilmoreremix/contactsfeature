import { supabase } from '../supabase';

const BUCKET = 'contact-attachments';

/**
 * Before contacts are merged away, move their attachments that still use the legacy `<contactId>/<file>` storage layout
 * to the owner's folder (`<userId>/<contactId>/<file>`) and update the attachment rows. The storage policies authorize
 * legacy objects only while the contact the first path segment names still exists, so this must run BEFORE the merge deletes
 * it. Any failure throws, which aborts the merge.
 */
export async function migrateLegacyAttachments(loserIds: string[]): Promise<number> {
  if (loserIds.length === 0) return 0;
  const { data: auth } = await supabase.auth.getUser();
  const userId = auth?.user?.id;
  if (!userId) throw new Error('Not authenticated');

  const { data: rows, error } = await supabase
    .from('contact_attachments')
    .select('id, contact_id, file_path')
    .in('contact_id', loserIds);
  if (error) throw new Error(error.message);

  const legacy = (rows || []).filter((r: { file_path: string }) => r.file_path && !r.file_path.startsWith(`${userId}/`));
  let moved = 0;
  for (const row of legacy as Array<{ id: string; contact_id: string; file_path: string }>) {
    const name = row.file_path.split('/').pop() || row.id;
    const target = `${userId}/${row.contact_id}/${row.id}-${name}`;
    const { error: moveError } = await supabase.storage.from(BUCKET).move(row.file_path, target);
    if (moveError) throw new Error(`Could not move attachment "${name}": ${moveError.message}`);
    const { error: updateError } = await supabase.from('contact_attachments').update({ file_path: target }).eq('id', row.id);
    if (updateError) {
      // put the file back so the row and the object still agree
      await supabase.storage.from(BUCKET).move(target, row.file_path);
      throw new Error(`Could not update attachment "${name}": ${updateError.message}`);
    }
    moved += 1;
  }
  return moved;
}
