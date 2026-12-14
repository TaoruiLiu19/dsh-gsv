import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultTreeAdapter } from 'parse5';
import { readEpubPublication } from '../lib/narration-epub.js';
import { zipFixture, epub3Fixture } from './fixtures/epub.mjs';

function book({ body = '<p>渡口</p>', nav = '', ncx = '', metadata = '', encrypted = '', repeat = 1 } = {}) {
  return zipFixture([
    ['META-INF/container.xml', '<container><rootfile full-path="book.opf"/></container>'],
    ['book.opf', '<package><metadata>' + metadata + '</metadata><manifest>'
      + '<item id="text" href="chapter.xhtml" media-type="application/xhtml+xml"/>'
      + '<item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>'
      + '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>'
      + '</manifest><spine toc="ncx">' + '<itemref idref="text"/>'.repeat(repeat) + '</spine></package>'],
    ['chapter.xhtml', '<html><body>' + body + '</body></html>'],
    ...(nav ? [['nav.xhtml', nav]] : []),
    ...(ncx ? [['toc.ncx', ncx]] : []),
    ...(encrypted ? [['META-INF/encryption.xml', encrypted]] : []),
  ]);
}

const read = data => readEpubPublication(data, AbortSignal.timeout(15_000));
const tooComplex = { status: 413, message: /EPUB.*节点或属性/u };

test('EPUB 正文和导航在构树时中止，超限之后的节点没有被创建', async t => {
  const original = defaultTreeAdapter.createElement;
  let sentinel = false;
  t.mock.method(defaultTreeAdapter, 'createElement', function (name, ...args) {
    if (name === 'after-limit') sentinel = true;
    return original.call(this, name, ...args);
  });
  const dense = '<p>'.repeat(50_001) + '<after-limit></after-limit>';
  for (const fields of [{ body: dense }, { nav: dense }]) {
    await assert.rejects(read(book(fields)), tooComplex);
    assert.equal(sentinel, false);
  }
  // A failed publication cannot exhaust the budget of the next upload.
  assert.equal((await read(epub3Fixture())).chapters.length, 2);
});

test('EPUB 隐藏内容、注释、文本和表格缓冲同样受限，普通分词不增加文本节点', async () => {
  for (const body of [
    '<template>' + '<!--note-->'.repeat(50_001) + '</template>',
    '<div hidden>' + '<i>字</i>'.repeat(25_001) + '</div>',
    '<table>' + 'a '.repeat(32_000) + '</table>',
  ]) await assert.rejects(read(book({ body })), tooComplex);
  const text = 'abc 文字 '.repeat(30_000) + '灯火 &amp; 渡口';
  const { chapters } = await read(book({ body: '<p>' + text + '</p>' }));
  assert.equal(chapters[0].source, text.replace('&amp;', '&'));
});

test('EPUB 解析时即限制单标签属性和嵌套，未结束标签、模板及 XML 均不能绕开', async () => {
  const attributes = Array.from({ length: 257 }, (_, i) => ' a' + i + '="x"').join('');
  for (const fields of [
    { body: '<p' + attributes + '>' },
    { body: '<' + 'x'.repeat(1025) + '>' },
    { body: '<div ' + 'x'.repeat(1025) + '="1">' },
    { nav: '<a' + ' a=""'.repeat(257) },
    { metadata: '<meta' + attributes + '/>' },
  ]) await assert.rejects(read(book(fields)), tooComplex);
  const link = '<nav role="doc-toc"><a href="' + 'x'.repeat(4097) + '">title</a></nav>';
  await assert.rejects(read(book({ nav: link })), { status: 413, message: /资源引用过长/u });
  await assert.rejects(read(book({ nav: '<template>' + '<div>'.repeat(257) })), /嵌套过深/u);
  await assert.rejects(read(book({ metadata: '<item>'.repeat(129) })), /嵌套过深/u);
});

test('EPUB OPF、可选 NCX 和加密清单超限都返回 413，损坏的小 NCX 仍可回退', async () => {
  const dense = '<root>' + '<i/>'.repeat(50_001) + '</root>';
  for (const key of ['metadata', 'ncx', 'encrypted']) {
    await assert.rejects(read(book({ [key]: dense })), tooComplex);
  }
  assert.equal((await read(book({ ncx: '<broken>' }))).chapters[0].source, '渡口');
});

test('EPUB 各文档独立限额，全书对重复阅读顺序共享累计限额', async () => {
  const body = '<p>开始</p>' + '<!-- -->'.repeat(46_000);
  assert.equal((await read(book({ body, repeat: 2 }))).chapters.length, 2);
  await assert.rejects(read(book({ body, repeat: 11 })), tooComplex);
});

test('独立正文文档获得额外结构额度，允许超过五十万项的复杂长书', async () => {
  const ids = Array.from({ length: 11 }, (_, i) => 'part' + i);
  const epub = zipFixture([
    ['META-INF/container.xml', '<container><rootfile full-path="book.opf"/></container>'],
    ['book.opf', '<package><manifest>'
      + ids.map(id => '<item id="' + id + '" href="' + id + '.xhtml" media-type="application/xhtml+xml"/>').join('')
      + '</manifest><spine>' + ids.map(id => '<itemref idref="' + id + '"/>').join('') + '</spine></package>'],
    ...ids.map(id => [id + '.xhtml', '<html><body><p>' + id + '</p>' + '<!-- -->'.repeat(46_000) + '</body></html>']),
  ]);
  assert.equal((await read(epub)).chapters.length, ids.length);
});
