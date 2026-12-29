import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildRepoMap } from '../lib/repo-map.mjs';

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

test('buildRepoMap extracts tree, package manifest, README headings, git log, and excludes sensitive/excluded/symlinks', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-repomap-test-'));
  try {
    const repo = path.join(tmpBase, 'repo');
    const outside = path.join(tmpBase, 'outside');
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.mkdirSync(path.join(repo, 'deep', 'l1', 'l2', 'l3', 'l4'), { recursive: true });

    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({
      name: 'demo-pkg',
      version: '1.2.3',
      type: 'module',
      scripts: { test: 'node --test', build: 'node build.js' },
      dependencies: { foo: '1.0.0' },
    }));
    fs.writeFileSync(path.join(repo, 'README.md'), '# Demo Title\n\nIntro\n\n## Features\n- a\n\n### Deep\n');
    fs.writeFileSync(path.join(repo, 'src', 'index.js'), 'export const x = 1;\n');
    fs.writeFileSync(path.join(repo, '.env'), 'FAKE_SECRET_SHOULD_NOT_APPEAR=1\n');
    fs.writeFileSync(path.join(repo, 'cert.pem'), 'FAKE_PEM_SHOULD_NOT_APPEAR\n');
    fs.writeFileSync(path.join(repo, 'node_modules', 'pkg', 'index.js'), 'ignored\n');
    fs.writeFileSync(path.join(repo, 'deep', 'l1', 'l2', 'l3', 'l4', 'too-deep.txt'), 'beyond maxDepth=3\n');
    fs.writeFileSync(path.join(outside, 'ext.txt'), 'outside\n');
    fs.symlinkSync(outside, path.join(repo, 'link-dir'));

    git(['init', '-b', 'main'], repo);
    git(['config', 'user.email', 't@e.com'], repo);
    git(['config', 'user.name', 'T'], repo);
    git(['add', 'package.json', 'README.md', 'src/index.js'], repo);
    git(['commit', '-m', 'initial commit subject'], repo);

    const res = buildRepoMap(repo, { maxDepth: 3, maxEntries: 120, maxChars: 4500 });
    assert.equal(res.ok, true);
    assert.match(res.text, /### Workspace Tree/);
    assert.match(res.text, /src\//);
    assert.match(res.text, /index\.js/);
    assert.match(res.text, /package\.json: name=demo-pkg \| version=1\.2\.3/);
    assert.match(res.text, /scripts=\[test, build\]/);
    assert.match(res.text, /README headings: # Demo Title \| ## Features \| ### Deep/);
    assert.match(res.text, /branch=main/);
    assert.match(res.text, /initial commit subject/);

    // Excluded / sensitive / symlink / beyond depth must not appear
    assert.doesNotMatch(res.text, /node_modules/);
    assert.doesNotMatch(res.text, /\.env/);
    assert.doesNotMatch(res.text, /cert\.pem/);
    assert.doesNotMatch(res.text, /link-dir/);
    assert.doesNotMatch(res.text, /ext\.txt/);
    assert.doesNotMatch(res.text, /too-deep\.txt/);

    // Budget truncation check
    const tiny = buildRepoMap(repo, { maxChars: 80, maxEntries: 5 });
    assert.equal(tiny.ok, true);
    assert.equal(tiny.stats.truncated, true);
    assert.ok(tiny.text.length <= 160);
    assert.match(tiny.text, /REPO MAP TRUNCATED/);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('v0.9.3 buildRepoMap surfaces immediate child package.json when root has none', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-repomap-subpkg-'));
  try {
    const repo = path.join(tmpBase, 'app-root');
    fs.mkdirSync(path.join(repo, 'web'), { recursive: true });
    fs.writeFileSync(
      path.join(repo, 'web', 'package.json'),
      JSON.stringify({ name: 'demo-app-web', version: '2.0.0', scripts: { build: 'vite build', test: 'node --test' } }),
    );
    const res = buildRepoMap(repo);
    assert.equal(res.ok, true);
    assert.match(res.text, /web\/package\.json: name=demo-app-web \| version=2\.0\.0/);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
