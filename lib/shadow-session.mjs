/**
 * Shadow Subagent Session Manager for dsh-agy-pilot.
 *
 * Mirrors live (or historical) AGY Pilot executions (`agy_grill`, `agy_plan`,
 * `agy_audit`) into real durable DSH subagent Sessions (`origin: 'subagent'`,
 * `parentSession: rootSessionId`) WITHOUT invoking any extra DeepSeek LLM loop.
 *
 * Benefits:
 * - Zero modifications to `@local/dsh-context` (native 「编队 → Agent 网络」
 *   discovers AGY automatically via `sessions.list` with live running pulse,
 *   tool-step timeline, duration, model tag `antigravity/<model>`, and
 *   click-to-inspect full transcript).
 * - Never bills DeepSeek RMB estimates (uses `provider: 'antigravity'`).
 * - 100% Google Antigravity ToS compliant (observes official unmodified `agy`
 *   CLI `--output-format stream-json` logs only).
 * - Completely non-fatal: if a DSH host profile lacks `sessions`/`sessionData`,
 *   or if any persistence error occurs, pilot execution continues seamlessly.
 *
 * @module dsh-agy-pilot/lib/shadow-session
 */

import crypto from 'node:crypto';
import path from 'node:path';

export const AGY_SHADOW_PROVIDER = 'antigravity';
export const AGY_DESCRIPTOR_PROVIDER = 'agy-pilot';

const VALID_EFFORTS = new Set(['none', 'low', 'medium', 'high', 'xhigh', 'max']);

function mintId(prefix = 'msg') {
  return `${prefix}-${crypto.randomUUID()}`;
}

/**
 * Sanitize an agent name to satisfy DSH's strict `isAgentName` schema:
 * 1–32 lowercase ASCII letters, digits, or hyphens starting with a letter,
 * and never `lead`.
 */
export function sanitizeAgentName(raw, fallback = 'agy-pilot') {
  const cleaned = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 32);
  if (!cleaned || !/^[a-z]/.test(cleaned) || cleaned === 'lead') {
    return fallback;
  }
  return cleaned;
}

/** Extract reasoning effort suffix (`xhigh`, `high`, `medium`, `low`) from an AGY model ID. */
export function parseReasoningEffort(modelId) {
  const m = String(modelId || '').match(/-(none|low|medium|high|xhigh|max)$/i);
  if (!m) return undefined;
  const eff = m[1].toLowerCase();
  return VALID_EFFORTS.has(eff) ? eff : undefined;
}

/**
 * Normalize AGY CLI `usage` payloads into DSH's strict `TokenUsage` structure.
 * Returns `undefined` when no valid positive token counters are present.
 */
export function normalizeAgyUsage(raw) {
  if (!raw || typeof raw !== 'object') return undefined;
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined;
  };
  const inputTokens = num(raw.input_tokens ?? raw.prompt_tokens ?? raw.inputTokens);
  const outputTokens = num(raw.output_tokens ?? raw.completion_tokens ?? raw.outputTokens);
  const cacheReadTokens = num(raw.cached_tokens ?? raw.cache_read_tokens ?? raw.cacheReadTokens);
  const cacheWriteTokens = num(raw.cache_write_tokens ?? raw.cacheWriteTokens);
  const reasoningTokens = num(raw.thinking_tokens ?? raw.reasoning_tokens ?? raw.reasoningTokens);
  const rawTotal = num(raw.total_tokens ?? raw.totalTokens);

  const inp = inputTokens ?? 0;
  const out = outputTokens ?? 0;
  const total = rawTotal ?? (inp + out + (reasoningTokens ?? 0));
  if (inp === 0 && out === 0 && total === 0) return undefined;

  const result = {
    inputTokens: inp,
    outputTokens: out,
  };
  if (total > 0) result.totalTokens = total;
  if (cacheReadTokens !== undefined && cacheReadTokens > 0) result.cacheReadTokens = cacheReadTokens;
  if (cacheWriteTokens !== undefined && cacheWriteTokens > 0) result.cacheWriteTokens = cacheWriteTokens;
  if (reasoningTokens !== undefined && reasoningTokens > 0) result.reasoningTokens = reasoningTokens;
  return result;
}

/** Sanitize tool parameters into a compact JSON string safe for durable session logs. */
function serializeToolArgs(params) {
  if (!params || typeof params !== 'object') return '{}';
  const safe = {};
  for (const [k, v] of Object.entries(params)) {
    if (/(token|secret|password|apikey|api_key|authorization|cookie|private_key)/i.test(k)) {
      safe[k] = '[REDACTED]';
    } else if (typeof v === 'string') {
      safe[k] = v.length > 360 ? `${v.slice(0, 360)}…` : v;
    } else if (typeof v === 'number' || typeof v === 'boolean') {
      safe[k] = v;
    } else if (Array.isArray(v)) {
      safe[k] = v.slice(0, 8).map((item) => (typeof item === 'string' ? item.slice(0, 120) : item));
    }
  }
  try {
    const out = JSON.stringify(safe);
    return out.length > 900 ? `${out.slice(0, 897)}...` : out;
  } catch {
    return '{}';
  }
}

function buildRequestHeaderEvent(modelId, reason) {
  const effort = parseReasoningEffort(modelId);
  const config = {
    provider: AGY_SHADOW_PROVIDER,
    model: modelId || 'gemini-4-neon-xhigh',
  };
  if (effort) config.reasoningEffort = effort;
  return {
    reason,
    header: { config },
  };
}

function makeAssistantMessage(modelId, content) {
  return {
    id: mintId('msg'),
    role: 'assistant',
    content,
    source: {
      kind: 'model',
      provider: AGY_SHADOW_PROVIDER,
      model: modelId || 'gemini-4-neon-xhigh',
    },
  };
}

/**
 * Manages live and historical shadow subagent Sessions in DSH.
 */
export class ShadowSessionManager {
  /**
   * @param {{
   *   sessions?: object,
   *   sessionData?: object,
   *   emit?: Function,
   *   brandString?: (s: string) => string,
   *   logger?: { warn?: Function, info?: Function },
   * }} [deps]
   */
  constructor(deps = {}) {
    this.sessions = deps.sessions || null;
    this.sessionData = deps.sessionData || null;
    this.sessionPersistence = deps.sessionPersistence || null;
    this.emit = typeof deps.emit === 'function' ? deps.emit : null;
    this.brand = typeof deps.brandString === 'function' ? deps.brandString : (s) => s;
    this.logger = deps.logger || null;
    /** Live kept-open handles (e.g. multi-round grill sessions) keyed by shadowId. */
    this.openHandles = new Map();
    /** Track used agent names per parentSessionId to avoid sibling collisions. */
    this.usedNamesByParent = new Map();
  }

  /** Update host service bindings dynamically when Cordis injects them. */
  bindServices({ sessions, sessionData, sessionPersistence, emit, logger }) {
    if (sessions) this.sessions = sessions;
    if (sessionData) this.sessionData = sessionData;
    if (sessionPersistence) this.sessionPersistence = sessionPersistence;
    if (typeof emit === 'function') this.emit = emit;
    if (logger) this.logger = logger;
  }

  /**
   * Resolve the parent session's canonical workspace cwd so child shadow
   * sessions are stored in the exact same DSH workspace bucket as their parent
   * (matching `@deepseek-ai/dsh-subagent`'s `childSessionMeta()` behavior).
   */
  async _resolveParentCwd(parentSessionId, fallbackCwd) {
    if (parentSessionId) {
      try {
        const live = this.sessions?.get?.(this.brand(parentSessionId));
        if (typeof live?.header?.cwd === 'string' && live.header.cwd.trim()) {
          return live.header.cwd.trim();
        }
      } catch {
        // Fallback to persistence stat
      }
      try {
        if (typeof this.sessionPersistence?.stat === 'function') {
          const snap = await this.sessionPersistence.stat(this.brand(parentSessionId));
          if (typeof snap?.header?.cwd === 'string' && snap.header.cwd.trim()) {
            return snap.header.cwd.trim();
          }
        }
      } catch {
        // Fallback to provided cwd
      }
    }
    return path.resolve(fallbackCwd || process.cwd());
  }

  isAvailable() {
    return Boolean(
      this.sessions &&
        this.sessionData &&
        typeof this.sessionData.create === 'function' &&
        typeof this.sessions.prepare === 'function' &&
        typeof this.sessions.enter === 'function' &&
        typeof this.sessions.announce === 'function',
    );
  }

  _warn(msg, err) {
    try {
      this.logger?.warn?.(`[dsh-agy-pilot:shadow] ${msg}${err ? `: ${err?.message || err}` : ''}`);
    } catch {
      // Ignore logger failures
    }
  }

  _reserveUniqueName(parentSessionId, desiredName) {
    const base = sanitizeAgentName(desiredName, 'agy-pilot');
    if (!parentSessionId) return base;
    let used = this.usedNamesByParent.get(parentSessionId);
    if (!used) {
      used = new Set();
      this.usedNamesByParent.set(parentSessionId, used);
    }
    if (!used.has(base)) {
      used.add(base);
      return base;
    }
    for (let i = 2; i < 99; i++) {
      const candidate = sanitizeAgentName(`${base}-${i}`, `agy-${i}`);
      if (!used.has(candidate)) {
        used.add(candidate);
        return candidate;
      }
    }
    return sanitizeAgentName(`${base}-${Date.now().toString(36).slice(-4)}`, 'agy-pilot');
  }

  _emitStatus(shadowId, running) {
    if (!this.emit) return;
    try {
      this.emit('api-session/status', this.brand(shadowId), Boolean(running));
    } catch {
      // Optional event bus
    }
  }

  _appendParentCatalog(parentSessionId, { childId, createdAt, label, name }) {
    if (!parentSessionId || typeof this.sessions?.get !== 'function') return;
    try {
      const parent = this.sessions.get(this.brand(parentSessionId));
      if (!parent || typeof parent.append !== 'function') return;
      parent.append('subagent/catalog', {
        version: 3,
        childId: this.brand(childId),
        childCreatedAt: createdAt,
        mode: 'external',
        label: String(label || name).slice(0, 140),
        name,
      });
    } catch (err) {
      this._warn(`parent catalog append skipped for ${name}`, err);
    }
  }

  async _closeHandleInternal(entry) {
    if (!entry || entry.closed) return;
    entry.closed = true;
    this.openHandles.delete(entry.id);
    this._emitStatus(entry.id, false);
    try {
      if (typeof this.sessions?.flush === 'function') {
        await this.sessions.flush(entry.session);
      }
    } catch (err) {
      this._warn(`session flush failed for ${entry.id}`, err);
    }
    try {
      if (typeof entry.data?.flush === 'function') {
        await entry.data.flush();
      }
    } catch (err) {
      this._warn(`data flush failed for ${entry.id}`, err);
    }
    try {
      entry.detach?.();
    } catch (err) {
      this._warn(`session detach failed for ${entry.id}`, err);
    }
    try {
      if (typeof entry.data?.close === 'function') {
        await entry.data.close();
      }
    } catch (err) {
      this._warn(`data close failed for ${entry.id}`, err);
    }
  }

  /**
   * Begin a live shadow subagent run (or append a new turn to an already-open
   * multi-round grill shadow session). Returns a no-op handle if unavailable.
   *
   * @param {{
   *   parentSessionId: string,
   *   cwd: string,
   *   role: 'grill'|'architect'|'auditor',
   *   agentName: string,
   *   title: string,
   *   model: string,
   *   promptText: string,
   *   reuseShadowId?: string | null,
   * }} opts
   */
  async beginRun(opts) {
    const noop = {
      active: false,
      id: opts.reuseShadowId || null,
      name: sanitizeAgentName(opts.agentName),
      title: opts.title || opts.agentName,
      model: opts.model || 'gemini-4-neon-xhigh',
      role: opts.role,
      steps: 0,
      recordToolStep: () => {},
      finish: async () => null,
      fail: async () => null,
    };

    if (!this.isAvailable() || !opts.parentSessionId) {
      return noop;
    }

    const modelId = opts.model || 'gemini-4-neon-xhigh';
    const cwd = await this._resolveParentCwd(opts.parentSessionId, opts.cwd);
    const startMs =
      Number.isFinite(opts.createdAtMs) && opts.createdAtMs > 0
        ? Math.floor(opts.createdAtMs)
        : Date.now();
    const promptText = String(opts.promptText || '(AGY Pilot invocation)').slice(0, 12_000);

    // Reuse an existing kept-open shadow session (e.g. Grill Round 2+)
    let entry = opts.reuseShadowId ? this.openHandles.get(opts.reuseShadowId) : undefined;
    if (entry && !entry.closed) {
      try {
        entry.turn += 1;
        entry.step = 1;
        const turn = entry.turn;
        entry.session.append('turn/start', { turn });
        entry.session.append('step/start', { turn, step: 1 });
        if (entry.model !== modelId) {
          entry.model = modelId;
          entry.session.append('request/header', buildRequestHeaderEvent(modelId, 'change'));
        }
        entry.session.append(
          'user/message',
          {
            id: mintId('msg'),
            role: 'user',
            content: [{ type: 'text', text: promptText }],
            source: { kind: 'user' },
          },
          { surfaceOp: 'append' },
        );
        this._emitStatus(entry.id, true);
      } catch (err) {
        this._warn(`failed to start turn ${entry.turn} on ${entry.id}`, err);
        await this._closeHandleInternal(entry);
        entry = undefined;
      }
    }

    if (!entry) {
      const shadowId = `session-${crypto.randomUUID()}`;
      const agentName = this._reserveUniqueName(opts.parentSessionId, opts.agentName);
      const displayTitle = String(opts.title || agentName).slice(0, 140);
      let data = null;
      let detach = null;
      try {
        data = await this.sessionData.create(this.brand(shadowId), {
          cwd,
          parentSession: this.brand(opts.parentSessionId),
          origin: 'subagent',
          delegationDepth: 1,
          createdAt: startMs,
        });
        const session = this.sessions.prepare(data, { mode: 'create' });
        await data.flush();
        detach = this.sessions.enter(session);
        this.sessions.announce(session);

        this._appendParentCatalog(opts.parentSessionId, {
          childId: shadowId,
          createdAt: startMs,
          label: displayTitle,
          name: agentName,
        });

        session.append('subagent/descriptor', {
          version: 1,
          mode: 'one-shot',
          provider: AGY_DESCRIPTOR_PROVIDER,
          label: displayTitle,
        });
        session.append('session/title', {
          title: displayTitle,
          messageSeqs: [],
          source: { kind: 'user' },
        });
        session.append('turn/start', { turn: 1 });
        session.append('step/start', { turn: 1, step: 1 });
        session.append(
          'system/message',
          {
            turn: 1,
            step: 1,
            message: {
              id: mintId('sys'),
              role: 'system',
              content: [],
              source: { kind: 'system-prompt' },
            },
          },
          { surfaceOp: 'append' },
        );
        session.append('request/header', buildRequestHeaderEvent(modelId, 'initial'));
        session.append(
          'user/message',
          {
            id: mintId('msg'),
            role: 'user',
            content: [{ type: 'text', text: promptText }],
            source: { kind: 'user' },
          },
          { surfaceOp: 'append' },
        );

        entry = {
          id: shadowId,
          name: agentName,
          title: displayTitle,
          role: opts.role,
          model: modelId,
          createdAt: new Date(startMs).toISOString(),
          session,
          data,
          detach,
          turn: 1,
          step: 1,
          toolStepCount: 0,
          closed: false,
          idleTimer: null,
        };
        this.openHandles.set(shadowId, entry);
        this._emitStatus(shadowId, true);
      } catch (err) {
        this._warn(`failed to create shadow session for ${opts.agentName}`, err);
        try { detach?.(); } catch {}
        try { await data?.close?.(); } catch {}
        return noop;
      }
    }

    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }

    const manager = this;
    const turn = entry.turn;

    return {
      active: true,
      id: entry.id,
      name: entry.name,
      title: entry.title,
      model: entry.model,
      role: entry.role,
      get steps() {
        return entry.toolStepCount + 1;
      },
      recordToolStep({ toolName, params, summary }) {
        if (entry.closed) return;
        try {
          const step = entry.step;
          const callId = manager.brand(mintId('call'));
          const safeName = `agy_${String(toolName || 'tool').replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 48)}`;
          const argsJson = serializeToolArgs(params);
          const block = { type: 'tool-call', id: callId, name: safeName, arguments: argsJson };

          entry.session.append(
            'assistant/message',
            {
              turn,
              step,
              message: makeAssistantMessage(entry.model, [block]),
              stream: [],
            },
            { surfaceOp: 'append' },
          );
          const callEv = entry.session.append('tool/call', {
            turn,
            step,
            callId,
            name: safeName,
            arguments: argsJson,
          });
          entry.session.append(
            'tool/result',
            {
              turn,
              step,
              message: {
                id: mintId('tr'),
                role: 'tool',
                content: [{ type: 'text', text: String(summary || `AGY 只读执行 ${safeName} 完成`).slice(0, 2000) }],
                isError: false,
                source: { kind: 'tool', callId },
                toolCallId: callId,
              },
            },
            {
              surfaceOp: 'append',
              sourceEventSeqs: [callEv.seq],
            },
          );
          entry.session.append('step/end', { turn, step });
          entry.step += 1;
          entry.toolStepCount += 1;
          entry.session.append('step/start', { turn, step: entry.step });
        } catch (err) {
          manager._warn(`failed to append tool step on ${entry.id}`, err);
        }
      },
      async finish({ markdown, usage, durationSeconds, keepOpen = false } = {}) {
        if (entry.closed) return null;
        const normalizedUsage = normalizeAgyUsage(usage);
        const text = String(markdown || 'AGY 阶段已完成。').slice(0, 60_000);
        try {
          const step = entry.step;
          entry.session.append(
            'assistant/message',
            {
              turn,
              step,
              message: makeAssistantMessage(entry.model, [{ type: 'text', text }]),
              stream: [],
              ...(normalizedUsage ? { usage: normalizedUsage } : {}),
            },
            { surfaceOp: 'append' },
          );
          entry.session.append('step/end', { turn, step });
          entry.session.append('turn/end', { turn, reason: { kind: 'completed' } });
          if (typeof manager.sessions?.flush === 'function') {
            await manager.sessions.flush(entry.session);
          }
          if (typeof entry.data?.flush === 'function') {
            await entry.data.flush();
          }
        } catch (err) {
          manager._warn(`failed to finish shadow turn on ${entry.id}`, err);
        }

        const summary = {
          id: entry.id,
          name: entry.name,
          title: entry.title,
          role: entry.role,
          model: entry.model,
          status: 'completed',
          turns: entry.turn,
          steps: entry.toolStepCount + 1,
          durationSeconds: Number.isFinite(durationSeconds) ? Number(durationSeconds) : null,
          usage: normalizedUsage || null,
          createdAt: entry.createdAt,
          finishedAt: new Date().toISOString(),
        };

        if (keepOpen) {
          // Pause running indicator while waiting for user's next grill reply; auto-close after 20 min
          manager._emitStatus(entry.id, false);
          entry.idleTimer = setTimeout(() => {
            manager._closeHandleInternal(entry).catch(() => {});
          }, 20 * 60 * 1000);
          entry.idleTimer.unref?.();
        } else {
          await manager._closeHandleInternal(entry);
        }
        return summary;
      },
      async fail({ errorMessage, durationSeconds } = {}) {
        if (entry.closed) return null;
        const msg = String(errorMessage || 'AGY execution failed').slice(0, 2000);
        try {
          const step = entry.step;
          entry.session.append(
            'assistant/message',
            {
              turn,
              step,
              message: makeAssistantMessage(entry.model, [{ type: 'text', text: `❌ AGY 执行异常：${msg}` }]),
              stream: [],
            },
            { surfaceOp: 'append' },
          );
          entry.session.append('step/end', { turn, step });
          entry.session.append('turn/end', {
            turn,
            reason: {
              kind: 'error',
              error: { message: msg, code: 'AGY_PILOT_ERROR' },
            },
          });
        } catch (err) {
          manager._warn(`failed to record failure on ${entry.id}`, err);
        }
        await manager._closeHandleInternal(entry);
        return {
          id: entry.id,
          name: entry.name,
          title: entry.title,
          role: entry.role,
          model: entry.model,
          status: 'failed',
          turns: entry.turn,
          steps: entry.toolStepCount + 1,
          durationSeconds: Number.isFinite(durationSeconds) ? Number(durationSeconds) : null,
          usage: null,
          createdAt: entry.createdAt,
          finishedAt: new Date().toISOString(),
        };
      },
    };
  }

  /**
   * Materialize a completed historical AGY phase (e.g. an already-finished run
   * created before v0.6.0) as a valid durable DSH shadow subagent Session with
   * authentic historical `createdAt` and `turn/start`..`turn/end` timestamps so
   * native 「编队」 sorts AGY Grill/Architect BEFORE worker subagents, Audit
   * AFTER workers, and displays authentic duration instead of `0s`.
   */
  async materializeCompleted({
    parentSessionId,
    cwd,
    role,
    agentName,
    title,
    model,
    promptText,
    toolSteps = [],
    markdown,
    usage = null,
    createdAtMs,
    durationSeconds = null,
  }) {
    if (!this.isAvailable() || !parentSessionId) {
      throw new Error('DSH session persistence service unavailable on this host');
    }

    const modelId = model || 'gemini-4-neon-xhigh';
    const resolvedCwd = await this._resolveParentCwd(parentSessionId, cwd);
    const startMs =
      Number.isFinite(createdAtMs) && createdAtMs > 0
        ? Math.floor(createdAtMs)
        : Date.now();
    const durMs =
      Number.isFinite(durationSeconds) && durationSeconds > 0
        ? Math.max(1000, Math.round(durationSeconds * 1000))
        : 1000;
    const endMs = startMs + durMs;

    const shadowId = `session-${crypto.randomUUID()}`;
    const safeName = this._reserveUniqueName(parentSessionId, agentName);
    const displayTitle = String(title || safeName).slice(0, 140);
    const cleanPrompt = String(promptText || '(AGY Pilot invocation)').slice(0, 12_000);
    const cleanMarkdown = String(markdown || 'AGY 阶段已完成。').slice(0, 60_000);
    const normalizedUsage = normalizeAgyUsage(usage);
    const cappedSteps = Array.isArray(toolSteps) ? toolSteps.slice(0, 24) : [];

    // Build strictly monotonic seed events with exact historical timestamps
    const events = [];
    let lastTime = startMs;
    const pushEv = (type, data, time, extra = null) => {
      const t = Math.max(lastTime, Math.floor(time));
      lastTime = t;
      const ev = { type, seq: events.length, time: t, data, ...(extra || {}) };
      events.push(ev);
      return ev;
    };

    pushEv('subagent/descriptor', {
      version: 1,
      mode: 'one-shot',
      provider: AGY_DESCRIPTOR_PROVIDER,
      label: displayTitle,
    }, startMs);
    pushEv('session/title', {
      title: displayTitle,
      messageSeqs: [],
      source: { kind: 'user' },
    }, startMs + 1);
    pushEv('turn/start', { turn: 1 }, startMs + 2);
    pushEv('step/start', { turn: 1, step: 1 }, startMs + 3);
    pushEv(
      'system/message',
      {
        turn: 1,
        step: 1,
        message: {
          id: mintId('sys'),
          role: 'system',
          content: [],
          source: { kind: 'system-prompt' },
        },
      },
      startMs + 4,
      { surfaceOp: 'append' },
    );
    pushEv('request/header', buildRequestHeaderEvent(modelId, 'initial'), startMs + 5);
    pushEv(
      'user/message',
      {
        id: mintId('msg'),
        role: 'user',
        content: [{ type: 'text', text: cleanPrompt }],
        source: { kind: 'user' },
      },
      startMs + 6,
      { surfaceOp: 'append' },
    );

    let step = 1;
    const totalStepSlots = cappedSteps.length + 1;
    for (let i = 0; i < cappedSteps.length; i++) {
      const st = cappedSteps[i];
      const parsedStepAt = st?.at ? Date.parse(st.at) : NaN;
      const interpTime = startMs + Math.floor(((i + 1) / (totalStepSlots + 1)) * durMs);
      const stepTime = Number.isFinite(parsedStepAt) && parsedStepAt >= startMs && parsedStepAt <= endMs
        ? Math.floor(parsedStepAt)
        : interpTime;
      const callId = this.brand(mintId('call'));
      const safeToolName = `agy_${String(st.toolName || 'inspect').replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 48)}`;
      const argsJson = serializeToolArgs(st.params || { info: st.summary || st.text || '' });
      const block = { type: 'tool-call', id: callId, name: safeToolName, arguments: argsJson };

      pushEv(
        'assistant/message',
        {
          turn: 1,
          step,
          message: makeAssistantMessage(modelId, [block]),
          stream: [],
        },
        stepTime,
        { surfaceOp: 'append' },
      );
      const callEv = pushEv(
        'tool/call',
        { turn: 1, step, callId, name: safeToolName, arguments: argsJson },
        stepTime + 1,
      );
      pushEv(
        'tool/result',
        {
          turn: 1,
          step,
          message: {
            id: mintId('tr'),
            role: 'tool',
            content: [{ type: 'text', text: String(st.summary || st.text || `AGY 只读执行 ${safeToolName} 完成`).slice(0, 2000) }],
            isError: false,
            source: { kind: 'tool', callId },
            toolCallId: callId,
          },
        },
        stepTime + 2,
        { surfaceOp: 'append', sourceEventSeqs: [callEv.seq] },
      );
      pushEv('step/end', { turn: 1, step }, stepTime + 3);
      step += 1;
      pushEv('step/start', { turn: 1, step }, stepTime + 4);
    }

    const finalTime = Math.max(lastTime + 1, endMs);
    pushEv(
      'assistant/message',
      {
        turn: 1,
        step,
        message: makeAssistantMessage(modelId, [{ type: 'text', text: cleanMarkdown }]),
        stream: [],
        ...(normalizedUsage ? { usage: normalizedUsage } : {}),
      },
      finalTime,
      { surfaceOp: 'append' },
    );
    pushEv('step/end', { turn: 1, step }, finalTime + 1);
    pushEv('turn/end', { turn: 1, reason: { kind: 'completed' } }, finalTime + 2);

    let data = null;
    let detach = null;
    try {
      data = await this.sessionData.create(
        this.brand(shadowId),
        {
          cwd: resolvedCwd,
          parentSession: this.brand(parentSessionId),
          origin: 'subagent',
          delegationDepth: 1,
          createdAt: startMs,
        },
        { seed: events },
      );
      const session = this.sessions.prepare(data, { mode: 'create' });
      await data.flush();
      detach = this.sessions.enter(session);
      this.sessions.announce(session);

      this._appendParentCatalog(parentSessionId, {
        childId: shadowId,
        createdAt: startMs,
        label: displayTitle,
        name: safeName,
      });

      if (typeof this.sessions?.flush === 'function') {
        await this.sessions.flush(session);
      }
      await data.flush();
      this._emitStatus(shadowId, false);
    } finally {
      try { detach?.(); } catch {}
      try { await data?.close?.(); } catch {}
    }

    return {
      id: shadowId,
      name: safeName,
      title: displayTitle,
      role,
      model: modelId,
      status: 'completed',
      turns: 1,
      steps: cappedSteps.length + 1,
      durationSeconds: Number.isFinite(durationSeconds) ? Number(durationSeconds) : null,
      usage: normalizedUsage || null,
      createdAt: new Date(startMs).toISOString(),
      finishedAt: new Date(finalTime).toISOString(),
    };
  }

  /** Gracefully close any kept-open shadow sessions on plugin unload. */
  async disposeAll() {
    const entries = [...this.openHandles.values()];
    for (const entry of entries) {
      if (entry.idleTimer) {
        clearTimeout(entry.idleTimer);
        entry.idleTimer = null;
      }
      await this._closeHandleInternal(entry);
    }
  }
}
