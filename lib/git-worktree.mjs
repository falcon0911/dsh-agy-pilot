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

function runGit(args, cwd, maxBuffer = 16 * 1024 * 1024, env = undefined) {
  try {
    const stdout = execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer,
      timeout: 15000,
      windowsHide: true,
      ...(env ? { env } : {}),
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

function runGitWithInput(args, cwd, input, env = undefined, maxBuffer = 32 * 1024 * 1024) {
  try {
    const stdout = execFileSync('git', args, {
      cwd,
      input,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer,
      timeout: 20000,
      windowsHide: true,
      ...(env ? { env } : {}),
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

/**
 * Sanitize a path/slug segment for worktree directories and branch names.
 * Strips non-ASCII/punctuation, leading/trailing dots/underscores/hyphens (so CLI
 * tools never mistake a worktree dir like `-App-...` for a flag), collapses
 * repeated separators, and enforces a safe non-empty fallback.
 *
 * @param {string} raw
 * @param {string} [fallback='repo']
 * @param {number} [maxLen=28]
 */
export function sanitizeWorktreeSegment(raw, fallback = 'repo', maxLen = 28) {
  const limit = Number.isFinite(maxLen) && maxLen > 0 ? Math.round(maxLen) : 28;
  const cleaned = String(raw || '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, limit)
    .replace(/^[._-]+|[._-]+$/g, '');
  return cleaned || fallback;
}

/**
 * Read live Git HEAD commit SHA, HEAD^{tree} SHA, branch name, and dirty state.
 * Used by `handoffSummary` and wave delta checks so post-rework / manual commits
 * are always reflected truthfully instead of stale checkpoint caches.
 *
 * @param {string} workDir
 */
export function inspectGitHeadRefs(workDir) {
  const resolved = path.resolve(workDir || process.cwd());
  if (!fs.existsSync(resolved)) {
    return { isGit: false, repoRoot: null, branch: null, headCommitSha: null, headTreeSha: null, isDirty: false };
  }
  const top = runGit(['rev-parse', '--show-toplevel'], resolved);
  if (!top.ok || !top.stdout) {
    return { isGit: false, repoRoot: null, branch: null, headCommitSha: null, headTreeSha: null, isDirty: false };
  }
  const repoRoot = fs.realpathSync.native(top.stdout.trim());
  const brRes = runGit(['symbolic-ref', '--short', 'HEAD'], repoRoot);
  const branch = brRes.ok && brRes.stdout ? brRes.stdout.trim() : 'HEAD';
  const headRes = runGit(['rev-parse', 'HEAD'], repoRoot);
  const headCommitSha = headRes.ok && headRes.stdout ? headRes.stdout.trim() : null;
  const treeRes = headCommitSha ? runGit(['rev-parse', 'HEAD^{tree}'], repoRoot) : { ok: false, stdout: '' };
  const headTreeSha = treeRes.ok && treeRes.stdout ? treeRes.stdout.trim() : null;
  const stRes = runGit(['status', '--porcelain'], repoRoot);
  const isDirty = Boolean(stRes.ok && stRes.stdout.trim().length > 0);
  return {
    isGit: true,
    repoRoot,
    branch,
    headCommitSha,
    headTreeSha,
    isDirty,
  };
}

function slugify(text) {
  const ascii = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
    .replace(/^-+|-+$/g, '');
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
  if (!info.isGit) {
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

  if (!info.headCommit) {
    return {
      created: false,
      reason: 'git_unborn_head',
      workDir: path.resolve(cwd),
      worktreePath: null,
      branch: info.branch,
      baseBranch: info.branch,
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

  const repoName = sanitizeWorktreeSegment(path.basename(info.repoRoot), 'repo', 28);
  const slug = slugify(taskTitle);
  const shortId = sanitizeWorktreeSegment(
    String(runId || '').split('-').pop() || Date.now().toString(36),
    Date.now().toString(36),
    16,
  );
  const branch = `agy-pilot/${slug}-${shortId}`;
  const worktreePath = path.join(baseDir, `${repoName}-${slug}-${shortId}`);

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

/** Sensitive filenames whose contents must NEVER be copied into artifacts or prompts. */
export const SENSITIVE_NAME_RE = /(?:^|\/)(?:\.env(?:\..+)?|\.credentials\.ya?ml|id_rsa(?:\.pub)?|id_ed25519(?:\.pub)?|.*\.(?:pem|key|p12|pfx|kdbx)|.*secrets.*\.(?:json|ya?ml))$/i;

/** Low-priority generated / lock / binary-noise files (stat-only by default in inline diff). */
export const LOW_PRIORITY_NOISE_RE = /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|poetry\.lock|.*\.min\.(?:js|css)|.*\.map|.*\.svg)$|(?:^|\/)(?:dist|build)\//i;

function normRelPosix(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = path.posix.normalize(raw.replace(/\\/g, '/').trim()).replace(/^\.\//, '').replace(/\/+$/, '');
  return cleaned === '.' ? '' : cleaned;
}

function relPathMatchesOwned(relPath, ownedFiles) {
  const p = normRelPosix(relPath);
  if (!p || !Array.isArray(ownedFiles) || ownedFiles.length === 0) return false;
  for (const raw of ownedFiles) {
    const o = normRelPosix(String(raw || ''));
    if (!o) continue;
    if (o.includes('*')) {
      const prefix = o.split('*')[0].replace(/\/+$/, '');
      if (!prefix || p === prefix || p.startsWith(`${prefix}/`)) return true;
    } else if (p === o || p.startsWith(`${o}/`) || o.startsWith(`${p}/`)) {
      return true;
    }
  }
  return false;
}

function classifyFileTier(relPath, ownedFiles) {
  const p = normRelPosix(relPath);
  if (relPathMatchesOwned(p, ownedFiles)) return 0;
  if (/(?:^|\/)(?:auth|security|permission|route|policy|host-core|agy-runner|worktree|gateway)/i.test(p)) return 0;
  if (LOW_PRIORITY_NOISE_RE.test(p)) return 3;
  if (/(?:^|\/)(?:tests?|__tests__|spec|specs)\/|\.(?:test|spec)\.[^/]+$/i.test(p)) return 2;
  if (/\.(?:md|txt|rst)$/i.test(p)) return 3;
  return 1;
}

function splitUnifiedDiffByFile(rawDiff) {
  const map = new Map();
  if (!rawDiff || !rawDiff.trim()) return map;
  const lines = rawDiff.split('\n');
  let curFile = null;
  let curLines = [];
  const flush = () => {
    if (curFile) {
      map.set(curFile, `${curLines.join('\n')}\n`);
    }
  };
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      flush();
      curLines = [line];
      const m = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
      curFile = m ? normRelPosix(m[2]) : null;
    } else if (curFile) {
      curLines.push(line);
    }
  }
  flush();
  return map;
}

function writeFile0600(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Best-effort
  }
}

/**
 * Collect git status, diff stat, tracked diff, and untracked new-file previews
 * for AGY auditing. Supports unborn-HEAD repos, explicit git_error reporting,
 * risk-tiered file ordering, per-file independent truncation, dual sensitive
 * filtering, and full redacted diff artifact persistence.
 *
 * @param {string} workDir
 * @param {string | null} baseCommit
 * @param {number | {
 *   maxDiffChars?: number,
 *   maxPerFileChars?: number,
 *   ownedFiles?: string[],
 *   artifactDir?: string | null,
 *   auditRound?: number,
 * }} [optsOrMaxChars=45000]
 */
export function collectWorktreeDiff(workDir, baseCommit, optsOrMaxChars = 45000) {
  const opts = typeof optsOrMaxChars === 'number'
    ? { maxDiffChars: optsOrMaxChars }
    : (optsOrMaxChars && typeof optsOrMaxChars === 'object' ? optsOrMaxChars : {});
  const maxDiffChars = Number.isFinite(opts.maxDiffChars) && opts.maxDiffChars > 0
    ? Math.round(opts.maxDiffChars)
    : 45000;
  const maxPerFileChars = Number.isFinite(opts.maxPerFileChars) && opts.maxPerFileChars > 0
    ? Math.round(opts.maxPerFileChars)
    : Math.min(8000, Math.max(1500, Math.floor(maxDiffChars / 4)));
  const ownedFiles = Array.isArray(opts.ownedFiles) ? opts.ownedFiles : [];
  const artifactDir = typeof opts.artifactDir === 'string' && opts.artifactDir.trim() ? opts.artifactDir.trim() : null;
  const auditRound = Number.isFinite(opts.auditRound) && opts.auditRound > 0 ? Math.round(opts.auditRound) : 1;

  const info = inspectRepo(workDir);
  if (!info.isGit) {
    return {
      isGit: false,
      source: 'non_git',
      status: 'non_git',
      statusShort: '',
      diffStat: '',
      changedFiles: [],
      diffText: '(Non-git directory: no git diff available; inspect files directly if needed.)',
      truncated: false,
      manifest: { files: [] },
      artifactDiffPath: '',
      artifactManifestPath: '',
    };
  }

  const root = info.repoRoot;
  const isUnborn = !info.headCommit && !baseCommit;
  const source = isUnborn ? 'git_unborn_head' : 'git';
  const diffRef = isUnborn ? '(unborn HEAD)' : (baseCommit || 'HEAD');

  const statusRes = runGit(['status', '--porcelain'], root);
  const statusShort = statusRes.ok ? statusRes.stdout : '';

  const gitBaseArgs = isUnborn ? ['diff', '--cached'] : ['diff', diffRef];
  const statRes = runGit([...gitBaseArgs, '--stat'], root);
  const nameRes = runGit([...gitBaseArgs, '--name-only'], root);
  const trackedFiles = nameRes.ok && nameRes.stdout ? nameRes.stdout.split(/\r?\n/).filter(Boolean) : [];

  const untrackedRes = runGit(['ls-files', '--others', '--exclude-standard'], root);
  const untrackedFiles = untrackedRes.ok && untrackedRes.stdout
    ? untrackedRes.stdout.split(/\r?\n/).filter(Boolean)
    : [];

  const changedFiles = [...new Set([...trackedFiles, ...untrackedFiles])];

  const diffRes = runGit([...gitBaseArgs, '--no-color'], root, 32 * 1024 * 1024);
  if (!diffRes.ok) {
    const errText = diffRes.stderr || 'git diff failed';
    return {
      isGit: true,
      source,
      status: 'git_error',
      diffRef,
      diffError: errText,
      statusShort,
      diffStat: statRes.ok ? statRes.stdout : '',
      changedFiles,
      diffText: `[GIT_DIFF_ERROR] git diff failed (ref=${diffRef}): ${errText}`,
      truncated: false,
      manifest: {
        source,
        status: 'git_error',
        diffRef,
        error: errText,
        files: changedFiles.map((f) => ({ path: f, tier: classifyFileTier(f, ownedFiles), inlineStatus: 'error' })),
      },
      artifactDiffPath: '',
      artifactManifestPath: '',
    };
  }

  const trackedDiffMap = splitUnifiedDiffByFile(diffRes.stdout || '');

  // Build per-file records
  const records = [];
  for (const rel of trackedFiles) {
    const sensitive = SENSITIVE_NAME_RE.test(rel);
    const tier = classifyFileTier(rel, ownedFiles);
    const rawBlock = trackedDiffMap.get(normRelPosix(rel)) || `diff --git a/${rel} b/${rel}\n[no diff body extracted]\n`;
    const block = sensitive
      ? `diff --git a/${rel} b/${rel}\n[skipped sensitive filename]\n`
      : rawBlock;
    records.push({
      path: rel,
      changeType: 'tracked',
      tier,
      sensitive,
      diffChars: block.length,
      block,
    });
  }

  // Untracked files (ALL listed in manifest; sensitive files redacted and never read)
  for (const rel of untrackedFiles) {
    const tier = classifyFileTier(rel, ownedFiles);
    if (SENSITIVE_NAME_RE.test(rel)) {
      records.push({
        path: rel,
        changeType: 'untracked',
        tier,
        sensitive: true,
        diffChars: 60,
        block: `--- /dev/null\n+++ b/${rel}\n[skipped sensitive filename]\n`,
      });
      continue;
    }
    const abs = path.join(root, rel);
    try {
      const st = fs.statSync(abs);
      if (!st.isFile() || st.size > 200_000) {
        const msg = `--- /dev/null\n+++ b/${rel}\n[untracked file size=${st.size} bytes; inspect on disk if needed]\n`;
        records.push({ path: rel, changeType: 'untracked', tier, sensitive: false, diffChars: msg.length, block: msg });
        continue;
      }
      const buf = fs.readFileSync(abs);
      if (buf.includes(0)) {
        const msg = `--- /dev/null\n+++ b/${rel}\n[binary file]\n`;
        records.push({ path: rel, changeType: 'untracked', tier, sensitive: false, diffChars: msg.length, block: msg });
        continue;
      }
      const text = buf.toString('utf8');
      const prefixed = text.split('\n').map((l) => `+${l}`).join('\n');
      const block = `--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,${text.split('\n').length} @@\n${prefixed}\n`;
      records.push({ path: rel, changeType: 'untracked', tier, sensitive: false, diffChars: block.length, block });
    } catch {
      const msg = `--- /dev/null\n+++ b/${rel}\n[unreadable file]\n`;
      records.push({ path: rel, changeType: 'untracked', tier, sensitive: false, diffChars: msg.length, block: msg });
    }
  }

  records.sort((a, b) => a.tier - b.tier || a.path.localeCompare(b.path));

  const fullRedacted = records.map((r) => r.block.trimEnd()).filter(Boolean).join('\n');
  const totalDiffChars = fullRedacted.length;

  // Assemble inline diff within budget, tier 0 -> 3, per-file independent truncation
  const parts = [];
  let inlineChars = 0;
  let truncated = false;
  const manifestFiles = [];

  for (const rec of records) {
    let inlineStatus = 'full';
    let inlineBlock = rec.block;

    if (rec.sensitive) {
      inlineStatus = 'sensitive_skipped';
      inlineBlock = rec.block;
    } else if (LOW_PRIORITY_NOISE_RE.test(rec.path)) {
      inlineStatus = 'noise_stat_only';
      inlineBlock = `diff --git a/${rec.path} b/${rec.path}\n[noise/lock/generated file: ${rec.diffChars} chars in diffStat & full artifact only; inspect artifact or file with read_file if truly needed]\n`;
    } else {
      if (inlineBlock.length > maxPerFileChars) {
        inlineStatus = 'per_file_truncated';
        truncated = true;
        inlineBlock = `${inlineBlock.slice(0, maxPerFileChars)}\n... [PER-FILE DIFF TRUNCATED at ${maxPerFileChars} chars; total ${rec.diffChars} chars]`;
      }
      if (inlineChars + inlineBlock.length > maxDiffChars) {
        inlineStatus = 'omitted';
        truncated = true;
        inlineBlock = `diff --git a/${rec.path} b/${rec.path}\n[OMITTED FROM INLINE AT ${maxDiffChars} CHAR BUDGET; ${rec.diffChars} chars available in full diff artifact]`;
      }
    }

    if (inlineStatus !== 'omitted') {
      inlineChars += inlineBlock.length;
    }
    parts.push(inlineBlock.trimEnd());
    manifestFiles.push({
      path: rec.path,
      tier: rec.tier,
      changeType: rec.changeType,
      diffChars: rec.diffChars,
      inlineStatus,
    });
  }

  let artifactDiffPath = '';
  let artifactManifestPath = '';
  if (artifactDir) {
    artifactDiffPath = path.join(artifactDir, `audit-r${auditRound}.diff`);
    artifactManifestPath = path.join(artifactDir, `audit-r${auditRound}-manifest.json`);
    writeFile0600(artifactDiffPath, `${fullRedacted}\n`);
  }

  let diffText = parts.join('\n').trim();
  if (truncated) {
    const hint = artifactDiffPath
      ? `Full redacted diff saved at ${artifactDiffPath}. Use read_file on that artifact, or run: git diff ${diffRef} -- <file>`
      : `Use read_file on disk to inspect any remaining changed files listed in the manifest.`;
    diffText = `${diffText}\n\n... [INLINE DIFF BUDGET/MINIFICATION ACTIVE: inline=${diffText.length} chars, full=${totalDiffChars} chars. ${hint}]`;
  }

  const manifest = {
    source,
    status: 'ok',
    diffRef,
    auditRound,
    totalDiffChars,
    inlineDiffChars: inlineChars,
    truncated,
    artifactDiffPath,
    files: manifestFiles,
  };

  if (artifactManifestPath) {
    writeFile0600(artifactManifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }

  return {
    isGit: true,
    source,
    status: 'ok',
    diffRef,
    statusShort,
    diffStat: statRes.ok ? statRes.stdout : '',
    changedFiles,
    diffText: diffText || '(Working tree matches base commit; no file changes detected.)',
    truncated,
    manifest,
    artifactDiffPath,
    artifactManifestPath,
  };
}

export const EMPTY_TREE_SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/**
 * Capture an external temporary-tree SHA representing the current working tree
 * (including unstaged edits, untracked files, and deletions) without touching
 * the real `.git/index`, `HEAD`, working tree, or hashing sensitive files into
 * `.git/objects`.
 *
 * @param {string} workDir
 * @returns {{ ok: boolean, treeSha: string | null, fileCount?: number, error?: string }}
 */
export function captureGitWorktreeTreeSha(workDir) {
  const info = inspectRepo(workDir);
  if (!info.isGit || !info.repoRoot) {
    return { ok: false, treeSha: null, error: 'not_a_git_repo' };
  }
  const root = info.repoRoot;
  let tmpIdxDir = null;
  try {
    const lsRes = runGit(['ls-files', '--cached', '--others', '--exclude-standard', '-z'], root, 32 * 1024 * 1024);
    if (!lsRes.ok) {
      return { ok: false, treeSha: null, error: lsRes.stderr || 'git ls-files failed' };
    }
    const rawList = lsRes.stdout.split('\0').filter(Boolean);
    const safeFiles = [];
    const realRoot = fs.realpathSync.native(root);
    for (const raw of rawList) {
      const rel = raw.replace(/\\/g, '/');
      if (!rel || SENSITIVE_NAME_RE.test(rel)) continue;
      const abs = path.join(root, rel);
      let st;
      try {
        st = fs.lstatSync(abs);
      } catch {
        // Deleted file -> omitted from tree index so deletion is reflected in tree diff
        continue;
      }
      if (st.isDirectory()) continue;
      if (st.isSymbolicLink()) {
        try {
          const realTarget = fs.realpathSync.native(abs);
          if (realTarget !== realRoot && !realTarget.startsWith(`${realRoot}${path.sep}`)) continue;
        } catch {
          continue;
        }
      } else if (!st.isFile()) {
        continue;
      }
      safeFiles.push(rel);
    }

    if (safeFiles.length === 0) {
      return { ok: true, treeSha: EMPTY_TREE_SHA, fileCount: 0 };
    }

    tmpIdxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-agy-idx-'));
    const idxFile = path.join(tmpIdxDir, 'index');
    const env = { ...process.env, GIT_INDEX_FILE: idxFile };
    const nulInput = `${safeFiles.join('\0')}\0`;
    const addRes = runGitWithInput(['add', '--pathspec-from-file=-', '--pathspec-file-nul'], root, nulInput, env);
    if (!addRes.ok) {
      return { ok: false, treeSha: null, error: addRes.stderr || 'git add into temp index failed' };
    }
    const treeRes = runGit(['write-tree'], root, 16 * 1024 * 1024, env);
    if (!treeRes.ok || !treeRes.stdout.trim()) {
      return { ok: false, treeSha: null, error: treeRes.stderr || 'git write-tree failed' };
    }
    return { ok: true, treeSha: treeRes.stdout.trim(), fileCount: safeFiles.length };
  } catch (err) {
    return { ok: false, treeSha: null, error: err?.message || String(err) };
  } finally {
    if (tmpIdxDir) {
      try {
        fs.rmSync(tmpIdxDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup
      }
    }
  }
}

/**
 * Compute the incremental delta diff between two previously captured tree SHAs
 * (e.g. R1 audit tree -> R2 rework audit tree) with the same redaction,
 * risk-tier ordering, per-file truncation, and 0600 artifact persistence.
 *
 * @param {string} workDir
 * @param {string} fromTreeSha
 * @param {string} toTreeSha
 * @param {{ maxDiffChars?: number, maxPerFileChars?: number, ownedFiles?: string[], artifactDir?: string | null, auditRound?: number }} [opts]
 */
export function collectGitTreeDeltaDiff(workDir, fromTreeSha, toTreeSha, opts = {}) {
  const maxDiffChars = Number.isFinite(opts.maxDiffChars) && opts.maxDiffChars > 0 ? Math.round(opts.maxDiffChars) : 45000;
  const maxPerFileChars = Number.isFinite(opts.maxPerFileChars) && opts.maxPerFileChars > 0
    ? Math.round(opts.maxPerFileChars)
    : Math.min(8000, Math.max(1500, Math.floor(maxDiffChars / 4)));
  const ownedFiles = Array.isArray(opts.ownedFiles) ? opts.ownedFiles : [];
  const artifactDir = typeof opts.artifactDir === 'string' && opts.artifactDir.trim() ? opts.artifactDir.trim() : null;
  const auditRound = Number.isFinite(opts.auditRound) && opts.auditRound > 0 ? Math.round(opts.auditRound) : 1;
  const diffRef = `${String(fromTreeSha).slice(0, 8)}..${String(toTreeSha).slice(0, 8)}`;

  const info = inspectRepo(workDir);
  if (!info.isGit || !info.repoRoot) {
    return {
      isGit: false,
      source: 'git_tree_delta',
      status: 'git_error',
      diffRef,
      fromTreeSha,
      toTreeSha,
      diffError: 'not_a_git_repo',
      statusShort: '',
      diffStat: '',
      changedFiles: [],
      diffText: `[GIT_DIFF_ERROR] tree delta requires a git repository (${diffRef})`,
      truncated: false,
      manifest: { source: 'git_tree_delta', status: 'git_error', diffRef, files: [] },
      artifactDiffPath: '',
      artifactManifestPath: '',
    };
  }

  const root = info.repoRoot;
  const statRes = runGit(['diff', '--stat', fromTreeSha, toTreeSha], root);
  const nameStatusRes = runGit(['diff', '--name-status', fromTreeSha, toTreeSha], root);
  const diffRes = runGit(['diff', '--no-color', fromTreeSha, toTreeSha], root, 32 * 1024 * 1024);

  if (!diffRes.ok) {
    const errText = diffRes.stderr || 'git diff between trees failed';
    return {
      isGit: true,
      source: 'git_tree_delta',
      status: 'git_error',
      diffRef,
      fromTreeSha,
      toTreeSha,
      diffError: errText,
      statusShort: '',
      diffStat: statRes.ok ? statRes.stdout : '',
      changedFiles: [],
      diffText: `[GIT_DIFF_ERROR] git diff failed (${diffRef}): ${errText}`,
      truncated: false,
      manifest: { source: 'git_tree_delta', status: 'git_error', diffRef, error: errText, files: [] },
      artifactDiffPath: '',
      artifactManifestPath: '',
    };
  }

  const changeTypeMap = new Map();
  if (nameStatusRes.ok && nameStatusRes.stdout) {
    for (const line of nameStatusRes.stdout.split(/\r?\n/).filter(Boolean)) {
      const parts = line.split('\t');
      const code = String(parts[0] || '').trim();
      const rel = parts.length >= 3 ? parts[2] : parts[1];
      if (!rel) continue;
      const cleanRel = normRelPosix(rel);
      const ct = code.startsWith('A') ? 'added' : code.startsWith('D') ? 'deleted' : 'modified';
      changeTypeMap.set(cleanRel, ct);
    }
  }

  const diffMap = splitUnifiedDiffByFile(diffRes.stdout || '');
  const changedList = [...new Set([...changeTypeMap.keys(), ...diffMap.keys()])];
  const records = changedList.map((rel) => {
    const sensitive = SENSITIVE_NAME_RE.test(rel);
    const tier = classifyFileTier(rel, ownedFiles);
    const rawBlock = diffMap.get(rel) || `diff --git a/${rel} b/${rel}\n[no delta diff body extracted]\n`;
    const block = sensitive ? `diff --git a/${rel} b/${rel}\n[skipped sensitive filename]\n` : rawBlock;
    return {
      path: rel,
      changeType: changeTypeMap.get(rel) || 'modified',
      tier,
      sensitive,
      diffChars: block.length,
      block,
    };
  });

  records.sort((a, b) => a.tier - b.tier || a.path.localeCompare(b.path));
  const fullRedacted = records.map((r) => r.block.trimEnd()).filter(Boolean).join('\n');
  const totalDiffChars = fullRedacted.length;

  const parts = [];
  let inlineChars = 0;
  let truncated = false;
  const manifestFiles = [];

  for (const rec of records) {
    let inlineStatus = 'full';
    let inlineBlock = rec.block;
    if (rec.sensitive) {
      inlineStatus = 'sensitive_skipped';
    } else if (LOW_PRIORITY_NOISE_RE.test(rec.path)) {
      inlineStatus = 'noise_stat_only';
      inlineBlock = `diff --git a/${rec.path} b/${rec.path}\n[noise/lock/generated file: ${rec.diffChars} chars in diffStat & full delta artifact only; inspect artifact or file with read_file if truly needed]\n`;
    } else {
      if (inlineBlock.length > maxPerFileChars) {
        inlineStatus = 'per_file_truncated';
        truncated = true;
        inlineBlock = `${inlineBlock.slice(0, maxPerFileChars)}\n... [PER-FILE DELTA TRUNCATED at ${maxPerFileChars} chars; total ${rec.diffChars} chars]`;
      }
      if (inlineChars + inlineBlock.length > maxDiffChars) {
        inlineStatus = 'omitted';
        truncated = true;
        inlineBlock = `diff --git a/${rec.path} b/${rec.path}\n[OMITTED FROM INLINE DELTA AT ${maxDiffChars} CHAR BUDGET; ${rec.diffChars} chars available in delta artifact]`;
      }
    }
    if (inlineStatus !== 'omitted') {
      inlineChars += inlineBlock.length;
    }
    parts.push(inlineBlock.trimEnd());
    manifestFiles.push({
      path: rec.path,
      tier: rec.tier,
      changeType: rec.changeType,
      diffChars: rec.diffChars,
      inlineStatus,
    });
  }

  let artifactDiffPath = '';
  let artifactManifestPath = '';
  if (artifactDir) {
    artifactDiffPath = path.join(artifactDir, `audit-r${auditRound}-delta.diff`);
    artifactManifestPath = path.join(artifactDir, `audit-r${auditRound}-delta-manifest.json`);
    writeFile0600(artifactDiffPath, `${fullRedacted}\n`);
  }

  let diffText = parts.join('\n').trim();
  if (!diffText) {
    diffText = `(No R${auditRound - 1} -> R${auditRound} delta changes between tree snapshots ${diffRef}.)`;
  } else if (truncated) {
    const hint = artifactDiffPath
      ? `Full redacted delta diff saved at ${artifactDiffPath}. Use read_file on that artifact, or run: git diff ${fromTreeSha} ${toTreeSha} -- <file>`
      : `Use read_file on disk or git diff ${fromTreeSha} ${toTreeSha} -- <file> to inspect remaining files.`;
    diffText = `${diffText}\n\n... [INCREMENTAL DELTA TRUNCATED: inline=${diffText.length} chars, full=${totalDiffChars} chars. ${hint}]`;
  }

  const manifest = {
    source: 'git_tree_delta',
    status: 'ok',
    diffRef,
    fromTreeSha,
    toTreeSha,
    auditRound,
    totalDiffChars,
    inlineDiffChars: inlineChars,
    truncated,
    artifactDiffPath,
    files: manifestFiles,
  };

  if (artifactManifestPath) {
    writeFile0600(artifactManifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }

  return {
    isGit: true,
    source: 'git_tree_delta',
    status: 'ok',
    diffRef,
    fromTreeSha,
    toTreeSha,
    statusShort: '',
    diffStat: statRes.ok ? statRes.stdout : '',
    changedFiles: records.map((r) => r.path),
    diffText,
    truncated,
    manifest,
    artifactDiffPath,
    artifactManifestPath,
  };
}

export const DEFAULT_SUBPROJECT_GITIGNORE = Object.freeze([
  'node_modules/',
  '.pnpm-store/',
  'dist/',
  'build/',
  '.next/',
  '.nuxt/',
  'coverage/',
  '__pycache__/',
  '.venv/',
  'reviews/',
  'test-results/',
  'playwright-report/',
  '*.log',
  '*.out',
  '.started',
  '*.apk',
  '*.aab',
  '*.ipa',
  '*.mp4',
  '*.mov',
  '*.zip',
  '.DS_Store',
  '.env',
  '.env.*',
  '!.env.example',
  '.credentials.yaml',
  '.credentials.yml',
  '*.pem',
  '*.key',
  '*.p12',
  '*.pfx',
  'id_rsa',
  'id_ed25519',
]);

function scanSubprojectSafety(rootDir, maxFiles = 500, maxDepth = 4) {
  let fileCount = 0;
  let foundNestedGit = false;
  const walk = (dir, depth) => {
    if (foundNestedGit || fileCount > maxFiles || depth > maxDepth) return;
    let ents;
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of ents) {
      if (ent.name === '.git') {
        foundNestedGit = true;
        return;
      }
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        walk(path.join(dir, ent.name), depth + 1);
      } else if (ent.isFile()) {
        fileCount += 1;
        if (fileCount > maxFiles) return;
      }
    }
  };
  walk(rootDir, 0);
  return { fileCount, foundNestedGit };
}

/**
 * Safely initialize a standalone Git repository inside a subdirectory of a non-Git parent dir.
 * Never initializes inside an existing Git repo or a large preexisting mixed directory.
 * Uses zero-config Git identity and never passes `--no-verify`.
 *
 * @param {{ parentDir: string, subDir: string, extraIgnore?: string[] }} opts
 */
export function initSubprojectGit({ parentDir, subDir, extraIgnore = [] } = {}) {
  const rawSub = typeof subDir === 'string' ? subDir.trim().replace(/\\/g, '/') : '';
  if (!rawSub || path.posix.isAbsolute(rawSub) || /^[a-zA-Z]:/.test(rawSub)) {
    return { initialized: false, reason: 'invalid_subdir' };
  }
  const cleanSub = path.posix.normalize(rawSub).replace(/^\.\//, '').replace(/\/+$/, '');
  if (!cleanSub || cleanSub === '.' || cleanSub === '..' || cleanSub.startsWith('../') || cleanSub.includes('/../')) {
    return { initialized: false, reason: 'invalid_subdir' };
  }

  const resolvedParent = path.resolve(parentDir || process.cwd());
  if (inspectRepo(resolvedParent).isGit) {
    return { initialized: false, reason: 'parent_already_git' };
  }

  const verRes = runGit(['--version'], resolvedParent);
  if (!verRes.ok) {
    return { initialized: false, reason: 'git_not_installed' };
  }

  const targetDir = path.resolve(resolvedParent, cleanSub);
  if (targetDir === resolvedParent || !targetDir.startsWith(`${resolvedParent}${path.sep}`)) {
    return { initialized: false, reason: 'invalid_subdir' };
  }

  if (fs.existsSync(path.join(targetDir, '.git'))) {
    let realTarget = targetDir;
    try {
      realTarget = fs.realpathSync.native(targetDir);
    } catch {
      // keep targetDir
    }
    return { initialized: false, reason: 'already_git_repo', repoRoot: realTarget };
  }

  if (fs.existsSync(targetDir)) {
    const scan = scanSubprojectSafety(targetDir, 500, 4);
    if (scan.foundNestedGit || scan.fileCount > 500) {
      return {
        initialized: false,
        reason: 'refused_preexisting_mixed_dir',
        fileCount: scan.fileCount,
        foundNestedGit: scan.foundNestedGit,
      };
    }
  }

  fs.mkdirSync(targetDir, { recursive: true });
  const ignorePath = path.join(targetDir, '.gitignore');
  const requiredLines = [
    ...DEFAULT_SUBPROJECT_GITIGNORE,
    ...(Array.isArray(extraIgnore) ? extraIgnore.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim()) : []),
  ];
  let existingLines = [];
  if (fs.existsSync(ignorePath)) {
    try {
      existingLines = fs.readFileSync(ignorePath, 'utf8').split(/\r?\n/);
    } catch {
      existingLines = [];
    }
  }
  const existingSet = new Set(existingLines.map((l) => l.trim()));
  const missing = requiredLines.filter((l) => !existingSet.has(l));
  if (!fs.existsSync(ignorePath)) {
    fs.writeFileSync(ignorePath, `${requiredLines.join('\n')}\n`, 'utf8');
  } else if (missing.length > 0) {
    const base = existingLines.join('\n').replace(/\s*$/, '');
    fs.writeFileSync(ignorePath, `${base}\n\n# AGY Pilot safety ignores\n${missing.join('\n')}\n`, 'utf8');
  }

  let initRes = runGit(['init', '-b', 'main'], targetDir);
  if (!initRes.ok) {
    initRes = runGit(['init'], targetDir);
  }
  if (!initRes.ok) {
    return { initialized: false, reason: `git_init_failed: ${initRes.stderr}` };
  }

  const addRes = runGit(['add', '--', '.gitignore'], targetDir);
  if (!addRes.ok) {
    return { initialized: false, reason: `git_add_failed: ${addRes.stderr}` };
  }

  const commitRes = runGit(
    [
      '-c', 'user.name=AGY Pilot',
      '-c', 'user.email=pilot@local',
      'commit',
      '--no-gpg-sign',
      '-m', 'chore(agy-pilot): initialize project baseline',
    ],
    targetDir,
  );
  if (!commitRes.ok) {
    return { initialized: false, reason: `git_commit_failed: ${commitRes.stderr}` };
  }

  let realRoot = targetDir;
  try {
    realRoot = fs.realpathSync.native(targetDir);
  } catch {
    // keep targetDir
  }
  const postInfo = inspectRepo(realRoot);
  return {
    initialized: true,
    repoRoot: realRoot,
    branch: postInfo.branch || 'main',
    headCommit: postInfo.headCommit || null,
  };
}

/** Ephemeral verification/screenshot directories that auto-checkpoint commits must NEVER sweep into Git. */
export const CHECKPOINT_EPHEMERAL_DIR_RE = /(?:^|\/)(?:reviews|test-results|playwright-report|\.playwright|review-artifacts|tmp-reviews)\//i;

/** Transient execution/gate log & marker files skipped from auto-checkpoint commits unless explicitly owned by exact path. */
export const CHECKPOINT_TEMP_LOG_RE = /(?:^|\/)(?:\.started|\.done|.*\.log|.*\.out|.*\.pid|.*\.tmp)$/i;

/** Binary/media artifact extensions skipped from auto-checkpoint commits unless explicitly owned outside ephemeral dirs. */
export const CHECKPOINT_BINARY_MEDIA_RE = /\.(?:png|jpe?g|webp|gif|bmp|ico|tiff?|mp4|mov|avi|webm|mkv|wav|mp3|ogg|pdf|zip|tar|gz|tgz|7z|rar|apk|aab|ipa|glb|gltf|fbx|obj|psd|bin|wasm|sqlite|db)$/i;

export const DEFAULT_CHECKPOINT_MAX_BINARY_BYTES = 256 * 1024;
export const DEFAULT_CHECKPOINT_MAX_OWNED_BINARY_BYTES = 5 * 1024 * 1024;

function isExactOwnedPath(relPath, ownedFiles) {
  const p = normRelPosix(relPath);
  if (!p || !Array.isArray(ownedFiles) || ownedFiles.length === 0) return false;
  return ownedFiles.some((raw) => normRelPosix(String(raw || '')) === p);
}

function isSpecificOwnedAssetMatch(relPath, ownedFiles) {
  const p = normRelPosix(relPath);
  if (!p || !Array.isArray(ownedFiles) || ownedFiles.length === 0) return false;
  if (CHECKPOINT_EPHEMERAL_DIR_RE.test(p)) return false;
  for (const raw of ownedFiles) {
    const o = normRelPosix(String(raw || ''));
    if (!o || o === '*' || o === '**') continue;
    if (p === o) return true;
    if (o.includes('*')) {
      const prefix = o.split('*')[0].replace(/\/+$/, '');
      if (prefix && (p === prefix || p.startsWith(`${prefix}/`))) return true;
    } else if (p.startsWith(`${o}/`)) {
      return true;
    }
  }
  return false;
}

function fileLooksBinaryOnDisk(absPath) {
  let fd = null;
  try {
    fd = fs.openSync(absPath, 'r');
    const buf = Buffer.alloc(4096);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).includes(0);
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Classify whether a candidate working-tree path is safe to include in an
 * automated `agy_wave_checkpoint` Git commit.
 *
 * - Always rejects sensitive files (`SENSITIVE_NAME_RE`).
 * - Always rejects ephemeral review/screenshot directories (`reviews/`, `test-results/`, etc.).
 * - Rejects transient logs (`*.log`, `*.out`, `.started`, `*.tmp`) unless explicitly named in `ownedFiles`.
 * - Rejects binary/media files (`*.png`, `*.jpg`, `*.mp4`, etc.) and oversized binary files unless
 *   explicitly matched by `ownedFiles` outside ephemeral directories and within size bounds.
 */
export function classifyCheckpointCommitCandidate(
  relPath,
  {
    root = '',
    ownedFiles = [],
    maxBinaryBytes = DEFAULT_CHECKPOINT_MAX_BINARY_BYTES,
    maxOwnedBinaryBytes = DEFAULT_CHECKPOINT_MAX_OWNED_BINARY_BYTES,
  } = {},
) {
  const p = normRelPosix(relPath);
  if (!p) return { allow: false, category: 'artifact', reason: 'empty_path' };
  if (SENSITIVE_NAME_RE.test(p)) {
    return { allow: false, category: 'sensitive', reason: 'sensitive_filename' };
  }
  if (CHECKPOINT_EPHEMERAL_DIR_RE.test(p)) {
    return { allow: false, category: 'artifact', reason: 'ephemeral_review_dir' };
  }
  if (CHECKPOINT_TEMP_LOG_RE.test(p) && !isExactOwnedPath(p, ownedFiles)) {
    return { allow: false, category: 'artifact', reason: 'temp_log_file' };
  }

  const isBinaryExt = CHECKPOINT_BINARY_MEDIA_RE.test(p);
  let size = 0;
  let existsOnDisk = false;
  let absPath = '';
  if (root) {
    absPath = path.join(root, p);
    try {
      const st = fs.lstatSync(absPath);
      if (st.isFile()) {
        existsOnDisk = true;
        size = st.size;
      }
    } catch {
      existsOnDisk = false;
    }
  }

  const isOversizedBinary =
    existsOnDisk &&
    size > maxBinaryBytes &&
    (isBinaryExt || fileLooksBinaryOnDisk(absPath));

  if (isBinaryExt || isOversizedBinary) {
    const ownedOk = isSpecificOwnedAssetMatch(p, ownedFiles) && (!existsOnDisk || size <= maxOwnedBinaryBytes);
    if (!ownedOk) {
      return {
        allow: false,
        category: 'artifact',
        reason: isBinaryExt ? 'unowned_or_oversized_binary_media' : 'oversized_binary_file',
      };
    }
  }

  return { allow: true, category: 'allow', reason: 'ok' };
}

/**
 * Collect the exact union of wave changes across BOTH manual Git commits
 * (`<prevRef>..HEAD`) AND uncommitted/untracked working-tree deltas
 * (`<prevTreeSha>..<curTreeSha>` or working tree vs HEAD).
 *
 * Ensures D0 early manual `git commit` calls can NEVER bypass `owned_files`
 * boundary checking, while avoiding double-reporting untouched previously
 * skipped untracked artifacts across subsequent waves.
 *
 * @param {string} workDir
 * @param {{
 *   prevTreeSha?: string | null,
 *   prevCommitSha?: string | null,
 *   baseCommit?: string | null,
 *   ownedFiles?: string[],
 *   maxDiffChars?: number,
 * }} [opts]
 */
export function collectWaveDeltaUnion(
  workDir,
  {
    prevTreeSha = null,
    prevCommitSha = null,
    baseCommit = null,
    ownedFiles = [],
    maxDiffChars = 45000,
  } = {},
) {
  const headRefs = inspectGitHeadRefs(workDir);
  if (!headRefs.isGit || !headRefs.repoRoot) {
    const diffInfo = collectWorktreeDiff(workDir, baseCommit, { ownedFiles, maxDiffChars });
    return {
      diffInfo,
      curTree: { ok: false, treeSha: null, error: 'not_a_git_repo' },
      headRefs,
      committedChangedFiles: [],
      headAdvanced: false,
      usedDelta: false,
    };
  }

  const root = headRefs.repoRoot;
  const curTree = captureGitWorktreeTreeSha(root);

  // 1. Committed range diff: catches ALL changes committed manually by D0 before checkpoint
  const prevHeadRef = prevCommitSha || baseCommit || null;
  const headAdvanced = Boolean(prevHeadRef && headRefs.headCommitSha && prevHeadRef !== headRefs.headCommitSha);
  const committedChangedFiles = [];
  if (headAdvanced) {
    const commitDiffRes = runGit(['diff', '--name-only', prevHeadRef, headRefs.headCommitSha], root, 16 * 1024 * 1024);
    if (commitDiffRes.ok && commitDiffRes.stdout) {
      for (const line of commitDiffRes.stdout.split(/\r?\n/)) {
        const clean = normRelPosix(line);
        if (clean) committedChangedFiles.push(clean);
      }
    }
  } else if (!prevHeadRef && prevTreeSha && headRefs.headCommitSha) {
    // Fallback when only prevTreeSha is recorded: inspect files added/modified/copied/renamed into HEAD
    const treeToHead = runGit(
      ['diff', '--name-only', '--diff-filter=AMCR', prevTreeSha, headRefs.headCommitSha],
      root,
      16 * 1024 * 1024,
    );
    if (treeToHead.ok && treeToHead.stdout) {
      for (const line of treeToHead.stdout.split(/\r?\n/)) {
        const clean = normRelPosix(line);
        if (clean) committedChangedFiles.push(clean);
      }
    }
  }

  // 2. Working-tree delta diff (prevTreeSha -> curTreeSha, or fallback to base ref vs working tree)
  let diffInfo;
  let usedDelta = false;
  if (curTree.ok && curTree.treeSha && prevTreeSha) {
    diffInfo = collectGitTreeDeltaDiff(root, prevTreeSha, curTree.treeSha, {
      ownedFiles,
      maxDiffChars,
    });
    usedDelta = diffInfo.status === 'ok';
  } else {
    diffInfo = collectWorktreeDiff(root, prevHeadRef, {
      ownedFiles,
      maxDiffChars,
    });
    usedDelta = Boolean(prevHeadRef) && diffInfo.status === 'ok';
  }

  // 3. Union committed files into diffInfo.changedFiles and diffInfo.manifest.files
  const existingChanged = Array.isArray(diffInfo?.changedFiles) ? diffInfo.changedFiles.map(normRelPosix).filter(Boolean) : [];
  const unionSet = new Set([...existingChanged, ...committedChangedFiles]);
  const unionChanged = [...unionSet].sort();

  const existingManifestFiles = Array.isArray(diffInfo?.manifest?.files) ? [...diffInfo.manifest.files] : [];
  const manifestPathSet = new Set(existingManifestFiles.map((f) => normRelPosix(f?.path || '')).filter(Boolean));
  for (const rel of committedChangedFiles) {
    if (!manifestPathSet.has(rel)) {
      manifestPathSet.add(rel);
      existingManifestFiles.push({
        path: rel,
        tier: classifyFileTier(rel, ownedFiles),
        changeType: 'committed',
        diffChars: 0,
        inlineStatus: 'committed_union',
      });
    }
  }

  const mergedDiffInfo = {
    ...diffInfo,
    changedFiles: unionChanged,
    committedChangedFiles: [...new Set(committedChangedFiles)].sort(),
    headAdvanced,
    manifest: {
      ...(diffInfo?.manifest || {}),
      files: existingManifestFiles,
    },
  };

  return {
    diffInfo: mergedDiffInfo,
    curTree,
    headRefs,
    committedChangedFiles: mergedDiffInfo.committedChangedFiles,
    headAdvanced,
    usedDelta: usedDelta || headAdvanced,
  };
}

/**
 * Commit a wave checkpoint in an isolated Git repository/worktree.
 * Never stages sensitive files, ephemeral review/screenshot dirs (`reviews/`),
 * transient logs (`*.log`, `*.out`, `.started`), or unowned/oversized binaries
 * (PNG/JPG/etc.); unstages any pre-staged disallowed file; uses zero-config
 * Git identity; and NEVER passes `--no-verify`.
 *
 * @param {{
 *   repoRoot: string,
 *   wave: number,
 *   summary?: string,
 *   runId?: string,
 *   ownedFiles?: string[],
 *   prevCommitSha?: string | null,
 *   maxBinaryBytes?: number,
 * }} opts
 */
export function commitWaveCheckpoint({
  repoRoot,
  wave,
  summary = '',
  runId = '',
  ownedFiles = [],
  prevCommitSha = null,
  maxBinaryBytes = DEFAULT_CHECKPOINT_MAX_BINARY_BYTES,
} = {}) {
  const info = inspectRepo(repoRoot);
  if (!info.isGit || !info.repoRoot) {
    return {
      committed: false,
      reason: 'not_a_git_repo',
      commitSha: null,
      headAdvanced: false,
      skippedSensitiveFiles: [],
      skippedArtifactFiles: [],
      filesCommitted: 0,
    };
  }
  const root = info.repoRoot;
  const skippedSensitiveSet = new Set();
  const skippedArtifactSet = new Set();
  const headAdvanced = Boolean(prevCommitSha && info.headCommit && info.headCommit !== prevCommitSha);

  // Check if any sensitive or disallowed artifact files are already staged and unstage them cleanly
  const cachedRes = runGit(['diff', '--cached', '--name-only', '-z'], root, 16 * 1024 * 1024);
  if (cachedRes.ok && cachedRes.stdout) {
    const stagedList = cachedRes.stdout.split('\0').filter(Boolean);
    for (const raw of stagedList) {
      const rel = raw.replace(/\\/g, '/');
      const verdict = classifyCheckpointCommitCandidate(rel, { root, ownedFiles, maxBinaryBytes });
      if (!verdict.allow) {
        if (verdict.category === 'sensitive') skippedSensitiveSet.add(rel);
        else skippedArtifactSet.add(rel);
        if (info.headCommit) {
          runGit(['reset', '-q', 'HEAD', '--', rel], root);
        } else {
          runGit(['rm', '--cached', '-q', '--', rel], root);
        }
      }
    }
  }

  // Gather modified, deleted, and untracked non-ignored files
  const lsRes = runGit(['ls-files', '--modified', '--deleted', '--others', '--exclude-standard', '-z'], root, 32 * 1024 * 1024);
  if (!lsRes.ok) {
    return {
      committed: false,
      reason: 'ls_files_failed',
      error: lsRes.stderr,
      commitSha: info.headCommit || null,
      headAdvanced,
      skippedSensitiveFiles: [...skippedSensitiveSet],
      skippedArtifactFiles: [...skippedArtifactSet],
      filesCommitted: 0,
    };
  }

  const safePaths = [];
  for (const raw of lsRes.stdout.split('\0').filter(Boolean)) {
    const rel = raw.replace(/\\/g, '/');
    const verdict = classifyCheckpointCommitCandidate(rel, { root, ownedFiles, maxBinaryBytes });
    if (!verdict.allow) {
      if (verdict.category === 'sensitive') skippedSensitiveSet.add(rel);
      else skippedArtifactSet.add(rel);
      continue;
    }
    safePaths.push(rel);
  }

  if (safePaths.length > 0) {
    const addRes = runGitWithInput(
      ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'],
      root,
      `${safePaths.join('\0')}\0`,
    );
    if (!addRes.ok) {
      return {
        committed: false,
        reason: 'stage_failed',
        error: addRes.stderr,
        commitSha: info.headCommit || null,
        headAdvanced,
        skippedSensitiveFiles: [...skippedSensitiveSet],
        skippedArtifactFiles: [...skippedArtifactSet],
        filesCommitted: 0,
      };
    }
  }

  // Check exact staged files count
  const finalCached = runGit(['diff', '--cached', '--name-only', '-z'], root, 16 * 1024 * 1024);
  const stagedFinal = finalCached.ok && finalCached.stdout
    ? finalCached.stdout.split('\0').filter(Boolean)
    : [];
  if (stagedFinal.length === 0) {
    const reason = headAdvanced
      ? 'already_committed_by_head'
      : skippedArtifactSet.size > 0
        ? 'only_skipped_artifacts'
        : 'no_changes';
    return {
      committed: false,
      reason,
      commitSha: info.headCommit || null,
      headAdvanced,
      skippedSensitiveFiles: [...skippedSensitiveSet],
      skippedArtifactFiles: [...skippedArtifactSet],
      filesCommitted: 0,
    };
  }

  const cleanSummary = String(summary || '').replace(/\s+/g, ' ').trim().slice(0, 72);
  const tag = runId ? ` [${runId}]` : '';
  const msg = `chore(agy-pilot): wave ${wave} checkpoint${tag}${cleanSummary ? ` - ${cleanSummary}` : ''}`;

  const commitRes = runGit(
    [
      '-c', 'user.name=AGY Pilot',
      '-c', 'user.email=pilot@local',
      'commit',
      '--no-gpg-sign',
      '-m', msg,
    ],
    root,
  );
  if (!commitRes.ok) {
    return {
      committed: false,
      reason: 'commit_failed',
      error: commitRes.stderr,
      commitSha: info.headCommit || null,
      headAdvanced,
      skippedSensitiveFiles: [...skippedSensitiveSet],
      skippedArtifactFiles: [...skippedArtifactSet],
      filesCommitted: 0,
    };
  }

  const headRes = runGit(['rev-parse', 'HEAD'], root);
  return {
    committed: true,
    commitSha: headRes.ok && headRes.stdout ? headRes.stdout.trim() : null,
    headAdvanced: true,
    skippedSensitiveFiles: [...skippedSensitiveSet],
    skippedArtifactFiles: [...skippedArtifactSet],
    filesCommitted: stagedFinal.length,
  };
}
