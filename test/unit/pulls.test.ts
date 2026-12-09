import { describe, expect, it } from 'vitest';
import { parseQuery, remoteSlug, summarizeChecks } from '../../src/core/pulls.js';

describe('pull request queries', () => {
  it('reads a pull request link on any host', () => {
    expect(parseQuery(' https://github.com/Acme/Api/pull/12/files ')).toEqual({ kind: 'pr', slug: 'github.com/acme/api', number: 12, url: 'https://github.com/Acme/Api/pull/12' });
    expect(parseQuery('https://git.example.com/team/web/pull/3')).toMatchObject({ kind: 'pr', slug: 'git.example.com/team/web', number: 3 });
  });

  it('reads #12 as the root and api#12 as a repo', () => {
    expect(parseQuery('#12')).toEqual({ kind: 'number', repo: 'root', number: 12 });
    expect(parseQuery('api#7')).toEqual({ kind: 'number', repo: 'api', number: 7 });
  });

  it('reads branch names, branch links and GitHub’s owner:branch', () => {
    expect(parseQuery('origin/feature/ABC-1-x')).toEqual({ kind: 'branch', branch: 'feature/ABC-1-x' });
    expect(parseQuery('https://github.com/acme/api/tree/feature/ABC-1-x')).toEqual({ kind: 'branch', branch: 'feature/ABC-1-x' });
    expect(parseQuery('colleague:fix/login')).toEqual({ kind: 'branch', branch: 'fix/login' });
  });

  it('refuses what is neither', () => {
    expect(() => parseQuery('')).toThrow(/Paste a pull request link/);
    expect(() => parseQuery('https://github.com/acme/api/issues/4')).toThrow(/isn’t a pull request/);
    expect(() => parseQuery('two words')).toThrow(/spaces/);
  });
});

describe('remoteSlug', () => {
  it('gives the same name for https, ssh and scp-style remotes', () => {
    for (const u of ['https://github.com/Acme/api.git', 'git@github.com:acme/api.git', 'ssh://git@github.com/acme/api', 'https://user@github.com/acme/api/']) expect(remoteSlug(u)).toBe('github.com/acme/api');
    expect(remoteSlug('ssh://git@git.example.com:2222/team/web.git')).toBe('git.example.com/team/web');
  });

  it('is null for a local path', () => {
    expect(remoteSlug('/tmp/remotes/api.git')).toBeNull();
  });
});

describe('summarizeChecks', () => {
  it('names the worst state', () => {
    expect(summarizeChecks([])).toBe('no checks');
    expect(summarizeChecks([{ status: 'COMPLETED', conclusion: 'SUCCESS' }])).toBe('checks passing');
    expect(summarizeChecks([{ status: 'IN_PROGRESS' }, { status: 'COMPLETED', conclusion: 'SUCCESS' }])).toBe('checks running');
    expect(summarizeChecks([{ status: 'COMPLETED', conclusion: 'FAILURE' }, { status: 'IN_PROGRESS' }])).toBe('1 failing');
  });
});
