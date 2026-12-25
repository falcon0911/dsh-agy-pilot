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
    zh: 'AGY 终审打回后的最大自动返工轮次（1-5）',
    en: 'Maximum automatic rework rounds after NEEDS_FIX (1-5)',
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
