import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { realpathSync } from 'node:fs';
import { paths } from './paths.js';
import { exists, readJson, withLock, writeJsonAtomic } from './fsutil.js';
import { findConfigFile } from './config.js';

export interface ProjectEntry {
  id: string;
  root: string;
  name: string;
  addedAt: string;
}

export function projectId(root: string): string {
  return createHash('sha256').update(root).digest('hex').slice(0, 10);
}

export async function listProjects(): Promise<ProjectEntry[]> {
  const list = await readJson<ProjectEntry[]>(paths.projects(), []);
  const out: ProjectEntry[] = [];
  for (const p of list) if (await exists(p.root)) out.push(p);
  return out;
}

/** Registers a project with the machine (idempotent); the machine service serves every registered project. */
export async function addProject(dir: string, name: string): Promise<ProjectEntry> {
  const root = realpathSync(resolve(dir));
  if (!(await findConfigFile(root))) throw new Error(`${root} has no treeyard.config.ts`);
  return withLock(paths.projectsLock(), async () => {
    const list = await readJson<ProjectEntry[]>(paths.projects(), []);
    const found = list.find((p) => p.root === root);
    if (found) {
      found.name = name;
      await writeJsonAtomic(paths.projects(), list);
      return found;
    }
    const e = { id: projectId(root), root, name, addedAt: new Date().toISOString() };
    list.push(e);
    await writeJsonAtomic(paths.projects(), list);
    return e;
  });
}

export async function removeProject(idOrRoot: string): Promise<void> {
  await withLock(paths.projectsLock(), async () => {
    const list = await readJson<ProjectEntry[]>(paths.projects(), []);
    const root = (await exists(idOrRoot)) ? realpathSync(idOrRoot) : idOrRoot;
    await writeJsonAtomic(
      paths.projects(),
      list.filter((p) => p.id !== idOrRoot && p.root !== root),
    );
  });
}

/** The treeyard version a project pins: the installed copy in its node_modules, else its package.json range. */
export async function pinnedVersion(root: string): Promise<{ installed?: string; range?: string }> {
  const out: { installed?: string; range?: string } = {};
  try {
    out.installed = JSON.parse(await readFile(join(root, 'node_modules', 'treeyard', 'package.json'), 'utf8')).version;
  } catch {}
  try {
    const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    out.range = pkg.devDependencies?.treeyard ?? pkg.dependencies?.treeyard;
  } catch {}
  return out;
}
