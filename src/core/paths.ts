import { homedir } from 'node:os';
import { join } from 'node:path';

export function treeyardHome(): string {
  return process.env.TREEYARD_HOME || join(homedir(), '.treeyard');
}

export const paths = {
  home: () => treeyardHome(),
  registry: () => join(treeyardHome(), 'registry.json'),
  lock: () => join(treeyardHome(), 'registry.lock'),
  settings: () => join(treeyardHome(), 'config.json'),
  trust: () => join(treeyardHome(), 'trust.json'),
  trustSnapshots: () => join(treeyardHome(), 'trust'),
  network: () => join(treeyardHome(), 'network.json'),
  journal: (project: string, key: string) => join(treeyardHome(), 'journal', `${project}--${key}.json`),
  logs: (project: string, key: string) => join(treeyardHome(), 'logs', project, key),
  rolledBack: (project: string, key: string) => join(treeyardHome(), 'logs', project, key, 'rolled-back.json'),
  stack: (composeProject: string) => join(treeyardHome(), 'stacks', composeProject),
  updateCache: () => join(treeyardHome(), 'update-check.json'),
  projects: () => join(treeyardHome(), 'projects.json'),
  projectsLock: () => join(treeyardHome(), 'projects.lock'),
  service: () => join(treeyardHome(), 'service.json'),
  versions: () => join(treeyardHome(), 'versions'),
  current: () => join(treeyardHome(), 'current'),
  updateLog: (v: string) => join(treeyardHome(), 'logs', `update-${v}.log`),
  updateHistory: () => join(treeyardHome(), 'update-history.json'),
  updatePrepared: () => join(treeyardHome(), 'update-prepared.json'),
  desktop: () => join(treeyardHome(), 'desktop.json'),
};
