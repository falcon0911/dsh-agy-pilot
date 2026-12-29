/**
 * dsh-agy-pilot — Cordis Host entry point.
 *
 * Bridges DSH 0.4.0-alpha.1 Cordis services (`tools`, `systemPrompt`, optional
 * `commands` and `connection`) to the core implementation in `./lib/host-core.mjs`.
 *
 * @module dsh-agy-pilot
 */

import z from '@deepseek-ai/schemastery';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { brandString } from '@deepseek-ai/dsh-brand';
import { applyAgyPilot, DEFAULT_CONFIG, PLUGIN_NAME } from './lib/host-core.mjs';

export const name = PLUGIN_NAME;

/** Required services; `commands` and `connection` are bound optionally via `ctx.inject`. */
export const inject = ['tools', 'systemPrompt'];

/** Live preferences exposed to DSH Settings (volatile) plus profile defaults. */
export const Config = z.object({
  agyBin: z.string().default(DEFAULT_CONFIG.agyBin).volatile().description({
    zh: 'agy CLI 可执行文件路径（留空自动查找 ~/.local/bin/agy 或 Windows %LOCALAPPDATA%\\agy\\bin\\agy.exe）',
    en: 'Path to the agy CLI binary (auto-detects ~/.local/bin/agy or Windows %LOCALAPPDATA%\\agy\\bin\\agy.exe when empty)',
  }),
  planModel: z.string().default(DEFAULT_CONFIG.planModel).volatile().description({
    zh: 'AGY 规划拆解阶段使用的模型 ID',
    en: 'AGY model ID for planning and task decomposition',
  }),
  auditModel: z.string().default(DEFAULT_CONFIG.auditModel).volatile().description({
    zh: 'AGY 终审阶段使用的模型 ID',
    en: 'AGY model ID for final auditing',
  }),
  auditSessionMode: z.union(['fresh', 'resume_plan']).default(DEFAULT_CONFIG.auditSessionMode).volatile().description({
    zh: '首次终审会话策略：fresh（独立冷酷审稿）或 resume_plan（复用规划会话）',
    en: 'Round 1 audit session mode: fresh or resume_plan',
  }),
  defaultIntentMode: z.union(['grill', 'boost', 'direct']).default(DEFAULT_CONFIG.defaultIntentMode).volatile().description({
    zh: '默认意图预处理策略：grill（拷问对齐）/ boost（深思预演）/ direct（直出规划）',
    en: 'Default intent preprocessing mode: grill, boost, or direct',
  }),
  defaultComputeProfile: z.union(['balanced', 'local_abundant']).default(DEFAULT_CONFIG.defaultComputeProfile).volatile().description({
    zh: '默认算力规划档位：balanced（竖切稳健）/ local_abundant（本地充沛算力：解锁竖切深迭、Best-of-N 与真值仿真）',
    en: 'Default compute profile: balanced or local_abundant',
  }),
  modelConstraints: z.array(z.object({
    pattern: z.string(),
    maxConcurrency: z.number().default(1),
    allowGrandchildren: z.boolean().default(false),
    onRepeatedError: z.union(['escalate_no_fallback', 'allow_fallback']).default('escalate_no_fallback'),
    note: z.string().default(''),
  })).default(DEFAULT_CONFIG.modelConstraints).description({
    zh: '可选异构/本地模型并发与故障护栏声明（如 pattern: "Qwen*", maxConcurrency: 1, allowGrandchildren: false）',
    en: 'Optional model concurrency & fault-policy declarations',
  }),
  defaultGrillEngine: z.union(['agy', 'dsh']).default(DEFAULT_CONFIG.defaultGrillEngine).volatile().description({
    zh: '拷问模式默认引擎：agy（推荐，无缝续接规划）或 dsh（省 AGY 额度）',
    en: 'Default grill-me engine: agy or dsh',
  }),
  maxGrillRounds: z.number().default(DEFAULT_CONFIG.maxGrillRounds).volatile().description({
    zh: '意图拷问最大轮次（1-8，默认 5）',
    en: 'Maximum /grill-me interview rounds (1-8)',
  }),
  defaultConfirmBeforeExecute: z.boolean().default(DEFAULT_CONFIG.defaultConfirmBeforeExecute).volatile().description({
    zh: '规划完成后默认暂停等你确认再派发 DSH 小队',
    en: 'Pause for user confirmation after planning before launching DSH swarm',
  }),
  maxReviewRounds: z.number().default(DEFAULT_CONFIG.maxReviewRounds).volatile().description({
    zh: '单次任务最大审计总轮数（含初审，默认 2 = 1 次初审 + 1 次复审；1-5）',
    en: 'Maximum total audit rounds including initial audit (1-5)',
  }),
  checkpointReviewModel: z.string().default(DEFAULT_CONFIG.checkpointReviewModel).volatile().description({
    zh: '事件驱动 AGY 中段体检专用模型（留空则沿用当前审计/规划模型）',
    en: 'Optional model ID for event-driven mid-flight checkpoint review (empty falls back to audit/plan model)',
  }),
  maxCheckpointReviews: z.number().default(DEFAULT_CONFIG.maxCheckpointReviews).volatile().description({
    zh: '单次任务允许的最大 AGY 中段体检次数（1-6，默认 3）',
    en: 'Maximum AGY mid-flight checkpoint reviews per run (1-6, default 3)',
  }),
  autoVisualCheckpointReview: z.boolean().default(DEFAULT_CONFIG.autoVisualCheckpointReview).volatile().description({
    zh: '对首个产出截图/视觉工件的波次由宿主层默认强制触发 1 次 AGY 双表视觉中段体检（默认开启）',
    en: 'Automatically trigger one host-enforced dual-table AGY visual checkpoint review on the first wave producing screenshot artifacts (default true)',
  }),
  leadWriteGuard: z.union(['block', 'warn', 'off']).default(DEFAULT_CONFIG.leadWriteGuard).volatile().description({
    zh: 'swarm_parallel 模式下 D0 主控写源码护栏：block（硬拦截源码写/补丁，只放行文档与验证，默认）/ warn（仅末尾提醒）/ off（关闭）',
    en: 'D0 Lead source-write guard during swarm_parallel: block (hard-deny source edits, default), warn (post-execute nudge), or off',
  }),
  leadReadStreakThreshold: z.number().default(DEFAULT_CONFIG.leadReadStreakThreshold).volatile().description({
    zh: 'D0 主控连续直读源码触发早刹提醒的阈值（2-10，默认 3 份；健康轮次 0 消耗）',
    en: 'Consecutive direct source-file reads by D0 Lead before emitting a zero-overhead early brake notice (2-10, default 3)',
  }),
  readOnlyPolicy: z.union(['inspect_plus', 'strict']).default(DEFAULT_CONFIG.readOnlyPolicy).description({
    zh: 'AGY 只读权限策略：inspect_plus（默认，保 grill 深度 + 强写/凭据/SSH 黑名单）或 strict（纯只读命令白名单）',
    en: 'AGY read-only policy: inspect_plus (default) or strict',
  }),
  allowSshInspect: z.boolean().default(DEFAULT_CONFIG.allowSshInspect).description({
    zh: '是否允许 AGY 只读阶段执行 ssh/scp/rsync 探查（默认关闭）',
    en: 'Allow ssh/scp/rsync during read-only phases (default false)',
  }),
  strictCoverageGate: z.boolean().default(DEFAULT_CONFIG.strictCoverageGate).description({
    zh: '启用 P0 截断文件真实阅读覆盖门禁（默认开启；未覆盖则硬拦 PASS）',
    en: 'Enable strict P0 truncated-file inspection coverage gate (default true)',
  }),
  enableRepoMap: z.boolean().default(DEFAULT_CONFIG.enableRepoMap).description({
    zh: '规划/首轮拷问前预喂轻量目录地图 Repo Map（默认开启）',
    en: 'Pre-feed lightweight Repo Map before planning/first grill round (default true)',
  }),
  timeoutMs: z.number().default(DEFAULT_CONFIG.timeoutMs).description({
    zh: '单次 AGY 调用超时（毫秒）',
    en: 'Single AGY invocation timeout in milliseconds',
  }),
  maxDiffChars: z.number().default(DEFAULT_CONFIG.maxDiffChars).description({
    zh: '内联传入 AGY 终审的 git diff 最大字符数',
    en: 'Maximum inline git diff characters sent to AGY audit',
  }),
});

export function apply(ctx, rawConfig) {
  return applyAgyPilot(ctx, rawConfig, {
    createUserMessage,
    brandString,
  });
}
