import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Derive the expected package from sources, independently of the packer's file
// selection. A deleted or renamed module must not survive in a release archive.
export function releaseFiles(root) {
  const files = new Set([
    'package.json', 'LICENSE', 'README.md', 'README_EN.md', 'GUIDE.md', 'GUIDE_EN.md',
    'CHANGELOG.md', 'CHANGELOG_EN.md',
    'cordis.patch.yml', 'lib/client.js', 'lib/client.d.ts', 'docs/PUBLISHING.md', 'docs/VOICE_MARKET.md',
    'docs/voices.json',
    // Runtime artwork and every screenshot referenced by the README or guide.
    'docs/images/narration-ferry.webp', 'docs/images/novel-three-voices.mp3', 'docs/images/welcome-zh-cn.mp3',
    'docs/images/readme-cover.webp', 'docs/images/narration-studio.png', 'docs/images/read-button.png',
    'docs/images/floating-player.png', 'docs/images/settings-voice.png', 'docs/images/engine-running.png',
    'docs/images/voice-market.png', 'docs/images/reading-before.wav', 'docs/images/reading-after.wav',
    'scripts/dsh_stream_api.py', 'scripts/gsv-lazy-featurizers.patch',
    'scripts/gsv-constraints.txt', 'scripts/gsv-requirements.txt',
  ]);
  for (const path of globSync('**/*.ts', { cwd: join(root, 'src') })) {
    if (path.endsWith('.d.ts')) continue;
    const stem = path.replaceAll('\\', '/').slice(0, -3);
    files.add('lib/' + stem + '.js');
    files.add('lib/' + stem + '.d.ts');
  }
  for (const readme of ['README.md', 'README_EN.md', 'GUIDE.md', 'GUIDE_EN.md']) {
    const body = readFileSync(join(root, readme), 'utf8');
    for (const [path] of body.matchAll(/docs\/images\/[\w.-]+\.(?:png|webp|jpg|svg|wav)/gu)) files.add(path);
  }
  return [...files].sort();
}
