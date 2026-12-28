/**
 * Deterministic D0 Lead Coordinator guardrails for `swarm_parallel` runs:
 * 1. Hard write guard (`ctx.tools.guard`) blocking D0 Lead from mutating worker-owned
 *    or business source files (exempts D1/D2 subagents, docs/briefs, `/tmp`, and `git commit`).
 * 2. Zero-overhead consecutive source-read early brake (`tools/post-execute`) that injects
 *    zero bytes on healthy turns and only nudges D0 Lead if it consecutively reads >= threshold
 *    source files directly.
 *
 * Pure Node builtins + `pathsOverlap` from `./schemas.mjs` (zero external deps).
 *
 * @module dsh-agy-pilot/lib/lead-guard
 */

import os from 'node:os';
import path from 'node:path';
import { pathsOverlap } from './schemas.mjs';

export const LEAD_WRITE_GUARD_MODES = Object.freeze(['block', 'warn', 'off']);

export const LEAD_MUTATE_TOOLS = new Set([
  'write',
  'write_file',
  'edit',
  'edit_file',
  'apply_patch',
  'patch',
  'delete_file',
  'move_file',
  'str_replace_editor',
]);

export const LEAD_SHELL_TOOLS = new Set(['bash', 'pwsh', 'run_command']);

export const LEAD_READ_TOOLS = new Set(['read', 'read_file', 'view_file']);

export const LEAD_DISPATCH_RESET_TOOLS = new Set([
  'subagent',
  'subagent_fork',
  'agy_wave_checkpoint',
  'agy_audit',
  'agy_amend_plan',
  'agy_plan',
  'agy_confirm_plan',
]);

const SOURCE_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.go', '.rs', '.java', '.kt', '.swift',
  '.c', '.cpp', '.cc', '.h', '.hpp', '.cs', '.rb', '.php',
  '.vue', '.svelte', '.css', '.scss', '.less', '.html', '.htm',
  '.sql', '.glsl', '.wgsl', '.sh', '.bash', '.zsh',
  '.json', '.yaml', '.yml', '.toml', '.xml', '.gradle',
  '.proto', '.graphql', '.dart', '.lua',
]);

const SOURCE_PREFIXES = [
  'src/',
  'lib/',
  'app/',
  'web/',
  'client/',
  'server/',
  'packages/',
  'tests/',
  'test/',
  'scripts/',
  'android/',
  'ios/',
];

const ALLOWED_DOC_DIRS = [
  'docs/',
  'reviews/',
  'handoff/',
  '.dsh/',
  'memory/',
  'reports/',
];

const ALLOWED_DOC_EXTS = new Set(['.md', '.mdx', '.txt', '.log', '.rst', '.adoc']);
const ALLOWED_DOC_BASENAME_RE = /^(?:readme|changelog|license|models_license|handoff|evolution_log)(?:\..*)?$|^\.gitignore$/i;

function dedupStrings(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const s = String(item || '').trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

/**
 * Mirror DSH 0.4 `@deepseek-ai/dsh-subagent/depth` delegation-depth accounting.
 * Returns `null` when no agent object is present (standalone call, never blocked).
 * `0` = D0 Lead Coordinator; `>= 1` = D1/D2 subagent or grandchild.
 */
export function getAgentDelegationDepth(agent) {
  if (!agent || typeof agent !== 'object') return null;
  const header = (agent.session && (agent.session.header || agent.session)) || {};
  const opts = agent.options || {};
  const rawHeader = Number.isSafeInteger(header.delegationDepth) && header.delegationDepth >= 0
    ? header.delegationDepth
    : 0;
  const rawOpt = Number.isSafeInteger(opts.subagentDepth) && opts.subagentDepth >= 0
    ? opts.subagentDepth
    : 0;
  const legacyChild = Boolean(
    header.origin === 'subagent' ||
    header.parentSession ||
    header.parentSessionId ||
    header.parentId ||
    agent.session?.parentSessionId ||
    agent.session?.parentId ||
    agent.session?.role === 'subagent' ||
    agent.role === 'subagent'
  );
  return Math.max(rawHeader, rawOpt, legacyChild ? 1 : 0);
}

/**
 * Extract target paths from DSH `apply_patch` plain-text patch input
 * (`*** Add File:`, `*** Update File:`, `*** Delete File:`, `*** Move to:`, unified `---`/`+++`).
 */
export function extractApplyPatchPaths(patchText) {
  if (typeof patchText !== 'string' || !patchText.trim()) return [];
  const found = [];
  const lines = patchText.split(/\r?\n/);
  const headerRe = /^\*\*\*\s+(?:Add File|Update File|Delete File|Move to):\s*(.+)$/i;
  const unifiedRe = /^(?:---|\+\+\+)\s+(?:[ab]\/)?([^\t\r\n]+)/;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    let m = headerRe.exec(line);
    if (m) {
      const p = m[1].trim().replace(/^["']|["']$/g, '');
      if (p && p !== '/dev/null' && p !== 'a/dev/null' && p !== 'b/dev/null') {
        found.push(p);
      }
      continue;
    }
    m = unifiedRe.exec(line);
    if (m) {
      const p = m[1].trim().replace(/^["']|["']$/g, '');
      if (p && p !== '/dev/null') {
        found.push(p);
      }
    }
  }
  return dedupStrings(found);
}

/**
 * Extract target file paths for a mutating or read tool call.
 */
export function extractToolTargetPaths(toolName, rawArgs) {
  const name = String(toolName || '');
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

  if (name === 'str_replace_editor') {
    if (String(args.command || '').toLowerCase() === 'view') return [];
    const single = [args.path, args.file_path, args.filePath].filter((v) => typeof v === 'string' && v.trim());
    return dedupStrings(single);
  }

  if (name === 'apply_patch' || name === 'patch') {
    const fromPatch = extractApplyPatchPaths(args.input || args.patch || '');
    const direct = [args.path, args.file_path, args.filePath].filter((v) => typeof v === 'string' && v.trim());
    return dedupStrings([...fromPatch, ...direct]);
  }

  const candidates = [
    args.file_path,
    args.path,
    args.filePath,
    args.target_file,
    args.targetPath,
    args.Path,
    args.destination,
    args.dest,
    args.source,
    args.src,
  ].filter((v) => typeof v === 'string' && v.trim());
  return dedupStrings(candidates);
}

/**
 * Parse one shell word starting at `start` in `cmd`. Returns `{ value, next }`.
 */
function readShellWord(cmd, start) {
  let i = start;
  while (i < cmd.length && /\s/.test(cmd[i])) i++;
  if (i >= cmd.length) return { value: '', next: i };
  let out = '';
  while (i < cmd.length) {
    const ch = cmd[i];
    if (/\s/.test(ch) || ch === ';' || ch === '|' || ch === '&' || ch === '>' || ch === '<') break;
    if (ch === '"' || ch === "'") {
      const q = ch;
      i++;
      while (i < cmd.length && cmd[i] !== q) {
        if (cmd[i] === '\\' && q === '"' && i + 1 < cmd.length) {
          out += cmd[i + 1];
          i += 2;
          continue;
        }
        out += cmd[i++];
      }
      if (i < cmd.length) i++;
      continue;
    }
    if (ch === '\\' && i + 1 < cmd.length) {
      out += cmd[i + 1];
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return { value: out, next: i };
}

function isIgnoredTempTarget(p) {
  if (!p) return true;
  const t = String(p).trim();
  if (!t) return true;
  if (t === '/dev/null' || t === '/dev/stderr' || t === '/dev/stdout' || t === '&1' || t === '&2' || t === '-' || t === '--') return true;
  if (t.startsWith('/tmp/') || t === '/tmp' || t.startsWith('/private/tmp/') || t === '/private/tmp') return true;
  return false;
}

/**
 * Extract candidate paths written/patched by a shell command via `bash`/`pwsh`/`run_command`.
 * Uses quote-aware scanning so harmless commands like `git commit -m "fix cp > bug"` never match.
 */
export function extractBashWrittenSourcePaths(command) {
  if (typeof command !== 'string' || !command.trim()) return [];
  const cmd = command;
  const found = [];

  // 1. Quote-aware single pass for unquoted shell redirections, tee, sed -i, perl -i, cp/mv destinations
  // Split into segments by unquoted `;`, `\n`, `&&`, `||`, `|`, `&`
  const segments = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && quote === '"' && i + 1 < cmd.length) {
        cur += cmd[++i];
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if ((ch === '&' && cmd[i + 1] === '&') || (ch === '|' && cmd[i + 1] === '|')) {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
      i++;
      continue;
    }
    if (ch === ';' || ch === '\n' || ch === '|') {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) segments.push(cur.trim());

  for (const seg of segments) {
    // Check unquoted redirection `>` / `>>` in this segment
    let q = null;
    for (let i = 0; i < seg.length; i++) {
      const ch = seg[i];
      if (q) {
        if (ch === '\\' && q === '"' && i + 1 < seg.length) {
          i++;
          continue;
        }
        if (ch === q) q = null;
        continue;
      }
      if (ch === '"' || ch === "'") {
        q = ch;
        continue;
      }
      if (ch === '>' && seg[i + 1] === '>') {
        const prev = i > 0 ? seg[i - 1] : '';
        const { value } = readShellWord(seg, i + 2);
        if (prev === '&' && value.startsWith('/')) {
          // `&> file`
          found.push(value);
        } else if (prev !== '&') {
          // `>` or `1>` or `2>`; skip `2>&1` (value starts with `&`)
          if (!value.startsWith('&')) found.push(value);
        }
        i += 1;
      } else if (ch === '>') {
        const prev = i > 0 ? seg[i - 1] : '';
        const { value } = readShellWord(seg, i + 1);
        if (prev === '&' && value.startsWith('/')) {
          found.push(value);
        } else if (prev !== '&') {
          if (!value.startsWith('&')) found.push(value);
        }
      }
    }

    // Tokenize segment quote-aware for command-level writers
    const tokens = [];
    let pos = 0;
    while (pos < seg.length) {
      while (pos < seg.length && /\s/.test(seg[pos])) pos++;
      if (pos >= seg.length) break;
      const { value, next } = readShellWord(seg, pos);
      if (next === pos) {
        pos++;
        continue;
      }
      tokens.push(value);
      pos = next;
    }
    if (tokens.length === 0) continue;
    // Strip leading env assignments (FOO=bar) and wrappers (command, env, sudo, xargs)
    let cmdIdx = 0;
    while (cmdIdx < tokens.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[cmdIdx]) || ['command', 'env', 'nice', 'time', 'nohup', 'sudo'].includes(tokens[cmdIdx]))) {
      cmdIdx++;
    }
    const bin = path.basename(tokens[cmdIdx] || '');
    const rest = tokens.slice(cmdIdx + 1);

    if (bin === 'tee') {
      for (const tok of rest) {
        if (!tok.startsWith('-')) found.push(tok);
      }
    } else if (bin === 'sed') {
      const hasInPlace = rest.some((t) => t === '-i' || /^-[a-zA-Z]*i/.test(t));
      if (hasInPlace) {
        const nonFlag = rest.filter((t) => !t.startsWith('-') && t.length > 0);
        // Drop leading empty `''` (macOS sed -i '') and script/expression argument
        const p0 = rest.indexOf('-i') >= 0 ? rest.indexOf('-i') + 1 : 0;
        const afterI = rest.slice(p0);
        // If macOS style `( -i '' )`, skip empty arg; then first remaining non-flag is script, rest are files
        const cleaned = afterI.filter((t, idx) => !(idx === 0 && t === ''));
        const skipScript = cleaned[0] && (/^-e$/.test(cleaned[0]) ? 2 : 1);
        for (const f of cleaned.slice(typeof skipScript === 'number' ? skipScript : 1)) {
          if (f && !f.startsWith('-')) found.push(f);
        }
        // Also if `-e expr` used, files after `-e expr`
        if (rest.includes('-e')) {
          const ei = rest.indexOf('-e');
          for (const f of rest.slice(ei + 2)) {
            if (f && !f.startsWith('-')) found.push(f);
          }
        }
      }
    } else if (bin === 'perl') {
      const hasInPlace = rest.some((t) => /^-[a-zA-Z]*i/.test(t));
      if (hasInPlace) {
        const ep = rest.findIndex((t) => t === '-e' || /^-[a-zA-Z]*e[A-Za-z]*$/.test(t));
        const start = ep >= 0 ? ep + 2 : 1;
        for (const f of rest.slice(start)) {
          if (f && !f.startsWith('-')) found.push(f);
        }
      }
    } else if (bin === 'cp' || bin === 'mv') {
      const nonFlag = rest.filter((t) => !t.startsWith('-'));
      if (nonFlag.length >= 2) {
        found.push(nonFlag[nonFlag.length - 1]);
      }
    }
  }

  // 2. Inline python / node script writes (`open('src/a.ts', 'w')`, `writeFileSync('src/a.ts', ...)`)
  const inlinePatterns = [
    /\bopen\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"][^'"]*[wa][^'"]*['"]/g,
    /\bwriteFileSync\s*\(\s*['"]([^'"]+)['"]/g,
    /\bwriteFile\s*\(\s*['"]([^'"]+)['"]/g,
    /\bPath\s*\(\s*['"]([^'"]+)['"]\s*\)\s*\.write_text\b/g,
  ];
  for (const re of inlinePatterns) {
    let m;
    while ((m = re.exec(cmd)) !== null) {
      if (m[1]) found.push(m[1]);
    }
  }

  return dedupStrings(found.filter((p) => !isIgnoredTempTarget(p)));
}

function normalizeOwnedPattern(p) {
  return String(p || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '');
}

/**
 * Classify a target path relative to the run workspace & effective plan.
 * Priority:
 * 1. Active (non-skipped) worker task's `owned_files` -> protected (owned_by_worker).
 * 2. Allowed Lead doc/coordination paths -> NOT protected (allowed_doc).
 * 3. Source extensions or source dirs -> protected (source_file).
 * 4. Outside workspace (e.g. `/tmp`, `~`) or other non-source paths -> NOT protected.
 */
export function classifyLeadTargetPath(rawPath, { workDir = '', originCwd = '', effectivePlan = null } = {}) {
  const raw = String(rawPath || '').trim();
  if (!raw) return { isProtectedSource: false, rel: '', reason: 'empty' };

  const homeDir = process.env.HOME || os.homedir() || '';
  let expanded = raw;
  if (expanded === '~') {
    expanded = homeDir;
  } else if (expanded.startsWith('~/')) {
    expanded = path.join(homeDir, expanded.slice(2));
  }

  const baseDir = workDir || originCwd || '';
  let abs;
  if (path.isAbsolute(expanded)) {
    abs = path.resolve(expanded);
  } else if (baseDir) {
    abs = path.resolve(baseDir, expanded);
  } else {
    abs = path.resolve(expanded);
  }

  if (!baseDir) {
    return { isProtectedSource: false, rel: '', reason: 'no_base_dir' };
  }
  const baseResolved = path.resolve(baseDir);
  const relRaw = path.relative(baseResolved, abs).replace(/\\/g, '/');
  if (!relRaw || relRaw.startsWith('..') || path.isAbsolute(relRaw)) {
    return { isProtectedSource: false, rel: '', reason: 'outside_workspace' };
  }
  const rel = relRaw.replace(/^\.\//, '');
  if (!rel || rel === '.') {
    return { isProtectedSource: false, rel: '', reason: 'workspace_root' };
  }

  // Priority 1: Active worker owned_files
  const tasks = Array.isArray(effectivePlan?.tasks) ? effectivePlan.tasks : [];
  const skippedSet = new Set((effectivePlan?.skippedTaskIds || []).map((id) => String(id).toUpperCase()));
  for (const task of tasks) {
    if (!task || skippedSet.has(String(task.id || '').toUpperCase())) continue;
    const ownedList = Array.isArray(task.owned_files) ? task.owned_files : [];
    for (const rawOwn of ownedList) {
      const own = normalizeOwnedPattern(rawOwn);
      if (!own) continue;
      const isWildcardAll = own === '*' || own === '**';
      const exactOrPrefix =
        isWildcardAll ||
        rel === own ||
        rel.startsWith(`${own}/`) ||
        pathsOverlap(rel, own);
      if (exactOrPrefix) {
        return { isProtectedSource: true, matchedTaskId: String(task.id || ''), rel, reason: 'owned_by_worker' };
      }
    }
  }

  // Priority 2: Allowed Lead docs / coordination files
  const baseName = path.posix.basename(rel);
  const ext = path.posix.extname(baseName).toLowerCase();
  const inAllowedDocDir = ALLOWED_DOC_DIRS.some((d) => rel.startsWith(d));
  if (inAllowedDocDir || ALLOWED_DOC_EXTS.has(ext) || ALLOWED_DOC_BASENAME_RE.test(baseName)) {
    return { isProtectedSource: false, rel, reason: 'allowed_doc' };
  }

  // Priority 3: Source files / code dirs
  const isSourcePrefix = SOURCE_PREFIXES.some((p) => rel.startsWith(p));
  if (SOURCE_EXTS.has(ext) || isSourcePrefix) {
    return { isProtectedSource: true, matchedTaskId: null, rel, reason: 'source_file' };
  }

  return { isProtectedSource: false, rel, reason: 'other' };
}

function isLeadSwarmExecuting({ agent, run, effectivePlan, mode }) {
  if (mode === 'off') return false;
  if (!run || run.phase !== 'executing') return false;
  const execMode = effectivePlan?.execution_mode || run.plan?.execution_mode || '';
  if (execMode !== 'swarm_parallel') return false;
  const depth = getAgentDelegationDepth(agent);
  return depth === 0;
}

/**
 * Assess whether a tool call is a D0 Lead Coordinator write attempt against worker-owned
 * or business source code during a `swarm_parallel` executing run.
 */
export function assessLeadToolCall({
  toolName,
  rawArgs,
  agent,
  run,
  effectivePlan,
  mode = 'block',
}) {
  if (!isLeadSwarmExecuting({ agent, run, effectivePlan, mode })) {
    return { action: 'allow' };
  }
  const name = String(toolName || '');
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  let candidatePaths = [];

  if (LEAD_MUTATE_TOOLS.has(name)) {
    candidatePaths = extractToolTargetPaths(name, args);
  } else if (LEAD_SHELL_TOOLS.has(name)) {
    const command = [args.command, args.cmd, args.input, args.text].find(
      (v) => typeof v === 'string' && v.trim(),
    ) || '';
    if (!command) return { action: 'allow' };
    candidatePaths = extractBashWrittenSourcePaths(command);
  } else {
    return { action: 'allow' };
  }

  if (candidatePaths.length === 0) return { action: 'allow' };

  const workDir = run.workDir || run.originCwd || '';
  const originCwd = run.originCwd || '';
  for (const cand of candidatePaths) {
    const cls = classifyLeadTargetPath(cand, { workDir, originCwd, effectivePlan });
    if (!cls.isProtectedSource) continue;
    const ownerNote = cls.matchedTaskId ? `（归属任务 ${cls.matchedTaskId} 的 owned_files）` : '';
    const reason =
      `【D0 主控禁写源码护栏】当前 swarm_parallel 执行中，禁止 D0 主控直接通过 ${name} 改写业务源码 \`${cls.rel}\`${ownerNote}。` +
      '请立即通过 subagent / subagent_fork 派发对应子代理，或派一次性 hotfix-* 子代理处理（主控仅负责调度、文档简报、验证与 git commit）。';
    return {
      action: mode === 'warn' ? 'warn' : 'deny',
      code: 'LEAD_WRITE_BLOCKED',
      reason,
      target: { toolName: name, path: cand, ...cls },
    };
  }
  return { action: 'allow' };
}

/**
 * Tracks consecutive source-file reads performed directly by D0 Lead in `swarm_parallel`.
 * Injects zero bytes on healthy turns; emits a single concise brake notice once `streak >= threshold`.
 */
export class LeadReadStreakTracker {
  constructor() {
    this.sessions = new Map();
  }

  _state(sessionId, runId) {
    let st = this.sessions.get(sessionId);
    if (!st || (runId && st.runId && st.runId !== runId)) {
      st = { runId: runId || '', streak: 0, lastWarnedAt: 0, totalWarnings: 0 };
      this.sessions.set(sessionId, st);
    }
    return st;
  }

  recordToolAfter({
    sessionId,
    toolName,
    rawArgs,
    agent,
    run,
    effectivePlan,
    mode = 'block',
    threshold = 3,
  }) {
    if (!isLeadSwarmExecuting({ agent, run, effectivePlan, mode }) || !sessionId) {
      return null;
    }
    const st = this._state(sessionId, run.runId || '');
    const name = String(toolName || '');

    if (LEAD_DISPATCH_RESET_TOOLS.has(name)) {
      st.streak = 0;
      st.lastWarnedAt = 0;
      return null;
    }

    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const isReadLike =
      LEAD_READ_TOOLS.has(name) ||
      (name === 'str_replace_editor' && String(args.command || '').toLowerCase() === 'view');
    if (!isReadLike) return null;

    const candidates = [
      args.file_path,
      args.path,
      args.filePath,
      args.Path,
    ].filter((v) => typeof v === 'string' && v.trim());

    const workDir = run.workDir || run.originCwd || '';
    const originCwd = run.originCwd || '';
    let hitSource = null;
    for (const cand of candidates) {
      const cls = classifyLeadTargetPath(cand, { workDir, originCwd, effectivePlan });
      if (cls.isProtectedSource) {
        hitSource = cls;
        break;
      }
    }

    if (!hitSource) return null;

    st.streak += 1;
    const limit = Math.max(2, Math.round(Number(threshold) || 3));
    if (
      st.streak >= limit &&
      (st.streak - st.lastWarnedAt) >= limit &&
      st.totalWarnings < 3
    ) {
      st.lastWarnedAt = st.streak;
      st.totalWarnings += 1;
      return (
        `【D0 主控连读源码早刹】你已在主控上下文连续直读 ${st.streak} 份业务源码（最近：\`${hitSource.rel}\`）。` +
        '当前为 swarm_parallel 模式，禁止主控深读源码自己修；请立即停下并派发子代理或一次性 hotfix-* 子代理排障。'
      );
    }
    return null;
  }

  clearSession(sessionId) {
    this.sessions.delete(sessionId);
  }
}
