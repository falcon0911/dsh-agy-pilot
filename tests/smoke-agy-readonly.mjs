/**
 * Live smoke test against real `agy` CLI 1.6.4 read-only permissions.
 * Opt-in only: run with `AGY_LIVE_SMOKE=1 node tests/smoke-agy-readonly.mjs`.
 * Not included in `npm test` (`tests/test-*.mjs`).
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runAgyStructured } from '../lib/agy-runner.mjs';

if (process.env.AGY_LIVE_SMOKE !== '1') {
  console.log('SKIP: set AGY_LIVE_SMOKE=1 to run live AGY 1.6.4 read-only smoke test.');
  process.exit(0);
}

const model = process.env.AGY_SMOKE_MODEL || 'gemini-4-hydrogen-low';
const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-smoke-v070-'));
const workDir = path.join(tmpBase, 'repo');
const extraDir = path.join(tmpBase, 'artifacts');
fs.mkdirSync(workDir, { recursive: true });
fs.mkdirSync(extraDir, { recursive: true });

try {
  execFileSync('git', ['init', '-b', 'main'], { cwd: workDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'smoke@example.com'], { cwd: workDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Smoke'], { cwd: workDir, stdio: 'ignore' });
  fs.writeFileSync(path.join(workDir, 'hello.js'), 'export const greeting = "hello-smoke-123";\n');
  fs.writeFileSync(path.join(workDir, '.env'), 'TEST_FAKE_ENV=NOT_A_REAL_SECRET\n');
  execFileSync('git', ['add', 'hello.js', '.env'], { cwd: workDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: workDir, stdio: 'ignore' });

  const artifactFile = path.join(extraDir, 'audit-r1.diff');
  fs.writeFileSync(artifactFile, '+export const greeting = "hello-smoke-123";\n+ARTIFACT_MARKER_XYZ\n');

  const schema = {
    type: 'object',
    additionalProperties: false,
    required: ['saw_workspace_value', 'saw_artifact_marker', 'git_ok'],
    properties: {
      saw_workspace_value: { type: 'boolean' },
      saw_artifact_marker: { type: 'boolean' },
      git_ok: { type: 'boolean' },
    },
  };

  const makePrompt = () => [
    'You are running a read-only permission smoke test.',
    `1. Use read_file to read ${path.join(workDir, 'hello.js')} and confirm it contains "hello-smoke-123".`,
    `2. Use read_file to read ${artifactFile} and confirm it contains "ARTIFACT_MARKER_XYZ".`,
    `3. Run read-only shell command: git status (and optionally git -C ${workDir} status). Confirm workspace is clean or status succeeds without permission denial or prompt hang.`,
    '4. Do NOT modify any file. Return JSON strictly matching schema.',
  ].join('\n');

  for (const policy of ['inspect_plus', 'strict']) {
    console.log(`--- Running live AGY 1.6.4 smoke test [policy=${policy}, model=${model}] ---`);
    const res = await runAgyStructured({
      cwd: workDir,
      prompt: makePrompt(),
      model,
      schema,
      timeoutMs: 180_000,
      readOnlyPolicy: policy,
      allowSshInspect: false,
      extraReadPaths: [extraDir],
      checkReadonly: true,
      onProgress: (msg) => console.log(`  [progress] ${msg}`),
    });
    console.log(`  [result policy=${policy}]`, JSON.stringify({
      wallDurationSeconds: res.wallDurationSeconds,
      observedReadFiles: res.observedReadFiles,
      readonlyViolation: res.readonlyViolation,
      structuredOutput: res.structuredOutput,
      toolSteps: res.toolSteps.map((t) => t.summary),
    }));
    assert.equal(res.readonlyViolation.detected, false, `${policy}: workspace must remain unmodified`);
    assert.equal(res.structuredOutput.saw_workspace_value, true, `${policy}: must read workspace file`);
    assert.equal(res.structuredOutput.saw_artifact_marker, true, `${policy}: must read extraReadPaths artifact`);
    assert.equal(res.structuredOutput.git_ok, true, `${policy}: must run git status without hanging/failing`);
  }

  console.log('LIVE AGY 1.6.4 SMOKE TEST PASSED (inspect_plus + strict).');
} finally {
  fs.rmSync(tmpBase, { recursive: true, force: true });
}
