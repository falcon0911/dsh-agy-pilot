import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {
  assessLeadToolCall,
  classifyLeadTargetPath,
  extractApplyPatchPaths,
  extractBashWrittenSourcePaths,
  extractToolTargetPaths,
  getAgentDelegationDepth,
  LeadReadStreakTracker,
} from '../lib/lead-guard.mjs';

test('v0.9.2 getAgentDelegationDepth distinguishes D0 Lead vs D1/D2 subagents and standalone', () => {
  assert.equal(getAgentDelegationDepth(null), null);
  assert.equal(getAgentDelegationDepth(undefined), null);

  // D0 Lead (default header, no parent)
  assert.equal(
    getAgentDelegationDepth({ session: { id: 's0', header: { id: 's0', origin: 'user', delegationDepth: 0 } }, options: {} }),
    0,
  );
  assert.equal(
    getAgentDelegationDepth({ session: { id: 's0', header: { id: 's0' } }, options: {} }),
    0,
  );

  // D1 via persisted header.delegationDepth
  assert.equal(
    getAgentDelegationDepth({ session: { id: 's1', header: { id: 's1', origin: 'subagent', delegationDepth: 1 } }, options: {} }),
    1,
  );
  // Monotone floor: runtime options cannot lower below header
  assert.equal(
    getAgentDelegationDepth({ session: { id: 's1', header: { id: 's1', delegationDepth: 1 } }, options: { subagentDepth: 0 } }),
    1,
  );
  // D2 via options.subagentDepth
  assert.equal(
    getAgentDelegationDepth({ session: { id: 's2', header: { id: 's2', origin: 'subagent' } }, options: { subagentDepth: 2 } }),
    2,
  );
  // Legacy parentSessionId without numeric field still counts as child (>= 1)
  assert.equal(
    getAgentDelegationDepth({ session: { id: 's-legacy', header: { id: 's-legacy', parentSession: 's0' } }, options: {} }),
    1,
  );
});

test('v0.9.2 extractApplyPatchPaths and extractToolTargetPaths parse DSH tool shapes', () => {
  const patch = [
    '*** Begin Patch',
    '*** Add File: web/src/new.tsx',
    '+export const x = 1;',
    '*** Update File: src/app.ts',
    '@@ -1 +1 @@',
    '-a',
    '+b',
    '*** Move to: src/app-renamed.ts',
    '*** Delete File: docs/old.md',
    '--- a/lib/foo.mjs',
    '+++ b/lib/foo.mjs',
    '@@ -1 +1 @@',
    '*** End Patch',
  ].join('\n');
  const paths = extractApplyPatchPaths(patch);
  assert.deepEqual(paths, [
    'web/src/new.tsx',
    'src/app.ts',
    'src/app-renamed.ts',
    'docs/old.md',
    'lib/foo.mjs',
  ]);

  assert.deepEqual(extractToolTargetPaths('apply_patch', { input: patch }), paths);
  assert.deepEqual(extractToolTargetPaths('str_replace_editor', { command: 'view', path: 'src/app.ts' }), []);
  assert.deepEqual(extractToolTargetPaths('str_replace_editor', { command: 'str_replace', path: 'src/app.ts' }), ['src/app.ts']);
  assert.deepEqual(extractToolTargetPaths('write', { file_path: 'src/a.ts', content: 'x' }), ['src/a.ts']);
});

test('v0.9.2 assessLeadToolCall enforces D0 write block, worker owned_files, docs allow, bash bypass, D1 & serial_steps exemptions', () => {
  const workDir = path.join(os.tmpdir(), 'example-workspace', 'demo-app');
  const effectivePlan = {
    execution_mode: 'swarm_parallel',
    skippedTaskIds: ['T9'],
    tasks: [
      { id: 'T1', owned_files: ['web/src/scene3d/engine/mergeRig.ts', 'web/src/scene3d/runner/'] },
      { id: 'T9', owned_files: ['docs/dropped.md'] },
    ],
  };
  const run = {
    runId: 'run-1',
    phase: 'executing',
    workDir,
    originCwd: workDir,
    plan: effectivePlan,
  };
  const leadAgent = {
    session: { id: 'sess-lead', header: { id: 'sess-lead', origin: 'user', delegationDepth: 0 }, cwd: workDir },
    options: {},
  };
  const d1Agent = {
    session: { id: 'sess-w1', header: { id: 'sess-w1', parentSession: 'sess-lead', origin: 'subagent', delegationDepth: 1 }, cwd: workDir },
    options: { subagentDepth: 1 },
  };
  const d2Agent = {
    session: { id: 'sess-g1', header: { id: 'sess-g1', parentSession: 'sess-w1', origin: 'subagent', delegationDepth: 2 }, cwd: workDir },
    options: { subagentDepth: 2 },
  };

  // 1. D0 write/edit/apply_patch/str_replace_editor on worker owned_files or source -> deny in block mode
  for (const [toolName, rawArgs] of [
    ['write', { file_path: path.join(workDir, 'web/src/scene3d/engine/mergeRig.ts'), content: 'x' }],
    ['edit', { file_path: 'web/src/App.tsx', old_string: 'a', new_string: 'b' }],
    ['apply_patch', { input: '*** Begin Patch\n*** Update File: web/src/scene3d/engine/mergeRig.ts\n@@\n-a\n+b\n*** End Patch' }],
    ['str_replace_editor', { command: 'str_replace', path: 'web/src/App.tsx', old_str: 'a', new_str: 'b' }],
  ]) {
    const resBlock = assessLeadToolCall({ toolName, rawArgs, agent: leadAgent, run, effectivePlan, mode: 'block' });
    assert.equal(resBlock.action, 'deny', `expected deny for D0 ${toolName}`);
    assert.equal(resBlock.code, 'LEAD_WRITE_BLOCKED');
    assert.match(resBlock.reason, /D0 主控禁写源码|swarm_parallel/);

    const resWarn = assessLeadToolCall({ toolName, rawArgs, agent: leadAgent, run, effectivePlan, mode: 'warn' });
    assert.equal(resWarn.action, 'warn', `expected warn for D0 ${toolName} in warn mode`);

    const resOff = assessLeadToolCall({ toolName, rawArgs, agent: leadAgent, run, effectivePlan, mode: 'off' });
    assert.equal(resOff.action, 'allow', `expected allow for D0 ${toolName} in off mode`);
  }

  // 2. D0 read-only str_replace_editor view -> allow
  assert.equal(
    assessLeadToolCall({
      toolName: 'str_replace_editor',
      rawArgs: { command: 'view', path: 'web/src/App.tsx' },
      agent: leadAgent,
      run,
      effectivePlan,
      mode: 'block',
    }).action,
    'allow',
  );

  // 3. D0 allowed docs, MODELS_LICENSE.md, /tmp probe, and skipped-task doc -> allow
  for (const p of ['docs/VISUAL_OVERHAUL_BRIEF.md', 'web/public/models/MODELS_LICENSE.md', '/tmp/qiqi_probe.txt', 'docs/dropped.md']) {
    assert.equal(
      assessLeadToolCall({
        toolName: 'write',
        rawArgs: { file_path: p, content: 'ok' },
        agent: leadAgent,
        run,
        effectivePlan,
        mode: 'block',
      }).action,
      'allow',
      `expected allow for ${p}`,
    );
  }

  // 4. Active worker-owned doc file MUST still be denied even if .md extension
  const ownedDocPlan = {
    execution_mode: 'swarm_parallel',
    tasks: [{ id: 'T5', owned_files: ['docs/spec.md'] }],
  };
  const ownedDocRes = assessLeadToolCall({
    toolName: 'write',
    rawArgs: { file_path: 'docs/spec.md', content: 'clobber' },
    agent: leadAgent,
    run,
    effectivePlan: ownedDocPlan,
    mode: 'block',
  });
  assert.equal(ownedDocRes.action, 'deny');
  assert.equal(ownedDocRes.target.matchedTaskId, 'T5');

  // 5. D0 bash: harmless git/npm/tsc/echo with quoted strings -> allow
  for (const command of [
    'git commit -m "fix cp > src bug and tee output"',
    'npm test && npx tsc --noEmit',
    'echo "hello" > /tmp/probe.txt',
  ]) {
    assert.equal(
      assessLeadToolCall({ toolName: 'bash', rawArgs: { command }, agent: leadAgent, run, effectivePlan, mode: 'block' }).action,
      'allow',
      `expected bash allow: ${command}`,
    );
  }

  // 6. D0 bash source-write bypass attempts -> deny
  for (const command of [
    'cat <<EOF > web/src/bad.tsx\nexport const x = 1;\nEOF',
    'echo "x" > src/foo.ts',
    'printf "x" | tee lib/bar.mjs',
    "sed -i '' 's/old/new/' web/src/scene3d/engine/mergeRig.ts",
    "python3 -c \"open('web/src/App.tsx','w').write('x')\"",
    "node -e \"require('fs').writeFileSync('src/a.js', 'x')\"",
  ]) {
    const res = assessLeadToolCall({ toolName: 'bash', rawArgs: { command }, agent: leadAgent, run, effectivePlan, mode: 'block' });
    assert.equal(res.action, 'deny', `expected bash deny: ${command}`);
  }

  // 7. D1/D2 subagents are 100% exempt even on source edits and bash redirects
  for (const sub of [d1Agent, d2Agent]) {
    assert.equal(
      assessLeadToolCall({
        toolName: 'apply_patch',
        rawArgs: { input: '*** Begin Patch\n*** Update File: web/src/App.tsx\n@@\n-a\n+b\n*** End Patch' },
        agent: sub,
        run,
        effectivePlan,
        mode: 'block',
      }).action,
      'allow',
    );
    assert.equal(
      assessLeadToolCall({
        toolName: 'bash',
        rawArgs: { command: 'echo ok > web/src/App.tsx' },
        agent: sub,
        run,
        effectivePlan,
        mode: 'block',
      }).action,
      'allow',
    );
  }

  // 8. serial_steps or non-executing phase -> 100% allow
  const serialRun = { ...run, plan: { ...effectivePlan, execution_mode: 'serial_steps' } };
  assert.equal(
    assessLeadToolCall({
      toolName: 'write',
      rawArgs: { file_path: 'web/src/App.tsx', content: 'x' },
      agent: leadAgent,
      run: serialRun,
      effectivePlan: serialRun.plan,
      mode: 'block',
    }).action,
    'allow',
  );
  const planningRun = { ...run, phase: 'awaiting_confirmation' };
  assert.equal(
    assessLeadToolCall({
      toolName: 'write',
      rawArgs: { file_path: 'web/src/App.tsx', content: 'x' },
      agent: leadAgent,
      run: planningRun,
      effectivePlan,
      mode: 'block',
    }).action,
    'allow',
  );
});

test('v0.9.2 LeadReadStreakTracker emits zero bytes on healthy reads and brakes on consecutive D0 source reads', () => {
  const workDir = path.join(os.tmpdir(), 'example-workspace', 'demo-app');
  const effectivePlan = {
    execution_mode: 'swarm_parallel',
    tasks: [{ id: 'T1', owned_files: ['web/src/App.tsx', 'web/src/scene3d/engine/mergeRig.ts'] }],
  };
  const run = { runId: 'run-read-1', phase: 'executing', workDir, originCwd: workDir, plan: effectivePlan };
  const leadAgent = { session: { id: 'sess-lead', header: { id: 'sess-lead', origin: 'user', delegationDepth: 0 } }, options: {} };
  const d1Agent = { session: { id: 'sess-w1', header: { id: 'sess-w1', origin: 'subagent', delegationDepth: 1 } }, options: {} };

  const tracker = new LeadReadStreakTracker();

  // Reading docs does NOT increment source read streak
  assert.equal(
    tracker.recordToolAfter({
      sessionId: 'sess-lead',
      toolName: 'read',
      rawArgs: { file_path: 'docs/VISUAL_OVERHAUL_BRIEF.md' },
      agent: leadAgent,
      run,
      effectivePlan,
      mode: 'block',
      threshold: 3,
    }),
    null,
  );

  // Reads 1 and 2 -> null (0 bytes)
  assert.equal(
    tracker.recordToolAfter({
      sessionId: 'sess-lead',
      toolName: 'read',
      rawArgs: { file_path: 'web/src/scene3d/engine/mergeRig.ts' },
      agent: leadAgent,
      run,
      effectivePlan,
      mode: 'block',
      threshold: 3,
    }),
    null,
  );
  assert.equal(
    tracker.recordToolAfter({
      sessionId: 'sess-lead',
      toolName: 'read',
      rawArgs: { file_path: 'web/src/App.tsx' },
      agent: leadAgent,
      run,
      effectivePlan,
      mode: 'block',
      threshold: 3,
    }),
    null,
  );

  // Read 3 -> triggers early-brake notice
  const brake3 = tracker.recordToolAfter({
    sessionId: 'sess-lead',
    toolName: 'read',
    rawArgs: { file_path: 'web/src/scene3d/engine/mergeRig.ts' },
    agent: leadAgent,
    run,
    effectivePlan,
    mode: 'block',
    threshold: 3,
  });
  assert.ok(brake3 && typeof brake3 === 'string');
  assert.match(brake3, /连续直读 3 份业务源码/);

  // Reads 4 & 5 -> cooldown, null again
  assert.equal(
    tracker.recordToolAfter({
      sessionId: 'sess-lead',
      toolName: 'read',
      rawArgs: { file_path: 'web/src/App.tsx' },
      agent: leadAgent,
      run,
      effectivePlan,
      mode: 'block',
      threshold: 3,
    }),
    null,
  );
  assert.equal(
    tracker.recordToolAfter({
      sessionId: 'sess-lead',
      toolName: 'read',
      rawArgs: { file_path: 'web/src/App.tsx' },
      agent: leadAgent,
      run,
      effectivePlan,
      mode: 'block',
      threshold: 3,
    }),
    null,
  );

  // Dispatch (`subagent`) resets streak back to 0 -> next 2 reads return null
  assert.equal(
    tracker.recordToolAfter({
      sessionId: 'sess-lead',
      toolName: 'subagent',
      rawArgs: {},
      agent: leadAgent,
      run,
      effectivePlan,
      mode: 'block',
      threshold: 3,
    }),
    null,
  );
  assert.equal(
    tracker.recordToolAfter({
      sessionId: 'sess-lead',
      toolName: 'read',
      rawArgs: { file_path: 'web/src/App.tsx' },
      agent: leadAgent,
      run,
      effectivePlan,
      mode: 'block',
      threshold: 3,
    }),
    null,
  );

  // D1 subagent reading 10 source files never triggers brake
  for (let i = 0; i < 10; i++) {
    assert.equal(
      tracker.recordToolAfter({
        sessionId: 'sess-w1',
        toolName: 'read',
        rawArgs: { file_path: 'web/src/App.tsx' },
        agent: d1Agent,
        run,
        effectivePlan,
        mode: 'block',
        threshold: 3,
      }),
      null,
    );
  }
});

test('v0.9.2 extractBashWrittenSourcePaths ignores /dev/null and flags real writes', () => {
  assert.deepEqual(extractBashWrittenSourcePaths('npm test 2>/dev/null && git status'), []);
  assert.deepEqual(extractBashWrittenSourcePaths('git commit -m "avoid cp > src/a.ts"'), []);
  const hits = extractBashWrittenSourcePaths('echo "x" >> src/app.ts && cp /tmp/x docs/a.md');
  assert.ok(hits.includes('src/app.ts'));
  assert.ok(hits.includes('docs/a.md'));
  const cls = classifyLeadTargetPath('docs/a.md', { workDir: '/repo', effectivePlan: null });
  assert.equal(cls.isProtectedSource, false);
});
