import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { applyEnginePatch } from '../lib/setup.js';

// Recreate only the original lines referenced by the packaged patch. No checkout or pip required.
async function seedBuild(build) {
  const patch = await readFile(new URL('../scripts/gsv-lazy-featurizers.patch', import.meta.url), 'utf8');
  const targets = ['gsv_tts/GPT_SoVITS/Featurizer/cnhubert.py', 'gsv_tts/GPT_SoVITS/Featurizer/cnroberta.py', 'pyproject.toml'];
  for (const target of targets) {
    const file = join(build, target);
    const diff = patch.split('--- a/' + target)[1].split('diff --git ')[0];
    const lines = [];
    let index;
    for (const line of diff.split(/\r?\n/u)) {
      const hunk = line.match(/^@@ -(\d+)/u);
      if (hunk) index = Number(hunk[1]) - 1;
      else if (index !== undefined && /^[ -]/u.test(line)) lines[index++] = line.slice(1);
    }
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, lines.join('\n') + '\n');
  }
}

async function temporaryBuild(t) {
  const root = await mkdtemp(join(tmpdir(), 'dsh gsv patch '));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 2 }));
  const build = join(root, 'GSV-TTS-Lite', '.gsv-wheel-测试');
  await seedBuild(build);
  return { root, build };
}

test('托管安装在 Git 工程内仅修改 GSV 临时构建副本', async t => {
  const { root, build } = await temporaryBuild(t);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  execFileSync('git', ['init', '--quiet'], { cwd: root, env, windowsHide: true });
  await writeFile(join(root, 'pyproject.toml'), 'parent\n');
  await applyEnginePatch(build, t.signal);
  assert.equal(await readFile(join(root, 'pyproject.toml'), 'utf8'), 'parent\n');
  assert.match(await readFile(join(build, 'pyproject.toml'), 'utf8'), /^version = "0\.4\.7\+dsh\.1"$/mu);
  const folder = join(build, 'gsv_tts', 'GPT_SoVITS', 'Featurizer');
  assert.match(await readFile(join(folder, 'cnhubert.py'), 'utf8'), /^        from transformers import HubertModel/mu);
  assert.match(await readFile(join(folder, 'cnroberta.py'), 'utf8'), /^            from transformers import AutoModelForMaskedLM/mu);
});

test('临时构建与上游源码不匹配时停止安装，避免留下部分生效的补丁', async t => {
  const { build } = await temporaryBuild(t);
  await writeFile(join(build, 'gsv_tts', 'GPT_SoVITS', 'Featurizer', 'cnroberta.py'), '# incompatible\n');
  await assert.rejects(applyEnginePatch(build, t.signal), /cnroberta\.py/u);
  assert.match(await readFile(join(build, 'pyproject.toml'), 'utf8'), /^version = "0\.4\.7"$/mu);
  const hubert = await readFile(join(build, 'gsv_tts', 'GPT_SoVITS', 'Featurizer', 'cnhubert.py'), 'utf8');
  assert.match(hubert, /^from transformers import \($/mu);
});
