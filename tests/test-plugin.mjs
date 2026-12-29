import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { applyAgyPilot, MODE_PATH, MODELS_PATH, STATE_PATH, STEER_PATH, USAGE_PATH } from '../lib/host-core.mjs';

function createMockCordisCtx() {
  const tools = new Map();
  const commands = new Map();
  const routes = new Map();
  const sections = [];
  const contexts = [];
  const disposers = [];
  const guards = [];
  const listeners = new Map();

  const ctx = {
    effect(fn) {
      const d = fn();
      if (typeof d === 'function') disposers.push(d);
      return d;
    },
    inject(services, cb) {
      cb(ctx);
    },
    on(event, fn) {
      const arr = listeners.get(event) || [];
      arr.push(fn);
      listeners.set(event, arr);
      return () => {
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      };
    },
    tools: {
      register(def) {
        tools.set(def.name, def);
        return () => tools.delete(def.name);
      },
      guard(fn) {
        guards.push(fn);
        return () => {
          const idx = guards.indexOf(fn);
          if (idx >= 0) guards.splice(idx, 1);
        };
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

  return { ctx, tools, commands, routes, sections, contexts, disposers, guards, listeners };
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

    assert.equal(tools.size, 7);
    assert.ok(tools.has('agy_grill'));
    assert.ok(tools.has('agy_wave_checkpoint'));
    assert.ok(tools.has('agy_amend_plan'));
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

test('agy_audit hard state machine: blocks invalid phases, finalized/cap re-audits, empty verification_summary, and allows force_re_audit', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-gate-test-'));
  try {
    const workDir = path.join(tmpBase, 'plain');
    fs.mkdirSync(workDir);
    fs.writeFileSync(path.join(workDir, 'a.txt'), 'v1\n');

    let auditCalls = 0;
    let nextAuditVerdict = 'PASS';
    const mockRunner = {
      async runAgyPlan() {
        return {
          conversationId: 'conv-p1',
          wallDurationSeconds: 12.5,
          agyCumulativeDurationSeconds: 99.1,
          durationSource: 'wall',
          structuredOutput: {
            summary: 'plan',
            execution_mode: 'serial_steps',
            risk_level: 'low',
            needs_worktree: false,
            interface_contracts: [],
            tasks: [{ id: 'T1', title: 't', wave: 1, depends_on: [], role: 'dev', owned_files: ['a.txt'], read_only_files: [], instructions: 'edit', verify_cmd: '' }],
            global_verify_cmds: ['echo ok'],
            acceptance_criteria: ['a updated'],
            risks: [],
          },
        };
      },
      async runAgyAudit({ diffInfo, extraReadPaths, config }) {
        auditCalls += 1;
        assert.ok(Array.isArray(extraReadPaths) && extraReadPaths.length === 1);
        assert.equal(diffInfo.source, 'non_git_snapshot');
        return {
          conversationId: 'conv-a1',
          wallDurationSeconds: 5.2,
          agyCumulativeDurationSeconds: 88.8,
          durationSource: 'wall',
          observedReadFiles: [path.join(workDir, 'a.txt')],
          readonlyViolation: { detected: false, summary: '' },
          structuredOutput: {
            verdict: nextAuditVerdict,
            score: nextAuditVerdict === 'PASS' ? 95 : 60,
            summary: nextAuditVerdict === 'PASS' ? 'ok' : 'fix needed',
            acceptance_check: [{ criterion: 'a updated', met: nextAuditVerdict === 'PASS', evidence: 'checked' }],
            issues: nextAuditVerdict === 'PASS'
              ? []
              : [{ id: 'ISS-1', severity: 'major', file: 'a.txt', line_hint: 'L1', description: 'bad', fix_hint: 'fix', target_task_id: 'T1' }],
            next_action: nextAuditVerdict === 'PASS' ? 'deliver' : 'rework_targeted',
          },
        };
      },
    };

    const { ctx, tools } = createMockCordisCtx();
    applyAgyPilot(
      ctx,
      {
        stateDir: path.join(tmpBase, 'state'),
        maxReviewRounds: 2,
        defaultConfirmBeforeExecute: true,
      },
      { runner: mockRunner },
    );
    const fakeAgent = { session: { id: 's-gate', cwd: workDir } };

    // 1. Plan with confirmation required
    const planOut = await tools.get('agy_plan').execute(
      { task: 'non-git task', auto_confirm: false },
      { agent: fakeAgent },
    );
    assert.equal(planOut.phase, 'awaiting_confirmation');

    // 2. Audit while awaiting_confirmation is blocked even with force_re_audit=true
    await assert.rejects(
      () => tools.get('agy_audit').execute(
        { run_id: planOut.run_id, verification_summary: 'ran echo ok', force_re_audit: true },
        { agent: fakeAgent },
      ),
      (err) => err.code === 'AUDIT_PHASE_BLOCKED',
    );

    // 3. Empty verification_summary is rejected
    await assert.rejects(
      () => tools.get('agy_audit').execute(
        { run_id: planOut.run_id, verification_summary: '   ' },
        { agent: fakeAgent },
      ),
      (err) => err.code === 'VERIFICATION_SUMMARY_REQUIRED',
    );

    // 4. Approve captures non-Git baseline and transitions to executing
    const confirmOut = await tools.get('agy_confirm_plan').execute(
      { run_id: planOut.run_id, action: 'approve' },
      { agent: fakeAgent },
    );
    assert.equal(confirmOut.phase, 'executing');
    const baselinePath = path.join(tmpBase, 'state', 'snapshots', planOut.run_id, 'baseline.json');
    assert.ok(fs.existsSync(baselinePath));

    // Modifying non-git file should be detected by diffNonGitBaseline
    fs.writeFileSync(path.join(workDir, 'a.txt'), 'v2\n');

    // 5. R1 PASS -> phase passed
    nextAuditVerdict = 'PASS';
    const a1 = await tools.get('agy_audit').execute(
      { run_id: planOut.run_id, verification_summary: 'echo ok -> 0' },
      { agent: fakeAgent },
    );
    assert.equal(a1.phase, 'passed');
    assert.equal(a1.audit_round, 1);
    assert.equal(a1.forced, false);
    assert.equal(a1.wall_duration_seconds, 5.2);
    assert.deepEqual(a1.observed_read_files, [path.join(workDir, 'a.txt')]);
    assert.equal(auditCalls, 1);

    // 6. Re-auditing a passed run is blocked by default
    await assert.rejects(
      () => tools.get('agy_audit').execute(
        { run_id: planOut.run_id, verification_summary: 'echo ok -> 0' },
        { agent: fakeAgent },
      ),
      (err) => err.code === 'AUDIT_ALREADY_FINALIZED',
    );
    assert.equal(auditCalls, 1);

    // 7. force_re_audit=true overrides passed gate
    nextAuditVerdict = 'NEEDS_FIX';
    const a2 = await tools.get('agy_audit').execute(
      { run_id: planOut.run_id, verification_summary: 'echo ok -> 0', force_re_audit: true },
      { agent: fakeAgent },
    );
    assert.equal(a2.forced, true);
    assert.equal(a2.audit_round, 2);
    assert.equal(a2.phase, 'escalated');
    assert.equal(a2.escalated, true);
    assert.equal(auditCalls, 2);

    // 8. Reaching maxReviewRounds blocks R3 unless forced
    await assert.rejects(
      () => tools.get('agy_audit').execute(
        { run_id: planOut.run_id, verification_summary: 'echo ok -> 0' },
        { agent: fakeAgent },
      ),
      (err) => err.code === 'AUDIT_MAX_ROUNDS_REACHED',
    );
    assert.equal(auditCalls, 2);

    // 9. Cancelled run cannot be audited even with force_re_audit=true
    const plan2 = await tools.get('agy_plan').execute({ task: 'cancel test', auto_confirm: false }, { agent: fakeAgent });
    await tools.get('agy_confirm_plan').execute({ run_id: plan2.run_id, action: 'cancel' }, { agent: fakeAgent });
    await assert.rejects(
      () => tools.get('agy_audit').execute(
        { run_id: plan2.run_id, verification_summary: 'ok', force_re_audit: true },
        { agent: fakeAgent },
      ),
      (err) => err.code === 'AUDIT_PHASE_BLOCKED',
    );
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('agy_audit rollback preserves prevPhase and records lastError; abort classification covers CALLER_TIMEOUT, USER_ABORT, PLUGIN_UNLOAD', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-rollback-test-'));
  try {
    const workDir = path.join(tmpBase, 'plain');
    fs.mkdirSync(workDir);

    let auditMode = 'fail_caller_timeout';
    let capturedClassify = null;
    const mockRunner = {
      async runAgyPlan() {
        return {
          conversationId: 'conv-p',
          wallDurationSeconds: 1,
          agyCumulativeDurationSeconds: 1,
          durationSource: 'wall',
          structuredOutput: {
            summary: 'plan',
            execution_mode: 'serial_steps',
            risk_level: 'low',
            needs_worktree: false,
            interface_contracts: [],
            tasks: [{ id: 'T1', title: 't', wave: 1, depends_on: [], role: 'dev', owned_files: [], read_only_files: [], instructions: 'x', verify_cmd: '' }],
            global_verify_cmds: [],
            acceptance_criteria: [],
            risks: [],
          },
        };
      },
      async runAgyAudit({ classifyAbort }) {
        capturedClassify = classifyAbort;
        if (auditMode === 'fail_caller_timeout') {
          const err = new Error('outer timeout');
          err.code = 'CALLER_TIMEOUT';
          throw err;
        }
        if (auditMode === 'fail_user_abort') {
          const err = new Error('user aborted');
          err.code = 'USER_ABORT';
          throw err;
        }
        return {
          conversationId: 'conv-a',
          wallDurationSeconds: 1,
          agyCumulativeDurationSeconds: 1,
          durationSource: 'wall',
          structuredOutput: {
            verdict: 'NEEDS_FIX',
            score: 50,
            summary: 'need fix',
            acceptance_check: [],
            issues: [{ id: 'I1', severity: 'major', file: '', line_hint: '', description: 'd', fix_hint: '', target_task_id: '' }],
            next_action: 'rework_targeted',
          },
        };
      },
    };

    const { ctx, tools, disposers } = createMockCordisCtx();
    applyAgyPilot(
      ctx,
      { stateDir: path.join(tmpBase, 'state'), maxReviewRounds: 3 },
      { runner: mockRunner },
    );
    const fakeAgent = { session: { id: 's-rb', cwd: workDir } };

    const planOut = await tools.get('agy_plan').execute({ task: 'rb task', auto_confirm: true }, { agent: fakeAgent });
    assert.equal(planOut.phase, 'executing');

    // 1. Audit fails in executing -> rolls back to executing, auditRound stays 0, lastError saved
    await assert.rejects(
      () => tools.get('agy_audit').execute({ run_id: planOut.run_id, verification_summary: 'ok' }, { agent: fakeAgent }),
      (err) => err.code === 'CALLER_TIMEOUT',
    );
    const runFile = path.join(tmpBase, 'state', 'runs', `${planOut.run_id}.json`);
    const afterFail1 = JSON.parse(fs.readFileSync(runFile, 'utf8'));
    assert.equal(afterFail1.phase, 'executing');
    assert.equal(afterFail1.auditRound, 0);
    assert.equal(afterFail1.lastError.code, 'CALLER_TIMEOUT');
    assert.equal(afterFail1.lastError.stage, 'audit');

    // 2. Audit R1 NEEDS_FIX -> phase needs_fix, auditRound 1
    auditMode = 'needs_fix';
    const r1 = await tools.get('agy_audit').execute({ run_id: planOut.run_id, verification_summary: 'ok' }, { agent: fakeAgent });
    assert.equal(r1.phase, 'needs_fix');
    assert.equal(r1.audit_round, 1);

    // 3. Audit R2 fails with USER_ABORT -> rolls back to needs_fix (NOT executing), auditRound stays 1
    auditMode = 'fail_user_abort';
    await assert.rejects(
      () => tools.get('agy_audit').execute({ run_id: planOut.run_id, verification_summary: 'ok' }, { agent: fakeAgent }),
      (err) => err.code === 'USER_ABORT',
    );
    const afterFail2 = JSON.parse(fs.readFileSync(runFile, 'utf8'));
    assert.equal(afterFail2.phase, 'needs_fix');
    assert.equal(afterFail2.auditRound, 1);
    assert.equal(afterFail2.lastError.code, 'USER_ABORT');
    assert.equal(afterFail2.lastError.round, 2);

    // 4. Abort classification: CALLER_TIMEOUT, USER_ABORT, PLUGIN_UNLOAD
    assert.deepEqual(capturedClassify(new Error('run_code timed out')), { code: 'CALLER_TIMEOUT', detail: 'run_code timed out' });
    assert.equal(capturedClassify(Object.assign(new Error('t'), { name: 'TimeoutError' })).code, 'CALLER_TIMEOUT');
    assert.equal(capturedClassify(new Error('stop clicked')).code, 'USER_ABORT');
    for (const d of disposers) d();
    assert.equal(capturedClassify(new Error('anything')).code, 'PLUGIN_UNLOAD');
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('v0.8.0: R2+ incremental delta diff, truncation coverage gate, owned_files boundary check, and repoMap injection', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v080-e2e-'));
  try {
    const repoDir = path.join(tmpBase, 'repo');
    fs.mkdirSync(repoDir);
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 't@e.com'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'T'], { cwd: repoDir, stdio: 'ignore' });
    fs.writeFileSync(path.join(repoDir, 'owned.js'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(repoDir, 'other.js'), 'export const b = 1;\n');
    execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });

    let auditRoundIdx = 0;
    let planRepoMap = null;
    let grillRound1RepoMap = null;
    let grillRound2RepoMap = null;
    let capturedDelta = null;
    let capturedBoundary = null;

    const mockRunner = {
      async runAgyGrill({ round, repoMap }) {
        if (round === 1) {
          grillRound1RepoMap = repoMap;
          return {
            conversationId: 'conv-g1',
            wallDurationSeconds: 1,
            agyCumulativeDurationSeconds: 1,
            durationSource: 'wall',
            structuredOutput: {
              ready_to_plan: false,
              discovered_facts: [],
              next_question: { question: 'Q1?', rationale: 'r', options: ['(Recommended) A', 'B'], is_multi_select: false },
              remaining_estimate: 1,
              intent_brief: { goal: '', scope: '', non_goals: [], decisions: [], constraints: [], acceptance_hints: [] },
            },
          };
        }
        grillRound2RepoMap = repoMap;
        return {
          conversationId: 'conv-g1',
          wallDurationSeconds: 1,
          agyCumulativeDurationSeconds: 1,
          durationSource: 'wall',
          structuredOutput: {
            ready_to_plan: true,
            discovered_facts: [],
            next_question: { question: '', rationale: '', options: [], is_multi_select: false },
            remaining_estimate: 0,
            intent_brief: { goal: 'g', scope: 's', non_goals: [], decisions: [], constraints: [], acceptance_hints: [] },
          },
        };
      },
      async runAgyPlan({ repoMap }) {
        planRepoMap = repoMap;
        return {
          conversationId: 'conv-p1',
          wallDurationSeconds: 2,
          agyCumulativeDurationSeconds: 2,
          durationSource: 'wall',
          structuredOutput: {
            summary: 'v0.8 test plan',
            execution_mode: 'swarm_parallel',
            risk_level: 'low',
            needs_worktree: false,
            interface_contracts: [],
            tasks: [
              { id: 'T1', title: 'edit owned', wave: 1, depends_on: [], role: 'dev', owned_files: ['owned.js'], read_only_files: [], instructions: 'edit owned.js', verify_cmd: '' },
            ],
            global_verify_cmds: ['echo ok'],
            acceptance_criteria: ['works'],
            risks: [],
          },
        };
      },
      async runAgyAudit({ diffInfo, deltaDiffInfo, boundaryCheck }) {
        auditRoundIdx += 1;
        capturedDelta = deltaDiffInfo;
        capturedBoundary = boundaryCheck;
        if (auditRoundIdx === 1) {
          // R1: PASS without reading truncated P0 file -> host coverage gate should downgrade to NEEDS_FIX
          return {
            conversationId: 'conv-a1',
            wallDurationSeconds: 1,
            agyCumulativeDurationSeconds: 1,
            durationSource: 'wall',
            observedReadFiles: [],
            toolSteps: [],
            readonlyViolation: { detected: false, summary: '' },
            structuredOutput: {
              verdict: 'PASS',
              score: 95,
              summary: 'r1 draft',
              acceptance_check: [{ criterion: 'works', met: true, evidence: 'ok' }],
              issues: [],
              next_action: 'deliver',
            },
          };
        }
        // R2: reads owned.js via observedReadFiles -> PASS
        return {
          conversationId: 'conv-a1',
          wallDurationSeconds: 1,
          agyCumulativeDurationSeconds: 1,
          durationSource: 'wall',
          observedReadFiles: [path.join(repoDir, 'owned.js')],
          toolSteps: [],
          readonlyViolation: { detected: false, summary: '' },
          structuredOutput: {
            verdict: 'PASS',
            score: 96,
            summary: 'r2 verified',
            acceptance_check: [{ criterion: 'works', met: true, evidence: 'checked file' }],
            issues: [],
            next_action: 'deliver',
          },
        };
      },
    };

    const { ctx, tools } = createMockCordisCtx();
    applyAgyPilot(
      ctx,
      {
        stateDir: path.join(tmpBase, 'state'),
        maxReviewRounds: 3,
        maxDiffChars: 4000, // maxPerFileChars = 1500 -> large owned.js gets per_file_truncated
        strictCoverageGate: true,
        enableRepoMap: true,
      },
      { runner: mockRunner },
    );
    const fakeAgent = { session: { id: 's-v080', cwd: repoDir } };

    // 1. Grill round 1 gets repoMap; round 2 does not
    const g1 = await tools.get('agy_grill').execute({ task: 'do work' }, { agent: fakeAgent });
    assert.match(grillRound1RepoMap, /### Workspace Tree/);
    await tools.get('agy_grill').execute({ grill_id: g1.grill_id, answer: 'A' }, { agent: fakeAgent });
    assert.equal(grillRound2RepoMap, '');

    // 2. Plan resuming grill does NOT re-inject repoMap; standalone plan DOES
    const planOut = await tools.get('agy_plan').execute(
      { task: 'do work', grill_id: g1.grill_id, auto_confirm: true },
      { agent: fakeAgent },
    );
    assert.equal(planRepoMap, '');
    const standalonePlan = await tools.get('agy_plan').execute(
      { task: 'standalone', cwd: path.join(tmpBase, 'repo'), auto_confirm: false },
      { agent: { session: { id: 's-v080-2', cwd: repoDir } } },
    );
    assert.match(planRepoMap, /### Workspace Tree/);

    // Use planOut run; execute edits: large owned.js (>1500 chars) + out-of-bounds other.js
    const bigText = `export const a = 2;\n${'// padding line for truncation check\n'.repeat(60)}\n`;
    fs.writeFileSync(path.join(repoDir, 'owned.js'), bigText);
    fs.writeFileSync(path.join(repoDir, 'other.js'), 'export const b = 2; // out of bounds\n');

    // 3. R1: full diff only, host coverage gate downgrades PASS -> NEEDS_FIX due to truncated owned.js unread
    const a1 = await tools.get('agy_audit').execute(
      { run_id: planOut.run_id, verification_summary: 'echo ok -> 0' },
      { agent: fakeAgent },
    );
    assert.equal(a1.delta_included, false);
    assert.equal(a1.phase, 'needs_fix');
    assert.equal(a1.verdict, 'NEEDS_FIX');
    assert.ok(a1.audit.issues.some((i) => i.id === 'COV-1'));
    assert.equal(a1.coverage_audit.applicable, true);
    assert.equal(a1.coverage_audit.complete, false);
    assert.equal(a1.boundary_check.applicable, true);
    assert.deepEqual(a1.boundary_check.outOfBoundsFiles, ['other.js']);
    assert.match(a1.markdown, /文件边界越界核查/);
    assert.match(a1.markdown, /P0 截断文件覆盖核查/);

    // 4. R2: edit owned.js again -> delta diff computed from R1 tree -> R2 tree
    fs.writeFileSync(path.join(repoDir, 'owned.js'), `${bigText}export const fixed = true; // R2_ONLY_FIX\n`);
    const a2 = await tools.get('agy_audit').execute(
      { run_id: planOut.run_id, verification_summary: 'echo ok -> 0' },
      { agent: fakeAgent },
    );
    assert.equal(a2.delta_included, true);
    assert.ok(capturedDelta && capturedDelta.status === 'ok');
    assert.equal(capturedDelta.source, 'git_tree_delta');
    assert.match(capturedDelta.diffText, /R2_ONLY_FIX/);
    assert.equal(a2.verdict, 'PASS');
    assert.equal(a2.phase, 'passed');
    assert.equal(a2.coverage_audit.complete, true);
    assert.ok(capturedBoundary && capturedBoundary.outOfBoundsFiles.includes('other.js'));
    assert.ok(standalonePlan.run_id);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('v0.9.0 lifecycle: computeProfile, auto-supersede, subproject git init, wave checkpoint pause/resume, preview/reserved rollback, amend -> audit, and cross-session continue_from_run_id', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v090-test-'));
  try {
    const parentDir = path.join(tmpBase, 'mixed-non-git');
    fs.mkdirSync(parentDir, { recursive: true });
    let capturedPlanOpts = [];
    let capturedAuditRun = null;

    const mockRunner = {
      async checkAgyHealth() {
        return { ok: true, agyBin: '/fake/agy', statusText: 'ok' };
      },
      async fetchAgyUsage() {
        return { ok: true, fetchedAt: new Date().toISOString(), groups: [], description: '', error: null };
      },
      async fetchAgyModels() {
        return { ok: true, fetchedAt: new Date().toISOString(), families: [], flatModels: [], error: null };
      },
      async runAgyPlan(opts) {
        capturedPlanOpts.push(opts);
        return {
          conversationId: `conv-p-${capturedPlanOpts.length}`,
          wallDurationSeconds: 1.2,
          agyCumulativeDurationSeconds: 1.2,
          durationSource: 'wall',
          structuredOutput: {
            summary: '新建子项目并设停靠点',
            execution_mode: 'swarm_parallel',
            risk_level: 'medium',
            needs_worktree: false,
            project_init_dir: capturedPlanOpts.length <= 2 ? 'math-island' : '',
            milestone_stop_after_wave: 1,
            interface_contracts: ['IC: core exports render()'],
            tasks: [
              { id: 'T1', title: 'core', wave: 1, depends_on: [], role: 'core-dev', owned_files: ['src/core.js'], read_only_files: [], instructions: 'build core', verify_cmd: '' },
              { id: 'T2', title: 'extra wave2', wave: 2, depends_on: ['T1'], role: 'ui-dev', owned_files: ['src/ui.js'], read_only_files: [], instructions: 'build ui', verify_cmd: '' },
            ],
            global_verify_cmds: ['echo full-check'],
            acceptance_criteria: ['full-criteria-orig'],
            risks: [],
          },
        };
      },
      async runAgyAudit({ run }) {
        capturedAuditRun = run;
        return {
          conversationId: 'conv-audit-v090',
          wallDurationSeconds: 1.0,
          agyCumulativeDurationSeconds: 1.0,
          durationSource: 'wall',
          observedReadFiles: [],
          toolSteps: [],
          readonlyViolation: { detected: false, summary: '' },
          structuredOutput: {
            verdict: 'PASS',
            score: 94,
            summary: 'mvp ok',
            acceptance_check: [{ criterion: 'mvp-only', met: true, evidence: 'verified' }],
            issues: [],
            next_action: 'deliver',
          },
        };
      },
    };

    const { ctx, tools, commands, routes } = createMockCordisCtx();
    applyAgyPilot(
      ctx,
      {
        stateDir: path.join(tmpBase, 'state'),
        maxReviewRounds: 2,
        enableRepoMap: false,
        modelConstraints: [{ pattern: 'Qwen*', maxConcurrency: 1, allowGrandchildren: false }],
      },
      { runner: mockRunner },
    );

    // 1. POST /api/agy-pilot/models updates computeProfile & /agy-pilot profile command works
    const pPost = await (
      await routes.get(MODELS_PATH).fetch(
        new Request('http://localhost/api/agy-pilot/models', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ computeProfile: 'local_abundant' }),
        }),
      )
    ).json();
    assert.equal(pPost.ok, true);
    assert.equal(pPost.computeProfile, 'local_abundant');

    const slashRes = await commands.get('agy-pilot').handler({ rawInput: 'profile balanced', agent: { session: { id: 's-v090' } } });
    assert.equal(slashRes.kind, 'success');
    assert.match(slashRes.text, /balanced/);

    const agent1 = { session: { id: 's-v090', cwd: parentDir } };

    // 2. Plan #1 left awaiting_confirmation, then Plan #2 auto-supersedes Plan #1
    const plan1 = await tools.get('agy_plan').execute({ task: 'first draft', auto_confirm: false }, { agent: agent1 });
    assert.equal(plan1.phase, 'awaiting_confirmation');
    const plan2 = await tools.get('agy_plan').execute(
      { task: 'second draft', compute_profile: 'local_abundant', auto_confirm: false },
      { agent: agent1 },
    );
    assert.deepEqual(plan2.superseded_run_ids, [plan1.run_id]);
    assert.equal(capturedPlanOpts[1].computeProfile, 'local_abundant');

    // Audit blocked on superseded run
    await assert.rejects(
      () => tools.get('agy_audit').execute({ run_id: plan1.run_id, verification_summary: 'x' }, { agent: agent1 }),
      (err) => err.code === 'AUDIT_PHASE_BLOCKED',
    );

    // 3. Approve plan2 -> safely initializes git ONLY inside math-island/ (parentDir stays non-git)
    const approved = await tools.get('agy_confirm_plan').execute(
      { run_id: plan2.run_id, action: 'approve' },
      { agent: agent1 },
    );
    assert.equal(approved.phase, 'executing');
    assert.equal(approved.subproject_git?.initialized, true);
    const subRoot = approved.subproject_git.repoRoot;
    assert.equal(fs.existsSync(path.join(parentDir, '.git')), false);
    assert.equal(fs.existsSync(path.join(subRoot, '.git')), true);
    assert.equal(fs.existsSync(path.join(subRoot, '.gitignore')), true);

    // Simulate Wave 1 work + stray sensitive .env
    fs.mkdirSync(path.join(subRoot, 'src'), { recursive: true });
    fs.writeFileSync(path.join(subRoot, 'src', 'core.js'), 'export const render = () => 1;\n');
    fs.writeFileSync(path.join(subRoot, '.env'), 'FAKE_SECRET=123\n');

    // 4. agy_wave_checkpoint(wave=1) commits non-sensitive file & pauses at milestone_stop_after_wave=1
    // Also force-stage .env to verify commitWaveCheckpoint unstages sensitive files
    execFileSync('git', ['add', '-f', '.env'], { cwd: subRoot, stdio: 'ignore' });
    const cp1 = await tools.get('agy_wave_checkpoint').execute(
      { run_id: plan2.run_id, wave: 1, completed_task_ids: ['T1'], wave_summary: 'core ready' },
      { agent: agent1 },
    );
    assert.equal(cp1.milestone_pause, true);
    assert.equal(cp1.phase, 'checkpoint_paused');
    assert.equal(cp1.checkpoint.committed, true);
    assert.ok(cp1.checkpoint.skippedSensitiveFiles.includes('.env'));

    // Read-only preview_rollback works; destructive rollback is rejected with ROLLBACK_RESERVED_V091
    const prevRb = await tools.get('agy_wave_checkpoint').execute(
      { run_id: plan2.run_id, wave: 1, action: 'preview_rollback' },
      { agent: agent1 },
    );
    assert.equal(prevRb.action, 'preview_rollback');
    await assert.rejects(
      () => tools.get('agy_wave_checkpoint').execute({ run_id: plan2.run_id, wave: 1, action: 'rollback' }, { agent: agent1 }),
      (err) => err.code === 'ROLLBACK_RESERVED_V091',
    );

    // 5. Resume from checkpoint_paused works
    const resumed = await tools.get('agy_confirm_plan').execute(
      { run_id: plan2.run_id, action: 'resume', user_notes: 'continue to MVP check' },
      { agent: agent1 },
    );
    assert.equal(resumed.phase, 'executing');

    // Record wave 1 again (already resumed -> must NOT re-pause)
    const cp1Again = await tools.get('agy_wave_checkpoint').execute(
      { run_id: plan2.run_id, wave: 1, completed_task_ids: ['T1'], wave_summary: 'recheck' },
      { agent: agent1 },
    );
    assert.equal(cp1Again.milestone_pause, false);

    // 6. Amend plan mid-flight (drop T2 & replace acceptance criteria) -> audit sees amended contract
    const amendRes = await tools.get('agy_amend_plan').execute(
      {
        run_id: plan2.run_id,
        reason: 'Stop after Wave 1 MVP',
        drop_task_ids: ['T2'],
        acceptance_criteria: ['mvp-only'],
        global_verify_cmds: ['echo mvp'],
      },
      { agent: agent1 },
    );
    assert.equal(amendRes.revision, 1);
    assert.deepEqual(amendRes.skipped_task_ids, ['T2']);

    const auditOut = await tools.get('agy_audit').execute(
      { run_id: plan2.run_id, verification_summary: 'echo mvp -> 0' },
      { agent: agent1 },
    );
    assert.equal(auditOut.verdict, 'PASS');
    assert.deepEqual(capturedAuditRun.skippedTaskIds, ['T2']);
    assert.equal(capturedAuditRun.amendments.length, 1);

    // 7. Cross-session continuation inherits prior handoffSummary & subproject dir
    const agent2 = { session: { id: 's-v090-clean', cwd: tmpBase } };
    const plan3 = await tools.get('agy_plan').execute(
      { task: 'milestone 2 polish', continue_from_run_id: plan2.run_id, auto_confirm: false },
      { agent: agent2 },
    );
    assert.equal(plan3.continued_from_run_id, plan2.run_id);
    assert.equal(capturedPlanOpts[2].cwd, subRoot);
    assert.equal(capturedPlanOpts[2].priorHandoff?.runId, plan2.run_id);
    assert.deepEqual(capturedPlanOpts[2].priorHandoff?.completedWaves, [1]);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('client.js 3-pass matchWorkersToPlannedTasks binds T<n>, unique role slug, and token overlap without dumping into unmatchedWorkers', () => {
  const clientCode = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  const extract = (name) => {
    const start = clientCode.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `missing ${name}`);
    let i = clientCode.indexOf('{', start);
    let depth = 0;
    for (; i < clientCode.length; i++) {
      if (clientCode[i] === '{') depth += 1;
      else if (clientCode[i] === '}') {
        depth -= 1;
        if (depth === 0) return clientCode.slice(start, i + 1);
      }
    }
    throw new Error(`unclosed function ${name}`);
  };
  const snippet = [
    extract('extractTaskTag'),
    extract('normSlug'),
    extract('tokenizeForMatch'),
    extract('matchWorkersToPlannedTasks'),
    '({ matchWorkersToPlannedTasks })',
  ].join('\n');
  const { matchWorkersToPlannedTasks } = vm.runInNewContext(snippet);

  const tasks = [
    { id: 'T1', role: 'art-director', title: '3D 美术规范', owned_files: ['docs/ART_BIBLE.md'] },
    { id: 'T3', role: 'pedagogy-engine', title: '人教版数学图谱', owned_files: ['src/pedagogy/graph.ts'] },
    { id: 'T4', role: 'gameplay-math', title: '核心答题机关', owned_files: ['src/gameplay/math.ts'] },
    { id: 'T5', role: 'dev', title: '通用开发A', owned_files: ['src/a.ts'] },
    { id: 'T6', role: 'dev', title: '通用开发B', owned_files: ['src/b.ts'] },
  ];
  const workers = [
    { id: 'w1', title: 'T1 art bible' },
    { id: 'w3', title: 'pedagogy-engine' },
    { id: 'w4', title: 'math engine' },
    { id: 'w5', title: 'dev' },
  ];
  const catNames = new Map([
    ['w1', 'T1-art'],
    ['w3', 'pedagogy-engine'],
    ['w4', 'gameplay-math-worker'],
    ['w5', 'dev'],
  ]);
  const catLabels = new Map([
    ['w1', 'T1 3D 美术规范'],
    ['w3', '人教版数学'],
    ['w4', 'gameplay math engine'],
    ['w5', 'generic dev'],
  ]);
  const { workerByTag, unmatchedWorkers } = matchWorkersToPlannedTasks(tasks, workers, catNames, catLabels);
  assert.equal(workerByTag.get('T1')?.id, 'w1');
  assert.equal(workerByTag.get('T3')?.id, 'w3');
  assert.equal(workerByTag.get('T4')?.id, 'w4');
  // Ambiguous generic role "dev" matches two tasks -> must NOT misbind, stays unmatched
  assert.deepEqual(Array.from(unmatchedWorkers, (w) => w.id), ['w5']);
});

test('v0.9.1 event-driven checkpoint review (ai_review=true) -> STEER/HALT pause, POST /api/agy-pilot/steer send/steer/dismiss/409/cap', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v091-cp-test-'));
  try {
    const workDir = path.join(tmpBase, 'work');
    const refDir = path.join(tmpBase, 'refs');
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(refDir, { recursive: true });
    fs.writeFileSync(path.join(workDir, 'shot-1.png'), 'FAKEPNGDATA');
    fs.writeFileSync(path.join(workDir, '.env'), 'FAKE_SECRET=1\n');
    fs.writeFileSync(path.join(refDir, 'frame_6.png'), 'FAKEREFDATA');

    let reviewCallCount = 0;
    const capturedReviewArgs = [];
    const mockRunner = {
      async checkAgyHealth() {
        return { ok: true, agyBin: '/fake/agy', statusText: 'ok' };
      },
      async fetchAgyUsage() {
        return { ok: true, fetchedAt: new Date().toISOString(), groups: [], description: '', error: null };
      },
      async fetchAgyModels() {
        return { ok: true, fetchedAt: new Date().toISOString(), families: [], flatModels: [], error: null };
      },
      async runAgyPlan() {
        return {
          conversationId: 'conv-plan-cp',
          wallDurationSeconds: 1,
          agyCumulativeDurationSeconds: 1,
          durationSource: 'wall',
          structuredOutput: {
            summary: '3-wave game',
            execution_mode: 'swarm_parallel',
            risk_level: 'medium',
            needs_worktree: false,
            interface_contracts: ['IC: hero 3D'],
            tasks: [
              { id: 'T1', title: 'w1', wave: 1, depends_on: [], role: 'dev', owned_files: ['a.js'], read_only_files: [], instructions: 'a', verify_cmd: '' },
              { id: 'T2', title: 'w2', wave: 2, depends_on: ['T1'], role: 'dev', owned_files: ['b.js'], read_only_files: [], instructions: 'b', verify_cmd: '' },
              { id: 'T3', title: 'w3', wave: 3, depends_on: ['T2'], role: 'dev', owned_files: ['c.js'], read_only_files: [], instructions: 'c', verify_cmd: '' },
              { id: 'T4', title: 'w4', wave: 4, depends_on: ['T3'], role: 'dev', owned_files: ['d.js'], read_only_files: [], instructions: 'd', verify_cmd: '' },
            ],
            global_verify_cmds: ['echo orig'],
            acceptance_criteria: ['orig-ac'],
            risks: [],
          },
        };
      },
      async runAgyCheckpointReview(args) {
        reviewCallCount += 1;
        capturedReviewArgs.push(args);
        if (reviewCallCount === 1) {
          return {
            conversationId: 'conv-cp-1',
            wallDurationSeconds: 2,
            agyCumulativeDurationSeconds: 2,
            durationSource: 'wall',
            observedReadFiles: args.artifactPaths,
            toolSteps: [],
            readonlyViolation: { detected: false, summary: '' },
            structuredOutput: {
              verdict: 'STEER',
              confidence: 91,
              diagnosis: '标题页盖了奶白遮罩且使用了 2D SVG 贴纸',
              findings: [{ severity: 'blocker', category: 'visual', target: 'TitleScreen.tsx', detail: '去掉遮罩和 2D 贴纸' }],
              steer_prompt: '【纠偏】立即移除 TitleScreen 奶白遮罩，改用 3D 角色，并裁撤多余专家评审。',
              suggested_amendment: {
                reason: 'MVP 停靠收敛',
                drop_task_ids: ['T2'],
                acceptance_criteria: ['mvp-3d-title'],
                milestone_stop_after_wave: 3,
                notes: 'skip T2',
              },
            },
          };
        }
        if (reviewCallCount === 2) {
          return {
            conversationId: 'conv-cp-2',
            wallDurationSeconds: 1.5,
            agyCumulativeDurationSeconds: 1.5,
            durationSource: 'wall',
            observedReadFiles: args.artifactPaths,
            toolSteps: [],
            readonlyViolation: { detected: false, summary: '' },
            structuredOutput: {
              verdict: 'CONTINUE',
              confidence: 94,
              diagnosis: '视觉与进度正常',
              findings: [],
              steer_prompt: '',
              suggested_amendment: { reason: '', drop_task_ids: [], acceptance_criteria: [], milestone_stop_after_wave: 0, notes: '' },
            },
          };
        }
        return {
          conversationId: 'conv-cp-3',
          wallDurationSeconds: 1.2,
          agyCumulativeDurationSeconds: 1.2,
          durationSource: 'wall',
          observedReadFiles: [],
          toolSteps: [],
          readonlyViolation: { detected: false, summary: '' },
          structuredOutput: {
            verdict: 'HALT',
            confidence: 99,
            diagnosis: '连续 500 熔断',
            findings: [{ severity: 'blocker', category: 'runtime', target: 'Qwen4', detail: 'HTTP 500 x2' }],
            steer_prompt: '立即暂停 Qwen4 并切换 Epic / 汇报人工。',
            suggested_amendment: { reason: '', drop_task_ids: [], acceptance_criteria: [], milestone_stop_after_wave: 0, notes: '' },
          },
        };
      },
    };

    const { ctx, tools, routes } = createMockCordisCtx();
    const delivered = { followup: [], steer: [] };
    let liveAgentPresent = true;
    ctx.agents = {
      get(sid) {
        if (!liveAgentPresent) return undefined;
        return {
          followup(msg) { delivered.followup.push({ sid, msg }); },
          steer(msg) { delivered.steer.push({ sid, msg }); },
        };
      },
    };

    applyAgyPilot(
      ctx,
      {
        stateDir: path.join(tmpBase, 'state'),
        maxCheckpointReviews: 3,
        enableRepoMap: false,
      },
      { runner: mockRunner },
    );
    assert.ok(routes.has(STEER_PATH));

    const agent = { session: { id: 'sess-cp-1', cwd: workDir } };
    const planOut = await tools.get('agy_plan').execute({ task: 'build 3d game', auto_confirm: true }, { agent });
    assert.equal(planOut.phase, 'executing');

    // 1. Wave 1 ai_review=true -> STEER -> pauses in checkpoint_paused + pending_steer persisted
    const cp1 = await tools.get('agy_wave_checkpoint').execute(
      {
        run_id: planOut.run_id,
        wave: 1,
        ai_review: true,
        trigger: 'milestone_artifacts',
        artifact_paths: ['shot-1.png', '.env', '../outside.png'],
        reference_paths: [path.join(refDir, 'frame_6.png')],
        wave_summary: 'first title shot',
      },
      { agent },
    );
    assert.equal(cp1.ai_review, true);
    assert.equal(cp1.phase, 'checkpoint_paused');
    assert.equal(cp1.milestone_pause, true);
    assert.equal(cp1.pending_steer?.verdict, 'STEER');
    assert.equal(cp1.pending_steer?.status, 'pending');
    // Sanitized artifact paths excluded .env & traversal, passed valid PNG + ref PNG
    assert.equal(capturedReviewArgs[0].artifactPaths.length, 1);
    assert.ok(capturedReviewArgs[0].artifactPaths[0].endsWith('shot-1.png'));
    assert.equal(capturedReviewArgs[0].referencePaths.length, 1);
    assert.equal(capturedReviewArgs[0].extraReadPaths.length, 1);

    // 2a. Cross-session runId ownership guard -> 409 RUN_SESSION_MISMATCH
    const mismatchRes = await routes.get(STEER_PATH).fetch(
      new Request('http://localhost/api/agy-pilot/steer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'other-session', runId: planOut.run_id, steerId: cp1.pending_steer.id, action: 'send', message: 'go' }),
      }),
    );
    assert.equal(mismatchRes.status, 409);
    const mismatchJson = await mismatchRes.json();
    assert.equal(mismatchJson.code, 'RUN_SESSION_MISMATCH');

    // 2b. Test 409 AGENT_NOT_ACTIVE when session inactive
    liveAgentPresent = false;
    const inactiveRes = await routes.get(STEER_PATH).fetch(
      new Request('http://localhost/api/agy-pilot/steer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-cp-1', runId: planOut.run_id, steerId: cp1.pending_steer.id, action: 'send', message: 'go' }),
      }),
    );
    assert.equal(inactiveRes.status, 409);
    const inactiveJson = await inactiveRes.json();
    assert.equal(inactiveJson.code, 'AGENT_NOT_ACTIVE');
    assert.match(inactiveJson.copyText, /go/);

    // 2c. Test synchronous delivery throw -> 409 AGENT_DELIVERY_FAILED and pendingSteer stays pending
    liveAgentPresent = true;
    const origFollowup = ctx.agents.get.bind(ctx.agents);
    ctx.agents.get = (sid) => ({
      followup() { throw new Error('disposed during delivery'); },
      steer() { throw new Error('disposed during delivery'); },
    });
    const failedRes = await routes.get(STEER_PATH).fetch(
      new Request('http://localhost/api/agy-pilot/steer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-cp-1', runId: planOut.run_id, steerId: cp1.pending_steer.id, action: 'send', message: 'should fail' }),
      }),
    );
    assert.equal(failedRes.status, 409);
    const failedJson = await failedRes.json();
    assert.equal(failedJson.code, 'AGENT_DELIVERY_FAILED');
    assert.match(failedJson.copyText, /should fail/);
    ctx.agents.get = origFollowup;
    const stateAfterFail = await (
      await routes.get(STATE_PATH).fetch(new Request('http://localhost/api/agy-pilot/state?sessionId=sess-cp-1'))
    ).json();
    assert.equal(stateAfterFail.activeRun?.pendingSteer?.status, 'pending');
    assert.equal(stateAfterFail.activeRun?.phase, 'checkpoint_paused');

    // 3. Test POST /api/agy-pilot/steer send with delivery='steer' + applyAmendment=true
    liveAgentPresent = true;
    const sendRes = await routes.get(STEER_PATH).fetch(
      new Request('http://localhost/api/agy-pilot/steer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'sess-cp-1',
          runId: planOut.run_id,
          steerId: cp1.pending_steer.id,
          action: 'send',
          delivery: 'steer',
          applyAmendment: true,
          message: '请立即按修订合同推进',
        }),
      }),
    );
    assert.equal(sendRes.status, 200);
    const sendJson = await sendRes.json();
    assert.equal(sendJson.ok, true);
    assert.equal(sendJson.delivery, 'steer');
    assert.equal(sendJson.amendmentApplied, true);
    assert.equal(sendJson.phase, 'executing');
    assert.equal(delivered.steer.length, 1);
    assert.equal(delivered.followup.length, 0);
    assert.equal(delivered.steer[0].msg.content[0].text, '请立即按修订合同推进');
    assert.deepEqual(sendJson.overview.run.skippedTaskIds, ['T2']);
    assert.equal(sendJson.overview.run.amendments.length, 1);

    // 4. Wave 2 ai_review=true -> CONTINUE -> stays executing, no pending_steer
    const cp2 = await tools.get('agy_wave_checkpoint').execute(
      { run_id: planOut.run_id, wave: 2, ai_review: true, trigger: 'milestone_artifacts' },
      { agent },
    );
    assert.equal(cp2.phase, 'executing');
    assert.equal(cp2.milestone_pause, false);
    assert.equal(cp2.pending_steer, undefined);

    // 5. Wave 3 ai_review=true -> HALT -> checkpoint_paused + pending_steer, then dismiss via steer route
    const cp3 = await tools.get('agy_wave_checkpoint').execute(
      { run_id: planOut.run_id, wave: 3, ai_review: true, trigger: 'repeated_errors', error_context: 'Qwen HTTP 500 x2' },
      { agent },
    );
    assert.equal(cp3.phase, 'checkpoint_paused');
    assert.equal(cp3.pending_steer?.verdict, 'HALT');

    const dismissRes = await routes.get(STEER_PATH).fetch(
      new Request('http://localhost/api/agy-pilot/steer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-cp-1', runId: planOut.run_id, steerId: cp3.pending_steer.id, action: 'dismiss' }),
      }),
    );
    assert.equal(dismissRes.status, 200);
    const dismissJson = await dismissRes.json();
    assert.equal(dismissJson.ok, true);
    assert.equal(dismissJson.phase, 'executing');
    assert.equal(dismissJson.overview.run.pendingSteer.status, 'dismissed');

    // 6. 4th ai_review exceeds maxCheckpointReviews=3 -> CHECKPOINT_REVIEW_CAP_REACHED (and saves local wave 4 checkpoint first)
    await assert.rejects(
      () => tools.get('agy_wave_checkpoint').execute({ run_id: planOut.run_id, wave: 4, ai_review: true }, { agent }),
      (err) => err.code === 'CHECKPOINT_REVIEW_CAP_REACHED',
    );
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('v0.9.2 D0 lead write hard-guard (ctx.tools.guard) & zero-overhead post-execute read-streak brake', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v092-lead-test-'));
  try {
    const workDir = path.join(tmpBase, 'repo');
    fs.mkdirSync(workDir, { recursive: true });
    const mockRunner = {
      async checkAgyHealth() { return { ok: true, agyBin: '/fake/agy', statusText: 'ok' }; },
      async fetchAgyUsage() { return { ok: true, fetchedAt: new Date().toISOString(), groups: [], description: '', error: null }; },
      async fetchAgyModels() { return { ok: true, fetchedAt: new Date().toISOString(), families: [], flatModels: [], error: null }; },
      async runAgyPlan() {
        return {
          conversationId: 'conv-plan-v092',
          wallDurationSeconds: 1,
          agyCumulativeDurationSeconds: 1,
          durationSource: 'wall',
          structuredOutput: {
            summary: 'Swarm build',
            execution_mode: 'swarm_parallel',
            risk_level: 'medium',
            needs_worktree: false,
            interface_contracts: ['IC'],
            tasks: [
              { id: 'T1', title: 'core', wave: 1, depends_on: [], role: 'dev', owned_files: ['src/core.ts'], read_only_files: [], instructions: 'a', verify_cmd: '' },
            ],
            global_verify_cmds: ['echo ok'],
            acceptance_criteria: ['ok'],
            risks: [],
          },
        };
      },
    };

    const { ctx, tools, routes, guards, listeners } = createMockCordisCtx();
    applyAgyPilot(
      ctx,
      { stateDir: path.join(tmpBase, 'state'), enableRepoMap: false },
      { runner: mockRunner },
    );
    assert.equal(guards.length, 1);
    const postHook = (listeners.get('tools/post-execute') || [])[0];
    assert.equal(typeof postHook, 'function');

    const leadAgent = { session: { id: 'sess-lead-v092', cwd: workDir, header: { id: 'sess-lead-v092', origin: 'user', delegationDepth: 0 } }, options: {} };
    const subAgent = { session: { id: 'sess-sub-v092', cwd: workDir, header: { id: 'sess-sub-v092', parentSession: 'sess-lead-v092', origin: 'subagent', delegationDepth: 1 } }, options: { subagentDepth: 1 } };
    const planOut = await tools.get('agy_plan').execute({ task: 'build swarm app', auto_confirm: true }, { agent: leadAgent });
    assert.equal(planOut.phase, 'executing');

    // 1. D0 lead write to worker-owned source -> hard denied by ctx.tools.guard
    const denyWrite = guards[0]({
      name: 'write',
      arguments: { file_path: path.join(workDir, 'src/core.ts'), content: 'direct edit' },
      agent: leadAgent,
    });
    assert.ok(denyWrite && typeof denyWrite === 'object');
    assert.equal(denyWrite.info.code, 'LEAD_WRITE_BLOCKED');
    assert.match(denyWrite.reason, /D0 主控禁写源码/);

    // 2. Nested PTC sub-call (parent token present) still hits the same guard -> denied
    const denyPtc = guards[0]({
      name: 'apply_patch',
      arguments: { input: '*** Begin Patch\n*** Update File: src/core.ts\n@@\n-a\n+b\n*** End Patch' },
      agent: leadAgent,
      parent: { token: Symbol('outer') },
    });
    assert.ok(denyPtc && denyPtc.info.code === 'LEAD_WRITE_BLOCKED');

    // 3. D1 subagent write -> allowed (undefined)
    assert.equal(
      guards[0]({ name: 'write', arguments: { file_path: 'src/core.ts', content: 'worker edit' }, agent: subAgent }),
      undefined,
    );

    // 4. D0 allowed docs write -> allowed (undefined)
    assert.equal(
      guards[0]({ name: 'write', arguments: { file_path: 'docs/BRIEF.md', content: 'notes' }, agent: leadAgent }),
      undefined,
    );

    // 5. Healthy post-execute turns inject 0 additionalContexts
    for (let i = 0; i < 2; i++) {
      const d = await postHook(
        { name: 'read', arguments: { file_path: 'src/core.ts' }, agent: leadAgent },
        { isError: false, content: [] },
        async () => ({ kind: 'accept' }),
      );
      assert.equal(d.kind, 'accept');
      assert.equal(d.additionalContexts, undefined);
    }
    // 3rd consecutive D0 source read -> injects early-brake message
    const d3 = await postHook(
      { name: 'read', arguments: { file_path: 'src/core.ts' }, agent: leadAgent },
      { isError: false, content: [] },
      async () => ({ kind: 'accept' }),
    );
    assert.equal(d3.kind, 'accept');
    assert.equal(d3.additionalContexts?.length, 1);
    assert.match(d3.additionalContexts[0].content[0].text, /连续直读 3 份业务源码/);
    // D1 subagent reads never inject
    const dSub = await postHook(
      { name: 'read', arguments: { file_path: 'src/core.ts' }, agent: subAgent },
      { isError: false, content: [] },
      async () => ({ kind: 'accept' }),
    );
    assert.equal(dSub.additionalContexts, undefined);

    // 6. STATE_PATH exposes leadWriteGuard & leadReadStreakThreshold
    const st = await (await routes.get(STATE_PATH).fetch(new Request('http://localhost/api/agy-pilot/state?sessionId=sess-lead-v092'))).json();
    assert.equal(st.config.leadWriteGuard, 'block');
    assert.equal(st.config.leadReadStreakThreshold, 3);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('v0.9.2 AGY icon uses official Antigravity logo across icon.svg and client.js UI', () => {
  const iconPath = new URL('../icon.svg', import.meta.url);
  const iconBuf = fs.readFileSync(iconPath);
  assert.ok(iconBuf.length > 0 && iconBuf.length < 256 * 1024, `icon.svg size out of bounds: ${iconBuf.length}`);
  const iconText = iconBuf.toString('utf8');
  assert.ok(iconText.startsWith('<svg'), 'icon.svg must start with <svg');
  assert.match(iconText, /viewBox="0 0 96 96"/);
  assert.match(iconText, /M85\.973 89\.344/);
  assert.equal(iconText.includes('<polygon'), false, 'old compass polygon should be removed');

  const clientText = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  assert.match(clientText, /function AgyLogoIcon\(/);
  assert.match(clientText, /AGY_ARCH_PATH/);
  assert.match(clientText, /\x27aria-hidden\x27: \x27true\x27/);
  assert.equal(clientText.includes('🧭 AGY 领航全景'), false, 'compass emoji in AGY titles should be replaced by AgyLogoIcon');
  assert.match(clientText, /🧭 建议纠偏 STEER/);
});

test('v0.9.3 end-to-end: clean wave commits, prev..HEAD OOB union, host auto first-visual review, Chinese worktree slug, and live HEAD handoffSummary', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v093-e2e-'));
  try {
    const repoDir = path.join(tmpBase, '示例项目App');
    const wtBase = path.join(tmpBase, 'worktrees');
    fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, stdio: 'ignore' });
    fs.writeFileSync(path.join(repoDir, 'src/core.ts'), 'export const v = 0;\n');
    execFileSync('git', ['add', 'src/core.ts'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });

    const reviewCalls = [];
    const planCalls = [];
    const mockRunner = {
      async checkAgyHealth() { return { ok: true, statusText: 'ok' }; },
      async fetchAgyUsage() { return { ok: true, groups: [] }; },
      async fetchAgyModels() { return { ok: true, models: [] }; },
      async runAgyPlan(opts) {
        planCalls.push(opts);
        return {
          conversationId: `plan-${planCalls.length}`,
          wallDurationSeconds: 1.5,
          readTelemetry: { uniqueReadCount: 4, totalReadCalls: 4, duplicateReadFiles: [] },
          structuredOutput: {
            summary: 'Rig 动效与视觉体检',
            execution_mode: 'swarm_parallel',
            risk_level: 'medium',
            needs_worktree: true,
            interface_contracts: ['IC-v093'],
            tasks: [
              { id: 'T1', title: 'Rig 动效升级', wave: 1, depends_on: [], role: 'rig-dev', owned_files: ['src/core.ts'], read_only_files: [], instructions: 'update core', verify_cmd: '' },
              { id: 'T2', title: 'Wave 2 场景与文档', wave: 2, depends_on: ['T1'], role: 'scene-dev', owned_files: ['src/scene.ts'], read_only_files: [], instructions: 'update scene', verify_cmd: '' },
            ],
            global_verify_cmds: ['npm test'],
            acceptance_criteria: ['clean visuals'],
            risks: [],
          },
        };
      },
      async runAgyCheckpointReview(opts) {
        reviewCalls.push(opts);
        return {
          conversationId: `cp-rev-${reviewCalls.length}`,
          wallDurationSeconds: 1.2,
          observedReadFiles: opts.artifactPaths,
          structuredOutput: {
            verdict: 'CONTINUE',
            confidence: 86,
            diagnosis: '基线对比无退化，但绝对底线发现角色模型四眼重影',
            findings: [{ severity: 'major', category: 'visual', target: 'reviews/dsh-wave1/crops/05-chonk.png', detail: '四眼幽灵穿模' }],
            visual_checks: {
              baseline_regression: [{ item: '基线回归', status: 'N/A', evidence: '无参考基线图' }],
              absolute_ux_baseline: [{ item: '穿模与重影', status: 'FAIL', evidence: '角色模型出现四眼重叠' }],
            },
            steer_prompt: '',
            suggested_amendment: { reason: '', drop_task_ids: [], acceptance_criteria: [], milestone_stop_after_wave: 0, notes: '' },
          },
        };
      },
      async runAgyAudit() {
        return {
          conversationId: 'aud-v093',
          wallDurationSeconds: 1.1,
          observedReadFiles: ['src/core.ts', 'src/scene.ts'],
          structuredOutput: {
            verdict: 'PASS',
            score: 97,
            summary: '返工后全项通过',
            criteria_results: [{ criterion: 'clean visuals', met: true, evidence: 'verified' }],
            issues: [],
            verification_notes: 'npm test PASS',
            next_action: 'deliver',
          },
        };
      },
    };

    const { ctx, tools, routes } = createMockCordisCtx();
    const stateDir = path.join(tmpBase, 'state');
    applyAgyPilot(
      ctx,
      { stateDir, worktreesBaseDir: wtBase, enableRepoMap: false },
      { runner: mockRunner },
    );

    const agent = { session: { id: 'sess-v093-e2e', cwd: repoDir } };
    const planOut = await tools.get('agy_plan').execute({ task: 'polish 3d', auto_confirm: true }, { agent });
    assert.equal(planOut.phase, 'executing');
    // 1. Chinese repo name worktree slug must NOT have leading hyphen
    assert.equal(path.basename(planOut.work_dir).startsWith('-'), false, `bad worktree basename: ${planOut.work_dir}`);
    assert.match(path.basename(planOut.work_dir), /^App-rig-/);

    const wtDir = planOut.work_dir;
    // 2. Wave 1: D0 manually commits owned src/core.ts AND out-of-bounds src/rogue.ts, PLUS writes reviews/ PNGs + gate logs
    fs.writeFileSync(path.join(wtDir, 'src/core.ts'), 'export const v = 1;\n');
    fs.writeFileSync(path.join(wtDir, 'src/rogue.ts'), 'export const bad = true;\n');
    execFileSync('git', ['add', 'src/core.ts', 'src/rogue.ts'], { cwd: wtDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'D0 early manual commit'], { cwd: wtDir, stdio: 'ignore' });

    fs.mkdirSync(path.join(wtDir, 'reviews/dsh-wave1/screenshots'), { recursive: true });
    fs.mkdirSync(path.join(wtDir, 'reviews/dsh-wave1/crops'), { recursive: true });
    fs.writeFileSync(path.join(wtDir, 'reviews/dsh-wave1/screenshots/01-title.png'), 'FAKEPNG1');
    fs.writeFileSync(path.join(wtDir, 'reviews/dsh-wave1/crops/05-chonk.png'), 'FAKEPNG2');
    fs.writeFileSync(path.join(wtDir, 'reviews/dsh-wave1/gate1.out'), 'ok\n');

    // Call agy_wave_checkpoint(wave=1) with ai_review=false -> host must STILL catch OOB manual commit, block reviews/ commit, AND auto-trigger 1st visual review
    const cp1 = await tools.get('agy_wave_checkpoint').execute(
      { run_id: planOut.run_id, wave: 1, ai_review: false, completed_task_ids: ['T1'], wave_summary: 'wave 1 done' },
      { agent },
    );
    // P0-a: reviews/ PNG & logs must NOT be committed to Git
    const trackedAfterW1 = execFileSync('git', ['ls-files'], { cwd: wtDir, encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);
    assert.equal(trackedAfterW1.some((f) => f.startsWith('reviews/')), false);
    assert.ok(cp1.checkpoint.skippedArtifactFiles.includes('reviews/dsh-wave1/crops/05-chonk.png'));
    assert.ok(cp1.checkpoint.skippedArtifactFiles.includes('reviews/dsh-wave1/gate1.out'));
    // P0-b: D0 early manual commit out-of-bounds src/rogue.ts must be caught via prev..HEAD union
    assert.ok(cp1.boundary_check.outOfBoundsFiles.includes('src/rogue.ts'));
    // P1-3: Host auto-triggered first visual review + dual-table FAIL upgraded CONTINUE -> STEER -> checkpoint_paused
    assert.equal(cp1.ai_review, true);
    assert.equal(cp1.auto_visual_review, true);
    assert.equal(reviewCalls.length, 1);
    assert.equal(cp1.phase, 'checkpoint_paused');
    assert.equal(cp1.pending_steer?.verdict, 'STEER');
    assert.equal(cp1.pending_steer?.autoTriggered, true);
    assert.ok(reviewCalls[0].artifactPaths.some((p) => p.endsWith('05-chonk.png')));

    // 3. Resume and run Wave 2 with more screenshots -> host must NOT auto-trigger a 2nd visual review
    await tools.get('agy_confirm_plan').execute({ run_id: planOut.run_id, action: 'resume' }, { agent });
    fs.writeFileSync(path.join(wtDir, 'src/scene.ts'), 'export const s = 2;\n');
    fs.writeFileSync(path.join(wtDir, 'reviews/dsh-wave1/screenshots/02-world.png'), 'FAKEPNG3');
    const cp2 = await tools.get('agy_wave_checkpoint').execute(
      { run_id: planOut.run_id, wave: 2, completed_task_ids: ['T2'], wave_summary: 'wave 2 done' },
      { agent },
    );
    assert.equal(cp2.auto_visual_review, undefined);
    assert.equal(reviewCalls.length, 1, 'host must only auto-trigger once for the first visual wave');
    const w2CommitSha = cp2.checkpoint.commitSha;
    assert.ok(w2CommitSha && w2CommitSha.length === 40);

    // 4. Rework commit AFTER Wave 2 -> agy_audit PASS must sync live HEAD & HEAD^{tree} into handoffSummary
    fs.writeFileSync(path.join(wtDir, 'src/scene.ts'), 'export const s = 3; // rework fix\n');
    execFileSync('git', ['add', 'src/scene.ts'], { cwd: wtDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'rework after audit'], { cwd: wtDir, stdio: 'ignore' });
    const reworkHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: wtDir, encoding: 'utf8' }).trim();
    const reworkTree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: wtDir, encoding: 'utf8' }).trim();
    assert.notEqual(reworkHead, w2CommitSha);

    const auditOut = await tools.get('agy_audit').execute(
      { run_id: planOut.run_id, verification_summary: 'npm test -> 0' },
      { agent },
    );
    assert.equal(auditOut.verdict, 'PASS');

    const savedRun = JSON.parse(fs.readFileSync(path.join(stateDir, 'runs', `${planOut.run_id}.json`), 'utf8'));
    assert.equal(savedRun.handoffSummary.latestCommitSha, reworkHead);
    assert.equal(savedRun.handoffSummary.latestTreeSha, reworkTree);

    // 5. Post-audit archive commit (e.g. EVOLUTION_LOG) -> continue_from_run_id refreshes live HEAD & HEAD^{tree}
    fs.writeFileSync(path.join(wtDir, 'EVOLUTION_LOG.md'), '# archived\n');
    execFileSync('git', ['add', 'EVOLUTION_LOG.md'], { cwd: wtDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'archive evolution log'], { cwd: wtDir, stdio: 'ignore' });
    const archiveHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: wtDir, encoding: 'utf8' }).trim();
    const archiveTree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: wtDir, encoding: 'utf8' }).trim();

    const agentNext = { session: { id: 'sess-v093-next', cwd: repoDir } };
    await tools.get('agy_plan').execute(
      { task: 'milestone 2', continue_from_run_id: planOut.run_id, auto_confirm: false },
      { agent: agentNext },
    );
    assert.equal(planCalls[1].priorHandoff.latestCommitSha, archiveHead);
    assert.equal(planCalls[1].priorHandoff.latestTreeSha, archiveTree);

    // 6. STATE_PATH exposes autoVisualCheckpointReview=true
    const st = await (await routes.get(STATE_PATH).fetch(new Request('http://localhost/api/agy-pilot/state?sessionId=sess-v093-e2e'))).json();
    assert.equal(st.config.autoVisualCheckpointReview, true);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
