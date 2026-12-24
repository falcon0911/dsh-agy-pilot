import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pathsOverlap,
  validateAndNormalizePlan,
  validateAndNormalizeAudit,
  renderPlanMarkdown,
  renderAuditMarkdown,
} from '../lib/schemas.mjs';

test('pathsOverlap detects identical, nested, and wildcard conflicts', () => {
  assert.equal(pathsOverlap('src/a.js', './src/a.js'), true);
  assert.equal(pathsOverlap('src/lib', 'src/lib/util.js'), true);
  assert.equal(pathsOverlap('src/lib/util.js', 'src/lib/'), true);
  assert.equal(pathsOverlap('src/a.js', 'src/b.js'), false);
  assert.equal(pathsOverlap('src/foo/*.js', 'src/foo/bar.js'), true);
  assert.equal(pathsOverlap('src/foo/*.js', 'src/baz/bar.js'), false);
});

test('validateAndNormalizePlan automatically separates overlapping owned_files in the same wave', () => {
  const { plan, warnings, waves } = validateAndNormalizePlan({
    summary: 'Parallel refactor',
    execution_mode: 'swarm_parallel',
    risk_level: 'medium',
    needs_worktree: true,
    interface_contracts: ['Keep export foo()'],
    tasks: [
      {
        id: 'T1',
        title: 'Edit shared file A',
        wave: 1,
        depends_on: [],
        role: 'backend',
        owned_files: ['src/core/index.js'],
        read_only_files: [],
        instructions: 'Update A',
        verify_cmd: 'npm test',
      },
      {
        id: 'T2',
        title: 'Also touches shared file A',
        wave: 1,
        depends_on: [],
        role: 'backend',
        owned_files: ['src/core/index.js', 'src/core/extra.js'],
        read_only_files: [],
        instructions: 'Update B',
        verify_cmd: 'npm test',
      },
      {
        id: 'T3',
        title: 'Independent frontend file',
        wave: 1,
        depends_on: [],
        role: 'frontend',
        owned_files: ['src/ui/panel.js'],
        read_only_files: [],
        instructions: 'Update UI',
        verify_cmd: '',
      },
    ],
    global_verify_cmds: ['npm test'],
    acceptance_criteria: ['All tests pass'],
    risks: [],
  });

  assert.equal(plan.execution_mode, 'swarm_parallel');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Moved task T2/);
  // T1 and T3 stay in Wave 1; T2 gets bumped to Wave 2
  assert.deepEqual(waves, [
    { wave: 1, taskIds: ['T1', 'T3'] },
    { wave: 2, taskIds: ['T2'] },
  ]);
});

test('validateAndNormalizePlan forces serial waves for serial_steps (e.g. hardware flashing)', () => {
  const { plan, waves } = validateAndNormalizePlan({
    summary: 'Flash Flare firmware',
    execution_mode: 'serial_steps',
    risk_level: 'high',
    needs_worktree: false,
    interface_contracts: [],
    tasks: [
      { id: 'S1', title: 'Verify checksum', wave: 1, depends_on: [], role: 'ops', owned_files: [], read_only_files: [], instructions: 'sha256sum', verify_cmd: '' },
      { id: 'S2', title: 'Flash image', wave: 1, depends_on: ['S1'], role: 'ops', owned_files: [], read_only_files: [], instructions: 'fastboot flash', verify_cmd: '' },
      { id: 'S3', title: 'Verify boot', wave: 1, depends_on: ['S2'], role: 'ops', owned_files: [], read_only_files: [], instructions: 'adb shell uname', verify_cmd: '' },
    ],
    global_verify_cmds: [],
    acceptance_criteria: ['Device boots cleanly'],
    risks: ['Do not unplug USB'],
  });

  assert.equal(plan.execution_mode, 'serial_steps');
  assert.deepEqual(waves, [
    { wave: 1, taskIds: ['S1'] },
    { wave: 2, taskIds: ['S2'] },
    { wave: 3, taskIds: ['S3'] },
  ]);
});

test('validateAndNormalizePlan rejects dependency cycles', () => {
  assert.throws(() => {
    validateAndNormalizePlan({
      summary: 'Cyclic',
      execution_mode: 'swarm_parallel',
      risk_level: 'low',
      needs_worktree: false,
      interface_contracts: [],
      tasks: [
        { id: 'A', title: 'A', wave: 1, depends_on: ['B'], role: 'w', owned_files: [], read_only_files: [], instructions: '', verify_cmd: '' },
        { id: 'B', title: 'B', wave: 1, depends_on: ['A'], role: 'w', owned_files: [], read_only_files: [], instructions: '', verify_cmd: '' },
      ],
      global_verify_cmds: [],
      acceptance_criteria: [],
      risks: [],
    });
  }, /cycle/i);
});

test('renderPlanMarkdown and renderAuditMarkdown produce readable Chinese summaries', () => {
  const { plan } = validateAndNormalizePlan({
    summary: '实现新接口',
    execution_mode: 'swarm_parallel',
    risk_level: 'low',
    needs_worktree: true,
    interface_contracts: ['GET /health -> 200'],
    tasks: [
      { id: 'T1', title: '加路由', wave: 1, depends_on: [], role: 'backend', owned_files: ['src/route.js'], read_only_files: [], instructions: 'add route', verify_cmd: 'npm test' },
    ],
    global_verify_cmds: ['npm test'],
    acceptance_criteria: ['返回 200'],
    risks: [],
  });
  const md = renderPlanMarkdown({
    runId: 'ap-20261224-abc123',
    planModel: 'gemini-4-neon-xhigh',
    workDir: '/tmp/wt',
    worktree: { worktreePath: '/tmp/wt', branch: 'agy-pilot/demo-abc123', baseBranch: 'main', track: 'pr_review' },
    plan,
    warnings: [],
  });
  assert.match(md, /AGY 规划方案/);
  assert.match(md, /Wave 1/);
  assert.match(md, /src\/route\.js/);

  const audit = validateAndNormalizeAudit({
    verdict: 'NEEDS_FIX',
    score: 68,
    summary: '缺少边界校验',
    acceptance_check: [{ criterion: '返回 200', met: false, evidence: '500 on empty query' }],
    issues: [{ id: 'ISS-1', severity: 'blocker', file: 'src/route.js', line_hint: 'L12', description: '空参数崩溃', fix_hint: '加默认值', target_task_id: 'T1' }],
    next_action: 'rework_targeted',
  });
  const auditMd = renderAuditMarkdown(
    { runId: 'ap-20261224-abc123', auditRound: 1, maxReviewRounds: 2, auditModel: 'gemini-4-neon-xhigh', workDir: '/tmp/wt' },
    audit,
  );
  assert.match(auditMd, /NEEDS_FIX/);
  assert.match(auditMd, /ISS-1/);
  assert.match(auditMd, /空参数崩溃/);
});
