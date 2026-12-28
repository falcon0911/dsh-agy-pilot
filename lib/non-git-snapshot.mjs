/**
 * Manifest-first lightweight baseline & diff helper for non-Git directories.
 *
 * Budget-guarded, zero-copy-by-default (only small text pre-images within hard
 * byte caps), excludes symlinks/excluded dirs/sensitive filenames, and degrades
 * honestly to `manifest_only` / `coverage: 'partial'` when caps are hit.
 *
 * @module dsh-agy-pilot/lib/non-git-snapshot
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { LOW_PRIORITY_NOISE_RE, SENSITIVE_NAME_RE } from './git-worktree.mjs';

export const DEFAULT_SNAPSHOT_BUDGET = Object.freeze({
  maxFiles: 5000,
  maxDepth: 8,
  maxTimeMs: 3000,
  preImageMaxFileBytes: 64 * 1024,
  preImageMaxTotalBytes: 4 * 1024 * 1024,
  diskCapBytes: 50 * 1024 * 1024,
});

export const EXCLUDED_DIR_NAMES = new Set([
  '.git',
  'node_modules',
  '.pnpm-store',
  'dist',
  'build',
  '.next',
  '.nuxt',
  'out',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  'vendor',
  '.cache',
  'Pods',
  'DerivedData',
]);

export const NEVER_PREIMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|bmp|ico|mp4|mov|avi|mkv|zip|tar|tgz|gz|bz2|xz|7z|rar|pdf|parquet|gguf|safetensors|bin|so|dylib|dll|exe|sqlite|db|woff2?|ttf|otf)$/i;

function writeFile0600(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Best-effort
  }
}

function writeJson0600(filePath, data) {
  writeFile0600(filePath, `${JSON.stringify(data, null, 2)}\n`);
}

function normalizeBudget(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const pick = (k, min = 0) => {
    const v = Number(src[k]);
    return Number.isFinite(v) && v >= min ? Math.round(v) : DEFAULT_SNAPSHOT_BUDGET[k];
  };
  return {
    maxFiles: pick('maxFiles', 1),
    maxDepth: pick('maxDepth', 1),
    maxTimeMs: pick('maxTimeMs', 50),
    preImageMaxFileBytes: pick('preImageMaxFileBytes', 0),
    preImageMaxTotalBytes: pick('preImageMaxTotalBytes', 0),
    diskCapBytes: pick('diskCapBytes', 0),
  };
}

function normRelPosix(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = path.posix.normalize(raw.replace(/\\/g, '/').trim()).replace(/^\.\//, '').replace(/\/+$/, '');
  return cleaned === '.' ? '' : cleaned;
}

function relMatchesOwned(relPath, ownedFiles) {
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

function classifyTier(relPath, ownedFiles) {
  const p = normRelPosix(relPath);
  if (relMatchesOwned(p, ownedFiles)) return 0;
  if (/(?:^|\/)(?:auth|security|permission|route|policy|host-core|agy-runner|worktree|gateway)/i.test(p)) return 0;
  if (LOW_PRIORITY_NOISE_RE.test(p)) return 3;
  if (/(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[^/]+$/i.test(p)) return 2;
  if (/\.(?:md|txt|rst)$/i.test(p)) return 3;
  return 1;
}

function dirSizeBytes(dirPath) {
  let total = 0;
  try {
    for (const ent of fs.readdirSync(dirPath, { withFileTypes: true })) {
      const p = path.join(dirPath, ent.name);
      if (ent.isDirectory()) total += dirSizeBytes(p);
      else if (ent.isFile()) {
        try {
          total += fs.statSync(p).size;
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
  return total;
}

/**
 * Prune oldest non-active run snapshot directories when total disk usage exceeds cap.
 */
export function pruneOldSnapshots(snapshotsRoot, maxTotalBytes, activeRunIds = new Set()) {
  if (!fs.existsSync(snapshotsRoot)) return { removed: [] };
  let dirs;
  try {
    dirs = fs.readdirSync(snapshotsRoot, { withFileTypes: true }).filter((e) => e.isDirectory());
  } catch {
    return { removed: [] };
  }
  const stats = dirs.map((d) => {
    const full = path.join(snapshotsRoot, d.name);
    let mtimeMs = 0;
    try {
      mtimeMs = fs.statSync(full).mtimeMs;
    } catch {
      // ignore
    }
    return { name: d.name, full, mtimeMs, bytes: dirSizeBytes(full) };
  });
  let total = stats.reduce((acc, s) => acc + s.bytes, 0);
  stats.sort((a, b) => a.mtimeMs - b.mtimeMs);
  const removed = [];
  for (const s of stats) {
    if (total <= maxTotalBytes) break;
    if (activeRunIds.has(s.name)) continue;
    try {
      fs.rmSync(s.full, { recursive: true, force: true });
      total -= s.bytes;
      removed.push(s.name);
    } catch {
      // ignore
    }
  }
  return { removed, totalBytes: Math.max(0, total) };
}

function readTextSafe(absPath, maxBytes) {
  try {
    const st = fs.lstatSync(absPath);
    if (!st.isFile() || st.size > maxBytes) return null;
    const buf = fs.readFileSync(absPath);
    if (buf.includes(0)) return null;
    return buf.toString('utf8');
  } catch {
    return null;
  }
}

/**
 * Phase A priority paths + Phase B budgeted BFS scan.
 * Optionally captures small text pre-images when preImageDir is provided.
 */
function scanTree({ workDir, budget, priorityPaths = [], preImageDir = null }) {
  const root = path.resolve(workDir);
  const startedAt = Date.now();
  const entries = {};
  const visited = new Set();
  const partialReasons = new Set();
  let scannedFiles = 0;
  let skippedSensitive = 0;
  let skippedExcludedDirs = 0;
  let skippedSymlinks = 0;
  let preImageFiles = 0;
  let preImageBytes = 0;

  const maybeSavePreImage = (rel, abs, st) => {
    if (!preImageDir) return '';
    if (st.size > budget.preImageMaxFileBytes) return '';
    if (NEVER_PREIMAGE_EXT_RE.test(rel)) return '';
    if (preImageBytes + st.size > budget.preImageMaxTotalBytes) return '';
    const text = readTextSafe(abs, budget.preImageMaxFileBytes);
    if (text === null) return '';
    const contentBytes = Buffer.byteLength(text, 'utf8');
    if (preImageBytes + contentBytes > budget.preImageMaxTotalBytes) return '';
    const hash = crypto.createHash('sha1').update(rel).digest('hex').slice(0, 12);
    const preFileName = `${hash}.txt`;
    const prePath = path.join(preImageDir, preFileName);
    writeFile0600(prePath, text);
    preImageFiles += 1;
    preImageBytes += contentBytes;
    return `pre/${preFileName}`;
  };

  const recordFile = (rel, abs, st) => {
    if (visited.has(rel)) return;
    if (scannedFiles >= budget.maxFiles) {
      partialReasons.add('file_limit');
      return;
    }
    if (SENSITIVE_NAME_RE.test(rel)) {
      skippedSensitive += 1;
      return;
    }
    visited.add(rel);
    scannedFiles += 1;
    const preImage = maybeSavePreImage(rel, abs, st);
    entries[rel] = preImage
      ? { size: st.size, mtimeMs: Math.round(st.mtimeMs), preImage }
      : { size: st.size, mtimeMs: Math.round(st.mtimeMs) };
  };

  const walkDir = (absDir, relDir, depth) => {
    if (Date.now() - startedAt >= budget.maxTimeMs) {
      partialReasons.add('time_limit');
      return;
    }
    if (depth > budget.maxDepth) {
      partialReasons.add('depth_limit');
      return;
    }
    let dirents;
    try {
      dirents = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    dirents.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of dirents) {
      if (scannedFiles >= budget.maxFiles) {
        partialReasons.add('file_limit');
        return;
      }
      if (Date.now() - startedAt >= budget.maxTimeMs) {
        partialReasons.add('time_limit');
        return;
      }
      const abs = path.join(absDir, ent.name);
      const rel = relDir ? `${relDir}/${ent.name}` : ent.name;
      if (ent.isSymbolicLink()) {
        skippedSymlinks += 1;
        continue;
      }
      if (ent.isDirectory()) {
        if (EXCLUDED_DIR_NAMES.has(ent.name)) {
          skippedExcludedDirs += 1;
          continue;
        }
        walkDir(abs, rel, depth + 1);
        continue;
      }
      if (!ent.isFile()) continue;
      let st;
      try {
        st = fs.lstatSync(abs);
        if (!st.isFile() || st.isSymbolicLink()) continue;
      } catch {
        continue;
      }
      recordFile(rel, abs, st);
    }
  };

  // Phase A: priority paths first (owned_files / read_only_files)
  if (Array.isArray(priorityPaths) && priorityPaths.length > 0) {
    for (const raw of priorityPaths) {
      const cleaned = normRelPosix(String(raw || ''));
      if (!cleaned || cleaned.startsWith('..') || path.isAbsolute(cleaned)) continue;
      const abs = path.resolve(root, cleaned);
      if (abs !== root && !abs.startsWith(`${root}${path.sep}`)) continue;
      try {
        const st = fs.lstatSync(abs);
        if (st.isSymbolicLink()) {
          skippedSymlinks += 1;
          continue;
        }
        if (st.isFile()) {
          recordFile(cleaned, abs, st);
        } else if (st.isDirectory()) {
          const baseName = path.basename(abs);
          if (!EXCLUDED_DIR_NAMES.has(baseName)) {
            walkDir(abs, cleaned, 1);
          }
        }
      } catch {
        // Non-existent target in owned_files; skip
      }
    }
  }

  // Phase B: BFS scan of remaining workDir
  if (!partialReasons.has('file_limit') && !partialReasons.has('time_limit')) {
    walkDir(root, '', 0);
  }

  const elapsedMs = Date.now() - startedAt;
  const hasPre = preImageFiles > 0 && !partialReasons.has('file_limit') && !partialReasons.has('time_limit');
  const mode = preImageFiles > 0 ? (hasPre ? 'manifest_with_preimage' : 'manifest_only') : 'manifest_only';
  const coverage = partialReasons.size === 0 ? 'complete' : 'partial';

  return {
    entries,
    mode,
    coverage,
    partialReasons: [...partialReasons],
    stats: {
      scannedFiles,
      skippedSensitive,
      skippedExcludedDirs,
      skippedSymlinks,
      preImageFiles,
      preImageBytes,
      elapsedMs,
    },
  };
}

/**
 * Capture manifest-first baseline for a non-Git directory.
 */
export function captureNonGitBaseline({ workDir, runId, stateDir, priorityPaths = [], budget = {} }) {
  const resolvedWorkDir = path.resolve(workDir || process.cwd());
  const snapRoot = path.join(stateDir || path.join(process.env.DSH_HOME || path.join(process.env.HOME || '', '.dsh'), 'agy-pilot'), 'snapshots');
  const runSnapDir = path.join(snapRoot, runId || `snap-${Date.now()}`);
  const preDir = path.join(runSnapDir, 'pre');
  const normBudget = normalizeBudget(budget);
  fs.mkdirSync(runSnapDir, { recursive: true, mode: 0o700 });

  const scan = scanTree({
    workDir: resolvedWorkDir,
    budget: normBudget,
    priorityPaths,
    preImageDir: preDir,
  });

  const baselinePath = path.join(runSnapDir, 'baseline.json');
  const baseline = {
    version: 1,
    runId: runId || path.basename(runSnapDir),
    workDir: resolvedWorkDir,
    capturedAt: new Date().toISOString(),
    mode: scan.mode,
    coverage: scan.coverage,
    partialReasons: scan.partialReasons,
    stats: scan.stats,
    entries: scan.entries,
  };
  writeJson0600(baselinePath, baseline);

  try {
    pruneOldSnapshots(snapRoot, normBudget.diskCapBytes, new Set([baseline.runId]));
  } catch {
    // Non-fatal
  }

  return {
    baselinePath,
    workDir: resolvedWorkDir,
    capturedAt: baseline.capturedAt,
    mode: baseline.mode,
    coverage: baseline.coverage,
    partialReasons: baseline.partialReasons,
    stats: baseline.stats,
  };
}

function buildSimpleLineDiff(rel, oldText, newText) {
  const oldLines = String(oldText || '').split('\n');
  const newLines = String(newText || '').split('\n');
  const out = [`--- a/${rel}`, `+++ b/${rel}`];
  const maxLen = Math.max(oldLines.length, newLines.length);
  const prefix = [];
  while (prefix.length < oldLines.length && prefix.length < newLines.length && oldLines[prefix.length] === newLines[prefix.length]) {
    prefix.push(oldLines[prefix.length]);
  }
  let suffixLen = 0;
  while (
    suffixLen < oldLines.length - prefix.length &&
    suffixLen < newLines.length - prefix.length &&
    oldLines[oldLines.length - 1 - suffixLen] === newLines[newLines.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }
  const oldMid = oldLines.slice(prefix.length, oldLines.length - suffixLen);
  const newMid = newLines.slice(prefix.length, newLines.length - suffixLen);
  out.push(`@@ -${prefix.length + 1},${oldMid.length} +${prefix.length + 1},${newMid.length} @@`);
  for (const l of oldMid) out.push(`-${l}`);
  for (const l of newMid) out.push(`+${l}`);
  if (maxLen === 0) out.push('(empty)');
  return `${out.join('\n')}\n`;
}

/**
 * Compare current non-Git directory against a previously captured manifest baseline.
 */
export function diffNonGitBaseline({
  workDir,
  baseline,
  maxDiffChars = 45000,
  maxPerFileChars,
  ownedFiles = [],
  artifactDir = null,
  auditRound = 1,
  budget = {},
}) {
  const resolvedWorkDir = path.resolve(workDir || process.cwd());
  let loadedBaseline = baseline;
  if (loadedBaseline && typeof loadedBaseline === 'object' && !loadedBaseline.entries && typeof loadedBaseline.baselinePath === 'string') {
    try {
      loadedBaseline = JSON.parse(fs.readFileSync(loadedBaseline.baselinePath, 'utf8'));
    } catch {
      loadedBaseline = null;
    }
  }
  if (!loadedBaseline || typeof loadedBaseline !== 'object' || !loadedBaseline.entries) {
    return {
      isGit: false,
      source: 'non_git_snapshot',
      status: 'partial_snapshot',
      statusShort: '',
      diffStat: '',
      changedFiles: [],
      diffText: '(Non-git directory: no baseline snapshot available; inspect files directly with read_file.)',
      truncated: false,
      manifest: { source: 'non_git_snapshot', status: 'partial_snapshot', coverage: 'none', files: [] },
      artifactDiffPath: '',
      artifactManifestPath: '',
    };
  }

  const normBudget = normalizeBudget(budget);
  const currentScan = scanTree({ workDir: resolvedWorkDir, budget: normBudget, priorityPaths: [], preImageDir: null });
  const oldEntries = loadedBaseline.entries || {};
  const curEntries = currentScan.entries || {};
  const basePreDir = loadedBaseline.baselinePath
    ? path.dirname(loadedBaseline.baselinePath)
    : (baseline?.baselinePath ? path.dirname(baseline.baselinePath) : '');

  const changedPaths = [];
  for (const [rel, cur] of Object.entries(curEntries)) {
    const prev = oldEntries[rel];
    if (!prev) changedPaths.push({ path: rel, changeType: 'added', prev: null, cur });
    else if (prev.size !== cur.size || prev.mtimeMs !== cur.mtimeMs) changedPaths.push({ path: rel, changeType: 'modified', prev, cur });
  }
  for (const [rel, prev] of Object.entries(oldEntries)) {
    if (!curEntries[rel]) changedPaths.push({ path: rel, changeType: 'deleted', prev, cur: null });
  }

  const maxPerFile = Number.isFinite(maxPerFileChars) && maxPerFileChars > 0
    ? Math.round(maxPerFileChars)
    : Math.min(8000, Math.max(1500, Math.floor(maxDiffChars / 4)));
  const round = Number.isFinite(auditRound) && auditRound > 0 ? Math.round(auditRound) : 1;

  const records = changedPaths.map((ch) => {
    const tier = classifyTier(ch.path, ownedFiles);
    const sensitive = SENSITIVE_NAME_RE.test(ch.path);
    if (sensitive) {
      return {
        ...ch,
        tier,
        sensitive: true,
        diffChars: 60,
        inlineStatus: 'sensitive_skipped',
        block: `--- a/${ch.path}\n+++ b/${ch.path}\n[skipped sensitive filename]\n`,
      };
    }
    let block;
    let inlineStatus = 'full';
    if (ch.changeType === 'added') {
      const curAbs = path.join(resolvedWorkDir, ch.path);
      const curText = readTextSafe(curAbs, 200_000);
      if (curText !== null) {
        block = buildSimpleLineDiff(ch.path, '', curText);
      } else {
        block = `--- /dev/null\n+++ b/${ch.path}\n[new non-text or large file size=${ch.cur.size}; inspect with read_file]\n`;
        inlineStatus = 'manifest_only';
      }
    } else if (ch.changeType === 'deleted') {
      const prePath = ch.prev?.preImage && basePreDir ? path.join(basePreDir, ch.prev.preImage) : '';
      const oldText = prePath ? readTextSafe(prePath, 200_000) : null;
      if (oldText !== null) {
        block = buildSimpleLineDiff(ch.path, oldText, '');
      } else {
        block = `--- a/${ch.path}\n+++ /dev/null\n[deleted file; no pre-image available]\n`;
        inlineStatus = 'manifest_only';
      }
    } else {
      const prePath = ch.prev?.preImage && basePreDir ? path.join(basePreDir, ch.prev.preImage) : '';
      const oldText = prePath ? readTextSafe(prePath, 200_000) : null;
      const curText = readTextSafe(path.join(resolvedWorkDir, ch.path), 200_000);
      if (oldText !== null && curText !== null) {
        block = buildSimpleLineDiff(ch.path, oldText, curText);
      } else {
        const reason = !ch.prev?.preImage ? 'no pre-image (manifest_only baseline)' : 'binary/large file';
        block = `--- a/${ch.path}\n+++ b/${ch.path}\n[changed: ${reason}; size ${ch.prev.size}->${ch.cur.size}; inspect current file with read_file]\n`;
        inlineStatus = 'manifest_only';
      }
    }
    return { ...ch, tier, sensitive: false, diffChars: block.length, inlineStatus, block };
  });

  records.sort((a, b) => a.tier - b.tier || a.path.localeCompare(b.path));
  const fullRedacted = records.map((r) => r.block.trimEnd()).filter(Boolean).join('\n');
  const totalDiffChars = fullRedacted.length;

  const parts = [];
  let inlineChars = 0;
  let truncated = false;
  const manifestFiles = [];

  for (const rec of records) {
    let status = rec.inlineStatus;
    let inlineBlock = rec.block;
    if (!rec.sensitive && (status === 'full' || status === 'manifest_only')) {
      if (inlineBlock.length > maxPerFile) {
        status = 'per_file_truncated';
        truncated = true;
        inlineBlock = `${inlineBlock.slice(0, maxPerFile)}\n... [PER-FILE DIFF TRUNCATED at ${maxPerFile} chars]`;
      }
      if (inlineChars + inlineBlock.length > maxDiffChars) {
        status = 'omitted';
        truncated = true;
        inlineBlock = `--- a/${rec.path}\n+++ b/${rec.path}\n[OMITTED FROM INLINE AT ${maxDiffChars} CHAR BUDGET]`;
      } else {
        inlineChars += inlineBlock.length;
      }
    } else {
      inlineChars += inlineBlock.length;
    }
    parts.push(inlineBlock.trimEnd());
    manifestFiles.push({
      path: rec.path,
      tier: rec.tier,
      changeType: rec.changeType,
      diffChars: rec.diffChars,
      inlineStatus: status,
    });
  }

  let artifactDiffPath = '';
  let artifactManifestPath = '';
  if (artifactDir) {
    artifactDiffPath = path.join(artifactDir, `audit-r${round}.diff`);
    artifactManifestPath = path.join(artifactDir, `audit-r${round}-manifest.json`);
    writeFile0600(artifactDiffPath, `${fullRedacted}\n`);
  }

  const coverage = (loadedBaseline.coverage === 'partial' || currentScan.coverage === 'partial') ? 'partial' : 'complete';
  const partialReasons = [...new Set([...(loadedBaseline.partialReasons || []), ...(currentScan.partialReasons || [])])];
  const status = coverage === 'partial' ? 'partial_snapshot' : 'ok';
  let diffText = parts.join('\n').trim();
  if (truncated && artifactDiffPath) {
    diffText = `${diffText}\n\n... [INLINE DIFF TRUNCATED; full redacted diff saved at ${artifactDiffPath}. Use read_file on that artifact or inspect files directly.]`;
  }
  if (coverage === 'partial') {
    diffText = `${diffText}\n\n[NOTE: Non-git snapshot coverage is PARTIAL (${partialReasons.join(', ')}); inspect remaining files directly with read_file.]`;
  }

  const manifest = {
    source: 'non_git_snapshot',
    status,
    coverage,
    partialReasons,
    mode: loadedBaseline.mode || 'manifest_only',
    auditRound: round,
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
    isGit: false,
    source: 'non_git_snapshot',
    status,
    statusShort: '',
    diffStat: '',
    changedFiles: records.map((r) => `${r.changeType.slice(0, 1).toUpperCase()} ${r.path}`),
    diffText: diffText || '(No file changes detected against baseline snapshot.)',
    truncated,
    manifest,
    artifactDiffPath,
    artifactManifestPath,
  };
}

/**
 * Capture a non-destructive wave checkpoint snapshot for a non-Git directory
 * and compute the delta diff against the previous wave snapshot or baseline.
 */
export function captureNonGitWaveCheckpoint({
  workDir,
  runId,
  wave,
  stateDir,
  prevSnapshotPath = null,
  baselinePath = null,
  priorityPaths = [],
  budget = {},
}) {
  const resolvedWorkDir = path.resolve(workDir || process.cwd());
  const waveNum = Number.isInteger(wave) && wave >= 1 ? wave : 1;
  const effectiveRunId = runId || `snap-${Date.now()}`;
  const snapRoot = path.join(stateDir || path.join(process.env.DSH_HOME || path.join(process.env.HOME || '', '.dsh'), 'agy-pilot'), 'snapshots');
  const wavesDir = path.join(snapRoot, effectiveRunId, 'waves');
  const preDir = path.join(wavesDir, `wave-${waveNum}-pre`);
  const normBudget = normalizeBudget(budget);
  fs.mkdirSync(wavesDir, { recursive: true, mode: 0o700 });

  const scan = scanTree({
    workDir: resolvedWorkDir,
    budget: normBudget,
    priorityPaths,
    preImageDir: preDir,
  });

  const snapshotPath = path.join(wavesDir, `wave-${waveNum}.json`);
  const rollbackEligible = scan.coverage === 'complete' && scan.mode === 'manifest_with_preimage';
  const snapshot = {
    version: 1,
    runId: effectiveRunId,
    wave: waveNum,
    workDir: resolvedWorkDir,
    capturedAt: new Date().toISOString(),
    mode: scan.mode,
    coverage: scan.coverage,
    partialReasons: scan.partialReasons,
    rollbackEligible,
    stats: scan.stats,
    entries: scan.entries,
  };
  writeJson0600(snapshotPath, snapshot);

  const comparePath = prevSnapshotPath || baselinePath || null;
  let diffInfo = null;
  if (comparePath && fs.existsSync(comparePath)) {
    try {
      diffInfo = diffNonGitBaseline({
        workDir: resolvedWorkDir,
        baseline: { baselinePath: comparePath },
        budget,
      });
    } catch {
      diffInfo = null;
    }
  }

  try {
    pruneOldSnapshots(snapRoot, normBudget.diskCapBytes, new Set([effectiveRunId]));
  } catch {
    // Non-fatal
  }

  return {
    wave: waveNum,
    snapshotPath,
    mode: snapshot.mode,
    coverage: snapshot.coverage,
    partialReasons: snapshot.partialReasons,
    rollbackEligible,
    changedFiles: Array.isArray(diffInfo?.changedFiles) ? diffInfo.changedFiles : [],
    diffInfo,
    stats: snapshot.stats,
  };
}
