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
