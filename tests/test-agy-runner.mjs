import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildAgyEnv,
  buildAgySpawnSpec,
  buildAuditPrompt,
  buildCheckpointReviewPrompt,
  buildPlanPrompt,
  buildReadOnlySettings,
  captureWorkspaceWriteFingerprint,
  compareWorkspaceWriteFingerprint,
  discoverWaveVisualArtifacts,
  extractJsonFallback,
  parseAgyModelsOutput,
  parseAgyUsageOutput,
  resolveAgyBin,
  runAgyAudit,
  runAgyPlan,
  runAgyStructured,
  sanitizeCheckpointArtifactPaths,
} from '../lib/agy-runner.mjs';

function makeFakeAgyScript(dir, scriptBody) {
  const file = path.join(dir, 'fake-agy');
  fs.writeFileSync(file, `#!${process.execPath}\n${scriptBody}\n`, { mode: 0o755 });
  return file;
}

test('buildAgyEnv strips SSH_* variables so macOS Keychain OAuth stays active', () => {
  const env = buildAgyEnv({
    PATH: '/usr/bin:/bin',
    SSH_CONNECTION: '1.2.3.4 5555 5.6.7.8 22',
    SSH_CLIENT: '1.2.3.4 5555 22',
    SSH_TTY: '/dev/ttys001',
    CUSTOM: 'ok',
  });
  assert.equal(env.SSH_CONNECTION, undefined);
  assert.equal(env.SSH_CLIENT, undefined);
  assert.equal(env.SSH_TTY, undefined);
  assert.equal(env.CUSTOM, 'ok');
});

test('extractJsonFallback parses fenced and trailing JSON blocks', () => {
  assert.deepEqual(extractJsonFallback('Here is plan:\n```json\n{"ok":true,"n":1}\n```'), { ok: true, n: 1 });
  assert.deepEqual(extractJsonFallback('Prefix text {"verdict":"PASS","score":95}'), { verdict: 'PASS', score: 95 });
});

test('runAgyPlan streams progress, delivers prompt over stream-json stdin, strips SSH env, and parses structured_output', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-runner-test-'));
  try {
    const fakeBin = makeFakeAgyScript(tmpDir, `
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      if (process.env.SSH_CONNECTION || process.env.SSH_CLIENT || process.env.SSH_TTY) {
        process.stderr.write('SSH env leaked!\\n');
        process.exit(2);
      }
      if (!args.includes('--input-format') || args[args.indexOf('--input-format') + 1] !== 'stream-json') {
        process.stderr.write('Missing --input-format stream-json\\n');
        process.exit(3);
      }
      if (args.includes('-p')) {
        process.stderr.write('Prompt should be sent via stdin, not -p argv!\\n');
        process.exit(4);
      }
      const stdinRaw = fs.readFileSync(0, 'utf8').trim();
      const inputObj = JSON.parse(stdinRaw);
      if (inputObj.event !== 'user' || !String(inputObj.message?.content || '').includes('Test plan')) {
        process.stderr.write('Invalid stream-json stdin payload: ' + stdinRaw + '\\n');
        process.exit(5);
      }
      console.log(JSON.stringify({ event: 'init', conversation_id: 'conv-plan-1' }));
      console.log(JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'conv-plan-1', step_type: 'tool', state: 'ACTIVE', tool_name: 'list_dir', tool_info: { parameters: { Path: '/repo' } } } }));
      console.log(JSON.stringify({
        event: 'result',
        result: {
          conversation_id: 'conv-plan-1',
          status: 'SUCCESS',
          duration_seconds: 1.2,
          structured_output: {
            summary: 'ok',
            execution_mode: 'swarm_parallel',
            risk_level: 'low',
            needs_worktree: true,
            interface_contracts: [],
            tasks: [{ id: 'T1', title: 'Do it', wave: 1, depends_on: [], role: 'dev', owned_files: ['a.js'], read_only_files: [], instructions: 'edit a.js', verify_cmd: '' }],
            global_verify_cmds: [],
            acceptance_criteria: ['done'],
            risks: []
          }
        }
      }));
    `);

    const progress = [];
    const res = await runAgyPlan({
      cwd: tmpDir,
      task: 'Test plan',
      context: '',
      repoInfo: { isGit: true, track: 'pr_review', branch: 'main' },
      config: { agyBin: fakeBin, planModel: 'gemini-4-neon-xhigh', timeoutMs: 30_000 },
      onProgress: (m) => progress.push(m),
    });

    assert.equal(res.conversationId, 'conv-plan-1');
    assert.equal(res.structuredOutput.execution_mode, 'swarm_parallel');
    assert.ok(progress.some((p) => p.includes('扫描目录') && p.includes('/repo')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runAgyAudit uses fresh session on round 1 and --resume on round 2 rework', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-audit-test-'));
  try {
    const fakeBin = makeFakeAgyScript(tmpDir, `
      const args = process.argv.slice(2);
      const rIdx = args.indexOf('--resume');
      const resumed = rIdx >= 0 ? args[rIdx + 1] : '';
      const convId = resumed || 'conv-audit-fresh-1';
      console.log(JSON.stringify({
        event: 'result',
        result: {
          conversation_id: convId,
          status: 'SUCCESS',
          structured_output: {
            verdict: resumed ? 'PASS' : 'NEEDS_FIX',
            score: resumed ? 96 : 60,
            summary: resumed ? 'Resumed verified' : 'Fresh found issue',
            acceptance_check: [],
            issues: [],
            next_action: resumed ? 'deliver' : 'rework_targeted'
          }
        }
      }));
    `);

    const baseRun = {
      workDir: tmpDir,
      task: 'Fix bug',
      planConversationId: 'conv-plan-1',
      auditConversationId: null,
      auditRound: 1,
      plan: { summary: 's', execution_mode: 'swarm_parallel', interface_contracts: [], acceptance_criteria: [], global_verify_cmds: [] },
    };

    const r1 = await runAgyAudit({
      run: baseRun,
      verificationSummary: 'tests failed',
      executionNotes: '',
      diffInfo: { statusShort: '', diffStat: '', diffText: '+diff' },
      auditSessionMode: 'fresh',
      config: { agyBin: fakeBin, auditModel: 'gemini-4-neon-xhigh', timeoutMs: 30_000 },
    });
    assert.equal(r1.conversationId, 'conv-audit-fresh-1');
    assert.equal(r1.structuredOutput.verdict, 'NEEDS_FIX');

    const r2 = await runAgyAudit({
      run: { ...baseRun, auditRound: 2, auditConversationId: r1.conversationId },
      verificationSummary: 'tests passed',
      executionNotes: 'fixed',
      diffInfo: { statusShort: '', diffStat: '', diffText: '+fixed' },
      auditSessionMode: 'fresh',
      config: { agyBin: fakeBin, auditModel: 'gemini-4-neon-xhigh', timeoutMs: 30_000 },
    });
    assert.equal(r2.conversationId, 'conv-audit-fresh-1');
    assert.equal(r2.structuredOutput.verdict, 'PASS');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parseAgyUsageOutput parses official JSON envelope and orders 5h before weekly', () => {
  const sample = JSON.stringify({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        description: 'Quota desc',
        groups: [
          {
            name: 'Gemini Models',
            description: 'Gemini Neon...',
            buckets: [
              { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.1049, reset_time: '2026-12-28T03:42:05Z' },
              { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.675, reset_time: '2026-12-24T09:46:44Z' },
            ],
          },
        ],
      },
    },
  });
  const parsed = parseAgyUsageOutput(sample);
  assert.equal(parsed.groups.length, 1);
  assert.equal(parsed.groups[0].buckets[0].window, '5h');
  assert.equal(parsed.groups[0].buckets[0].remainingPercent, 68);
  assert.equal(parsed.groups[0].buckets[1].window, 'weekly');
  assert.equal(parsed.groups[0].buckets[1].remainingPercent, 10);

  const tsv = 'Gemini Models\tWeekly Limit Remaining\t10%\t2026-12-28T03:42:05Z\nGemini Models\tFive Hour Limit Remaining\t68%\t2026-12-24T09:46:44Z\n';
  const parsedTsv = parseAgyUsageOutput(tsv);
  assert.equal(parsedTsv.groups[0].buckets[0].window, '5h');
  assert.equal(parsedTsv.groups[0].buckets[0].remainingPercent, 68);
});

test('parseAgyModelsOutput groups model families and sorts reasoning efforts low->xhigh', () => {
  const sample = [
    'Fetching available models...',
    'gemini-4-neon-high\tGemini Neon (High)',
    'gemini-4-neon-xhigh\tGemini Neon (XHigh)',
    'gemini-4-neon-low\tGemini Neon (Low)',
    'gemini-4-neon-medium\tGemini Neon (Medium)',
    'claude-opus-5-5-high\tClaude Opus 5.5 (High)',
    'claude-opus-5-5-low\tClaude Opus 5.5 (Low)',
    'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
  ].join('\n');
  const parsed = parseAgyModelsOutput(sample);
  assert.equal(parsed.families.length, 3);
  const neon = parsed.families.find((f) => f.familyId === 'gemini-4-neon');
  assert.equal(neon.group, 'gemini');
  assert.deepEqual(neon.efforts.map((e) => e.effort), ['low', 'medium', 'high', 'xhigh']);
  const opus = parsed.families.find((f) => f.familyId === 'claude-opus-5-5');
  assert.equal(opus.group, 'claude');
  assert.deepEqual(opus.efforts.map((e) => e.effort), ['low', 'high']);
  const orch = parsed.families.find((f) => f.familyId === 'gemini-pro-orchestrator-neon');
  assert.equal(orch.efforts[0].effort, 'default');
});

test('Windows native compatibility: resolveAgyBin, buildAgyEnv, buildAgySpawnSpec, and read-only deny list', () => {
  const winHome = 'C:\\Users\\alice';
  const winLocalAppData = 'C:\\Users\\alice\\AppData\\Local';
  const existing = new Set([
    'C:\\Users\\alice\\AppData\\Local\\agy\\bin\\agy.exe',
    'C:\\Users\\alice\\custom\\agy.cmd',
    'C:\\Tools\\agy.cmd',
  ]);
  const existsSync = (p) => existing.has(p);

  // 1. Auto-discovers official Windows PowerShell installer path (%LOCALAPPDATA%\\agy\\bin\\agy.exe)
  assert.equal(
    resolveAgyBin('', {
      platform: 'win32',
      homedir: winHome,
      env: { LOCALAPPDATA: winLocalAppData, Path: 'C:\\Windows\\System32;C:\\Tools' },
      existsSync,
    }),
    'C:\\Users\\alice\\AppData\\Local\\agy\\bin\\agy.exe',
  );

  // 2. Falls back to PATH .cmd shim when official dir doesn't have agy.exe
  assert.equal(
    resolveAgyBin('', {
      platform: 'win32',
      homedir: winHome,
      env: { LOCALAPPDATA: 'C:\\Missing', Path: 'C:\\Windows\\System32;C:\\Tools' },
      existsSync,
    }),
    'C:\\Tools\\agy.cmd',
  );

  // 3. Configured path without extension resolves .cmd and expands ~\\
  assert.equal(
    resolveAgyBin('~\\custom\\agy', {
      platform: 'win32',
      homedir: winHome,
      env: {},
      existsSync,
    }),
    'C:\\Users\\alice\\custom\\agy.cmd',
  );

  // 4. buildAgyEnv uses ';' delimiter, preserves existing 'Path' key casing without duplicate PATH, strips SSH_*
  const winEnv = buildAgyEnv(
    {
      Path: 'C:\\Windows\\System32;C:\\Tools',
      LOCALAPPDATA: winLocalAppData,
      SSH_CONNECTION: '1.2.3.4 22',
    },
    { platform: 'win32', homedir: winHome },
  );
  assert.equal(winEnv.SSH_CONNECTION, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(winEnv, 'PATH'), false);
  assert.ok(winEnv.Path.startsWith('C:\\Users\\alice\\AppData\\Local\\agy\\bin;C:\\Users\\alice\\.local\\bin;C:\\Windows\\System32'));
  assert.equal(winEnv.Path.includes(':C:\\'), false);

  // 5. buildAgySpawnSpec spawns .exe directly (no cmd.exe), wraps .cmd safely via ComSpec /d /s /c
  const exeSpec = buildAgySpawnSpec('C:\\Users\\alice\\AppData\\Local\\agy\\bin\\agy.exe', ['usage', '--json'], {
    platform: 'win32',
    env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
  });
  assert.equal(exeSpec.command, 'C:\\Users\\alice\\AppData\\Local\\agy\\bin\\agy.exe');
  assert.deepEqual(exeSpec.args, ['usage', '--json']);
  assert.equal(exeSpec.windowsVerbatimArguments, false);

  const cmdSpec = buildAgySpawnSpec('C:\\Program Files\\agy\\agy.cmd', ['usage', '--json'], {
    platform: 'win32',
    env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
  });
  assert.equal(cmdSpec.command, 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(cmdSpec.args[0], '/d');
  assert.equal(cmdSpec.args[2], '/c');
  assert.equal(cmdSpec.windowsVerbatimArguments, true);
  assert.match(cmdSpec.args[3], /"C:\\Program Files\\agy\\agy\.cmd" usage --json/);

  // 6. Read-only deny rules include Windows destructive commands
  const ro = buildReadOnlySettings('C:\\Users\\alice\\repo');
  assert.ok(ro.permissions.deny.includes('command(del)'));
  assert.ok(ro.permissions.deny.includes('command(Remove-Item)'));
  assert.ok(ro.permissions.deny.includes('command(Set-Content)'));
});

test('wallDurationSeconds vs agyCumulativeDurationSeconds separation, observedReadFiles, and readonlyViolation detection', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-wall-test-'));
  try {
    const workDir = path.join(tmpDir, 'work');
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(workDir, 'a.txt'), 'v1');

    const fakeBin = makeFakeAgyScript(tmpDir, `
      const fs = require('node:fs');
      console.log(JSON.stringify({ event: 'init', conversation_id: 'conv-w1' }));
      console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: 'read_file', tool_info: { parameters: { Path: '${workDir.replace(/\\/g, '/')}/a.txt' } } } }));
      console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: 'view_file', tool_info: { parameters: { AbsolutePath: '${workDir.replace(/\\/g, '/')}/b.txt' } } } }));
      console.log(JSON.stringify({
        event: 'result',
        result: {
          conversation_id: 'conv-w1',
          status: 'SUCCESS',
          duration_seconds: 1913.455,
          structured_output: { ok: true }
        }
      }));
    `);
    const res = await runAgyStructured({
      agyBin: fakeBin,
      cwd: workDir,
      prompt: 'read files',
      model: 'gemini-4-hydrogen-low',
      schema: { type: 'object', properties: { ok: { type: 'boolean' } } },
      timeoutMs: 30_000,
    });
    assert.equal(res.agyCumulativeDurationSeconds, 1913.455);
    assert.equal(res.durationSource, 'wall');
    assert.ok(res.wallDurationSeconds >= 0 && res.wallDurationSeconds < 5);
    assert.equal(res.durationSeconds, res.wallDurationSeconds);
    assert.deepEqual(res.observedReadFiles, [path.join(workDir, 'a.txt'), path.join(workDir, 'b.txt')]);
    assert.equal(res.readonlyViolation.detected, false);

    // Fake CLI that mutates workspace during read-only run -> readonlyViolation detected
    const mutateBin = makeFakeAgyScript(tmpDir, `
      const fs = require('node:fs');
      fs.writeFileSync('${workDir.replace(/\\/g, '/')}/a.txt', 'MUTATED');
      console.log(JSON.stringify({
        event: 'result',
        result: {
          conversation_id: 'conv-w2',
          status: 'SUCCESS',
          duration_seconds: 1.2,
          structured_output: { ok: true }
        }
      }));
    `);
    const mutRes = await runAgyStructured({
      agyBin: mutateBin,
      cwd: workDir,
      prompt: 'mutate test',
      model: 'gemini-4-hydrogen-low',
      schema: { type: 'object', properties: { ok: { type: 'boolean' } } },
      timeoutMs: 30_000,
    });
    assert.equal(mutRes.readonlyViolation.detected, true);

    // Fingerprint helper direct check
    const fpBefore = captureWorkspaceWriteFingerprint(workDir);
    fs.writeFileSync(path.join(workDir, 'new-file.txt'), 'hi');
    const fpAfter = captureWorkspaceWriteFingerprint(workDir);
    assert.equal(compareWorkspaceWriteFingerprint(fpBefore, fpAfter).detected, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('cross-platform buildReadOnlySettings: inspect_plus vs strict, extraReadPaths, sensitive denies, and no deny command(*)', () => {
  const posixInspect = buildReadOnlySettings('/Users/alice/repo', {
    platform: 'darwin',
    extraReadPaths: ['/Users/alice/.dsh/agy-pilot/runs/ap-1'],
    readOnlyPolicy: 'inspect_plus',
    allowSshInspect: false,
  });
  assert.ok(!posixInspect.permissions.allow.includes('read_file(*)'));
  assert.ok(posixInspect.permissions.allow.includes('read_file(/Users/alice/repo/**)'));
  assert.ok(posixInspect.permissions.allow.includes('read_file(/Users/alice/.dsh/agy-pilot/runs/ap-1/**)'));
  assert.ok(posixInspect.permissions.allow.includes('command(*)'));
  assert.ok(posixInspect.permissions.deny.includes('read_file(**/.env)'));
  assert.ok(posixInspect.permissions.deny.includes('command(ssh)'));
  assert.ok(!posixInspect.permissions.deny.includes('command(*)'));
  assert.ok(posixInspect.permissions.deny.some((r) => r.includes('git') && r.includes('add|commit|push')));
  assert.ok(posixInspect.permissions.deny.some((r) => r.includes('sed') && r.includes('-i')));

  // allowSshInspect: true removes ssh/scp/rsync denies
  const posixSsh = buildReadOnlySettings('/Users/alice/repo', {
    platform: 'darwin',
    readOnlyPolicy: 'inspect_plus',
    allowSshInspect: true,
  });
  assert.equal(posixSsh.permissions.deny.includes('command(ssh)'), false);

  // strict POSIX uses read-only allowlist and denies python/node/bash
  const posixStrict = buildReadOnlySettings('/Users/alice/repo', {
    platform: 'darwin',
    readOnlyPolicy: 'strict',
    allowSshInspect: false,
  });
  assert.ok(!posixStrict.permissions.allow.includes('command(*)'));
  assert.ok(posixStrict.permissions.allow.includes('command(git diff)'));
  assert.ok(posixStrict.permissions.allow.some((r) => r.includes('regex:^git') && r.includes('diff')));
  assert.ok(posixStrict.permissions.deny.includes('command(python3)'));
  assert.ok(posixStrict.permissions.deny.includes('command(node)'));
  assert.ok(!posixStrict.permissions.deny.includes('command(*)'));

  // strict Windows uses full-line regex allowlist
  const winStrict = buildReadOnlySettings('C:\\Users\\alice\\repo', {
    platform: 'win32',
    readOnlyPolicy: 'strict',
    allowSshInspect: false,
  });
  assert.ok(!winStrict.permissions.allow.includes('command(*)'));
  assert.ok(winStrict.permissions.allow.every((r) => r.startsWith('read_file(') || r.startsWith('command(regex:')));
  assert.ok(winStrict.permissions.deny.some((r) => r.includes('ssh|scp|rsync')));
  assert.ok(winStrict.permissions.deny.some((r) => r.includes('python|python3|node')));
  assert.ok(!winStrict.permissions.deny.includes('command(*)'));
});

test('abort error codes: CLI_STATUS TIMEOUT -> HARD_TIMEOUT, caller timeout vs user abort classification', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-abort-test-'));
  try {
    const timeoutStatusBin = makeFakeAgyScript(tmpDir, `
      console.log(JSON.stringify({ event: 'result', result: { status: 'TIMEOUT', error: 'print timeout' } }));
    `);
    await assert.rejects(
      () => runAgyStructured({
        agyBin: timeoutStatusBin,
        cwd: tmpDir,
        prompt: 'x',
        model: 'gemini-4-hydrogen-low',
        schema: { type: 'object' },
        timeoutMs: 10_000,
      }),
      (err) => err.code === 'HARD_TIMEOUT',
    );

    const hangBin = makeFakeAgyScript(tmpDir, `
      setTimeout(() => {}, 10000);
    `);
    const ctrlCaller = new AbortController();
    setTimeout(() => ctrlCaller.abort(Object.assign(new Error('outer run_code timeout'), { name: 'TimeoutError' })), 50);
    await assert.rejects(
      () => runAgyStructured({
        agyBin: hangBin,
        cwd: tmpDir,
        prompt: 'x',
        model: 'gemini-4-hydrogen-low',
        schema: { type: 'object' },
        timeoutMs: 10_000,
        signal: ctrlCaller.signal,
        classifyAbort: (reason) => (/timeout/i.test(String(reason?.message || '')) ? { code: 'CALLER_TIMEOUT', detail: 'outer timeout' } : { code: 'USER_ABORT', detail: 'aborted' }),
      }),
      (err) => err.code === 'CALLER_TIMEOUT' && /900000/.test(err.message),
    );

    const ctrlUser = new AbortController();
    setTimeout(() => ctrlUser.abort(), 50);
    await assert.rejects(
      () => runAgyStructured({
        agyBin: hangBin,
        cwd: tmpDir,
        prompt: 'x',
        model: 'gemini-4-hydrogen-low',
        schema: { type: 'object' },
        timeoutMs: 10_000,
        signal: ctrlUser.signal,
        classifyAbort: () => ({ code: 'USER_ABORT', detail: 'user stop' }),
      }),
      (err) => err.code === 'USER_ABORT',
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v0.9.0 buildPlanPrompt and buildAuditPrompt include computeProfile, modelConstraints, project_init_dir, priorHandoff, and amendments', () => {
  const planPrompt = buildPlanPrompt({
    task: 'build math island',
    cwd: '/tmp/non-git',
    repoInfo: { isGit: false, track: 'non_git', branch: null },
    computeProfile: 'local_abundant',
    modelConstraints: [{ pattern: 'Qwen*', maxConcurrency: 1, allowGrandchildren: false, onRepeatedError: 'escalate_no_fallback', note: 'TP4' }],
    priorHandoff: { runId: 'ap-prev', completedWaves: [1, 2], lastAuditVerdict: 'PASS' },
  });
  assert.match(planPrompt, /local_abundant/);
  assert.match(planPrompt, /best_of_n/);
  assert.match(planPrompt, /project_init_dir/);
  assert.match(planPrompt, /pattern="Qwen\*"/);
  assert.match(planPrompt, /Prior Milestone Handoff/);
  assert.match(planPrompt, /ap-prev/);
  assert.match(planPrompt, /NO UNOWNED GLUE \/ FOUNDATION GAPS/);

  const auditPrompt = buildAuditPrompt({
    run: {
      workDir: '/tmp/wt',
      task: 'demo',
      plan: {
        summary: 'orig',
        execution_mode: 'swarm_parallel',
        interface_contracts: [],
        acceptance_criteria: ['orig-10-experts'],
        global_verify_cmds: ['echo orig'],
        tasks: [{ id: 'T1', wave: 1, owned_files: ['a.js'] }, { id: 'T2', wave: 2, owned_files: ['b.js'] }],
      },
      skippedTaskIds: ['T2'],
      amendments: [{ at: '2026-12-28T12:00:00Z', reason: 'MVP stop', droppedTaskIds: ['T2'], acceptance_criteria: ['mvp-ok'], global_verify_cmds: ['echo mvp'] }],
      waveCheckpoints: [{ wave: 1, commitSha: 'abcdef123456', changedFiles: ['a.js'], boundaryCheck: { outOfBoundsFiles: [] }, summary: 'w1 done' }],
      auditRound: 1,
    },
    verificationSummary: 'echo mvp -> 0',
    diffInfo: { status: 'ok', statusShort: 'M a.js', diffStat: '1 file', diffText: '+ok', manifest: { files: [] } },
    isReworkRound: false,
    boostMode: false,
  });
  assert.match(auditPrompt, /mvp-ok/);
  assert.doesNotMatch(auditPrompt, /orig-10-experts/);
  assert.match(auditPrompt, /Active Plan Amendments/);
  assert.match(auditPrompt, /Wave Checkpoint Log/);
  assert.match(auditPrompt, /abcdef12/);
});

test('v0.9.1 sanitizeCheckpointArtifactPaths blocks sensitive/traversal/symlink/disallowed files and builds visual comparison prompt', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cp-sanitize-'));
  try {
    const workDir = path.join(tmpBase, 'work');
    const outsideDir = path.join(tmpBase, 'outside');
    const refDir = path.join(tmpBase, 'refs');
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.mkdirSync(refDir, { recursive: true });

    fs.writeFileSync(path.join(workDir, 'shot1.png'), 'FAKEPNG');
    fs.writeFileSync(path.join(workDir, '.env'), 'SECRET=1\n');
    fs.writeFileSync(path.join(workDir, 'code.js'), 'console.log(1);\n');
    fs.writeFileSync(path.join(workDir, 'huge.png'), Buffer.alloc(64));
    fs.writeFileSync(path.join(outsideDir, 'secret-out.png'), 'OUTSIDE');
    fs.symlinkSync(path.join(outsideDir, 'secret-out.png'), path.join(workDir, 'escape-link.png'));
    fs.writeFileSync(path.join(refDir, 'frame_6.png'), 'FAKEREF');

    const san = sanitizeCheckpointArtifactPaths(
      [
        'shot1.png',
        '.env',
        'code.js',
        '../outside/secret-out.png',
        'escape-link.png',
        'huge.png',
        path.join(refDir, 'frame_6.png'),
      ],
      { workDir, maxBytes: 32 },
    );
    assert.ok(san.validPaths.includes(fs.realpathSync.native(path.join(workDir, 'shot1.png'))));
    assert.ok(san.validPaths.includes(fs.realpathSync.native(path.join(refDir, 'frame_6.png'))));
    assert.equal(san.validPaths.length, 2);
    const reasons = Object.fromEntries(san.rejectedPaths.map((r) => [r.path, r.reason]));
    assert.equal(reasons['.env'], 'sensitive_filename');
    assert.equal(reasons['code.js'], 'disallowed_extension');
    assert.equal(reasons['../outside/secret-out.png'], 'path_traversal');
    assert.equal(reasons['escape-link.png'], 'symlink_escape');
    assert.equal(reasons['huge.png'], 'file_too_large');
    assert.deepEqual(san.extraReadDirs, [fs.realpathSync.native(refDir)]);

    const promptVisual = buildCheckpointReviewPrompt({
      run: { workDir, task: 'Build 3D game', plan: { summary: 's', acceptance_criteria: ['3d'] } },
      wave: 4,
      trigger: 'milestone_artifacts',
      artifactPaths: san.validPaths,
      referencePaths: [fs.realpathSync.native(path.join(refDir, 'frame_6.png'))],
    });
    assert.match(promptVisual, /Visual verification is REQUIRED/);
    assert.match(promptVisual, /shot1\.png/);
    assert.match(promptVisual, /frame_6\.png/);
    assert.match(promptVisual, /CONTINUE/);

    const promptErr = buildCheckpointReviewPrompt({
      run: { workDir, task: 'Build 3D game', plan: { summary: 's' } },
      wave: 2,
      trigger: 'repeated_errors',
      errorContext: 'Qwen HTTP 500 x2',
    });
    assert.match(promptErr, /Qwen HTTP 500 x2/);
    assert.match(promptErr, /HALT/);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('v0.9.3 prompts enforce doc-after-impl, planning read dedup, dual-table visual rubric, visual artifact discovery, and readTelemetry', async () => {
  const planPrompt = buildPlanPrompt({
    task: 'Build CLI and lookdev polish',
    cwd: '/tmp/app',
    repoInfo: { isGit: true, track: 'generic_git', branch: 'main' },
    boostMode: true,
    computeProfile: 'local_abundant',
  });
  assert.match(planPrompt, /NO BLIND PARALLEL DOCS WITH IMPLEMENTATION/);
  assert.match(planPrompt, /PLANNING READ EFFICIENCY & DEDUPLICATION/);
  assert.match(planPrompt, /report\.json/);
  assert.match(planPrompt, /~10-25 high-signal files/);

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v093-runner-'));
  try {
    const workDir = path.join(tmpBase, 'work');
    fs.mkdirSync(path.join(workDir, 'reviews/dsh-wave1/screenshots'), { recursive: true });
    fs.mkdirSync(path.join(workDir, 'reviews/dsh-wave1/crops'), { recursive: true });
    fs.mkdirSync(path.join(workDir, 'web/public/textures'), { recursive: true });
    fs.mkdirSync(path.join(workDir, 'web/public'), { recursive: true });

    const changedFiles = ['web/public/textures/grass.png', 'web/public/favicon.png'];
    fs.writeFileSync(path.join(workDir, 'web/public/textures/grass.png'), 'TEX');
    fs.writeFileSync(path.join(workDir, 'web/public/favicon.png'), 'ICON');
    for (let i = 1; i <= 10; i++) {
      const rel = `reviews/dsh-wave1/screenshots/${String(i).padStart(2, '0')}-screen.png`;
      fs.writeFileSync(path.join(workDir, rel), 'SHOT');
      changedFiles.push(rel);
    }
    for (let i = 1; i <= 5; i++) {
      const rel = `reviews/dsh-wave1/crops/0${i}-closeup.png`;
      fs.writeFileSync(path.join(workDir, rel), 'CROP');
      changedFiles.push(rel);
    }

    const disc = discoverWaveVisualArtifacts({ workDir, changedFiles, maxPaths: 8 });
    assert.equal(disc.totalDiscovered, 15);
    assert.equal(disc.validPaths.length, 8);
    assert.equal(disc.validPaths.some((p) => /grass\.png|favicon\.png/.test(p)), false);
    assert.ok(disc.validPaths.filter((p) => p.includes('/crops/')).length === 4);
    assert.ok(disc.validPaths.filter((p) => p.includes('/screenshots/')).length === 4);

    const visPrompt = buildCheckpointReviewPrompt({
      run: { workDir, task: '3D polish', plan: { summary: 's' } },
      wave: 2,
      trigger: 'milestone_artifacts',
      artifactPaths: disc.validPaths,
    });
    assert.match(visPrompt, /baseline_regression/);
    assert.match(visPrompt, /absolute_ux_baseline/);
    assert.match(visPrompt, /穿模与重影/);
    assert.match(visPrompt, /空间净空与对齐/);
    assert.match(visPrompt, /底座与地面杂物/);

    // Verify runAgyStructured deduplicates active progress for same step_id and tracks duplicate reads across step_ids
    const fakeAgy = makeFakeAgyScript(
      tmpBase,
      `
const evs = [
  { event: 'init', conversation_id: 'conv-v093' },
  { event: 'step_update', step_update: { step_id: 's1', step_type: 'tool', state: 'ACTIVE', tool_name: 'read_file', tool_info: { parameters: { Path: '/tmp/report.json' } } } },
  { event: 'step_update', step_update: { step_id: 's1', step_type: 'tool', state: 'ACTIVE', tool_name: 'read_file', tool_info: { parameters: { Path: '/tmp/report.json' } } } },
  { event: 'step_update', step_update: { step_id: 's2', step_type: 'tool', state: 'ACTIVE', tool_name: 'read_file', tool_info: { parameters: { Path: '/tmp/report.json' } } } },
  { event: 'step_update', step_update: { step_id: 's3', step_type: 'tool', state: 'ACTIVE', tool_name: 'read_file', tool_info: { parameters: { Path: '/tmp/other.ts' } } } },
  { event: 'result', result: { status: 'SUCCESS', conversation_id: 'conv-v093', structured_output: { ok: true } } },
];
for (const e of evs) process.stdout.write(JSON.stringify(e) + '\\n');
`,
    );
    const progressMsgs = [];
    const res = await runAgyStructured({
      agyBin: fakeAgy,
      cwd: workDir,
      prompt: 'test',
      model: 'gemini-4-neon-xhigh',
      schema: { type: 'object' },
      checkReadonly: false,
      onProgress: (m) => progressMsgs.push(m),
    });
    const reportProgressCount = progressMsgs.filter((m) => m.includes('/tmp/report.json')).length;
    assert.equal(reportProgressCount, 2, 'duplicate ACTIVE frame for same step_id s1 should emit only once');
    assert.equal(res.readTelemetry.uniqueReadCount, 2);
    assert.equal(res.readTelemetry.totalReadCalls, 3);
    assert.deepEqual(res.readTelemetry.duplicateReadFiles, [{ target: '/tmp/report.json', count: 2 }]);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
