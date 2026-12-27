import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspectRepo, prepareTaskWorktree, collectWorktreeDiff, SENSITIVE_NAME_RE } from '../lib/git-worktree.mjs';

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

test('dual-track git classification, outer worktree isolation, and diff collection', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-wt-test-'));
  try {
    const repoDir = path.join(tmpBase, 'my-plugins');
    const opsDir = path.join(tmpBase, 'my-ops');
    const nonGitDir = path.join(tmpBase, 'plain-dir');
    const wtBase = path.join(tmpBase, 'worktrees');
    fs.mkdirSync(repoDir);
    fs.mkdirSync(opsDir);
    fs.mkdirSync(nonGitDir);

    for (const dir of [repoDir, opsDir]) {
      git(['init', '-b', 'main'], dir);
      git(['config', 'user.email', 'test@example.com'], dir);
      git(['config', 'user.name', 'Test'], dir);
      fs.writeFileSync(path.join(dir, 'README.md'), 'hello\n');
      git(['add', 'README.md'], dir);
      git(['commit', '-m', 'init'], dir);
    }

    const reposTxt = path.join(tmpBase, 'git-repos.txt');
    fs.writeFileSync(reposTxt, `local-plugins|${repoDir}|pr_review,hook,push_remote\ndsh|${opsDir}|direct_auto,hook\n`);

    const nonGit = inspectRepo(nonGitDir, reposTxt);
    assert.equal(nonGit.isGit, false);
    assert.equal(nonGit.track, 'non_git');

    const opsInfo = inspectRepo(opsDir, reposTxt);
    assert.equal(opsInfo.track, 'direct_auto');
    const opsWt = prepareTaskWorktree({
      cwd: opsDir,
      runId: 'ap-20261224-111111',
      taskTitle: 'update ops',
      needsWorktree: true,
      policy: 'auto',
      worktreesBaseDir: wtBase,
      reposFile: reposTxt,
    });
    assert.equal(opsWt.created, false);
    assert.equal(opsWt.reason, 'direct_auto_repo');

    const prWt = prepareTaskWorktree({
      cwd: repoDir,
      runId: 'ap-20261224-abc123',
      taskTitle: 'Add Pilot',
      needsWorktree: true,
      policy: 'auto',
      worktreesBaseDir: wtBase,
      reposFile: reposTxt,
    });
    assert.equal(prWt.created, true);
    assert.equal(prWt.track, 'pr_review');
    assert.equal(prWt.repoLabel, 'local-plugins');
    assert.match(prWt.branch, /^agy-pilot\/add-pilot-abc123$/);
    assert.ok(fs.existsSync(prWt.worktreePath));

    fs.writeFileSync(path.join(prWt.worktreePath, 'README.md'), 'hello\nworld\n');
    fs.writeFileSync(path.join(prWt.worktreePath, 'new-file.js'), 'export const x = 42;\n');
    assert.equal(fs.readFileSync(path.join(repoDir, 'README.md'), 'utf8'), 'hello\n');

    const diff = collectWorktreeDiff(prWt.worktreePath, prWt.baseCommit);
    assert.equal(diff.isGit, true);
    assert.equal(diff.status, 'ok');
    assert.ok(diff.changedFiles.includes('README.md'));
    assert.ok(diff.changedFiles.includes('new-file.js'));
    assert.match(diff.diffText, /\+world/);
    assert.match(diff.diffText, /export const x = 42/);

    git(['worktree', 'remove', '--force', prWt.worktreePath], repoDir);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('unborn git repo reports git_unborn_head and collects staged + untracked diff', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-unborn-test-'));
  try {
    const dir = path.join(tmpBase, 'empty-repo');
    fs.mkdirSync(dir);
    git(['init', '-b', 'main'], dir);
    fs.writeFileSync(path.join(dir, 'staged.js'), 'export const a = 1;\n');
    git(['add', 'staged.js'], dir);
    fs.writeFileSync(path.join(dir, 'untracked.js'), 'export const b = 2;\n');

    const wt = prepareTaskWorktree({
      cwd: dir,
      runId: 'ap-20261227-000001',
      taskTitle: 'unborn test',
      needsWorktree: true,
      policy: 'auto',
      worktreesBaseDir: path.join(tmpBase, 'wt'),
    });
    assert.equal(wt.created, false);
    assert.equal(wt.reason, 'git_unborn_head');

    const diff = collectWorktreeDiff(dir, null);
    assert.equal(diff.isGit, true);
    assert.equal(diff.source, 'git_unborn_head');
    assert.equal(diff.status, 'ok');
    assert.ok(diff.changedFiles.includes('staged.js'));
    assert.ok(diff.changedFiles.includes('untracked.js'));
    assert.match(diff.diffText, /export const a = 1/);
    assert.match(diff.diffText, /export const b = 2/);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('invalid baseCommit returns explicit git_error instead of pretending no changes', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-giterr-test-'));
  try {
    const dir = path.join(tmpBase, 'repo');
    fs.mkdirSync(dir);
    git(['init', '-b', 'main'], dir);
    git(['config', 'user.email', 'test@example.com'], dir);
    git(['config', 'user.name', 'Test'], dir);
    fs.writeFileSync(path.join(dir, 'a.txt'), 'hello\n');
    git(['add', 'a.txt'], dir);
    git(['commit', '-m', 'init'], dir);

    const diff = collectWorktreeDiff(dir, 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef');
    assert.equal(diff.isGit, true);
    assert.equal(diff.status, 'git_error');
    assert.ok(diff.diffError && diff.diffError.length > 0);
    assert.match(diff.diffText, /\[GIT_DIFF_ERROR\]/);
    assert.doesNotMatch(diff.diffText, /Working tree matches base commit/);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('tiered risk sorting, per-file truncation, full artifact persistence, and dual sensitive filtering', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-tier-test-'));
  try {
    const dir = path.join(tmpBase, 'repo');
    fs.mkdirSync(dir);
    git(['init', '-b', 'main'], dir);
    git(['config', 'user.email', 'test@example.com'], dir);
    git(['config', 'user.name', 'Test'], dir);
    fs.writeFileSync(path.join(dir, 'app.js'), 'export const v = 1;\n');
    fs.writeFileSync(path.join(dir, '.env'), 'SECRET_TOKEN=ORIGINAL_TRACKED_SECRET\n');
    fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}\n');
    git(['add', '.'], dir);
    git(['commit', '-m', 'init'], dir);

    // Large lockfile (tier 3 noise) + owned core file (tier 0) + tracked .env + untracked .pem
    fs.writeFileSync(path.join(dir, 'package-lock.json'), `{"lock":"${'x'.repeat(60000)}"}\n`);
    fs.writeFileSync(path.join(dir, 'app.js'), `export const v = 2;\n${'// core line\n'.repeat(900)}`);
    fs.writeFileSync(path.join(dir, '.env'), 'SECRET_TOKEN=TRACKED_SECRET_MUST_NOT_LEAK\n');
    fs.writeFileSync(path.join(dir, 'cert.pem'), 'UNTRACKED_PRIVATE_KEY_MUST_NOT_LEAK\n');

    const artifactDir = path.join(tmpBase, 'artifacts');
    const diff = collectWorktreeDiff(dir, 'HEAD', {
      maxDiffChars: 3000,
      maxPerFileChars: 800,
      ownedFiles: ['app.js'],
      artifactDir,
      auditRound: 1,
    });

    assert.equal(diff.status, 'ok');
    assert.equal(diff.truncated, true);
    assert.ok(diff.changedFiles.includes('app.js'));
    assert.ok(diff.changedFiles.includes('package-lock.json'));
    assert.ok(diff.changedFiles.includes('.env'));
    assert.ok(diff.changedFiles.includes('cert.pem'));

    // Manifest must list app.js first (tier 0) and mark package-lock as noise_stat_only
    assert.equal(diff.manifest.files[0].path, 'app.js');
    assert.equal(diff.manifest.files[0].tier, 0);
    assert.equal(diff.manifest.files[0].inlineStatus, 'per_file_truncated');
    const lockEntry = diff.manifest.files.find((f) => f.path === 'package-lock.json');
    assert.equal(lockEntry.inlineStatus, 'noise_stat_only');
    const envEntry = diff.manifest.files.find((f) => f.path === '.env');
    assert.equal(envEntry.inlineStatus, 'sensitive_skipped');
    const pemEntry = diff.manifest.files.find((f) => f.path === 'cert.pem');
    assert.equal(pemEntry.inlineStatus, 'sensitive_skipped');

    // Artifacts persisted with 0600 permissions and sensitive contents stripped in BOTH files
    assert.ok(fs.existsSync(diff.artifactDiffPath));
    assert.ok(fs.existsSync(diff.artifactManifestPath));
    assert.equal(fs.statSync(diff.artifactDiffPath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(diff.artifactManifestPath).mode & 0o777, 0o600);
    const artifactText = fs.readFileSync(diff.artifactDiffPath, 'utf8');
    assert.doesNotMatch(artifactText, /TRACKED_SECRET_MUST_NOT_LEAK/);
    assert.doesNotMatch(artifactText, /UNTRACKED_PRIVATE_KEY_MUST_NOT_LEAK/);
    assert.doesNotMatch(diff.diffText, /TRACKED_SECRET_MUST_NOT_LEAK/);
    assert.doesNotMatch(diff.diffText, /UNTRACKED_PRIVATE_KEY_MUST_NOT_LEAK/);

    // Truncation hint must reference read_file (never view_file)
    assert.match(diff.diffText, /read_file/);
    assert.doesNotMatch(diff.diffText, /view_file/);
    assert.ok(diff.manifest.inlineDiffChars <= 3000);
    assert.ok(diff.manifest.inlineDiffChars > 0);
    assert.ok(SENSITIVE_NAME_RE.test('sub/.env.local'));
    assert.ok(SENSITIVE_NAME_RE.test('keys/id_ed25519'));
    assert.ok(SENSITIVE_NAME_RE.test('config/secrets.yaml'));

    // Single small file in a clean repo: inlineDiffChars must equal its diffChars (no double counting)
    const cleanDir = path.join(tmpBase, 'clean-repo');
    fs.mkdirSync(cleanDir);
    git(['init', '-b', 'main'], cleanDir);
    git(['config', 'user.email', 'test@example.com'], cleanDir);
    git(['config', 'user.name', 'Test'], cleanDir);
    fs.writeFileSync(path.join(cleanDir, 'single.js'), 'export const s = 1;\n');
    git(['add', 'single.js'], cleanDir);
    git(['commit', '-m', 'init'], cleanDir);
    fs.writeFileSync(path.join(cleanDir, 'single.js'), 'export const s = 2;\n');
    const singleDiff = collectWorktreeDiff(cleanDir, 'HEAD', {
      maxDiffChars: 20000,
      maxPerFileChars: 8000,
      ownedFiles: ['single.js'],
    });
    assert.equal(singleDiff.manifest.files.length, 1);
    assert.equal(singleDiff.manifest.files[0].inlineStatus, 'full');
    assert.equal(singleDiff.manifest.inlineDiffChars, singleDiff.manifest.files[0].diffChars);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
