import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspectRepo, prepareTaskWorktree, collectWorktreeDiff } from '../lib/git-worktree.mjs';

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

    // 1. Non-git directory
    const nonGit = inspectRepo(nonGitDir, reposTxt);
    assert.equal(nonGit.isGit, false);
    assert.equal(nonGit.track, 'non_git');

    // 2. direct_auto repo skips outer worktree in auto policy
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

    // 3. pr_review repo creates outer worktree branch without touching main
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

    // Edit file + add untracked file inside worktree; verify main stays untouched
    fs.writeFileSync(path.join(prWt.worktreePath, 'README.md'), 'hello\nworld\n');
    fs.writeFileSync(path.join(prWt.worktreePath, 'new-file.js'), 'export const x = 42;\n');
    assert.equal(fs.readFileSync(path.join(repoDir, 'README.md'), 'utf8'), 'hello\n');

    const diff = collectWorktreeDiff(prWt.worktreePath, prWt.baseCommit);
    assert.equal(diff.isGit, true);
    assert.ok(diff.changedFiles.includes('README.md'));
    assert.ok(diff.changedFiles.includes('new-file.js'));
    assert.match(diff.diffText, /\+world/);
    assert.match(diff.diffText, /export const x = 42/);

    // Clean worktree before removing tempdir
    git(['worktree', 'remove', '--force', prWt.worktreePath], repoDir);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
