// Only run against a locally built release. The entry points are executed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { releaseFiles } from './release-files.mjs';

if (!process.argv[2]) throw new Error('Usage: node scripts/test-package.mjs <local-package.tgz>');
const archive = resolve(process.argv[2]);
const repo = resolve(import.meta.dirname, '..');
const manifest = dir => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
const source = manifest(repo);
const options = { encoding: 'utf8', windowsHide: true };
// Git Bash's GNU tar treats a Windows drive letter as a remote host.
const tar = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
const files = releaseFiles(repo);
const list = execFileSync(tar, ['-tzf', archive], options).trim().split(/\r?\n/);
assert.deepEqual(list.sort(), files.map(file => 'package/' + file), 'Packed files do not match the release list');
const entries = execFileSync(tar, ['-tvzf', archive], options).trim().split(/\r?\n/);
assert.ok(entries.length === files.length && entries.every(entry => entry.startsWith('-')), 'Expected regular files only');

const root = mkdtempSync(join(tmpdir(), 'dsh-gsv-smoke-'));
try {
  execFileSync(tar, ['-xzf', archive, '-C', root], options);
  const unpacked = join(root, 'package');
  const pkg = manifest(unpacked);
  for (const key of ['name', 'version', 'main', 'types', 'type', 'exports', 'dsh', 'engines', 'dependencies', 'peerDependencies']) {
    assert.deepEqual(pkg[key], source[key], 'Unexpected packaged metadata: ' + key);
  }
  for (const file of files) {
    if (file === 'package.json') continue; // Package managers normalize this file.
    const content = readFileSync(join(unpacked, file));
    assert.ok(content.equals(readFileSync(join(repo, file))), 'Outdated file: ' + file);
    if (!file.endsWith('.md')) continue;
    // The npm archive omits sources, unrelated artwork and test fixtures. Check local
    // links in the distributed guides without contacting any external site.
    for (const [, link] of content.toString('utf8').matchAll(/(?:\]\(|\s(?:src|srcset|href)=["'])([^)"'\s]+)/gu)) {
      const path = link.split(/[?#]/u)[0];
      if (!path || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(path)) continue;
      const target = posix.join(posix.dirname(file), decodeURIComponent(path));
      assert.ok(files.includes(target), `Missing file in package: ${file} links to ${target}`);
    }
  }

  // Redirect only declared external dependencies to the existing installation.
  // No directory links or administrative privileges are required on Windows.
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { readFileSync } from 'node:fs';
    import { registerHooks } from 'node:module';
    const { name, dependencies, peerDependencies } = JSON.parse(readFileSync('package.json', 'utf8'));
    const external = Object.keys({ ...dependencies, ...peerDependencies });
    const origin = new URL('./', import.meta.url).href;
    registerHooks({
      resolve(specifier, context, next) {
        if (context.parentURL?.startsWith(origin) &&
            external.some(id => specifier === id || specifier.startsWith(id + '/'))) {
          return next(specifier, { ...context, parentURL: process.argv[1] });
        }
        return next(specifier, context);
      },
    });
    const server = await import(name);
    assert.equal(server.name, name);
    assert.equal(typeof server.apply, 'function');
    assert.ok(server.Config);
    const { bundledManifestPath, validateManifest } = await import('./lib/voice-registry.js');
    const registry = validateManifest(JSON.parse(readFileSync(bundledManifestPath(), 'utf8')));
    assert.ok(registry.voices.length);
    let client;
    globalThis.window = { __ModuleLoader__: { load: value => { client = value; } } };
    await import(name + '/client');
    assert.equal(client.id, name);
    assert.equal(typeof client.factory, 'function');
  `, pathToFileURL(join(repo, 'package.json')).href], { cwd: unpacked, stdio: 'inherit', windowsHide: true });
  console.log(`[test-package] OK: ${pkg.name}@${pkg.version}, ${files.length} files, server, client and voice catalog`);
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
