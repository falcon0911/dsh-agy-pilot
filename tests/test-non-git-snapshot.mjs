import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  captureNonGitBaseline,
  captureNonGitWaveCheckpoint,
  diffNonGitBaseline,
  pruneOldSnapshots,
} from '../lib/non-git-snapshot.mjs';

test('non-Git manifest-first baseline respects budgets, excludes symlinks/sensitive/node_modules, and detects changes', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-nongit-test-'));
  try {
    const workDir = path.join(tmpBase, 'project');
    const stateDir = path.join(tmpBase, 'state');
    const outsideDir = path.join(tmpBase, 'outside');
    fs.mkdirSync(path.join(workDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(workDir, 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    fs.writeFileSync(path.join(workDir, 'src', 'app.js'), 'export const n = 1;\n');
    fs.writeFileSync(path.join(workDir, 'src', 'to-delete.js'), 'delete me\n');
    fs.writeFileSync(path.join(workDir, '.env'), 'API_KEY=SHOULD_NEVER_COPY\n');
    fs.writeFileSync(path.join(workDir, 'id_rsa'), 'FAKE_KEY_MATERIAL_DO_NOT_LEAK\n');
    fs.writeFileSync(path.join(workDir, 'cert.pem'), 'PEM_SECRET_DO_NOT_LEAK\n');
    fs.writeFileSync(path.join(workDir, 'node_modules', 'pkg', 'index.js'), 'ignored\n');
    fs.writeFileSync(path.join(outsideDir, 'external.txt'), 'outside\n');
    fs.symlinkSync(outsideDir, path.join(workDir, 'link-out'));

    const baseline = captureNonGitBaseline({
      workDir,
      runId: 'ap-20261227-snap01',
      stateDir,
      priorityPaths: ['src/app.js'],
    });

    assert.equal(baseline.mode, 'manifest_with_preimage');
    assert.equal(baseline.coverage, 'complete');
    assert.equal(baseline.stats.skippedSensitive, 3);
    assert.equal(baseline.stats.skippedSymlinks, 1);
    assert.ok(baseline.stats.skippedExcludedDirs >= 1);

    assert.equal(fs.statSync(baseline.baselinePath).mode & 0o777, 0o600);
    const preDir = path.join(path.dirname(baseline.baselinePath), 'pre');
    const preFiles = fs.existsSync(preDir) ? fs.readdirSync(preDir) : [];
    assert.ok(preFiles.length >= 2);
    for (const f of preFiles) {
      const txt = fs.readFileSync(path.join(preDir, f), 'utf8');
      assert.doesNotMatch(txt, /SHOULD_NEVER_COPY|FAKE_KEY_MATERIAL|PEM_SECRET|outside/);
      assert.equal(fs.statSync(path.join(preDir, f)).mode & 0o777, 0o600);
    }

    fs.writeFileSync(path.join(workDir, 'src', 'app.js'), 'export const n = 2;\nexport const m = 3;\n');
    fs.writeFileSync(path.join(workDir, 'src', 'new.js'), 'export const added = true;\n');
    fs.rmSync(path.join(workDir, 'src', 'to-delete.js'));

    const artifactDir = path.join(tmpBase, 'artifacts');
    const diff = diffNonGitBaseline({
      workDir,
      baseline,
      ownedFiles: ['src/app.js'],
      artifactDir,
      auditRound: 1,
    });

    assert.equal(diff.source, 'non_git_snapshot');
    assert.equal(diff.status, 'ok');
    assert.ok(diff.changedFiles.some((c) => c.includes('src/app.js')));
    assert.ok(diff.changedFiles.some((c) => c.includes('src/new.js')));
    assert.ok(diff.changedFiles.some((c) => c.includes('src/to-delete.js')));
    assert.match(diff.diffText, /\+export const n = 2/);
    assert.match(diff.diffText, /-export const n = 1/);
    assert.match(diff.diffText, /\+export const added = true/);
    assert.ok(diff.manifest.files[0].path === 'src/app.js');
    assert.ok(fs.existsSync(diff.artifactDiffPath));
    assert.ok(fs.existsSync(diff.artifactManifestPath));
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('non-Git snapshot degrades to partial + manifest_only when file budget or pre-image byte cap is hit', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-nongit-budget-'));
  try {
    const workDir = path.join(tmpBase, 'bigdir');
    const stateDir = path.join(tmpBase, 'state');
    fs.mkdirSync(workDir, { recursive: true });
    for (let i = 0; i < 8; i++) {
      fs.writeFileSync(path.join(workDir, `f${i}.txt`), `${'line ' + i}\n`.repeat(20));
    }

    const baseline = captureNonGitBaseline({
      workDir,
      runId: 'ap-20261227-snap02',
      stateDir,
      budget: {
        maxFiles: 3,
        preImageMaxFileBytes: 16,
        preImageMaxTotalBytes: 0,
      },
    });
    assert.equal(baseline.coverage, 'partial');
    assert.ok(baseline.partialReasons.includes('file_limit'));
    assert.equal(baseline.mode, 'manifest_only');

    const diff = diffNonGitBaseline({ workDir, baseline });
    assert.equal(diff.status, 'partial_snapshot');
    assert.match(diff.diffText, /PARTIAL/);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('pruneOldSnapshots evicts oldest non-active snapshots over disk cap and keeps active run', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-nongit-prune-'));
  try {
    const snapRoot = path.join(tmpBase, 'snapshots');
    const makeSnap = (name, bytes, mtimeSec) => {
      const d = path.join(snapRoot, name);
      fs.mkdirSync(d, { recursive: true });
      const f = path.join(d, 'baseline.json');
      fs.writeFileSync(f, 'a'.repeat(bytes));
      const t = new Date(mtimeSec * 1000);
      fs.utimesSync(f, t, t);
      fs.utimesSync(d, t, t);
    };
    makeSnap('old-run', 600, 1000);
    makeSnap('mid-run', 600, 2000);
    makeSnap('active-run', 600, 500);

    const res = pruneOldSnapshots(snapRoot, 700, new Set(['active-run']));
    assert.deepEqual(res.removed, ['old-run', 'mid-run']);
    assert.ok(fs.existsSync(path.join(snapRoot, 'active-run')));
    assert.equal(fs.existsSync(path.join(snapRoot, 'old-run')), false);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('captureNonGitWaveCheckpoint tracks wave delta and flags partial snapshots as not rollbackEligible', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-nongit-wave-'));
  try {
    const workDir = path.join(tmpBase, 'proj');
    const stateDir = path.join(tmpBase, 'state');
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(workDir, 'a.txt'), 'v1\n');

    const base = captureNonGitBaseline({ workDir, runId: 'ap-wave1', stateDir });
    fs.writeFileSync(path.join(workDir, 'a.txt'), 'v2\n');
    const w1 = captureNonGitWaveCheckpoint({
      workDir,
      runId: 'ap-wave1',
      wave: 1,
      stateDir,
      baselinePath: base.baselinePath,
    });
    assert.equal(w1.coverage, 'complete');
    assert.equal(w1.rollbackEligible, true);
    assert.ok(w1.changedFiles.some((f) => f.includes('a.txt')));
    assert.ok(fs.existsSync(w1.snapshotPath));

    fs.writeFileSync(path.join(workDir, 'b.txt'), 'new\n');
    const w2Partial = captureNonGitWaveCheckpoint({
      workDir,
      runId: 'ap-wave1',
      wave: 2,
      stateDir,
      prevSnapshotPath: w1.snapshotPath,
      budget: { maxFiles: 1, preImageMaxTotalBytes: 0 },
    });
    assert.equal(w2Partial.coverage, 'partial');
    assert.equal(w2Partial.rollbackEligible, false);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
