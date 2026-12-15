// Merge the market's voices.json into the bundled manifest without ever
// granting trust to an unreviewed entry. A voice keeps `trusted: true` only
// when the already-bundled entry is unchanged; unknown voices start untrusted.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ID_RE = /^[a-z0-9][a-z0-9-_]*$/;
const SHA_RE = /^[0-9a-f]{64}$/;

/** Mirror the structural checks in src/voice-registry.ts for standalone CI use. */
export function validateVoiceManifest(raw) {
  const manifest = raw;
  const errors = [];
  if (!manifest || typeof manifest !== 'object') throw new Error('清单格式错误：非对象');
  if (manifest.schema !== 1) errors.push(`schema 必须为 1（实际 ${String(manifest.schema)}）`);
  if (typeof manifest.version !== 'string' || !manifest.version) errors.push('缺少 version');
  if (!Array.isArray(manifest.voices)) {
    errors.push('缺少 voices 数组');
  } else {
    const ids = new Set();
    const names = new Set();
    for (const [index, voice] of manifest.voices.entries()) {
      const where = `voices[${index}]`;
      if (!voice || typeof voice !== 'object') {
        errors.push(`${where} 非对象`);
        continue;
      }
      if (typeof voice.id !== 'string' || !ID_RE.test(voice.id)) {
        errors.push(`${where}.id 非法（须匹配 ${ID_RE}）`);
      } else if (ids.has(voice.id)) {
        errors.push(`${where}.id 重复: ${voice.id}`);
      } else {
        ids.add(voice.id);
      }
      if (typeof voice.name !== 'string' || !voice.name.trim()) {
        errors.push(`${where}.name 缺失`);
      } else if (names.has(voice.name)) {
        errors.push(`${where}.name 重复: ${voice.name}`);
      } else {
        names.add(voice.name);
      }
      if (typeof voice.license !== 'string' || !voice.license) errors.push(`${where}.license 缺失`);
      if (typeof voice.speaker !== 'string' || !voice.speaker.startsWith('https://')) {
        errors.push(`${where}.speaker 必须为 https:// 直链`);
      }
      if (typeof voice.prompt !== 'string' || !voice.prompt.startsWith('https://')) {
        errors.push(`${where}.prompt 必须为 https:// 直链`);
      }
      if (!voice.sha256 || typeof voice.sha256.speaker !== 'string' || !SHA_RE.test(voice.sha256.speaker)) {
        errors.push(`${where}.sha256.speaker 非法`);
      }
      if (!voice.sha256 || typeof voice.sha256.prompt !== 'string' || !SHA_RE.test(voice.sha256.prompt)) {
        errors.push(`${where}.sha256.prompt 非法`);
      }
      if (voice.trusted !== undefined && typeof voice.trusted !== 'boolean') {
        errors.push(`${where}.trusted 必须为布尔值`);
      }
    }
  }
  if (errors.length) throw new Error('清单校验失败：' + errors.join('；'));
  return manifest;
}

function trustIdentity(voice) {
  return JSON.stringify([
    voice.id, voice.name, voice.author ?? null, voice.license, voice.speaker, voice.prompt,
    voice.promptText ?? null, voice.sizeBytes ?? null, voice.sha256?.speaker, voice.sha256?.prompt,
  ]);
}

export function mergeVoiceManifests(currentRaw, remoteRaw) {
  const current = validateVoiceManifest(currentRaw);
  const remote = validateVoiceManifest(remoteRaw);
  // A lagging mirror must not silently restore a known-bad transcript.
  const numeric = /^\d+\.\d+\.\d+$/;
  if (numeric.test(current.version) && numeric.test(remote.version)
      && current.version.localeCompare(remote.version, 'en', { numeric: true }) > 0) {
    throw new Error('拒绝回退音色清单版本 ' + current.version + ' → ' + remote.version);
  }
  const previous = new Map(current.voices.map((voice) => [voice.id, voice]));
  const voices = remote.voices.map((voice) => {
    const old = previous.get(voice.id);
    const trusted = old?.trusted === true && trustIdentity(old) === trustIdentity(voice);
    return { ...voice, trusted };
  });
  const remoteIds = new Set(remote.voices.map((voice) => voice.id));
  // The manifest-level `trusted` flag is legacy; neither side may grant it.
  const merged = { schema: current.schema, version: remote.version, voices };
  return {
    manifest: merged,
    added: remote.voices.filter((voice) => !previous.has(voice.id)).length,
    removed: current.voices.filter((voice) => !remoteIds.has(voice.id)).length,
  };
}

function main() {
  const [remotePath, currentPath, outputPath = currentPath] = process.argv.slice(2);
  if (!remotePath || !currentPath) {
    console.error('usage: node scripts/merge-voices.mjs <remote.json> <bundled.json> [output.json]');
    process.exit(2);
  }
  const { manifest, added, removed } = mergeVoiceManifests(
    JSON.parse(readFileSync(currentPath, 'utf8')),
    JSON.parse(readFileSync(remotePath, 'utf8')),
  );
  writeFileSync(outputPath, JSON.stringify(manifest, null, 2) + '\n');
  const trusted = manifest.voices.filter((voice) => voice.trusted).length;
  console.log(`[merge-voices] ${manifest.voices.length} voices, ${added} added, ${removed} removed, ${trusted} trusted`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
