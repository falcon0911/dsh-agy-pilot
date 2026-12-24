import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildAgyEnv, extractJsonFallback, parseAgyModelsOutput, parseAgyUsageOutput, runAgyPlan, runAgyAudit } from '../lib/agy-runner.mjs';

function makeFakeAgyScript(dir, scriptBody) {
  const file = path.join(dir, 'fake-agy');
  fs.writeFileSync(file, `#!/usr/bin/env node\n${scriptBody}\n`, { mode: 0o755 });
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

test('runAgyPlan streams progress, strips SSH env, and parses structured_output', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-runner-test-'));
  try {
    const fakeBin = makeFakeAgyScript(tmpDir, `
      const args = process.argv.slice(2);
      if (process.env.SSH_CONNECTION || process.env.SSH_CLIENT || process.env.SSH_TTY) {
        process.stderr.write('SSH env leaked!\\n');
        process.exit(2);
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
