import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkOwnedFilesBoundary,
  evaluateAuditCoverage,
  getEffectivePlan,
  normalizeModelConstraints,
  pathsOverlap,
  renderCheckpointReviewMarkdown,
  validateAndNormalizeCheckpointReview,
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

test('v0.9.0 validateAndNormalizePlan enforces modelConstraints, remaps milestone_stop_after_wave, sanitizes project_init_dir, and emits soft planAlerts', () => {
  const constraints = normalizeModelConstraints([
    { pattern: 'Qwen*', maxConcurrency: 1, allowGrandchildren: false, onRepeatedError: 'escalate_no_fallback', note: 'local TP4' },
  ]);
  const res = validateAndNormalizePlan(
    {
      summary: '3D math island',
      execution_mode: 'swarm_parallel',
      risk_level: 'high',
      needs_worktree: false,
      project_init_dir: '../escape-parent',
      milestone_stop_after_wave: 3,
      interface_contracts: ['IC1'],
      tasks: [
        { id: 'T1', title: 'art bible', wave: 1, depends_on: [], role: 'art-director', strategy: 'implement', model_hint: 'Qwen4-35B-A3B-DUO', allow_grandchildren: true, owned_files: ['docs/art.md'], read_only_files: [], instructions: '请开孙代理并行分析帧', verify_cmd: '' },
        { id: 'T2', title: 'ui visual', wave: 1, depends_on: [], role: 'ui-visual', strategy: 'best_of_n', model_hint: 'Qwen4-35B-A3B-DUO', allow_grandchildren: false, owned_files: ['src/ui.ts'], read_only_files: [], instructions: 'do ui', verify_cmd: '' },
        { id: 'T3', title: '专家评审A', wave: 3, depends_on: ['T1', 'T2'], role: 'reviewer-a', strategy: 'review', owned_files: [], read_only_files: [], instructions: '评审A', verify_cmd: '' },
        { id: 'T4', title: '专家评审B', wave: 3, depends_on: ['T1', 'T2'], role: 'reviewer-b', strategy: 'review', owned_files: [], read_only_files: [], instructions: '评审B', verify_cmd: '' },
        { id: 'T5', title: '专家评审C', wave: 3, depends_on: ['T1', 'T2'], role: 'reviewer-c', strategy: 'review', owned_files: [], read_only_files: [], instructions: '评审C', verify_cmd: '' },
        { id: 'T6', title: 'gate', wave: 4, depends_on: ['T3', 'T4', 'T5'], role: 'qa', strategy: 'verify', allow_grandchildren: true, owned_files: [], read_only_files: [], instructions: '反复闭环直到达标 9/10', verify_cmd: '' },
      ],
      global_verify_cmds: ['npm test'],
      acceptance_criteria: ['直到完美为止'],
      risks: [],
    },
    { computeProfile: 'balanced', modelConstraints: constraints },
  );

  // Traversal project_init_dir rejected
  assert.equal(res.plan.project_init_dir, '');
  // Qwen tasks separated across waves because maxConcurrency=1
  const t1 = res.plan.tasks.find((t) => t.id === 'T1');
  const t2 = res.plan.tasks.find((t) => t.id === 'T2');
  assert.notEqual(t1.wave, t2.wave);
  // T1 grandchildren force-blocked by modelConstraint
  assert.equal(t1.allow_grandchildren, false);
  // Soft alerts emitted
  const codes = new Set(res.planAlerts.map((a) => a.code));
  assert.ok(codes.has('MODEL_GRANDCHILDREN_BLOCKED'));
  assert.ok(codes.has('REVIEW_THEATER'));
  assert.ok(codes.has('UNBOUNDED_LOOP_GATE'));
  assert.ok(res.plan.milestone_stop_after_wave >= 1);

  // Valid relative project_init_dir accepted & wave-scoped boundary check ignores skipped tasks
  const clean = validateAndNormalizePlan({
    summary: 'ok',
    execution_mode: 'swarm_parallel',
    risk_level: 'low',
    needs_worktree: false,
    project_init_dir: './my-new-app/',
    milestone_stop_after_wave: 2,
    interface_contracts: [],
    tasks: [
      { id: 'T1', title: 'w1', wave: 1, depends_on: [], role: 'dev', owned_files: ['src/w1.js'], read_only_files: [], instructions: '', verify_cmd: '' },
      { id: 'T2', title: 'w2', wave: 2, depends_on: ['T1'], role: 'dev', owned_files: ['src/w2.js'], read_only_files: [], instructions: '', verify_cmd: '' },
      { id: 'T3', title: 'dropped', wave: 2, depends_on: ['T1'], role: 'dev', owned_files: ['src/w3.js'], read_only_files: [], instructions: '', verify_cmd: '' },
    ],
    global_verify_cmds: [],
    acceptance_criteria: ['orig'],
    risks: [],
  });
  assert.equal(clean.plan.project_init_dir, 'my-new-app');
  const eff = getEffectivePlan({
    plan: clean.plan,
    skippedTaskIds: ['T3'],
    amendments: [{ acceptance_criteria: ['revised-mvp'], milestone_stop_after_wave: 1, notes: 'stop early' }],
  });
  assert.deepEqual(eff.acceptance_criteria, ['revised-mvp']);
  assert.equal(eff.milestone_stop_after_wave, 1);
  assert.equal(eff.activeTasks.length, 2);
  assert.equal(eff.tasks.find((t) => t.id === 'T3').skipped, true);

  const bcWave1 = checkOwnedFilesBoundary({
    diffInfo: { manifest: { files: [{ path: 'src/w1.js' }, { path: 'src/w2.js' }] } },
    plan: eff,
    wave: 1,
    skippedTaskIds: ['T3'],
  });
  assert.deepEqual(bcWave1.outOfBoundsFiles, ['src/w2.js']);

  const bcCum2 = checkOwnedFilesBoundary({
    diffInfo: { manifest: { files: [{ path: 'src/w1.js' }, { path: 'src/w2.js' }] } },
    plan: eff,
    wave: 2,
    cumulativeUpToWave: true,
    skippedTaskIds: ['T3'],
  });
  assert.deepEqual(bcCum2.outOfBoundsFiles, []);

  const md = renderPlanMarkdown({
    runId: 'ap-v090',
    planModel: 'gemini-4-neon-xhigh',
    computeProfile: 'local_abundant',
    continuedFromRunId: 'ap-prev',
    workDir: '/tmp/x',
    plan: res.plan,
    warnings: res.warnings,
    planAlerts: res.planAlerts,
  });
  assert.match(md, /local_abundant/);
  assert.match(md, /规划治理预警/);
  assert.match(md, /ap-prev/);
});

test('v0.9.1 validateAndNormalizeCheckpointReview handles CONTINUE/STEER/HALT, downgrades blocker CONTINUE, and synthesizes fallback steer_prompt', () => {
  // CONTINUE clean
  const cont = validateAndNormalizeCheckpointReview({
    verdict: 'CONTINUE',
    confidence: 92,
    diagnosis: '进展符合预期',
    findings: [],
    steer_prompt: '',
    suggested_amendment: { reason: '', drop_task_ids: [], acceptance_criteria: [], milestone_stop_after_wave: 0, notes: '' },
  });
  assert.equal(cont.verdict, 'CONTINUE');
  assert.equal(cont.confidence, 92);
  assert.equal(cont.consistency_warnings.length, 0);

  // CONTINUE with blocker finding -> downgraded to STEER + fallback steer_prompt synthesized
  const upgraded = validateAndNormalizeCheckpointReview({
    verdict: 'CONTINUE',
    confidence: 85,
    diagnosis: '标题页盖了遮罩',
    findings: [{ severity: 'blocker', category: 'visual', target: 'TitleScreen.tsx', detail: '2D sticker & white overlay' }],
    steer_prompt: '',
    suggested_amendment: { reason: 'fix visual', drop_task_ids: ['T99'], acceptance_criteria: ['3D title'], milestone_stop_after_wave: 2, notes: 'mvp' },
  });
  assert.equal(upgraded.verdict, 'STEER');
  assert.ok(upgraded.consistency_warnings.some((w) => /STEER/.test(w)));
  assert.ok(upgraded.consistency_warnings.some((w) => /steer_prompt/.test(w)));
  assert.match(upgraded.steer_prompt, /TitleScreen\.tsx/);
  assert.deepEqual(upgraded.suggested_amendment.drop_task_ids, ['T99']);
  assert.equal(upgraded.suggested_amendment.milestone_stop_after_wave, 2);

  const md = renderCheckpointReviewMarkdown({ runId: 'ap-cp', auditModel: 'gemini-4-neon-xhigh' }, 2, upgraded, { trigger: 'milestone_artifacts' });
  assert.match(md, /STEER/);
  assert.match(md, /TitleScreen\.tsx/);
  assert.match(md, /建议纠偏指令/);
});

test('v0.9.3 validateAndNormalizePlan serializes blind-parallel usage docs after implementation peers without touching design specs', () => {
  const res = validateAndNormalizePlan({
    summary: 'CLI + handoff docs',
    execution_mode: 'swarm_parallel',
    risk_level: 'medium',
    needs_worktree: true,
    interface_contracts: [],
    tasks: [
      { id: 'T3', title: 'Wave 1 验收', wave: 1, depends_on: [], role: 'qa', strategy: 'verify', owned_files: ['reviews/w1'], read_only_files: [], instructions: 'run gate', verify_cmd: '' },
      { id: 'T4', title: '实现 custom GLB 接入脚本与离线沙箱单测', wave: 2, depends_on: ['T3'], role: 'cli-dev', strategy: 'implement', owned_files: ['web/scripts/import-custom-glb.mjs', 'web/tests/import-custom-glb.test.mjs'], read_only_files: [], instructions: 'build cli', verify_cmd: '' },
      { id: 'T5', title: '更新交接文档工具用法与环境变量规范', wave: 2, depends_on: ['T3'], role: 'doc-writer', strategy: 'implement', owned_files: ['docs/CLI_HANDOFF.md'], read_only_files: [], instructions: '写 import-custom-glb.mjs 用法与环境变量', verify_cmd: '' },
      { id: 'T6', title: '后续场景升级', wave: 3, depends_on: ['T4', 'T5'], role: 'scene-dev', strategy: 'implement', owned_files: ['web/src/scene.tsx'], read_only_files: [], instructions: 'upgrade scene', verify_cmd: '' },
    ],
    global_verify_cmds: ['npm test'],
    acceptance_criteria: ['all green'],
    risks: [],
  });

  const t4 = res.plan.tasks.find((t) => t.id === 'T4');
  const t5 = res.plan.tasks.find((t) => t.id === 'T5');
  const t6 = res.plan.tasks.find((t) => t.id === 'T6');
  assert.ok(t5.depends_on.includes('T4'), 'T5 usage doc must depend on T4 CLI implementation');
  assert.ok(t5.wave > t4.wave, `T5 wave (${t5.wave}) must be strictly after T4 wave (${t4.wave})`);
  assert.ok(t6.wave > t5.wave, `downstream T6 wave (${t6.wave}) must stay strictly after T5 wave (${t5.wave})`);
  assert.ok(res.planAlerts.some((a) => a.code === 'BLIND_PARALLEL_DOC_SERIALIZED'));

  // Non-usage upfront art spec in parallel with code should NOT be falsely serialized
  const artSpec = validateAndNormalizePlan({
    summary: 'parallel art bible + scaffold',
    execution_mode: 'swarm_parallel',
    risk_level: 'low',
    needs_worktree: true,
    interface_contracts: [],
    tasks: [
      { id: 'T1', title: '3D 美术规范', wave: 1, depends_on: [], role: 'art-director', strategy: 'implement', owned_files: ['docs/ART_BIBLE.md'], read_only_files: [], instructions: '定义色彩与造型规范', verify_cmd: '' },
      { id: 'T2', title: '引擎基础骨架', wave: 1, depends_on: [], role: 'engine-dev', strategy: 'implement', owned_files: ['src/engine.ts'], read_only_files: [], instructions: '搭骨架', verify_cmd: '' },
    ],
    global_verify_cmds: [],
    acceptance_criteria: [],
    risks: [],
  });
  assert.equal(artSpec.plan.tasks.find((t) => t.id === 'T1').wave, artSpec.plan.tasks.find((t) => t.id === 'T2').wave);
  assert.equal(artSpec.planAlerts.some((a) => a.code === 'BLIND_PARALLEL_DOC_SERIALIZED'), false);
});

test('v0.9.3 validateAndNormalizeCheckpointReview normalizes dual-table visual_checks, upgrades absolute UX FAIL CONTINUE -> STEER, and renders dual Markdown tables', () => {
  const res = validateAndNormalizeCheckpointReview({
    verdict: 'CONTINUE',
    confidence: 88,
    diagnosis: '相对基线无退化，但角色眼部存在双层幽灵穿模',
    findings: [{ severity: 'major', category: 'visual', target: 'PetModel.tsx', detail: '角色模型出现四眼幽灵网格' }],
    visual_checks: {
      baseline_regression: [
        { item: '主界面构图对比', status: 'PASS', evidence: '较基线无新增遮挡或过曝' },
      ],
      absolute_ux_baseline: [
        { item: '穿模与重影', status: 'FAIL', evidence: '角色模型出现四眼重叠且胸口穿模' },
        { item: '底座与地面杂物', status: 'WARN', evidence: '活动区边缘可见未清理草尖' },
      ],
    },
    steer_prompt: '',
    suggested_amendment: { reason: '', drop_task_ids: [], acceptance_criteria: [], milestone_stop_after_wave: 0, notes: '' },
  });

  assert.equal(res.verdict, 'STEER');
  assert.equal(res.visual_checks.baseline_regression.length, 1);
  assert.equal(res.visual_checks.absolute_ux_baseline.length, 2);
  assert.ok(res.consistency_warnings.some((w) => /视觉双表存在 FAIL/.test(w)));
  assert.match(res.steer_prompt, /穿模与重影/);

  const md = renderCheckpointReviewMarkdown(
    { runId: 'ap-v093-vis', auditModel: 'gemini-4-neon-xhigh' },
    2,
    res,
    { trigger: 'milestone_artifacts', autoTriggered: true },
  );
  assert.match(md, /宿主首波自动触发/);
  assert.match(md, /表 A · 相对基线不退化/);
  assert.match(md, /表 B · 绝对体验底线/);
  assert.match(md, /角色模型出现四眼重叠/);
});
