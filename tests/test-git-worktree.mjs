import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  inspectRepo,
  prepareTaskWorktree,
  collectWorktreeDiff,
  captureGitWorktreeTreeSha,
  collectGitTreeDeltaDiff,
  initSubprojectGit,
  commitWaveCheckpoint,
  SENSITIVE_NAME_RE,
} from '../lib/git-worktree.mjs';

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

test('captureGitWorktreeTreeSha uses external temp index without polluting .git/index or hashing sensitive files', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-treesha-test-'));
  try {
    const dir = path.join(tmpBase, 'repo');
    fs.mkdirSync(dir);
    git(['init', '-b', 'main'], dir);
    git(['config', 'user.email', 'test@example.com'], dir);
    git(['config', 'user.name', 'Test'], dir);
    fs.writeFileSync(path.join(dir, 'app.js'), 'export const v = 1;\n');
    fs.writeFileSync(path.join(dir, '.env'), 'FAKE_ENV_DO_NOT_HASH=1\n');
    fs.writeFileSync(path.join(dir, 'cert.pem'), 'FAKE_PEM_DO_NOT_HASH\n');
    // Deliberately leave .env and cert.pem untracked (dirty main-like repo)
    git(['add', 'app.js'], dir);
    git(['commit', '-m', 'init'], dir);
    fs.writeFileSync(path.join(dir, 'app.js'), 'export const v = 2;\n');
    fs.writeFileSync(path.join(dir, 'untracked.js'), 'export const u = 1;\n');

    const statusBefore = git(['status', '--porcelain'], dir);
    const cap1 = captureGitWorktreeTreeSha(dir);
    assert.equal(cap1.ok, true);
    assert.ok(cap1.treeSha && cap1.treeSha.length === 40);
    assert.notEqual(cap1.treeSha, '4b825dc642cb6eb9a060e54bf8d69288fbee4904');

    // Real git status must be unchanged
    const statusAfter = git(['status', '--porcelain'], dir);
    assert.equal(statusAfter, statusBefore);

    // Sensitive files must NOT exist inside the tree
    const treeFiles = git(['ls-tree', '-r', '--name-only', cap1.treeSha], dir).split(/\r?\n/).filter(Boolean);
    assert.ok(treeFiles.includes('app.js'));
    assert.ok(treeFiles.includes('untracked.js'));
    assert.equal(treeFiles.includes('.env'), false);
    assert.equal(treeFiles.includes('cert.pem'), false);

    // Empty/unborn repo returns EMPTY_TREE_SHA
    const unbornDir = path.join(tmpBase, 'unborn');
    fs.mkdirSync(unbornDir);
    git(['init', '-b', 'main'], unbornDir);
    fs.writeFileSync(path.join(unbornDir, '.env'), 'ONLY_SECRET=1\n');
    const capUnborn = captureGitWorktreeTreeSha(unbornDir);
    assert.equal(capUnborn.ok, true);
    assert.equal(capUnborn.treeSha, '4b825dc642cb6eb9a060e54bf8d69288fbee4904');
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('collectGitTreeDeltaDiff captures only R2 delta changes between tree1 and tree2 and persists 0600 delta artifacts', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-treedelta-test-'));
  try {
    const dir = path.join(tmpBase, 'repo');
    fs.mkdirSync(dir);
    git(['init', '-b', 'main'], dir);
    git(['config', 'user.email', 'test@example.com'], dir);
    git(['config', 'user.name', 'Test'], dir);
    fs.writeFileSync(path.join(dir, 'a.js'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(dir, 'b.js'), 'export const b = 1;\n');
    git(['add', 'a.js', 'b.js'], dir);
    git(['commit', '-m', 'init'], dir);

    // R1 edits both a.js and b.js
    fs.writeFileSync(path.join(dir, 'a.js'), 'export const a = 2; // R1_CHANGE\n');
    fs.writeFileSync(path.join(dir, 'b.js'), 'export const b = 2; // R1_CHANGE\n');
    const t1 = captureGitWorktreeTreeSha(dir);
    assert.equal(t1.ok, true);

    // R2 reverts a.js and edits only b.js + adds c.js + untracked .env
    fs.writeFileSync(path.join(dir, 'a.js'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(dir, 'b.js'), 'export const b = 3; // R2_FIXED\n');
    fs.writeFileSync(path.join(dir, 'c.js'), 'export const c = 1; // R2_NEW\n');
    fs.writeFileSync(path.join(dir, '.env'), 'FAKE_R2_ENV=SHOULD_NOT_LEAK\n');
    const t2 = captureGitWorktreeTreeSha(dir);
    assert.equal(t2.ok, true);

    const artifactDir = path.join(tmpBase, 'artifacts');
    const delta = collectGitTreeDeltaDiff(dir, t1.treeSha, t2.treeSha, {
      ownedFiles: ['b.js'],
      artifactDir,
      auditRound: 2,
    });

    assert.equal(delta.status, 'ok');
    assert.equal(delta.source, 'git_tree_delta');
    assert.ok(delta.changedFiles.includes('b.js'));
    assert.ok(delta.changedFiles.includes('c.js'));
    assert.ok(delta.changedFiles.includes('a.js')); // reverted back to base(committed) -> wait: t1 had a=2, t2 has a=1 (committed), so diff t1->t2 shows revert of a
    assert.match(delta.diffText, /\+export const b = 3; \/\/ R2_FIXED/);
    assert.match(delta.diffText, /\+export const c = 1; \/\/ R2_NEW/);
    assert.ok(delta.manifest.files[0].path === 'b.js');
    assert.ok(delta.manifest.files[0].tier === 0);
    assert.ok(fs.existsSync(delta.artifactDiffPath));
    assert.ok(fs.existsSync(delta.artifactManifestPath));
    assert.equal(fs.statSync(delta.artifactDiffPath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(delta.artifactManifestPath).mode & 0o777, 0o600);
    assert.doesNotMatch(fs.readFileSync(delta.artifactDiffPath, 'utf8'), /SHOULD_NOT_LEAK/);

    // When no changes occur between t2 and t2b, delta reports clean delta text
    const deltaEmpty = collectGitTreeDeltaDiff(dir, t2.treeSha, t2.treeSha, { auditRound: 3 });
    assert.equal(deltaEmpty.status, 'ok');
    assert.equal(deltaEmpty.changedFiles.length, 0);
    assert.match(deltaEmpty.diffText, /No R2 -> R3 delta changes/);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('initSubprojectGit and commitWaveCheckpoint work with zero global git config, skip sensitive files, and refuse unsafe dirs', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-subproj-git-'));
  const prevGlobal = process.env.GIT_CONFIG_GLOBAL;
  const prevNoSystem = process.env.GIT_CONFIG_NOSYSTEM;
  try {
    process.env.GIT_CONFIG_GLOBAL = '/dev/null';
    process.env.GIT_CONFIG_NOSYSTEM = '1';

    const parentDir = path.join(tmpBase, 'mixed-parent');
    fs.mkdirSync(parentDir, { recursive: true });
    fs.writeFileSync(path.join(parentDir, 'random-note.txt'), 'leave me untracked\n');

    // Refuse traversal
    assert.equal(initSubprojectGit({ parentDir, subDir: '../evil' }).reason, 'invalid_subdir');
    assert.equal(initSubprojectGit({ parentDir, subDir: '/tmp/abs' }).reason, 'invalid_subdir');
    assert.equal(initSubprojectGit({ parentDir, subDir: '.' }).reason, 'invalid_subdir');

    // Refuse preexisting dir with nested .git
    const nestedDir = path.join(parentDir, 'has-nested');
    fs.mkdirSync(path.join(nestedDir, 'inner', '.git'), { recursive: true });
    assert.equal(initSubprojectGit({ parentDir, subDir: 'has-nested' }).reason, 'refused_preexisting_mixed_dir');

    // Refuse preexisting dir with >500 files
    const hugeDir = path.join(parentDir, 'huge-app');
    fs.mkdirSync(hugeDir, { recursive: true });
    for (let i = 0; i < 502; i++) {
      fs.writeFileSync(path.join(hugeDir, `f${i}.txt`), 'x');
    }
    assert.equal(initSubprojectGit({ parentDir, subDir: 'huge-app' }).reason, 'refused_preexisting_mixed_dir');

    // Initialize brand-new subproject cleanly (parent remains non-git)
    const initRes = initSubprojectGit({ parentDir, subDir: 'new-app' });
    assert.equal(initRes.initialized, true);
    assert.ok(initRes.headCommit && initRes.headCommit.length === 40);
    assert.equal(inspectRepo(parentDir).isGit, false);

    // Refuse initializing inside a git parent
    assert.equal(initSubprojectGit({ parentDir: initRes.repoRoot, subDir: 'nested' }).reason, 'parent_already_git');

    // Wave commit excludes sensitive files (including pre-staged sensitive file) and commits normal files
    fs.writeFileSync(path.join(initRes.repoRoot, 'app.js'), 'export const ok = true;\n');
    fs.writeFileSync(path.join(initRes.repoRoot, 'id_rsa'), 'FAKE_KEY_MATERIAL_DO_NOT_LEAK\n');
    fs.writeFileSync(path.join(initRes.repoRoot, '.env'), 'FAKE_API_KEY=DO_NOT_COMMIT\n');
    execFileSync('git', ['add', '-f', '.env'], { cwd: initRes.repoRoot, stdio: 'ignore' });

    const cp1 = commitWaveCheckpoint({ repoRoot: initRes.repoRoot, wave: 1, summary: 'initial code', runId: 'ap-test' });
    assert.equal(cp1.committed, true);
    assert.equal(cp1.filesCommitted, 1);
    // Pre-staged .env was explicitly unstaged; untracked id_rsa was already blocked by .gitignore
    assert.ok(cp1.skippedSensitiveFiles.includes('.env'));

    const trackedFiles = git(['ls-files'], initRes.repoRoot).split(/\r?\n/).filter(Boolean);
    assert.ok(trackedFiles.includes('.gitignore'));
    assert.ok(trackedFiles.includes('app.js'));
    assert.equal(trackedFiles.includes('.env'), false);
    assert.equal(trackedFiles.includes('id_rsa'), false);

    // Second wave with no changes returns committed=false no_changes
    const cpNoop = commitWaveCheckpoint({ repoRoot: initRes.repoRoot, wave: 2, summary: 'noop', runId: 'ap-test' });
    assert.equal(cpNoop.committed, false);
    assert.equal(cpNoop.reason, 'no_changes');
  } finally {
    if (prevGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = prevGlobal;
    if (prevNoSystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
    else process.env.GIT_CONFIG_NOSYSTEM = prevNoSystem;
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
