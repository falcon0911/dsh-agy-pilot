/**
 * Subprocess runner for the official Google Antigravity (`agy`) CLI.
 *
 * Key guarantees:
 * - Strips SSH_CONNECTION / SSH_CLIENT / SSH_TTY so `agy` consistently reads
 *   the local macOS Keychain Google OAuth session even if DSH was launched via SSH.
 * - Uses `--mode plan` (read-only codebase inspection) + `--output-format stream-json`
 *   + `--json-schema <tmpfile>` for deterministic structured output.
 * - Streams real-time NDJSON progress events (init, tool calls, text deltas, result).
 * - Honors AbortSignal cleanly (SIGTERM -> 2s grace -> SIGKILL) and cleans temp files.
 *
 * @module dsh-agy-pilot/lib/agy-runner
 */

import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { AUDIT_OUTPUT_SCHEMA, CHECKPOINT_REVIEW_SCHEMA, getEffectivePlan, GRILL_OUTPUT_SCHEMA, PLAN_OUTPUT_SCHEMA } from './schemas.mjs';
import { SENSITIVE_NAME_RE } from './git-worktree.mjs';

const execFileAsync = promisify(execFile);

function expandUserHome(rawPath, homedir, isWin) {
  const trimmed = String(rawPath || '').trim();
  if (!trimmed) return '';
  if (trimmed === '~') return homedir;
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    const pMod = isWin ? path.win32 : path.posix;
    return pMod.join(homedir, trimmed.slice(2));
  }
  return trimmed;
}

function getEnvInsensitive(env, name) {
  if (!env || typeof env !== 'object') return undefined;
  if (Object.prototype.hasOwnProperty.call(env, name)) return env[name];
  const lower = name.toLowerCase();
  for (const k of Object.keys(env)) {
    if (k.toLowerCase() === lower) return env[k];
  }
  return undefined;
}

function findPathEnvKey(env, isWin) {
  if (!isWin) return 'PATH';
  for (const k of Object.keys(env)) {
    if (k.toLowerCase() === 'path') return k;
  }
  return 'Path';
}

function quoteCmdToken(token) {
  const s = String(token ?? '');
  if (!s) return '""';
  // Escape cmd.exe metacharacters safely inside double quotes
  if (/[\s"&|<>^()!%]/.test(s)) {
    return `"${s.replace(/"/g, '""').replace(/%/g, '%%')}"`;
  }
  return s;
}

/**
 * Determine how to invoke `agyBin` safely across macOS, Linux, and Windows.
 * - Direct `.exe` / POSIX binaries spawn directly with zero shell overhead.
 * - Windows `.cmd` / `.bat` shims invoke `cmd.exe /d /s /c` cleanly (avoiding both
 *   Node 22/24 CVE-2024-27980 EINVAL and DEP0190 shell-args deprecation warnings).
 */
export function buildAgySpawnSpec(agyBin, args, opts = {}) {
  const platform = opts.platform || process.platform;
  const env = opts.env || process.env;
  const isWin = platform === 'win32';
  const isBatchShim = isWin && /\.(?:cmd|bat)$/i.test(String(agyBin || ''));
  if (isBatchShim) {
    const comspec = getEnvInsensitive(env, 'ComSpec') || 'cmd.exe';
    const cmdLine = [quoteCmdToken(agyBin), ...args.map(quoteCmdToken)].join(' ');
    return {
      command: comspec,
      args: ['/d', '/s', '/c', `"${cmdLine}"`],
      windowsVerbatimArguments: true,
      windowsHide: true,
    };
  }
  return {
    command: agyBin,
    args,
    windowsVerbatimArguments: false,
    windowsHide: true,
  };
}

function execAgyAsync(agyBin, args, options = {}) {
  const spec = buildAgySpawnSpec(agyBin, args, { env: options.env || process.env });
  return execFileAsync(spec.command, spec.args, {
    ...options,
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
    windowsHide: spec.windowsHide,
  });
}

/** Resolve `agy` binary path safely across macOS, Linux, and native Windows. */
export function resolveAgyBin(configuredBin, opts = {}) {
  const platform = opts.platform || process.platform;
  const env = opts.env || process.env;
  const homedir = opts.homedir || os.homedir();
  const existsSync = opts.existsSync || fs.existsSync;
  const isWin = platform === 'win32';
  const pMod = isWin ? path.win32 : path.posix;

  if (typeof configuredBin === 'string' && configuredBin.trim()) {
    const expanded = expandUserHome(configuredBin, homedir, isWin);
    if (!isWin || existsSync(expanded) || /\.(?:exe|cmd|bat|com)$/i.test(expanded)) {
      return expanded;
    }
    for (const ext of ['.exe', '.cmd', '.bat']) {
      if (existsSync(`${expanded}${ext}`)) return `${expanded}${ext}`;
    }
    return expanded;
  }

  if (isWin) {
    const localAppData = getEnvInsensitive(env, 'LOCALAPPDATA') || pMod.join(homedir, 'AppData', 'Local');
    const candidateDirs = [
      pMod.join(localAppData, 'agy', 'bin'),
      pMod.join(homedir, '.local', 'bin'),
      pMod.join(homedir, '.gemini', 'bin'),
      pMod.join(localAppData, 'Programs', 'Antigravity', 'resources', 'app', 'bin'),
    ];
    const pathVal = getEnvInsensitive(env, 'PATH') || '';
    for (const dir of pathVal.split(';')) {
      const clean = dir.trim().replace(/^"+|"+$/g, '');
      if (clean) candidateDirs.push(clean);
    }
    const seen = new Set();
    for (const dir of candidateDirs) {
      const key = dir.toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      // Always prefer native .exe over .cmd/.bat shims in the same directory
      for (const name of ['agy.exe', 'agy.cmd', 'agy.bat']) {
        const full = pMod.join(dir, name);
        if (existsSync(full)) return full;
      }
    }
    return 'agy.exe';
  }

  const localBin = pMod.join(homedir, '.local', 'bin', 'agy');
  if (existsSync(localBin)) return localBin;
  const geminiBin = pMod.join(homedir, '.gemini', 'bin', 'agy');
  if (existsSync(geminiBin)) return geminiBin;
  return 'agy';
}

/** Build a clean cross-platform env for `agy` without SSH vars that disable macOS Keychain auth. */
export function buildAgyEnv(baseEnv = process.env, opts = {}) {
  const platform = opts.platform || process.platform;
  const homedir = opts.homedir || os.homedir();
  const isWin = platform === 'win32';
  const delimiter = isWin ? ';' : ':';
  const pMod = isWin ? path.win32 : path.posix;

  const env = { ...baseEnv };
  for (const k of Object.keys(env)) {
    const upper = k.toUpperCase();
    if (upper === 'SSH_CONNECTION' || upper === 'SSH_CLIENT' || upper === 'SSH_TTY') {
      delete env[k];
    }
  }

  const pathKey = findPathEnvKey(env, isWin);
  const existingPath = env[pathKey] || (isWin ? '' : '/usr/bin:/bin');
  const existingParts = existingPath.split(delimiter).filter(Boolean);
  const existingLookup = new Set(existingParts.map((s) => (isWin ? s.toLowerCase() : s)));

  const prependDirs = isWin
    ? [
        pMod.join(getEnvInsensitive(env, 'LOCALAPPDATA') || pMod.join(homedir, 'AppData', 'Local'), 'agy', 'bin'),
        pMod.join(homedir, '.local', 'bin'),
      ]
    : [pMod.join(homedir, '.local', 'bin')];

  const toAdd = [];
  for (const dir of prependDirs) {
    const key = isWin ? dir.toLowerCase() : dir;
    if (!existingLookup.has(key)) {
      existingLookup.add(key);
      toAdd.push(dir);
    }
  }
  if (toAdd.length > 0) {
    env[pathKey] = [...toAdd, ...existingParts].join(delimiter);
  }
  env.AGY_CLI_DISABLE_AUTO_UPDATE = env.AGY_CLI_DISABLE_AUTO_UPDATE || 'true';
  return env;
}

/**
 * Fallback JSON parser when a model puts JSON inside prose or code fences
 * instead of `result.structured_output`.
 */
export function extractJsonFallback(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // Try fenced ```json ... ```
  }
  const fenceMatches = [...trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  for (let i = fenceMatches.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(fenceMatches[i][1].trim());
    } catch {
      // Keep searching
    }
  }
  // Try last balanced `{ ... }` object
  const lastClose = trimmed.lastIndexOf('}');
  if (lastClose >= 0) {
    let depth = 0;
    for (let i = lastClose; i >= 0; i--) {
      if (trimmed[i] === '}') depth += 1;
      else if (trimmed[i] === '{') {
        depth -= 1;
        if (depth === 0) {
          try {
            return JSON.parse(trimmed.slice(i, lastClose + 1));
          } catch {
            break;
          }
        }
      }
    }
  }
  return null;
}

/**
 * Fast cached health check for `agy login --status`.
 * @param {{ agyBin?: string }} config
 */
export async function checkAgyHealth(config = {}) {
  const agyBin = resolveAgyBin(config.agyBin);
  try {
    const { stdout, stderr } = await execAgyAsync(agyBin, ['login', '--status'], {
      env: buildAgyEnv(),
      timeout: 10000,
    });
    const text = `${stdout}\n${stderr}`.trim();
    return { ok: true, agyBin, statusText: text || 'Signed in' };
  } catch (err) {
    const text = `${err?.stdout || ''}\n${err?.stderr || ''}\n${err?.message || ''}`.trim();
    return { ok: false, agyBin, statusText: text || 'agy unavailable or not signed in' };
  }
}

/**
 * Normalize `agy usage --json` payload into a stable UI-friendly structure.
 * Supports both official JSON envelope (`command.data.groups`) and TSV fallback.
 */
export function parseAgyUsageOutput(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) throw new Error('Empty agy usage output');

  let parsed = null;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    parsed = extractJsonFallback(trimmed);
  }

  const rawGroups = parsed?.command?.data?.groups ?? parsed?.data?.groups ?? parsed?.groups;
  if (Array.isArray(rawGroups) && rawGroups.length > 0) {
    const groups = rawGroups.map((g) => ({
      name: String(g?.name || 'Models'),
      description: String(g?.description || ''),
      buckets: Array.isArray(g?.buckets)
        ? g.buckets.map((b) => {
            const frac = Number(b?.remaining_fraction);
            const clamped = Number.isFinite(frac) ? Math.max(0, Math.min(1, frac)) : 0;
            return {
              id: String(b?.id || ''),
              name: String(b?.name || ''),
              window: b?.window === '5h' || /five\s*hour/i.test(String(b?.name || '')) ? '5h' : 'weekly',
              remainingFraction: clamped,
              remainingPercent: Math.round(clamped * 100),
              resetTime: typeof b?.reset_time === 'string' ? b.reset_time : null,
              description: String(b?.description || ''),
            };
          })
        : [],
    }));
    // Put 5h before weekly within each group for quick scanning
    for (const g of groups) {
      g.buckets.sort((a, b) => (a.window === '5h' ? -1 : 1) - (b.window === '5h' ? -1 : 1));
    }
    return {
      description: String(parsed?.command?.data?.description || ''),
      groups,
    };
  }

  // Fallback: parse TSV lines (`Group\tBucket Name\t68%\t2026-12-24T09:46:44Z`)
  const byGroup = new Map();
  for (const line of trimmed.split(/\r?\n/)) {
    const cols = line.split('\t').map((c) => c.trim());
    if (cols.length < 3) continue;
    const [groupName, bucketName, pctRaw, resetRaw] = cols;
    const pctNum = Number(pctRaw.replace('%', ''));
    if (!Number.isFinite(pctNum)) continue;
    if (!byGroup.has(groupName)) byGroup.set(groupName, { name: groupName, description: '', buckets: [] });
    const win = /five\s*hour|5h/i.test(bucketName) ? '5h' : 'weekly';
    byGroup.get(groupName).buckets.push({
      id: `${groupName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${win}`,
      name: bucketName,
      window: win,
      remainingFraction: Math.max(0, Math.min(1, pctNum / 100)),
      remainingPercent: Math.max(0, Math.min(100, Math.round(pctNum))),
      resetTime: resetRaw || null,
      description: '',
    });
  }
  const groups = [...byGroup.values()];
  if (groups.length === 0) {
    throw new Error(`Unrecognized agy usage format: ${trimmed.slice(0, 200)}`);
  }
  for (const g of groups) {
    g.buckets.sort((a, b) => (a.window === '5h' ? -1 : 1) - (b.window === '5h' ? -1 : 1));
  }
  return { description: '', groups };
}

/**
 * Fetch account quota usage via `agy usage --json` (5h & weekly limits + reset times).
 * @param {{ agyBin?: string }} [config]
 */
export async function fetchAgyUsage(config = {}) {
  const agyBin = resolveAgyBin(config.agyBin);
  try {
    const { stdout } = await execAgyAsync(agyBin, ['usage', '--json'], {
      env: buildAgyEnv(),
      timeout: 25000,
      maxBuffer: 2 * 1024 * 1024,
    });
    const parsed = parseAgyUsageOutput(stdout);
    return {
      ok: true,
      fetchedAt: new Date().toISOString(),
      groups: parsed.groups,
      description: parsed.description,
      error: null,
    };
  } catch (err) {
    const msg = `${err?.stderr || ''}\n${err?.stdout || ''}\n${err?.message || ''}`.trim().slice(0, 300);
    return {
      ok: false,
      fetchedAt: new Date().toISOString(),
      groups: [],
      description: '',
      error: msg || 'Failed to fetch agy usage',
    };
  }
}

const EFFORT_ORDER = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
const EFFORT_LABELS = {
  none: 'Off',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
};

/**
 * Parse `agy models` output (`<modelId>\t<Display Name>`) into grouped model
 * families with ordered reasoning-effort tiers (`Low | Medium | High | XHigh`).
 */
export function parseAgyModelsOutput(rawText) {
  const lines = String(rawText || '').split(/\r?\n/);
  const flatModels = [];
  const familyMap = new Map();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || /^fetching\b/i.test(line)) continue;
    const tabParts = line.split('\t').map((s) => s.trim()).filter(Boolean);
    if (tabParts.length < 2) continue;
    const [id, displayName] = tabParts;
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(id)) continue;

    flatModels.push({ id, displayName });

    // Detect reasoning effort suffix like `Gemini Neon (XHigh)` / `gemini-4-neon-xhigh`
    const nameMatch = displayName.match(/^(.+?)\s*\((None|Low|Medium|High|XHigh|Max)\)$/i);
    const idMatch = id.match(/^(.+?)-(none|low|medium|high|xhigh|max)$/i);
    const effort = (nameMatch?.[2] || idMatch?.[2] || '').toLowerCase();
    const familyName = nameMatch ? nameMatch[1].trim() : displayName;
    const familyId = idMatch ? idMatch[1].toLowerCase() : id.toLowerCase();
    const group = /^claude|gpt|openai/i.test(id) || /claude|gpt/i.test(displayName) ? 'claude' : 'gemini';

    if (!familyMap.has(familyId)) {
      familyMap.set(familyId, {
        familyId,
        displayName: familyName,
        group,
        efforts: [],
      });
    }
    const fam = familyMap.get(familyId);
    fam.efforts.push({
      effort: effort || 'default',
      label: effort ? (EFFORT_LABELS[effort] || effort) : 'Default',
      modelId: id,
      displayName,
    });
  }

  const families = [...familyMap.values()];
  for (const fam of families) {
    fam.efforts.sort((a, b) => {
      const ia = EFFORT_ORDER.indexOf(a.effort);
      const ib = EFFORT_ORDER.indexOf(b.effort);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.effort.localeCompare(b.effort);
    });
  }

  return { flatModels, families };
}

/**
 * Fetch available AGY models & reasoning effort variants via `agy models`.
 * @param {{ agyBin?: string }} [config]
 */
export async function fetchAgyModels(config = {}) {
  const agyBin = resolveAgyBin(config.agyBin);
  try {
    const { stdout } = await execAgyAsync(agyBin, ['models'], {
      env: buildAgyEnv(),
      timeout: 20000,
      maxBuffer: 1024 * 1024,
    });
    const parsed = parseAgyModelsOutput(stdout);
    if (parsed.families.length === 0) {
      throw new Error('agy models returned no parseable models');
    }
    return {
      ok: true,
      fetchedAt: new Date().toISOString(),
      families: parsed.families,
      flatModels: parsed.flatModels,
      error: null,
    };
  } catch (err) {
    const msg = `${err?.stderr || ''}\n${err?.stdout || ''}\n${err?.message || ''}`.trim().slice(0, 300);
    return {
      ok: false,
      fetchedAt: new Date().toISOString(),
      families: [],
      flatModels: [],
      error: msg || 'Failed to fetch agy models',
    };
  }
}

/**
 * Build a session-scoped read-only AGY `--settings` payload.
 *
 * Supports two policies:
 * - `inspect_plus` (default): scopes `read_file` to workspace + extraReadPaths,
 *   denies sensitive credential reads and all workspace writes, blocks mutating
 *   fs/git/redirect/ssh commands, while keeping `command(*)` for read-only
 *   scripting (`python3 -c`, `node -e`, `npm test`) so /grill-me keeps depth.
 * - `strict`: pure read-only command allowlist per platform (POSIX prefixes +
 *   git -C regex; Windows full-line regex). Never uses `deny: command(*)`.
 */
export function buildReadOnlySettings(cwd, opts = {}) {
  const platform = opts.platform || process.platform;
  const isWin = platform === 'win32';
  const normCwd = path.resolve(cwd || process.cwd()).replace(/\\/g, '/').replace(/\/+$/, '');
  const extraReadPaths = Array.isArray(opts.extraReadPaths)
    ? opts.extraReadPaths
        .filter((p) => typeof p === 'string' && p.trim())
        .map((p) => path.resolve(p.trim()).replace(/\\/g, '/').replace(/\/+$/, ''))
        .filter((p) => p && p !== normCwd)
    : [];
  const readOnlyPolicy = opts.readOnlyPolicy === 'strict' ? 'strict' : 'inspect_plus';
  const allowSshInspect = Boolean(opts.allowSshInspect);

  const allow = [
    `read_file(${normCwd})`,
    `read_file(${normCwd}/*)`,
    `read_file(${normCwd}/**)`,
  ];
  const deny = [
    // Never allow reading credential files
    'read_file(**/.env)',
    'read_file(**/.env.*)',
    'read_file(**/.credentials.yaml)',
    'read_file(**/.credentials.yml)',
    'read_file(**/*.pem)',
    'read_file(**/*.key)',
    'read_file(**/id_rsa)',
    'read_file(**/id_ed25519)',
    // Never allow writing workspace or artifact dir
    `write_file(${normCwd})`,
    `write_file(${normCwd}/*)`,
    `write_file(${normCwd}/**)`,
  ];

  for (const ep of extraReadPaths) {
    allow.push(`read_file(${ep})`, `read_file(${ep}/*)`, `read_file(${ep}/**)`);
    deny.push(`write_file(${ep})`, `write_file(${ep}/*)`, `write_file(${ep}/**)`);
  }

  if (readOnlyPolicy === 'inspect_plus') {
    allow.push('command(*)');
  } else if (isWin) {
    allow.push(
      'command(regex:^git(\\s+-C\\s+[^\\s&|]+)?\\s+(status|diff|log|show|rev-parse|ls-files|grep)\\b)',
      'command(regex:^(dir|type|findstr|where|Get-ChildItem|Get-Content|Select-String)\\b)',
    );
  } else {
    allow.push(
      'command(ls)',
      'command(find)',
      'command(rg)',
      'command(grep)',
      'command(cat)',
      'command(head)',
      'command(tail)',
      'command(wc)',
      'command(stat)',
      'command(file)',
      'command(tree)',
      'command(pwd)',
      'command(dirname)',
      'command(basename)',
      'command(git status)',
      'command(git diff)',
      'command(git log)',
      'command(git show)',
      'command(git rev-parse)',
      'command(git ls-files)',
      'command(regex:^git(\\s+-C\\s+[^\\s;&|]+)?\\s+(status|diff|log|show|rev-parse|ls-files|grep|branch\\s+--show-current)\\b)',
    );
  }

  // Common destructive / write commands across platforms
  deny.push(
    'command(rm)',
    'command(mv)',
    'command(cp)',
    'command(touch)',
    'command(mkdir)',
    'command(tee)',
    'command(chmod)',
    'command(chown)',
    'command(del)',
    'command(erase)',
    'command(rmdir)',
    'command(rd)',
    'command(move)',
    'command(copy)',
    'command(xcopy)',
    'command(robocopy)',
    'command(ren)',
    'command(rename)',
    'command(mklink)',
    'command(icacls)',
    'command(attrib)',
    'command(Set-Content)',
    'command(Add-Content)',
    'command(Out-File)',
    'command(Remove-Item)',
    'command(Move-Item)',
    'command(Copy-Item)',
    'command(New-Item)',
    'command(Clear-Content)',
    'command(Rename-Item)',
    'command(git add)',
    'command(git commit)',
    'command(git push)',
    'command(git reset)',
    'command(git checkout)',
    'command(git clean)',
    'command(git apply)',
    'command(git merge)',
    'command(git rebase)',
  );

  if (isWin) {
    deny.push(
      'command(regex:^git(\\s+-C\\s+[^\\s&|]+)?\\s+(add|commit|push|reset|checkout|switch|clean|apply|merge|rebase|cherry-pick|stash|rm|mv|tag)\\b)',
      'command(regex:.*([><]|Set-Content|Add-Content|Out-File|Remove-Item|Move-Item|Copy-Item))',
    );
    if (!allowSshInspect) {
      deny.push('command(regex:^\\s*(ssh|scp|rsync)\\b)');
    }
    if (readOnlyPolicy === 'strict') {
      deny.push('command(regex:^\\s*(python|python3|node|ruby|bash|sh|zsh)\\b)');
    }
  } else {
    deny.push(
      'command(regex:^git(\\s+-C\\s+\\S+)?\\s+(add|commit|push|reset|checkout|switch|clean|apply|merge|rebase|cherry-pick|stash|rm|mv|tag)\\b)',
      'command(regex:.*(^|\\s)(sed\\s+.*-i|perl\\s+.*-i|tee\\s))',
      'command(regex:.*[><])',
    );
    if (!allowSshInspect) {
      deny.push('command(ssh)', 'command(scp)', 'command(rsync)');
    }
    if (readOnlyPolicy === 'strict') {
      deny.push(
        'command(python)',
        'command(python3)',
        'command(node)',
        'command(ruby)',
        'command(bash)',
        'command(sh)',
        'command(zsh)',
      );
    }
  }

  return {
    permissions: {
      allow: [...new Set(allow)],
      deny: [...new Set(deny)],
    },
  };
}

/**
 * Capture a fast, lightweight write fingerprint of a workspace before/after a
 * read-only AGY call so any unauthorized mutation (e.g. via interpreter -c)
 * is detected deterministically.
 */
export function captureWorkspaceWriteFingerprint(cwd) {
  const resolved = path.resolve(cwd || process.cwd());
  try {
    const inGit = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: resolved,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 1500,
      windowsHide: true,
    }).trim() === 'true';
    if (inGit) {
      const st = execFileSync('git', ['status', '--porcelain'], {
        cwd: resolved,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 1500,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
      });
      let head = '';
      try {
        head = execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: resolved,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 1500,
          windowsHide: true,
        }).trim();
      } catch {
        head = 'UNBORN';
      }
      return { isGit: true, digest: `GIT:${head}:${st}` };
    }
  } catch {
    // Fall through to top-level directory fingerprint
  }
  const parts = [];
  try {
    const ents = fs.readdirSync(resolved, { withFileTypes: true });
    ents.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of ents.slice(0, 200)) {
      const abs = path.join(resolved, ent.name);
      try {
        const st = fs.lstatSync(abs);
        parts.push(`${ent.name}|${ent.isDirectory() ? 'd' : 'f'}|${st.size}|${Math.round(st.mtimeMs)}`);
      } catch {
        parts.push(`${ent.name}|err`);
      }
    }
  } catch {
    return { isGit: false, digest: `ERR:${resolved}` };
  }
  return { isGit: false, digest: `DIR:${parts.join(';')}` };
}

export function compareWorkspaceWriteFingerprint(before, after) {
  if (!before || !after) return { detected: false, summary: '' };
  if (before.digest !== after.digest) {
    return {
      detected: true,
      summary: '只读调用期间检测到工作区发生写变动（可能由解释器脚本或未拦住的命令引起）。',
    };
  }
  return { detected: false, summary: '' };
}

/**
 * Low-level streaming execution of `agy -p` with `--json-schema`.
 *
 * @param {{
 *   agyBin?: string,
 *   cwd: string,
 *   prompt: string,
 *   model: string,
 *   schema: object,
 *   resumeConversationId?: string | null,
 *   timeoutMs?: number,
 *   signal?: AbortSignal,
 *   onProgress?: (msg: string) => void,
 *   onEvent?: (ev: object) => void,
 * }} opts
 */
export async function runAgyStructured(opts) {
  const agyBin = resolveAgyBin(opts.agyBin);
  const cwd = opts.cwd || process.cwd();
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 900_000;
  const timeoutSec = Math.max(30, Math.ceil(timeoutMs / 1000));
  const startedAtMs = Date.now();
  const wallSec = () => Number(((Date.now() - startedAtMs) / 1000).toFixed(3));
  const makeErr = (code, message, extra = {}) => {
    const err = new Error(message);
    err.code = code;
    err.wallDurationSeconds = wallSec();
    Object.assign(err, extra);
    return err;
  };
  const checkReadonly = opts.checkReadonly !== false;
  const beforeFp = checkReadonly ? captureWorkspaceWriteFingerprint(cwd) : null;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-agy-pilot-'));
  const schemaPath = path.join(tmpDir, 'schema.json');
  const settingsPath = path.join(tmpDir, 'settings.json');
  fs.writeFileSync(schemaPath, JSON.stringify(opts.schema), { encoding: 'utf8', mode: 0o600 });
  fs.writeFileSync(
    settingsPath,
    JSON.stringify(
      buildReadOnlySettings(cwd, {
        platform: opts.platform,
        extraReadPaths: opts.extraReadPaths || [],
        readOnlyPolicy: opts.readOnlyPolicy || opts.config?.readOnlyPolicy,
        allowSshInspect: opts.allowSshInspect ?? opts.config?.allowSshInspect,
      }),
    ),
    { encoding: 'utf8', mode: 0o600 },
  );

  // Deliver arbitrarily large prompts (e.g. 45KB git diffs) via official NDJSON stdin
  // (`--input-format stream-json`) so Windows never hits 8KB/32KB command-line limits or
  // cmd.exe metacharacter corruption.
  const args = [
    '--model', opts.model,
    '--mode', 'plan',
    '--settings', settingsPath,
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--json-schema', schemaPath,
    '--print-timeout', `${timeoutSec}s`,
  ];
  if (opts.resumeConversationId) {
    args.push('--resume', opts.resumeConversationId);
  }

  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
  const onEvent = typeof opts.onEvent === 'function' ? opts.onEvent : () => {};

  return await new Promise((resolve, reject) => {
    let settled = false;
    let emittedStreamingHint = false;
    let conversationId = opts.resumeConversationId || null;
    let resultEvent = null;
    let stderrBuf = '';
    let lineBuf = '';
    let killTimer = null;
    const toolSteps = [];
    const seenToolStarts = new Set();
    const observedReadFilesSet = new Set();
    const readCallCounts = new Map();
    let totalReadCalls = 0;

    const childEnv = buildAgyEnv();
    const spawnSpec = buildAgySpawnSpec(agyBin, args, { env: childEnv });
    let child;
    try {
      child = spawn(spawnSpec.command, spawnSpec.args, {
        cwd,
        env: childEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsVerbatimArguments: spawnSpec.windowsVerbatimArguments,
        windowsHide: spawnSpec.windowsHide,
      });
    } catch (err) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      reject(makeErr('SPAWN_ERROR', `Failed to spawn agy (${agyBin}): ${err.message}`));
      return;
    }

    if (child.stdin) {
      child.stdin.on('error', () => {
        // Ignore EPIPE if child exits before consuming stdin
      });
      try {
        const inputFrame = JSON.stringify({
          event: 'user',
          message: { content: String(opts.prompt || '') },
        });
        child.stdin.write(`${inputFrame}\n`);
        child.stdin.end();
      } catch {
        // Handled by child error/close events
      }
    }

    const cleanup = () => {
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
      if (opts.signal) {
        opts.signal.removeEventListener('abort', onAbort);
      }
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors
      }
    };

    const terminateChild = () => {
      try {
        if (process.platform === 'win32') child.kill();
        else child.kill('SIGTERM');
      } catch {
        // Already dead
      }
      if (process.platform !== 'win32') {
        killTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // Already dead
          }
        }, 2000);
        killTimer.unref?.();
      }
    };

    const onAbort = () => {
      const classified = typeof opts.classifyAbort === 'function'
        ? opts.classifyAbort(opts.signal?.reason)
        : { code: 'USER_ABORT', detail: String(opts.signal?.reason || 'aborted') };
      const code = classified?.code || 'USER_ABORT';
      const detail = classified?.detail || '';
      const isCallerTimeout = code === 'CALLER_TIMEOUT';
      onProgress(isCallerTimeout ? 'AGY 调用被外层超时中止' : 'AGY 调用已取消');
      terminateChild();
      if (!settled) {
        settled = true;
        cleanup();
        const hint = isCallerTimeout
          ? '（若通过 run_code / PTC 包装调用，请改为直接调用工具，或将外层 timeoutMs 设为 > 900000，例如 960000）'
          : '';
        const msg = `AGY execution aborted [${code}]${detail ? `: ${detail}` : ''}${hint}`;
        const abortErr = makeErr(code, msg, { name: 'AbortError', signalReason: detail });
        if (code === 'USER_ABORT') abortErr.name = 'AbortError';
        reject(abortErr);
      }
    };

    if (opts.signal) {
      if (opts.signal.aborted) {
        onAbort();
        return;
      }
      opts.signal.addEventListener('abort', onAbort, { once: true });
    }

    const hardTimer = setTimeout(() => {
      onProgress(`AGY 调用超时（${timeoutSec}s）`);
      terminateChild();
      if (!settled) {
        settled = true;
        cleanup();
        reject(makeErr('HARD_TIMEOUT', `AGY execution timed out after ${timeoutSec}s`));
      }
    }, timeoutMs + 10_000);
    hardTimer.unref?.();

    const handleLine = (rawLine) => {
      const line = rawLine.trim();
      if (!line) return;
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (ev.conversation_id && !conversationId) {
        conversationId = ev.conversation_id;
      }
      if (ev.event === 'init') {
        conversationId = ev.conversation_id || conversationId;
        onProgress(`AGY 已启动 (${opts.model})`);
      } else if (ev.event === 'step_update' && ev.step_update) {
        const su = ev.step_update;
        if (su.conversation_id && !conversationId) conversationId = su.conversation_id;
        if (su.step_type === 'tool' && su.state === 'ACTIVE' && su.tool_name) {
          const p = su.tool_info?.parameters || {};
          const rawTarget =
            p.CommandLine ||
            p.command ||
            p.Path ||
            p.AbsolutePath ||
            p.SearchPath ||
            p.Query ||
            '';
          const shortTarget = rawTarget ? ` ${String(rawTarget).replace(/\s+/g, ' ').trim().slice(0, 72)}` : '';
          const toolLabel =
            su.tool_name === 'run_command'
              ? '执行只读命令'
              : su.tool_name === 'read_file' || su.tool_name === 'view_file'
                ? '读取文件'
                : su.tool_name === 'grep_search'
                  ? '搜索代码'
                  : su.tool_name === 'find_by_name' || su.tool_name === 'list_dir'
                    ? '扫描目录'
                    : `调用 ${su.tool_name}`;
          const stepSummary = `AGY ${toolLabel}${shortTarget}`;
          const readPath =
            su.tool_name === 'read_file' || su.tool_name === 'view_file'
              ? String(p.Path || p.AbsolutePath || p.path || p.file_path || p.FilePath || '').trim()
              : '';
          if (readPath) {
            observedReadFilesSet.add(readPath);
          }
          const dedupKey = `${su.step_id || ''}:${su.tool_name}:${shortTarget}`;
          if (!seenToolStarts.has(dedupKey)) {
            seenToolStarts.add(dedupKey);
            onProgress(stepSummary);
            if (readPath) {
              totalReadCalls += 1;
              const startLine = p.StartLine ?? p.start_line ?? p.offset ?? '';
              const endLine = p.EndLine ?? p.end_line ?? p.limit ?? '';
              const rangeKey = `${readPath}#${startLine}:${endLine}`;
              readCallCounts.set(rangeKey, (readCallCounts.get(rangeKey) || 0) + 1);
            }
            const stepRec = {
              at: new Date().toISOString(),
              toolName: su.tool_name,
              params: p,
              summary: stepSummary,
            };
            toolSteps.push(stepRec);
            try {
              onEvent({ type: 'tool', ...stepRec });
            } catch {
              // Ignore observer errors
            }
          }
        } else if (su.step_type === 'agent_response' && su.state === 'ACTIVE') {
          if (!emittedStreamingHint) {
            emittedStreamingHint = true;
            onProgress('AGY 正在生成结构化输出...');
          }
        } else if (su.step_type === 'agent_response' && su.state === 'DONE') {
          emittedStreamingHint = false;
          const dur = Number.isFinite(su.duration_seconds) ? ` (${su.duration_seconds.toFixed(1)}s)` : '';
          const tok = su.usage?.thinking_tokens ? ` · 思考 ${su.usage.thinking_tokens} tok` : '';
          onProgress(`AGY 完成阶段推理${dur}${tok}`);
        }
      } else if (ev.event === 'result' && ev.result) {
        resultEvent = ev.result;
        conversationId = ev.result.conversation_id || conversationId;
        onProgress(`AGY 已完成 (${ev.result.status || 'DONE'})`);
      }
    };

    child.stdout.on('data', (chunk) => {
      lineBuf += chunk.toString('utf8');
      for (;;) {
        const nl = lineBuf.indexOf('\n');
        if (nl < 0) break;
        const line = lineBuf.slice(0, nl);
        lineBuf = lineBuf.slice(nl + 1);
        handleLine(line);
      }
    });

    child.stderr.on('data', (chunk) => {
      if (stderrBuf.length < 8192) stderrBuf += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      clearTimeout(hardTimer);
      if (!settled) {
        settled = true;
        cleanup();
        reject(makeErr('SPAWN_ERROR', `Failed to spawn agy (${agyBin}): ${err.message}`));
      }
    });

    child.on('close', (code) => {
      clearTimeout(hardTimer);
      if (lineBuf.trim()) handleLine(lineBuf);
      if (settled) return;
      settled = true;
      cleanup();

      if (code !== 0 && !resultEvent) {
        reject(makeErr('CLI_EXIT_ERROR', `agy exited with code ${code}: ${stderrBuf.trim().slice(0, 600)}`));
        return;
      }
      if (resultEvent && resultEvent.status && resultEvent.status !== 'SUCCESS') {
        const statusCode = String(resultEvent.status).toUpperCase().includes('TIMEOUT') ? 'HARD_TIMEOUT' : 'CLI_STATUS_ERROR';
        reject(makeErr(statusCode, `agy returned status ${resultEvent.status}: ${(resultEvent.error || resultEvent.response || stderrBuf).slice(0, 600)}`));
        return;
      }

      const structured =
        resultEvent?.structured_output ??
        extractJsonFallback(resultEvent?.response || '');

      if (!structured || typeof structured !== 'object') {
        reject(makeErr('SCHEMA_PARSE_ERROR', `agy succeeded but produced no parseable structured JSON output. Raw tail: ${String(resultEvent?.response || stderrBuf).slice(0, 400)}`));
        return;
      }

      const wallDurationSeconds = wallSec();
      const afterFp = checkReadonly ? captureWorkspaceWriteFingerprint(cwd) : null;
      const readonlyViolation = checkReadonly
        ? compareWorkspaceWriteFingerprint(beforeFp, afterFp)
        : { detected: false, summary: '' };

      const duplicateReadFiles = [];
      for (const [rangeKey, count] of readCallCounts.entries()) {
        if (count > 1) {
          duplicateReadFiles.push({ target: rangeKey.replace(/#:$/, ''), count });
        }
      }

      resolve({
        conversationId,
        structuredOutput: structured,
        rawResponse: resultEvent?.response || '',
        wallDurationSeconds,
        agyCumulativeDurationSeconds: resultEvent?.duration_seconds ?? null,
        durationSeconds: wallDurationSeconds,
        durationSource: 'wall',
        usage: resultEvent?.usage ?? null,
        toolSteps,
        observedReadFiles: [...observedReadFilesSet],
        readTelemetry: {
          uniqueReadCount: observedReadFilesSet.size,
          totalReadCalls,
          duplicateReadFiles,
        },
        readonlyViolation,
      });
    });
  });
}

/** Build the /grill-me interview prompt for AGY intent alignment. */
export function buildGrillPrompt({ task, cwd, repoInfo, answer, round, maxRounds, skipRemaining, repoMap = '' }) {
  if (round === 1) {
    const lines = [
      'You are conducting a focused `/grill-me` design interview before task planning (Lead Architect mode).',
      'IMPORTANT RULES:',
      '1. Stay strictly READ-ONLY. First inspect the workspace using read_file and read-only shell commands (ls, find, rg, git status, git log) to resolve EVERY discoverable fact yourself. NEVER ask the user something you can discover from the repo/environment.',
      '2. Walk down the design decision tree ONE question at a time: pick the single highest-leverage unresolved design ambiguity, briefly explain why it matters, and provide 2-4 crisp options with the recommended option FIRST prefixed with "(Recommended) ".',
      '3. If the task is already crystal clear with zero material ambiguity, set `ready_to_plan: true` immediately on Round 1 and populate a complete `intent_brief` (0 wasted questions!).',
      `4. Budget: this is Round ${round} of max ${maxRounds}.`,
      '5. Write all user-facing text in concise Chinese, and return ONLY valid JSON conforming strictly to the required JSON schema.',
      '',
      `Workspace directory: ${cwd}`,
      `Git info: isGit=${Boolean(repoInfo?.isGit)}, track=${repoInfo?.track || 'non_git'}, branch=${repoInfo?.branch || 'N/A'}`,
    ];
    if (repoMap && String(repoMap).trim()) {
      lines.push('', 'Pre-scanned Workspace Repo Map (read-only snapshot; verify details with read_file):', String(repoMap).trim());
    }
    lines.push('', 'User Request:', task);
    return lines.join('\n');
  }

  if (skipRemaining) {
    return [
      `Round ${round}/${maxRounds} — Finalize now.`,
      answer ? `User's latest response: ${answer}` : '',
      'The user asked to accept your recommended defaults for any remaining minor details (or the interview reached its round cap).',
      'Set `ready_to_plan: true`, leave `next_question` empty, and produce a decision-complete `intent_brief` in concise Chinese conforming strictly to the JSON schema.',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  return [
    `Round ${round}/${maxRounds} of the /grill-me interview.`,
    `User's answer to your previous question:\n${answer || '(proceed with your recommended option)'}`,
    'Incorporate this decision. If another material unresolved branch remains in the design tree (and cannot be answered by reading the workspace), ask the next single focused question with 2-4 options (Recommended first). Otherwise set `ready_to_plan: true` and output the complete `intent_brief` in concise Chinese. Return ONLY valid JSON matching the schema.',
  ].join('\n\n');
}

/** Build the architect prompt for AGY planning. */
export function buildPlanPrompt({
  task,
  cwd,
  context,
  repoInfo,
  intentBrief,
  boostMode,
  resumedFromGrill,
  repoMap = '',
  computeProfile = 'balanced',
  modelConstraints = [],
  priorHandoff = null,
}) {
  const effectiveProfile = computeProfile === 'local_abundant' ? 'local_abundant' : 'balanced';
  const parts = [
    resumedFromGrill
      ? 'The `/grill-me` intent alignment interview is complete. Now transition directly into Lead Architect planning mode for the DeepSeek Harness (DSH) concurrent subagent swarm, honoring EVERY confirmed decision from the interview.'
      : 'You are the Lead Architect collaborating with a DeepSeek Harness (DSH) concurrent subagent swarm.',
    'IMPORTANT RULES:',
    '1. You are strictly in READ-ONLY planning mode. Inspect the workspace using read_file and read-only shell commands (ls, find, rg, grep, git status, git log, git diff) to ground every file path and interface in reality. NEVER edit workspace files or run mutating commands.',
    '2. Decide carefully whether this task is safe for concurrent swarm execution (`swarm_parallel`) or MUST run strictly sequentially (`serial_steps`) — for example: hardware/firmware flashing, exclusive device/serial/ADB ops, destructive migrations, or single-file tightly coupled edits.',
    '3. If `swarm_parallel`, partition `owned_files` across same-wave subtasks with ZERO overlap so concurrent DSH workers never clobber each other. Put shared interface/type changes in Wave 1 and dependent consumers in later waves.',
    '4. For every subtask, write concrete, self-contained `instructions` and exact `verify_cmd` when applicable. Define explicit `global_verify_cmds` and `acceptance_criteria` for final audit.',
    '5. Respond in Chinese for descriptions/summaries/instructions (matching the user language), and return ONLY valid JSON conforming strictly to the required JSON schema.',
    '6. ANTI-WATERFALL & GOVERNANCE DISCIPLINE:',
    '   - Prefer vertical-slice milestones that reach a runnable, testable artifact quickly instead of big-bang multi-wave waterfalls. Set `milestone_stop_after_wave` for multi-wave projects so humans can test/verify mid-flight.',
    '   - Outer `agy_audit` already performs independent code review. Do NOT pad the DAG with redundant same-model review/critic theater tasks (keep internal review tasks lean and orthogonal).',
    '   - NO UNOWNED GLUE / FOUNDATION GAPS: Every shared preparation step between waves (downloading/compressing assets, writing shared loaders/adapters, updating SW/build caches, creating test harnesses, or integration wiring) MUST be an explicit named task (e.g. T0-foundation / T_prep) with explicit owned_files so the D0 Lead Coordinator never absorbs unassigned "quick glue work". Avoid single-worker mega-bottleneck waves that leave the Lead idle for 20+ minutes — split independent prep/verification work into parallel sibling tasks where safe.',
    '   - NO BLIND PARALLEL DOCS WITH IMPLEMENTATION: NEVER schedule a usage-doc / CLI-doc / API-doc / handoff-doc task (e.g. updating README / CLI_HANDOFF.md / CLI usage) in the SAME wave as the task implementing that CLI/script/feature. Either fold the doc update into the implementing worker\'s `owned_files`, or set `depends_on` on the implementation task so docs reflect verified real flags/APIs instead of guessing.',
    '   - PLANNING READ EFFICIENCY & DEDUPLICATION: Rely on the pre-scanned Repo Map first, batch independent `read_file` calls in parallel (3-8 files per turn), and NEVER re-read a file or identical line range you already read during this planning turn (especially large manifests/reports such as `report.json`). Stay architect-level: inspect entry points, shared interfaces, manifests, and key constraints instead of reading every implementation file one by one (each DSH worker will read its own `owned_files` in full).',
    '   - Set `allow_grandchildren: false` by default. Only set `allow_grandchildren: true` on rare, genuinely large read-only sharding tasks.',
    '   - NEVER write unbounded loop acceptance gates (e.g. "iterate until perfect / 9/10 with no round limit"). Always cap loops explicitly (e.g. "max 2 rework rounds").',
  ];

  if (effectiveProfile === 'local_abundant') {
    parts.push(
      '7. COMPUTE PROFILE = `local_abundant`: Local inference marginal cost is near zero — do NOT under-plan just to save tokens. Direct abundant compute into HIGH-SNR levers: vertical-slice tight loops (`milestone_stop_after_wave`), isolated candidate racing (`strategy: "best_of_n"`), and large-scale ground-truth simulation (`strategy: "simulation"`). Still strictly forbid big-bang waterfalls, same-model multi-hat review theater, and unbounded gates.',
    );
  } else {
    parts.push(
      '7. COMPUTE PROFILE = `balanced`: Target a crisp, high-leverage vertical-slice plan (typically <= 12-16 tasks and <= 4-5 waves per milestone).',
    );
  }

  if (!repoInfo?.isGit) {
    parts.push(
      '8. NON-GIT WORKSPACE GUIDANCE: When scaffolding a BRAND-NEW standalone code project inside a non-git parent directory (e.g. creating a new app subfolder), set `project_init_dir` to that relative subdirectory path (e.g. `"my-app"`) so the host safely initializes `.gitignore` + `git init` only inside that subfolder. For edits to existing mixed/large/ops non-git folders, leave `project_init_dir` as `""`.',
    );
  }

  if (boostMode) {
    parts.push(
      'BOOST MODE ACTIVE (/boost): Think from multiple perspectives before decomposing — compare at least two architectural approaches internally, perform a pre-mortem of the top failure modes / race conditions / rollback hazards, surface hidden constraints in `risks`, and require strict end-to-end verification in `global_verify_cmds` and `acceptance_criteria`. KEEP EXPLORATION CRISP: target ~10-25 high-signal files across <= 3-4 parallel read turns (never re-read the same report/manifest twice or crawl 50+ leaf implementation files sequentially); spend boost compute on architecture trade-offs, clean interface contracts, and failure pre-mortem rather than exhaustive file reading.',
    );
  }

  if (Array.isArray(modelConstraints) && modelConstraints.length > 0) {
    parts.push('', 'Model Concurrency & Fault Constraints (MUST honor in wave placement & `model_hint`):');
    for (const c of modelConstraints) {
      parts.push(
        `- pattern="${c.pattern}": maxConcurrency=${c.maxConcurrency}, allowGrandchildren=${Boolean(c.allowGrandchildren)}, onRepeatedError=${c.onRepeatedError || 'escalate_no_fallback'}${c.note ? ` (${c.note})` : ''}`,
      );
    }
    parts.push('Set `task.model_hint` on any task targeting a constrained model, avoid exceeding `maxConcurrency` in the same wave, and set `allow_grandchildren: false` when disallowed.');
  }

  parts.push(
    '',
    `Workspace directory: ${cwd}`,
    `Git info: isGit=${Boolean(repoInfo?.isGit)}, track=${repoInfo?.track || 'non_git'}, branch=${repoInfo?.branch || 'N/A'}`,
  );

  if (!resumedFromGrill && repoMap && String(repoMap).trim()) {
    parts.push('', 'Pre-scanned Workspace Repo Map (read-only snapshot; verify details with read_file):', String(repoMap).trim());
  }

  if (priorHandoff && typeof priorHandoff === 'object') {
    parts.push('', 'Prior Milestone Handoff (continue_from_run_id):', JSON.stringify(priorHandoff, null, 2));
  }

  parts.push('', 'User Task:', task);

  if (intentBrief && typeof intentBrief === 'object') {
    parts.push('', 'Confirmed Intent Brief (from /grill-me):', JSON.stringify(intentBrief, null, 2));
  }
  if (context && context.trim()) {
    parts.push('', 'Additional Context / Constraints:', context.trim());
  }
  return parts.join('\n');
}

/** Build the ruthless auditor prompt for AGY review. */
export function buildAuditPrompt({ run, verificationSummary, executionNotes, diffInfo, deltaDiffInfo = null, boundaryCheck = null, isReworkRound, boostMode }) {
  const hasDelta = Boolean(deltaDiffInfo && deltaDiffInfo.status === 'ok');
  const activeDiff = hasDelta ? deltaDiffInfo : diffInfo;
  const parts = [
    isReworkRound
      ? `You are conducting Rework Audit Round #${run.auditRound} (resuming your previous audit). Strictly verify whether every blocker/major issue raised previously has been genuinely fixed without introducing regressions.`
      : 'You are the Lead Independent Code & Task Auditor. Critically audit the work executed by the DSH agent swarm against the original user task, the architect plan, the real git diff, and actual verification outputs.',
    'IMPORTANT RULES:',
    '1. Stay strictly READ-ONLY. You may use read_file and read-only shell commands (ls, find, rg, grep, git status, git diff, git log) inside the working directory to verify edge cases, missing imports, or truncated diff sections. NEVER edit workspace files.',
    '2. Do NOT rubber-stamp. Check every acceptance criterion, interface contract, edge case, security rule (no hardcoded secrets, no loopback auth bypass), and whether verification commands actually passed. When visual screenshots or crops are present, audit BOTH relative baseline non-regression AND absolute UX baseline (clipping/ghost-mesh double-eyes, clearance/alignment, base/ground clutter, readability) — never excuse visible clipping/skew simply because baseline also had it.',
    '3. Set verdict="PASS" and next_action="deliver" ONLY when all acceptance criteria are met and there are zero blocker/major issues. Otherwise set verdict="NEEDS_FIX", list concrete issues with exact file paths and actionable fix_hint, and set next_action="rework_targeted".',
    '4. Write summary/descriptions/fix_hints in concise Chinese, and return ONLY valid JSON conforming strictly to the required JSON schema.',
  ];

  if (boostMode) {
    parts.push(
      '5. BOOST AUDIT MODE (/boost): Apply adversarial red-team review — actively hunt for silent regressions, concurrency/race bugs, missing error handling, incomplete rollback/cleanup paths, and security boundary gaps.',
    );
  }

  const effectivePlan = getEffectivePlan(run) || run.plan || {};
  parts.push(
    '',
    `Working directory: ${run.workDir}`,
    `Original User Task:\n${run.task}`,
    '',
    'Effective Plan Summary & Acceptance Criteria:',
    JSON.stringify({
      summary: effectivePlan?.summary,
      execution_mode: effectivePlan?.execution_mode,
      interface_contracts: effectivePlan?.interface_contracts,
      acceptance_criteria: effectivePlan?.acceptance_criteria,
      global_verify_cmds: effectivePlan?.global_verify_cmds,
      skipped_task_ids: effectivePlan?.skippedTaskIds || [],
    }, null, 2),
    '',
    'Verification Outputs Reported by DSH:',
    verificationSummary || '(None provided)',
  );

  if (Array.isArray(run.amendments) && run.amendments.length > 0) {
    parts.push('', 'Active Plan Amendments (SUPERSEDES original plan where modified):');
    run.amendments.forEach((am, idx) => {
      parts.push(
        `- Revision ${idx + 1} (${am.at || ''}): ${am.reason || ''}` +
          (Array.isArray(am.droppedTaskIds) && am.droppedTaskIds.length > 0 ? ` | dropped=${am.droppedTaskIds.join(',')}` : '') +
          (am.notes ? ` | notes=${am.notes}` : ''),
      );
    });
  }

  if (Array.isArray(run.waveCheckpoints) && run.waveCheckpoints.length > 0) {
    parts.push('', 'Wave Checkpoint Log (Host-Recorded):');
    for (const cp of run.waveCheckpoints) {
      const ref = cp.commitSha ? `commit=${cp.commitSha.slice(0, 8)}` : cp.treeSha ? `tree=${cp.treeSha.slice(0, 8)}` : `snap=${cp.mode || 'ok'}`;
      const oob = cp.boundaryCheck?.outOfBoundsFiles?.length || 0;
      parts.push(`- Wave ${cp.wave}: ${ref}, changed=${(cp.changedFiles || []).length}, oob=${oob}${cp.summary ? ` — ${cp.summary}` : ''}`);
    }
  }

  if (executionNotes && executionNotes.trim()) {
    parts.push('', 'DSH Swarm Execution Notes:', executionNotes.trim());
  }

  if (boundaryCheck?.outOfBoundsFiles?.length > 0 || boundaryCheck?.readOnlyViolations?.length > 0) {
    parts.push('', 'Owned-Files Boundary Check (Host-Observed):');
    for (const f of boundaryCheck.outOfBoundsFiles || []) {
      const ro = (boundaryCheck.readOnlyViolations || []).includes(f);
      parts.push(`- OUT-OF-BOUNDS: ${f}${ro ? ' [HIT READ_ONLY_FILES — HIGH SEVERITY]' : ''}`);
    }
    parts.push('Check whether every out-of-bounds change is justified by the task or must be reverted/flagged as an issue.');
  }

  if (hasDelta) {
    parts.push(
      '',
      `Rework Incremental Delta Diff (${deltaDiffInfo.diffRef}) is shown below as the primary inline diff. Full baseline diff artifact remains available at ${diffInfo?.artifactDiffPath || '(unavailable)'} for on-demand read_file re-check.`,
    );
  }

  const activeFiles = Array.isArray(activeDiff?.manifest?.files) ? activeDiff.manifest.files : [];
  const gateStatuses = new Set(['per_file_truncated', 'omitted', 'manifest_only']);
  const truncatedP0 = activeFiles
    .filter((f) => Number(f?.tier) === 0 && gateStatuses.has(f?.inlineStatus))
    .map((f) => f.path);
  if (truncatedP0.length > 0) {
    parts.push(
      '',
      'REQUIRED INSPECTION (Truncated P0 Files):',
      'The following P0/owned core files were truncated or omitted from the inline diff. Before setting verdict="PASS", you MUST inspect each file via read_file (on the file or the full diff artifact below) or a read-only shell command (e.g. git diff <ref> -- <file>); otherwise the host coverage gate will reject PASS:',
      ...truncatedP0.map((f) => `- ${f}`),
      activeDiff?.artifactDiffPath ? `Full diff artifact: ${activeDiff.artifactDiffPath}` : '',
    );
  }

  parts.push(
    '',
    'Git Status:',
    activeDiff.statusShort || '(clean / non-git)',
    '',
    'Git Diff Stat:',
    activeDiff.diffStat || '(none)',
  );

  if (activeDiff.status === 'git_error') {
    parts.push(
      '',
      `[GIT_DIFF_ERROR] git diff collection failed (${activeDiff.diffError || 'unknown error'}). Do NOT assume no changes; inspect the workspace directly with read_file / git status.`,
    );
  }
  if (activeDiff.source === 'non_git_snapshot') {
    parts.push(
      '',
      `Non-Git Snapshot Diff Status: ${activeDiff.status} (coverage=${activeDiff.manifest?.coverage || 'unknown'}, mode=${activeDiff.manifest?.mode || 'manifest_only'})`,
    );
  }
  if (activeDiff.artifactDiffPath) {
    parts.push('', `Full Redacted Diff Artifact: ${activeDiff.artifactDiffPath}`);
  }
  if (Array.isArray(activeDiff.manifest?.files) && activeDiff.manifest.files.length > 0) {
    parts.push('', hasDelta ? 'Delta File Change Manifest:' : 'File Change Manifest:');
    for (const f of activeDiff.manifest.files.slice(0, 120)) {
      parts.push(`- [tier=${f.tier}] ${f.path} (change=${f.changeType || 'modified'}, inline=${f.inlineStatus})`);
    }
  }

  parts.push('', hasDelta ? 'Rework Incremental Delta Diff:' : 'Git Diff / Change Diff:', activeDiff.diffText);

  return parts.join('\n');
}

export async function runAgyGrill({ cwd, task, repoInfo, grillConversationId, answer, round, maxRounds, skipRemaining, repoMap = '', config, signal, classifyAbort, onProgress, onEvent }) {
  const prompt = buildGrillPrompt({ task, cwd, repoInfo, answer, round, maxRounds, skipRemaining, repoMap });
  return await runAgyStructured({
    agyBin: config.agyBin,
    cwd,
    prompt,
    model: config.planModel,
    schema: GRILL_OUTPUT_SCHEMA,
    resumeConversationId: round > 1 ? grillConversationId : null,
    timeoutMs: config.timeoutMs,
    readOnlyPolicy: config.readOnlyPolicy,
    allowSshInspect: config.allowSshInspect,
    signal,
    classifyAbort,
    onProgress,
    onEvent,
  });
}

export async function runAgyPlan({
  cwd,
  task,
  context,
  repoInfo,
  intentBrief,
  boostMode,
  resumeConversationId,
  repoMap = '',
  computeProfile = 'balanced',
  modelConstraints = [],
  priorHandoff = null,
  config,
  signal,
  classifyAbort,
  onProgress,
  onEvent,
}) {
  const prompt = buildPlanPrompt({
    task,
    cwd,
    context,
    repoInfo,
    intentBrief,
    boostMode: Boolean(boostMode),
    resumedFromGrill: Boolean(resumeConversationId),
    repoMap,
    computeProfile,
    modelConstraints,
    priorHandoff,
  });
  return await runAgyStructured({
    agyBin: config.agyBin,
    cwd,
    prompt,
    model: config.planModel,
    schema: PLAN_OUTPUT_SCHEMA,
    resumeConversationId: resumeConversationId || null,
    timeoutMs: config.timeoutMs,
    readOnlyPolicy: config.readOnlyPolicy,
    allowSshInspect: config.allowSshInspect,
    signal,
    classifyAbort,
    onProgress,
    onEvent,
  });
}

export async function runAgyAudit({ run, verificationSummary, executionNotes, diffInfo, deltaDiffInfo = null, boundaryCheck = null, auditSessionMode, boostMode, extraReadPaths, config, signal, classifyAbort, onProgress, onEvent }) {
  const isReworkRound = run.auditRound > 1 && Boolean(run.auditConversationId);
  let resumeConversationId = null;
  if (isReworkRound) {
    resumeConversationId = run.auditConversationId;
  } else if (auditSessionMode === 'resume_plan' && run.planConversationId) {
    resumeConversationId = run.planConversationId;
  }

  const prompt = buildAuditPrompt({
    run,
    verificationSummary,
    executionNotes,
    diffInfo,
    deltaDiffInfo,
    boundaryCheck,
    isReworkRound,
    boostMode: Boolean(boostMode ?? run.boostMode),
  });

  return await runAgyStructured({
    agyBin: config.agyBin,
    cwd: run.workDir,
    prompt,
    model: config.auditModel,
    schema: AUDIT_OUTPUT_SCHEMA,
    resumeConversationId,
    timeoutMs: config.timeoutMs,
    readOnlyPolicy: config.readOnlyPolicy,
    allowSshInspect: config.allowSshInspect,
    extraReadPaths: Array.isArray(extraReadPaths) ? extraReadPaths : [],
    signal,
    classifyAbort,
    onProgress,
    onEvent,
  });
}

export const ALLOWED_CHECKPOINT_ARTIFACT_EXT_RE = /\.(?:png|jpe?g|webp|gif|md|txt|json|log|svg|html|css)$/i;

function isInsideRoot(targetPath, rootPath) {
  const rel = path.relative(rootPath, targetPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Sanitize artifact/reference paths passed to mid-flight checkpoint review.
 * Rejects sensitive filenames, disallowed extensions, traversal/symlink escapes
 * out of allowed roots (for relative paths), missing or oversized files, and caps count.
 */
export function sanitizeCheckpointArtifactPaths(
  rawPaths,
  { workDir, extraRoots = [], maxPaths = 8, maxBytes = 10 * 1024 * 1024 } = {},
) {
  const list = Array.isArray(rawPaths) ? rawPaths : [];
  const resolvedWorkDir = path.resolve(workDir || process.cwd());
  let realWorkDir = resolvedWorkDir;
  try {
    realWorkDir = fs.realpathSync.native(resolvedWorkDir);
  } catch {
    // keep resolvedWorkDir
  }
  const allowedRoots = [resolvedWorkDir, realWorkDir];
  for (const r of Array.isArray(extraRoots) ? extraRoots : []) {
    if (typeof r !== 'string' || !r.trim()) continue;
    const abs = path.resolve(r.trim());
    allowedRoots.push(abs);
    try {
      allowedRoots.push(fs.realpathSync.native(abs));
    } catch {
      // keep abs
    }
  }
  const extraReadDirSet = new Set();
  const validPaths = [];
  const seen = new Set();
  const rejectedPaths = [];

  for (const raw of list) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const trimmed = raw.trim();
    if (validPaths.length >= maxPaths) {
      rejectedPaths.push({ path: trimmed, reason: 'max_paths_exceeded' });
      continue;
    }
    if (SENSITIVE_NAME_RE.test(trimmed.replace(/\\/g, '/'))) {
      rejectedPaths.push({ path: trimmed, reason: 'sensitive_filename' });
      continue;
    }
    if (!ALLOWED_CHECKPOINT_ARTIFACT_EXT_RE.test(trimmed)) {
      rejectedPaths.push({ path: trimmed, reason: 'disallowed_extension' });
      continue;
    }

    const isAbs = path.isAbsolute(trimmed);
    const candidate = isAbs ? path.resolve(trimmed) : path.resolve(resolvedWorkDir, trimmed);
    if (!isAbs) {
      // Relative path must not escape workDir/extraRoots even before symlink resolution
      const lexicalOk = allowedRoots.some((root) => isInsideRoot(candidate, root));
      if (!lexicalOk) {
        rejectedPaths.push({ path: trimmed, reason: 'path_traversal' });
        continue;
      }
    }

    if (!fs.existsSync(candidate)) {
      rejectedPaths.push({ path: trimmed, reason: 'not_found' });
      continue;
    }
    let realPath;
    try {
      realPath = fs.realpathSync.native(candidate);
      const st = fs.statSync(realPath);
      if (!st.isFile()) {
        rejectedPaths.push({ path: trimmed, reason: 'not_a_file' });
        continue;
      }
      if (st.size > maxBytes) {
        rejectedPaths.push({ path: trimmed, reason: 'file_too_large' });
        continue;
      }
    } catch {
      rejectedPaths.push({ path: trimmed, reason: 'unreadable' });
      continue;
    }

    if (SENSITIVE_NAME_RE.test(realPath.replace(/\\/g, '/'))) {
      rejectedPaths.push({ path: trimmed, reason: 'sensitive_filename' });
      continue;
    }
    if (!isAbs) {
      const realOk = allowedRoots.some((root) => isInsideRoot(realPath, root));
      if (!realOk) {
        rejectedPaths.push({ path: trimmed, reason: 'symlink_escape' });
        continue;
      }
    }

    if (seen.has(realPath)) continue;
    seen.add(realPath);
    validPaths.push(realPath);

    // Deduplicate parent directory for extraReadPaths when outside workDir
    if (!allowedRoots.some((root) => isInsideRoot(realPath, root))) {
      extraReadDirSet.add(path.dirname(realPath));
    }
  }

  return {
    validPaths,
    rejectedPaths,
    extraReadDirs: [...extraReadDirSet],
  };
}

export const VISUAL_IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif)$/i;
const VISUAL_ARTIFACT_DIR_RE = /(?:^|\/)(?:reviews?|screenshots?|captures?|crops?|renders?|visual|e2e|playwright|verify|artifacts?|previews?|snapshots?|test-results)\b/i;
const VISUAL_ARTIFACT_NAME_RE = /(?:screenshot|capture|crop|render|preview|after|before|e2e|visual|screen|encounter|title|world|manor|pets|^\d{2}-)/i;
const VISUAL_STATIC_ASSET_EXCLUDE_RE = /(?:^|\/)(?:node_modules|textures?|sprites?|icons?|favicons?)\/|(?:^|\/)(?:favicon|apple-touch-icon|logo|icon)(?:[-_.]\w+)?\.(?:png|jpe?g|webp|gif)$/i;
const VISUAL_CROP_HINT_RE = /(?:^|\/)crops?\/|crop|closeup|zoom|detail|label/i;

function pickEvenlySpaced(items, limit) {
  if (items.length <= limit) return [...items];
  if (limit <= 0) return [];
  if (limit === 1) return [items[0]];
  const out = [];
  const used = new Set();
  for (let i = 0; i < limit; i++) {
    const idx = Math.round((i * (items.length - 1)) / (limit - 1));
    if (!used.has(idx)) {
      used.add(idx);
      out.push(items[idx]);
    }
  }
  return out;
}

/**
 * Discover and prioritize newly produced screenshot/crop artifacts from a wave's
 * changed files for host-enforced first-visual-wave mid-flight review.
 * Excludes static app icons/textures/favicons, prioritizes high-signal crops plus
 * evenly spaced full screenshots, and runs all paths through `sanitizeCheckpointArtifactPaths`.
 */
export function discoverWaveVisualArtifacts({
  workDir,
  changedFiles = [],
  explicitArtifactPaths = [],
  extraRoots = [],
  maxPaths = 8,
} = {}) {
  const cap = Number.isFinite(maxPaths) && maxPaths > 0 ? Math.min(12, Math.round(maxPaths)) : 8;
  const explicitValid = Array.isArray(explicitArtifactPaths) && explicitArtifactPaths.length > 0
    ? sanitizeCheckpointArtifactPaths(explicitArtifactPaths, { workDir, extraRoots, maxPaths: cap })
    : { validPaths: [], rejectedPaths: [], extraReadDirs: [] };

  const candidates = [];
  const seenRel = new Set();
  for (const raw of Array.isArray(changedFiles) ? changedFiles : []) {
    const rel = String(raw || '').replace(/\\/g, '/').replace(/^\.\//, '').trim();
    if (!rel || seenRel.has(rel)) continue;
    if (!VISUAL_IMAGE_EXT_RE.test(rel)) continue;
    if (VISUAL_STATIC_ASSET_EXCLUDE_RE.test(rel)) continue;
    const base = path.posix.basename(rel);
    if (!VISUAL_ARTIFACT_DIR_RE.test(rel) && !VISUAL_ARTIFACT_NAME_RE.test(base)) continue;
    seenRel.add(rel);
    candidates.push(rel);
  }
  candidates.sort((a, b) => a.localeCompare(b));

  const crops = candidates.filter((p) => VISUAL_CROP_HINT_RE.test(p));
  const fullShots = candidates.filter((p) => !VISUAL_CROP_HINT_RE.test(p));

  const remainingSlots = Math.max(0, cap - explicitValid.validPaths.length);
  const cropQuota = crops.length > 0
    ? Math.min(crops.length, fullShots.length > 0 ? Math.ceil(remainingSlots / 2) : remainingSlots)
    : 0;
  const fullQuota = Math.max(0, remainingSlots - cropQuota);
  const selectedCrops = pickEvenlySpaced(crops, cropQuota);
  const selectedFull = pickEvenlySpaced(fullShots, fullQuota);
  let orderedRaw = [...selectedCrops, ...selectedFull];
  if (orderedRaw.length < remainingSlots) {
    const pickedSet = new Set(orderedRaw);
    for (const c of candidates) {
      if (orderedRaw.length >= remainingSlots) break;
      if (!pickedSet.has(c)) {
        pickedSet.add(c);
        orderedRaw.push(c);
      }
    }
  }

  const autoSan = orderedRaw.length > 0
    ? sanitizeCheckpointArtifactPaths(orderedRaw, { workDir, extraRoots, maxPaths: remainingSlots })
    : { validPaths: [], rejectedPaths: [], extraReadDirs: [] };

  const validPaths = [...new Set([...explicitValid.validPaths, ...autoSan.validPaths])].slice(0, cap);
  return {
    totalDiscovered: candidates.length,
    validPaths,
    rejectedPaths: [...explicitValid.rejectedPaths, ...autoSan.rejectedPaths],
    extraReadDirs: [...new Set([...explicitValid.extraReadDirs, ...autoSan.extraReadDirs])],
  };
}

/** Build prompt for event-driven mid-flight checkpoint review (read-only, visual + semantic). */
export function buildCheckpointReviewPrompt({
  run,
  wave,
  trigger = 'manual',
  waveSummary = '',
  verifyNotes = '',
  errorContext = '',
  artifactPaths = [],
  referencePaths = [],
  diffInfo = null,
  boundaryCheck = null,
}) {
  const effectivePlan = getEffectivePlan(run) || run.plan || {};
  const allArtifacts = Array.isArray(artifactPaths) ? artifactPaths : [];
  const allRefs = Array.isArray(referencePaths) ? referencePaths : [];
  const hasVisual = [...allArtifacts, ...allRefs].some((p) => VISUAL_IMAGE_EXT_RE.test(String(p || '')));

  const parts = [
    `You are conducting an event-driven mid-flight checkpoint review at Wave ${wave} (trigger=${trigger}) for an ongoing DSH swarm task.`,
    'IMPORTANT RULES:',
    '1. Stay strictly READ-ONLY. Inspect every listed artifact/reference file using `read_file` before deciding. NEVER edit workspace files or run mutating commands.',
    hasVisual
      ? [
          '2. Visual verification is REQUIRED (dual-table audit): read every listed screenshot/crop via `read_file` and populate BOTH tables in `visual_checks`:',
          '   - **Table A (`visual_checks.baseline_regression` · 相对基线不退化)**: compare current frames side-by-side against any listed reference frames for newly introduced regressions (new occlusion, missing textures, blown-out/dark lighting, ghost/duplicate meshes, broken layout or text truncation). If no reference frames are supplied, record a row with `status="N/A"` and NEVER skip Table B.',
          '   - **Table B (`visual_checks.absolute_ux_baseline` · 绝对体验底线)**: audit independently regardless of whether baseline already had defects — MUST check:',
          '     (a) 穿模与重影（Clipping / Ghost Mesh）: double eyes / four-eyed characters, overlapping legacy + custom meshes, limbs/props intersecting terrain or UI;',
          '     (b) 空间净空与对齐（Clearance & Alignment）: skewed/tilted gates, floating rivets/ticks/bridges, cramped or obstructed interactive zones;',
          '     (c) 底座与地面杂物（Base Clutter & Floating Props）: rocks, stumps, grass blades poking into play pads, 2D stickers masquerading as 3D;',
          '     (d) 光影构图与可读性（Lighting / Framing / Readability）: clear focal subject, legible HUD cards without occluding core 3D targets.',
          '   - Any confirmed clipping, ghost mesh, severe skew/floating, or activity-zone clutter MUST be marked `FAIL` (or `WARN`) in Table B and listed in `findings` — NEVER excuse it as "unchanged from baseline".',
        ].join('\n')
      : '2. Inspect all listed artifacts and workspace evidence thoroughly before deciding (leave `visual_checks.baseline_regression` and `visual_checks.absolute_ux_baseline` as empty arrays `[]` when no images are reviewed).',
    '3. Anti-oscillation rule: default to `verdict="CONTINUE"` and `steer_prompt=""` if the wave is on track with zero visual FAIL / blocker defects. Use `verdict="STEER"` when visual quality (including any Table B absolute UX baseline FAIL), product direction, or interface contract clearly drifted and mid-flight steering + `suggested_amendment` will fix it. Use `verdict="HALT"` only for severe blockers (repeated outages/deadlocks, broken architecture, destructive risk).',
    '4. When `verdict` is `STEER` or `HALT`, write a crisp, directly copy-pasteable Chinese `steer_prompt` for the DSH Lead Coordinator and fill `suggested_amendment` (empty strings/arrays/0 where no amendment is needed).',
    '5. Write summary/diagnosis/findings/visual_checks/steer_prompt in concise Chinese, and return ONLY valid JSON conforming strictly to the required JSON schema.',
    '',
    `Working directory: ${run.workDir}`,
    `Original User Task:\n${run.task}`,
    '',
    'Effective Plan Summary & Acceptance Criteria:',
    JSON.stringify({
      summary: effectivePlan?.summary,
      execution_mode: effectivePlan?.execution_mode,
      milestone_stop_after_wave: effectivePlan?.milestone_stop_after_wave || 0,
      interface_contracts: effectivePlan?.interface_contracts,
      acceptance_criteria: effectivePlan?.acceptance_criteria,
      skipped_task_ids: effectivePlan?.skippedTaskIds || [],
    }, null, 2),
  ];

  if (waveSummary && String(waveSummary).trim()) {
    parts.push('', `Wave ${wave} Summary:\n${String(waveSummary).trim()}`);
  }
  if (verifyNotes && String(verifyNotes).trim()) {
    parts.push('', `Wave ${wave} Verification Notes:\n${String(verifyNotes).trim()}`);
  }
  if (errorContext && String(errorContext).trim()) {
    parts.push('', `Error / Incident Context (repeated failures):\n${String(errorContext).trim()}`);
  }

  if (allArtifacts.length > 0) {
    parts.push('', 'Latest Wave Artifacts / Screenshots to Inspect via read_file:');
    for (const p of allArtifacts) parts.push(`- ${p}`);
  }
  if (allRefs.length > 0) {
    parts.push('', 'Reference Visuals / Target Specs for Side-by-Side Comparison via read_file:');
    for (const p of allRefs) parts.push(`- ${p}`);
  }

  if (boundaryCheck && (boundaryCheck.outOfBoundsFiles?.length > 0 || boundaryCheck.readOnlyViolations?.length > 0)) {
    parts.push('', 'Owned-Files Boundary Check (Host-Observed):');
    for (const f of boundaryCheck.outOfBoundsFiles || []) {
      const ro = (boundaryCheck.readOnlyViolations || []).includes(f);
      parts.push(`- OUT-OF-BOUNDS: ${f}${ro ? ' [HIT READ_ONLY_FILES]' : ''}`);
    }
  }

  if (diffInfo && diffInfo.diffStat) {
    parts.push('', 'Wave Diff Stat:', diffInfo.diffStat);
    if (Array.isArray(diffInfo.changedFiles) && diffInfo.changedFiles.length > 0) {
      parts.push('Changed Files:', diffInfo.changedFiles.slice(0, 60).join(', '));
    }
  }

  return parts.join('\n');
}

export async function runAgyCheckpointReview({
  run,
  wave,
  trigger = 'manual',
  waveSummary = '',
  verifyNotes = '',
  errorContext = '',
  artifactPaths = [],
  referencePaths = [],
  diffInfo = null,
  boundaryCheck = null,
  extraReadPaths = [],
  config,
  signal,
  classifyAbort,
  onProgress,
  onEvent,
}) {
  const prompt = buildCheckpointReviewPrompt({
    run,
    wave,
    trigger,
    waveSummary,
    verifyNotes,
    errorContext,
    artifactPaths,
    referencePaths,
    diffInfo,
    boundaryCheck,
  });
  const model = config.checkpointReviewModel || config.auditModel || config.planModel;
  const reviewTimeout = Math.min(Number(config.timeoutMs) || 900_000, 180_000);
  return await runAgyStructured({
    agyBin: config.agyBin,
    cwd: run.workDir,
    prompt,
    model,
    schema: CHECKPOINT_REVIEW_SCHEMA,
    resumeConversationId: null,
    timeoutMs: reviewTimeout,
    readOnlyPolicy: config.readOnlyPolicy,
    allowSshInspect: config.allowSshInspect,
    extraReadPaths: Array.isArray(extraReadPaths) ? extraReadPaths : [],
    signal,
    classifyAbort,
    onProgress,
    onEvent,
  });
}
