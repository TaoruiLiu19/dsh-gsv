import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HttpError, json, readJson } from '../http.js';
import type { TTSService } from '../tts.service.js';
import type { Config } from '../types.js';
import { cleanLine } from './policy.js';
import { Director } from './director.js';
import { DesktopPet, desktopPage, desktopScript } from './desktop.js';
import { CompanionSession } from './session.js';
import { overlayPage, overlayScript } from './overlay.js';
import { renderScript, renderStyle } from './render.js';
import { characterSource } from './rig.js';
import { characterFiles, characterMime } from './atlas.js';
import { workbenchPage, workbenchScript, workbenchStyle } from './workbench.js';

const loopback = '127.0.0.1';
const unit = /^[a-zA-Z0-9-]{8,80}$/;
const secret = () => randomBytes(32).toString('hex');
// OBS 30 injects its default transparent background stylesheet.
const framePolicy = "default-src 'none'; script-src 'self'; style-src 'self' 'sha256-Yd1GhiWi47kUsi/SDfKQTY7E39TboDOQOjTJBsT0GQg='; img-src 'self'; media-src blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const jsonHeaders = { 'Content-Type': 'application/json; charset=utf-8' };

function send(response: ServerResponse, status: number, content: string | Uint8Array, type: string) {
  response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': framePolicy });
  response.end(content);
}

async function readSmallBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  if (!request.headers['content-type']?.startsWith('application/json')) throw new HttpError(415, '需要 JSON');
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 2048) throw new HttpError(413, '请求过大');
    chunks.push(chunk);
  }
  const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, '无效请求');
  return body as Record<string, unknown>;
}

export class CompanionServer {
  private readonly director: Director;
  readonly session: CompanionSession;
  private readonly desktop: DesktopPet;
  private server?: Server;
  private starting?: Promise<void>;
  private origin?: string;
  private outputKey = secret();
  private closed = false;

  constructor(config: () => Config, tts: TTSService, ledger: string) {
    this.director = new Director(ledger);
    const localConfig = () => {
      const snapshot = config();
      const origin = URL.parse(snapshot.apiUrl);
      if (!origin || !['http:', 'https:'].includes(origin.protocol)
        || ![loopback, '[::1]', 'localhost'].includes(origin.hostname) || origin.username || origin.password) {
        throw new HttpError(422, '直播试播需要本机 GSV 服务');
      }
      return snapshot;
    };
    this.session = new CompanionSession({
      voices: () => config().voices.map(voice => voice.name),
      speech: async (text, voice, signal) => {
        const snapshot = localConfig();
        const clip = await tts.synthesizeCompanion(text, voice, snapshot, prepared => {
          if (!cleanLine(prepared, 48)) throw new HttpError(422, '发音词典替换后的台词未通过检查');
        }, signal);
        const latest = config();
        if (latest.lexicon !== snapshot.lexicon || latest.apiUrl !== snapshot.apiUrl || latest.gsvSpeed !== snapshot.gsvSpeed
          || latest.defaultVoice !== snapshot.defaultVoice || latest.voiceByProvider?.gsv !== snapshot.voiceByProvider?.gsv
          || JSON.stringify(latest.voices) !== JSON.stringify(snapshot.voices)) {
          throw new HttpError(409, '合成期间语音设置发生变化，请重新试播');
        }
        return clip;
      },
      warm: (voice, signal) => tts.warmupCompanion(voice, localConfig(), signal),
    }, this.director);
    this.desktop = new DesktopPet(this.session);
  }

  private bind() {
    if (this.closed) throw new HttpError(503, '插件已退出');
    if (this.origin) return Promise.resolve();
    if (this.starting) return this.starting;
    const server = createServer({ requestTimeout: 3000, headersTimeout: 2000, maxHeaderSize: 4096 },
      (request, response) => {
        void this.handle(request, response).catch(error => {
          if (response.headersSent) return response.destroy();
          send(response, error instanceof HttpError ? error.status : 400, '{}', jsonHeaders['Content-Type']);
        });
      });
    this.server = server;
    server.maxConnections = 24;
    server.keepAliveTimeout = 2500;
    this.starting = new Promise<void>((resolve, reject) => {
      const fail = (error: Error) => reject(error);
      server.once('error', fail);
      server.listen(0, loopback, () => {
        server.removeListener('error', fail);
        if (this.closed || this.server !== server) {
          server.close();
          reject(new HttpError(503, '监听已停止'));
          return;
        }
        this.origin = 'http://' + loopback + ':' + (server.address() as AddressInfo).port;
        server.unref();
        resolve();
      });
    }).finally(() => { this.starting = undefined; });
    return this.starting;
  }

  private reset() {
    this.desktop.close();
    this.session.close();
    this.origin = undefined;
    const server = this.server;
    this.server = undefined;
    server?.close();
    server?.closeAllConnections();
    this.outputKey = secret();
  }

  dispose() {
    this.closed = true;
    this.reset();
    this.director.close();
  }

  private async handle(request: IncomingMessage, response: ServerResponse) {
    const origin = this.origin;
    if (!origin || request.headers.host !== new URL(origin).host || request.socket.remoteAddress !== loopback
      || (request.headers.origin && request.headers.origin !== origin)
      || request.headers['sec-fetch-site'] === 'cross-site' && request.method !== 'GET') {
      throw new HttpError(403, '无效来源');
    }
    const url = new URL(request.url || '/', origin);
    const path = url.pathname;
    if (request.method === 'GET') {
      if (path === '/') return send(response, 200, overlayPage, 'text/html; charset=utf-8');
      if (path === '/desktop') return send(response, 200, desktopPage, 'text/html; charset=utf-8');
      if (path === '/desktop.js') return send(response, 200, desktopScript, 'text/javascript; charset=utf-8');
      if (path === '/render.css') return send(response, 200, renderStyle, 'text/css; charset=utf-8');
      if (path === '/render.js') return send(response, 200, renderScript, 'text/javascript; charset=utf-8');
      if (path === '/output.js') return send(response, 200, overlayScript, 'text/javascript; charset=utf-8');
      if (path === '/xijing.webp' || characterFiles.includes(path.slice(1))) {
        const name = path === '/xijing.webp' ? '/idle.webp' : path;
        const asset = await readFile(new URL('../../docs/images/xijing' + name, import.meta.url));
        return send(response, 200, asset, characterMime(name));
      }
    }
    const authorization = request.headers.authorization ?? '';
    if (!/^Bearer [a-f0-9]{64}$/.test(authorization)
      || !timingSafeEqual(Buffer.from(authorization), Buffer.from('Bearer ' + this.outputKey))) {
      throw new HttpError(403, '展示凭证已失效');
    }
    const instance = request.headers['x-xijing-instance'];
    if (typeof instance !== 'string' || !unit.test(instance)) throw new HttpError(400, '无效的输出实例');
    if (path === '/audio' && request.method === 'GET') {
      const audio = this.session.audio(instance, url.searchParams.get('id') ?? '');
      if (!audio) throw new HttpError(404, '音频已失效');
      return send(response, 200, audio, 'audio/wav');
    }
    if (request.method !== 'POST') throw new HttpError(404, '未知接口');
    const data = await readSmallBody(request);
    if (path === '/poll') {
      let frame = this.session.exchange(instance, data.active === true);
      // Keep one request open between changes. A stop, a new clip or layout
      // edit wakes it immediately. The timer leaves room for the next heartbeat.
      const waiting = frame.primary && !frame.job && data.generation === frame.generation && data.muted === frame.muted;
      const began = performance.now();
      if (waiting) {
        await new Promise<void>(resolve => {
          const done = () => {
            clearTimeout(timer);
            response.off('close', done);
            forget();
            resolve();
          };
          const timer = setTimeout(done, 380);
          const forget = this.session.onOutputChange(done);
          response.once('close', done);
        });
        if (response.destroyed) return;
        if (origin !== this.origin || authorization !== 'Bearer ' + this.outputKey) throw new HttpError(403, '展示凭证已失效');
        frame = this.session.exchange(instance, true);
      }
      this.desktop.sync();
      const waited = waiting ? Math.floor(performance.now() - began) : 0;
      return send(response, 200, JSON.stringify({ ...frame, waited }), jsonHeaders['Content-Type']);
    }
    if (path === '/event' && typeof data.id === 'string' && unit.test(data.id)) {
      const ok = this.session.report(instance, data.id, data.event, data.energy);
      this.desktop.sync();
      return send(response, 200, JSON.stringify({ ok }), jsonHeaders['Content-Type']);
    }
    throw new HttpError(404, '未知接口');
  }

  private snapshot() {
    const state = this.session.state();
    this.desktop.sync();
    return { ...state, desktop: this.desktop.state(),
      url: this.origin ? this.origin + '/#' + this.outputKey : undefined, sample: CompanionSession.sample };
  }

  async control(request: Request): Promise<Response> {
    if (request.headers.get('x-xijing-control') !== '1' || request.headers.get('sec-fetch-site') === 'cross-site') {
      throw new HttpError(403, '此操作仅供 DSH 工作台使用');
    }
    if (request.method === 'GET') return json(this.snapshot());
    if (!request.headers.get('content-type')?.startsWith('application/json')) throw new HttpError(415, '需要 JSON');
    const content = await request.text();
    if (content.length > 4096) throw new HttpError(413, '请求过大');
    const body = await readJson(new Request(request.url, { method: 'POST', body: content }));
    switch (body.action) {
      case 'enable': await this.bind(); break;
      case 'disable': this.reset(); break;
      case 'desktop-install':
      case 'desktop-open':
        if (!this.origin) throw new HttpError(409, '请先启用 OBS 输出');
        if (body.action === 'desktop-install') this.desktop.prepare();
        else this.desktop.open(this.origin);
        break;
      case 'desktop-close': this.desktop.close(); break;
      case 'configure': this.session.configure(body); break;
      case 'arm': if (!this.origin) throw new HttpError(409, '请先启用 OBS 输出'); this.session.open(); break;
      case 'mute': this.session.stop(); break;
      case 'rotate': this.session.stop(); this.session.disconnect(); this.outputKey = secret(); break;
      case 'warm': await this.session.warm(request.signal); break;
      case 'test': await this.session.test(body.text, body.emotion); break;
      case 'chat': await this.session.submit(body.text, body.viewer); break;
      case 'approve': await this.session.approve(body.id, body.text); break;
      case 'dismiss': this.session.dismiss(); break;
      default: throw new HttpError(400, '未知操作');
    }
    return json(this.snapshot());
  }
}

const assets = new Map([
  ['', ['text/html; charset=utf-8', workbenchPage]],
  ['/style.css', ['text/css; charset=utf-8', workbenchStyle]],
  ['/workbench.js', ['text/javascript; charset=utf-8', workbenchScript]],
  ['/render.css', ['text/css; charset=utf-8', renderStyle]],
  ['/render.js', ['text/javascript; charset=utf-8', renderScript]],
  ['/rig.js', ['text/javascript; charset=utf-8', characterSource + '\nexport { createXijing, loadXijing, characterSlot };']],
]);

export function companionAssets() {
  return [...assets].map(([path, [type, content]]) => ({
    path,
    response: () => new Response(content, { headers: { 'Content-Type': type, 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
    } }),
  }));
}
