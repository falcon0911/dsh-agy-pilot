/**
 * Dual-track Git & outer task-level Worktree helper for dsh-agy-pilot.
 *
 * Reads `~/.dsh/git-repos.txt` when present so `pr_review` code repos naturally
 * open an isolated outer task worktree (never polluting `main`) and pair cleanly
 * with `dsh-ops pr-open <label> --with-verify`. Non-git directories and
 * `direct_auto` ops repos skip extra worktree creation unless forced.
 *
 * @module dsh-agy-pilot/lib/git-worktree
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function runGit(args, cwd, maxBuffer = 16 * 1024 * 1024) {
  try {
    const stdout = execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer,
      timeout: 15000,
      windowsHide: true,
    });
    return { ok: true, stdout: stdout.trimEnd(), stderr: '' };
  } catch (err) {
    return {
      ok: false,
      stdout: String(err?.stdout || '').trimEnd(),
      stderr: String(err?.stderr || err?.message || '').trim(),
    };
  }
}

function expandHome(p) {
  if (typeof p !== 'string') return '';
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
  return p;
}

/**
 * Parse `~/.dsh/git-repos.txt` (`label|path|flags`).
 * @param {string} [reposFile]
 */
export function loadManagedGitRepos(reposFile) {
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const filePath = reposFile || path.join(dshHome, 'git-repos.txt');
  const entries = [];
  if (!fs.existsSync(filePath)) return entries;
  try {
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const parts = line.split('|');
      if (parts.length < 3) continue;
      const label = parts[0].trim();
      const repoPath = path.resolve(expandHome(parts[1].trim()));
      const flags = new Set(parts[2].split(',').map((s) => s.trim()).filter(Boolean));
      entries.push({ label, path: repoPath, flags });
    }
  } catch {
    // Non-fatal
  }
  return entries;
}

/**
 * Inspect whether `cwd` belongs to a Git repository and classify its track.
 * @param {string} cwd
 * @param {string} [reposFile]
 */
export function inspectRepo(cwd, reposFile) {
  const resolvedCwd = path.resolve(cwd || process.cwd());
  if (!fs.existsSync(resolvedCwd)) {
    return { isGit: false, track: 'non_git', repoRoot: null, repoLabel: null, branch: null, headCommit: null, isDirty: false };
  }
  const top = runGit(['rev-parse', '--show-toplevel'], resolvedCwd);
  if (!top.ok || !top.stdout) {
    return { isGit: false, track: 'non_git', repoRoot: null, repoLabel: null, branch: null, headCommit: null, isDirty: false };
  }
  const repoRoot = fs.realpathSync.native(top.stdout.trim());
  const brRes = runGit(['symbolic-ref', '--short', 'HEAD'], repoRoot);
  const branch = brRes.ok && brRes.stdout ? brRes.stdout.trim() : 'HEAD';
  const headRes = runGit(['rev-parse', 'HEAD'], repoRoot);
  const headCommit = headRes.ok && headRes.stdout ? headRes.stdout.trim() : null;
  const stRes = runGit(['status', '--porcelain'], repoRoot);
  const isDirty = Boolean(stRes.ok && stRes.stdout.trim().length > 0);

  let track = 'generic_git';
  let repoLabel = null;
  for (const entry of loadManagedGitRepos(reposFile)) {
    let realEntry = entry.path;
    try {
      realEntry = fs.realpathSync.native(entry.path);
    } catch {
      // Keep resolved path
    }
    if (repoRoot === realEntry) {
      repoLabel = entry.label;
      if (entry.flags.has('pr_review')) track = 'pr_review';
      else if (entry.flags.has('direct_auto')) track = 'direct_auto';
      break;
    }
  }

  return {
    isGit: true,
    track,
    repoRoot,
    repoLabel,
    branch,
    headCommit,
    isDirty,
    isAgyPilotBranch: branch.startsWith('agy-pilot/'),
  };
}

function slugify(text) {
  const ascii = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return ascii || 'task';
}

/**
 * Decide and optionally create an outer task-level git worktree.
 *
 * @param {{
 *   cwd: string,
 *   runId: string,
 *   taskTitle: string,
 *   needsWorktree: boolean,
 *   policy?: 'auto' | 'always' | 'never',
 *   worktreesBaseDir?: string,
 *   reposFile?: string,
 * }} opts
 */
export function prepareTaskWorktree(opts) {
  const {
    cwd,
    runId,
    taskTitle,
    needsWorktree,
    policy = 'auto',
    reposFile,
  } = opts;

  const info = inspectRepo(cwd, reposFile);
  if (!info.isGit || !info.headCommit) {
    return {
      created: false,
      reason: 'not_a_git_repo',
      workDir: path.resolve(cwd),
      worktreePath: null,
      branch: null,
      baseBranch: null,
      baseCommit: null,
      track: info.track,
      repoLabel: info.repoLabel,
      repoRoot: info.repoRoot,
    };
  }

  if (policy === 'never') {
    return {
      created: false,
      reason: 'policy_never',
      workDir: path.resolve(cwd),
      worktreePath: null,
      branch: info.branch,
      baseBranch: info.branch,
      baseCommit: info.headCommit,
      track: info.track,
      repoLabel: info.repoLabel,
      repoRoot: info.repoRoot,
    };
  }

  if (info.isAgyPilotBranch) {
    return {
      created: false,
      reason: 'already_in_agy_pilot_branch',
      workDir: path.resolve(cwd),
      worktreePath: info.repoRoot,
      branch: info.branch,
      baseBranch: info.branch,
      baseCommit: info.headCommit,
      track: info.track,
      repoLabel: info.repoLabel,
      repoRoot: info.repoRoot,
    };
  }

  const shouldCreate =
    policy === 'always' ||
    (policy === 'auto' && needsWorktree && info.track !== 'direct_auto');

  if (!shouldCreate) {
    return {
      created: false,
      reason: info.track === 'direct_auto' ? 'direct_auto_repo' : 'plan_no_worktree',
      workDir: path.resolve(cwd),
      worktreePath: null,
      branch: info.branch,
      baseBranch: info.branch,
      baseCommit: info.headCommit,
      track: info.track,
      repoLabel: info.repoLabel,
      repoRoot: info.repoRoot,
    };
  }

  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const baseDir = opts.worktreesBaseDir || path.join(dshHome, 'agy-pilot', 'worktrees');
  fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });

  const repoName = path.basename(info.repoRoot).replace(/[^a-zA-Z0-9._-]+/g, '-');
  const slug = slugify(taskTitle);
  const shortId = runId.split('-').pop() || Date.now().toString(36);
  const branch = `agy-pilot/${slug}-${shortId}`;
  const worktreePath = path.join(baseDir, `${repoName}-${slug}-${shortId}`);

  // Compute relative subdir inside repo so if user started in a subfolder, workDir preserves it
  const realCwd = fs.realpathSync.native(path.resolve(cwd));
  const relSubdir = path.relative(info.repoRoot, realCwd);

  const addRes = runGit(['worktree', 'add', '-b', branch, worktreePath, 'HEAD'], info.repoRoot);
  if (!addRes.ok) {
    return {
      created: false,
      reason: `worktree_add_failed: ${addRes.stderr}`,
      workDir: path.resolve(cwd),
      worktreePath: null,
      branch: info.branch,
      baseBranch: info.branch,
      baseCommit: info.headCommit,
      track: info.track,
      repoLabel: info.repoLabel,
      repoRoot: info.repoRoot,
    };
  }

  const effectiveWorkDir = relSubdir && !relSubdir.startsWith('..')
    ? path.join(worktreePath, relSubdir)
    : worktreePath;

  return {
    created: true,
    reason: 'created_outer_worktree',
    workDir: effectiveWorkDir,
    worktreePath,
    branch,
    baseBranch: info.branch,
    baseCommit: info.headCommit,
    track: info.track,
    repoLabel: info.repoLabel,
    repoRoot: info.repoRoot,
  };
}

const SENSITIVE_NAME_RE = /(?:^|\/)(?:\.env(?:\..+)?|\.credentials\.ya?ml|id_rsa|id_ed25519|.*\.pem|.*\.key)$/i;

/**
 * Collect git status, diff stat, tracked diff, and untracked new-file previews
 * for AGY auditing. Safely truncates oversized diffs and skips sensitive files.
 *
 * @param {string} workDir
 * @param {string | null} baseCommit
 * @param {number} [maxDiffChars=45000]
 */
export function collectWorktreeDiff(workDir, baseCommit, maxDiffChars = 45000) {
  const info = inspectRepo(workDir);
  if (!info.isGit) {
    return {
      isGit: false,
      statusShort: '',
      diffStat: '',
      changedFiles: [],
      diffText: '(Non-git directory: no git diff available; inspect files directly if needed.)',
      truncated: false,
    };
  }

  const root = info.repoRoot;
  const statusRes = runGit(['status', '--porcelain'], root);
  const statusShort = statusRes.ok ? statusRes.stdout : '';

  const diffRef = baseCommit || 'HEAD';
  const statRes = runGit(['diff', '--stat', diffRef], root);
  const nameRes = runGit(['diff', '--name-only', diffRef], root);
  const trackedFiles = nameRes.ok && nameRes.stdout ? nameRes.stdout.split(/\r?\n/).filter(Boolean) : [];

  const untrackedRes = runGit(['ls-files', '--others', '--exclude-standard'], root);
  const untrackedFiles = untrackedRes.ok && untrackedRes.stdout
    ? untrackedRes.stdout.split(/\r?\n/).filter(Boolean)
    : [];

  const changedFiles = [...new Set([...trackedFiles, ...untrackedFiles])];

  const diffRes = runGit(['diff', '--no-color', diffRef], root, 32 * 1024 * 1024);
  let combined = diffRes.ok ? diffRes.stdout : '';

  // Append previews of new untracked text files (skipping sensitive/binary/huge files)
  if (untrackedFiles.length > 0) {
    const parts = [];
    for (const rel of untrackedFiles.slice(0, 30)) {
      if (SENSITIVE_NAME_RE.test(rel)) {
        parts.push(`\n--- /dev/null\n+++ b/${rel}\n[skipped sensitive filename]\n`);
        continue;
      }
      const abs = path.join(root, rel);
      try {
        const st = fs.statSync(abs);
        if (!st.isFile() || st.size > 200_000) {
          parts.push(`\n--- /dev/null\n+++ b/${rel}\n[untracked file size=${st.size} bytes; inspect on disk if needed]\n`);
          continue;
        }
        const buf = fs.readFileSync(abs);
        if (buf.includes(0)) {
          parts.push(`\n--- /dev/null\n+++ b/${rel}\n[binary file]\n`);
          continue;
        }
        const text = buf.toString('utf8');
        const prefixed = text.split('\n').map((l) => `+${l}`).join('\n');
        parts.push(`\n--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,${text.split('\n').length} @@\n${prefixed}\n`);
      } catch {
        // Ignore unreadable untracked file
      }
    }
    if (parts.length > 0) {
      combined = `${combined}\n# Untracked new files\n${parts.join('\n')}`;
    }
  }

  let truncated = false;
  let diffText = combined.trim();
  if (diffText.length > maxDiffChars) {
    truncated = true;
    diffText = `${diffText.slice(0, maxDiffChars)}\n\n... [DIFF TRUNCATED at ${maxDiffChars} chars; total ${combined.length} chars. Use read-only view_file on disk to inspect any remaining changed files listed in diffStat.]`;
  }

  return {
    isGit: true,
    statusShort,
    diffStat: statRes.ok ? statRes.stdout : '',
    changedFiles,
    diffText: diffText || '(Working tree matches base commit; no file changes detected.)',
    truncated,
  };
}
