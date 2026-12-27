// Сервер игры O RLY?! («Да Ладно?!») для Cloudflare Workers (бесплатный тариф, не засыпает).
// Страницу и картинки Cloudflare отдаёт сам, а этот код передаёт сообщения между ведущим и игроками.
// Каждая комната — отдельный объект Room. Партия живёт во вкладке ведущего, истории нигде не записываются.

const HB = 2000;                 // пульс для браузеров
const DEAD = 14000;              // столько молчит вкладка — считаем, что связь пропала
const KEEP = 30 * 60 * 1000;     // столько ждём ведущего, если он пропал, а игроки ещё здесь (BACK в index.html)
const EMPTY = 2 * 60 * 1000;     // а если ушли все, комнату держим недолго
// открытая комната тратит бесплатное время сервера (около 28 часов в сутки на всех), поэтому тихие комнаты отпускаем: ведущий вернётся сам, когда тронет вкладку
const IDLE = 2 * 3600 * 1000, ALONE = 3600 * 1000; // столько ничего не происходит в комнате с игроками и когда ведущий один
// страницы, которым можно пользоваться этим сервером, кроме его собственного адреса. Чужие копии игры получают отказ.
// Когда появится активность Discord, добавь сюда её адрес: https://НОМЕР_ПРИЛОЖЕНИЯ.discordsays.com
const FRIENDS = ['https://mess021.github.io'];
// отзывы: сколько знаков, сколько в сутки с одного адреса и всего, сколько хранить
const FB_TEXT = 1000, FB_IP = 10, FB_DAY = 300, FB_KEEP = 3000;
// голосовой ввод: сколько секунд речи распознаём, чтобы бесплатного лимита хватило всем
const STT_ONE = 46, STT_ROOM = 40 * 60, STT_IP = 40 * 60, STT_DAY = 190 * 60; // одна запись, комната, один адрес в сутки, все вместе в сутки (бесплатно около 214 минут)
const STT_BYTES = 44 + STT_ONE * 32000;
const OVER = /neuron|allocation|4006|quota/i; // так Cloudflare говорит, что бесплатное на сегодня кончилось
// чем распознаём: сначала лучшая из бесплатных моделей, если Cloudflare её уберёт, запасная; если уберут обе, игра предложит печатать
const EARS = ['@cf/openai/whisper-large-v3-turbo', '@cf/openai/whisper'];
// места, которые часто звучат в историях: без подсказки модель пишет их на слух
const PLACES = {
  ru: 'Паттайя, Бангкок, Пхукет, Самуи, Краби, Хуахин, Саттахип, Чиангмай, Бали, Вьетнам, Стамбул, Анталья, Дубай, Тбилиси, Батуми, Ереван, Алматы, Минск, Москва, Питер, Сочи, Владивосток, Екатеринбург, Новосибирск, Казань.',
  en: 'Pattaya, Bangkok, Phuket, Koh Samui, Krabi, Hua Hin, Chiang Mai, Bali, Vietnam, Istanbul, Dubai, Tbilisi, Moscow, Saint Petersburg, Sochi, Vladivostok.',
};
const MAX_GUESTS = 24, MAX_MSG = 128 * 1024, MAX_MSGS_10S = 200;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/stt') return stt(req, env, url);
    if (url.pathname === '/feedback' || url.pathname === '/box') return letters(req, env, url);
    if (url.pathname !== '/ws') return new Response('not found', { status: 404 });
    if (req.headers.get('upgrade') !== 'websocket') return new Response('websocket only', { status: 426 });
    if (!ours(req, url)) return new Response('foreign page', { status: 403 });
    if (often(req.headers.get('cf-connecting-ip'))) return new Response('too often', { status: 429 });
    const code = (url.searchParams.get('room') || '').toUpperCase();
    if (!/^[A-Z]{4}$/.test(code)) return new Response('bad room', { status: 400 });
    return env.ROOM.get(env.ROOM.idFromName(code)).fetch(req);
  },
};

// браузер сам называет адрес страницы в Origin, и подделать его с чужого сайта нельзя
function ours(req, url) {
  const from = req.headers.get('origin') || '', local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
  return from === url.origin || FRIENDS.includes(from) || local.test(url.origin) && local.test(from);
}
// один адрес не открывает комнаты сотнями: 150 подключений за 10 минут хватает и большой компании за одним VPN
const opened = new Map(); let openedAt = 0;
function often(ip) {
  if (Date.now() - openedAt > 600000) { opened.clear(); openedAt = Date.now(); }
  const n = (opened.get(ip) || 0) + 1; opened.set(ip, n); return n > 150;
}
// вместо адреса игрока дальше идёт отпечаток, который меняется каждый день
async function markOf(req, url) { return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(new Date().toISOString().slice(0, 10) + (req.headers.get('cf-connecting-ip') || 'x') + url.host))).slice(0, 8).join(''); }
async function same(a, b) {
  const h = async x => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(x))), [x, y] = [await h(a), await h(b)];
  let d = 0; for (let i = 0; i < 32; i++) d |= x[i] ^ y[i]; return d === 0;
}

// Отзывы игроков. /feedback принимает их со страницы игры, /box отдаёт только по паролю автора.
// Пароль лежит в Cloudflare: Workers & Pages > o-rly > Settings > Variables and Secrets, секрет BOX_KEY. Читать отзывы: /inbox
async function letters(req, env, url) {
  const from = req.headers.get('origin') || '', own = ours(req, url);
  const head = { 'cache-control': 'no-store', ...(own ? { 'access-control-allow-origin': from, 'access-control-allow-headers': 'content-type', vary: 'origin' } : {}) };
  const say = (o, status = 200) => Response.json(o, { status, headers: head });
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: head });
  if (!own || req.method !== 'POST') return say({ error: 'no' }, 403);
  if (+(req.headers.get('content-length') || 0) > 12000) return say({ error: 'long' }, 413);
  const raw = await req.text(); if (raw.length > 6000) return say({ error: 'long' }, 413);
  let m; try { m = JSON.parse(raw); } catch (e) {}
  if (!m || typeof m !== 'object') return say({ error: 'bad' }, 400);
  const box = q => env.ROOM.get(env.ROOM.idFromName('!box')).fetch('https://room/box', { method: 'POST', body: JSON.stringify(q) }).then(r => r.json());
  const ip = await markOf(req, url);
  if (url.pathname === '/feedback') {
    const clean = (x, n) => String(x || '').replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e]/g, ' ').trim().slice(0, n);
    const text = clean(m.text, FB_TEXT);
    if (m.site) return say({ ok: true }); // это поле видят только роботы
    if (text.replace(/[^\p{L}\p{N}]/gu, '').length < 3) return say({ error: 'empty' }, 400);
    const r = await box({ op: 'add', ip, item: { kind: m.kind === 'idea' ? 'idea' : 'bug', text, info: clean(m.info, 200).replace(/\n/g, ' ') } });
    return say(r, r.error ? 429 : 200);
  }
  if (from !== url.origin) return say({ error: 'no' }, 403);
  const key = String(env.BOX_KEY || '');
  if (!key) return say({ error: 'setup' }, 503);
  if (key.length < 12) return say({ error: 'weak' }, 503);
  if ((await box({ op: 'tries', ip })).n >= 20) return say({ error: 'wait' }, 429);
  if (!await same(String(m.key || ''), key)) { await box({ op: 'miss', ip }); return say({ error: 'key' }, 403); }
  if (m.op === 'del') return say(await box({ op: 'del', id: String(m.id || '') }));
  return say(await box({ op: 'list' }));
}

// Запись истории приходит сюда, сразу уходит в распознавание и нигде не сохраняется.
// Принимаем её только со страницы игры и только по разовому ключу, который выдала комната.
async function stt(req, env, url) {
  const from = req.headers.get('origin') || '', own = ours(req, url);
  const head = own ? { 'access-control-allow-origin': from, 'access-control-allow-headers': 'content-type, x-hint', 'cache-control': 'no-store', vary: 'origin' } : { 'cache-control': 'no-store' };
  const say = (o, status = 200) => Response.json(o, { status, headers: head });
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: head });
  const code = (url.searchParams.get('room') || '').toUpperCase();
  if (!own || req.method !== 'POST' || !/^[A-Z]{4}$/.test(code)) return say({ error: 'no' }, 403);
  if (!env.AI) return say({ error: 'off' }, 503);
  if (+(req.headers.get('content-length') || 0) > STT_BYTES) return say({ error: 'long' }, 413);
  const body = await req.arrayBuffer();
  if (body.byteLength > STT_BYTES) return say({ error: 'long' }, 413);
  // адрес нужен только для суточного счётчика, поэтому дальше идёт не он сам, а отпечаток, который меняется каждый день
  const mark = await markOf(req, url);
  const q = new URLSearchParams({ key: url.searchParams.get('key') || '', lang: url.searchParams.get('lang') === 'en' ? 'en' : 'ru', ip: mark, part: url.searchParams.get('part') ? 1 : '' });
  const r = await env.ROOM.get(env.ROOM.idFromName(code)).fetch('https://room/stt?' + q, { method: 'POST', body, headers: { 'x-hint': (req.headers.get('x-hint') || '').slice(0, 2400) } });
  return say(await r.json(), r.status);
}
// ждём обычный звук 16 кГц, моно, 16 бит: по размеру точно известна длина
function wavSeconds(b) {
  if (b.byteLength < 44) return 0;
  const v = new DataView(b), tag = o => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE' || v.getUint16(20, true) !== 1 || v.getUint16(22, true) !== 1 || v.getUint32(24, true) !== 16000 || v.getUint32(28, true) !== 32000) return 0;
  return (b.byteLength - 44) / 32000;
}
function base64(b) { const a = new Uint8Array(b); let s = ''; for (let i = 0; i < a.length; i += 8190) s += btoa(String.fromCharCode(...a.subarray(i, i + 8190))); return s; } // 8190 делится на 3, куски склеиваются без зазоров

const send = (c, o) => { if (c) try { c.ws.send(JSON.stringify(o)); } catch (e) {} };

export class Room {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env || {};
    this.keys = new Map();     // разовые ключи на распознавание: ключ -> { c, at }
    this.spoken = 0; this.working = 0;
    this.all = new Set();      // все сокеты: { ws, role, cid, seen, n }
    this.guests = new Map();   // cid -> игрок
    this.host = null; this.token = null;
    this.goneAt = 0; this.busyAt = 0; this.beat = 0; this.seq = 0; this.timer = null;
  }

  async fetch(req) {
    const url = new URL(req.url);
    if (url.hostname === 'room' && url.pathname === '/stt') return this.stt(req, url);
    if (url.hostname === 'room' && url.pathname === '/meter') return this.meter(url);
    if (url.hostname === 'room' && url.pathname === '/box') return Response.json(await this.box(await req.json()));
    const [client, ws] = Object.values(new WebSocketPair());
    ws.accept();
    const c = { ws, role: null, cid: null, seen: Date.now(), n: 0 };
    this.all.add(c);
    ws.addEventListener('message', ev => this.onMessage(c, ev.data));
    ws.addEventListener('close', () => this.bye(c));
    ws.addEventListener('error', () => this.bye(c));
    this.timer = this.timer || setInterval(() => this.tick(), HB);
    return new Response(null, { status: 101, webSocket: client });
  }

  end(c, code, why) { this.bye(c); try { c.ws.close(code, why); } catch (e) {} }

  onMessage(c, raw) {
    if (!this.all.has(c)) return;
    c.seen = Date.now();
    if (++c.n > MAX_MSGS_10S || typeof raw !== 'string' || raw.length > MAX_MSG) return this.end(c, 4008, 'too much');
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m !== 'object' || m.op === 'p') return;
    if (!c.role) return this.hello(c, m);
    if (m.op === 'mic') return this.key(c);
    if (m.op !== 'm') return;
    this.busyAt = c.seen;
    if (c.role === 'guest') send(this.host, { op: 'm', c: c.cid, d: m.d });
    else if (this.host === c) send(this.guests.get(m.c), { op: 'm', d: m.d });
  }

  hello(c, m) {
    const refuse = (op, code) => { send(c, { op }); this.end(c, code, op); };
    if (m.op === 'host') {
      const token = String(m.token || '');
      if (token.length < 16 || token.length > 64) return this.end(c, 4000, 'bad token');
      if (this.token && this.token !== token) return refuse('taken', 4002);
      const old = this.host;
      this.token = token; this.host = c; this.goneAt = 0; this.busyAt = Date.now(); c.role = 'host';
      if (old) { old.role = 'old'; this.end(old, 4001, 'replaced'); } // ведущий открыл комнату в другой вкладке
      send(c, { op: 'ok', mic: !!this.env.AI }); this.peek(c);
      for (const g of this.guests.values()) send(g, { op: 'host', on: true }); // игроки представятся заново
    } else if (m.op === 'join') {
      if (!this.token) return refuse('noroom', 4005);
      if (this.guests.size >= MAX_GUESTS) return refuse('full', 4004);
      c.role = 'guest'; c.cid = 'c' + (++this.seq);
      this.guests.set(c.cid, c);
      send(c, { op: 'ok', on: !!this.host, mic: !!this.env.AI }); this.peek(c);
    } else this.end(c, 4000, 'bad hello');
  }

  // разовый ключ получает только тот, кто сидит в комнате с ведущим
  key(c) {
    const now = Date.now();
    for (const [k, v] of this.keys) if (now - v.at > 90000 || v.c === c) this.keys.delete(k);
    if (!this.env.AI || !this.host) return send(c, { op: 'mic', key: null });
    const k = crypto.randomUUID(); this.keys.set(k, { c, at: now }); send(c, { op: 'mic', key: k });
  }

  // бесплатное распознавание на сегодня кончилось: говорим об этом до рассказа, а не после
  async peek(c) {
    if (!this.env.AI) return;
    try { if ((await this.count({ peek: 1 })).full) send(c, { op: 'full' }); } catch (e) {}
  }
  async count(q) { return (await this.env.ROOM.get(this.env.ROOM.idFromName('!meter')).fetch('https://room/meter?' + new URLSearchParams(q))).json(); }
  full() { for (const c of this.all) if (c.role) send(c, { op: 'full' }); }

  async stt(req, url) {
    const say = (o, status = 200) => Response.json(o, { status }), k = url.searchParams.get('key'), t = this.keys.get(k);
    this.keys.delete(k);
    if (!t || Date.now() - t.at > 90000 || !this.all.has(t.c)) return say({ error: 'key' }, 403);
    const body = await req.arrayBuffer(), sec = wavSeconds(body);
    if (sec < .3 || sec > STT_ONE) return say({ error: 'bad' }, 400);
    const part = url.searchParams.get('part') === '1'; // кусок для показа слов на лету: таким отдаём не больше половины лимитов, чтобы готовый текст получался всегда
    if (this.working >= (part ? 4 : 10)) return say({ error: 'busy' }, 429);
    if (this.spoken + sec > STT_ROOM / (part ? 2 : 1)) return say({ error: 'limit' }, 429);
    this.working++; this.spoken += sec;
    try {
      const ok = await this.count({ ip: url.searchParams.get('ip'), sec: sec.toFixed(1), part: part ? 1 : '' });
      if (ok.full) this.full();
      if (!ok.ok) return say({ error: 'limit' }, 429);
      const lang = url.searchParams.get('lang');
      let hint = ''; try { hint = decodeURIComponent(req.headers.get('x-hint') || '').replace(/[\u0000-\u001f<>]/g, ' ').slice(0, 260); } catch (e) {}
      const left = Date.now() + 25000, soon = p => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('slow')), Math.max(1, left - Date.now())))]);
      let r;
      try { r = await soon(this.env.AI.run(EARS[0], { audio: base64(body), task: 'transcribe', language: lang, vad_filter: true, condition_on_previous_text: false, initial_prompt: (hint ? hint + ' ' : '') + PLACES[lang] })); }
      catch (e) {
        if (OVER.test(String(e && e.message || e)) || Date.now() > left - 4000) throw e;
        r = await soon(this.env.AI.run(EARS[1], { audio: [...new Uint8Array(body)] }));
      }
      let text = String(r && r.text || '').trim().slice(0, 2000);
      const low = s => s.toLowerCase().match(/[\p{L}\d]+/gu) || [], known = new Set(low(hint + ' ' + PLACES[lang]));
      if (low(text).length > 3 && low(text).every(w => known.has(w)) && text.split(',').length > 3) text = ''; // на шуме модель может просто повторить подсказку
      return say({ text });
    } catch (e) {
      const m = String(e && e.message || e);
      if (OVER.test(m)) { try { await this.count({ over: 1 }); } catch (x) {} this.full(); }
      return say({ error: OVER.test(m) ? 'limit' : 'fail' }, 502);
    } finally { this.working--; }
  }

  // общий счётчик на сутки: одна комната с особым именем считает секунды речи всех и каждого адреса
  async meter(url) {
    const day = new Date().toISOString().slice(0, 10), ip = url.searchParams.get('ip'), sec = +url.searchParams.get('sec') || 0;
    let m = this.m || await this.ctx.storage.get('meter');
    if (!m || m.day !== day) m = { day, all: 0, ip: {} };
    this.m = m;
    const has = k => url.searchParams.get(k) === '1', full = () => !!m.over || m.all > STT_DAY - 20;
    if (has('over')) { m.over = true; await this.ctx.storage.put('meter', m); }
    if (has('peek') || has('over') || m.over) return Response.json({ ok: false, full: full() });
    const k = has('part') ? 2 : 1;
    if (m.all + sec > STT_DAY / k || (m.ip[ip] || 0) + sec > STT_IP / k) return Response.json({ ok: false, full: full() });
    m.all += sec; m.ip[ip] = (m.ip[ip] || 0) + sec;
    await this.ctx.storage.put('meter', m);
    return Response.json({ ok: true, full: full() });
  }

  // ящик с отзывами: одна комната с особым именем
  async box(q) {
    const st = this.ctx.storage, day = new Date().toISOString().slice(0, 10);
    if (q.op === 'list') return { items: [...(await st.list({ prefix: 'f:', reverse: true, limit: 500 })).entries()].map(([id, x]) => ({ id, ...x })), all: await st.get('fcount') || 0 };
    if (q.op === 'del') { if (!/^f:/.test(q.id) || !await st.delete(q.id)) return { ok: false }; await st.put('fcount', Math.max(0, (await st.get('fcount') || 0) - 1)); return { ok: true }; }
    let m = await st.get('fday'); if (!m || m.day !== day) m = { day, all: 0, ip: {}, miss: {} };
    if (q.op === 'tries') return { n: m.miss[q.ip] || 0 };
    if (q.op === 'miss') { m.miss[q.ip] = (m.miss[q.ip] || 0) + 1; await st.put('fday', m); return { ok: true }; }
    const n = await st.get('fcount') || 0;
    if (m.all >= FB_DAY || (m.ip[q.ip] || 0) >= FB_IP || n >= FB_KEEP) return { error: 'limit' };
    if (m.last === q.item.text) return { ok: true }; // двойное нажатие
    m.all++; m.ip[q.ip] = (m.ip[q.ip] || 0) + 1; m.last = q.item.text;
    await st.put({ fday: m, fcount: n + 1, ['f:' + new Date().toISOString() + Math.random().toString(36).slice(2, 6)]: { at: Date.now(), ...q.item } });
    return { ok: true };
  }

  bye(c) {
    if (!this.all.delete(c)) return;
    if (this.host === c) {
      this.host = null; this.goneAt = Date.now();
      for (const g of this.guests.values()) send(g, { op: 'host', on: false });
    } else if (c.role === 'guest' && this.guests.delete(c.cid)) send(this.host, { op: 'out', c: c.cid });
  }

  tick() {
    const now = Date.now(), reset = ++this.beat % 5 === 0;
    for (const c of [...this.all]) {
      if (now - c.seen > DEAD) { this.end(c, 4007, 'silent'); continue; }
      if (reset) c.n = 0;
      if (c.role) send(c, { op: 'hb' });
    }
    if (this.host && now - this.busyAt > (this.guests.size ? IDLE : ALONE)) this.end(this.host, 4009, 'idle');
    if (this.token && !this.host && now - this.goneAt > (this.guests.size ? KEEP : EMPTY)) {
      this.token = null;
      for (const g of [...this.guests.values()]) this.end(g, 4006, 'room closed');
    }
    if (!this.all.size && !this.token) { clearInterval(this.timer); this.timer = null; }
  }
}
