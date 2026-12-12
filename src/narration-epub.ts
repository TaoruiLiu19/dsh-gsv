import { posix } from 'node:path';
import { addAbortSignal } from 'node:stream';
import { parse, type DefaultTreeAdapterTypes as Html } from 'parse5';
import { SaxesParser } from 'saxes';
import yauzl, { type Entry } from 'yauzl';
import { HttpError } from './http.js';

interface Chapter { title: string; source: string; }
interface Reference { file: string; fragment: string; }
interface Link extends Reference { title: string; }
interface XmlNode { name: string; uri: string; attrs: Record<string, string>; text: string; children: XmlNode[]; }
interface ManifestItem { file?: string; type: string; properties: string[]; fallback?: string; }
export interface EpubCover { extension: 'jpg' | 'png'; data: Buffer; }

const MAX_ENTRIES = 12_000;
const MAX_MARKUP = 8 * 1024 * 1024;
const MAX_TOTAL_MARKUP = 16 * 1024 * 1024;
const MAX_COVER_BYTES = 4 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_XML_DEPTH = 128;
const MAX_HTML_DEPTH = 256;
const BLOCK = new Set(['article', 'aside', 'blockquote', 'dd', 'div', 'dl', 'dt', 'figcaption', 'figure', 'footer',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'li', 'main', 'ol', 'p', 'pre', 'section', 'table', 'tr', 'ul']);
const OMIT = new Set(['math', 'nav', 'noscript', 'rp', 'rt', 'script', 'style', 'svg', 'template']);

function invalid(message: string): never { throw new HttpError(400, message); }

function reference(base: string, href: string): Reference | undefined {
  const value = href.trim();
  if (!value || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(value)) return undefined;
  const hash = value.indexOf('#');
  try {
    const path = decodeURIComponent((hash < 0 ? value : value.slice(0, hash)).split('?', 1)[0]);
    const fragment = hash < 0 ? '' : decodeURIComponent(value.slice(hash + 1));
    if (/[\\\u0000-\u001f]/u.test(path) || path.startsWith('//')) return undefined;
    const file = path.startsWith('/') ? posix.normalize(path.slice(1)) : path ? posix.join(posix.dirname(base), path) : base;
    if (!file || file === '.' || file === '..' || file.startsWith('../') || file.endsWith('/')) return undefined;
    return { file, fragment };
  } catch { return undefined; }
}

function markup(data: Buffer): string {
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le', { fatal: true }).decode(data);
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder('utf-16be', { fatal: true }).decode(data);
  return new TextDecoder('utf-8', { fatal: true }).decode(data);
}

function xml(source: string): XmlNode {
  const root: XmlNode = { name: '', uri: '', attrs: {}, text: '', children: [] };
  const nodes = [root];
  const parser = new SaxesParser({ xmlns: true });
  parser.on('opentag', tag => {
    if (nodes.length >= MAX_XML_DEPTH) invalid('EPUB 目录的嵌套过深');
    const node: XmlNode = { name: tag.local, uri: tag.uri,
      attrs: Object.fromEntries(Object.values(tag.attributes).map(attribute => [attribute.local, attribute.value])),
      text: '', children: [] };
    nodes.at(-1)!.children.push(node);
    nodes.push(node);
  });
  parser.on('closetag', () => { nodes.pop(); });
  const append = (text: string) => { nodes.at(-1)!.text += text; };
  parser.on('text', append);
  parser.on('cdata', append);
  parser.write(source).close();
  return root.children[0];
}

function* xmlNodes(root: XmlNode): Iterable<XmlNode> {
  yield root;
  for (const child of root.children) yield* xmlNodes(child);
}

function* htmlNodes(root: Html.Node): Iterable<Html.Element> {
  const pending = [root];
  while (pending.length) {
    const node = pending.pop()!;
    if ('tagName' in node) yield node;
    if ('childNodes' in node) for (let i = node.childNodes.length - 1; i >= 0; i--) pending.push(node.childNodes[i]);
  }
}

function attr(node: Html.Element, name: string): string | undefined {
  return node.attrs.find(attribute => (attribute.prefix ? `${attribute.prefix}:${attribute.name}` : attribute.name) === name)?.value;
}

function cleanText(text: string): string {
  return text.replace(/[^\S\n]+\n/gu, '\n').replace(/\n{3,}/gu, '\n\n').trim();
}

function htmlText(root: Html.Node) {
  const chunks: string[] = [];
  const anchors = new Map<string, number>();
  let length = 0;
  let last = '\n';
  function add(text: string) {
    if (!text) return;
    chunks.push(text);
    length += text.length;
    last = text[text.length - 1];
  }
  const breakLine = () => { if (last !== '\n') add('\n'); };
  function visit(node: Html.Node, depth: number, preformatted = false) {
    if (depth >= MAX_HTML_DEPTH) invalid('EPUB 正文的嵌套过深');
    if ('value' in node) {
      const text = preformatted ? node.value : node.value.replace(/\s+/gu, ' ');
      add(!preformatted && (last === ' ' || last === '\n') ? text.trimStart() : text);
      return;
    }
    if (!('childNodes' in node)) return;
    if (!('tagName' in node)) {
      for (const child of node.childNodes) visit(child, depth + 1, preformatted);
      return;
    }
    const tag = node.tagName;
    if (OMIT.has(tag) || attr(node, 'hidden') !== undefined || attr(node, 'aria-hidden') === 'true') return;
    const block = BLOCK.has(tag);
    if (block || tag === 'br' || tag === 'hr') breakLine();
    const id = attr(node, 'id') ?? (tag === 'a' ? attr(node, 'name') : undefined);
    if (id && !anchors.has(id)) anchors.set(id, length);
    if (tag === 'td' || tag === 'th') { if (last !== '\n' && last !== ' ') add(' '); }
    for (const child of node.childNodes) visit(child, depth + 1, preformatted || tag === 'pre');
    if (block) breakLine();
  }
  visit(root, 0);
  return { source: chunks.join(''), anchors };
}

function htmlLinks(source: string, file: string): Link[] {
  let toc: Html.Element | undefined;
  for (const node of htmlNodes(parse(source, { scriptingEnabled: false }))) {
    if (node.tagName === 'nav' && (attr(node, 'epub:type')?.split(/\s+/u).includes('toc') || attr(node, 'role') === 'doc-toc')) {
      toc = node;
      break;
    }
  }
  if (!toc) return [];
  return Array.from(htmlNodes(toc)).flatMap(node => {
    const href = node.tagName === 'a' ? attr(node, 'href') : undefined;
    const target = href ? reference(file, href) : undefined;
    const title = target ? cleanText(htmlText(node).source).replace(/\s+/gu, ' ') : '';
    return target && title ? [{ ...target, title }] : [];
  });
}

function ncxLinks(source: string, file: string): Link[] {
  return Array.from(xmlNodes(xml(source))).flatMap(node => {
    if (node.name !== 'navPoint') return [];
    const href = node.children.find(child => child.name === 'content')?.attrs.src;
    const title = node.children.find(child => child.name === 'navLabel')?.children.find(child => child.name === 'text')?.text.trim();
    const target = href ? reference(file, href) : undefined;
    return target && title ? [{ ...target, title }] : [];
  });
}

function appendDocument(chapters: Chapter[], source: string, names: Link[], hasNavigation: boolean) {
  const doc = parse(source, { scriptingEnabled: false });
  let body: Html.Element | undefined;
  for (const node of htmlNodes(doc)) if (node.tagName === 'body') { body = node; break; }
  if (!body) return;
  const content = htmlText(body);
  let heading: Html.Element | undefined;
  for (const node of htmlNodes(body)) if (/^h[1-6]$/u.test(node.tagName)) { heading = node; break; }
  const headingText = heading ? cleanText(htmlText(heading).source) : '';
  const append = (title: string, text: string) => {
    const cleaned = cleanText(text);
    if (!cleaned) return;
    if (!title && chapters.length) chapters.at(-1)!.source += '\n\n' + cleaned;
    else chapters.push({ title: (title || `第 ${chapters.length + 1} 章`).slice(0, 120), source: cleaned });
  };
  const marks = new Map<number, string>();
  for (const link of names) {
    const offset = link.fragment ? content.anchors.get(link.fragment) : 0;
    if (offset !== undefined && !marks.has(offset)) marks.set(offset, link.title);
  }
  const positions = [...marks.keys()].sort((a, b) => a - b);
  if (!positions.length) {
    append(headingText || (hasNavigation && chapters.length ? '' : `第 ${chapters.length + 1} 章`), content.source);
    return;
  }
  if (positions[0] > 0 && chapters.length) append('', content.source.slice(0, positions[0]));
  for (const [index, position] of positions.entries()) {
    const start = index === 0 && !chapters.length ? 0 : position;
    append(marks.get(position)!, content.source.slice(start, positions[index + 1]));
  }
}

function spineFile(id: string, manifest: Map<string, ManifestItem>): string | undefined {
  const seen = new Set<string>();
  while (id && !seen.has(id)) {
    seen.add(id);
    const item = manifest.get(id);
    if (item?.file && (item.type === 'application/xhtml+xml' || item.type === 'text/html')) return item.file;
    id = item?.fallback ?? '';
  }
}

export async function readEpubPublication(data: Buffer, signal: AbortSignal) {
  signal.throwIfAborted();
  let zip;
  try { zip = await yauzl.fromBufferPromise(data, { lazyEntries: true, autoClose: false, strictFileNames: true, validateEntrySizes: true }); }
  catch { invalid('EPUB 无法读取，请检查文件是否完整'); }
  try {
    if (zip.entryCount > MAX_ENTRIES) throw new HttpError(413, 'EPUB 内的资源数量超出处理上限');
    const entries = new Map<string, Entry>();
    for await (const entry of zip.eachEntry()) {
      signal.throwIfAborted();
      if (entry.fileName.endsWith('/')) continue;
      const name = posix.normalize(entry.fileName);
      if (entries.has(name)) invalid('EPUB 包含重复的资源路径');
      entries.set(name, entry);
    }
    let bytes = 0;
    const readEntry = async (entry: Entry) => {
      signal.throwIfAborted();
      const stream = addAbortSignal(signal, await zip.openReadStreamPromise(entry));
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(chunk);
      return Buffer.concat(chunks);
    };
    const read = async (file: string, limit = MAX_MARKUP) => {
      signal.throwIfAborted();
      const entry = entries.get(file);
      if (!entry) invalid('EPUB 目录引用的文件不存在');
      if (entry.isEncrypted()) invalid('EPUB 正文已加密，请使用可读取的版本');
      if (entry.uncompressedSize > limit || bytes + entry.uncompressedSize > MAX_TOTAL_MARKUP) {
        throw new HttpError(413, 'EPUB 展开的正文超过导入上限');
      }
      const content = await readEntry(entry);
      bytes += content.length;
      return markup(content);
    };
    const container = xml(await read('META-INF/container.xml', 64 * 1024));
    const rootfile = Array.from(xmlNodes(container)).find(node => node.name === 'rootfile')?.attrs['full-path'];
    const opf = rootfile ? reference('', rootfile)?.file : undefined;
    if (!opf) invalid('EPUB 缺少有效的主目录文件');
    const pkg = xml(await read(opf));
    const properties = pkg.children.find(node => node.name === 'metadata')?.children ?? [];
    const titles = properties.filter(node => node.name === 'title' && node.uri === 'http://purl.org/dc/elements/1.1/' && node.text.trim());
    const main = properties.find(node => node.name === 'meta' && node.attrs.property === 'title-type' && node.text.trim() === 'main');
    const title = (main ? titles.find(node => '#' + node.attrs.id === main.attrs.refines) : undefined) ?? titles[0];
    const spine = pkg.children.find(node => node.name === 'spine');
    const items = pkg.children.find(node => node.name === 'manifest');
    if (!spine || !items) invalid('EPUB 缺少资源清单或阅读顺序');
    const manifest = new Map<string, ManifestItem>();
    for (const { name, attrs } of items.children) {
      if (name !== 'item' || !attrs.id || !attrs.href) continue;
      manifest.set(attrs.id, { file: reference(opf, attrs.href)?.file, type: attrs['media-type'],
        properties: attrs.properties?.trim().split(/\s+/u) ?? [], fallback: attrs.fallback });
    }
    const nav = [...manifest.values()].find(item => item.properties.includes('nav'))?.file;
    const ncx = (manifest.get(spine.attrs.toc) ?? [...manifest.values()].find(item => item.type === 'application/x-dtbncx+xml'))?.file;
    let links = nav && entries.has(nav) ? htmlLinks(await read(nav), nav) : [];
    if (!links.length && ncx && entries.has(ncx)) {
      const source = await read(ncx);
      try { links = ncxLinks(source, ncx); }
      catch (error) {
        // Unreadable optional navigation does not prevent reading the spine.
        if (error instanceof HttpError) throw error;
      }
    }
    const linksByFile = new Map<string, Link[]>();
    for (const link of links) {
      const list = linksByFile.get(link.file) ?? [];
      list.push(link);
      linksByFile.set(link.file, list);
    }
    const encrypted = new Set<string>();
    if (entries.has('META-INF/encryption.xml')) {
      for (const node of xmlNodes(xml(await read('META-INF/encryption.xml', 256 * 1024)))) {
        const file = node.name === 'CipherReference' && node.attrs.URI ? reference('', node.attrs.URI)?.file : undefined;
        if (file) encrypted.add(file);
      }
    }
    const chapters: Chapter[] = [];
    for (const item of spine.children) {
      if (item.name !== 'itemref' || item.attrs.linear === 'no') continue;
      const file = spineFile(item.attrs.idref, manifest);
      if (nav && file === nav) continue;
      if (!file) invalid('EPUB 阅读顺序包含无法读取的正文资源');
      if (encrypted.has(file)) invalid('EPUB 正文已加密，请使用可读取的版本');
      appendDocument(chapters, await read(file), linksByFile.get(file) ?? [], links.length > 0);
    }
    if (!chapters.length) invalid('EPUB 没有可朗读的正文');
    const legacyCover = properties.find(node => node.name === 'meta' && node.attrs.name === 'cover')?.attrs.content;
    const declaredCover = [...manifest.values()].find(item => item.properties.includes('cover-image'));
    let cover: EpubCover | undefined;
    for (const item of new Set([declaredCover, legacyCover ? manifest.get(legacyCover) : undefined])) {
      if (!item?.file || encrypted.has(item.file) || !['image/jpeg', 'image/png'].includes(item.type)) continue;
      const entry = entries.get(item.file);
      if (!entry || entry.isEncrypted() || entry.uncompressedSize > MAX_COVER_BYTES) continue;
      try {
        const image = await readEntry(entry);
        if (item.type === 'image/jpeg' && image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff) {
          cover = { extension: 'jpg', data: image };
        } else if (item.type === 'image/png' && image.subarray(0, 8).equals(PNG_SIGNATURE)) {
          cover = { extension: 'png', data: image };
        }
        if (cover) break;
      } catch { signal.throwIfAborted(); }
    }
    return { chapters, title: title?.text, cover };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof HttpError) throw error;
    invalid('EPUB 的目录或正文格式无法读取');
  } finally { zip.close(); }
}
