import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AGY_DESCRIPTOR_PROVIDER,
  AGY_SHADOW_PROVIDER,
  ShadowSessionManager,
  normalizeAgyUsage,
  parseReasoningEffort,
  sanitizeAgentName,
} from '../lib/shadow-session.mjs';
import {
  OVERVIEW_PATH,
  SYNC_FLEET_PATH,
  applyAgyPilot,
} from '../lib/host-core.mjs';
import { PilotStateStore } from '../lib/state-store.mjs';

function createMockSessionHost(parentSessionId = 'session-root-1') {
  const createdData = new Map();
  const liveSessions = new Map();
  const statusEvents = [];
  const parentCatalogEvents = [];

  const parentSession = {
    id: parentSessionId,
    header: { id: parentSessionId, cwd: os.tmpdir() },
    append(type, data) {
      if (type === 'subagent/catalog') parentCatalogEvents.push(data);
      return { seq: parentCatalogEvents.length, type, data };
    },
  };
  liveSessions.set(parentSessionId, parentSession);

  const sessionData = {
    async create(id, meta, opts) {
      const rec = {
        id,
        header: { version: 4, id, ...meta, isSeeded: false },
        flushed: 0,
        closed: false,
        events: Array.isArray(opts?.seed) ? opts.seed.map((e) => ({ ...e })) : [],
        async flush() {
          rec.flushed += 1;
        },
        async close() {
          rec.closed = true;
        },
      };
      createdData.set(id, rec);
      return rec;
    },
  };

  const sessions = {
    prepare(data) {
      return {
        id: data.id,
        header: data.header,
        events: data.events,
        announced: false,
        detached: false,
        flushed: 0,
        append(type, payload, opts) {
          const ev = { seq: data.events.length, time: Date.now(), type, data: payload, ...(opts || {}) };
          data.events.push(ev);
          return ev;
        },
      };
    },
    enter(session) {
      liveSessions.set(session.id, session);
      return () => {
        session.detached = true;
        liveSessions.delete(session.id);
      };
    },
    announce(session) {
      session.announced = true;
    },
    async flush(session) {
      session.flushed += 1;
      return true;
    },
    get(id) {
      return liveSessions.get(id);
    },
    list() {
      return [...liveSessions.values()];
    },
  };

  const emit = (eventName, ...args) => {
    if (eventName === 'api-session/status') {
      statusEvents.push({ sessionId: args[0], running: args[1] });
    }
  };

  return { sessionData, sessions, emit, createdData, liveSessions, statusEvents, parentCatalogEvents };
}

test('sanitizeAgentName, parseReasoningEffort, and normalizeAgyUsage', () => {
  assert.equal(sanitizeAgentName('AGY Architect!!'), 'agy-architect');
  assert.equal(sanitizeAgentName('lead'), 'agy-pilot');
  assert.equal(sanitizeAgentName('123bad'), 'agy-pilot');

  assert.equal(parseReasoningEffort('gemini-4-neon-xhigh'), 'xhigh');
  assert.equal(parseReasoningEffort('claude-opus-5.5-high'), 'high');
  assert.equal(parseReasoningEffort('orchestrator-neon'), undefined);

  assert.deepEqual(
    normalizeAgyUsage({ input_tokens: 1200, output_tokens: 340, thinking_tokens: 500, cached_tokens: 800 }),
    { inputTokens: 1200, outputTokens: 340, totalTokens: 2040, cacheReadTokens: 800, reasoningTokens: 500 },
  );
  assert.equal(normalizeAgyUsage({ input_tokens: 0, output_tokens: 0 }), undefined);
});

test('ShadowSessionManager writes compliant DSH session log with antigravity provider and live status pulse', async () => {
  const host = createMockSessionHost('session-root-demo');
  const mgr = new ShadowSessionManager({
    sessions: host.sessions,
    sessionData: host.sessionData,
    emit: host.emit,
  });
  assert.equal(mgr.isAvailable(), true);

  const handle = await mgr.beginRun({
    parentSessionId: 'session-root-demo',
    cwd: os.tmpdir(),
    role: 'architect',
    agentName: 'agy-architect',
    title: 'AGY 架构规划 · gemini-4-neon-xhigh',
    model: 'gemini-4-neon-xhigh',
    promptText: '规划 env-guard 工具',
  });

  assert.equal(handle.active, true);
  assert.equal(handle.name, 'agy-architect');
  assert.equal(host.statusEvents.length, 1);
  assert.deepEqual(host.statusEvents[0], { sessionId: handle.id, running: true });
  assert.equal(host.parentCatalogEvents.length, 1);
  assert.equal(host.parentCatalogEvents[0].mode, 'external');
  assert.equal(host.parentCatalogEvents[0].version, 3);
  assert.equal(host.parentCatalogEvents[0].name, 'agy-architect');

  handle.recordToolStep({
    toolName: 'read_file',
    params: { Path: '/tmp/demo/package.json', apiKey: 'secret-should-redact' },
    summary: 'AGY 读取文件 /tmp/demo/package.json',
  });

  const summary = await handle.finish({
    markdown: '# 架构计划\n- Wave 1: T1',
    usage: { input_tokens: 4000, output_tokens: 900, thinking_tokens: 1100 },
    durationSeconds: 18.4,
    keepOpen: false,
  });

  assert.equal(summary.status, 'completed');
  assert.equal(summary.steps, 2);
  assert.equal(summary.usage.totalTokens, 6000);
  assert.deepEqual(host.statusEvents[host.statusEvents.length - 1], { sessionId: handle.id, running: false });

  const stored = host.createdData.get(handle.id);
  assert.equal(stored.closed, true);
  assert.equal(stored.header.origin, 'subagent');
  assert.equal(stored.header.parentSession, 'session-root-demo');
  assert.equal(stored.header.delegationDepth, 1);

  const types = stored.events.map((e) => e.type);
  assert.deepEqual(types, [
    'subagent/descriptor',
    'session/title',
    'turn/start',
    'step/start',
    'system/message',
    'request/header',
    'user/message',
    'assistant/message',
    'tool/call',
    'tool/result',
    'step/end',
    'step/start',
    'assistant/message',
    'step/end',
    'turn/end',
  ]);

  const descEv = stored.events.find((e) => e.type === 'subagent/descriptor');
  assert.equal(descEv.data.provider, AGY_DESCRIPTOR_PROVIDER);
  assert.equal(descEv.data.mode, 'one-shot');

  const reqHeader = stored.events.find((e) => e.type === 'request/header');
  assert.equal(reqHeader.data.header.config.provider, AGY_SHADOW_PROVIDER);
  assert.equal(reqHeader.data.header.config.reasoningEffort, 'xhigh');

  const toolCallEv = stored.events.find((e) => e.type === 'tool/call');
  assert.ok(!toolCallEv.data.arguments.includes('secret-should-redact'));
  assert.ok(toolCallEv.data.arguments.includes('[REDACTED]'));
});

test('ShadowSessionManager reuses open shadow session across multi-round grill turns', async () => {
  const host = createMockSessionHost('session-root-grill');
  const mgr = new ShadowSessionManager({
    sessions: host.sessions,
    sessionData: host.sessionData,
    emit: host.emit,
  });

  const r1 = await mgr.beginRun({
    parentSessionId: 'session-root-grill',
    cwd: os.tmpdir(),
    role: 'grill',
    agentName: 'agy-grill',
    title: 'AGY 意图拷问 · gemini-4-neon-xhigh',
    model: 'gemini-4-neon-xhigh',
    promptText: 'Round 1 prompt',
  });
  await r1.finish({ markdown: 'Q1: 选择方案 A 还是 B？', keepOpen: true });
  assert.equal(host.createdData.get(r1.id).closed, false);

  const r2 = await mgr.beginRun({
    parentSessionId: 'session-root-grill',
    cwd: os.tmpdir(),
    role: 'grill',
    agentName: 'agy-grill',
    title: 'AGY 意图拷问 · gemini-4-neon-xhigh',
    model: 'gemini-4-neon-xhigh',
    promptText: 'Round 2 answer: 方案 A',
    reuseShadowId: r1.id,
  });
  assert.equal(r2.id, r1.id);
  const s2 = await r2.finish({ markdown: '意图规格书已收敛', keepOpen: false });
  assert.equal(s2.turns, 2);
  assert.equal(host.createdData.get(r1.id).closed, true);
  const turnStarts = host.createdData.get(r1.id).events.filter((e) => e.type === 'turn/start');
  assert.equal(turnStarts.length, 2);
});

test('Overview and idempotent sync-fleet routes backfill historical sessions without duplicates', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-pilot-overview-'));
  try {
    const store = new PilotStateStore(tmpDir);
    const sid = 'session-historical-1';
    const grill = store.saveGrill({
      grillId: 'gr-hist-1',
      sessionId: sid,
      cwd: tmpDir,
      task: '实现 env-guard',
      planModel: 'gemini-4-neon-xhigh',
      round: 2,
      maxRounds: 5,
      status: 'ready',
      qaHistory: [{ question: '要零依赖吗？', answer: '要零依赖' }],
      intentBrief: { goal: '零依赖密钥扫描器', decisions: ['Node ESM'], constraints: [], out_of_scope: [] },
    });
    store.saveRun({
      runId: 'ap-hist-1',
      sessionId: sid,
      grillId: grill.grillId,
      task: '实现 env-guard',
      originCwd: tmpDir,
      workDir: tmpDir,
      planModel: 'gemini-4-neon-xhigh',
      auditModel: 'gemini-4-neon-xhigh',
      phase: 'passed',
      auditRound: 1,
      maxReviewRounds: 2,
      planDurationSeconds: 42,
      plan: {
        summary: '分两波完成 env-guard',
        execution_mode: 'swarm_parallel',
        risk_level: 'low',
        needs_worktree: false,
        interface_contracts: [],
        tasks: [
          { id: 'T1', title: '脚手架', wave: 1, depends_on: [], role: 'ops', owned_files: ['package.json'], read_only_files: [], instructions: 'init' },
        ],
        global_verify_cmds: ['npm test'],
        acceptance_criteria: ['全部单测通过'],
        risks: [],
      },
      audits: [{ round: 1, at: '2026-12-24T10:25:00Z', verdict: 'PASS', score: 96, issuesCount: 0 }],
    });

    const routes = new Map();
    const host = createMockSessionHost(sid);
    const ctx = {
      tools: { register: () => () => {} },
      systemPrompt: { section: () => () => {}, context: () => () => {} },
      effect: () => () => {},
      inject(deps, cb) {
        if (deps.includes('connection')) {
          cb({
            effect: (fn) => fn(),
            connection: {
              fetch: {
                register(def) {
                  routes.set(def.path, def);
                  return () => routes.delete(def.path);
                },
              },
            },
          });
        }
        if (deps.includes('sessions')) {
          cb({ sessions: host.sessions, sessionData: host.sessionData, emit: host.emit });
        }
      },
    };

    applyAgyPilot(ctx, { stateDir: tmpDir }, { store });

    const ovRoute = routes.get(OVERVIEW_PATH);
    const syncRoute = routes.get(SYNC_FLEET_PATH);
    assert.ok(ovRoute);
    assert.ok(syncRoute);

    // 1. Before sync: unsyncedCount should be 3 (grill + architect + auditor R1)
    const ov1Res = await ovRoute.fetch(new Request(`http://localhost${OVERVIEW_PATH}?sessionId=${sid}`));
    const ov1 = await ov1Res.json();
    assert.equal(ov1.ok, true);
    assert.equal(ov1.fleetBridge.available, true);
    assert.equal(ov1.fleetBridge.unsyncedCount, 3);
    assert.equal(ov1.run.plan.tasks.length, 1);

    // 2. First sync creates 3 shadow sessions with authentic historical timestamps & durations
    const sync1Res = await syncRoute.fetch(
      new Request(`http://localhost${SYNC_FLEET_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sid }),
      }),
    );
    const sync1 = await sync1Res.json();
    assert.equal(sync1.ok, true);
    assert.equal(sync1.createdCount, 3);
    assert.equal(sync1.overview.fleetBridge.unsyncedCount, 0);
    assert.equal(sync1.overview.fleetBridge.syncedCount, 3);
    assert.equal(host.createdData.size, 3);

    // Verify chronological historical createdAt ordering and exact seed event timestamps
    const createdRecords = [...host.createdData.values()];
    const archRec = createdRecords.find((r) =>
      r.events.some((e) => e.type === 'session/title' && String(e.data?.title || '').includes('架构规划')),
    );
    const auditRec = createdRecords.find((r) =>
      r.events.some((e) => e.type === 'session/title' && String(e.data?.title || '').includes('终审 R1')),
    );
    assert.ok(archRec, 'architect shadow record should exist');
    assert.ok(auditRec, 'auditor shadow record should exist');

    // Architect seed events must have contiguous 0-based seq, monotonic times, and span >= 42s
    for (let i = 0; i < archRec.events.length; i++) {
      assert.equal(archRec.events[i].seq, i);
      if (i > 0) assert.ok(archRec.events[i].time >= archRec.events[i - 1].time);
    }
    const archStart = archRec.events.find((e) => e.type === 'turn/start');
    const archEnd = archRec.events.find((e) => e.type === 'turn/end');
    assert.ok(archStart && archEnd);
    assert.ok(
      archEnd.time - archStart.time >= 42_000,
      `expected architect duration >= 42000ms, got ${archEnd.time - archStart.time}ms`,
    );
    // Audit R1 historical timestamp is 2026-12-24T10:25:00Z
    const expectedAuditMs = Date.parse('2026-12-24T10:25:00Z');
    assert.ok(Math.abs(auditRec.header.createdAt - expectedAuditMs) <= 20_000);

    // 3. Second sync is completely idempotent (0 new shadow sessions)
    const sync2Res = await syncRoute.fetch(
      new Request(`http://localhost${SYNC_FLEET_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sid }),
      }),
    );
    const sync2 = await sync2Res.json();
    assert.equal(sync2.ok, true);
    assert.equal(sync2.createdCount, 0);
    assert.equal(host.createdData.size, 3);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
