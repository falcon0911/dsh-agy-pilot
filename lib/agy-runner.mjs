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
import { AUDIT_OUTPUT_SCHEMA, GRILL_OUTPUT_SCHEMA, PLAN_OUTPUT_SCHEMA } from './schemas.mjs';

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
          onProgress(stepSummary);
          if (su.tool_name === 'read_file' || su.tool_name === 'view_file') {
            const readPath = p.Path || p.AbsolutePath || p.path || p.file_path || p.FilePath || '';
            if (typeof readPath === 'string' && readPath.trim()) {
              observedReadFilesSet.add(readPath.trim());
            }
          }
          const dedupKey = `${su.step_id || ''}:${su.tool_name}:${shortTarget}`;
          if (!seenToolStarts.has(dedupKey)) {
            seenToolStarts.add(dedupKey);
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
export function buildPlanPrompt({ task, cwd, context, repoInfo, intentBrief, boostMode, resumedFromGrill, repoMap = '' }) {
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
  ];

  if (boostMode) {
    parts.push(
      '6. BOOST MODE ACTIVE (/boost): Think from multiple perspectives before decomposing — compare at least two architectural approaches internally, perform a pre-mortem of the top failure modes / race conditions / rollback hazards, surface hidden constraints in `risks`, and require strict end-to-end verification in `global_verify_cmds` and `acceptance_criteria`.',
    );
  }

  parts.push(
    '',
    `Workspace directory: ${cwd}`,
    `Git info: isGit=${Boolean(repoInfo?.isGit)}, track=${repoInfo?.track || 'non_git'}, branch=${repoInfo?.branch || 'N/A'}`,
  );

  if (!resumedFromGrill && repoMap && String(repoMap).trim()) {
    parts.push('', 'Pre-scanned Workspace Repo Map (read-only snapshot; verify details with read_file):', String(repoMap).trim());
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
    '2. Do NOT rubber-stamp. Check every acceptance criterion, interface contract, edge case, security rule (no hardcoded secrets, no loopback auth bypass), and whether verification commands actually passed.',
    '3. Set verdict="PASS" and next_action="deliver" ONLY when all acceptance criteria are met and there are zero blocker/major issues. Otherwise set verdict="NEEDS_FIX", list concrete issues with exact file paths and actionable fix_hint, and set next_action="rework_targeted".',
    '4. Write summary/descriptions/fix_hints in concise Chinese, and return ONLY valid JSON conforming strictly to the required JSON schema.',
  ];

  if (boostMode) {
    parts.push(
      '5. BOOST AUDIT MODE (/boost): Apply adversarial red-team review — actively hunt for silent regressions, concurrency/race bugs, missing error handling, incomplete rollback/cleanup paths, and security boundary gaps.',
    );
  }

  parts.push(
    '',
    `Working directory: ${run.workDir}`,
    `Original User Task:\n${run.task}`,
    '',
    'Architect Plan Summary & Acceptance Criteria:',
    JSON.stringify({
      summary: run.plan?.summary,
      execution_mode: run.plan?.execution_mode,
      interface_contracts: run.plan?.interface_contracts,
      acceptance_criteria: run.plan?.acceptance_criteria,
      global_verify_cmds: run.plan?.global_verify_cmds,
    }, null, 2),
    '',
    'Verification Outputs Reported by DSH:',
    verificationSummary || '(None provided)',
  );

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

export async function runAgyPlan({ cwd, task, context, repoInfo, intentBrief, boostMode, resumeConversationId, repoMap = '', config, signal, classifyAbort, onProgress, onEvent }) {
  const prompt = buildPlanPrompt({
    task,
    cwd,
    context,
    repoInfo,
    intentBrief,
    boostMode: Boolean(boostMode),
    resumedFromGrill: Boolean(resumeConversationId),
    repoMap,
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
