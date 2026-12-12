import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const repo = resolve(import.meta.dirname, '..');
const pnpm = process.env.npm_execpath;
if (!pnpm || !/\.(?:[cm]?js|exe)$/i.test(pnpm)) {
  throw new Error('Run this task with pnpm test:package or pnpm test:release');
}

function run(command, args, options = {}) {
  const child = spawnSync(command, args, { cwd: repo, stdio: 'inherit', windowsHide: true, ...options });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(`Command exited with ${child.status ?? child.signal}`);
}

function packageManager(args, options) {
  if (/\.exe$/i.test(pnpm)) run(pnpm, args, options);
  else run(process.execPath, [pnpm, ...args], options);
}

const root = mkdtempSync(join(tmpdir(), 'dsh-gsv-package-'));
const offline = process.argv.includes('--offline');
try {
  if (!offline) {
    run(process.execPath, ['scripts/build.mjs', 'clean']);
    assert.equal(existsSync(join(repo, 'lib')), false);
  }
  // The prepare lifecycle builds and verifies the same files that pack reads.
  packageManager(['pack', '--pack-destination', root]);
  const archives = readdirSync(root).filter(name => name.endsWith('.tgz'));
  assert.equal(archives.length, 1);
  const tarball = join(root, archives[0]);
  run(process.execPath, ['scripts/test-package.mjs', tarball]);

  if (!offline) testHost(tarball);
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}

function testHost(tarball) {
  let harness = process.env.DSH_GSV_TEST_HARNESS;
  if (!harness) {
    const runtime = join(root, 'runtime');
    mkdirSync(runtime);
    writeFileSync(join(runtime, 'package.json'), JSON.stringify({ private: true }));
    packageManager(['add', '@deepseek-ai/dsh@' + (process.env.DSH_TEST_VERSION || '0.3.0-rc.1'), '--ignore-scripts'], { cwd: runtime });
    harness = join(runtime, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
  }
  run(process.execPath, ['--test', 'tests/harness.test.mjs'], {
    env: { ...process.env, DSH_GSV_TEST_HARNESS: resolve(harness), DSH_GSV_TEST_TARBALL: tarball },
  });
}
