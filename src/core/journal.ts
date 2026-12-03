import { appendFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { paths } from './paths.js';
import { ensureDir, ownStart, pidAlive, readJson, writeJsonAtomic } from './fsutil.js';

export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'undone';

export interface JournalStep {
  id: string;
  label: string;
  status: StepStatus;
  error?: string;
  /** What the step created, so rollback and resume know exactly what to undo. */
  created?: Record<string, unknown>;
}

export interface Journal {
  op: 'create' | 'remove';
  project: string;
  key: string;
  pid: number;
  /** Start time of process `pid`, so a pid reused by another program (after a reboot) isn't taken as alive. */
  started?: string;
  startedAt: string;
  steps: JournalStep[];
  /** Everything needed to rebuild the plan on resume. */
  input?: unknown;
}

export interface StepDef<C> {
  id: string;
  label: string;
  /** `persist` saves what the step is about to create, before it runs the command that creates it. */
  run: (ctx: C, log: Logger, created: Record<string, unknown>, persist: () => Promise<void>) => Promise<void>;
  undo?: (ctx: C, log: Logger, created: Record<string, unknown>) => Promise<void>;
}

export interface Logger {
  (line: string): void;
  file: string;
}

export type ProgressEvent =
  | { type: 'plan'; steps: Array<{ id: string; label: string; status: StepStatus }> }
  | { type: 'step'; index: number; id: string; status: StepStatus; error?: string }
  | { type: 'log'; line: string }
  | { type: 'done'; ok: boolean; error?: string; logFile: string };

export type Progress = (e: ProgressEvent) => void;

export async function readJournal(project: string, key: string): Promise<Journal | null> {
  return readJson<Journal | null>(paths.journal(project, key), null);
}

export async function clearJournal(project: string, key: string): Promise<void> {
  await unlink(paths.journal(project, key)).catch(() => {});
}

export function journalAlive(j: Journal): boolean {
  return pidAlive(j.pid, j.started);
}

export async function makeLogger(project: string, key: string, op: string, progress?: Progress): Promise<Logger> {
  const dir = paths.logs(project, key);
  await ensureDir(dir);
  const file = join(dir, `${op}.log`);
  let chain = Promise.resolve();
  const log = ((line: string) => {
    const stamped = `${new Date().toISOString().slice(11, 19)} ${line}\n`;
    chain = chain.then(() => appendFile(file, stamped)).catch(() => {});
    progress?.({ type: 'log', line });
  }) as Logger;
  log.file = file;
  return log;
}

export class StepFailed extends Error {
  constructor(
    readonly step: JournalStep,
    readonly index: number,
    readonly logFile: string,
  ) {
    super(`${step.label} failed: ${step.error}`);
  }
}

/**
 * Runs the steps in order from the first one not done, saving the journal after every change,
 * so a failed or interrupted run can be resumed or rolled back.
 */
export async function runSteps<C>(journal: Journal, defs: StepDef<C>[], ctx: C, log: Logger, progress?: Progress, signal?: AbortSignal): Promise<void> {
  const file = paths.journal(journal.project, journal.key);
  journal.pid = process.pid;
  journal.started = ownStart() ?? undefined;
  const save = () => writeJsonAtomic(file, journal);
  progress?.({ type: 'plan', steps: journal.steps.map(({ id, label, status }) => ({ id, label, status })) });
  for (let i = 0; i < journal.steps.length; i++) {
    const st = journal.steps[i];
    if (st.status === 'done') continue;
    if (signal?.aborted) {
      st.status = 'failed';
      st.error = 'Cancelled before this step';
      await save();
      progress?.({ type: 'step', index: i, id: st.id, status: 'failed', error: st.error });
      throw new StepFailed(st, i, log.file);
    }
    const def = defs.find((d) => d.id === st.id);
    if (!def) throw new Error(`Unknown step ${st.id} in journal`);
    st.status = 'running';
    st.error = undefined;
    st.created ??= {};
    await save();
    progress?.({ type: 'step', index: i, id: st.id, status: 'running' });
    log(`▸ ${st.label}`);
    try {
      await def.run(ctx, log, st.created, save);
      st.status = 'done';
      await save();
      progress?.({ type: 'step', index: i, id: st.id, status: 'done' });
    } catch (e) {
      st.status = 'failed';
      st.error = (e as Error).message;
      await save();
      log(`✕ ${st.error}`);
      progress?.({ type: 'step', index: i, id: st.id, status: 'failed', error: st.error });
      throw new StepFailed(st, i, log.file);
    }
  }
}

/** Undoes finished (and failed) steps in reverse order. */
export async function rollbackSteps<C>(journal: Journal, defs: StepDef<C>[], ctx: C, log: Logger, progress?: Progress): Promise<void> {
  const file = paths.journal(journal.project, journal.key);
  progress?.({ type: 'plan', steps: journal.steps.map(({ id, label, status }) => ({ id, label, status })) });
  for (let i = journal.steps.length - 1; i >= 0; i--) {
    const st = journal.steps[i];
    if (st.status === 'pending' || st.status === 'undone') continue;
    const def = defs.find((d) => d.id === st.id);
    log(`↶ ${st.label}`);
    progress?.({ type: 'step', index: i, id: st.id, status: 'running' });
    if (def?.undo) await def.undo(ctx, log, st.created ?? {});
    st.status = 'undone';
    await writeJsonAtomic(file, journal);
    progress?.({ type: 'step', index: i, id: st.id, status: 'undone' });
  }
}

export function newJournal(op: Journal['op'], project: string, key: string, defs: Array<{ id: string; label: string }>, input?: unknown): Journal {
  return {
    op,
    project,
    key,
    pid: process.pid,
    started: ownStart() ?? undefined,
    startedAt: new Date().toISOString(),
    steps: defs.map((d) => ({ id: d.id, label: d.label, status: 'pending' })),
    input,
  };
}

export async function saveJournal(j: Journal): Promise<void> {
  await writeJsonAtomic(paths.journal(j.project, j.key), j);
}
