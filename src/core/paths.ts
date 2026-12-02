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
  journal: (project: string, key: string) => join(treeyardHome(), 'journal', `${project}--${key}.json`),
  logs: (project: string, key: string) => join(treeyardHome(), 'logs', project, key),
  stack: (composeProject: string) => join(treeyardHome(), 'stacks', composeProject),
  updateCache: () => join(treeyardHome(), 'update-check.json'),
};
