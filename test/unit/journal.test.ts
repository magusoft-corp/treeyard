import { beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeLogger, newJournal, readJournal, rollbackSteps, runSteps, StepFailed, type StepDef } from '../../src/core/journal.js';

describe('journaled steps', () => {
  beforeEach(() => {
    process.env.TREEYARD_HOME = mkdtempSync(join(tmpdir(), 'ty-journal-'));
  });

  it('runs, fails, resumes from the failed step and rolls back in reverse', async () => {
    const done: string[] = [];
    let failB = true;
    const defs: StepDef<object>[] = ['a', 'b', 'c'].map((id) => ({
      id,
      label: id.toUpperCase(),
      run: async (_c, _l, created) => {
        if (id === 'b' && failB) throw new Error('boom');
        created.made = id;
        done.push(id);
      },
      undo: async (_c, _l, created) => {
        done.push(`undo-${created.made ?? id}`);
      },
    }));
    const j = newJournal('create', 'p', 'K-1', defs);
    const log = await makeLogger('p', 'K-1', 'create');
    await expect(runSteps(j, defs, {}, log)).rejects.toBeInstanceOf(StepFailed);
    const saved = await readJournal('p', 'K-1');
    expect(saved!.steps.map((s) => s.status)).toEqual(['done', 'failed', 'pending']);
    expect(saved!.steps[1].error).toBe('boom');

    failB = false;
    await runSteps(saved!, defs, {}, log);
    expect(done).toEqual(['a', 'b', 'c']);

    await rollbackSteps(saved!, defs, {}, log);
    expect(done.slice(3)).toEqual(['undo-c', 'undo-b', 'undo-a']);
    expect((await readJournal('p', 'K-1'))!.steps.every((s) => s.status === 'undone')).toBe(true);
  });

  it('stops before the next step when cancelled', async () => {
    const ac = new AbortController();
    const defs: StepDef<object>[] = [
      { id: 'a', label: 'A', run: async () => ac.abort() },
      { id: 'b', label: 'B', run: async () => {} },
    ];
    const j = newJournal('create', 'p', 'K-2', defs);
    await expect(runSteps(j, defs, {}, await makeLogger('p', 'K-2', 'create'), undefined, ac.signal)).rejects.toThrow(/Cancelled/);
    expect(j.steps.map((s) => s.status)).toEqual(['done', 'failed']);
  });
});
