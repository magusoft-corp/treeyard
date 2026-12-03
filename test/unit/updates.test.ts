import { beforeEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guardName, pidAlive, processStartSync, updateJson, withLock, writeJsonAtomic } from '../../src/core/fsutil.js';
import { journalAlive, newJournal } from '../../src/core/journal.js';
import { semverCompare, semverGt } from '../../src/core/machine.js';
import { checkProvenance, PINNED_REPO, runningOperations, serviceState } from '../../src/core/service.js';

const integrity = 'sha512-' + Buffer.alloc(64, 7).toString('base64');
const sha512 = Buffer.alloc(64, 7).toString('hex');
const dist = { integrity, attestations: { url: 'https://registry.example/-/npm/v1/attestations/treeyard@1.2.3', provenance: { predicateType: 'https://slsa.dev/provenance/v1' } } };

function bundle(predicate: unknown, subject = [{ name: 'pkg:npm/treeyard@1.2.3', digest: { sha512 } }], predicateType = 'https://slsa.dev/provenance/v1') {
  const statement = { _type: 'https://in-toto.io/Statement/v1', subject, predicateType, predicate };
  return {
    attestations: [
      { predicateType: 'https://github.com/npm/attestation/tree/main/specs/publish/v0.1', bundle: { dsseEnvelope: { payloadType: 'application/vnd.in-toto+json', payload: Buffer.from('{}').toString('base64') } } },
      { predicateType, bundle: { dsseEnvelope: { payloadType: 'application/vnd.in-toto+json', payload: Buffer.from(JSON.stringify(statement)).toString('base64') } } },
    ],
  };
}

const v1 = (repo: string) => ({
  buildDefinition: { externalParameters: { workflow: { ref: 'refs/tags/v1.2.3', repository: repo, path: '.github/workflows/release.yml' } }, resolvedDependencies: [{ uri: `git+${repo}@refs/tags/v1.2.3` }] },
});

describe('registry provenance', () => {
  it('accepts a SLSA provenance built from the pinned repository', () => {
    expect(checkProvenance(dist, bundle(v1(PINNED_REPO)), 'treeyard', '1.2.3')).toBe(PINNED_REPO);
    expect(checkProvenance(dist, bundle({ buildDefinition: { resolvedDependencies: [{ uri: 'git+https://github.com/magusoft-corp/treeyard.git@refs/tags/v1.2.3' }] } }), 'treeyard', '1.2.3')).toBe(PINNED_REPO);
    expect(checkProvenance({ ...dist, attestations: { ...dist.attestations, provenance: { predicateType: 'https://slsa.dev/provenance/v0.2' } } }, bundle({ invocation: { configSource: { uri: 'git+https://github.com/magusoft-corp/treeyard@refs/heads/main' } } }, undefined, 'https://slsa.dev/provenance/v0.2'), 'treeyard', '1.2.3')).toBe(PINNED_REPO);
  });

  it('refuses a package without provenance, from another repository, or for another file', () => {
    expect(() => checkProvenance({ integrity }, bundle(v1(PINNED_REPO)), 'treeyard', '1.2.3')).toThrow(/no provenance attestation/);
    expect(() => checkProvenance(dist, { attestations: [] }, 'treeyard', '1.2.3')).toThrow(/no SLSA provenance statement/);
    expect(() => checkProvenance(dist, bundle(v1('https://github.com/evil/treeyard')), 'treeyard', '1.2.3')).toThrow(/built from https:\/\/github.com\/evil\/treeyard, not/);
    expect(() => checkProvenance(dist, bundle({ buildDefinition: { externalParameters: { workflow: { repository: PINNED_REPO } }, resolvedDependencies: [{ uri: 'git+https://github.com/evil/treeyard@refs/tags/v1' }] } }), 'treeyard', '1.2.3')).toThrow(/built from/);
    expect(() => checkProvenance(dist, bundle({}), 'treeyard', '1.2.3')).toThrow(/no source repository/);
    expect(() => checkProvenance(dist, bundle(v1(PINNED_REPO), [{ name: 'pkg:npm/treeyard@1.2.4', digest: { sha512 } }]), 'treeyard', '1.2.3')).toThrow(/different package/);
    expect(() => checkProvenance(dist, bundle(v1(PINNED_REPO), [{ name: 'pkg:npm/treeyard@1.2.3', digest: { sha512: 'ab' } }]), 'treeyard', '1.2.3')).toThrow(/different package/);
  });
});

describe('semver precedence', () => {
  it('orders prereleases the way semver does', () => {
    expect(semverGt('0.3.0-beta.10', '0.3.0-beta.9')).toBe(true);
    expect(semverGt('0.3.0', '0.3.0-beta.9')).toBe(true);
    expect(semverGt('0.3.0-beta.9', '0.3.0')).toBe(false);
    expect(semverGt('0.3.0', '0.3.0')).toBe(false);
    expect(semverGt('0.10.0', '0.9.9')).toBe(true);
    const order = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0'];
    for (let i = 1; i < order.length; i++) expect(semverCompare(order[i], order[i - 1])).toBeGreaterThan(0);
    expect(semverCompare('1.0.0+build.5', '1.0.0')).toBe(0);
  });
});

describe('process identity and locks', () => {
  beforeEach(() => {
    process.env.TREEYARD_HOME = mkdtempSync(join(tmpdir(), 'ty-upd-'));
  });

  it('treats a live pid with a different start time as a recycled pid', async () => {
    const p = spawn('sleep', ['30']);
    try {
      await new Promise((r) => p.once('spawn', r));
      const started = processStartSync(p.pid!);
      expect(started).toBeTruthy();
      expect(pidAlive(p.pid!, started)).toBe(true);
      expect(pidAlive(p.pid!, 'other')).toBe(false);
      expect(pidAlive(p.pid!)).toBe(true);
      expect(journalAlive({ ...newJournal('create', 'p', 'K', []), pid: p.pid!, started: 'other' })).toBe(false);
      expect(journalAlive({ ...newJournal('create', 'p', 'K', []), pid: p.pid!, started: undefined })).toBe(true);
      expect(journalAlive({ ...newJournal('create', 'p', 'K', []), started: 'an earlier process with my pid' })).toBe(false);

      mkdirSync(join(process.env.TREEYARD_HOME!, 'journal'), { recursive: true });
      writeFileSync(join(process.env.TREEYARD_HOME!, 'journal', 'x--R-1.json'), JSON.stringify({ op: 'remove', key: 'R-1', pid: p.pid, started: 'other', steps: [{ status: 'running' }] }));
      writeFileSync(join(process.env.TREEYARD_HOME!, 'journal', 'x--C-1.json'), JSON.stringify({ op: 'create', key: 'C-1', pid: p.pid, started, steps: [{ status: 'running' }] }));
      expect(await runningOperations()).toEqual(['create of C-1']);

      const lock = join(process.env.TREEYARD_HOME!, 'registry.lock');
      writeFileSync(lock, `${p.pid}:abc\nother`);
      expect(await withLock(lock, async () => 'taken over', 2000)).toBe('taken over');
      writeFileSync(lock, `${p.pid}:abc\n${started}`);
      await expect(withLock(lock, async () => 'x', 300)).rejects.toThrow(/registry\.lock is locked by process/);
      writeFileSync(lock, `${p.pid}:abc`);
      await expect(withLock(lock, async () => 'x', 300)).rejects.toThrow(/is locked/);
    } finally {
      p.kill();
    }
  });

  it('takes over a dead lock even when an earlier takeover crashed, and leaves no files behind', async () => {
    const lock = join(process.env.TREEYARD_HOME!, 'x.lock');
    const dead = spawn('true');
    await new Promise((r) => dead.once('exit', r));
    writeFileSync(lock, `${dead.pid}:stale`);
    // A crashed takeover left its guard behind; the next one moves past it.
    writeFileSync(guardName(lock, `${dead.pid}:stale`, 0), `${dead.pid}\n`);
    const contenders = await Promise.all(Array.from({ length: 8 }, (_, i) => withLock(lock, async () => i)));
    expect(contenders.sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(readdirSync(process.env.TREEYARD_HOME!).filter((f) => f.startsWith('x.lock'))).toEqual([]);
  });

  it('writes JSON atomically from many concurrent writers, and read-modify-writes under a lock', async () => {
    const f = join(process.env.TREEYARD_HOME!, 'a.json');
    await Promise.all(Array.from({ length: 20 }, (_, i) => writeJsonAtomic(f, { i })));
    expect(typeof JSON.parse(readFileSync(f, 'utf8')).i).toBe('number');
    await Promise.all(Array.from({ length: 20 }, () => updateJson<number[]>(f + '2', [], (a) => [...a, 1])));
    expect(JSON.parse(readFileSync(f + '2', 'utf8'))).toHaveLength(20);
    expect(readdirSync(process.env.TREEYARD_HOME!).filter((x) => x.endsWith('.tmp') || x.endsWith('.lock'))).toEqual([]);
  });

  it('keeps the service token private from the start', async () => {
    const home = join(process.env.TREEYARD_HOME!, 'fresh');
    process.env.TREEYARD_HOME = home;
    await serviceState();
    expect(statSync(home).mode & 0o777).toBe(0o700);
    expect(statSync(join(home, 'service.json')).mode & 0o777).toBe(0o600);
  });
});
