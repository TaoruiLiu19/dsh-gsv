import { crc32, deflateRawSync } from 'node:zlib';

export function zipFixture(files) {
  const local = [];
  const directory = [];
  let offset = 0;
  for (const [name, content] of files) {
    const filename = Buffer.from(name);
    const payload = Buffer.from(content);
    const compressed = name === 'mimetype' ? payload : deflateRawSync(payload);
    const method = name === 'mimetype' ? 0 : 8;
    const hash = crc32(payload);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6);
    header.writeUInt16LE(method, 8);
    header.writeUInt32LE(hash, 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(payload.length, 22);
    header.writeUInt16LE(filename.length, 26);
    local.push(header, filename, compressed);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    header.copy(entry, 6, 4, 28);
    entry.writeUInt32LE(offset, 42);
    directory.push(entry, filename);
    offset += header.length + filename.length + compressed.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, central, end]);
}

const container = '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';
const prefix = [['mimetype', 'application/epub+zip'], ['META-INF/container.xml', container]];
export const epubTestPng = { extension: 'png', data: Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAACQAAAAwCAIAAAD2JU9CAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAL0lEQVR4nO3NMQ0AAAgDsPlDFc7ngoM06d9M9kxkMplMJpPJZDKZTCaTyWQy2eesGIdhTM9sXx8AAAAASUVORK5CYII=', 'base64') };
export const epubTestJpeg = { extension: 'jpg', data: Buffer.from(
  '/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYxLjE5LjEwMAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQoKCgwMCwsODg4RERT/xABNAAEBAAAAAAAAAAAAAAAAAAAABwEBAQEAAAAAAAAAAAAAAAAAAAUGEAEAAAAAAAAAAAAAAAAAAAAAEQEAAAAAAAAAAAAAAAAAAAAA/8AAEQgAMAAkAwEiAAIRAAMRAP/aAAwDAQACEQMRAD8AkgDaLYAAAAAAAAAAAAAAAD//2Q==', 'base64') };

function coverItem(cover, properties = '') {
  return cover ? `<item id="cover" href="art/封面%20图.${cover.extension}" media-type="image/${cover.extension === 'jpg' ? 'jpeg' : 'png'}"${properties}/>` : '';
}

export function epub3Fixture({ encrypted = false, cover, encryptedCover = false } = {}) {
  return zipFixture([...prefix,
    ['META-INF/encryption.xml', `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><EncryptedData xmlns="http://www.w3.org/2001/04/xmlenc#"><CipherData><CipherReference URI="${encrypted ? 'OPS/章%20节.xhtml'
      : encryptedCover && cover ? `OPS/art/封面%20图.${cover.extension}` : 'OPS/fonts/book.otf'}"/></CipherData></EncryptedData></encryption>`],
    ['OPS/book.opf', `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0">
      <metadata><dc:title id="subtitle">海上故事</dc:title><dc:title id="main">渡口夜航</dc:title>
        <meta refines="#main" property="title-type">main</meta></metadata><manifest>
        <item id="appendix" href="notes.xhtml" media-type="application/xhtml+xml"/>
        <item id="text" href="章%20节.xhtml" media-type="application/xhtml+xml"/>
        <item id="toc" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
        <item id="continued" href="page.xhtml" media-type="application/xhtml+xml"/>
        ${coverItem(cover, ' properties="cover-image"')}
      </manifest><spine><itemref idref="toc"/><itemref idref="text"/><itemref idref="continued"/><itemref idref="appendix" linear="no"/></spine></package>`],
    ['OPS/nav.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>
      <nav epub:type="landmarks"><a href="notes.xhtml">其他目录</a></nav>
      <nav epub:type="toc"><ol><li><a href="章%20节.xhtml#b">码头</a></li><li><a href="章%20节.xhtml#a">灯笼</a></li></ol></nav>
    </body></html>`],
    ['OPS/章 节.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>夜航</title></head><body>
      <p>雨停了。</p><h1 id="a">掌灯</h1><p>林乔说：“我把灯带来了。”</p>
      <p hidden="hidden">不可见注释</p><script>ignored()</script>
      <h1 id="b">船边</h1><p>“<ruby>船<rt>chuán</rt></ruby>到了。”陆川答。</p>
    </body></html>`],
    ['OPS/page.xhtml', '<html><body><p>灯火倒映在水里。A&amp;B 上了船。</p></body></html>'],
    ['OPS/notes.xhtml', '<html><body><p>不属于正文的注释。</p></body></html>'],
    ...(cover ? [[`OPS/art/封面 图.${cover.extension}`, cover.data]] : []),
  ]);
}

export function epub2Fixture({ cover } = {}) {
  return zipFixture([...prefix,
    ['OPS/book.opf', `<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
      ${cover ? '<metadata><meta name="cover" content="cover"/></metadata>' : ''}<manifest>
        <item id="toc" href="book.ncx" media-type="application/x-dtbncx+xml"/>
        <item id="first" href="1.html" media-type="application/xhtml+xml"/>
        <item id="foreign" href="cover.jpg" media-type="image/jpeg" fallback="second"/>
        <item id="second" href="2.html" media-type="application/xhtml+xml"/>
        ${coverItem(cover)}
      </manifest><spine toc="toc"><itemref idref="first"/><itemref idref="foreign"/></spine></package>`],
    ['OPS/book.ncx', `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap>
      <navPoint><navLabel><text>桥头</text></navLabel><content src="1.html"/></navPoint>
      <navPoint><navLabel><text>对岸</text></navLabel><content src="2.html#last"/></navPoint>
    </navMap></ncx>`],
    ['OPS/2.html', '<html><body><p id="last">我看见了对岸。</p></body></html>'],
    ['OPS/1.html', '<html><body><h1>过桥</h1><p>风渐渐停了。</p></body></html>'],
    ...(cover ? [[`OPS/art/封面 图.${cover.extension}`, cover.data]] : []),
  ]);
}
