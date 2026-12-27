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

  const repoName = path.basename(info.repoRoot).replace(/[^a-zA-Z0-9._-]+/g, '-');
  const slug = slugify(taskTitle);
  const shortId = runId.split('-').pop() || Date.now().toString(36);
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
