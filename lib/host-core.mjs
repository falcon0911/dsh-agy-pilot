/**
 * Core host implementation for dsh-agy-pilot (pure Node ESM, zero external imports).
 *
 * Wired into DSH Cordis by `index.js`.
 *
 * Responsibilities:
 * - Registers 4 DSH tools: `agy_plan`, `agy_confirm_plan`, `agy_audit`, `agy_pilot_status`
 * - Registers 2 slash commands: `/team-run`, `/agy-pilot`
 * - Registers static systemPrompt section + dynamic per-session runtime context
 *   (only for top-level sessions, skipping subagents so workers stay focused)
 * - Registers authenticated HTTP routes on `ctx.connection.fetch`
 *   (`/api/agy-pilot/state`, `/api/agy-pilot/mode`) — inheriting DSH auth/origin admission
 *   with ZERO `isLoopbackRequest` bypass.
 *
 * @module dsh-agy-pilot/lib/host-core
 */

import path from 'node:path';
import {
  checkOwnedFilesBoundary,
  evaluateAuditCoverage,
  renderAuditMarkdown,
  renderGrillMarkdown,
  renderPlanMarkdown,
  validateAndNormalizeAudit,
  validateAndNormalizeGrill,
  validateAndNormalizePlan,
} from './schemas.mjs';
import { GRILL_ENGINES, INTENT_MODES, PILOT_MODES, PilotStateStore } from './state-store.mjs';
import {
  captureGitWorktreeTreeSha,
  collectGitTreeDeltaDiff,
  collectWorktreeDiff,
  inspectRepo,
  prepareTaskWorktree,
} from './git-worktree.mjs';
import { captureNonGitBaseline, diffNonGitBaseline } from './non-git-snapshot.mjs';
import { buildRepoMap } from './repo-map.mjs';
import { checkAgyHealth, fetchAgyModels, fetchAgyUsage, resolveAgyBin, runAgyAudit, runAgyGrill, runAgyPlan } from './agy-runner.mjs';
import { ShadowSessionManager } from './shadow-session.mjs';

export const PLUGIN_NAME = 'dsh-agy-pilot';
export const STATE_PATH = '/api/agy-pilot/state';
export const MODE_PATH = '/api/agy-pilot/mode';
export const USAGE_PATH = '/api/agy-pilot/usage';
export const MODELS_PATH = '/api/agy-pilot/models';
export const OVERVIEW_PATH = '/api/agy-pilot/overview';
export const SYNC_FLEET_PATH = '/api/agy-pilot/sync-fleet';

const USAGE_CACHE_TTL_MS = 60_000;
const MODELS_CACHE_TTL_MS = 300_000;

export const DEFAULT_CONFIG = Object.freeze({
  agyBin: '',
  planModel: 'gemini-4-neon-xhigh',
  auditModel: 'gemini-4-neon-xhigh',
  auditSessionMode: 'fresh',
  defaultIntentMode: 'grill',
  defaultGrillEngine: 'agy',
  maxGrillRounds: 5,
  defaultConfirmBeforeExecute: true,
  maxReviewRounds: 2,
  timeoutMs: 900_000,
  maxDiffChars: 45_000,
  readOnlyPolicy: 'inspect_plus',
  allowSshInspect: false,
  nonGitSnapshot: true,
  strictCoverageGate: true,
  enableRepoMap: true,
});

/** Validate & clamp raw Cordis config with safe defaults. */
export function resolveConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const auditSessionMode = src.auditSessionMode === 'resume_plan' ? 'resume_plan' : 'fresh';
  const defaultIntentMode = INTENT_MODES.includes(src.defaultIntentMode)
    ? src.defaultIntentMode
    : DEFAULT_CONFIG.defaultIntentMode;
  const defaultGrillEngine = GRILL_ENGINES.includes(src.defaultGrillEngine)
    ? src.defaultGrillEngine
    : DEFAULT_CONFIG.defaultGrillEngine;
  const rawMaxGrill = Number(src.maxGrillRounds);
  const maxGrillRounds = Number.isFinite(rawMaxGrill)
    ? Math.max(1, Math.min(8, Math.round(rawMaxGrill)))
    : DEFAULT_CONFIG.maxGrillRounds;
  const rawMaxRounds = Number(src.maxReviewRounds);
  const maxReviewRounds = Number.isFinite(rawMaxRounds)
    ? Math.max(1, Math.min(5, Math.round(rawMaxRounds)))
    : DEFAULT_CONFIG.maxReviewRounds;
  const rawTimeout = Number(src.timeoutMs);
  const timeoutMs = Number.isFinite(rawTimeout)
    ? Math.max(60_000, Math.min(3_600_000, Math.round(rawTimeout)))
    : DEFAULT_CONFIG.timeoutMs;
  const rawDiff = Number(src.maxDiffChars);
  const maxDiffChars = Number.isFinite(rawDiff)
    ? Math.max(4_000, Math.min(200_000, Math.round(rawDiff)))
    : DEFAULT_CONFIG.maxDiffChars;

  return {
    agyBin: typeof src.agyBin === 'string' ? src.agyBin.trim() : DEFAULT_CONFIG.agyBin,
    planModel: typeof src.planModel === 'string' && src.planModel.trim() ? src.planModel.trim() : DEFAULT_CONFIG.planModel,
    auditModel: typeof src.auditModel === 'string' && src.auditModel.trim() ? src.auditModel.trim() : DEFAULT_CONFIG.auditModel,
    auditSessionMode,
    defaultIntentMode,
    defaultGrillEngine,
    maxGrillRounds,
    defaultConfirmBeforeExecute:
      typeof src.defaultConfirmBeforeExecute === 'boolean'
        ? src.defaultConfirmBeforeExecute
        : DEFAULT_CONFIG.defaultConfirmBeforeExecute,
    maxReviewRounds,
    timeoutMs,
    maxDiffChars,
    readOnlyPolicy: src.readOnlyPolicy === 'strict' ? 'strict' : 'inspect_plus',
    allowSshInspect: src.allowSshInspect === true,
    nonGitSnapshot: src.nonGitSnapshot === false ? false : true,
    strictCoverageGate: src.strictCoverageGate === false ? false : true,
    enableRepoMap: src.enableRepoMap === false ? false : true,
    stateDir: typeof src.stateDir === 'string' && src.stateDir.trim() ? src.stateDir.trim() : undefined,
    reposFile: typeof src.reposFile === 'string' && src.reposFile.trim() ? src.reposFile.trim() : undefined,
    worktreesBaseDir: typeof src.worktreesBaseDir === 'string' && src.worktreesBaseDir.trim() ? src.worktreesBaseDir.trim() : undefined,
  };
}

function getSessionId(session) {
  if (!session || typeof session !== 'object') return '';
  return typeof session.id === 'string' ? session.id : '';
}

function getSessionCwd(session, fallbackCwd) {
  if (session && typeof session === 'object') {
    if (typeof session.cwd === 'string' && session.cwd.trim()) return session.cwd.trim();
    if (typeof session.header?.cwd === 'string' && session.header.cwd.trim()) return session.header.cwd.trim();
  }
  return fallbackCwd || process.cwd();
}

/** Detect whether a session belongs to a spawned child subagent (best-effort across DSH versions). */
function isChildSubagentSession(session) {
  if (!session || typeof session !== 'object') return false;
  if (session.parentSessionId || session.parentId) return true;
  if (session.header?.parentSessionId || session.header?.parentId) return true;
  if (session.role === 'subagent' || session.header?.role === 'subagent') return true;
  return false;
}

const STATIC_PROMPT_SECTION = [
  '## AGY Pilot 协作协议（意图拷问 Grill + AGY 规划与终审 + DSH 蜂群执行）',
  '',
  '你配备了 `agy_grill`、`agy_plan`、`agy_confirm_plan`、`agy_audit`、`agy_pilot_status` 五个协作工具：',
  '1. **何时启用**：',
  '   - 当当前会话的 AGY 领航开关已开启（见下方运行时状态）、或用户使用 `/grill-run` / `/team-run`、或用户口头要求走 AGY 规划/审计时，**必须严格执行以下闭环**。',
  '   - 在普通对话（开关关闭）中，遇到**跨多文件/多模块重构、复杂新功能开发、或高风险硬件/系统操作（如固件烧录、关键配置改造）**时，主动建议或调用 `agy_grill` / `agy_plan`。简单问答与小改动无需调用。',
  '2. **阶段零 · 意图预处理（按运行时 `intentMode` 执行）**：',
  '   - `intentMode=grill` 且 `grillEngine=agy`（默认）：先调用 `agy_grill(task=...)` 让 AGY 只读扫库并识别真歧义。若返回 `ready_to_plan=false`，用 DSH 原生提问工具（如 `ask_user_question`，无则简洁列 1 题选项）逐题向用户发问（提供一键「按推荐项默认直接规划」选项），拿到回答后再调 `agy_grill(grill_id=..., answer=...)`；直到 `ready_to_plan=true`，把 `grill_id` 直接传给 `agy_plan`（自动 `--resume` 继承全部上下文）。若用户明确切到全自动且不想被打断，可直接跳过拷问。',
  '   - `intentMode=grill` 且 `grillEngine=dsh`（省 AGY 额度模式）：由你（DSH 主控）先只读扫库，最多逐题向用户追问 1~5 个关键决策（每次给推荐项），收敛成《意图规格书》后作为 `context` 传给 `agy_plan`。',
  '   - `intentMode=boost`（深思模式）：不追问用户，直接调用 `agy_plan(boost=true)` 让 AGY 进行多方案权衡、故障预演与对抗式终审。',
  '   - `intentMode=direct`（直出模式）：直接调用 `agy_plan`。',
  '3. **阶段一 · 规划拆解 (`agy_plan`)**：由 AGY 只读扫库并输出严格波次 DAG 与文件所有权边界；若命中代码仓且返回了外层隔离 `worktreePath`，后续所有代码修改、子代理派发与测试必须在 `worktreePath` 中进行，禁止污染 `main`。',
  '4. **阶段二 · 确认闸门 (`agy_confirm_plan`)**：若 `agy_plan` 返回 `phase: "awaiting_confirmation"`，先向用户清晰展示拆解方案并**暂停等待用户确认**；用户确认后再调用 `agy_confirm_plan(action="approve")` 进入执行阶段。若模式为 `auto` 或指定了 `--auto`，则跳过暂停直接开干。',
  '5. **阶段三 · DSH 小队执行**：',
  '   - `execution_mode === "swarm_parallel"`：严格按 Wave 波次推进，同一 Wave 内利用 DSH 原生 `subagent` 并发派发，并在每个子代理提示词中明确其 `owned_files` 边界、公共 `interface_contracts` 与 `worktreePath`；前一 Wave 全部完成再启动下一 Wave。',
  '   - **二层孙智能体护栏（递归深度 = 2）**：当单个重量级子代理面对超大只读分片（如日志审计、多接口只读探测、压测分析）易撑爆上下文时，可在派发提示词中允许其继续拆出二层孙智能体并行 Map-Reduce 并汇总回父节点；但**严禁孙智能体越出父任务的 `owned_files` 边界，严禁多个孙智能体并发写入同一文件**（若需并行写，父节点必须先拆分为互不重叠的子文件边界）。',
  '   - `execution_mode === "serial_steps"`：严禁并发抢占资源，按 Wave 1 → N 逐步串行执行与校验。',
  '   - 全部 Wave 完成后，实际运行计划中的 `global_verify_cmds` 收集真实输出。',
  '6. **阶段四 · AGY 终审与返工闭环 (`agy_audit`)**：**在向用户宣告完成前，必须调用 `agy_audit`** 传入 `run_id` 与非空的实测 `verification_summary`（须逐条对照计划中的 `global_verify_cmds` 写明执行命令、退出码/关键结果或跳过原因，禁止留空或含糊敷衍）。',
  '   - 优先直接调用 `agy_grill` / `agy_plan` / `agy_audit`，严禁用 `run_code` 包裹；若因特殊原因必须经 `run_code` 调用，外层 `timeoutMs` 必须大于插件默认 `900000ms`（建议 `960000ms`），否则会被外层默认 `120000ms` 超时提前中止。',
  '   - 若裁决 `PASS`：汇总交付结果；如命中 `pr_review` 仓库，按提示引导或执行 `dsh-ops pr-open <label> --with-verify` 推送到左侧「代码评审」面板。',
  '   - 若裁决 `NEEDS_FIX` 且未达上限：仅针对 `issues` 清单派 DSH 小队定向修复、重新验证，再调用 `agy_audit` 复审。',
  '   - 若达到最大审计总轮数（`maxReviewRounds`，含初审）仍未通过：立即停止自动循环（插件入口已硬拦，除非用户显式授权 `force_re_audit=true`），保留 `worktreePath` 与完整问题清单交由用户人工拍板。',
].join('\n');

function buildRuntimeContext(store, config, assembleCtx) {
  const session = assembleCtx?.session;
  if (!session || isChildSubagentSession(session)) return '';
  const sessionId = getSessionId(session);
  if (!sessionId) return '';

  const mode = store.getSessionMode(sessionId);
  const activeRun = store.getActiveRunForSession(sessionId);
  if (mode === 'off' && !activeRun) return '';

  const effectiveModels = typeof store.getModelPreferences === 'function' ? store.getModelPreferences() : {};
  const planModel = effectiveModels.planModel || config.planModel;
  const auditModel = effectiveModels.auditModel || config.auditModel;
  const intentMode = effectiveModels.intentMode || config.defaultIntentMode;
  const grillEngine = effectiveModels.grillEngine || config.defaultGrillEngine;

  const lines = ['<agy-pilot-state>'];
  if (mode === 'confirm') {
    lines.push(`当前会话「AGY 领航」开关状态：ON（规划后确认模式，intentMode=${intentMode}, grillEngine=${grillEngine}）。`);
  } else if (mode === 'auto') {
    lines.push(`当前会话「AGY 领航」开关状态：ON（全自动模式 auto_confirm=true，intentMode=${intentMode}, grillEngine=${grillEngine}）。`);
  } else {
    lines.push('当前会话「AGY 领航」开关状态：OFF（存在未完结的 AGY 领航任务，请继续完成闭环）。');
  }

  if (mode !== 'off' && !activeRun) {
    if (intentMode === 'grill' && grillEngine === 'agy') {
      lines.push('意图预处理指引：请先调用 `agy_grill(task=...)` 进行逐题意图拷问对齐（每题给推荐选项），收敛出 Intent Brief 后将 `grill_id` 传入 `agy_plan`。');
    } else if (intentMode === 'grill' && grillEngine === 'dsh') {
      lines.push('意图预处理指引（DSH 省额拷问）：请先自行只读查库并逐题向用户追问关键设计决策（最多 5 题，每题给推荐项），收敛成《意图规格书》后作为 `context` 传入 `agy_plan`。');
    } else if (intentMode === 'boost') {
      lines.push('意图预处理指引（深思 Boost）：无需追问，直接调用 `agy_plan(boost=true)` 进行多方案对比与故障预演规划。');
    } else {
      lines.push('意图预处理指引（直出）：直接调用 `agy_plan` 进行规划拆解。');
    }
  }

  if (activeRun) {
    lines.push(
      `当前活跃任务：run_id=${activeRun.runId} | phase=${activeRun.phase} | workDir=${activeRun.workDir}` +
        (activeRun.worktree?.branch ? ` | branch=${activeRun.worktree.branch}` : '') +
        ` | auditRound=${activeRun.auditRound}/${activeRun.maxReviewRounds}`,
    );
    if (activeRun.phase === 'awaiting_confirmation') {
      lines.push('护栏提示：该计划尚未获用户确认；用户明确同意后请调用 `agy_confirm_plan(run_id, action="approve")` 再派发小队。');
    } else if (activeRun.phase === 'executing' || activeRun.phase === 'needs_fix') {
      lines.push(`护栏提示：任务尚未通过 AGY 终审（当前 phase=${activeRun.phase}），在向用户宣告最终完成前必须调用 \`agy_audit(run_id="${activeRun.runId}", ...)\`。`);
    }
  }
  lines.push(`配置摘要：planModel=${planModel}, auditModel=${auditModel}, intentMode=${intentMode}, grillEngine=${grillEngine}, auditSessionMode=${config.auditSessionMode}, maxReviewRounds=${config.maxReviewRounds}`);
  lines.push('</agy-pilot-state>');
  return lines.join('\n');
}

function makePrHint(run) {
  if (run.worktree?.track === 'pr_review' && run.worktree?.repoLabel) {
    const label = run.worktree.repoLabel;
    const br = run.worktree.branch ? `（分支 \`${run.worktree.branch}\`）` : '';
    return `命中 pr_review 轨仓库 \`${label}\`${br}：在 worktree 确认变更无误后，可执行 \`~/.dsh/bin/dsh-ops pr-open ${label} --with-verify\` 推送至 DSH 左侧「代码评审」面板审阅合并。`;
  }
  if (run.worktree?.created && run.worktree?.branch) {
    return `变更已隔离在独立分支 \`${run.worktree.branch}\`（路径 \`${run.worktree.worktreePath}\`），未污染 \`${run.worktree.baseBranch}\`。`;
  }
  return '';
}

function parseTeamRunInput(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return { auto: false, task: '' };
  const autoMatch = trimmed.match(/^--auto(?:\s+([\s\S]*))?$/i);
  if (autoMatch) {
    return { auto: true, task: (autoMatch[1] || '').trim() };
  }
  return { auto: false, task: trimmed };
}

function buildGrillRunFollowupText(task, auto, grillEngine) {
  const step0 =
    grillEngine === 'dsh'
      ? '1. 当前拷问引擎为 DSH 省额模式：请先只读查库消灭已知事实，再按 `/grill-me` 风格每次 1 题（带推荐项）追问关键设计决策（最多 5 题），收敛出《意图规格书》后作为 `context` 传给 `agy_plan`；'
      : '1. 立即调用 `agy_grill(task=...)` 让 AGY 先只读扫库并识别真歧义；若 `ready_to_plan=false`，逐题向我发问并把我的选择回传 `agy_grill(grill_id=..., answer=...)`，直到输出《意图规格书》后将 `grill_id` 无缝传给 `agy_plan`；';
  return [
    `请启动 AGY Pilot 四段式流程（从 /grill-me 意图拷问起步，执行确认模式：${auto ? '全自动跳过计划确认 auto_confirm=true' : '规划后等我确认 auto_confirm=false'}）：`,
    '',
    task,
    '',
    '执行要求：',
    step0,
    `2. 意图对齐后调用 \`agy_plan\`（\`auto_confirm: ${auto ? 'true' : 'false'}\`）拆解波次任务与文件边界；`,
    auto
      ? '3. 拿到计划后直接按 Wave 波次派发 DSH 智能体小队在返回的 `workDir` 执行并运行 `global_verify_cmds`；'
      : '3. 拿到计划后先展示拆解方案等我确认，再调用 `agy_confirm_plan(action="approve")` 并派发 DSH 小队执行与验证；',
    '4. 收尾前必须调用 `agy_audit` 终审并完成必要的定向返工闭环。',
  ].join('\n');
}

function buildTeamRunFollowupText(task, auto) {
  return [
    `请启动 AGY Pilot 三段式流程处理以下任务（确认模式：${auto ? '全自动跳过确认 auto_confirm=true' : '规划后暂停等我确认 auto_confirm=false'}）：`,
    '',
    task,
    '',
    '执行要求：',
    `1. 立即调用 \`agy_plan\`（\`auto_confirm: ${auto ? 'true' : 'false'}\`）让 AGY Neon XHigh 只读扫库并拆解波次任务与文件边界；`,
    auto
      ? '2. 拿到计划后无需等待确认，直接按 Wave 波次（并发或串行以 AGY 计划为准）派发 DSH 智能体小队在返回的 `workDir` 中执行；'
      : '2. 拿到计划后先完整展示拆解方案与波次表，暂停等我确认，再调用 `agy_confirm_plan(action="approve")` 并派发 DSH 小队执行；',
    '3. 全部小队完成后实际运行 `global_verify_cmds`；',
    '4. 必须调用 `agy_audit` 请 AGY 终审，若判 `NEEDS_FIX` 则按问题清单定向返工复审（上限由插件配置控制），最终把完整审计结果与交付摘要返回给我。',
  ].join('\n');
}

function summarizeRunForClient(run) {
  if (!run) return null;
  return {
    runId: run.runId,
    phase: run.phase,
    executionMode: run.plan?.execution_mode ?? null,
    auditRound: run.auditRound ?? 0,
    maxReviewRounds: run.maxReviewRounds ?? 2,
    lastProgress: run.lastProgress ?? '',
    progressTail: Array.isArray(run.progressTail) ? run.progressTail.slice(-12) : [],
    worktreeBranch: run.worktree?.branch ?? null,
    shadowCount: Array.isArray(run.shadowSessions) ? run.shadowSessions.length : 0,
    planWallDurationSeconds: run.planWallDurationSeconds ?? null,
    durationSource: run.durationSource ?? null,
    lastError: run.lastError ?? null,
    startedAt: run.createdAt ?? null,
    updatedAt: run.updatedAt ?? null,
  };
}

function makeLastError(err, stage, round = 0) {
  return {
    code: err?.code || (err?.name === 'AbortError' ? 'ABORTED' : 'UNKNOWN_ERROR'),
    message: String(err?.message || err || '').slice(0, 500),
    stage,
    round,
    wallDurationSeconds: Number.isFinite(err?.wallDurationSeconds) ? err.wallDurationSeconds : null,
    at: new Date().toISOString(),
  };
}

function collectPriorityPathsFromPlan(plan) {
  if (!plan || !Array.isArray(plan.tasks)) return [];
  const out = [];
  for (const t of plan.tasks) {
    if (Array.isArray(t?.owned_files)) out.push(...t.owned_files);
    if (Array.isArray(t?.read_only_files)) out.push(...t.read_only_files);
  }
  return [...new Set(out.filter((p) => typeof p === 'string' && p.trim()))];
}

function makePilotError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function resolveWallDuration(startedAtMs, agyRes) {
  if (Number.isFinite(agyRes?.wallDurationSeconds)) return agyRes.wallDurationSeconds;
  if (Number.isFinite(agyRes?.durationSeconds)) return agyRes.durationSeconds;
  return Number(((Date.now() - startedAtMs) / 1000).toFixed(3));
}

function upsertShadowSession(list, entry) {
  const prev = Array.isArray(list) ? list.filter(Boolean) : [];
  if (!entry || !entry.id) return prev;
  const idx = prev.findIndex((x) => x.id === entry.id);
  if (idx >= 0) {
    const next = [...prev];
    next[idx] = { ...next[idx], ...entry };
    return next;
  }
  return [...prev, entry];
}

function summarizeGrillForOverview(grill) {
  if (!grill) return null;
  return {
    grillId: grill.grillId,
    sessionId: grill.sessionId || '',
    cwd: grill.cwd || '',
    task: grill.task || '',
    planModel: grill.planModel || '',
    round: grill.round || 0,
    maxRounds: grill.maxRounds || 5,
    status: grill.status || 'interviewing',
    qaHistory: Array.isArray(grill.qaHistory) ? grill.qaHistory : [],
    intentBrief: grill.intentBrief || null,
    shadowSessionId: grill.shadowSessionId || null,
    shadowName: grill.shadowName || null,
    shadowSummary: grill.shadowSummary || null,
    createdAt: grill.createdAt || null,
    updatedAt: grill.updatedAt || null,
  };
}

function summarizeRunForOverview(run) {
  if (!run) return null;
  return {
    runId: run.runId,
    sessionId: run.sessionId || '',
    grillId: run.grillId || null,
    task: run.task || '',
    boostMode: Boolean(run.boostMode),
    originCwd: run.originCwd || '',
    workDir: run.workDir || '',
    planModel: run.planModel || '',
    auditModel: run.auditModel || '',
    auditSessionMode: run.auditSessionMode || 'fresh',
    phase: run.phase || 'planning',
    auditRound: run.auditRound ?? 0,
    maxReviewRounds: run.maxReviewRounds ?? 2,
    lastProgress: run.lastProgress || '',
    lastAuditVerdict: run.lastAuditVerdict || null,
    planDurationSeconds: run.planWallDurationSeconds ?? run.planDurationSeconds ?? null,
    planWallDurationSeconds: run.planWallDurationSeconds ?? null,
    durationSource: run.durationSource ?? null,
    nonGitBaseline: run.nonGitBaseline ?? null,
    lastError: run.lastError ?? null,
    progressTail: Array.isArray(run.progressTail) ? run.progressTail.slice(-20) : [],
    worktree: run.worktree || null,
    plan: run.plan || null,
    warnings: Array.isArray(run.warnings) ? run.warnings : [],
    audits: Array.isArray(run.audits) ? run.audits : [],
    shadowSessions: Array.isArray(run.shadowSessions) ? run.shadowSessions : [],
    createdAt: run.createdAt || null,
    updatedAt: run.updatedAt || null,
  };
}

function countUnsyncedPhases(run, grill) {
  const shadows = Array.isArray(run?.shadowSessions) ? run.shadowSessions : [];
  let missing = 0;
  if (grill && !grill.shadowSessionId && !shadows.some((s) => s.role === 'grill')) {
    missing += 1;
  }
  if (run?.plan && !shadows.some((s) => s.role === 'architect')) {
    missing += 1;
  }
  if (Array.isArray(run?.audits)) {
    for (const a of run.audits) {
      const round = Number(a?.round) || 1;
      if (!shadows.some((s) => s.role === 'auditor' && Number(s.round) === round)) {
        missing += 1;
      }
    }
  }
  return missing;
}

function renderHistoricalGrillMarkdown(grill) {
  const lines = [
    `# AGY 意图拷问记录（\`${grill.grillId}\`）`,
    `- **模型**：\`${grill.planModel || 'gemini-4-neon-xhigh'}\` | **轮次**：${grill.round || 0}/${grill.maxRounds || 5} | **状态**：${grill.status || 'ready'}`,
    '',
    '## 原始任务',
    grill.task || '(无)',
  ];
  if (Array.isArray(grill.qaHistory) && grill.qaHistory.length > 0) {
    lines.push('', '## 决策拷问记录');
    grill.qaHistory.forEach((qa, idx) => {
      lines.push(`### Q${idx + 1}: ${qa.question || ''}`);
      lines.push(`- **决策**：${qa.answer || '(默认推荐项)'}`);
    });
  }
  if (grill.intentBrief && typeof grill.intentBrief === 'object') {
    lines.push('', '## 收敛《意图规格书》');
    if (grill.intentBrief.goal) lines.push(`- **目标**：${grill.intentBrief.goal}`);
    if (Array.isArray(grill.intentBrief.decisions) && grill.intentBrief.decisions.length > 0) {
      lines.push('- **已确认决策**：');
      for (const d of grill.intentBrief.decisions) lines.push(`  - ${d}`);
    }
    if (Array.isArray(grill.intentBrief.constraints) && grill.intentBrief.constraints.length > 0) {
      lines.push('- **约束条件**：');
      for (const c of grill.intentBrief.constraints) lines.push(`  - ${c}`);
    }
    if (Array.isArray(grill.intentBrief.out_of_scope) && grill.intentBrief.out_of_scope.length > 0) {
      lines.push('- **范围之外**：');
      for (const o of grill.intentBrief.out_of_scope) lines.push(`  - ${o}`);
    }
  }
  return lines.join('\n');
}

function renderHistoricalAuditMarkdown(run, auditEntry) {
  const round = Number(auditEntry?.round) || 1;
  const verdict = auditEntry?.verdict || run.lastAuditVerdict || 'PASS';
  const score = Number.isFinite(auditEntry?.score) ? `${auditEntry.score}/100` : 'N/A';
  const lines = [
    `# AGY 终审报告 · 第 ${round} 轮（\`${run.runId}\`）`,
    `- **裁决**：**${verdict}** | **评分**：${score} | **问题数**：${auditEntry?.issuesCount ?? 0}`,
    `- **模型**：\`${auditEntry?.model || run.auditModel || run.planModel || 'gemini-4-neon-xhigh'}\``,
    auditEntry?.at ? `- **时间**：${auditEntry.at}` : '',
    '',
    '## 审阅对象',
    `- 工作目录：\`${run.workDir || run.originCwd || ''}\``,
    run.plan?.summary ? `- 规划摘要：${run.plan.summary}` : '',
    auditEntry?.summary ? `\n## 审计结论\n${auditEntry.summary}` : '',
  ];
  if (Array.isArray(auditEntry?.issues) && auditEntry.issues.length > 0) {
    lines.push('', '## 问题清单');
    for (const iss of auditEntry.issues) {
      lines.push(`- **[${iss.severity || 'major'}]** \`${iss.file || ''}\`：${iss.description || ''}${iss.fix_hint ? `（建议：${iss.fix_hint}）` : ''}`);
    }
  }
  return lines.filter(Boolean).join('\n');
}

/**
 * Mount dsh-agy-pilot onto a Cordis context.
 *
 * @param {object} ctx - Cordis context (`tools`, `systemPrompt`, optional `connection`, `commands`)
 * @param {object} [rawConfig]
 * @param {{
 *   createUserMessage?: (input: object) => object,
 *   brandString?: (s: string) => string,
 *   runner?: { runAgyPlan?: Function, runAgyAudit?: Function, checkAgyHealth?: Function },
 *   store?: PilotStateStore,
 * }} [deps]
 */
export function applyAgyPilot(ctx, rawConfig, deps = {}) {
  const config = resolveConfig(rawConfig);
  const store = deps.store || new PilotStateStore(config.stateDir);
  const runner = {
    runAgyGrill: deps.runner?.runAgyGrill || runAgyGrill,
    runAgyPlan: deps.runner?.runAgyPlan || runAgyPlan,
    runAgyAudit: deps.runner?.runAgyAudit || runAgyAudit,
    checkAgyHealth: deps.runner?.checkAgyHealth || checkAgyHealth,
    fetchAgyUsage: deps.runner?.fetchAgyUsage || fetchAgyUsage,
    fetchAgyModels: deps.runner?.fetchAgyModels || fetchAgyModels,
  };
  const usageCacheTtlMs =
    Number.isFinite(rawConfig?.usageCacheTtlMs) && rawConfig.usageCacheTtlMs >= 0
      ? rawConfig.usageCacheTtlMs
      : USAGE_CACHE_TTL_MS;
  const modelsCacheTtlMs =
    Number.isFinite(rawConfig?.modelsCacheTtlMs) && rawConfig.modelsCacheTtlMs >= 0
      ? rawConfig.modelsCacheTtlMs
      : MODELS_CACHE_TTL_MS;

  /** Effective live model & intent config (UI popover overrides > cordis.patch.yml > defaults). */
  const getEffectiveModels = () => {
    const prefs = store.getModelPreferences();
    return {
      planModel: prefs.planModel || config.planModel,
      auditModel: prefs.auditModel || config.auditModel,
      syncModels: prefs.syncModels,
      intentMode: prefs.intentMode || config.defaultIntentMode,
      grillEngine: prefs.grillEngine || config.defaultGrillEngine,
    };
  };

  /** Live in-flight AGY activity per session (covers grill, plan, and audit so UI never looks like a black box). */
  const liveActivities = new Map(); // sessionId -> { kind, id, model, startedAt, updatedAt, lastProgress, events: [{ at, text }] }

  const startLiveActivity = (sessionId, { kind, id, model, initialText }) => {
    if (!sessionId) return;
    const now = new Date().toISOString();
    liveActivities.set(sessionId, {
      kind, // 'grilling' | 'planning' | 'auditing'
      id,
      model,
      startedAt: now,
      updatedAt: now,
      lastProgress: initialText,
      events: [{ at: now, text: initialText }],
    });
  };

  const pushLiveActivity = (sessionId, text) => {
    if (!sessionId) return;
    const cur = liveActivities.get(sessionId);
    if (!cur) return;
    const now = new Date().toISOString();
    const clean = String(text || '').slice(0, 220);
    if (!clean) return;
    cur.lastProgress = clean;
    cur.updatedAt = now;
    cur.events = [...cur.events, { at: now, text: clean }].slice(-25);
  };

  const endLiveActivity = (sessionId, id) => {
    if (!sessionId) return;
    const cur = liveActivities.get(sessionId);
    if (cur && (!id || cur.id === id)) {
      liveActivities.delete(sessionId);
    }
  };

  /** In-memory TTL cache + in-flight dedup for `agy usage --json`. */
  let usageCache = null; // { payload, atMs }
  let usageInFlight = null;

  /** In-memory TTL cache + in-flight dedup for `agy models`. */
  let modelsCache = null; // { payload, atMs }
  let modelsInFlight = null;

  const refreshModelsNow = () => {
    if (modelsInFlight) return modelsInFlight;
    const p = Promise.resolve()
      .then(() => runner.fetchAgyModels(config))
      .then((res) => {
        if (res?.ok) {
          modelsCache = { payload: res, atMs: Date.now() };
        }
        return res;
      })
      .finally(() => {
        modelsInFlight = null;
      });
    modelsInFlight = p;
    return p;
  };

  const getModelsCached = async ({ force = false, allowStale = true } = {}) => {
    const now = Date.now();
    const fresh = modelsCache && now - modelsCache.atMs < modelsCacheTtlMs;
    const eff = getEffectiveModels();
    if (!force && fresh) {
      return { ...modelsCache.payload, ...eff, stale: false, refreshing: Boolean(modelsInFlight) };
    }
    if (!force && allowStale && modelsCache) {
      refreshModelsNow().catch(() => {});
      return { ...modelsCache.payload, ...eff, stale: true, refreshing: true };
    }
    const latest = await refreshModelsNow();
    if (latest?.ok) {
      return { ...latest, ...eff, stale: false, refreshing: false };
    }
    if (modelsCache) {
      return { ...modelsCache.payload, ...eff, stale: true, refreshing: false, warning: latest?.error || 'refresh failed' };
    }
    return {
      ok: false,
      fetchedAt: latest?.fetchedAt || new Date().toISOString(),
      families: [],
      flatModels: [],
      ...eff,
      stale: false,
      refreshing: false,
      error: latest?.error || 'Failed to fetch AGY models',
    };
  };

  const refreshUsageNow = () => {
    if (usageInFlight) return usageInFlight;
    const p = Promise.resolve()
      .then(() => runner.fetchAgyUsage(config))
      .then((res) => {
        if (res?.ok) {
          usageCache = { payload: res, atMs: Date.now() };
        }
        return res;
      })
      .finally(() => {
        usageInFlight = null;
      });
    usageInFlight = p;
    return p;
  };

  const getUsageCached = async ({ force = false, allowStale = true } = {}) => {
    const now = Date.now();
    const fresh = usageCache && now - usageCache.atMs < usageCacheTtlMs;
    if (!force && fresh) {
      return { ...usageCache.payload, stale: false, refreshing: Boolean(usageInFlight) };
    }
    if (!force && allowStale && usageCache) {
      // Return cached quota immediately on hover while refreshing in background
      refreshUsageNow().catch(() => {});
      return { ...usageCache.payload, stale: true, refreshing: true };
    }
    const latest = await refreshUsageNow();
    if (latest?.ok) {
      return { ...latest, stale: false, refreshing: false };
    }
    if (usageCache) {
      return { ...usageCache.payload, stale: true, refreshing: false, warning: latest?.error || 'refresh failed' };
    }
    return {
      ok: false,
      fetchedAt: latest?.fetchedAt || new Date().toISOString(),
      groups: [],
      description: '',
      stale: false,
      refreshing: false,
      error: latest?.error || 'Failed to fetch AGY usage',
    };
  };
  const makeUserMessage =
    deps.createUserMessage ||
    ((input) => ({ role: 'user', content: input.content, source: input.source || { kind: 'user' } }));
  const brand = deps.brandString || ((s) => s);

  /** Optional native Fleet Shadow Subagent Session manager (zero extra DeepSeek tokens). */
  const shadowManager =
    deps.shadowManager ||
    new ShadowSessionManager({
      brandString: brand,
      logger: ctx.logger,
    });
  const hostServices = {
    sessions: null,
    sessionProjections: null,
    sessionPersistence: null,
    sessionQuery: null,
  };
  ctx.inject?.(['sessions', 'sessionData'], (scope) => {
    hostServices.sessions = scope.sessions;
    shadowManager.bindServices({
      sessions: scope.sessions,
      sessionData: scope.sessionData,
      emit: typeof scope.emit === 'function' ? scope.emit.bind(scope) : undefined,
      logger: scope.logger || ctx.logger,
    });
  });
  ctx.inject?.(['sessionPersistence'], (scope) => {
    hostServices.sessionPersistence = scope.sessionPersistence;
    shadowManager.bindServices({
      sessionPersistence: scope.sessionPersistence,
    });
  });
  ctx.inject?.(['sessionProjections'], (scope) => {
    hostServices.sessionProjections = scope.sessionProjections;
  });
  ctx.inject?.(['sessionQuery'], (scope) => {
    hostServices.sessionQuery = scope.sessionQuery;
  });

  const lifetime = new AbortController();
  ctx.effect?.(() => () => {
    lifetime.abort(Object.assign(new Error('Plugin unloaded'), { code: 'PLUGIN_UNLOAD' }));
    shadowManager.disposeAll().catch(() => {});
  }, 'dsh-agy-pilot: abort in-flight work on unload');

  const linkSignal = (execSignal) => {
    const classifyAbort = (reason) => {
      if (lifetime.signal.aborted) {
        return { code: 'PLUGIN_UNLOAD', detail: '插件卸载中止' };
      }
      const raw = reason ?? execSignal?.reason;
      const name = String(raw?.name || '');
      const code = String(raw?.code || '');
      const msg = String(raw?.message || raw || '');
      if (
        code === 'TIMEOUT' ||
        code === 'CALLER_TIMEOUT' ||
        /timeout/i.test(name) ||
        /timeout|timed\s*out|超时/i.test(msg)
      ) {
        return { code: 'CALLER_TIMEOUT', detail: msg || name || 'caller timeout' };
      }
      return { code: 'USER_ABORT', detail: msg || 'user aborted' };
    };
    if (!execSignal) {
      return { signal: lifetime.signal, classifyAbort };
    }
    if (typeof AbortSignal.any === 'function') {
      return { signal: AbortSignal.any([lifetime.signal, execSignal]), classifyAbort };
    }
    const ctrl = new AbortController();
    const forward = () => ctrl.abort(execSignal.reason);
    if (lifetime.signal.aborted || execSignal.aborted) {
      ctrl.abort(lifetime.signal.aborted ? lifetime.signal.reason : execSignal.reason);
      return { signal: ctrl.signal, classifyAbort };
    }
    lifetime.signal.addEventListener('abort', () => ctrl.abort(lifetime.signal.reason), { once: true });
    execSignal.addEventListener('abort', forward, { once: true });
    return { signal: ctrl.signal, classifyAbort };
  };

  // ── Tool 0: agy_grill (/grill-me structured intent interview) ────────────
  const agyGrillTool = {
    name: 'agy_grill',
    description:
      'Run one turn of a /grill-me design interview powered by AGY (using the selected planModel in read-only mode). AGY inspects the codebase first, resolves discoverable facts itself, and asks ONE high-leverage design question with recommended choices until ready_to_plan=true with an Intent Brief. Pass the returned grill_id directly to agy_plan to seamlessly resume the same AGY conversation.',
    timeoutMs: config.timeoutMs,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        task: {
          type: 'string',
          description: 'Initial user request to clarify (required on Round 1 when grill_id is omitted).',
        },
        grill_id: {
          type: 'string',
          description: 'Existing grill_id from Round 1 to continue or finalize the interview.',
        },
        answer: {
          type: 'string',
          description: 'User answer to the previous question (Round 2+).',
        },
        skip_remaining: {
          type: 'boolean',
          description: 'When true, instructs AGY to accept recommended defaults for remaining details and immediately emit the final intent_brief.',
        },
        cwd: {
          type: 'string',
          description: 'Optional workspace directory path; defaults to the current session working directory.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: [
          'grill_id',
          'status',
          'ready_to_plan',
          'round',
          'max_rounds',
          'grill_conversation_id',
          'discovered_facts',
          'next_question',
          'remaining_estimate',
          'intent_brief',
          'markdown',
        ],
        properties: {
          grill_id: { type: 'string' },
          status: { type: 'string', enum: ['interviewing', 'ready'] },
          ready_to_plan: { type: 'boolean' },
          round: { type: 'integer' },
          max_rounds: { type: 'integer' },
          grill_conversation_id: { type: 'string' },
          discovered_facts: { type: 'array', items: { type: 'string' } },
          next_question: { type: 'object' },
          remaining_estimate: { type: 'integer' },
          intent_brief: { type: 'object' },
          markdown: { type: 'string' },
        },
      },
      render(_args, value) {
        const nextLine = value.ready_to_plan
          ? `\n\n意图已完全对齐！请立即调用 \`agy_plan(task=..., grill_id="${value.grill_id}")\`（自动 \`--resume\` 复用本次拷问上下文）进行波次规划拆解。`
          : `\n\n下一步：请将上述单道决策题呈现给用户（优先用 \`ask_user_question\`，并额外附带「其余按推荐默认，直接开始规划」选项）；拿到用户回答后调用 \`agy_grill(grill_id="${value.grill_id}", answer="<用户选择>")\` 继续下一轮。`;
        return [{ type: 'text', text: `${value.markdown}${nextLine}` }];
      },
    },
    async execute(args, exec) {
      const session = exec?.agent?.session;
      const sessionId = getSessionId(session);
      const effModels = getEffectiveModels();
      const runtimeConfig = { ...config, planModel: effModels.planModel, auditModel: effModels.auditModel };

      let rec;
      let nextRound;
      if (args.grill_id) {
        rec = store.getGrill(args.grill_id);
        if (!rec) throw new Error(`Unknown grill_id "${args.grill_id}"`);
        nextRound = (rec.round || 1) + 1;
      } else {
        if (!args.task || !String(args.task).trim()) {
          throw new Error('agy_grill requires `task` on Round 1 when `grill_id` is omitted');
        }
        const cwd = path.resolve(args.cwd || getSessionCwd(session));
        rec = {
          grillId: store.mintGrillId(),
          sessionId,
          cwd,
          task: String(args.task).trim(),
          planModel: runtimeConfig.planModel,
          grillConversationId: '',
          round: 0,
          maxRounds: config.maxGrillRounds,
          qaHistory: [],
          status: 'interviewing',
          intentBrief: null,
          lastQuestion: '',
        };
        nextRound = 1;
      }

      const maxRounds = rec.maxRounds || config.maxGrillRounds;
      const forceFinalize = Boolean(args.skip_remaining) || nextRound >= maxRounds;
      const repoInfo = inspectRepo(rec.cwd, config.reposFile);

      if (nextRound > 1 && rec.lastQuestion) {
        rec.qaHistory = [...(rec.qaHistory || []), { question: rec.lastQuestion, answer: args.answer || '(recommended default)' }];
      }

      startLiveActivity(sessionId, {
        kind: 'grilling',
        id: rec.grillId,
        model: runtimeConfig.planModel,
        initialText: `正在启动 AGY 意图拷问 第 ${nextRound}/${maxRounds} 轮 (${runtimeConfig.planModel})...`,
      });

      const shadowHandle = await shadowManager.beginRun({
        parentSessionId: sessionId,
        cwd: rec.cwd,
        role: 'grill',
        agentName: 'agy-grill',
        title: `AGY 意图拷问 · ${runtimeConfig.planModel}`,
        model: runtimeConfig.planModel,
        promptText:
          nextRound === 1
            ? `意图拷问第 1/${maxRounds} 轮：\n${rec.task}`
            : `意图拷问第 ${nextRound}/${maxRounds} 轮回答：\n${args.answer || '(按推荐默认)'}`,
        reuseShadowId: rec.shadowSessionId || null,
      });

      let agyRes;
      const callStartedAtMs = Date.now();
      const linked = linkSignal(exec?.signal);
      let initialRepoMap = '';
      if (nextRound === 1 && config.enableRepoMap) {
        try {
          initialRepoMap = buildRepoMap(rec.cwd).text || '';
        } catch {
          initialRepoMap = '';
        }
      }
      try {
        agyRes = await runner.runAgyGrill({
          cwd: rec.cwd,
          task: rec.task,
          repoInfo,
          grillConversationId: rec.grillConversationId || null,
          answer: args.answer || '',
          round: nextRound,
          maxRounds,
          skipRemaining: forceFinalize,
          repoMap: initialRepoMap,
          config: runtimeConfig,
          signal: linked.signal,
          classifyAbort: linked.classifyAbort,
          onProgress: (msg) => pushLiveActivity(sessionId, msg),
          onEvent: (ev) => {
            if (ev?.type === 'tool') shadowHandle.recordToolStep(ev);
          },
        });
      } catch (err) {
        await shadowHandle.fail({ errorMessage: err?.message || String(err) });
        const lastError = makeLastError(err, 'grill', nextRound);
        if (rec?.grillId) {
          store.saveGrill({
            ...rec,
            status: 'interviewing',
            lastError,
          });
        }
        throw err;
      } finally {
        endLiveActivity(sessionId, rec.grillId);
      }

      const normalized = validateAndNormalizeGrill(agyRes.structuredOutput);
      const ready = normalized.ready_to_plan || forceFinalize;
      const finalOut = ready
        ? { ...normalized, ready_to_plan: true, remaining_estimate: 0 }
        : normalized;

      const wallDur = resolveWallDuration(callStartedAtMs, agyRes);
      const draftSaved = {
        ...rec,
        planModel: runtimeConfig.planModel,
        grillConversationId: agyRes.conversationId || rec.grillConversationId || '',
        round: nextRound,
        status: ready ? 'ready' : 'interviewing',
        intentBrief: ready ? finalOut.intent_brief : rec.intentBrief,
        lastQuestion: ready ? '' : finalOut.next_question.question,
        wallDurationSeconds: wallDur,
        agyCumulativeDurationSeconds: agyRes.agyCumulativeDurationSeconds ?? null,
        durationSource: agyRes.durationSource || 'legacy',
        observedReadFiles: Array.isArray(agyRes.observedReadFiles) ? agyRes.observedReadFiles : [],
        readonlyViolation: agyRes.readonlyViolation || null,
      };
      const markdown = renderGrillMarkdown(draftSaved, finalOut);
      const shadowSummary = await shadowHandle.finish({
        markdown,
        usage: agyRes.usage,
        durationSeconds: wallDur,
        keepOpen: !ready,
      });

      const saved = store.saveGrill({
        ...draftSaved,
        shadowSessionId: shadowHandle.id || rec.shadowSessionId || '',
        shadowName: shadowHandle.name || rec.shadowName || 'agy-grill',
        shadowSummary: shadowSummary || rec.shadowSummary || null,
      });
      return {
        grill_id: saved.grillId,
        status: saved.status,
        ready_to_plan: ready,
        round: nextRound,
        max_rounds: maxRounds,
        grill_conversation_id: saved.grillConversationId || '',
        discovered_facts: finalOut.discovered_facts,
        next_question: finalOut.next_question,
        remaining_estimate: finalOut.remaining_estimate,
        intent_brief: finalOut.intent_brief,
        markdown,
      };
    },
    presentCall(args) {
      const eff = getEffectiveModels();
      return {
        card: 'generic',
        title: `AGY 意图拷问 /grill-me (${eff.planModel})`,
        kind: 'other',
        rawInput: args?.grill_id
          ? { grill_id: args.grill_id, answer: String(args?.answer || '').slice(0, 120) }
          : { task: String(args?.task || '').slice(0, 180) },
      };
    },
  };

  // ── Tool 1: agy_plan ──────────────────────────────────────────────────────
  const agyPlanTool = {
    name: 'agy_plan',
    description:
      'Invoke AGY (default Gemini Neon XHigh) in read-only plan mode to inspect the workspace, decide swarm_parallel vs serial_steps, output a conflict-free wave DAG with file-ownership boundaries, and prepare an isolated outer git worktree when appropriate.',
    timeoutMs: config.timeoutMs,
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['task'],
      properties: {
        task: {
          type: 'string',
          description: 'Full description of the complex task to analyze and decompose.',
        },
        cwd: {
          type: 'string',
          description: 'Optional workspace directory path; defaults to the current session working directory.',
        },
        context: {
          type: 'string',
          description: 'Optional extra constraints, prior decisions, or user feedback to pass to AGY.',
        },
        grill_id: {
          type: 'string',
          description: 'Optional grill_id returned by agy_grill. Automatically attaches its Intent Brief and resumes the grill AGY conversation so codebase context is preserved.',
        },
        boost: {
          type: 'boolean',
          description: 'Enable /boost deep multi-perspective planning & pre-mortem risk analysis (defaults to true when intentMode=boost).',
        },
        auto_confirm: {
          type: 'boolean',
          description: 'Skip the post-plan confirmation pause when true. Defaults to session toggle / plugin config.',
        },
        create_worktree: {
          type: 'string',
          enum: ['auto', 'always', 'never'],
          description: 'Outer task-level git worktree policy. "auto" isolates code repos (including pr_review) when AGY sets needs_worktree=true, and skips non-git/direct_auto ops repos.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: [
          'run_id',
          'phase',
          'requires_confirmation',
          'work_dir',
          'execution_mode',
          'risk_level',
          'plan_conversation_id',
          'worktree',
          'plan',
          'warnings',
          'markdown',
        ],
        properties: {
          run_id: { type: 'string' },
          phase: { type: 'string' },
          requires_confirmation: { type: 'boolean' },
          work_dir: { type: 'string' },
          execution_mode: { type: 'string', enum: ['swarm_parallel', 'serial_steps'] },
          risk_level: { type: 'string', enum: ['low', 'medium', 'high'] },
          plan_conversation_id: { type: 'string' },
          worktree: {
            type: 'object',
            additionalProperties: false,
            required: ['created', 'reason', 'branch', 'worktree_path', 'base_branch', 'track', 'repo_label'],
            properties: {
              created: { type: 'boolean' },
              reason: { type: 'string' },
              branch: { type: 'string' },
              worktree_path: { type: 'string' },
              base_branch: { type: 'string' },
              track: { type: 'string' },
              repo_label: { type: 'string' },
            },
          },
          plan: { type: 'object' },
          warnings: { type: 'array', items: { type: 'string' } },
          markdown: { type: 'string' },
        },
      },
      render(_args, value) {
        const nextLine = value.requires_confirmation
          ? `\n\n下一步：请将上述计划呈现给用户确认；用户确认后再调用 \`agy_confirm_plan(run_id="${value.run_id}", action="approve")\` 并派发 DSH 小队在 \`${value.work_dir}\` 执行。`
          : `\n\n下一步（全自动模式）：直接按上述波次在 \`${value.work_dir}\` 派发 DSH 小队执行，全部完成后运行验证命令并调用 \`agy_audit(run_id="${value.run_id}", ...)\`。`;
        return [{ type: 'text', text: `${value.markdown}${nextLine}` }];
      },
    },
    async execute(args, exec) {
      const session = exec?.agent?.session;
      const sessionId = getSessionId(session);
      const cwd = path.resolve(args.cwd || getSessionCwd(session));
      const sessionMode = store.getSessionMode(sessionId);
      const autoConfirm =
        typeof args.auto_confirm === 'boolean'
          ? args.auto_confirm
          : sessionMode === 'auto'
            ? true
            : !config.defaultConfirmBeforeExecute;
      const worktreePolicy = args.create_worktree || 'auto';

      const runId = store.mintRunId();
      const repoInfo = inspectRepo(cwd, config.reposFile);
      const effModels = getEffectiveModels();
      const runtimeConfig = { ...config, planModel: effModels.planModel, auditModel: effModels.auditModel };
      const boostMode = typeof args.boost === 'boolean' ? args.boost : effModels.intentMode === 'boost';
      const linkedGrill = args.grill_id ? store.getGrill(args.grill_id) : undefined;
      if (args.grill_id && !linkedGrill) {
        throw new Error(`Unknown grill_id "${args.grill_id}"`);
      }

      store.saveRun({
        runId,
        sessionId,
        task: args.task,
        context: args.context || '',
        grillId: linkedGrill?.grillId || null,
        boostMode,
        originCwd: cwd,
        workDir: cwd,
        planModel: runtimeConfig.planModel,
        auditModel: runtimeConfig.auditModel,
        auditSessionMode: config.auditSessionMode,
        maxReviewRounds: config.maxReviewRounds,
        auditRound: 0,
        phase: 'planning',
        lastProgress: `正在启动 AGY (${runtimeConfig.planModel}${boostMode ? ' · Boost' : ''}) 扫描与拆解...`,
        planConversationId: null,
        auditConversationId: null,
        plan: null,
        warnings: [],
        worktree: null,
        audits: [],
        baselineTreeSha: null,
        auditTrees: {},
      });

      startLiveActivity(sessionId, {
        kind: 'planning',
        id: runId,
        model: runtimeConfig.planModel,
        initialText: `正在启动 AGY 架构规划 (${runtimeConfig.planModel}${boostMode ? ' · Boost' : ''})...`,
      });

      const shadowHandle = await shadowManager.beginRun({
        parentSessionId: sessionId,
        cwd,
        role: 'architect',
        agentName: 'agy-architect',
        title: `AGY 架构规划 · ${runtimeConfig.planModel}`,
        model: runtimeConfig.planModel,
        promptText:
          `架构规划任务（${boostMode ? 'Boost 深思' : '标准规划'}）：\n${args.task}` +
          (args.context ? `\n\n附加上下文：\n${args.context}` : ''),
      });

      let agyRes;
      const callStartedAtMs = Date.now();
      const linked = linkSignal(exec?.signal);
      let initialRepoMap = '';
      if (!linkedGrill?.grillConversationId && config.enableRepoMap) {
        try {
          initialRepoMap = buildRepoMap(cwd).text || '';
        } catch {
          initialRepoMap = '';
        }
      }
      try {
        agyRes = await runner.runAgyPlan({
          cwd,
          task: args.task,
          context: args.context || '',
          repoInfo,
          intentBrief: linkedGrill?.intentBrief || null,
          boostMode,
          resumeConversationId: linkedGrill?.grillConversationId || null,
          repoMap: initialRepoMap,
          config: runtimeConfig,
          signal: linked.signal,
          classifyAbort: linked.classifyAbort,
          onProgress: (msg) => {
            store.appendProgress(runId, msg);
            pushLiveActivity(sessionId, msg);
          },
          onEvent: (ev) => {
            if (ev?.type === 'tool') shadowHandle.recordToolStep(ev);
          },
        });
      } catch (err) {
        await shadowHandle.fail({ errorMessage: err?.message || String(err) });
        const current = store.getRun(runId);
        if (current) {
          store.saveRun({
            ...current,
            phase: 'failed',
            lastProgress: `规划失败: ${err.message}`,
            error: err.message,
            lastError: makeLastError(err, 'plan', 0),
          });
        }
        throw err;
      } finally {
        endLiveActivity(sessionId, runId);
      }

      const { plan, warnings } = validateAndNormalizePlan(agyRes.structuredOutput);

      const worktree = prepareTaskWorktree({
        cwd,
        runId,
        taskTitle: plan.tasks[0]?.title || args.task.slice(0, 40),
        needsWorktree: plan.needs_worktree,
        policy: worktreePolicy,
        worktreesBaseDir: config.worktreesBaseDir,
        reposFile: config.reposFile,
      });

      const phase = autoConfirm ? 'executing' : 'awaiting_confirmation';
      const wallDur = resolveWallDuration(callStartedAtMs, agyRes);
      let nonGitBaseline = null;
      if (autoConfirm && !worktree.repoRoot && config.nonGitSnapshot) {
        try {
          nonGitBaseline = captureNonGitBaseline({
            workDir: worktree.workDir,
            runId,
            stateDir: store.rootDir,
            priorityPaths: collectPriorityPathsFromPlan(plan),
          });
        } catch {
          // Non-fatal: baseline capture failure must not abort planning
        }
      }
      let baselineTreeSha = null;
      if (autoConfirm && worktree.repoRoot) {
        try {
          const treeCap = captureGitWorktreeTreeSha(worktree.workDir);
          if (treeCap.ok && treeCap.treeSha) baselineTreeSha = treeCap.treeSha;
        } catch {
          // Non-fatal
        }
      }
      const draftRun = {
        ...store.getRun(runId),
        workDir: worktree.workDir,
        planConversationId: agyRes.conversationId || '',
        plan,
        warnings,
        worktree,
        nonGitBaseline,
        baselineTreeSha,
        phase,
        lastError: null,
        lastProgress: autoConfirm ? '规划完成，进入 DSH 小队执行阶段' : '规划完成，等待用户确认',
        planDurationSeconds: wallDur,
        planWallDurationSeconds: agyRes.wallDurationSeconds ?? null,
        planAgyCumulativeDurationSeconds: agyRes.agyCumulativeDurationSeconds ?? null,
        durationSource: agyRes.durationSource || 'legacy',
        observedReadFiles: Array.isArray(agyRes.observedReadFiles) ? agyRes.observedReadFiles : [],
        readonlyViolation: agyRes.readonlyViolation || null,
      };
      const markdown = renderPlanMarkdown(draftRun);
      const shadowSummary = await shadowHandle.finish({
        markdown,
        usage: agyRes.usage,
        durationSeconds: wallDur,
        keepOpen: false,
      });
      let shadowSessions = Array.isArray(draftRun.shadowSessions) ? [...draftRun.shadowSessions] : [];
      if (linkedGrill?.shadowSummary) {
        shadowSessions = upsertShadowSession(shadowSessions, linkedGrill.shadowSummary);
      }
      if (shadowSummary) {
        shadowSessions = upsertShadowSession(shadowSessions, shadowSummary);
      }
      const saved = store.saveRun({
        ...draftRun,
        shadowSessions,
      });
      return {
        run_id: saved.runId,
        phase: saved.phase,
        requires_confirmation: !autoConfirm,
        work_dir: saved.workDir,
        execution_mode: plan.execution_mode,
        risk_level: plan.risk_level,
        plan_conversation_id: saved.planConversationId || '',
        worktree: {
          created: Boolean(worktree.created),
          reason: worktree.reason || '',
          branch: worktree.branch || '',
          worktree_path: worktree.worktreePath || '',
          base_branch: worktree.baseBranch || '',
          track: worktree.track || 'non_git',
          repo_label: worktree.repoLabel || '',
        },
        plan,
        warnings,
        markdown,
      };
    },
    presentCall(args) {
      return {
        card: 'generic',
        title: `AGY 规划拆解 (${config.planModel})`,
        kind: 'other',
        rawInput: { task: String(args?.task || '').slice(0, 200), cwd: args?.cwd || '(session cwd)' },
      };
    },
  };

  // ── Tool 2: agy_confirm_plan ──────────────────────────────────────────────
  const agyConfirmTool = {
    name: 'agy_confirm_plan',
    description:
      'Approve or cancel a pending AGY plan run after user confirmation, transitioning its phase to executing or cancelled.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['run_id', 'action'],
      properties: {
        run_id: { type: 'string', description: 'Run ID returned by agy_plan.' },
        action: {
          type: 'string',
          enum: ['approve', 'cancel'],
          description: 'approve to start DSH swarm execution; cancel to abort the planned run.',
        },
        user_notes: {
          type: 'string',
          description: 'Optional refinements or extra constraints provided by the user upon approval.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['run_id', 'phase', 'work_dir', 'message'],
        properties: {
          run_id: { type: 'string' },
          phase: { type: 'string' },
          work_dir: { type: 'string' },
          message: { type: 'string' },
        },
      },
      render(_args, value) {
        return [{ type: 'text', text: value.message }];
      },
    },
    async execute(args) {
      const run = store.getRun(args.run_id);
      if (!run) {
        throw new Error(`Unknown AGY Pilot run_id "${args.run_id}"`);
      }
      if (args.action === 'approve') {
        if (run.phase !== 'awaiting_confirmation') {
          throw makePilotError(
            'INVALID_PHASE_TRANSITION',
            `Cannot approve run "${run.runId}" in phase "${run.phase}" (expected awaiting_confirmation).`,
          );
        }
      } else if (args.action === 'cancel') {
        if (!['awaiting_confirmation', 'executing', 'needs_fix'].includes(run.phase)) {
          throw makePilotError(
            'INVALID_PHASE_TRANSITION',
            `Cannot cancel run "${run.runId}" in phase "${run.phase}".`,
          );
        }
      }
      const nextPhase = args.action === 'approve' ? 'executing' : 'cancelled';
      let nonGitBaseline = run.nonGitBaseline || null;
      let baselineTreeSha = run.baselineTreeSha || null;
      if (
        nextPhase === 'executing' &&
        !nonGitBaseline &&
        !run.worktree?.repoRoot &&
        config.nonGitSnapshot
      ) {
        try {
          nonGitBaseline = captureNonGitBaseline({
            workDir: run.workDir || run.originCwd,
            runId: run.runId,
            stateDir: store.rootDir,
            priorityPaths: collectPriorityPathsFromPlan(run.plan),
          });
        } catch {
          // Non-fatal
        }
      }
      if (nextPhase === 'executing' && !baselineTreeSha && run.worktree?.repoRoot) {
        try {
          const treeCap = captureGitWorktreeTreeSha(run.workDir || run.originCwd);
          if (treeCap.ok && treeCap.treeSha) baselineTreeSha = treeCap.treeSha;
        } catch {
          // Non-fatal
        }
      }
      const updated = store.saveRun({
        ...run,
        phase: nextPhase,
        nonGitBaseline,
        baselineTreeSha,
        lastError: null,
        userApprovalNotes: args.user_notes || run.userApprovalNotes || '',
        lastProgress:
          nextPhase === 'executing'
            ? '用户已确认计划，DSH 小队执行中'
            : '用户已取消该 AGY 领航任务',
      });
      const message =
        nextPhase === 'executing'
          ? `计划 \`${updated.runId}\` 已确认，进入 DSH 小队执行阶段。请在 \`${updated.workDir}\` 按波次执行任务，完成后调用 \`agy_audit(run_id="${updated.runId}", ...)\`。`
          : `计划 \`${updated.runId}\` 已取消。`;
      return {
        run_id: updated.runId,
        phase: updated.phase,
        work_dir: updated.workDir,
        message,
      };
    },
    presentCall(args) {
      return {
        card: 'generic',
        title: `AGY 计划${args?.action === 'cancel' ? '取消' : '确认'}`,
        kind: 'other',
        rawInput: args,
      };
    },
  };

  // ── Tool 3: agy_audit ─────────────────────────────────────────────────────
  const agyAuditTool = {
    name: 'agy_audit',
    description:
      'Collect the real git diff (or non-git baseline diff) and non-empty verification outputs from the run workspace and invoke AGY (default Gemini Neon XHigh) for final audit. Enforces phase state machine and maxReviewRounds (total audit rounds including initial audit); supports force_re_audit=true for explicit human override.',
    timeoutMs: config.timeoutMs,
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['run_id', 'verification_summary'],
      properties: {
        run_id: {
          type: 'string',
          description: 'Run ID returned by agy_plan.',
        },
        verification_summary: {
          type: 'string',
          description: 'Required non-empty verification report listing each global_verify_cmds execution result or explicit skip reason.',
        },
        execution_notes: {
          type: 'string',
          description: 'Optional concise summary of changes completed by the DSH swarm.',
        },
        audit_session_mode: {
          type: 'string',
          enum: ['fresh', 'resume_plan'],
          description: 'Optional override for Round 1 audit session mode (default from config: fresh). Rework Round 2+ automatically resumes the audit session.',
        },
        force_re_audit: {
          type: 'boolean',
          description: 'When user explicitly requests re-auditing a passed or escalated run (or exceeding maxReviewRounds), set true to override the entry gate.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: [
          'run_id',
          'phase',
          'audit_round',
          'max_review_rounds',
          'verdict',
          'score',
          'escalated',
          'audit_conversation_id',
          'changed_files',
          'pr_hint',
          'audit',
          'markdown',
        ],
        properties: {
          run_id: { type: 'string' },
          phase: { type: 'string' },
          audit_round: { type: 'integer' },
          max_review_rounds: { type: 'integer' },
          verdict: { type: 'string', enum: ['PASS', 'NEEDS_FIX'] },
          score: { type: 'integer' },
          escalated: { type: 'boolean' },
          audit_conversation_id: { type: 'string' },
          changed_files: { type: 'array', items: { type: 'string' } },
          pr_hint: { type: 'string' },
          audit: { type: 'object' },
          markdown: { type: 'string' },
          next_action: { type: 'string' },
          consistency_warnings: { type: 'array', items: { type: 'string' } },
          wall_duration_seconds: { type: 'number' },
          observed_read_files: { type: 'array', items: { type: 'string' } },
          forced: { type: 'boolean' },
          readonly_violation: { type: 'object' },
          coverage_audit: { type: 'object' },
          boundary_check: { type: 'object' },
          delta_included: { type: 'boolean' },
        },
      },
      render(_args, value) {
        let footer = '';
        if (value.verdict === 'PASS') {
          footer = '\n\n审计通过，可以向用户交付最终结果。';
        } else if (value.escalated) {
          footer = '\n\n已达到最大审计总轮数，请停止继续自动返工，将以上审计问题清单和工作目录交由用户决定。';
        } else {
          footer = `\n\n审计未通过（第 ${value.audit_round}/${value.max_review_rounds} 轮）：请仅针对上述 issues 清单派 DSH 小队定向修复，重新运行验证命令后再次调用 \`agy_audit(run_id="${value.run_id}", ...)\` 复审。`;
        }
        return [{ type: 'text', text: `${value.markdown}${footer}` }];
      },
    },
    async execute(args, exec) {
      const verificationSummary = String(args?.verification_summary || '').trim();
      if (!verificationSummary) {
        throw makePilotError(
          'VERIFICATION_SUMMARY_REQUIRED',
          'agy_audit requires a non-empty verification_summary stating each global_verify_cmds result or explicit skip reason.',
        );
      }

      let run = store.getRun(args.run_id);
      if (!run) {
        throw new Error(`Unknown AGY Pilot run_id "${args.run_id}"`);
      }

      const auditSessionId = run.sessionId || getSessionId(exec?.agent?.session);
      // Recover stale zombie 'auditing' record left over from an older version crash/timeout
      if (
        run.phase === 'auditing' &&
        !liveActivities.has(auditSessionId) &&
        Date.now() - (Date.parse(run.updatedAt || '') || 0) > (config.timeoutMs || 900_000)
      ) {
        run = store.saveRun({
          ...run,
          phase: run.prevPhase || 'executing',
          auditRound: Math.max(0, (run.auditRound || 1) - 1),
          lastProgress: '检测到过期 auditing 状态，已自动恢复至上一阶段',
        });
      }

      const forced = Boolean(args.force_re_audit);
      const blockedPhases = new Set(['planning', 'awaiting_confirmation', 'auditing', 'cancelled', 'failed']);
      if (blockedPhases.has(run.phase)) {
        throw makePilotError(
          'AUDIT_PHASE_BLOCKED',
          `agy_audit is not allowed while run "${run.runId}" is in phase "${run.phase}".`,
        );
      }

      const prevPhase = run.phase;
      const nextRound = (run.auditRound || 0) + 1;
      const maxRounds = run.maxReviewRounds || config.maxReviewRounds;
      if ((run.auditRound || 0) >= maxRounds && !forced) {
        throw makePilotError(
          'AUDIT_MAX_ROUNDS_REACHED',
          `Run "${run.runId}" has reached maxReviewRounds (${maxRounds} total audit rounds). Pass force_re_audit=true only with explicit user override.`,
        );
      }

      if ((run.phase === 'passed' || run.phase === 'escalated') && !forced) {
        throw makePilotError(
          'AUDIT_ALREADY_FINALIZED',
          `Run "${run.runId}" is already finalized in phase "${run.phase}" (verdict=${run.lastAuditVerdict || 'unknown'}). Pass force_re_audit=true only with explicit user override.`,
        );
      }

      const sessionMode = args.audit_session_mode || run.auditSessionMode || config.auditSessionMode;
      const effModels = getEffectiveModels();
      const runtimeConfig = { ...config, planModel: effModels.planModel, auditModel: effModels.auditModel };

      const auditingRun = store.saveRun({
        ...run,
        auditModel: runtimeConfig.auditModel,
        prevPhase,
        forced,
        phase: 'auditing',
        auditRound: nextRound,
        lastProgress: `正在执行 AGY 第 ${nextRound}/${maxRounds} 轮终审 (${runtimeConfig.auditModel})...`,
      });

      const artifactDir = path.join(store.runsDir, auditingRun.runId);
      const ownedFiles = collectPriorityPathsFromPlan(auditingRun.plan);
      const repoInfo = inspectRepo(auditingRun.workDir);
      const diffInfo = repoInfo.isGit
        ? collectWorktreeDiff(
            auditingRun.workDir,
            auditingRun.worktree?.baseCommit ?? null,
            {
              maxDiffChars: config.maxDiffChars,
              ownedFiles,
              artifactDir,
              auditRound: nextRound,
            },
          )
        : diffNonGitBaseline({
            workDir: auditingRun.workDir,
            baseline: auditingRun.nonGitBaseline,
            maxDiffChars: config.maxDiffChars,
            ownedFiles,
            artifactDir,
            auditRound: nextRound,
          });

      let curTreeSha = null;
      let deltaDiffInfo = null;
      const nextAuditTrees = { ...(auditingRun.auditTrees || {}) };
      if (repoInfo.isGit) {
        try {
          const treeCap = captureGitWorktreeTreeSha(auditingRun.workDir);
          if (treeCap.ok && treeCap.treeSha) {
            curTreeSha = treeCap.treeSha;
            const prevTreeSha = nextAuditTrees[String(nextRound - 1)] || null;
            if (nextRound >= 2 && prevTreeSha) {
              deltaDiffInfo = collectGitTreeDeltaDiff(auditingRun.workDir, prevTreeSha, curTreeSha, {
                maxDiffChars: config.maxDiffChars,
                ownedFiles,
                artifactDir,
                auditRound: nextRound,
              });
            }
            nextAuditTrees[String(nextRound)] = curTreeSha;
          }
        } catch {
          // Non-fatal: fall back to full diff only
        }
      }
      const boundaryCheck = checkOwnedFilesBoundary({ diffInfo, plan: auditingRun.plan });

      startLiveActivity(auditSessionId, {
        kind: 'auditing',
        id: auditingRun.runId,
        model: runtimeConfig.auditModel,
        initialText: `正在执行 AGY 第 ${nextRound}/${maxRounds} 轮独立终审 (${runtimeConfig.auditModel})...`,
      });

      const shadowHandle = await shadowManager.beginRun({
        parentSessionId: auditSessionId,
        cwd: auditingRun.workDir || auditingRun.originCwd,
        role: 'auditor',
        agentName: `agy-auditor-r${nextRound}`,
        title: `AGY 终审 R${nextRound} · ${runtimeConfig.auditModel}`,
        model: runtimeConfig.auditModel,
        promptText:
          `独立终审第 ${nextRound}/${maxRounds} 轮（run=${auditingRun.runId}）：\n` +
          `任务：${String(auditingRun.task || '').slice(0, 800)}\n\n` +
          `DSH 实测验证输出：\n${verificationSummary.slice(0, 3000)}`,
      });

      let agyRes;
      const callStartedAtMs = Date.now();
      const linked = linkSignal(exec?.signal);
      try {
        agyRes = await runner.runAgyAudit({
          run: auditingRun,
          verificationSummary,
          executionNotes: args.execution_notes || '',
          diffInfo,
          deltaDiffInfo,
          boundaryCheck,
          auditSessionMode: sessionMode,
          boostMode: Boolean(auditingRun.boostMode),
          extraReadPaths: [artifactDir],
          config: runtimeConfig,
          signal: linked.signal,
          classifyAbort: linked.classifyAbort,
          onProgress: (msg) => {
            store.appendProgress(auditingRun.runId, msg);
            pushLiveActivity(auditSessionId, msg);
          },
          onEvent: (ev) => {
            if (ev?.type === 'tool') shadowHandle.recordToolStep(ev);
          },
        });
      } catch (err) {
        await shadowHandle.fail({ errorMessage: err?.message || String(err) });
        store.saveRun({
          ...auditingRun,
          phase: prevPhase,
          auditRound: nextRound - 1,
          lastProgress: `审计调用出错 [${err?.code || 'ERROR'}]: ${err?.message || String(err)}`,
          lastError: makeLastError(err, 'audit', nextRound),
        });
        throw err;
      } finally {
        endLiveActivity(auditSessionId, auditingRun.runId);
      }

      const activeDiff = deltaDiffInfo && deltaDiffInfo.status === 'ok' ? deltaDiffInfo : diffInfo;
      const observedReadFiles = Array.isArray(agyRes.observedReadFiles) ? agyRes.observedReadFiles : [];
      const coverageAudit = evaluateAuditCoverage({
        diffInfo: activeDiff,
        observedReadFiles,
        toolSteps: Array.isArray(agyRes.toolSteps) ? agyRes.toolSteps : [],
        workDir: auditingRun.workDir,
      });
      const audit = validateAndNormalizeAudit(agyRes.structuredOutput, {
        nextRound,
        maxRounds,
        coverageAudit,
        strictCoverageGate: config.strictCoverageGate,
        forced,
      });
      const escalated = audit.verdict === 'NEEDS_FIX' && nextRound >= maxRounds;
      const nextPhase =
        audit.verdict === 'PASS' ? 'passed' : escalated ? 'escalated' : 'needs_fix';

      const prHint = audit.verdict === 'PASS' ? makePrHint(auditingRun) : '';
      const readonlyViolation = agyRes.readonlyViolation || { detected: false, summary: '' };
      const wallDur = resolveWallDuration(callStartedAtMs, agyRes);
      const markdown = renderAuditMarkdown(
        { ...auditingRun, phase: nextPhase },
        audit,
        { prHint, escalated, forced, readonlyViolation, coverageAudit, boundaryCheck },
      );
      const shadowSummary = await shadowHandle.finish({
        markdown,
        usage: agyRes.usage,
        durationSeconds: wallDur,
        keepOpen: false,
      });
      const enrichedShadow = shadowSummary
        ? { ...shadowSummary, round: nextRound, verdict: audit.verdict, score: audit.score }
        : null;
      const nextShadowSessions = enrichedShadow
        ? upsertShadowSession(auditingRun.shadowSessions, enrichedShadow)
        : Array.isArray(auditingRun.shadowSessions)
          ? auditingRun.shadowSessions
          : [];

      const finalRun = store.saveRun({
        ...auditingRun,
        phase: nextPhase,
        auditTrees: nextAuditTrees,
        lastError: null,
        auditConversationId: agyRes.conversationId || auditingRun.auditConversationId || '',
        lastAuditVerdict: audit.verdict,
        lastAction: audit.next_action,
        lastProgress:
          audit.verdict === 'PASS'
            ? `AGY 终审通过 (${audit.score}/100)`
            : escalated
              ? `第 ${nextRound} 轮仍未通过，已达审计总轮数上限交人工`
              : `第 ${nextRound} 轮需定向返工 (${audit.issues.length} 项问题)`,
        shadowSessions: nextShadowSessions,
        audits: [
          ...(Array.isArray(auditingRun.audits) ? auditingRun.audits : []),
          {
            round: nextRound,
            at: new Date().toISOString(),
            verdict: audit.verdict,
            score: audit.score,
            summary: audit.summary || '',
            issuesCount: audit.issues.length,
            issues: audit.issues.slice(0, 12),
            nextAction: audit.next_action,
            consistencyWarnings: audit.consistency_warnings || [],
            model: runtimeConfig.auditModel,
            wallDurationSeconds: wallDur,
            agyCumulativeDurationSeconds: agyRes.agyCumulativeDurationSeconds ?? null,
            durationSeconds: wallDur,
            durationSource: agyRes.durationSource || 'wall',
            observedReadFiles: Array.isArray(agyRes.observedReadFiles) ? agyRes.observedReadFiles : [],
            forced,
            diffArtifactPath: diffInfo.artifactDiffPath || '',
            diffManifestPath: diffInfo.artifactManifestPath || '',
            diffStatus: diffInfo.status || 'ok',
            diffTruncated: Boolean(diffInfo.truncated),
            readonlyViolation,
            coverageAudit,
            boundaryCheck,
            deltaIncluded: Boolean(deltaDiffInfo && deltaDiffInfo.status === 'ok'),
            deltaArtifactPath: deltaDiffInfo?.artifactDiffPath || '',
            treeSha: curTreeSha || null,
            conversationId: agyRes.conversationId || '',
            shadowSessionId: enrichedShadow?.id || null,
          },
        ],
      });

      return {
        run_id: finalRun.runId,
        phase: finalRun.phase,
        audit_round: nextRound,
        max_review_rounds: maxRounds,
        verdict: audit.verdict,
        score: audit.score,
        escalated,
        audit_conversation_id: finalRun.auditConversationId || '',
        changed_files: diffInfo.changedFiles,
        pr_hint: prHint,
        audit,
        markdown,
        next_action: audit.next_action,
        consistency_warnings: audit.consistency_warnings || [],
        wall_duration_seconds: wallDur,
        observed_read_files: Array.isArray(agyRes.observedReadFiles) ? agyRes.observedReadFiles : [],
        forced,
        readonly_violation: readonlyViolation,
        coverage_audit: coverageAudit,
        boundary_check: boundaryCheck,
        delta_included: Boolean(deltaDiffInfo && deltaDiffInfo.status === 'ok'),
      };
    },
    presentCall(args) {
      return {
        card: 'generic',
        title: `AGY 终审 (${config.auditModel})`,
        kind: 'other',
        rawInput: { run_id: args?.run_id },
      };
    },
  };

  // ── Tool 4: agy_pilot_status ──────────────────────────────────────────────
  const agyStatusTool = {
    name: 'agy_pilot_status',
    description:
      'Inspect AGY Pilot mode for the current session, recent runs, and local agy CLI authentication health.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        run_id: {
          type: 'string',
          description: 'Optional specific run_id to inspect.',
        },
        check_health: {
          type: 'boolean',
          description: 'When true, runs `agy login --status` to verify CLI readiness.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['session_mode', 'agy_bin', 'plan_model', 'audit_model', 'audit_session_mode', 'max_review_rounds', 'health', 'recent_runs'],
        properties: {
          session_mode: { type: 'string', enum: [...PILOT_MODES] },
          agy_bin: { type: 'string' },
          plan_model: { type: 'string' },
          audit_model: { type: 'string' },
          audit_session_mode: { type: 'string' },
          max_review_rounds: { type: 'integer' },
          health: {
            type: 'object',
            additionalProperties: false,
            required: ['checked', 'ok', 'status_text'],
            properties: {
              checked: { type: 'boolean' },
              ok: { type: 'boolean' },
              status_text: { type: 'string' },
            },
          },
          recent_runs: { type: 'array' },
        },
      },
      render(_args, value) {
        const lines = [
          `AGY Pilot 模式：\`${value.session_mode}\` | 规划模型：\`${value.plan_model}\` | 审计模型：\`${value.audit_model}\` | 审计会话：\`${value.audit_session_mode}\` | 最大审计总轮数：${value.max_review_rounds}`,
        ];
        if (value.health.checked) {
          lines.push(`AGY CLI 状态：${value.health.ok ? '正常' : '异常'} (${value.health.status_text})`);
        }
        if (value.recent_runs.length > 0) {
          lines.push('近期任务：');
          for (const r of value.recent_runs) {
            lines.push(`- \`${r.runId}\` [${r.phase}] round=${r.auditRound}/${r.maxReviewRounds} ${r.lastProgress || ''}`);
          }
        }
        return [{ type: 'text', text: lines.join('\n') }];
      },
    },
    async execute(args, exec) {
      const sessionId = getSessionId(exec?.agent?.session);
      const sessionMode = store.getSessionMode(sessionId);
      let health = { checked: false, ok: true, status_text: '' };
      if (args?.check_health) {
        const h = await runner.checkAgyHealth(config);
        health = { checked: true, ok: Boolean(h.ok), status_text: h.statusText || '' };
      }
      const runs = args?.run_id
        ? [store.getRun(args.run_id)].filter(Boolean)
        : store.listRecentRuns(sessionId, 5);
      const effModels = getEffectiveModels();
      return {
        session_mode: sessionMode,
        agy_bin: resolveAgyBin(config.agyBin),
        plan_model: effModels.planModel,
        audit_model: effModels.auditModel,
        audit_session_mode: config.auditSessionMode,
        max_review_rounds: config.maxReviewRounds,
        health,
        recent_runs: runs.map(summarizeRunForClient),
      };
    },
  };

  // Register all 5 tools
  for (const tool of [agyGrillTool, agyPlanTool, agyConfirmTool, agyAuditTool, agyStatusTool]) {
    ctx.effect(
      () => ctx.tools.register(tool),
      `dsh-agy-pilot: tool ${tool.name}`,
    );
  }

  // Register static system prompt section + dynamic per-session context
  ctx.effect(
    () =>
      ctx.systemPrompt.section({
        name: 'plugin:dsh-agy-pilot',
        order: 1680,
        interpolate: false,
        text: STATIC_PROMPT_SECTION,
      }),
    'dsh-agy-pilot: system prompt section',
  );

  ctx.effect(
    () =>
      ctx.systemPrompt.context({
        name: 'plugin:dsh-agy-pilot:runtime',
        order: 680,
        interpolate: false,
        required: true,
        text: (assembleCtx) => buildRuntimeContext(store, config, assembleCtx),
      }),
    'dsh-agy-pilot: runtime context',
  );

  // Optional: slash commands (`/team-run` and `/agy-pilot`)
  ctx.inject?.(['commands'], (scope) => {
    const commands = scope.commands;
    if (typeof commands?.register !== 'function') return;

    const registerSafe = (def) => {
      try {
        return commands.register(def);
      } catch (err) {
        scope.logger?.warn?.(`[dsh-agy-pilot] failed to register /${def.name}: ${err?.message || err}`);
        return undefined;
      }
    };

    scope.effect(
      () =>
        registerSafe({
          definitionId: brand('dsh-agy-pilot:team-run'),
          name: 'team-run',
          description: '启动「AGY Neon XHigh 规划拆解 → DSH 蜂群执行 → AGY 终审」三段式任务（支持 --auto 跳过确认）',
          input: { hint: '[--auto] <任务需求>', attachments: true },
          handler: (invocation) => {
            const parsed = parseTeamRunInput(invocation.rawInput);
            if (!parsed.task) {
              return {
                kind: 'error',
                text: '用法：`/team-run [--auto] <任务需求>`（例如 `/team-run 重构插件路由并补齐单测`）',
              };
            }
            const sessionId = getSessionId(invocation.agent?.session);
            if (sessionId) {
              store.setSessionMode(sessionId, parsed.auto ? 'auto' : 'confirm');
            }
            const attachments = Array.isArray(invocation.attachments) ? invocation.attachments : [];
            invocation.agent.followup(
              makeUserMessage({
                content: [
                  ...attachments,
                  { type: 'text', text: buildTeamRunFollowupText(parsed.task, parsed.auto) },
                ],
                source: { kind: 'user' },
              }),
            );
            return {
              kind: 'success',
              text: `已启动 AGY Pilot（${parsed.auto ? '全自动模式' : '规划后确认模式'}），正在交给 DSH 主控调用 AGY 规划...`,
            };
          },
        }),
      'dsh-agy-pilot: /team-run command',
    );

    scope.effect(
      () =>
        registerSafe({
          definitionId: brand('dsh-agy-pilot:grill-run'),
          name: 'grill-run',
          description: '从 AGY /grill-me 逐题意图拷问起步，聊透后自动规划拆解 → DSH 蜂群执行 → AGY 终审（支持 --auto 跳过计划确认）',
          input: { hint: '[--auto] <需求或模糊想法>', attachments: true },
          handler: (invocation) => {
            const parsed = parseTeamRunInput(invocation.rawInput);
            if (!parsed.task) {
              return {
                kind: 'error',
                text: '用法：`/grill-run [--auto] <任务需求>`（例如 `/grill-run 帮我给网关做一套限流与熔断`）',
              };
            }
            const sessionId = getSessionId(invocation.agent?.session);
            if (sessionId) {
              store.setSessionMode(sessionId, parsed.auto ? 'auto' : 'confirm');
            }
            const eff = getEffectiveModels();
            const attachments = Array.isArray(invocation.attachments) ? invocation.attachments : [];
            invocation.agent.followup(
              makeUserMessage({
                content: [
                  ...attachments,
                  { type: 'text', text: buildGrillRunFollowupText(parsed.task, parsed.auto, eff.grillEngine) },
                ],
                source: { kind: 'user' },
              }),
            );
            return {
              kind: 'success',
              text: `已启动 AGY 意图拷问流程（引擎：${eff.grillEngine.toUpperCase()}，${parsed.auto ? '规划后自动执行' : '规划后等你确认'}）...`,
            };
          },
        }),
      'dsh-agy-pilot: /grill-run command',
    );

    scope.effect(
      () =>
        registerSafe({
          definitionId: brand('dsh-agy-pilot:agy-pilot'),
          name: 'agy-pilot',
          description: '切换或查看当前会话的 AGY 领航模式（on | auto | off | status）',
          input: { hint: '[on|auto|off|status]' },
          handler: async (invocation) => {
            const sessionId = getSessionId(invocation.agent?.session);
            const arg = String(invocation.rawInput || '').trim().toLowerCase();
            if (!arg || arg === 'status') {
              const mode = store.getSessionMode(sessionId);
              const active = store.getActiveRunForSession(sessionId);
              const health = await runner.checkAgyHealth(config);
              const usage = await getUsageCached({ force: false, allowStale: true });
              const effModels = getEffectiveModels();
              const lines = [
                `当前会话 AGY 领航模式：**${mode}**（\`on\`=规划后确认, \`auto\`=全自动, \`off\`=关闭）`,
                `意图预处理：**${effModels.intentMode}**（拷问引擎：\`${effModels.grillEngine}\`） | 模型：规划 \`${effModels.planModel}\` / 审计 \`${effModels.auditModel}\``,
                `审计会话：\`${config.auditSessionMode}\` | 最大审计总轮数：${config.maxReviewRounds} 轮（含初审）`,
                `只读策略：\`${config.readOnlyPolicy}\` | SSH 探查：${config.allowSshInspect ? '允许' : '禁止'}` ,
                `AGY CLI：${health.ok ? '✅ 已登录可用' : '❌ 不可用'}（${health.statusText}）`,
              ];
              if (usage.ok && Array.isArray(usage.groups) && usage.groups.length > 0) {
                for (const g of usage.groups) {
                  const summary = (g.buckets || [])
                    .map((b) => `${b.window === '5h' ? '5小时' : '周额度'} ${b.remainingPercent}%`)
                    .join(' · ');
                  lines.push(`额度（${g.name}）：${summary}`);
                }
              }
              if (active) {
                lines.push(`活跃任务：\`${active.runId}\` [${active.phase}] ${active.lastProgress || ''}`);
              }
              return { kind: 'success', text: lines.join('\n') };
            }
            const mapped = arg === 'on' || arg === 'confirm' ? 'confirm' : arg === 'auto' ? 'auto' : arg === 'off' ? 'off' : null;
            if (!mapped) {
              return { kind: 'error', text: '用法：`/agy-pilot [on|auto|off|status]`' };
            }
            if (!sessionId) {
              return { kind: 'error', text: '当前无有效会话 ID，无法保存模式。' };
            }
            store.setSessionMode(sessionId, mapped);
            const label = mapped === 'confirm' ? '已开启（规划后确认）' : mapped === 'auto' ? '已开启（全自动跳过确认）' : '已关闭';
            return { kind: 'success', text: `当前会话 AGY 领航${label}。` };
          },
        }),
      'dsh-agy-pilot: /agy-pilot command',
    );
  });

  // Optional: authenticated Web routes on DSH's shared connection channel (NO loopback bypass!)
  ctx.inject?.(['connection'], (scope) => {
    const fetchReg = scope.connection?.fetch;
    if (typeof fetchReg?.register !== 'function') return;

    scope.effect(
      () =>
        fetchReg.register({
          path: STATE_PATH,
          methods: ['GET'],
          requestBody: 'buffered',
          fetch: (request) => {
            const url = new URL(request.url);
            const sessionId = url.searchParams.get('sessionId') || '';
            const mode = store.getSessionMode(sessionId);
            const activeRun = summarizeRunForClient(store.getActiveRunForSession(sessionId));
            const liveActivity = liveActivities.get(sessionId) || null;
            // Gently warm up quota & model caches in background so first hover pops up instantly
            if (!usageCache && !usageInFlight) {
              refreshUsageNow().catch(() => {});
            }
            if (!modelsCache && !modelsInFlight) {
              refreshModelsNow().catch(() => {});
            }
            const effModels = getEffectiveModels();
            return Response.json({
              ok: true,
              mode,
              activeRun,
              liveActivity,
              config: {
                planModel: effModels.planModel,
                auditModel: effModels.auditModel,
                syncModels: effModels.syncModels,
                intentMode: effModels.intentMode,
                grillEngine: effModels.grillEngine,
                auditSessionMode: config.auditSessionMode,
                maxReviewRounds: config.maxReviewRounds,
                readOnlyPolicy: config.readOnlyPolicy,
                allowSshInspect: config.allowSshInspect,
                strictCoverageGate: config.strictCoverageGate,
                enableRepoMap: config.enableRepoMap,
              },
            });
          },
        }),
      'dsh-agy-pilot: GET state route',
    );

    scope.effect(
      () =>
        fetchReg.register({
          path: MODELS_PATH,
          methods: ['GET', 'POST'],
          requestBody: 'buffered',
          fetch: async (request) => {
            if (request.method === 'GET') {
              const url = new URL(request.url);
              const force = url.searchParams.get('force') === '1' || url.searchParams.get('force') === 'true';
              const data = await getModelsCached({ force, allowStale: !force });
              return Response.json(data);
            }
            let body;
            try {
              body = await request.json();
            } catch {
              return Response.json({ ok: false, error: 'Invalid JSON body' }, { status: 400 });
            }
            const patch = {};
            const validIdRe = /^[a-z0-9][a-z0-9._-]{1,80}$/i;
            if (typeof body?.syncModels === 'boolean') {
              patch.syncModels = body.syncModels;
            }
            if (body?.planModel !== undefined) {
              if (typeof body.planModel !== 'string' || !validIdRe.test(body.planModel.trim())) {
                return Response.json({ ok: false, error: 'Invalid planModel' }, { status: 400 });
              }
              patch.planModel = body.planModel.trim();
            }
            if (body?.auditModel !== undefined) {
              if (typeof body.auditModel !== 'string' || !validIdRe.test(body.auditModel.trim())) {
                return Response.json({ ok: false, error: 'Invalid auditModel' }, { status: 400 });
              }
              patch.auditModel = body.auditModel.trim();
            }
            if (body?.intentMode !== undefined) {
              if (!INTENT_MODES.includes(body.intentMode)) {
                return Response.json({ ok: false, error: `Invalid intentMode "${body.intentMode}"` }, { status: 400 });
              }
              patch.intentMode = body.intentMode;
            }
            if (body?.grillEngine !== undefined) {
              if (!GRILL_ENGINES.includes(body.grillEngine)) {
                return Response.json({ ok: false, error: `Invalid grillEngine "${body.grillEngine}"` }, { status: 400 });
              }
              patch.grillEngine = body.grillEngine;
            }
            if (Object.keys(patch).length === 0) {
              return Response.json({ ok: false, error: 'No model preference fields provided' }, { status: 400 });
            }
            store.setModelPreferences(patch);
            const eff = getEffectiveModels();
            return Response.json({ ok: true, ...eff });
          },
        }),
      'dsh-agy-pilot: GET/POST models route',
    );

    scope.effect(
      () =>
        fetchReg.register({
          path: USAGE_PATH,
          methods: ['GET'],
          requestBody: 'buffered',
          fetch: async (request) => {
            const url = new URL(request.url);
            const force = url.searchParams.get('force') === '1' || url.searchParams.get('force') === 'true';
            const data = await getUsageCached({ force, allowStale: !force });
            return Response.json(data);
          },
        }),
      'dsh-agy-pilot: GET usage route',
    );

    const descendantMetaCache = new Map();
    const DESCENDANT_META_TTL_MS = 4_000;

    async function readSessionProjectionsSafe(id, keys) {
      try {
        const brandedId = brand(id);
        const sessionsSvc = hostServices.sessions || (typeof ctx.get === 'function' ? ctx.get('sessions') : ctx.sessions);
        const projSvc =
          hostServices.sessionProjections ||
          (typeof ctx.get === 'function' ? ctx.get('sessionProjections') : ctx.sessionProjections);
        const persistSvc =
          hostServices.sessionPersistence ||
          (typeof ctx.get === 'function' ? ctx.get('sessionPersistence') : ctx.sessionPersistence);
        const querySvc =
          hostServices.sessionQuery || (typeof ctx.get === 'function' ? ctx.get('sessionQuery') : ctx.sessionQuery);

        const live = typeof sessionsSvc?.get === 'function' ? sessionsSvc.get(brandedId) : undefined;
        if (live !== undefined && typeof projSvc?.getProjections === 'function') {
          const res = await Promise.resolve(projSvc.getProjections(live, keys)).catch(() => undefined);
          if (res?.values && !('error' in res)) return { values: res.values, running: true };
        }
        if (typeof persistSvc?.stat === 'function' && typeof projSvc?.getProjectionsFromCache === 'function') {
          const stored = await Promise.resolve(persistSvc.stat(brandedId)).catch(() => undefined);
          if (stored?.header?.id === id) {
            const res = await Promise.resolve(projSvc.getProjectionsFromCache(stored.header, keys)).catch(() => undefined);
            if (res?.values && !('error' in res)) {
              const hasAll = keys.every((k) => res.values[k] !== undefined);
              if (hasAll) return { values: res.values, running: false };
            }
          }
        }
        if (typeof querySvc?.observeSession === 'function') {
          const handle = await Promise.resolve(querySvc.observeSession(brandedId)).catch(() => undefined);
          if (handle) {
            try {
              const vals = handle.projections?.values || null;
              if (vals) return { values: vals, running: Boolean(live) };
            } finally {
              if (typeof handle[Symbol.dispose] === 'function') handle[Symbol.dispose]();
              else if (typeof handle.dispose === 'function') handle.dispose();
            }
          }
        }
      } catch {
        // Optional DSH projection services — fail silently
      }
      return null;
    }

    async function collectDescendantMeta(rootSessionId, force = false) {
      if (!rootSessionId) return {};
      const cached = descendantMetaCache.get(rootSessionId);
      if (!force && cached && Date.now() - cached.at < DESCENDANT_META_TTL_MS) {
        return cached.data;
      }
      const meta = {};
      try {
        const rootProj = await readSessionProjectionsSafe(rootSessionId, ['subagentCatalog']);
        const rootCatalog = Array.isArray(rootProj?.values?.subagentCatalog) ? rootProj.values.subagentCatalog : [];
        if (rootCatalog.length === 0) {
          descendantMetaCache.set(rootSessionId, { at: Date.now(), data: meta });
          return meta;
        }
        const visited = new Set([rootSessionId]);
        const queue = rootCatalog.map((entry, idx) => ({
          entry,
          parentId: rootSessionId,
          depth: 1,
          order: idx,
        }));
        const MAX_DEPTH = 5;
        const MAX_NODES = 128;
        while (queue.length > 0 && Object.keys(meta).length < MAX_NODES) {
          const item = queue.shift();
          const cid = item?.entry?.id;
          if (!cid || typeof cid !== 'string' || visited.has(cid)) continue;
          visited.add(cid);
          const childProj = await readSessionProjectionsSafe(cid, ['subagentCatalog', 'subagent', 'subagentTiming']);
          const vals = childProj?.values || {};
          const timing = vals.subagentTiming && typeof vals.subagentTiming === 'object' ? vals.subagentTiming : null;
          const settledMs = Number.isFinite(timing?.settledMs) && timing.settledMs > 0 ? timing.settledMs : null;
          const activeMs =
            timing?.active && Number.isFinite(timing.active.through) && Number.isFinite(timing.active.since)
              ? Math.max(0, timing.active.through - timing.active.since)
              : 0;
          const durationMs = (settledMs || 0) + activeMs > 0 ? (settledMs || 0) + activeMs : null;
          meta[cid] = {
            id: cid,
            parentId: item.parentId,
            depth: item.depth,
            order: item.order,
            name: typeof item.entry.name === 'string' ? item.entry.name : '',
            label:
              (typeof item.entry.label === 'string' && item.entry.label) ||
              (typeof vals.subagent?.label === 'string' && vals.subagent.label) ||
              '',
            createdAt: Number.isFinite(item.entry.createdAt) ? item.entry.createdAt : null,
            durationMs,
            running: Boolean(childProj?.running && !timing?.lastTurnCompleted),
          };
          if (item.depth < MAX_DEPTH && Array.isArray(vals.subagentCatalog) && vals.subagentCatalog.length > 0) {
            vals.subagentCatalog.forEach((subEntry, subIdx) => {
              queue.push({
                entry: subEntry,
                parentId: cid,
                depth: item.depth + 1,
                order: subIdx,
              });
            });
          }
        }
      } catch {
        // Optional — return whatever was collected
      }
      descendantMetaCache.set(rootSessionId, { at: Date.now(), data: meta });
      return meta;
    }

    const buildOverviewPayload = (sessionId, requestedRunId = '', descendantMeta = undefined) => {
      const mode = store.getSessionMode(sessionId);
      const effModels = getEffectiveModels();
      const recentRuns = store.listRecentRuns(sessionId, 10);
      const selectedRun =
        (requestedRunId && recentRuns.find((r) => r.runId === requestedRunId)) ||
        recentRuns[0] ||
        null;
      const linkedGrill =
        (selectedRun?.grillId && store.getGrill(selectedRun.grillId)) ||
        (typeof store.getLatestGrillForSession === 'function' ? store.getLatestGrillForSession(sessionId) : null) ||
        null;
      const unsyncedCount = countUnsyncedPhases(selectedRun, linkedGrill);
      return {
        ok: true,
        sessionId,
        mode,
        liveActivity: liveActivities.get(sessionId) || null,
        ...(descendantMeta ? { descendantMeta } : {}),
        config: {
          planModel: effModels.planModel,
          auditModel: effModels.auditModel,
          syncModels: effModels.syncModels,
          intentMode: effModels.intentMode,
          grillEngine: effModels.grillEngine,
          auditSessionMode: config.auditSessionMode,
          maxReviewRounds: config.maxReviewRounds,
          readOnlyPolicy: config.readOnlyPolicy,
          allowSshInspect: config.allowSshInspect,
          strictCoverageGate: config.strictCoverageGate,
          enableRepoMap: config.enableRepoMap,
        },
        run: summarizeRunForOverview(selectedRun),
        recentRuns: recentRuns.map(summarizeRunForClient),
        grill: summarizeGrillForOverview(linkedGrill),
        fleetBridge: {
          available: shadowManager.isAvailable(),
          unsyncedCount,
          syncedCount: Array.isArray(selectedRun?.shadowSessions)
            ? selectedRun.shadowSessions.length
            : linkedGrill?.shadowSessionId
              ? 1
              : 0,
        },
      };
    };

    scope.effect(
      () =>
        fetchReg.register({
          path: OVERVIEW_PATH,
          methods: ['GET'],
          requestBody: 'buffered',
          fetch: async (request) => {
            const url = new URL(request.url);
            const sessionId = (url.searchParams.get('sessionId') || '').trim();
            const runId = (url.searchParams.get('runId') || '').trim();
            const force = url.searchParams.get('force') === '1';
            if (!sessionId) {
              return Response.json({ ok: false, error: 'sessionId is required' }, { status: 400 });
            }
            if (!usageCache && !usageInFlight) {
              refreshUsageNow().catch(() => {});
            }
            const descendantMeta = await collectDescendantMeta(sessionId, force);
            return Response.json(buildOverviewPayload(sessionId, runId, descendantMeta));
          },
        }),
      'dsh-agy-pilot: GET overview route',
    );

    scope.effect(
      () =>
        fetchReg.register({
          path: SYNC_FLEET_PATH,
          methods: ['POST'],
          requestBody: 'buffered',
          fetch: async (request) => {
            let body;
            try {
              body = await request.json();
            } catch {
              return Response.json({ ok: false, error: 'Invalid JSON body' }, { status: 400 });
            }
            const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
            const requestedRunId = typeof body?.runId === 'string' ? body.runId.trim() : '';
            if (!sessionId) {
              return Response.json({ ok: false, error: 'sessionId is required' }, { status: 400 });
            }
            if (!shadowManager.isAvailable()) {
              return Response.json(
                { ok: false, error: '当前 DSH 宿主未开放 sessions/sessionData 持久化服务，暂不支持同步进原生编队。' },
                { status: 503 },
              );
            }
            const recentRuns = store.listRecentRuns(sessionId, 10);
            let run =
              (requestedRunId && recentRuns.find((r) => r.runId === requestedRunId)) ||
              recentRuns[0] ||
              null;
            let grill =
              (run?.grillId && store.getGrill(run.grillId)) ||
              (typeof store.getLatestGrillForSession === 'function' ? store.getLatestGrillForSession(sessionId) : null) ||
              null;
            if (!run && !grill) {
              return Response.json({ ok: false, error: '当前会话暂无可同步的 AGY 领航记录' }, { status: 404 });
            }

            const created = [];
            let shadows = Array.isArray(run?.shadowSessions) ? [...run.shadowSessions] : [];
            const baseCwd = run?.workDir || run?.originCwd || grill?.cwd || process.cwd();

            try {
              // 1. Backfill Grill phase if unsynced
              if (grill && !grill.shadowSessionId && !shadows.some((s) => s.role === 'grill')) {
                const grillStartMs = Date.parse(grill.createdAt || '') || Date.now();
                const rawGrillEndMs = Date.parse(grill.updatedAt || '') || grillStartMs + 60_000;
                const runStartMs = Date.parse(run?.createdAt || '');
                const boundedEndMs =
                  Number.isFinite(runStartMs) && runStartMs > grillStartMs
                    ? Math.min(rawGrillEndMs, runStartMs)
                    : rawGrillEndMs;
                const grillDurSec = Math.max(1, Math.min(3600, Math.round((boundedEndMs - grillStartMs) / 1000)));
                const res = await shadowManager.materializeCompleted({
                  parentSessionId: sessionId,
                  cwd: grill.cwd || baseCwd,
                  role: 'grill',
                  agentName: 'agy-grill',
                  title: `AGY 意图拷问 · ${grill.planModel || config.planModel}`,
                  model: grill.planModel || config.planModel,
                  promptText: `意图拷问（${grill.round || 1}/${grill.maxRounds || 5} 轮）：\n${grill.task || ''}`,
                  toolSteps: [],
                  markdown: renderHistoricalGrillMarkdown(grill),
                  createdAtMs: grillStartMs,
                  durationSeconds: grillDurSec,
                });
                if (res) {
                  created.push(res);
                  shadows = upsertShadowSession(shadows, res);
                  grill = store.saveGrill({
                    ...grill,
                    shadowSessionId: res.id,
                    shadowName: res.name,
                    shadowSummary: res,
                  });
                }
              }

              // 2. Backfill Architect Plan phase if unsynced
              if (run?.plan && !shadows.some((s) => s.role === 'architect')) {
                const planSteps = Array.isArray(run.progressTail)
                  ? run.progressTail
                      .filter((p) => /读取文件|执行只读命令|搜索代码|扫描目录|调用 /.test(String(p?.text || '')))
                      .map((p) => ({ at: p.at, toolName: 'inspect', params: { step: p.text }, summary: p.text }))
                  : [];
                const res = await shadowManager.materializeCompleted({
                  parentSessionId: sessionId,
                  cwd: baseCwd,
                  role: 'architect',
                  agentName: 'agy-architect',
                  title: `AGY 架构规划 · ${run.planModel || config.planModel}`,
                  model: run.planModel || config.planModel,
                  promptText: `架构规划任务：\n${run.task || ''}`,
                  toolSteps: planSteps,
                  markdown: renderPlanMarkdown(run),
                  createdAtMs: Date.parse(run.createdAt || '') || Date.now(),
                  durationSeconds: run.planDurationSeconds ?? null,
                });
                if (res) {
                  created.push(res);
                  shadows = upsertShadowSession(shadows, res);
                }
              }

              // 3. Backfill Audit rounds if unsynced
              if (run && Array.isArray(run.audits) && run.audits.length > 0) {
                const nextAudits = [...run.audits];
                for (let i = 0; i < nextAudits.length; i++) {
                  const a = nextAudits[i];
                  const round = Number(a?.round) || i + 1;
                  if (shadows.some((s) => s.role === 'auditor' && Number(s.round) === round)) continue;
                  const auditModel = a?.model || run.auditModel || run.planModel || config.auditModel;
                  const res = await shadowManager.materializeCompleted({
                    parentSessionId: sessionId,
                    cwd: baseCwd,
                    role: 'auditor',
                    agentName: `agy-auditor-r${round}`,
                    title: `AGY 终审 R${round} · ${auditModel}`,
                    model: auditModel,
                    promptText: `独立终审第 ${round} 轮（run=${run.runId}）：\n${String(run.task || '').slice(0, 1000)}`,
                    toolSteps: [],
                    markdown: renderHistoricalAuditMarkdown(run, a),
                    createdAtMs: Date.parse(a?.at || run.updatedAt || '') || Date.now(),
                    durationSeconds: a?.durationSeconds ?? null,
                  });
                  if (res) {
                    const enriched = {
                      ...res,
                      round,
                      verdict: a?.verdict || run.lastAuditVerdict || 'PASS',
                      score: a?.score ?? null,
                    };
                    created.push(enriched);
                    shadows = upsertShadowSession(shadows, enriched);
                    nextAudits[i] = { ...a, shadowSessionId: enriched.id };
                  }
                }
                run = store.saveRun({
                  ...run,
                  shadowSessions: shadows,
                  audits: nextAudits,
                });
              } else if (run && shadows.length > 0) {
                run = store.saveRun({
                  ...run,
                  shadowSessions: shadows,
                });
              }

              return Response.json({
                ok: true,
                createdCount: created.length,
                created,
                overview: buildOverviewPayload(sessionId, run?.runId || requestedRunId),
              });
            } catch (err) {
              return Response.json(
                { ok: false, error: `同步进原生编队失败：${err?.message || String(err)}` },
                { status: 500 },
              );
            }
          },
        }),
      'dsh-agy-pilot: POST sync-fleet route',
    );

    scope.effect(
      () =>
        fetchReg.register({
          path: MODE_PATH,
          methods: ['POST'],
          requestBody: 'buffered',
          fetch: async (request) => {
            let body;
            try {
              body = await request.json();
            } catch {
              return Response.json({ ok: false, error: 'Invalid JSON body' }, { status: 400 });
            }
            const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
            const mode = typeof body?.mode === 'string' ? body.mode.trim() : '';
            if (!sessionId) {
              return Response.json({ ok: false, error: 'sessionId is required' }, { status: 400 });
            }
            if (!PILOT_MODES.includes(mode)) {
              return Response.json(
                { ok: false, error: `Invalid mode "${mode}". Expected off | confirm | auto` },
                { status: 400 },
              );
            }
            store.setSessionMode(sessionId, mode);
            return Response.json({
              ok: true,
              sessionId,
              mode,
              activeRun: summarizeRunForClient(store.getActiveRunForSession(sessionId)),
            });
          },
        }),
      'dsh-agy-pilot: POST mode route',
    );
  });

  return { config, store };
}
