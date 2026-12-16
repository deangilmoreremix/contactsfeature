import { supabase } from '../lib/supabase';

export interface PlaybookRun {
  contactId: string;
  playbookId: string;
  completedPhases: number[];
  status: 'in_progress' | 'completed';
}

interface PlaybookRunRow {
  contact_id: string;
  playbook_id: string;
  completed_phases: number[] | null;
  status: string;
}

/** Index of the first phase not yet completed (the last phase when everything is done). */
export function nextPhaseIndex(completed: ReadonlySet<number>, phaseCount: number): number {
  for (let i = 0; i < phaseCount; i += 1) {
    if (!completed.has(i)) return i;
  }
  return Math.max(0, phaseCount - 1);
}

/** Normalises a list of phase indexes: integers within range, unique, ascending. */
export function normalizeCompletedPhases(phases: readonly number[], phaseCount: number): number[] {
  return [...new Set(phases.filter((p) => Number.isInteger(p) && p >= 0 && p < phaseCount))].sort((a, b) => a - b);
}

export async function loadPlaybookRun(contactId: string, playbookId: string): Promise<PlaybookRun | null> {
  const { data, error } = await supabase
    .from('contact_playbook_runs')
    .select('contact_id, playbook_id, completed_phases, status')
    .eq('contact_id', contactId)
    .eq('playbook_id', playbookId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const row = data as PlaybookRunRow | null;
  if (!row) return null;
  return {
    contactId: row.contact_id,
    playbookId: row.playbook_id,
    completedPhases: row.completed_phases ?? [],
    status: row.status === 'completed' ? 'completed' : 'in_progress',
  };
}

export async function savePlaybookRun(
  contactId: string,
  playbookId: string,
  completedPhases: readonly number[],
  phaseCount: number
): Promise<void> {
  const phases = normalizeCompletedPhases(completedPhases, phaseCount);
  const finished = phaseCount > 0 && phases.length === phaseCount;
  const row: Record<string, unknown> = {
    contact_id: contactId,
    playbook_id: playbookId,
    completed_phases: phases,
    status: finished ? 'completed' : 'in_progress',
    completed_at: finished ? new Date().toISOString() : null,
    updated_at: new Date().toISOString(),
  };
  const { error } = await supabase
    .from('contact_playbook_runs')
    .upsert(row as never, { onConflict: 'contact_id,playbook_id' });
  if (error) throw new Error(error.message);
}
