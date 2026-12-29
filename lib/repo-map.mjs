/**
 * Lightweight budgeted Repo Map generator for pre-feeding /grill-me and planning.
 *
 * Zero external dependencies, read-only, never exposes sensitive filenames or
 * contents, never throws. Hard caps on time, depth, entries, and output chars.
 *
 * @module dsh-agy-pilot/lib/repo-map
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { SENSITIVE_NAME_RE } from './git-worktree.mjs';
import { EXCLUDED_DIR_NAMES } from './non-git-snapshot.mjs';

export const DEFAULT_REPO_MAP_BUDGET = Object.freeze({
  maxTimeMs: 400,
  maxDepth: 3,
  maxEntries: 120,
  maxChars: 4500,
});

function runGitSafe(args, cwd, timeoutMs = 1000) {
  try {
    return {
      ok: true,
      stdout: execFileSync('git', args, {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: timeoutMs,
        maxBuffer: 512 * 1024,
        windowsHide: true,
      }).trimEnd(),
      stderr: '',
    };
  } catch (err) {
    return { ok: false, stdout: '', stderr: String(err?.message || '') };
  }
}

function redactStatusLine(line, root = '') {
  const trimmed = String(line || '');
  if (!trimmed) return '';
  const pathPart = (trimmed.length > 3 ? trimmed.slice(3).trim() : trimmed).replace(/^"|"$/g, '');
  if (SENSITIVE_NAME_RE.test(pathPart)) return '';
  const firstSeg = pathPart.split('/')[0];
  if (EXCLUDED_DIR_NAMES.has(firstSeg)) return '';
  if (root) {
    try {
      const st = fs.lstatSync(path.join(root, pathPart));
      if (st.isSymbolicLink()) return '';
    } catch {
      // Deleted/moved entries remain visible
    }
  }
  return trimmed;
}

function readPackageSummary(root) {
  const pkgPath = path.join(root, 'package.json');
  if (!fs.existsSync(pkgPath)) return null;
  try {
    const raw = fs.readFileSync(pkgPath, 'utf8');
    if (raw.length > 512 * 1024) return null;
    const pkg = JSON.parse(raw);
    const scripts = pkg?.scripts && typeof pkg.scripts === 'object' ? Object.keys(pkg.scripts).slice(0, 12) : [];
    const deps = pkg?.dependencies && typeof pkg.dependencies === 'object' ? Object.keys(pkg.dependencies).slice(0, 15) : [];
    const parts = [];
    if (pkg?.name) parts.push(`name=${pkg.name}`);
    if (pkg?.version) parts.push(`version=${pkg.version}`);
    if (pkg?.type) parts.push(`type=${pkg.type}`);
    if (scripts.length > 0) parts.push(`scripts=[${scripts.join(', ')}]`);
    if (deps.length > 0) parts.push(`deps=[${deps.join(', ')}]`);
    return parts.join(' | ');
  } catch {
    return null;
  }
}

function readReadmeHeadings(root) {
  for (const name of ['README.md', 'readme.md']) {
    const abs = path.join(root, name);
    if (!fs.existsSync(abs)) continue;
    if (SENSITIVE_NAME_RE.test(name)) return [];
    try {
      const st = fs.lstatSync(abs);
      if (!st.isFile() || st.isSymbolicLink() || st.size > 256 * 1024) return [];
      const text = fs.readFileSync(abs, 'utf8');
      const headings = [];
      for (const line of text.split(/\r?\n/)) {
        if (/^#{1,3}\s+/.test(line)) {
          headings.push(line.trim().slice(0, 90));
          if (headings.length >= 6) break;
        }
      }
      return headings;
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Build a compact, budgeted read-only Repo Map string.
 *
 * @param {string} workDir
 * @param {{ maxTimeMs?: number, maxDepth?: number, maxEntries?: number, maxChars?: number }} [opts]
 * @returns {{ ok: boolean, text: string, stats: { elapsedMs: number, entries: number, truncated: boolean } }}
 */
export function buildRepoMap(workDir, opts = {}) {
  const startedAt = Date.now();
  const root = path.resolve(workDir || process.cwd());
  const maxTimeMs = Number.isFinite(opts.maxTimeMs) && opts.maxTimeMs > 0 ? Math.round(opts.maxTimeMs) : DEFAULT_REPO_MAP_BUDGET.maxTimeMs;
  const maxDepth = Number.isFinite(opts.maxDepth) && opts.maxDepth >= 0 ? Math.round(opts.maxDepth) : DEFAULT_REPO_MAP_BUDGET.maxDepth;
  const maxEntries = Number.isFinite(opts.maxEntries) && opts.maxEntries > 0 ? Math.round(opts.maxEntries) : DEFAULT_REPO_MAP_BUDGET.maxEntries;
  const maxChars = Number.isFinite(opts.maxChars) && opts.maxChars > 0 ? Math.round(opts.maxChars) : DEFAULT_REPO_MAP_BUDGET.maxChars;

  let truncated = false;
  let entryCount = 0;
  try {
    if (!fs.existsSync(root)) {
      return { ok: false, text: '', stats: { elapsedMs: Date.now() - startedAt, entries: 0, truncated: false } };
    }

    // 1. Workspace Tree
    const treeLines = [];
    const walk = (absDir, relDir, depth) => {
      if (Date.now() - startedAt >= maxTimeMs || entryCount >= maxEntries) {
        truncated = true;
        return;
      }
      if (depth > maxDepth) {
        truncated = true;
        return;
      }
      let ents;
      try {
        ents = fs.readdirSync(absDir, { withFileTypes: true });
      } catch {
        return;
      }
      ents.sort((a, b) => a.name.localeCompare(b.name));
      const indent = '  '.repeat(depth);
      for (const ent of ents) {
        if (Date.now() - startedAt >= maxTimeMs || entryCount >= maxEntries) {
          truncated = true;
          return;
        }
        if (ent.isSymbolicLink()) continue;
        if (ent.isDirectory()) {
          if (EXCLUDED_DIR_NAMES.has(ent.name)) continue;
          entryCount += 1;
          treeLines.push(`${indent}${ent.name}/`);
          walk(path.join(absDir, ent.name), relDir ? `${relDir}/${ent.name}` : ent.name, depth + 1);
        } else if (ent.isFile()) {
          const rel = relDir ? `${relDir}/${ent.name}` : ent.name;
          if (SENSITIVE_NAME_RE.test(rel)) continue;
          entryCount += 1;
          treeLines.push(`${indent}${ent.name}`);
        }
      }
    };
    walk(root, '', 0);

    // 2. Key Manifests
    const manifestLines = [];
    const pkgSummary = readPackageSummary(root);
    if (pkgSummary) {
      manifestLines.push(`package.json: ${pkgSummary}`);
    } else if (Date.now() - startedAt < maxTimeMs) {
      // Surface immediate child package.json manifests (e.g. web/package.json, app/package.json) to save planner discovery turns
      try {
        const topDirs = fs
          .readdirSync(root, { withFileTypes: true })
          .filter((e) => e.isDirectory() && !e.isSymbolicLink() && !EXCLUDED_DIR_NAMES.has(e.name))
          .sort((a, b) => a.name.localeCompare(b.name));
        let subPkgFound = 0;
        for (const dirEnt of topDirs) {
          if (subPkgFound >= 3 || Date.now() - startedAt >= maxTimeMs) break;
          const subSummary = readPackageSummary(path.join(root, dirEnt.name));
          if (subSummary) {
            manifestLines.push(`${dirEnt.name}/package.json: ${subSummary}`);
            subPkgFound += 1;
          }
        }
      } catch {
        // Non-fatal
      }
    }
    for (const marker of ['pyproject.toml', 'Cargo.toml', 'go.mod', 'Makefile', 'tsconfig.json']) {
      if (fs.existsSync(path.join(root, marker)) && !SENSITIVE_NAME_RE.test(marker)) {
        manifestLines.push(`present: ${marker}`);
      }
    }
    const headings = readReadmeHeadings(root);
    if (headings.length > 0) {
      manifestLines.push(`README headings: ${headings.join(' | ')}`);
    }

    // 3. Git Snapshot
    const gitLines = [];
    if (Date.now() - startedAt < maxTimeMs) {
      const top = runGitSafe(['rev-parse', '--show-toplevel'], root);
      if (top.ok && top.stdout) {
        const branch = runGitSafe(['symbolic-ref', '--short', 'HEAD'], root).stdout || 'HEAD';
        const head = runGitSafe(['rev-parse', '--short', 'HEAD'], root);
        gitLines.push(`branch=${branch} head=${head.ok && head.stdout ? head.stdout : '(unborn)'}`);
        if (head.ok && head.stdout) {
          const logRes = runGitSafe(['log', '-n', '5', '--oneline'], root);
          if (logRes.ok && logRes.stdout) {
            for (const line of logRes.stdout.split(/\r?\n/).filter(Boolean)) {
              gitLines.push(`log: ${line}`);
            }
          }
        }
        const stRes = runGitSafe(['status', '--short'], root);
        if (stRes.ok && stRes.stdout) {
          const statusLines = stRes.stdout
            .split(/\r?\n/)
            .map((line) => redactStatusLine(line, root))
            .filter(Boolean)
            .slice(0, 20);
          if (statusLines.length > 0) {
            gitLines.push('status:');
            for (const l of statusLines) gitLines.push(`  ${l}`);
          }
        }
      }
    }

    const sections = [];
    if (treeLines.length > 0) {
      sections.push('### Workspace Tree', ...treeLines);
    }
    if (manifestLines.length > 0) {
      sections.push('### Key Manifests', ...manifestLines);
    }
    if (gitLines.length > 0) {
      sections.push('### Git Snapshot', ...gitLines);
    }
    let text = sections.join('\n').trim();
    if (text.length > maxChars) {
      truncated = true;
      text = `${text.slice(0, maxChars)}\n... [REPO MAP TRUNCATED at ${maxChars} chars]`;
    }
    return {
      ok: true,
      text,
      stats: { elapsedMs: Date.now() - startedAt, entries: entryCount, truncated },
    };
  } catch {
    return {
      ok: false,
      text: '',
      stats: { elapsedMs: Date.now() - startedAt, entries: entryCount, truncated },
    };
  }
}
