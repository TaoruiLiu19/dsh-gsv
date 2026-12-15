import { readFileSync, existsSync, globSync, lstatSync } from 'node:fs'
import { matchesGlob, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { releaseFiles } from './release-files.mjs'

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))

const failures = []
if (!pkg.dsh?.bundle?.patch) failures.push('dsh.bundle.patch is missing — plugin is not installable via dsh plugin add')
if (!Array.isArray(pkg.keywords) || !pkg.keywords.includes('dsh-plugin')) failures.push('keywords must include "dsh-plugin" for marketplace discovery')
if (!pkg.repository?.url) failures.push('repository.url is missing')
if (!pkg.homepage) failures.push('homepage is missing')
if (!pkg.bugs?.url) failures.push('bugs.url is missing')
if (!pkg.license) failures.push('license is missing')

// DSH 兼容性：宿主优先用 engines.dsh 判定，缺失会被当作无要求或直接禁用。
if (typeof pkg.engines?.dsh !== 'string' || pkg.engines.dsh.trim() === '') {
  failures.push('engines.dsh is missing — the host cannot verify this plugin against the running DSH version')
}
if (pkg.engines?.node !== '^24.9.0 || >=26.13.1') {
  failures.push('engines.node must support Node 24.9.0 for DSH 0.2.2 and newer DSH runtimes')
}
const dshTools = pkg.peerDependencies?.['@deepseek-ai/dsh-tools']
if (typeof dshTools !== 'string' || !['^0.2.2-rc.1', '^0.3.0-rc.1'].every(range => dshTools.split(' || ').includes(range))) {
  failures.push(`peerDependencies["@deepseek-ai/dsh-tools"] must include DSH 0.2.2 and 0.3 RC support (found ${JSON.stringify(dshTools)})`)
}

// 客户端 bundle 契约：platform=web、入口存在、inject 只列已存在的宿主包。
if (pkg.dsh?.client?.platform !== 'web') failures.push('dsh.client.platform must be "web"')
if (!Array.isArray(pkg.dsh?.client?.inject) || pkg.dsh.client.inject.length === 0) {
  failures.push('dsh.client.inject is missing — the client bundle would load before its services')
}
if (Array.isArray(pkg.dsh?.client?.inject) && pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-runtime')) {
  failures.push('dsh.client.inject still references the removed @deepseek-ai/dsh-client-runtime package')
}
for (const file of ['client.js', 'client.d.ts']) {
  const target = resolve(root, 'lib', file);
  if (!existsSync(target)) failures.push(`lib/${file} is missing — run the build first`);
  else if (!readFileSync(target).equals(readFileSync(resolve(root, 'client', file)))) {
    failures.push(`lib/${file} does not match its source — run the build again`);
  }
}
// The local preview archive must match pnpm pack. A linked release must also
// use the current tag. Local builds do not require a pre-existing release.
for (const guide of ['README.md', 'README_EN.md']) {
  const text = readFileSync(resolve(root, guide), 'utf8')
  const archive = `${pkg.name}-${pkg.version}.tgz`
  for (const [, file] of text.matchAll(/dsh plugin --profile \S+ add ["']?\.\/([^\s"']+\.tgz)/gu)) {
    if (file !== archive || (text.includes('/releases/download/') && !text.includes(`/releases/download/v${pkg.version}/${archive})`))) {
      failures.push(`${guide}: match the local install command and release link to ${archive}`)
    }
  }
}

const expected = new Set(releaseFiles(root));
for (const asset of expected) {
  const stat = lstatSync(resolve(root, asset), { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size === 0) failures.push(`${asset} is missing, empty or not a regular file`);
  if (!['package.json', 'LICENSE'].includes(asset) && !pkg.files?.some(entry => matchesGlob(asset, entry))) {
    failures.push(`${asset} is missing from package.json files`);
  }
}
for (const asset of globSync(pkg.files, { cwd: root })) {
  const file = asset.replaceAll('\\', '/');
  if (!expected.has(file)) failures.push('Unexpected release file or directory: ' + file);
}

if (failures.length) {
  console.error(`[verify-manifest] ${failures.length} issue(s):`)
  for (const f of failures) console.error(`  - ${f}`)
  process.exit(1)
}
console.log(`[verify-manifest] OK: ${pkg.name}@${pkg.version} metadata and required files verified`)
