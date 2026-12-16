import { describe, it, expect } from 'vitest';
import { nextPhaseIndex, normalizeCompletedPhases } from '../services/playbookRun.service';

describe('playbook run helpers', () => {
  it('starts at phase 0 with nothing completed', () => {
    expect(nextPhaseIndex(new Set(), 3)).toBe(0);
  });
  it('moves to the first incomplete phase', () => {
    expect(nextPhaseIndex(new Set([0, 1]), 4)).toBe(2);
    expect(nextPhaseIndex(new Set([1]), 4)).toBe(0);
  });
  it('stays on the last phase when all are done', () => {
    expect(nextPhaseIndex(new Set([0, 1, 2]), 3)).toBe(2);
  });
  it('normalizes phase lists', () => {
    expect(normalizeCompletedPhases([2, 0, 2, -1, 9, 1.5], 3)).toEqual([0, 2]);
  });
});
