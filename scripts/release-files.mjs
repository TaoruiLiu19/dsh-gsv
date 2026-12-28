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
    // Bundled audio and documentation assets.
    'docs/images/novel-three-voices.mp3', 'docs/images/welcome-zh-cn.mp3',
    'docs/images/whalesong-ascii.gif',
    'docs/images/xijing/idle.webp', 'docs/images/xijing/wave.webp',
    'docs/images/xijing/sing.webp', 'docs/images/xijing/sleep.webp',
    'docs/images/xijing/dafeiyu/LICENSE', 'docs/images/xijing/dafeiyu/ASSET_LICENSE.md',
    'docs/images/xijing/dragon/LICENSE', 'docs/images/xijing/dragon/spritesheet.webp',
    ...['xijing','dafeiyu','dragon','claude','gemini'].map(name => 'docs/images/xijing/thumbs/' + name + '.png'),
    'docs/images/xijing/gemini/LICENSE', 'docs/images/xijing/gemini/NOTICE.md', 'docs/images/xijing/gemini/spritesheet.webp',
    'docs/images/xijing/claude/LICENSE', 'docs/images/xijing/claude/NOTICE.txt',
    ...['head_tilt_cute', 'wave_hi', 'sleepy', 'reading_book', 'happy', 'ojou_laugh',
      'question', 'tea', 'whale_plush', 'curtsy', 'heart_hands', 'sing']
      .map(name => 'docs/images/xijing/claude/chibi_' + name + '.png'),
    ...['idle-front', 'dense-idle', 'dense-wave', 'story-hum', 'inbetween-sleep', 'work-think', 'reactions']
      .map(sheet => 'docs/images/xijing/dafeiyu/' + sheet + '.webp'),
    'docs/images/read-button.png',
    'docs/images/floating-player.png',
    'docs/images/reading-before.wav', 'docs/images/reading-after.wav',
    'scripts/dsh_stream_api.py', 'scripts/gsv-lazy-featurizers.patch',
    'scripts/xijing-desktop.cjs',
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
    for (const [path] of body.matchAll(/docs\/images\/[\w.-]+\.(?:png|webp|gif|jpg|svg|wav)/gu)) files.add(path);
  }
  return [...files].sort();
}
