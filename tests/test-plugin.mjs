import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { applyAgyPilot, MODE_PATH, MODELS_PATH, STATE_PATH, USAGE_PATH } from '../lib/host-core.mjs';

function createMockCordisCtx() {
  const tools = new Map();
  const commands = new Map();
  const routes = new Map();
  const sections = [];
  const contexts = [];
  const disposers = [];

  const ctx = {
    effect(fn) {
      const d = fn();
      if (typeof d === 'function') disposers.push(d);
      return d;
    },
    inject(services, cb) {
      cb(ctx);
    },
    tools: {
      register(def) {
        tools.set(def.name, def);
        return () => tools.delete(def.name);
      },
    },
    systemPrompt: {
      section(sec) {
        sections.push(sec);
        return () => {};
      },
      context(c) {
        contexts.push(c);
        return () => {};
      },
    },
    commands: {
      register(def) {
        commands.set(def.name, def);
        return () => commands.delete(def.name);
      },
    },
    connection: {
      fetch: {
        register(route) {
          routes.set(route.path, route);
          return () => routes.delete(route.path);
        },
      },
    },
    logger: { warn() {} },
  };

  return { ctx, tools, commands, routes, sections, contexts, disposers };
}

test('full lifecycle: toggle mode -> agy_plan -> confirm -> agy_audit NEEDS_FIX -> rework -> PASS + escalation', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-plugin-test-'));
  try {
    const repoDir = path.join(tmpBase, 'repo');
    fs.mkdirSync(repoDir);
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 't@e.com'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'T'], { cwd: repoDir, stdio: 'ignore' });
    fs.writeFileSync(path.join(repoDir, 'app.js'), 'export const v = 1;\n');
    execFileSync('git', ['add', 'app.js'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });

    const reposFile = path.join(tmpBase, 'git-repos.txt');
    fs.writeFileSync(reposFile, `local-plugins|${repoDir}|pr_review,hook\n`);

    let auditCalls = 0;
    let usageCalls = 0;
    let grillCalls = 0;
    let lastPlanModelUsed = null;
    let lastPlanResumedFrom = null;
    const mockRunner = {
      async checkAgyHealth() {
        return { ok: true, agyBin: '/fake/agy', statusText: 'Signed in as test' };
      },
      async runAgyGrill({ round, grillConversationId }) {
        grillCalls += 1;
        if (round === 1) {
          return {
            conversationId: 'conv-grill-55',
            structuredOutput: {
              ready_to_plan: false,
              discovered_facts: ['app.js exports v = 1'],
              next_question: {
                question: 'Should v=2 be backwards compatible?',
                rationale: 'Affects downstream callers',
                options: ['(Recommended) Keep export name v', 'Rename export to version'],
                is_multi_select: false,
              },
              remaining_estimate: 1,
              intent_brief: { goal: '', scope: '', non_goals: [], decisions: [], constraints: [], acceptance_hints: [] },
            },
          };
        }
        assert.equal(grillConversationId, 'conv-grill-55');
        return {
          conversationId: 'conv-grill-55',
          structuredOutput: {
            ready_to_plan: true,
            discovered_facts: [],
            next_question: { question: '', rationale: '', options: [], is_multi_select: false },
            remaining_estimate: 0,
            intent_brief: {
              goal: 'Upgrade v to 2',
              scope: 'app.js + unit test',
              non_goals: ['no breaking rename'],
              decisions: ['Keep export name v'],
              constraints: ['Node 24 ESM'],
              acceptance_hints: ['v === 2'],
            },
          },
        };
      },
      async fetchAgyModels() {
        return {
          ok: true,
          fetchedAt: '2026-12-24T09:00:00Z',
          error: null,
          flatModels: [
            { id: 'gemini-4-neon-high', displayName: 'Gemini Neon (High)' },
            { id: 'gemini-4-neon-xhigh', displayName: 'Gemini Neon (XHigh)' },
            { id: 'claude-opus-5-5-high', displayName: 'Claude Opus 5.5 (High)' },
          ],
          families: [
            {
              familyId: 'gemini-4-neon',
              displayName: 'Gemini Neon',
              group: 'gemini',
              efforts: [
                { effort: 'high', label: 'High', modelId: 'gemini-4-neon-high', displayName: 'Gemini Neon (High)' },
                { effort: 'xhigh', label: 'XHigh', modelId: 'gemini-4-neon-xhigh', displayName: 'Gemini Neon (XHigh)' },
              ],
            },
            {
              familyId: 'claude-opus-5-5',
              displayName: 'Claude Opus 5.5',
              group: 'claude',
              efforts: [
                { effort: 'high', label: 'High', modelId: 'claude-opus-5-5-high', displayName: 'Claude Opus 5.5 (High)' },
              ],
            },
          ],
        };
      },
      async fetchAgyUsage() {
        usageCalls += 1;
        return {
          ok: true,
          fetchedAt: '2026-12-24T08:56:00Z',
          description: '',
          error: null,
          groups: [
            {
              name: 'Gemini Models',
              description: '',
              buckets: [
                { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remainingFraction: 0.68, remainingPercent: 68, resetTime: '2026-12-24T09:46:44Z', description: '' },
                { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remainingFraction: 0.1, remainingPercent: 10, resetTime: '2026-12-28T03:42:05Z', description: '' },
              ],
            },
          ],
        };
      },
      async runAgyPlan({ onProgress, config, resumeConversationId }) {
        lastPlanModelUsed = config.planModel;
        lastPlanResumedFrom = resumeConversationId;
        onProgress('AGY 正在调用 list_dir');
        return {
          conversationId: 'conv-plan-99',
          durationSeconds: 3.1,
          structuredOutput: {
            summary: '升级 app.js 并补测',
            execution_mode: 'swarm_parallel',
            risk_level: 'low',
            needs_worktree: true,
            interface_contracts: ['export const v = 2'],
            tasks: [
              { id: 'T1', title: '更新 app.js', wave: 1, depends_on: [], role: 'dev', owned_files: ['app.js'], read_only_files: [], instructions: 'set v=2', verify_cmd: '' },
              { id: 'T2', title: '加单测', wave: 1, depends_on: [], role: 'test', owned_files: ['app.test.js'], read_only_files: ['app.js'], instructions: 'test v=2', verify_cmd: 'node app.test.js' },
            ],
            global_verify_cmds: ['node app.test.js'],
            acceptance_criteria: ['v === 2'],
            risks: [],
          },
        };
      },
      async runAgyAudit({ run }) {
        auditCalls += 1;
        if (auditCalls === 1) {
          return {
            conversationId: 'conv-audit-77',
            structuredOutput: {
              verdict: 'NEEDS_FIX',
              score: 65,
              summary: '缺少边界测试',
              acceptance_check: [{ criterion: 'v === 2', met: false, evidence: 'missing test' }],
              issues: [{ id: 'ISS-1', severity: 'major', file: 'app.test.js', line_hint: 'L1', description: '缺断言', fix_hint: '补断言', target_task_id: 'T2' }],
              next_action: 'rework_targeted',
            },
          };
        }
        assert.equal(run.auditConversationId, 'conv-audit-77');
        return {
          conversationId: 'conv-audit-77',
          structuredOutput: {
            verdict: 'PASS',
            score: 98,
            summary: '全部验收项通过',
            acceptance_check: [{ criterion: 'v === 2', met: true, evidence: 'verified' }],
            issues: [],
            next_action: 'deliver',
          },
        };
      },
    };

    const { ctx, tools, commands, routes, sections, contexts } = createMockCordisCtx();
    applyAgyPilot(
      ctx,
      {
        stateDir: path.join(tmpBase, 'state'),
        worktreesBaseDir: path.join(tmpBase, 'worktrees'),
        reposFile,
        maxReviewRounds: 2,
      },
      { runner: mockRunner },
    );

    assert.equal(tools.size, 5);
    assert.ok(tools.has('agy_grill'));
    assert.ok(commands.has('team-run'));
    assert.ok(commands.has('grill-run'));
    assert.ok(commands.has('agy-pilot'));
    assert.ok(routes.has(STATE_PATH));
    assert.ok(routes.has(MODE_PATH));
    assert.ok(routes.has(USAGE_PATH));
    assert.ok(routes.has(MODELS_PATH));
    assert.ok(sections.length >= 1);
    assert.match(sections[0].text, /二层孙智能体护栏/);
    assert.match(sections[0].text, /严禁多个孙智能体并发写入同一文件/);

    // Verify GET/POST /api/agy-pilot/models updates live plan/audit model + intentMode + grillEngine immediately
    const mGet = await (await routes.get(MODELS_PATH).fetch(new Request('http://localhost/api/agy-pilot/models'))).json();
    assert.equal(mGet.ok, true);
    assert.equal(mGet.families.length, 2);
    assert.equal(mGet.planModel, 'gemini-4-neon-xhigh');
    assert.equal(mGet.intentMode, 'grill');
    assert.equal(mGet.grillEngine, 'agy');

    const mPost = await (
      await routes.get(MODELS_PATH).fetch(
        new Request('http://localhost/api/agy-pilot/models', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ planModel: 'gemini-4-neon-high', auditModel: 'claude-opus-5-5-high', syncModels: false, intentMode: 'grill', grillEngine: 'dsh' }),
        }),
      )
    ).json();
    assert.equal(mPost.ok, true);
    assert.equal(mPost.planModel, 'gemini-4-neon-high');
    assert.equal(mPost.auditModel, 'claude-opus-5-5-high');
    assert.equal(mPost.syncModels, false);
    assert.equal(mPost.intentMode, 'grill');
    assert.equal(mPost.grillEngine, 'dsh');

    // Verify /api/agy-pilot/usage caches within TTL and refreshes on ?force=1
    const u1 = await (await routes.get(USAGE_PATH).fetch(new Request('http://localhost/api/agy-pilot/usage'))).json();
    assert.equal(u1.ok, true);
    assert.equal(u1.groups[0].buckets[0].remainingPercent, 68);
    assert.equal(usageCalls, 1);
    const u2 = await (await routes.get(USAGE_PATH).fetch(new Request('http://localhost/api/agy-pilot/usage'))).json();
    assert.equal(u2.ok, true);
    assert.equal(usageCalls, 1);
    await routes.get(USAGE_PATH).fetch(new Request('http://localhost/api/agy-pilot/usage?force=1'));
    assert.equal(usageCalls, 2);

    const sessionId = 'sess-1';
    const fakeAgent = { session: { id: sessionId, cwd: repoDir }, followups: [], followup(msg) { this.followups.push(msg); } };

    // 1. Toggle mode via authenticated route
    const postRes = await routes.get(MODE_PATH).fetch(
      new Request('http://localhost/api/agy-pilot/mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, mode: 'confirm' }),
      }),
    );
    assert.equal(postRes.status, 200);
    assert.equal((await postRes.json()).mode, 'confirm');

    // Runtime context should appear for top-level session, NOT for child subagent
    assert.match(contexts[0].text({ session: fakeAgent.session }), /ON（规划后确认模式/);
    assert.equal(contexts[0].text({ session: { id: 'child-1', parentSessionId: sessionId } }), '');

    // 1.5 Run /grill-me interview (Round 1 question -> Round 2 ready_to_plan)
    const g1 = await tools.get('agy_grill').execute({ task: 'Upgrade v to 2' }, { agent: fakeAgent });
    assert.equal(g1.ready_to_plan, false);
    assert.equal(g1.round, 1);
    assert.match(g1.next_question.question, /backwards compatible/);

    const g2 = await tools.get('agy_grill').execute({ grill_id: g1.grill_id, answer: 'Keep export name v' }, { agent: fakeAgent });
    assert.equal(g2.ready_to_plan, true);
    assert.equal(g2.intent_brief.goal, 'Upgrade v to 2');
    assert.equal(grillCalls, 2);

    // 2. Call agy_plan with grill_id -> seamlessly resumes grill conversation & uses selected planModel
    const planOut = await tools.get('agy_plan').execute({ task: 'Upgrade v to 2', grill_id: g1.grill_id }, { agent: fakeAgent });
    assert.equal(lastPlanModelUsed, 'gemini-4-neon-high');
    assert.equal(lastPlanResumedFrom, 'conv-grill-55');
    assert.equal(planOut.phase, 'awaiting_confirmation');
    assert.equal(planOut.requires_confirmation, true);
    assert.equal(planOut.worktree.created, true);
    assert.equal(planOut.worktree.track, 'pr_review');
    assert.ok(fs.existsSync(planOut.work_dir));

    // 3. Approve plan
    const confirmOut = await tools.get('agy_confirm_plan').execute(
      { run_id: planOut.run_id, action: 'approve' },
      { agent: fakeAgent },
    );
    assert.equal(confirmOut.phase, 'executing');

    // Simulate DSH swarm editing inside isolated worktree
    fs.writeFileSync(path.join(planOut.work_dir, 'app.js'), 'export const v = 2;\n');

    // 4. Audit Round 1 -> NEEDS_FIX
    const audit1 = await tools.get('agy_audit').execute(
      { run_id: planOut.run_id, verification_summary: 'node app.test.js -> ok' },
      { agent: fakeAgent },
    );
    assert.equal(audit1.verdict, 'NEEDS_FIX');
    assert.equal(audit1.phase, 'needs_fix');
    assert.equal(audit1.escalated, false);
    assert.equal(audit1.audit_round, 1);

    // 5. Audit Round 2 (resumes audit session) -> PASS with pr_review hint
    const audit2 = await tools.get('agy_audit').execute(
      { run_id: planOut.run_id, verification_summary: 'node app.test.js -> all pass' },
      { agent: fakeAgent },
    );
    assert.equal(audit2.verdict, 'PASS');
    assert.equal(audit2.phase, 'passed');
    assert.match(audit2.pr_hint, /dsh-ops pr-open local-plugins/);

    // 6. Test /team-run slash command
    const cmdRes = commands.get('team-run').handler({ rawInput: '--auto 重构模块', agent: fakeAgent, attachments: [] });
    assert.equal(cmdRes.kind, 'success');
    assert.equal(fakeAgent.followups.length, 1);
    assert.match(fakeAgent.followups[0].content[0].text, /auto_confirm=true/);

    // Clean git worktree
    execFileSync('git', ['worktree', 'remove', '--force', planOut.worktree.worktree_path], { cwd: repoDir, stdio: 'ignore' });
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('client.js registers exact dsh-agy-pilot id and conversation.input.right slot', () => {
  const clientCode = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  let registered = null;
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(spec) {
          registered = spec;
        },
      },
    },
  };
  vm.runInNewContext(clientCode, sandbox);
  assert.ok(registered);
  assert.equal(registered.id, 'dsh-agy-pilot');

  const plugin = registered.factory((mod) => {
    if (mod === 'react') {
      return { createElement() {}, useCallback: (f) => f, useEffect() {}, useRef: () => ({}), useState: (v) => [v, () => {}] };
    }
    throw new Error(`Unexpected require: ${mod}`);
  });
  assert.equal(plugin.name, 'dsh-agy-pilot');
  assert.deepEqual([...plugin.inject], ['slots', 'locale']);

  const mountedSlots = [];
  plugin.apply({
    effect(fn) { fn(); },
    locale: { register() { return () => {}; } },
    slots: {
      inject(name, cb) { cb(); },
      register(meta, Comp) { mountedSlots.push({ meta, Comp }); return () => {}; },
    },
  });
  assert.ok(mountedSlots.some((s) => s.meta.name === 'conversation.input.right' && s.meta.id === 'agy-pilot'));
  assert.ok(mountedSlots.some((s) => s.meta.name === 'conversation.composer.dock' && s.meta.id === 'agy-pilot-dock'));
  assert.ok(mountedSlots.some((s) => s.meta.name === 'conversation.view' && s.meta.id === 'agy-pilot-command'));
});

test('overview route recursively hydrates depth-2 grandchild descendantMeta via sessionQuery', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-desc-test-'));
  try {
    const { ctx, routes } = createMockCordisCtx();
    const mockProjections = {
      'root-1': {
        subagentCatalog: [{ id: 'w-t5', name: 'nextx-t5-api', label: 'T5 静态接口审计', createdAt: 1000 }],
      },
      'w-t5': {
        subagent: { mode: 'continuable', label: 'T5 静态接口审计' },
        subagentTiming: { settledMs: 420_000, lastTurnCompleted: true },
        subagentCatalog: [
          { id: 'gc-1', name: 't5-shard-auth', label: 'T5-1 鉴权分片', createdAt: 1100 },
          { id: 'gc-2', name: 't5-shard-bill', label: 'T5-2 计费分片', createdAt: 1200 },
        ],
      },
      'gc-1': {
        subagent: { mode: 'continuable', label: 'T5-1 鉴权分片' },
        subagentTiming: { settledMs: 88_000, lastTurnCompleted: true },
      },
      'gc-2': {
        subagent: { mode: 'continuable', label: 'T5-2 计费分片' },
        subagentTiming: { settledMs: 134_000, lastTurnCompleted: true },
      },
    };
    ctx.sessionQuery = {
      async observeSession(id) {
        return {
          projections: { values: mockProjections[id] || {} },
          dispose() {},
        };
      },
    };

    applyAgyPilot(ctx, { stateDir: path.join(tmpBase, 'state') });
    const res = await routes
      .get('/api/agy-pilot/overview')
      .fetch(new Request('http://localhost/api/agy-pilot/overview?sessionId=root-1'));
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.descendantMeta['w-t5'].depth, 1);
    assert.equal(data.descendantMeta['w-t5'].name, 'nextx-t5-api');
    assert.equal(data.descendantMeta['w-t5'].durationMs, 420_000);
    assert.equal(data.descendantMeta['gc-1'].depth, 2);
    assert.equal(data.descendantMeta['gc-1'].parentId, 'w-t5');
    assert.equal(data.descendantMeta['gc-1'].name, 't5-shard-auth');
    assert.equal(data.descendantMeta['gc-1'].label, 'T5-1 鉴权分片');
    assert.equal(data.descendantMeta['gc-1'].durationMs, 88_000);
    assert.equal(data.descendantMeta['gc-2'].order, 1);
    assert.equal(data.descendantMeta['gc-2'].durationMs, 134_000);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
