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
  CHECKPOINT_TRIGGERS,
  checkOwnedFilesBoundary,
  evaluateAuditCoverage,
  getEffectivePlan,
  normalizeModelConstraints,
  renderAuditMarkdown,
  renderCheckpointReviewMarkdown,
  renderGrillMarkdown,
  renderPlanMarkdown,
  validateAndNormalizeAudit,
  validateAndNormalizeCheckpointReview,
  validateAndNormalizeGrill,
  validateAndNormalizePlan,
} from './schemas.mjs';
import { COMPUTE_PROFILES, GRILL_ENGINES, INTENT_MODES, PILOT_MODES, PilotStateStore } from './state-store.mjs';
import {
  captureGitWorktreeTreeSha,
  collectGitTreeDeltaDiff,
  collectWaveDeltaUnion,
  collectWorktreeDiff,
  commitWaveCheckpoint,
  initSubprojectGit,
  inspectGitHeadRefs,
  inspectRepo,
  prepareTaskWorktree,
} from './git-worktree.mjs';
import { captureNonGitBaseline, captureNonGitWaveCheckpoint, diffNonGitBaseline } from './non-git-snapshot.mjs';
import { buildRepoMap } from './repo-map.mjs';
import {
  checkAgyHealth,
  discoverWaveVisualArtifacts,
  fetchAgyModels,
  fetchAgyUsage,
  resolveAgyBin,
  runAgyAudit,
  runAgyCheckpointReview,
  runAgyGrill,
  runAgyPlan,
  sanitizeCheckpointArtifactPaths,
  VISUAL_IMAGE_EXT_RE,
} from './agy-runner.mjs';
import { ShadowSessionManager } from './shadow-session.mjs';
import { assessLeadToolCall, LEAD_WRITE_GUARD_MODES, LeadReadStreakTracker } from './lead-guard.mjs';

export const PLUGIN_NAME = 'dsh-agy-pilot';
export const STATE_PATH = '/api/agy-pilot/state';
export const MODE_PATH = '/api/agy-pilot/mode';
export const USAGE_PATH = '/api/agy-pilot/usage';
export const MODELS_PATH = '/api/agy-pilot/models';
export const OVERVIEW_PATH = '/api/agy-pilot/overview';
export const SYNC_FLEET_PATH = '/api/agy-pilot/sync-fleet';
export const STEER_PATH = '/api/agy-pilot/steer';

const USAGE_CACHE_TTL_MS = 60_000;
const MODELS_CACHE_TTL_MS = 300_000;

export const DEFAULT_CONFIG = Object.freeze({
  agyBin: '',
  planModel: 'gemini-4-neon-xhigh',
  auditModel: 'gemini-4-neon-xhigh',
  auditSessionMode: 'fresh',
  defaultIntentMode: 'grill',
  defaultGrillEngine: 'agy',
  defaultComputeProfile: 'balanced',
  modelConstraints: [],
  maxGrillRounds: 5,
  defaultConfirmBeforeExecute: true,
  maxReviewRounds: 2,
  checkpointReviewModel: '',
  maxCheckpointReviews: 3,
  autoVisualCheckpointReview: true,
  leadWriteGuard: 'block',
  leadReadStreakThreshold: 3,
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
  const defaultComputeProfile = COMPUTE_PROFILES.includes(src.defaultComputeProfile)
    ? src.defaultComputeProfile
    : DEFAULT_CONFIG.defaultComputeProfile;
  const modelConstraints = normalizeModelConstraints(src.modelConstraints);
  const rawMaxGrill = Number(src.maxGrillRounds);
  const maxGrillRounds = Number.isFinite(rawMaxGrill)
    ? Math.max(1, Math.min(8, Math.round(rawMaxGrill)))
    : DEFAULT_CONFIG.maxGrillRounds;
  const rawMaxRounds = Number(src.maxReviewRounds);
  const maxReviewRounds = Number.isFinite(rawMaxRounds)
    ? Math.max(1, Math.min(5, Math.round(rawMaxRounds)))
    : DEFAULT_CONFIG.maxReviewRounds;
  const rawMaxCpReviews = Number(src.maxCheckpointReviews);
  const maxCheckpointReviews = Number.isFinite(rawMaxCpReviews)
    ? Math.max(1, Math.min(6, Math.round(rawMaxCpReviews)))
    : DEFAULT_CONFIG.maxCheckpointReviews;
  const checkpointReviewModel = typeof src.checkpointReviewModel === 'string' ? src.checkpointReviewModel.trim() : '';
  const leadWriteGuard = LEAD_WRITE_GUARD_MODES.includes(src.leadWriteGuard)
    ? src.leadWriteGuard
    : DEFAULT_CONFIG.leadWriteGuard;
  const rawLeadReadThreshold = Number(src.leadReadStreakThreshold);
  const leadReadStreakThreshold = Number.isFinite(rawLeadReadThreshold)
    ? Math.max(2, Math.min(10, Math.round(rawLeadReadThreshold)))
    : DEFAULT_CONFIG.leadReadStreakThreshold;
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
    defaultComputeProfile,
    modelConstraints,
    maxGrillRounds,
    defaultConfirmBeforeExecute:
      typeof src.defaultConfirmBeforeExecute === 'boolean'
        ? src.defaultConfirmBeforeExecute
        : DEFAULT_CONFIG.defaultConfirmBeforeExecute,
    maxReviewRounds,
    checkpointReviewModel,
    maxCheckpointReviews,
    autoVisualCheckpointReview: src.autoVisualCheckpointReview === false ? false : true,
    leadWriteGuard,
    leadReadStreakThreshold,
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
  '## AGY Pilot 协作协议（意图拷问 Grill + AGY 规划与终审 + DSH 蜂群执行 + 波次检查点）',
  '',
  '你配备了 `agy_grill`、`agy_plan`、`agy_confirm_plan`、`agy_wave_checkpoint`、`agy_amend_plan`、`agy_audit`、`agy_pilot_status` 七个协作工具：',
  '1. **何时启用**：',
  '   - 当当前会话的 AGY 领航开关已开启（见下方运行时状态）、或用户使用 `/grill-run` / `/team-run`、或用户口头要求走 AGY 规划/审计时，**必须严格执行以下闭环**。',
  '   - 在普通对话（开关关闭）中，遇到**跨多文件/多模块重构、复杂新功能开发、或高风险硬件/系统操作（如固件烧录、关键配置改造）**时，主动建议或调用 `agy_grill` / `agy_plan`。简单问答与小改动无需调用。',
  '2. **阶段零 · 意图预处理（按运行时 `intentMode` 执行）**：',
  '   - `intentMode=grill` 且 `grillEngine=agy`（默认）：先调用 `agy_grill(task=...)` 让 AGY 只读扫库并识别真歧义。若返回 `ready_to_plan=false`，用 DSH 原生提问工具（如 `ask_user_question`，无则简洁列 1 题选项）逐题向用户发问（提供一键「按推荐项默认直接规划」选项），拿到回答后再调 `agy_grill(grill_id=..., answer=...)`；直到 `ready_to_plan=true`，把 `grill_id` 直接传给 `agy_plan`（自动 `--resume` 继承全部上下文）。若用户明确切到全自动且不想被打断，可直接跳过拷问。',
  '   - `intentMode=grill` 且 `grillEngine=dsh`（省 AGY 额度模式）：由你（DSH 主控）先只读扫库，最多逐题向用户追问 1~5 个关键决策（每次给推荐项），收敛成《意图规格书》后作为 `context` 传给 `agy_plan`。',
  '   - `intentMode=boost`（深思模式）：不追问用户，直接调用 `agy_plan(boost=true)` 让 AGY 进行多方案权衡、故障预演与对抗式终审。',
  '   - `intentMode=direct`（直出模式）：直接调用 `agy_plan`。',
  '3. **阶段一 · 规划拆解 (`agy_plan`)**：由 AGY 只读扫库并输出严格波次 DAG 与文件所有权边界；若命中代码仓且返回了外层隔离 `worktreePath`，后续所有代码修改、子代理派发与测试必须在 `worktreePath` 中进行，禁止污染 `main`。若为新里程碑接力，可在新干净会话传 `continue_from_run_id`。',
  '4. **阶段二 · 确认闸门 (`agy_confirm_plan`)**：若 `agy_plan` 返回 `phase: "awaiting_confirmation"`，先向用户清晰展示拆解方案（含 `plan_alerts` 治理预警）并**暂停等待用户确认**；用户确认后再调用 `agy_confirm_plan(action="approve")` 进入执行阶段（若计划声明了 `project_init_dir`，宿主将自动在子目录内初始化 `.gitignore` + `git init`）。若模式为 `auto` 或指定了 `--auto`，则跳过暂停直接开干。',
  '5. **阶段三 · DSH 小队执行与零 AGY 波次检查点 (`agy_wave_checkpoint`)**：',
  '   - **子代理命名铁律**：派发子代理时，`name` **必须以任务号前缀开头**（例如 `T3-pedagogy-engine`），确保战情室 SVG DAG 看板精确绑定节点。',
  '   - `execution_mode === "swarm_parallel"`：严格按 Wave 波次推进，同一 Wave 内利用 DSH 原生 `subagent` 并发派发，并在每个子代理提示词中明确其 `owned_files` 边界、公共 `interface_contracts` 与 `workDir`；前一 Wave 全部完成再启动下一 Wave。',
  '   - **D0 主控纯调度铁律（`swarm_parallel`）**：在 `swarm_parallel` 模式执行中，**D0 主控严禁亲自修改/补丁业务源码，也严禁在主控上下文连续深读多份业务源码排障**；遇到计划外小底座 Bug（哪怕 20 行）必须派发一次性 `hotfix-*` 子代理；半路大改向必须走 `continue_from_run_id` 重拆 DAG 或 `agy_amend_plan`，严禁裸改 Goal 后主控下场硬写。插件运行时护栏已启用 D0 在 `swarm_parallel` 下的源码写入硬拦截（仅放行文档/简报/验证/`git commit` 及 D1/D2 子代理）。',
  '   - **二层孙智能体护栏（递归深度 = 2）**：**仅当任务显式声明 `allow_grandchildren: true`**（超大只读分片、日志审计、批量反例验算等）时才允许父节点拆出二层孙智能体并行 Map-Reduce；**严禁默认对全部任务开启孙代理，严禁对单并发/受限本地模型派发同模型孙代理，严禁越出父任务 `owned_files` 边界，严禁多个孙智能体并发写入同一文件**。',
  '   - **异构本地模型熔断与禁静默降级**：同一受限/指定模型连续 **2 次**出现 HTTP 500、超时死锁或连接失败时，**立即熔断并暂停向用户上报，严禁连续派发 `probe-*` 探针刷屏**；对于用户硬指定或命中 `modelConstraints` 的角色，**严禁未经用户同意静默降级替换为其他模型**。',
  '   - **波次检查点（零 AGY 消耗）**：每完成一个 Wave，**必须调用 `agy_wave_checkpoint(run_id, wave, action="record", completed_task_ids=[...], wave_summary="...")`** 做本地越界检查与自动检查点（不要在调用前手工 `git add -A` 把 `reviews/` 临时截图/日志塞进 Git；宿主检查点会自动过滤临时二进制工件并对 `prevCheckpoint..HEAD` + 工作区并集做越界核验）。若返回 `milestone_pause: true`（`phase="checkpoint_paused"`），**必须立即停下向用户汇报阶段成果与验证结果，等待用户拍板或真机核验**，获准后调 `agy_confirm_plan(run_id, action="resume")` 继续或直接 `agy_audit` 收口。',
  '   - **事件驱动 AGY 中段体检（`ai_review=true` + 首波截图宿主强制触发）**：不搞高频轮询，仅在两类高价值事件触发：① 首次出 E2E 截图/首版集成工件落盘时，推荐主动传 `ai_review=true, trigger="milestone_artifacts", artifact_paths=[截图路径...], reference_paths=[参考图路径...]`（即使未传，宿主也会在首个产出截图工件的波次默认自动触发 1 次双表视觉体检：表 A 相对基线不退化 + 表 B 绝对体验底线穿模/净空/底座杂物）；② 同一受限/指定模型连续报错 ≥ 2 次触发熔断时，调用 `agy_wave_checkpoint(..., ai_review=true, trigger="repeated_errors", error_context="...")`。若返回 `pending_steer`（`phase="checkpoint_paused"`），**严禁自动覆盖 Goal，必须停在停靠点交由用户在界面一键确认发送或忽略**。',
  '   - **半路纠偏 (`agy_amend_plan`)**：当用户中途调整范围、裁撤任务、修改验收标准或停靠点时，**必须立即调用 `agy_amend_plan`** 落盘新合同，确保看板与后续 `agy_audit` 审查基线一致。',
  '   - `execution_mode === "serial_steps"`：严禁并发抢占资源，按 Wave 1 → N 逐步串行执行与校验。',
  '   - 全部活跃 Wave 完成后，实际运行生效计划中的 `global_verify_cmds` 收集真实输出。',
  '6. **阶段四 · AGY 终审与返工闭环 (`agy_audit`)**：**在向用户宣告完成前，必须调用 `agy_audit`** 传入 `run_id` 与非空的实测 `verification_summary`（须逐条对照计划中的 `global_verify_cmds` 写明执行命令、退出码/关键结果或跳过原因，禁止留空或含糊敷衍）。',
  '   - 优先直接调用 `agy_grill` / `agy_plan` / `agy_audit`，严禁用 `run_code` 包裹；若因特殊原因必须经 `run_code` 调用，外层 `timeoutMs` 必须大于插件默认 `900000ms`（建议 `960000ms`），否则会被外层默认 `120000ms` 超时提前中止。',
  '   - 若裁决 `PASS`：汇总交付结果；如命中 `pr_review` 仓库，按提示引导或执行 `dsh-ops pr-open <label> --with-verify` 推送到左侧「代码评审」面板。',
  '   - 若裁决 `NEEDS_FIX` 且未达上限：仅针对 `issues` 清单派 DSH 小队定向修复、重新验证，再调用 `agy_audit` 复审。',
  '   - 若达到最大审计总轮数（`maxReviewRounds`，含初审）仍未通过：立即停止自动循环（插件入口已硬拦，除非用户显式授权 `force_re_audit=true`），保留工作目录与完整问题清单交由用户人工拍板。',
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
  const computeProfile = effectiveModels.computeProfile || config.defaultComputeProfile;
  const constraints = Array.isArray(config.modelConstraints) ? config.modelConstraints : [];

  const lines = ['<agy-pilot-state>'];
  if (mode === 'confirm') {
    lines.push(`当前会话「AGY 领航」开关状态：ON（规划后确认模式，intentMode=${intentMode}, grillEngine=${grillEngine}, computeProfile=${computeProfile}）。`);
  } else if (mode === 'auto') {
    lines.push(`当前会话「AGY 领航」开关状态：ON（全自动模式 auto_confirm=true，intentMode=${intentMode}, grillEngine=${grillEngine}, computeProfile=${computeProfile}）。`);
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

  if (constraints.length > 0) {
    const cSummary = constraints
      .map((c) => `${c.pattern}(max=${c.maxConcurrency},gc=${c.allowGrandchildren ? 'on' : 'off'},err=${c.onRepeatedError})`)
      .join(', ');
    lines.push(`模型并发与故障护栏：${cSummary}（连续 2 次 500 熔断上报，禁刷探针，禁静默降级）。`);
  }

  if (activeRun) {
    const effPlan = getEffectivePlan(activeRun) || activeRun.plan;
    const stopWave = effPlan?.milestone_stop_after_wave || 0;
    const cpCount = Array.isArray(activeRun.waveCheckpoints) ? activeRun.waveCheckpoints.length : 0;
    const amendCount = Array.isArray(activeRun.amendments) ? activeRun.amendments.length : 0;
    lines.push(
      `当前活跃任务：run_id=${activeRun.runId} | phase=${activeRun.phase} | workDir=${activeRun.workDir}` +
        (activeRun.subprojectGit?.repoRoot ? ` | subprojectGit=${activeRun.subprojectGit.repoRoot}` : '') +
        (activeRun.worktree?.branch ? ` | branch=${activeRun.worktree.branch}` : '') +
        ` | checkpoints=${cpCount}${stopWave > 0 ? ` | stopAfterWave=${stopWave}` : ''}${amendCount > 0 ? ` | amendments=${amendCount}` : ''}` +
        ` | auditRound=${activeRun.auditRound}/${activeRun.maxReviewRounds}`,
    );
    if (activeRun.phase === 'awaiting_confirmation') {
      lines.push('护栏提示：该计划尚未获用户确认；用户明确同意后请调用 `agy_confirm_plan(run_id, action="approve")` 再派发小队。');
    } else if (activeRun.phase === 'checkpoint_paused') {
      const pendingSteer = activeRun.pendingSteer?.status === 'pending' ? activeRun.pendingSteer : null;
      lines.push(
        pendingSteer
          ? `护栏提示：AGY 中段体检给出 ${pendingSteer.verdict}（wave=${pendingSteer.wave}），已停靠在 checkpoint_paused。**禁止自动覆盖 Goal**，请等待用户在界面点击「一键发送纠偏」或「忽略并继续」。`
          : `护栏提示：任务已停靠在里程碑检查点（phase=checkpoint_paused），请等待用户拍板：继续执行调用 \`agy_confirm_plan(run_id="${activeRun.runId}", action="resume")\`，按当前成果直接收口则调用 \`agy_audit\`（如缩减范围请先 \`agy_amend_plan\`）。`,
      );
    } else if (activeRun.phase === 'executing' || activeRun.phase === 'needs_fix') {
      lines.push(`护栏提示：任务尚未通过 AGY 终审（当前 phase=${activeRun.phase}）；每波结束请调用 \`agy_wave_checkpoint\`，派发子代理名须带 \`T<n>-\` 前缀，宣告最终完成前必须调用 \`agy_audit(run_id="${activeRun.runId}", ...)\`。`);
    }
  }
  lines.push(`配置摘要：planModel=${planModel}, auditModel=${auditModel}, intentMode=${intentMode}, grillEngine=${grillEngine}, computeProfile=${computeProfile}, auditSessionMode=${config.auditSessionMode}, maxReviewRounds=${config.maxReviewRounds}`);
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

function buildRunHandoffSummary(run, opts = {}) {
  if (!run) return null;
  const effPlan = getEffectivePlan(run) || run.plan || {};
  const checkpoints = Array.isArray(run.waveCheckpoints) ? run.waveCheckpoints : [];
  const lastCp = checkpoints.length > 0 ? checkpoints[checkpoints.length - 1] : null;
  const audits = Array.isArray(run.audits) ? run.audits : [];
  const lastAudit = audits.length > 0 ? audits[audits.length - 1] : null;
  const projectDir = run.subprojectGit?.repoRoot || run.workDir || run.originCwd || '';

  let liveHead = null;
  if (opts.liveGit !== false && projectDir) {
    try {
      const refs = inspectGitHeadRefs(projectDir);
      if (refs.isGit) liveHead = refs;
    } catch {
      liveHead = null;
    }
  }

  const latestCommitSha =
    opts.latestCommitSha ||
    liveHead?.headCommitSha ||
    lastAudit?.commitSha ||
    lastCp?.commitSha ||
    run.worktree?.baseCommit ||
    null;
  const latestTreeSha =
    opts.latestTreeSha ||
    liveHead?.headTreeSha ||
    lastAudit?.headTreeSha ||
    lastAudit?.treeSha ||
    lastCp?.treeSha ||
    run.baselineTreeSha ||
    null;

  return {
    runId: run.runId,
    phase: run.phase,
    projectDir,
    subprojectGit: run.subprojectGit || null,
    worktreeBranch: run.worktree?.branch || null,
    completedWaves: checkpoints.map((c) => c.wave),
    latestCommitSha,
    latestTreeSha,
    auditedTreeSha: lastAudit?.treeSha || null,
    workingTreeDirty: liveHead ? Boolean(liveHead.isDirty) : false,
    latestSnapshotPath: lastCp?.snapshotPath || run.nonGitBaseline?.baselinePath || null,
    interfaceContracts: Array.isArray(effPlan.interface_contracts) ? effPlan.interface_contracts.slice(0, 12) : [],
    skippedTaskIds: Array.isArray(run.skippedTaskIds) ? run.skippedTaskIds : [],
    amendmentsCount: Array.isArray(run.amendments) ? run.amendments.length : 0,
    lastAuditVerdict: lastAudit?.verdict || run.lastAuditVerdict || null,
    lastAuditSummary: lastAudit?.summary ? String(lastAudit.summary).slice(0, 400) : '',
    planSummary: effPlan.summary ? String(effPlan.summary).slice(0, 400) : '',
    updatedAt: new Date().toISOString(),
  };
}

function summarizeRunForClient(run) {
  if (!run) return null;
  return {
    runId: run.runId,
    phase: run.phase,
    executionMode: run.plan?.execution_mode ?? null,
    computeProfile: run.computeProfile || 'balanced',
    continuedFromRunId: run.continuedFromRunId || null,
    supersededBy: run.supersededBy || null,
    auditRound: run.auditRound ?? 0,
    maxReviewRounds: run.maxReviewRounds ?? 2,
    lastProgress: run.lastProgress ?? '',
    progressTail: Array.isArray(run.progressTail) ? run.progressTail.slice(-12) : [],
    worktreeBranch: run.worktree?.branch ?? null,
    subprojectGit: run.subprojectGit ?? null,
    planAlerts: Array.isArray(run.planAlerts) ? run.planAlerts : [],
    waveCheckpointsCount: Array.isArray(run.waveCheckpoints) ? run.waveCheckpoints.length : 0,
    checkpointReviewsCount: Array.isArray(run.checkpointReviews) ? run.checkpointReviews.length : 0,
    pendingSteer: run.pendingSteer ?? null,
    amendmentsCount: Array.isArray(run.amendments) ? run.amendments.length : 0,
    skippedTaskIds: Array.isArray(run.skippedTaskIds) ? run.skippedTaskIds : [],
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
    computeProfile: run.computeProfile || 'balanced',
    continuedFromRunId: run.continuedFromRunId || null,
    supersededBy: run.supersededBy || null,
    auditRound: run.auditRound ?? 0,
    maxReviewRounds: run.maxReviewRounds ?? 2,
    lastProgress: run.lastProgress || '',
    lastAuditVerdict: run.lastAuditVerdict || null,
    planDurationSeconds: run.planWallDurationSeconds ?? run.planDurationSeconds ?? null,
    planWallDurationSeconds: run.planWallDurationSeconds ?? null,
    durationSource: run.durationSource ?? null,
    nonGitBaseline: run.nonGitBaseline ?? null,
    subprojectGit: run.subprojectGit ?? null,
    planAlerts: Array.isArray(run.planAlerts) ? run.planAlerts : [],
    waveCheckpoints: Array.isArray(run.waveCheckpoints) ? run.waveCheckpoints : [],
    checkpointReviews: Array.isArray(run.checkpointReviews) ? run.checkpointReviews : [],
    pendingSteer: run.pendingSteer ?? null,
    amendments: Array.isArray(run.amendments) ? run.amendments : [],
    skippedTaskIds: Array.isArray(run.skippedTaskIds) ? run.skippedTaskIds : [],
    resumedWaves: Array.isArray(run.resumedWaves) ? run.resumedWaves : [],
    handoffSummary: run.handoffSummary ?? null,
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
  if (Array.isArray(run?.checkpointReviews)) {
    for (const r of run.checkpointReviews) {
      if (r?.shadowSessionId) continue;
      if (!shadows.some((s) => s.role === 'checkpoint' && s.reviewId && s.reviewId === r.id)) {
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
    runAgyCheckpointReview: deps.runner?.runAgyCheckpointReview || runAgyCheckpointReview,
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
      computeProfile: prefs.computeProfile || config.defaultComputeProfile,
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
    agents: null,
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
  ctx.inject?.(['agents'], (scope) => {
    hostServices.agents = scope.agents;
  });

  // ── D0 Lead Coordinator runtime guardrails (swarm_parallel only, 0 token overhead on healthy turns) ──
  const leadReadTracker = new LeadReadStreakTracker();
  if (typeof ctx.tools?.guard === 'function') {
    ctx.effect?.(
      () =>
        ctx.tools.guard((exec) => {
          try {
            const sessionId = getSessionId(exec?.agent?.session);
            const run = sessionId ? store.getActiveRunForSession(sessionId) : null;
            if (!run) return undefined;
            const effectivePlan = getEffectivePlan(run);
            const res = assessLeadToolCall({
              toolName: exec?.name,
              rawArgs: exec?.arguments,
              agent: exec?.agent,
              run,
              effectivePlan,
              mode: config.leadWriteGuard,
            });
            if (res.action !== 'deny') return undefined;
            return {
              reason: res.reason,
              info: { name: 'LeadWriteGuardError', code: res.code || 'LEAD_WRITE_BLOCKED', reason: res.reason },
            };
          } catch {
            return undefined;
          }
        }),
      'dsh-agy-pilot: D0 lead write guard',
    );
  }
  if (typeof ctx.on === 'function') {
    ctx.effect?.(
      () =>
        ctx.on('tools/post-execute', async (exec, result, next) => {
          const decision = await next();
          try {
            if (config.leadWriteGuard === 'off') return decision;
            const sessionId = getSessionId(exec?.agent?.session);
            const run = sessionId ? store.getActiveRunForSession(sessionId) : null;
            if (!run) return decision;
            const effectivePlan = getEffectivePlan(run);
            const notices = [];
            if (config.leadWriteGuard === 'warn' && !result?.isError) {
              const res = assessLeadToolCall({
                toolName: exec?.name,
                rawArgs: exec?.arguments,
                agent: exec?.agent,
                run,
                effectivePlan,
                mode: 'warn',
              });
              if (res.action === 'warn' && res.reason) notices.push(res.reason);
            }
            const readBrake = leadReadTracker.recordToolAfter({
              sessionId,
              toolName: exec?.name,
              rawArgs: exec?.arguments,
              agent: exec?.agent,
              run,
              effectivePlan,
              mode: config.leadWriteGuard,
              threshold: config.leadReadStreakThreshold,
            });
            if (readBrake) notices.push(readBrake);
            if (notices.length === 0) return decision;
            const injected = notices.map((text) =>
              makeUserMessage({
                content: [{ type: 'text', text }],
                source: { kind: 'agy-pilot' },
              }),
            );
            const baseDecision = decision && typeof decision === 'object' ? { ...decision } : { kind: 'accept' };
            baseDecision.additionalContexts = [
              ...(Array.isArray(baseDecision.additionalContexts) ? baseDecision.additionalContexts : []),
              ...injected,
            ];
            return baseDecision;
          } catch {
            return decision;
          }
        }),
      'dsh-agy-pilot: D0 lead post-execute brake',
    );
  }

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
        compute_profile: {
          type: 'string',
          enum: ['balanced', 'local_abundant'],
          description: 'Optional override for compute planning profile (defaults to session/config setting).',
        },
        continue_from_run_id: {
          type: 'string',
          description: 'Optional prior run_id to continue cleanly in a new session, inheriting its handoff summary, contracts, and baseline directory.',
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
          compute_profile: { type: 'string' },
          plan_alerts: { type: 'array' },
          milestone_stop_after_wave: { type: 'integer' },
          project_init_dir: { type: 'string' },
          superseded_run_ids: { type: 'array', items: { type: 'string' } },
          continued_from_run_id: { type: 'string' },
          subproject_git: { type: 'object' },
        },
      },
      render(_args, value) {
        const nextLine = value.requires_confirmation
          ? `\n\n下一步：请将上述计划呈现给用户确认；用户确认后再调用 \`agy_confirm_plan(run_id="${value.run_id}", action="approve")\` 并派发 DSH 小队在 \`${value.work_dir}\` 执行。`
          : `\n\n下一步（全自动模式）：直接按上述波次在 \`${value.work_dir}\` 派发 DSH 小队执行（子代理 name 须带 \`T<n>-\` 前缀），每波结束调用 \`agy_wave_checkpoint\`，全部完成后运行验证命令并调用 \`agy_audit(run_id="${value.run_id}", ...)\`。`;
        return [{ type: 'text', text: `${value.markdown}${nextLine}` }];
      },
    },
    async execute(args, exec) {
      const session = exec?.agent?.session;
      const sessionId = getSessionId(session);
      const effModels = getEffectiveModels();
      const computeProfile = COMPUTE_PROFILES.includes(args.compute_profile)
        ? args.compute_profile
        : effModels.computeProfile || config.defaultComputeProfile;

      let priorRun = null;
      let priorHandoff = null;
      if (args.continue_from_run_id) {
        priorRun = store.getRun(args.continue_from_run_id);
        if (!priorRun) {
          throw new Error(`Unknown continue_from_run_id "${args.continue_from_run_id}"`);
        }
        const baseHandoff = priorRun.handoffSummary || buildRunHandoffSummary(priorRun);
        priorHandoff = baseHandoff;
        const priorDir = baseHandoff?.projectDir || priorRun.subprojectGit?.repoRoot || priorRun.workDir || priorRun.originCwd || '';
        if (priorDir) {
          try {
            const livePrior = inspectGitHeadRefs(priorDir);
            if (livePrior.isGit && livePrior.headCommitSha) {
              priorHandoff = {
                ...baseHandoff,
                latestCommitSha: livePrior.headCommitSha,
                latestTreeSha: livePrior.headTreeSha || baseHandoff?.latestTreeSha || null,
                workingTreeDirty: Boolean(livePrior.isDirty),
              };
            }
          } catch {
            // Keep cached handoff summary
          }
        }
      }

      const inheritedCwd = priorRun
        ? priorRun.subprojectGit?.repoRoot || priorRun.workDir || priorRun.originCwd
        : '';
      const cwd = path.resolve(args.cwd || inheritedCwd || getSessionCwd(session));
      const sessionMode = store.getSessionMode(sessionId);
      const autoConfirm =
        typeof args.auto_confirm === 'boolean'
          ? args.auto_confirm
          : sessionMode === 'auto'
            ? true
            : !config.defaultConfirmBeforeExecute;
      const worktreePolicy = args.create_worktree || 'auto';

      const runId = store.mintRunId();
      const supersededRunIds = store.supersedePendingRunsForSession(sessionId, runId);
      const repoInfo = inspectRepo(cwd, config.reposFile);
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
        continuedFromRunId: priorRun?.runId || null,
        computeProfile,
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
        planAlerts: [],
        waveCheckpoints: [],
        checkpointReviews: [],
        pendingSteer: null,
        amendments: [],
        skippedTaskIds: [],
        resumedWaves: [],
        subprojectGit: null,
        handoffSummary: null,
        worktree: null,
        audits: [],
        baselineTreeSha: null,
        baselineCommitSha: null,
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
          `架构规划任务（${boostMode ? 'Boost 深思' : '标准规划'} · ${computeProfile}）：\n${args.task}` +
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
          computeProfile,
          modelConstraints: config.modelConstraints,
          priorHandoff,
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

      const { plan, warnings, planAlerts } = validateAndNormalizePlan(agyRes.structuredOutput, {
        computeProfile,
        modelConstraints: config.modelConstraints,
      });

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
      let subprojectGit = null;
      let nonGitBaseline = null;
      let baselineTreeSha = null;
      let baselineCommitSha = null;

      if (autoConfirm && !worktree.repoRoot && plan.project_init_dir) {
        try {
          subprojectGit = initSubprojectGit({
            parentDir: worktree.workDir,
            subDir: plan.project_init_dir,
          });
          if (subprojectGit?.initialized && subprojectGit.repoRoot) {
            baselineCommitSha = subprojectGit.headCommit || null;
            const treeCap = captureGitWorktreeTreeSha(subprojectGit.repoRoot);
            if (treeCap.ok && treeCap.treeSha) baselineTreeSha = treeCap.treeSha;
          }
        } catch {
          subprojectGit = null;
        }
      }

      if (autoConfirm && !worktree.repoRoot && !subprojectGit?.initialized && config.nonGitSnapshot) {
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
      if (autoConfirm && worktree.repoRoot) {
        try {
          baselineCommitSha = worktree.baseCommit || inspectGitHeadRefs(worktree.workDir).headCommitSha || null;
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
        planAlerts,
        worktree,
        subprojectGit,
        nonGitBaseline,
        baselineTreeSha,
        baselineCommitSha,
        phase,
        lastError: null,
        lastProgress: autoConfirm ? '规划完成，进入 DSH 小队执行阶段' : '规划完成，等待用户确认',
        planDurationSeconds: wallDur,
        planWallDurationSeconds: agyRes.wallDurationSeconds ?? null,
        planAgyCumulativeDurationSeconds: agyRes.agyCumulativeDurationSeconds ?? null,
        durationSource: agyRes.durationSource || 'legacy',
        observedReadFiles: Array.isArray(agyRes.observedReadFiles) ? agyRes.observedReadFiles : [],
        planReadTelemetry: agyRes.readTelemetry || null,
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
        compute_profile: computeProfile,
        plan_alerts: planAlerts,
        milestone_stop_after_wave: plan.milestone_stop_after_wave || 0,
        project_init_dir: plan.project_init_dir || '',
        superseded_run_ids: supersededRunIds,
        continued_from_run_id: priorRun?.runId || '',
        ...(subprojectGit ? { subproject_git: subprojectGit } : {}),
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
      'Approve, cancel, or resume (from checkpoint_paused) an AGY plan run, initializing isolated subproject git when declared.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['run_id', 'action'],
      properties: {
        run_id: { type: 'string', description: 'Run ID returned by agy_plan.' },
        action: {
          type: 'string',
          enum: ['approve', 'cancel', 'resume'],
          description: 'approve to start DSH swarm execution; resume to continue past a milestone checkpoint_paused wave; cancel to abort the run.',
        },
        user_notes: {
          type: 'string',
          description: 'Optional refinements or extra constraints provided by the user upon approval or resume.',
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
          subproject_git: { type: 'object' },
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
      } else if (args.action === 'resume') {
        if (run.phase !== 'checkpoint_paused') {
          throw makePilotError(
            'INVALID_PHASE_TRANSITION',
            `Cannot resume run "${run.runId}" in phase "${run.phase}" (expected checkpoint_paused).`,
          );
        }
      } else if (args.action === 'cancel') {
        if (!['awaiting_confirmation', 'executing', 'checkpoint_paused', 'needs_fix'].includes(run.phase)) {
          throw makePilotError(
            'INVALID_PHASE_TRANSITION',
            `Cannot cancel run "${run.runId}" in phase "${run.phase}".`,
          );
        }
      }
      const nextPhase = args.action === 'cancel' ? 'cancelled' : 'executing';
      let nonGitBaseline = run.nonGitBaseline || null;
      let baselineTreeSha = run.baselineTreeSha || null;
      let subprojectGit = run.subprojectGit || null;
      let resumedWaves = Array.isArray(run.resumedWaves) ? [...run.resumedWaves] : [];

      if (args.action === 'resume') {
        const effPlan = getEffectivePlan(run) || run.plan || {};
        const lastCp = Array.isArray(run.waveCheckpoints) && run.waveCheckpoints.length > 0
          ? run.waveCheckpoints[run.waveCheckpoints.length - 1]
          : null;
        const pausedWave = effPlan.milestone_stop_after_wave || lastCp?.wave || 0;
        if (pausedWave > 0 && !resumedWaves.includes(pausedWave)) {
          resumedWaves.push(pausedWave);
        }
      }

      if (
        args.action === 'approve' &&
        !run.worktree?.repoRoot &&
        run.plan?.project_init_dir &&
        !subprojectGit
      ) {
        try {
          subprojectGit = initSubprojectGit({
            parentDir: run.workDir || run.originCwd,
            subDir: run.plan.project_init_dir,
          });
          if (subprojectGit?.initialized && subprojectGit.repoRoot) {
            const treeCap = captureGitWorktreeTreeSha(subprojectGit.repoRoot);
            if (treeCap.ok && treeCap.treeSha) baselineTreeSha = treeCap.treeSha;
          }
        } catch {
          subprojectGit = null;
        }
      }

      let baselineCommitSha = run.baselineCommitSha || subprojectGit?.headCommit || run.worktree?.baseCommit || null;

      if (
        args.action === 'approve' &&
        !nonGitBaseline &&
        !run.worktree?.repoRoot &&
        !subprojectGit?.initialized &&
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
      if (args.action === 'approve' && !baselineTreeSha && run.worktree?.repoRoot) {
        try {
          if (!baselineCommitSha) {
            baselineCommitSha = inspectGitHeadRefs(run.workDir || run.originCwd).headCommitSha || null;
          }
          const treeCap = captureGitWorktreeTreeSha(run.workDir || run.originCwd);
          if (treeCap.ok && treeCap.treeSha) baselineTreeSha = treeCap.treeSha;
        } catch {
          // Non-fatal
        }
      }

      const updated = store.saveRun({
        ...run,
        phase: nextPhase,
        subprojectGit,
        nonGitBaseline,
        baselineTreeSha,
        baselineCommitSha,
        resumedWaves,
        pendingSteer:
          args.action === 'resume' && run.pendingSteer?.status === 'pending'
            ? { ...run.pendingSteer, status: 'dismissed', dismissedAt: new Date().toISOString() }
            : run.pendingSteer || null,
        lastError: null,
        userApprovalNotes: args.user_notes
          ? [run.userApprovalNotes, args.user_notes].filter(Boolean).join('\n')
          : run.userApprovalNotes || '',
        lastProgress:
          args.action === 'resume'
            ? '用户已放行里程碑停靠点，继续后续波次执行'
            : nextPhase === 'executing'
              ? '用户已确认计划，DSH 小队执行中'
              : '用户已取消该 AGY 领航任务',
      });
      const subMsg = subprojectGit?.initialized
        ? `（已在 \`${subprojectGit.repoRoot}\` 初始化独立 Git 仓与安全 \`.gitignore\`）`
        : '';
      const message =
        args.action === 'resume'
          ? `已放行 \`${updated.runId}\` 继续执行后续波次。`
          : nextPhase === 'executing'
            ? `计划 \`${updated.runId}\` 已确认${subMsg}，进入 DSH 小队执行阶段。请在 \`${updated.workDir}\` 按波次执行任务（子代理 name 带 \`T<n>-\` 前缀），每波完成调用 \`agy_wave_checkpoint\`，收尾调用 \`agy_audit(run_id="${updated.runId}", ...)\`。`
            : `计划 \`${updated.runId}\` 已取消。`;
      return {
        run_id: updated.runId,
        phase: updated.phase,
        work_dir: updated.workDir,
        message,
        ...(subprojectGit ? { subproject_git: subprojectGit } : {}),
      };
    },
    presentCall(args) {
      return {
        card: 'generic',
        title: `AGY 计划${args?.action === 'cancel' ? '取消' : args?.action === 'resume' ? '继续' : '确认'}`,
        kind: 'other',
        rawInput: args,
      };
    },
  };

  // ── Tool 2.5: agy_wave_checkpoint (zero-AGY local wave gate) ──────────────
  const agyWaveCheckpointTool = {
    name: 'agy_wave_checkpoint',
    description:
      'Zero-AGY local wave checkpoint gate (<1s). Records per-wave Git commit (isolated worktree/subprojectGit only) or external treeSha / non-Git snapshot checkpoint, checks owned_files boundaries, updates DAG wave progress, and pauses mechanically at milestone_stop_after_wave.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['run_id', 'wave'],
      properties: {
        run_id: { type: 'string', description: 'Run ID returned by agy_plan.' },
        wave: { type: 'integer', minimum: 1, description: '1-based wave number.' },
        action: {
          type: 'string',
          enum: ['record', 'preview_rollback', 'rollback'],
          description: 'record (default), preview_rollback (read-only diff preview), or rollback (reserved for v0.9.1).',
        },
        completed_task_ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of task IDs completed in this wave.',
        },
        wave_summary: {
          type: 'string',
          description: 'Optional short summary of what this wave produced.',
        },
        verify_notes: {
          type: 'string',
          description: 'Optional targeted verification output notes for this wave.',
        },
        ai_review: {
          type: 'boolean',
          description: 'Optional: trigger event-driven read-only AGY checkpoint review (CONTINUE/STEER/HALT) after local checkpoint.',
        },
        trigger: {
          type: 'string',
          enum: ['milestone_artifacts', 'repeated_errors', 'manual'],
          description: 'Optional trigger label for ai_review.',
        },
        artifact_paths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional paths of screenshots/artifacts for AGY visual/semantic check (max 8, non-sensitive allowed formats).',
        },
        reference_paths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional reference visuals/specs for side-by-side comparison during ai_review.',
        },
        error_context: {
          type: 'string',
          description: 'Optional incident/error summary when trigger="repeated_errors".',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['run_id', 'wave', 'action', 'phase', 'milestone_pause', 'changed_files', 'boundary_check', 'checkpoint', 'message'],
        properties: {
          run_id: { type: 'string' },
          wave: { type: 'integer' },
          action: { type: 'string' },
          phase: { type: 'string' },
          milestone_pause: { type: 'boolean' },
          changed_files: { type: 'array', items: { type: 'string' } },
          boundary_check: { type: 'object' },
          checkpoint: { type: 'object' },
          message: { type: 'string' },
          ai_review: { type: 'boolean' },
          auto_visual_review: { type: 'boolean' },
          pending_steer: { type: 'object' },
        },
      },
      render(_args, value) {
        return [{ type: 'text', text: value.message }];
      },
    },
    async execute(args, exec) {
      const action = args.action || 'record';
      if (action === 'rollback') {
        throw makePilotError(
          'ROLLBACK_RESERVED_V091',
          '破坏性写盘回滚将在 v0.9.1 专项红队验证后启用；当前 v0.9.0 已自动保存可追溯波次检查点，可用 preview_rollback 查看差异或手工 git checkout。',
        );
      }

      const run = store.getRun(args.run_id);
      if (!run) {
        throw new Error(`Unknown AGY Pilot run_id "${args.run_id}"`);
      }
      const wave = Math.max(1, Math.round(Number(args.wave) || 1));
      const existingCheckpoints = Array.isArray(run.waveCheckpoints) ? run.waveCheckpoints : [];

      if (action === 'preview_rollback') {
        const target = existingCheckpoints.find((c) => Number(c.wave) === wave);
        if (!target) {
          throw makePilotError(
            'WAVE_CHECKPOINT_NOT_FOUND',
            `No checkpoint recorded yet for run "${run.runId}" wave ${wave}.`,
          );
        }
        const subprojectRoot = run.subprojectGit?.initialized ? run.subprojectGit.repoRoot : null;
        const gitWorkDir = subprojectRoot || (run.worktree?.repoRoot ? run.workDir : null);
        let diffInfo;
        if (gitWorkDir && target.treeSha) {
          const curTree = captureGitWorktreeTreeSha(gitWorkDir);
          diffInfo = curTree.ok && curTree.treeSha
            ? collectGitTreeDeltaDiff(gitWorkDir, target.treeSha, curTree.treeSha, {
                ownedFiles: collectPriorityPathsFromPlan(run.plan),
              })
            : { changedFiles: [], diffText: `tree capture failed: ${curTree.error || 'unknown'}` };
        } else if (target.snapshotPath) {
          diffInfo = diffNonGitBaseline({
            workDir: run.workDir || run.originCwd,
            baseline: { baselinePath: target.snapshotPath },
          });
        } else {
          diffInfo = { changedFiles: [], diffText: '(No comparable treeSha or snapshotPath stored on this checkpoint.)' };
        }
        const previewMsg = [
          `### 只读回滚预览（\`${run.runId}\` · 目标：Wave ${wave}）`,
          `- 变更文件数：${(diffInfo.changedFiles || []).length}`,
          target.commitSha ? `- 检查点 Commit：\`${target.commitSha.slice(0, 8)}\`` : '',
          target.rollbackEligible === false ? '- ⚠️ 该快照为部分/仅清单快照，不可用于自动覆写回滚。' : '',
          '',
          String(diffInfo.diffText || '').slice(0, 2000),
          '',
          '> 说明：v0.9.0 仅提供只读预览，不会修改工作区文件。',
        ].filter(Boolean).join('\n');
        return {
          run_id: run.runId,
          wave,
          action,
          phase: run.phase,
          milestone_pause: false,
          changed_files: diffInfo.changedFiles || [],
          boundary_check: { applicable: false, outOfBoundsFiles: [], readOnlyViolations: [] },
          checkpoint: target,
          message: previewMsg,
        };
      }

      // action === 'record'
      if (!['executing', 'needs_fix', 'checkpoint_paused'].includes(run.phase)) {
        throw makePilotError(
          'WAVE_CHECKPOINT_PHASE_BLOCKED',
          `Cannot record wave checkpoint for run "${run.runId}" in phase "${run.phase}".`,
        );
      }

      const effPlan = getEffectivePlan(run) || run.plan || { tasks: [] };
      const prevWaveRec = existingCheckpoints
        .filter((c) => Number(c.wave) < wave)
        .sort((a, b) => Number(b.wave) - Number(a.wave))[0] || null;
      const subprojectRoot = run.subprojectGit?.initialized ? run.subprojectGit.repoRoot : null;
      const gitWorkDir = subprojectRoot || (run.worktree?.repoRoot ? run.workDir : null);

      let checkpointRec;
      let diffInfo = null;
      let boundaryCheck;
      const skippedTaskIds = Array.isArray(run.skippedTaskIds) ? run.skippedTaskIds : [];

      if (gitWorkDir) {
        const prevTree = prevWaveRec?.treeSha || run.baselineTreeSha || null;
        const prevCommit =
          prevWaveRec?.commitSha ||
          run.baselineCommitSha ||
          run.subprojectGit?.headCommit ||
          run.worktree?.baseCommit ||
          null;
        const planOwnedFiles = collectPriorityPathsFromPlan(effPlan);
        const deltaRes = collectWaveDeltaUnion(gitWorkDir, {
          prevTreeSha: prevTree,
          prevCommitSha: prevCommit,
          baseCommit: run.subprojectGit?.headCommit || run.worktree?.baseCommit || null,
          ownedFiles: planOwnedFiles,
          maxDiffChars: config.maxDiffChars,
        });
        const curTree = deltaRes.curTree;
        diffInfo = deltaRes.diffInfo;
        const usedDelta = deltaRes.usedDelta;

        boundaryCheck = checkOwnedFilesBoundary({
          diffInfo,
          plan: effPlan,
          wave,
          cumulativeUpToWave: !usedDelta,
          skippedTaskIds,
        });

        const skippedSet = new Set(skippedTaskIds.map(String));
        const commitOwnedFiles = [];
        for (const t of Array.isArray(effPlan.tasks) ? effPlan.tasks : []) {
          if (t?.skipped || skippedSet.has(String(t?.id || ''))) continue;
          if ((Number(t?.wave) || 1) <= wave && Array.isArray(t?.owned_files)) {
            commitOwnedFiles.push(...t.owned_files);
          }
        }

        let commitRes = {
          committed: false,
          reason: deltaRes.headAdvanced ? 'already_committed_by_head' : 'skipped_existing_repo',
          commitSha: deltaRes.headRefs?.headCommitSha || null,
          headAdvanced: Boolean(deltaRes.headAdvanced),
          skippedSensitiveFiles: [],
          skippedArtifactFiles: [],
          filesCommitted: 0,
        };
        if (subprojectRoot || run.worktree?.created) {
          commitRes = commitWaveCheckpoint({
            repoRoot: gitWorkDir,
            wave,
            summary: args.wave_summary || '',
            runId: run.runId,
            ownedFiles: commitOwnedFiles,
            prevCommitSha: prevCommit,
          });
        }

        checkpointRec = {
          wave,
          at: new Date().toISOString(),
          kind: 'git',
          repoRoot: gitWorkDir,
          treeSha: curTree.ok ? curTree.treeSha : null,
          commitSha: commitRes.commitSha || deltaRes.headRefs?.headCommitSha || null,
          committed: Boolean(commitRes.committed),
          commitReason: commitRes.reason || (commitRes.committed ? 'committed' : ''),
          headAdvanced: Boolean(deltaRes.headAdvanced || commitRes.headAdvanced),
          committedChangedFiles: deltaRes.committedChangedFiles || [],
          filesCommitted: commitRes.filesCommitted || 0,
          skippedSensitiveFiles: commitRes.skippedSensitiveFiles || [],
          skippedArtifactFiles: commitRes.skippedArtifactFiles || [],
          changedFiles: Array.isArray(diffInfo?.changedFiles) ? diffInfo.changedFiles : [],
          completedTaskIds: Array.isArray(args.completed_task_ids) ? args.completed_task_ids.filter(Boolean) : [],
          summary: String(args.wave_summary || '').trim(),
          verifyNotes: String(args.verify_notes || '').trim(),
          boundaryCheck,
        };
      } else {
        const snap = captureNonGitWaveCheckpoint({
          workDir: run.workDir || run.originCwd,
          runId: run.runId,
          wave,
          stateDir: store.rootDir,
          prevSnapshotPath: prevWaveRec?.snapshotPath || null,
          baselinePath: run.nonGitBaseline?.baselinePath || null,
          priorityPaths: collectPriorityPathsFromPlan(effPlan),
        });
        diffInfo = snap.diffInfo;
        boundaryCheck = checkOwnedFilesBoundary({
          diffInfo,
          plan: effPlan,
          wave,
          cumulativeUpToWave: !prevWaveRec?.snapshotPath,
          skippedTaskIds,
        });
        checkpointRec = {
          wave,
          at: new Date().toISOString(),
          kind: 'non_git_snapshot',
          snapshotPath: snap.snapshotPath,
          mode: snap.mode,
          coverage: snap.coverage,
          partialReasons: snap.partialReasons,
          rollbackEligible: snap.rollbackEligible,
          changedFiles: snap.changedFiles,
          completedTaskIds: Array.isArray(args.completed_task_ids) ? args.completed_task_ids.filter(Boolean) : [],
          summary: String(args.wave_summary || '').trim(),
          verifyNotes: String(args.verify_notes || '').trim(),
          boundaryCheck,
        };
      }

      const nextCheckpoints = [
        ...existingCheckpoints.filter((c) => Number(c.wave) !== wave),
        checkpointRec,
      ].sort((a, b) => Number(a.wave) - Number(b.wave));

      const stopWave = effPlan.milestone_stop_after_wave || 0;
      const resumedWaves = Array.isArray(run.resumedWaves) ? run.resumedWaves : [];
      let milestonePause = stopWave > 0 && wave === stopWave && !resumedWaves.includes(wave);

      // Event-driven AGY mid-flight inspection (explicit ai_review=true OR host-enforced first visual wave)
      const existingReviews = Array.isArray(run.checkpointReviews) ? run.checkpointReviews : [];
      const hasPriorVisualReview = existingReviews.some(
        (r) =>
          Boolean(r?.autoTriggered) ||
          r?.trigger === 'milestone_artifacts' ||
          (Array.isArray(r?.artifactPaths) && r.artifactPaths.some((p) => VISUAL_IMAGE_EXT_RE.test(String(p || '')))),
      );
      const extraRoots = [run.workDir, run.originCwd, subprojectRoot].filter(Boolean);
      const explicitAiReview = args.ai_review === true;
      const autoDiscovered = !explicitAiReview &&
        config.autoVisualCheckpointReview !== false &&
        !hasPriorVisualReview &&
        existingReviews.length < config.maxCheckpointReviews
        ? discoverWaveVisualArtifacts({
            workDir: run.workDir || run.originCwd,
            changedFiles: checkpointRec.changedFiles || [],
            explicitArtifactPaths: args.artifact_paths || [],
            extraRoots,
            maxPaths: 8,
          })
        : { totalDiscovered: 0, validPaths: [], rejectedPaths: [], extraReadDirs: [] };

      const autoTriggeredAiReview = !explicitAiReview && autoDiscovered.validPaths.length > 0;
      const wantAiReview = explicitAiReview || autoTriggeredAiReview;
      let reviewRec = null;
      let pendingSteer = null;
      let reviewExtraLines = [];
      let reviewShadowSummary = null;
      const triggerWaveDone = () => {
        const draftCheckpointOnly = {
          ...run,
          phase: milestonePause ? 'checkpoint_paused' : run.phase,
          waveCheckpoints: nextCheckpoints,
        };
        if (milestonePause) draftCheckpointOnly.handoffSummary = buildRunHandoffSummary(draftCheckpointOnly);
        store.saveRun(draftCheckpointOnly);
      };

      if (wantAiReview) {
        if (existingReviews.length >= config.maxCheckpointReviews) {
          triggerWaveDone();
          throw makePilotError(
            'CHECKPOINT_REVIEW_CAP_REACHED',
            `Run "${run.runId}" has reached maxCheckpointReviews (${config.maxCheckpointReviews}).`,
          );
        }

        const reviewTrigger = autoTriggeredAiReview
          ? 'milestone_artifacts'
          : CHECKPOINT_TRIGGERS.includes(args.trigger)
            ? args.trigger
            : args.error_context
              ? 'repeated_errors'
              : Array.isArray(args.artifact_paths) && args.artifact_paths.length > 0
                ? 'milestone_artifacts'
                : 'manual';

        const artSan = autoTriggeredAiReview
          ? autoDiscovered
          : Array.isArray(args.artifact_paths) && args.artifact_paths.length > 0
            ? sanitizeCheckpointArtifactPaths(args.artifact_paths, {
                workDir: run.workDir || run.originCwd,
                extraRoots,
              })
            : reviewTrigger === 'milestone_artifacts'
              ? discoverWaveVisualArtifacts({
                  workDir: run.workDir || run.originCwd,
                  changedFiles: checkpointRec.changedFiles || [],
                  extraRoots,
                  maxPaths: 8,
                })
              : sanitizeCheckpointArtifactPaths([], { workDir: run.workDir || run.originCwd, extraRoots });

        const refSan = sanitizeCheckpointArtifactPaths(args.reference_paths, {
          workDir: run.workDir || run.originCwd,
          extraRoots,
        });
        const extraReadDirs = [...new Set([...artSan.extraReadDirs, ...refSan.extraReadDirs])];
        const effModels = getEffectiveModels();
        const runtimeConfig = { ...config, planModel: effModels.planModel, auditModel: effModels.auditModel };
        const reviewModel = runtimeConfig.checkpointReviewModel || runtimeConfig.auditModel || runtimeConfig.planModel;
        const reviewSessionId = run.sessionId || getSessionId(exec?.agent?.session);

        startLiveActivity(reviewSessionId, {
          kind: 'checkpoint_review',
          id: run.runId,
          model: reviewModel,
          initialText: autoTriggeredAiReview
            ? `宿主自动触发 Wave ${wave} 首波视觉中段体检 (${artSan.validPaths.length} 图 · ${reviewModel})...`
            : `正在执行 AGY 中段体检 Wave ${wave} (${reviewTrigger} · ${reviewModel})...`,
        });

        const shadowHandle = await shadowManager.beginRun({
          parentSessionId: reviewSessionId,
          cwd: run.workDir || run.originCwd,
          role: 'checkpoint',
          agentName: `agy-checkpoint-w${wave}`,
          title: `AGY 中段体检 W${wave}${autoTriggeredAiReview ? ' (自动首图)' : ''} · ${reviewModel}`,
          model: reviewModel,
          promptText:
            `事件驱动中段体检（Wave ${wave} · ${reviewTrigger}${autoTriggeredAiReview ? ' · 宿主首波自动触发' : ''}）：\n` +
            `任务：${String(run.task || '').slice(0, 600)}\n` +
            (args.wave_summary ? `摘要：${String(args.wave_summary).slice(0, 600)}\n` : '') +
            (args.error_context ? `异常上下文：${String(args.error_context).slice(0, 800)}` : ''),
        });

        let agyRes = null;
        let autoReviewFailedMsg = '';
        const callStartedAtMs = Date.now();
        const linked = linkSignal(exec?.signal);
        try {
          agyRes = await runner.runAgyCheckpointReview({
            run,
            wave,
            trigger: reviewTrigger,
            waveSummary: args.wave_summary || '',
            verifyNotes: args.verify_notes || '',
            errorContext: args.error_context || '',
            artifactPaths: artSan.validPaths,
            referencePaths: refSan.validPaths,
            diffInfo,
            boundaryCheck,
            extraReadPaths: extraReadDirs,
            config: runtimeConfig,
            signal: linked.signal,
            classifyAbort: linked.classifyAbort,
            onProgress: (msg) => {
              store.appendProgress(run.runId, msg);
              pushLiveActivity(reviewSessionId, msg);
            },
            onEvent: (ev) => {
              if (ev?.type === 'tool') shadowHandle.recordToolStep(ev);
            },
          });
        } catch (err) {
          await shadowHandle.fail({ errorMessage: err?.message || String(err) });
          const isFatalAbort = err?.code === 'USER_ABORT' || err?.code === 'PLUGIN_UNLOAD' || err?.code === 'CALLER_TIMEOUT';
          if (autoTriggeredAiReview && !isFatalAbort) {
            autoReviewFailedMsg = err?.message || String(err);
          } else {
            triggerWaveDone();
            throw err;
          }
        } finally {
          endLiveActivity(reviewSessionId, run.runId);
        }

        if (agyRes) {
          const normalizedReview = validateAndNormalizeCheckpointReview(agyRes.structuredOutput);
          const reviewWallDur = resolveWallDuration(callStartedAtMs, agyRes);
          const reviewMd = renderCheckpointReviewMarkdown(
            { ...run, auditModel: runtimeConfig.auditModel, planModel: runtimeConfig.planModel },
            wave,
            normalizedReview,
            { trigger: reviewTrigger, model: reviewModel, autoTriggered: autoTriggeredAiReview },
          );
          reviewShadowSummary = await shadowHandle.finish({
            markdown: reviewMd,
            usage: agyRes.usage,
            durationSeconds: reviewWallDur,
            keepOpen: false,
          });
          const reviewId = `cr-${Date.now().toString(36)}`;
          if (reviewShadowSummary) {
            reviewShadowSummary = {
              ...reviewShadowSummary,
              reviewId,
              wave,
              verdict: normalizedReview.verdict,
              autoTriggered: autoTriggeredAiReview,
            };
          }

          reviewRec = {
            id: reviewId,
            wave,
            at: new Date().toISOString(),
            trigger: reviewTrigger,
            autoTriggered: autoTriggeredAiReview,
            model: reviewModel,
            verdict: normalizedReview.verdict,
            confidence: normalizedReview.confidence,
            diagnosis: normalizedReview.diagnosis,
            findings: normalizedReview.findings,
            visualChecks: normalizedReview.visual_checks,
            steerPrompt: normalizedReview.steer_prompt,
            suggestedAmendment: normalizedReview.suggested_amendment,
            consistencyWarnings: normalizedReview.consistency_warnings || [],
            artifactPaths: artSan.validPaths,
            referencePaths: refSan.validPaths,
            rejectedPaths: [...artSan.rejectedPaths, ...refSan.rejectedPaths],
            observedReadFiles: Array.isArray(agyRes.observedReadFiles) ? agyRes.observedReadFiles : [],
            wallDurationSeconds: reviewWallDur,
            shadowSessionId: reviewShadowSummary?.id || null,
          };

          const autoNote = autoTriggeredAiReview
            ? `（宿主首波自动触发：发现 ${autoDiscovered.totalDiscovered} 张截图，抽检 ${artSan.validPaths.length} 张）`
            : '';

          if (normalizedReview.verdict === 'STEER' || normalizedReview.verdict === 'HALT') {
            milestonePause = true;
            pendingSteer = {
              id: `st-${Date.now().toString(36)}`,
              wave,
              reviewId,
              trigger: reviewTrigger,
              autoTriggered: autoTriggeredAiReview,
              verdict: normalizedReview.verdict,
              confidence: normalizedReview.confidence,
              diagnosis: normalizedReview.diagnosis,
              findings: normalizedReview.findings,
              visualChecks: normalizedReview.visual_checks,
              steerPrompt: normalizedReview.steer_prompt,
              suggestedAmendment: normalizedReview.suggested_amendment,
              status: 'pending',
              createdAt: new Date().toISOString(),
            };
            reviewExtraLines = [
              '',
              `- **AGY 中段体检**${autoNote}：\`${normalizedReview.verdict}\` (${normalizedReview.confidence}/100) — ${normalizedReview.diagnosis}`,
              `- **⏸ 已停靠等待用户拍板（\`pending_steer\` 已生成）**：严禁自动覆盖 Goal；请等待用户在「领航全景」点击「一键发送纠偏给 DSH」或「忽略并继续」。`,
            ];
          } else {
            pendingSteer = null;
            reviewExtraLines = [
              '',
              `- **AGY 中段体检**${autoNote}：\`CONTINUE\` (${normalizedReview.confidence}/100) — ${normalizedReview.diagnosis}`,
            ];
          }
        } else if (autoReviewFailedMsg) {
          pendingSteer = run.pendingSteer?.status === 'pending' ? run.pendingSteer : null;
          checkpointRec.autoVisualReviewError = autoReviewFailedMsg;
          reviewExtraLines = [
            '',
            `- ⚠️ 宿主自动首波视觉体检调用失败（已保留本地检查点，不中断推进）：${autoReviewFailedMsg}`,
          ];
        }
      } else {
        pendingSteer = run.pendingSteer?.status === 'pending' ? run.pendingSteer : null;
      }

      const nextReviews = reviewRec
        ? [...(Array.isArray(run.checkpointReviews) ? run.checkpointReviews : []), reviewRec]
        : Array.isArray(run.checkpointReviews)
          ? run.checkpointReviews
          : [];
      const nextPhase = milestonePause ? 'checkpoint_paused' : run.phase;
      let nextShadows = Array.isArray(run.shadowSessions) ? run.shadowSessions : [];
      if (reviewShadowSummary) {
        nextShadows = upsertShadowSession(nextShadows, reviewShadowSummary);
      }

      const draftNext = {
        ...run,
        phase: nextPhase,
        waveCheckpoints: nextCheckpoints,
        checkpointReviews: nextReviews,
        pendingSteer,
        shadowSessions: nextShadows,
        lastProgress: milestonePause
          ? pendingSteer
            ? `Wave ${wave} 中段体检建议 ${pendingSteer.verdict}，已停靠等待用户一键确认`
            : `Wave ${wave} 检查点完成，已在里程碑停靠点暂停待核验`
          : `Wave ${wave} 检查点已记录（变更 ${checkpointRec.changedFiles.length} 文件）`,
      };
      if (milestonePause) {
        draftNext.handoffSummary = buildRunHandoffSummary(draftNext);
      }
      const saved = store.saveRun(draftNext);

      const gitStatusLine = checkpointRec.kind === 'git'
        ? checkpointRec.committed
          ? `- Git：已提交 \`${(checkpointRec.commitSha || '').slice(0, 8)}\`（${checkpointRec.filesCommitted} 文件）${checkpointRec.treeSha ? ` | tree=\`${checkpointRec.treeSha.slice(0, 8)}\`` : ''}`
          : checkpointRec.commitReason === 'already_committed_by_head'
            ? `- Git：已对齐最新 HEAD \`${(checkpointRec.commitSha || '').slice(0, 8)}\`（前序已手工提交，已纳入 \`prev..HEAD\` 越界核验）${checkpointRec.treeSha ? ` | tree=\`${checkpointRec.treeSha.slice(0, 8)}\`` : ''}`
            : checkpointRec.commitReason === 'only_skipped_artifacts'
              ? `- Git：仅含临时/二进制工件（未自动入库，HEAD=\`${(checkpointRec.commitSha || '').slice(0, 8)}\`）${checkpointRec.treeSha ? ` | tree=\`${checkpointRec.treeSha.slice(0, 8)}\`` : ''}`
              : `- Git：未自动提交（${checkpointRec.commitReason || 'no_changes'}）${checkpointRec.treeSha ? ` | tree=\`${checkpointRec.treeSha.slice(0, 8)}\`` : ''}`
        : `- 非 Git 快照：\`${checkpointRec.mode}\` / \`${checkpointRec.coverage}\`${checkpointRec.rollbackEligible ? '（可回滚）' : '（仅清单/部分覆盖）'}`;

      const lines = [
        `### Wave ${wave} 本地检查点已记录（\`${saved.runId}\` · ${wantAiReview ? (autoTriggeredAiReview ? '宿主自动首波视觉体检' : '含 AGY 中段体检') : '0 AGY 消耗'}）`,
        gitStatusLine,
        `- 变更文件数：${checkpointRec.changedFiles.length}${checkpointRec.committedChangedFiles?.length > 0 ? `（含 HEAD 新增提交 ${checkpointRec.committedChangedFiles.length} 文件）` : ''}`,
      ];
      if (checkpointRec.skippedSensitiveFiles?.length > 0) {
        lines.push(`- 已跳过敏感文件（未入库）：${checkpointRec.skippedSensitiveFiles.join(', ')}`);
      }
      if (checkpointRec.skippedArtifactFiles?.length > 0) {
        const sample = checkpointRec.skippedArtifactFiles.slice(0, 5).join(', ');
        lines.push(
          `- 已跳过临时/二进制工件（未入库，共 ${checkpointRec.skippedArtifactFiles.length} 个）：${sample}${checkpointRec.skippedArtifactFiles.length > 5 ? ' 等' : ''}`,
        );
      }
      if (boundaryCheck.outOfBoundsFiles.length > 0) {
        lines.push(`- ⚠️ 文件越界（${boundaryCheck.outOfBoundsFiles.length}）：${boundaryCheck.outOfBoundsFiles.join(', ')}`);
      }
      if (reviewExtraLines.length > 0) {
        lines.push(...reviewExtraLines);
      } else if (milestonePause) {
        lines.push('', `> **⏸ 已命中里程碑停靠点（Wave ${stopWave}）**：请立即暂停并向用户汇报阶段成果与验证输出；获准继续后调用 \`agy_confirm_plan(run_id="${saved.runId}", action="resume")\`，若按当前成果收口则调用 \`agy_audit\`（如范围调整先调 \`agy_amend_plan\`）。`);
      }

      const out = {
        run_id: saved.runId,
        wave,
        action,
        phase: saved.phase,
        milestone_pause: milestonePause,
        changed_files: checkpointRec.changedFiles,
        boundary_check: boundaryCheck,
        checkpoint: checkpointRec,
        message: lines.join('\n'),
      };
      if (wantAiReview) {
        out.ai_review = true;
        if (autoTriggeredAiReview) out.auto_visual_review = true;
        if (pendingSteer) out.pending_steer = pendingSteer;
      }
      return out;
    },
    presentCall(args) {
      return {
        card: 'generic',
        title: `Wave ${args?.wave || '?'} 检查点 (${args?.action || 'record'})`,
        kind: 'other',
        rawInput: args,
      };
    },
  };

  // ── Tool 2.6: agy_amend_plan (mid-flight contract revision) ────────────────
  const agyAmendPlanTool = {
    name: 'agy_amend_plan',
    description:
      'Amend an active plan mid-flight (drop/restore tasks, update acceptance criteria, global_verify_cmds, or milestone_stop_after_wave) so the War-Room DAG and final agy_audit evaluate against the revised contract.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['run_id', 'reason'],
      properties: {
        run_id: { type: 'string', description: 'Run ID returned by agy_plan.' },
        reason: { type: 'string', description: 'Required reason for amending the plan.' },
        drop_task_ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'Task IDs to mark as skipped/dropped.',
        },
        restore_task_ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'Previously dropped task IDs to restore.',
        },
        acceptance_criteria: {
          type: 'array',
          items: { type: 'string' },
          description: 'Revised acceptance_criteria list (replaces prior effective list).',
        },
        global_verify_cmds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Revised global_verify_cmds list (replaces prior effective list).',
        },
        milestone_stop_after_wave: {
          type: 'integer',
          minimum: 0,
          description: 'Revised milestone stop wave (0 clears stop wave).',
        },
        notes: {
          type: 'string',
          description: 'Optional extra revision notes included in audit context.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['run_id', 'revision', 'skipped_task_ids', 'effective_acceptance_count', 'milestone_stop_after_wave', 'message'],
        properties: {
          run_id: { type: 'string' },
          revision: { type: 'integer' },
          skipped_task_ids: { type: 'array', items: { type: 'string' } },
          effective_acceptance_count: { type: 'integer' },
          milestone_stop_after_wave: { type: 'integer' },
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
      if (!['awaiting_confirmation', 'executing', 'checkpoint_paused', 'needs_fix'].includes(run.phase)) {
        throw makePilotError(
          'AMEND_PHASE_BLOCKED',
          `Cannot amend run "${run.runId}" in phase "${run.phase}".`,
        );
      }
      const reason = String(args.reason || '').trim();
      if (!reason) {
        throw makePilotError('AMEND_EMPTY', 'agy_amend_plan requires a non-empty reason.');
      }

      const hasDrop = Array.isArray(args.drop_task_ids) && args.drop_task_ids.length > 0;
      const hasRestore = Array.isArray(args.restore_task_ids) && args.restore_task_ids.length > 0;
      const hasAcc = Array.isArray(args.acceptance_criteria);
      const hasCmds = Array.isArray(args.global_verify_cmds);
      const hasStop = Number.isInteger(args.milestone_stop_after_wave);
      const hasNotes = typeof args.notes === 'string' && args.notes.trim().length > 0;
      if (!hasDrop && !hasRestore && !hasAcc && !hasCmds && !hasStop && !hasNotes) {
        throw makePilotError('AMEND_EMPTY', 'agy_amend_plan requires at least one amendment field.');
      }

      const knownIds = new Set((run.plan?.tasks || []).map((t) => String(t.id)));
      const skippedSet = new Set(Array.isArray(run.skippedTaskIds) ? run.skippedTaskIds.map(String) : []);
      const droppedTaskIds = [];
      if (hasDrop) {
        for (const id of args.drop_task_ids) {
          const cleanId = String(id || '').trim();
          if (!knownIds.has(cleanId)) {
            throw makePilotError('AMEND_UNKNOWN_TASK', `Unknown task id "${cleanId}" in drop_task_ids.`);
          }
          if (!skippedSet.has(cleanId)) droppedTaskIds.push(cleanId);
          skippedSet.add(cleanId);
        }
      }
      const restoredTaskIds = [];
      if (hasRestore) {
        for (const id of args.restore_task_ids) {
          const cleanId = String(id || '').trim();
          if (!knownIds.has(cleanId)) {
            throw makePilotError('AMEND_UNKNOWN_TASK', `Unknown task id "${cleanId}" in restore_task_ids.`);
          }
          if (skippedSet.delete(cleanId)) restoredTaskIds.push(cleanId);
        }
      }

      const prevAmendments = Array.isArray(run.amendments) ? run.amendments : [];
      const revision = prevAmendments.length + 1;
      const entry = {
        revision,
        at: new Date().toISOString(),
        reason,
        ...(droppedTaskIds.length > 0 ? { droppedTaskIds } : {}),
        ...(restoredTaskIds.length > 0 ? { restoredTaskIds } : {}),
        ...(hasAcc ? { acceptance_criteria: args.acceptance_criteria.map((s) => String(s).trim()).filter(Boolean) } : {}),
        ...(hasCmds ? { global_verify_cmds: args.global_verify_cmds.map((s) => String(s).trim()).filter(Boolean) } : {}),
        ...(hasStop ? { milestone_stop_after_wave: Math.max(0, args.milestone_stop_after_wave) } : {}),
        ...(hasNotes ? { notes: args.notes.trim() } : {}),
      };

      const saved = store.saveRun({
        ...run,
        skippedTaskIds: [...skippedSet],
        amendments: [...prevAmendments, entry],
        lastProgress: `计划已修订 v${revision}：${reason.slice(0, 60)}`,
      });
      const eff = getEffectivePlan(saved);
      const msg = [
        `### 计划已中途修订（\`${saved.runId}\` · v${revision}）`,
        `- 原因：${reason}`,
        skippedSet.size > 0 ? `- 当前已裁撤任务：${[...skippedSet].join(', ')}` : '',
        `- 生效验收项数：${eff.acceptance_criteria.length} | 停靠波次：${eff.milestone_stop_after_wave || '无'}`,
        '> 后续 `agy_audit` 将自动按最新生效合同审查，看板将裁撤任务标灰。',
      ].filter(Boolean).join('\n');
      return {
        run_id: saved.runId,
        revision,
        skipped_task_ids: [...skippedSet],
        effective_acceptance_count: eff.acceptance_criteria.length,
        milestone_stop_after_wave: eff.milestone_stop_after_wave || 0,
        message: msg,
      };
    },
    presentCall(args) {
      return {
        card: 'generic',
        title: `AGY 计划中途修订`,
        kind: 'other',
        rawInput: { run_id: args?.run_id, reason: String(args?.reason || '').slice(0, 120) },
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
      const blockedPhases = new Set(['planning', 'awaiting_confirmation', 'auditing', 'cancelled', 'failed', 'superseded']);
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
      const effectivePlan = getEffectivePlan(auditingRun) || auditingRun.plan;
      const ownedFiles = collectPriorityPathsFromPlan(effectivePlan);
      const auditTargetDir = auditingRun.subprojectGit?.initialized && auditingRun.subprojectGit.repoRoot
        ? auditingRun.subprojectGit.repoRoot
        : auditingRun.workDir;
      const repoInfo = inspectRepo(auditTargetDir);
      const diffInfo = repoInfo.isGit
        ? collectWorktreeDiff(
            auditTargetDir,
            auditingRun.subprojectGit?.initialized ? (auditingRun.subprojectGit.headCommit ?? null) : (auditingRun.worktree?.baseCommit ?? null),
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
          const treeCap = captureGitWorktreeTreeSha(auditTargetDir);
          if (treeCap.ok && treeCap.treeSha) {
            curTreeSha = treeCap.treeSha;
            const prevTreeSha = nextAuditTrees[String(nextRound - 1)] || null;
            if (nextRound >= 2 && prevTreeSha) {
              deltaDiffInfo = collectGitTreeDeltaDiff(auditTargetDir, prevTreeSha, curTreeSha, {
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
      const boundaryCheck = checkOwnedFilesBoundary({
        diffInfo,
        plan: effectivePlan,
        skippedTaskIds: auditingRun.skippedTaskIds || [],
      });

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

      const postAuditHead = repoInfo.isGit ? inspectGitHeadRefs(auditTargetDir) : null;
      const finalDraft = {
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
            commitSha: postAuditHead?.headCommitSha || null,
            headTreeSha: postAuditHead?.headTreeSha || null,
            conversationId: agyRes.conversationId || '',
            shadowSessionId: enrichedShadow?.id || null,
          },
        ],
      };
      if (nextPhase === 'passed' || nextPhase === 'escalated') {
        finalDraft.handoffSummary = buildRunHandoffSummary(finalDraft, {
          latestCommitSha: postAuditHead?.headCommitSha || undefined,
          latestTreeSha: postAuditHead?.headTreeSha || undefined,
        });
      }
      const finalRun = store.saveRun(finalDraft);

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

  // Register all 7 tools
  for (const tool of [
    agyGrillTool,
    agyPlanTool,
    agyConfirmTool,
    agyWaveCheckpointTool,
    agyAmendPlanTool,
    agyAuditTool,
    agyStatusTool,
  ]) {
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
          description: '切换或查看当前会话的 AGY 领航模式（on | auto | off | status | profile balanced|local_abundant）',
          input: { hint: '[on|auto|off|status|profile balanced|local_abundant]' },
          handler: async (invocation) => {
            const sessionId = getSessionId(invocation.agent?.session);
            const rawArg = String(invocation.rawInput || '').trim();
            const arg = rawArg.toLowerCase();
            if (arg.startsWith('profile')) {
              const target = arg.replace(/^profile\s*/i, '').trim();
              if (!COMPUTE_PROFILES.includes(target)) {
                return { kind: 'error', text: '用法：`/agy-pilot profile balanced|local_abundant`' };
              }
              store.setModelPreferences({ computeProfile: target });
              return {
                kind: 'success',
                text: `AGY 算力档位已切换为：**${target}**（${target === 'local_abundant' ? '本地充沛算力：竖切深迭 / Best-of-N / 大仿真' : '均衡模式：竖切稳健'}）。`,
              };
            }
            if (!arg || arg === 'status') {
              const mode = store.getSessionMode(sessionId);
              const active = store.getActiveRunForSession(sessionId);
              const health = await runner.checkAgyHealth(config);
              const usage = await getUsageCached({ force: false, allowStale: true });
              const effModels = getEffectiveModels();
              const lines = [
                `当前会话 AGY 领航模式：**${mode}**（\`on\`=规划后确认, \`auto\`=全自动, \`off\`=关闭）`,
                `意图预处理：**${effModels.intentMode}**（拷问引擎：\`${effModels.grillEngine}\`） | 算力档位：**${effModels.computeProfile}** | 模型约束：${(config.modelConstraints || []).length} 条`,
                `模型：规划 \`${effModels.planModel}\` / 审计 \`${effModels.auditModel}\``,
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
                computeProfile: effModels.computeProfile,
                modelConstraints: config.modelConstraints,
                auditSessionMode: config.auditSessionMode,
                maxReviewRounds: config.maxReviewRounds,
                autoVisualCheckpointReview: config.autoVisualCheckpointReview,
                leadWriteGuard: config.leadWriteGuard,
                leadReadStreakThreshold: config.leadReadStreakThreshold,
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
            if (body?.computeProfile !== undefined) {
              if (!COMPUTE_PROFILES.includes(body.computeProfile)) {
                return Response.json({ ok: false, error: `Invalid computeProfile "${body.computeProfile}"` }, { status: 400 });
              }
              patch.computeProfile = body.computeProfile;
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
          computeProfile: effModels.computeProfile,
          modelConstraints: config.modelConstraints,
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

              // 4. Backfill Checkpoint Review shadows if unsynced
              if (run && Array.isArray(run.checkpointReviews) && run.checkpointReviews.length > 0) {
                const nextReviews = [...run.checkpointReviews];
                let changedReviews = false;
                for (let i = 0; i < nextReviews.length; i++) {
                  const cr = nextReviews[i];
                  if (!cr || cr.shadowSessionId) continue;
                  if (shadows.some((s) => s.role === 'checkpoint' && s.reviewId === cr.id)) continue;
                  const crModel = cr.model || run.checkpointReviewModel || run.auditModel || config.auditModel;
                  const crMd = renderCheckpointReviewMarkdown(run, cr.wave || 1, {
                    verdict: cr.verdict || 'CONTINUE',
                    confidence: cr.confidence ?? 80,
                    diagnosis: cr.diagnosis || '',
                    findings: cr.findings || [],
                    steer_prompt: cr.steerPrompt || '',
                    consistency_warnings: cr.consistencyWarnings || [],
                  }, { trigger: cr.trigger || 'manual', model: crModel });
                  const res = await shadowManager.materializeCompleted({
                    parentSessionId: sessionId,
                    cwd: baseCwd,
                    role: 'checkpoint',
                    agentName: `agy-checkpoint-w${cr.wave || 1}`,
                    title: `AGY 中段体检 W${cr.wave || 1} · ${crModel}`,
                    model: crModel,
                    promptText: `事件驱动中段体检（Wave ${cr.wave || 1} · ${cr.trigger || 'manual'}）：\n${String(run.task || '').slice(0, 800)}`,
                    toolSteps: [],
                    markdown: crMd,
                    createdAtMs: Date.parse(cr.at || run.updatedAt || '') || Date.now(),
                    durationSeconds: cr.wallDurationSeconds ?? null,
                  });
                  if (res) {
                    const enriched = { ...res, reviewId: cr.id, wave: cr.wave || 1, verdict: cr.verdict || 'CONTINUE' };
                    created.push(enriched);
                    shadows = upsertShadowSession(shadows, enriched);
                    nextReviews[i] = { ...cr, shadowSessionId: enriched.id };
                    changedReviews = true;
                  }
                }
                if (changedReviews) {
                  run = store.saveRun({ ...run, shadowSessions: shadows, checkpointReviews: nextReviews });
                }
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

    scope.effect(
      () =>
        fetchReg.register({
          path: STEER_PATH,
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
            const action = typeof body?.action === 'string' ? body.action.trim() : '';
            if (!sessionId) {
              return Response.json({ ok: false, error: 'sessionId is required' }, { status: 400 });
            }
            if (!['send', 'dismiss'].includes(action)) {
              return Response.json({ ok: false, error: 'action must be "send" or "dismiss"' }, { status: 400 });
            }
            const requestedRunId = typeof body?.runId === 'string' ? body.runId.trim() : '';
            if (requestedRunId) {
              const byId = store.getRun(requestedRunId);
              if (byId && byId.sessionId && byId.sessionId !== sessionId) {
                return Response.json(
                  { ok: false, code: 'RUN_SESSION_MISMATCH', error: 'runId does not belong to sessionId' },
                  { status: 409 },
                );
              }
            }
            const run =
              (requestedRunId && store.getRun(requestedRunId)) ||
              store.getActiveRunForSession(sessionId) ||
              store.getLatestRunForSession(sessionId) ||
              null;
            if (!run) {
              return Response.json({ ok: false, error: 'No active AGY Pilot run found for session' }, { status: 404 });
            }
            const pendingSteer = run.pendingSteer;
            if (!pendingSteer || pendingSteer.status !== 'pending') {
              return Response.json(
                { ok: false, code: 'NO_PENDING_STEER', error: '当前没有待确认的纠偏建议卡（pendingSteer 不存在或已处理）。' },
                { status: 400 },
              );
            }
            const requestedSteerId = typeof body?.steerId === 'string' ? body.steerId.trim() : '';
            if (requestedSteerId && pendingSteer.id && requestedSteerId !== pendingSteer.id) {
              return Response.json(
                { ok: false, code: 'STEER_ID_MISMATCH', error: 'pendingSteer 已更新，请刷新页面后重试。' },
                { status: 409 },
              );
            }

            const now = new Date().toISOString();
            const resumedWaves = Array.isArray(run.resumedWaves) ? [...run.resumedWaves] : [];
            const pausedWave = Number(pendingSteer.wave) || 0;
            if (run.phase === 'checkpoint_paused' && pausedWave > 0 && !resumedWaves.includes(pausedWave)) {
              resumedWaves.push(pausedWave);
            }

            if (action === 'dismiss') {
              const nextPhase = run.phase === 'checkpoint_paused' ? 'executing' : run.phase;
              const saved = store.saveRun({
                ...run,
                phase: nextPhase,
                resumedWaves,
                pendingSteer: { ...pendingSteer, status: 'dismissed', dismissedAt: now },
                lastProgress: `用户已忽略 Wave ${pausedWave || ''} 体检建议，继续执行`,
              });
              return Response.json({
                ok: true,
                action: 'dismiss',
                phase: saved.phase,
                overview: buildOverviewPayload(sessionId, saved.runId),
              });
            }

            const hasExplicitMessage = typeof body?.message === 'string' && body.message.trim().length > 0;
            const steerText = (hasExplicitMessage ? body.message : pendingSteer.steerPrompt || '').trim();
            if (!steerText) {
              return Response.json(
                { ok: false, code: 'STEER_TEXT_REQUIRED', error: '纠偏指令内容不能为空。' },
                { status: 400 },
              );
            }
            const delivery = body?.delivery === 'steer' ? 'steer' : 'queue';

            let amendmentApplied = false;
            let nextAmendments = Array.isArray(run.amendments) ? [...run.amendments] : [];
            let nextSkipped = Array.isArray(run.skippedTaskIds) ? [...run.skippedTaskIds] : [];
            if (body?.applyAmendment === true && pendingSteer.suggestedAmendment) {
              const sa = pendingSteer.suggestedAmendment;
              const knownIds = new Set((run.plan?.tasks || []).map((t) => String(t.id)));
              const skippedSet = new Set(nextSkipped.map(String));
              const droppedTaskIds = [];
              for (const id of Array.isArray(sa.drop_task_ids) ? sa.drop_task_ids : []) {
                const cleanId = String(id || '').trim();
                if (knownIds.has(cleanId) && !skippedSet.has(cleanId)) {
                  droppedTaskIds.push(cleanId);
                  skippedSet.add(cleanId);
                }
              }
              const acc = Array.isArray(sa.acceptance_criteria)
                ? sa.acceptance_criteria.map((s) => String(s).trim()).filter(Boolean)
                : [];
              const stopWave = Number.isInteger(sa.milestone_stop_after_wave) && sa.milestone_stop_after_wave > 0
                ? sa.milestone_stop_after_wave
                : 0;
              const notes = typeof sa.notes === 'string' ? sa.notes.trim() : '';
              const reason = (typeof sa.reason === 'string' && sa.reason.trim()) || pendingSteer.diagnosis || '中段体检修订建议';
              if (droppedTaskIds.length > 0 || acc.length > 0 || stopWave > 0 || notes) {
                nextAmendments.push({
                  revision: nextAmendments.length + 1,
                  at: now,
                  reason,
                  ...(droppedTaskIds.length > 0 ? { droppedTaskIds } : {}),
                  ...(acc.length > 0 ? { acceptance_criteria: acc } : {}),
                  ...(stopWave > 0 ? { milestone_stop_after_wave: stopWave } : {}),
                  ...(notes ? { notes } : {}),
                });
                nextSkipped = [...skippedSet];
                amendmentApplied = true;
              }
            }

            const agentsSvc =
              hostServices.agents || (typeof ctx.get === 'function' ? ctx.get('agents') : ctx.agents) || null;
            const liveAgent = typeof agentsSvc?.get === 'function' ? agentsSvc.get(brand(sessionId)) : null;
            if (
              !liveAgent ||
              (typeof liveAgent.followup !== 'function' && typeof liveAgent.steer !== 'function')
            ) {
              return Response.json(
                {
                  ok: false,
                  code: 'AGENT_NOT_ACTIVE',
                  error: '当前会话未处于活跃加载状态，请复制纠偏指令手工发送。',
                  copyText: steerText,
                },
                { status: 409 },
              );
            }

            const msg = makeUserMessage({
              content: [{ type: 'text', text: steerText }],
              source: { kind: 'user' },
            });
            const useImmediateSteer = delivery === 'steer' && typeof liveAgent.steer === 'function';
            try {
              if (useImmediateSteer) liveAgent.steer(msg);
              else liveAgent.followup(msg);
            } catch (err) {
              return Response.json(
                {
                  ok: false,
                  code: 'AGENT_DELIVERY_FAILED',
                  error: err?.message || '纠偏指令注入失败，请复制指令手工发送。',
                  copyText: steerText,
                },
                { status: 409 },
              );
            }

            const nextPhase = run.phase === 'checkpoint_paused' ? 'executing' : run.phase;
            const saved = store.saveRun({
              ...run,
              phase: nextPhase,
              resumedWaves,
              skippedTaskIds: nextSkipped,
              amendments: nextAmendments,
              pendingSteer: {
                ...pendingSteer,
                status: 'sent',
                sentAt: now,
                delivery,
                sentText: steerText.slice(0, 2000),
                amendmentApplied,
              },
              lastProgress: useImmediateSteer
                ? `已立即插队注入纠偏指令（Wave ${pausedWave || ''}）`
                : `已排队发送纠偏指令给 DSH 主控（Wave ${pausedWave || ''}）`,
            });
            return Response.json({
              ok: true,
              action: 'send',
              delivery,
              phase: saved.phase,
              amendmentApplied,
              overview: buildOverviewPayload(sessionId, saved.runId),
            });
          },
        }),
      'dsh-agy-pilot: POST steer route',
    );
  });

  return { config, store };
}
