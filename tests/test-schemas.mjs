import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkOwnedFilesBoundary,
  evaluateAuditCoverage,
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

test('validateAndNormalizeAudit downgrades inconsistent PASS with major/blocker or unmet criteria and derives next_action', () => {
  const downgradedByIssues = validateAndNormalizeAudit(
    {
      verdict: 'PASS',
      score: 95,
      summary: '少了个边界校验但给了PASS',
      acceptance_check: [{ criterion: 'v=2', met: true, evidence: 'ok' }],
      issues: [{ id: 'ISS-1', severity: 'major', file: 'a.js', line_hint: 'L1', description: '漏洞', fix_hint: '修', target_task_id: 'T1' }],
      next_action: 'deliver',
    },
    { nextRound: 1, maxRounds: 2 },
  );
  assert.equal(downgradedByIssues.verdict, 'NEEDS_FIX');
  assert.ok(downgradedByIssues.score <= 79);
  assert.equal(downgradedByIssues.next_action, 'rework_targeted');
  assert.ok(downgradedByIssues.consistency_warnings.length >= 2);

  const downgradedByUnmet = validateAndNormalizeAudit(
    {
      verdict: 'PASS',
      score: 92,
      summary: '未满足验收项',
      acceptance_check: [{ criterion: '返回 200', met: false, evidence: '500' }],
      issues: [],
      next_action: 'deliver',
    },
    { nextRound: 2, maxRounds: 2 },
  );
  assert.equal(downgradedByUnmet.verdict, 'NEEDS_FIX');
  assert.ok(downgradedByUnmet.score <= 79);
  assert.equal(downgradedByUnmet.next_action, 'escalate_human');
  assert.ok(downgradedByUnmet.consistency_warnings.some((w) => /escalate_human/.test(w)));

  // Minor issue only with PASS stays PASS
  const passWithMinor = validateAndNormalizeAudit(
    {
      verdict: 'PASS',
      score: 94,
      summary: '仅有一个建议项',
      acceptance_check: [{ criterion: 'ok', met: true, evidence: 'ok' }],
      issues: [{ id: 'ISS-1', severity: 'minor', file: 'a.js', line_hint: 'L1', description: '小建议', fix_hint: '', target_task_id: '' }],
      next_action: 'deliver',
    },
    { nextRound: 1, maxRounds: 2 },
  );
  assert.equal(passWithMinor.verdict, 'PASS');
  assert.equal(passWithMinor.score, 94);
  assert.equal(passWithMinor.consistency_warnings.length, 0);
});

test('evaluateAuditCoverage + strictCoverageGate downgrades PASS when truncated P0 file was not read, and passes when read via file/artifact/command', () => {
  const diffInfo = {
    artifactDiffPath: '/tmp/runs/ap-1/audit-r1.diff',
    manifest: {
      files: [
        { path: 'lib/core.js', tier: 0, inlineStatus: 'per_file_truncated', diffChars: 12000 },
        { path: 'lib/util.js', tier: 1, inlineStatus: 'per_file_truncated', diffChars: 5000 },
      ],
    },
  };
  const workDir = '/tmp/repo';

  // Not covered -> missing
  const covMiss = evaluateAuditCoverage({ diffInfo, observedReadFiles: [], toolSteps: [], workDir });
  assert.equal(covMiss.applicable, true);
  assert.deepEqual(covMiss.truncatedP0Files, ['lib/core.js']);
  assert.deepEqual(covMiss.missingP0Files, ['lib/core.js']);
  assert.equal(covMiss.complete, false);

  // Gate downgrades PASS
  const downgraded = validateAndNormalizeAudit(
    {
      verdict: 'PASS',
      score: 96,
      summary: 'looks good',
      acceptance_check: [{ criterion: 'ok', met: true, evidence: 'ok' }],
      issues: [],
      next_action: 'deliver',
    },
    { nextRound: 1, maxRounds: 2, coverageAudit: covMiss, strictCoverageGate: true, forced: false },
  );
  assert.equal(downgraded.verdict, 'NEEDS_FIX');
  assert.ok(downgraded.score <= 79);
  assert.ok(downgraded.issues.some((i) => i.id === 'COV-1' && i.file === 'lib/core.js'));
  assert.equal(downgraded.next_action, 'rework_targeted');

  // Covered via direct file read -> complete
  const covDirect = evaluateAuditCoverage({
    diffInfo,
    observedReadFiles: ['/tmp/repo/lib/core.js'],
    workDir,
  });
  assert.equal(covDirect.complete, true);

  // Covered via diff artifact read -> complete
  const covArtifact = evaluateAuditCoverage({
    diffInfo,
    observedReadFiles: ['/tmp/runs/ap-1/audit-r1.diff'],
    workDir,
  });
  assert.equal(covArtifact.artifactRead, true);
  assert.equal(covArtifact.complete, true);

  // Covered via read-only command run_command -> complete
  const covCmd = evaluateAuditCoverage({
    diffInfo,
    toolSteps: [{ toolName: 'run_command', params: { CommandLine: 'git diff HEAD -- lib/core.js' } }],
    workDir,
  });
  assert.equal(covCmd.complete, true);
});

test('checkOwnedFilesBoundary flags out-of-bounds and read_only_files violations locally', () => {
  const plan = {
    tasks: [
      { id: 'T1', owned_files: ['src/a.js', 'src/components/'], read_only_files: ['src/shared/config.js'] },
    ],
  };
  const diffInfo = {
    manifest: {
      files: [
        { path: 'src/a.js' },
        { path: 'src/components/btn.js' },
        { path: 'src/shared/config.js' },
        { path: 'README.md' },
      ],
    },
  };
  const bc = checkOwnedFilesBoundary({ diffInfo, plan });
  assert.equal(bc.applicable, true);
  assert.deepEqual(bc.outOfBoundsFiles.sort(), ['README.md', 'src/shared/config.js']);
  assert.deepEqual(bc.readOnlyViolations, ['src/shared/config.js']);

  // No owned_files anywhere -> not applicable
  const bcNone = checkOwnedFilesBoundary({
    diffInfo,
    plan: { tasks: [{ id: 'S1', owned_files: [], read_only_files: [] }] },
  });
  assert.equal(bcNone.applicable, false);
  assert.equal(bcNone.outOfBoundsFiles.length, 0);
});
