// Сервер игры O RLY?! («Да Ладно?!») для Cloudflare Workers (бесплатный тариф, не засыпает).
// Страницу и картинки Cloudflare отдаёт сам, а этот код передаёт сообщения между ведущим и игроками.
// Каждая комната — отдельный объект Room. Партия живёт во вкладке ведущего, истории нигде не записываются.
// Журнал связи хранит только обрывы: ник, код комнаты, время, длительность и объём. Без IP-адресов и без содержания игры, NET_DAYS дней.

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
const NET_DAYS = 14, NET_KEEP = 400, NET_DAY = 300, NET_ROOM = 60, NET_WAIT = 3 * 60000; // обрывы: сколько дней храним, сколько всего, за сутки и с комнаты, сколько ждём возвращения
const DAYS = 120, SOLO_IP = 20, SOLO_DAY = 5000; // счётчик партий: сколько дней храним; сколько проб в одиночку считаем с одного адреса и всего за сутки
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
  uk: 'Київ, Львів, Одеса, Харків, Дніпро, Карпати, Варшава, Берлін, Прага, Стамбул, Анталія, Дубай, Бангкок, Паттайя, Пхукет, Балі.',
  es: 'Madrid, Barcelona, Sevilla, Valencia, Ibiza, Ciudad de México, Cancún, Bogotá, Medellín, Buenos Aires, Lima, Santiago, Miami, Bangkok, Phuket, Bali.',
  pt: 'São Paulo, Rio de Janeiro, Belo Horizonte, Salvador, Florianópolis, Recife, Fortaleza, Curitiba, Lisboa, Porto, Buenos Aires, Miami, Bangkok, Phuket, Bali.',
  de: 'Berlin, Hamburg, München, Köln, Frankfurt, Wien, Zürich, Mallorca, Prag, Amsterdam, Istanbul, Antalya, Dubai, Bangkok, Phuket, Bali.',
  fr: 'Paris, Marseille, Lyon, Toulouse, Bordeaux, Nice, Bruxelles, Genève, Montréal, Barcelone, Marrakech, Istanbul, Dubaï, Bangkok, Phuket, Bali.',
  it: 'Roma, Milano, Napoli, Torino, Firenze, Bologna, Palermo, Rimini, Barcellona, Parigi, Istanbul, Dubai, Bangkok, Phuket, Bali.',
  pl: 'Warszawa, Kraków, Gdańsk, Wrocław, Poznań, Zakopane, Mazury, Berlin, Praga, Barcelona, Stambuł, Dubaj, Bangkok, Phuket, Bali.',
  tr: 'İstanbul, Ankara, İzmir, Antalya, Bodrum, Kapadokya, Trabzon, Berlin, Atina, Dubai, Bangkok, Phuket, Bali.',
  zh: '以下是普通话，用简体中文：北京，上海，广州，深圳，成都，三亚，香港，澳门，东京，大阪，首尔，新加坡，曼谷，芭提雅，普吉岛，巴厘岛。',
  ja: '東京、大阪、京都、名古屋、福岡、札幌、沖縄、ソウル、台北、上海、シンガポール、バンコク、パタヤ、プーケット、バリ島、ハワイ。',
  ko: '서울, 부산, 제주도, 강릉, 경주, 인천, 도쿄, 오사카, 방콕, 파타야, 푸껫, 발리, 다낭, 싱가포르, 하와이.',
  th: 'กรุงเทพ, พัทยา, ภูเก็ต, เชียงใหม่, สมุย, กระบี่, หัวหิน, เขาใหญ่, โตเกียว, โซล, สิงคโปร์, บาหลี.',
};
// Запасная связь. У вкладки одна линия (c) и до нескольких соединений (k): основное и почти пустое запасное.
// Сообщения пронумерованы, и получатель отвечает на каждое. Нет ответа за RTO: повторяем по запасному, а живое соединение не рвём.
const LINGER = 3000, RTO = 800; // столько линия ждёт нового соединения, когда закрылись все; столько ждём ответа
const MAX_GUESTS = 24, MAX_MSG = 128 * 1024, MAX_MSGS_10S = 800;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/stt') return stt(req, env, url);
    if (url.pathname === '/feedback' || url.pathname === '/box') return letters(req, env, url);
    if (url.pathname === '/status') return status(env);
    if (url.pathname === '/count') return solo(req, env, url);
    if (url.pathname !== '/ws') return new Response('not found', { status: 404 });
    if (req.headers.get('upgrade') !== 'websocket') return new Response('websocket only', { status: 426 });
    if (!ours(req, url)) return new Response('foreign page', { status: 403 });
    if (often(req.headers.get('cf-connecting-ip'))) return new Response('too often', { status: 429 });
    const code = (url.searchParams.get('room') || '').toUpperCase();
    if (!/^[A-Z]{4}$/.test(code)) return new Response('bad room', { status: 400 });
    try { return await env.ROOM.get(env.ROOM.idFromName(code)).fetch(req); } catch (e) { return new Response('no rooms', { status: 503 }); }
  },
};

// браузер сам называет адрес страницы в Origin, и подделать его с чужого сайта нельзя
function ours(req, url) {
  const from = req.headers.get('origin') || '', local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
  return from === url.origin || FRIENDS.includes(from) || local.test(url.origin) && local.test(from);
}
// один адрес не открывает комнаты сотнями: 300 подключений за 10 минут хватает и большой компании за одним VPN
const opened = new Map(); let openedAt = 0;
function often(ip) {
  if (Date.now() - openedAt > 600000) { opened.clear(); openedAt = Date.now(); }
  const n = (opened.get(ip) || 0) + 1; opened.set(ip, n); return n > 300;
}
// вместо адреса игрока дальше идёт отпечаток, который меняется каждый день
async function markOf(req, url) { return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(new Date().toISOString().slice(0, 10) + (req.headers.get('cf-connecting-ip') || 'x') + url.host))).slice(0, 8).join(''); }
async function same(a, b) {
  const h = async x => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(x))), [x, y] = [await h(a), await h(b)];
  let d = 0; for (let i = 0; i < 32; i++) d |= x[i] ^ y[i]; return d === 0;
}

// Игра не подключилась и спрашивает, не кончился ли бесплатный лимит Cloudflare на сегодня: тогда комнаты не открываются до полуночи по Гринвичу.
// Какими словами Cloudflare об этом говорит, в документации не сказано, поэтому узнаём по смыслу, а про другие ошибки не врём
const SPENT = /free (tier|plan)|exceed|quota|limit/i;
async function status(env) {
  const say = o => Response.json(o, { headers: { 'cache-control': 'no-store', 'access-control-allow-origin': '*' } });
  try { await (await env.ROOM.get(env.ROOM.idFromName('!box')).fetch('https://room/box', { method: 'POST', body: '{"op":"ping"}' })).text(); return say({ ok: true, busy: false }); }
  catch (e) { return say({ ok: false, busy: SPENT.test(String(e && e.message || e)) }); }
}
// проба в одиночку идёт без сервера, сюда приходит только отметка, что её доиграли: язык, метка ссылки и сколько угадано
async function solo(req, env, url) {
  if (!ours(req, url) || req.method !== 'POST') return Response.json({ error: 'no' }, { status: 403 });
  let m; try { m = JSON.parse((await req.text()).slice(0, 300)); } catch (e) {}
  if (!m || typeof m !== 'object') return Response.json({ error: 'bad' }, { status: 400 });
  try { return Response.json(await (await env.ROOM.get(env.ROOM.idFromName('!box')).fetch('https://room/box', { method: 'POST', body: JSON.stringify({ op: 'solo', ip: await markOf(req, url), l: label(m.l, 2), f: label(m.f, 12) }) })).json()); }
  catch (e) { return Response.json({ error: 'off' }, { status: 503 }); }
}
const label = (x, n) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, n);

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
  if (m.op === 'net' || m.op === 'netdel' || m.op === 'days') return say(await box({ op: m.op }));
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
  const q = new URLSearchParams({ key: url.searchParams.get('key') || '', lang: Object.hasOwn(PLACES, url.searchParams.get('lang') || '') ? url.searchParams.get('lang') : 'ru', ip: mark, part: url.searchParams.get('part') ? 1 : '' });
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

const enc = new TextEncoder();
const put = (k, j) => { if (k) try { k.ws.send(j); k.out += enc.encode(j).length; k.msgs++; } catch (e) {} };
const rto = c => Math.max(RTO, Math.min(1600, 2 * c.rtt + 400)), spares = c => [...c.socks].filter(k => k !== c.k);
function send(c, o) {
  if (!c) return;
  if (!c.line) return put(c.k, JSON.stringify(o));
  const now = Date.now(), n = ++c.tx, j = JSON.stringify({ ...o, n }), k = c.k, slow = k && k.wait && now - k.wait > rto(c);
  c.pend.push({ n, j, at: now, x: slow ? now : 0 }); put(k, j); if (k && !k.wait) k.wait = now;
  if (slow) for (const s of spares(c)) put(s, j); // основное уже не отвечает: шлём сразу по обоим, лишнее получатель отбросит
  c.poke();
}
const word = (x, n) => String(x || '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e]/g, ' ').trim().slice(0, n), num = (x, top) => Math.max(0, Math.min(top, Math.round(+x) || 0));

export class Room {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env || {};
    this.keys = new Map();     // разовые ключи на распознавание: ключ -> { c, at }
    this.spoken = 0; this.working = 0;
    this.lost = new Map(); this.noted = 0; this.swaps = 0; this.poked = null; // кто пропал и ещё не вернулся: метка вкладки -> что было
    this.all = new Set();      // все сокеты: { ws, role, cid, seen, n }
    this.lines = new Map();    // ключ линии -> c, по нему вкладка подключает запасное соединение
    this.guests = new Map();   // cid -> игрок
    this.host = null; this.token = null;
    this.goneAt = 0; this.busyAt = 0; this.beat = 0; this.seq = 0; this.timer = null;
  }

  async fetch(req) {
    const url = new URL(req.url);
    this.code = this.code || word(url.searchParams.get('room'), 4).toUpperCase();
    if (url.hostname === 'room' && url.pathname === '/stt') return this.stt(req, url);
    if (url.hostname === 'room' && url.pathname === '/meter') return this.meter(url);
    if (url.hostname === 'room' && url.pathname === '/box') return Response.json(await this.box(await req.json()));
    const [client, ws] = Object.values(new WebSocketPair());
    ws.accept();
    const now = Date.now(), k = { ws, seen: now, at: now, out: 0, msgs: 0, wait: 0 };
    const c = k.c = { k, socks: new Set([k]), line: '', tx: 0, got: 0, pend: [], hold: new Map(), rtt: 300, gone: 0, poke: () => this.poke(), role: null, cid: null, seen: now, n: 0, who: '', tag: '' };
    this.all.add(c);
    ws.addEventListener('message', ev => this.onMessage(k, ev.data));
    ws.addEventListener('close', ev => this.off(k, ev.code));
    ws.addEventListener('error', () => this.off(k));
    this.timer = this.timer || setInterval(() => this.tick(), HB);
    return new Response(null, { status: 101, webSocket: client });
  }

  end(c, code, why) { const l = [...c.socks]; this.bye(c, code); for (const k of l) try { k.ws.close(code >= 4000 ? code : 1000, why); } catch (e) {} }

  onMessage(k, raw) {
    const c = k.c;
    if (!this.all.has(c) || !c.socks.has(k)) return;
    c.seen = k.seen = Date.now();
    if (++c.n > MAX_MSGS_10S || typeof raw !== 'string' || raw.length > MAX_MSG) return this.end(c, 4008, 'too much');
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m !== 'object' || m.op === 'p') return;
    if (!c.role) return m.op === 'line' ? this.attach(k, m) : this.hello(c, m);
    if (!c.line) return this.take(c, m);
    if (m.op === 'a') return this.acked(c, k, m.a);
    if (m.op === 'q') return put(k, '{"op":"hb"}');
    if (m.op === 'use') return this.use(c, k, m.was);
    if (!Number.isInteger(m.n) || m.n > c.got + 500) return;
    if (m.n > c.got) c.hold.set(m.n, m);
    while (c.hold.has(c.got + 1)) { const x = c.hold.get(++c.got); c.hold.delete(c.got); this.take(c, x); }
    put(k, '{"op":"a","a":' + c.got + '}');
  }
  take(c, m) {
    if (m.op === 'mic') return this.key(c);
    if (m.op === 'tally') return this.host === c && this.mark(m);
    if (m.op !== 'm') return;
    this.busyAt = c.seen;
    if (c.role === 'guest') send(this.host, { op: 'm', c: c.cid, d: m.d });
    else if (this.host === c) send(this.guests.get(m.c), { op: 'm', d: m.d });
  }

  // ---- счётчик партий ---- только числа: сколько комнат, партий, игроков и времени. Копим в комнате и отдаём разом, чтобы не тратить лимит
  mark(m) { // поле n занято номером сообщения в линии, поэтому игроки идут в p
    const st = this.st = this.st || {}, add = (k, x) => { st[k] = (st[k] || 0) + x; };
    if (m.k === 'start') {
      if ((this.games = (this.games || 0) + 1) > 60) return;
      add('start', 1); add('ppl', num(m.p, MAX_GUESTS + 1)); st.l = label(m.l, 2); st.f = label(m.f, 12); (st.langs = st.langs || {})[st.l] = (st.langs[st.l] || 0) + 1; if (st.f) (st.from = st.from || {})[st.f] = (st.from[st.f] || 0) + 1;
    } else if (m.k === 'done' && (this.done = (this.done || 0) + 1) <= (this.games || 0)) { add('done', 1); add('tales', num(m.s, 300)); this.flush(); }
  }
  flush() {
    const now = Date.now(), d = { ...this.st }; this.st = null;
    if (this.openAt) { d.sec = Math.round((now - this.openAt) / 1000); this.openAt = this.token ? now : 0; }
    if (!Object.keys(d).length) return;
    const p = this.env.ROOM.get(this.env.ROOM.idFromName('!box')).fetch('https://room/box', { method: 'POST', body: JSON.stringify({ op: 'tally', d }) }).then(r => r.text()).catch(() => {});
    if (this.ctx.waitUntil) this.ctx.waitUntil(p);
  }

  // ---- линия из нескольких соединений ----
  acked(c, k, a) {
    const now = Date.now(), h = c.pend.find(p => p.n === a); if (h && !h.x) c.rtt += (now - h.at - c.rtt) / 4;
    while (c.pend.length && c.pend[0].n <= a) c.pend.shift();
    k.wait = c.pend.length ? now : 0;
  }
  attach(k, m) { // вкладка подключает ещё одно соединение к своей линии
    const c = this.lines.get(String(m.line)), now = Date.now(); this.all.delete(k.c);
    if (!c || !this.all.has(c)) { put(k, '{"op":"noline"}'); try { k.ws.close(4010, 'noline'); } catch (e) {} return; }
    k.c = c; c.socks.add(k); c.seen = now; c.gone = 0;
    if (c.socks.size > 4) this.drop(spares(c)[0]);
    put(k, JSON.stringify({ op: 'line', a: c.got }));
    if (!c.k) this.use(c, k); else if (c.pend.length && now - c.pend[0].at > RTO) this.again(c, [k]);
  }
  again(c, l) { const now = Date.now(); for (const p of c.pend) { p.x = now; for (const k of l) put(k, p.j); } }
  use(c, k, was) { // основным становится k
    if (c.k !== k) { c.k = k; this.again(c, [k]); k.wait = c.pend.length ? Date.now() : 0; }
    if (was && typeof was === 'object' && ++this.swaps <= NET_ROOM / 2) this.note({ end: 'swap', who: c.who, role: c.role === 'host' ? 'host' : 'guest', away: 0, quiet: num(was.quiet, 36e5), code: num(was.code, 4999), sec: num(was.sec, 1e6), b: num(was.b, 1e9), n: num(was.n, 1e6), tries: 0, hid: was.hid ? 1 : 0 });
  }
  drop(k) { if (k) { this.off(k, 4011); try { k.ws.close(4011); } catch (e) {} } }
  off(k, code) { // закрылось одно соединение
    const c = k.c; if (!this.all.has(c) || !c.socks.has(k)) return;
    if (!c.line || k === c.k && [1000, 1001, 1005].includes(code)) return this.end(c, code || 1006); // вкладку закрыли или вышли; запасное могло закрыться чуть раньше последнего слова по основному
    c.socks.delete(k);
    if (c.k === k) { const s = [...c.socks].sort((a, b) => b.seen - a.seen)[0]; c.last = k; c.k = null; if (s) this.use(c, s); }
    if (!c.socks.size) { const at = c.gone = Date.now(); setTimeout(() => { if (c.gone === at) this.bye(c, code); }, LINGER); }
  }
  poke() {
    this.poked = this.poked || setTimeout(() => {
      this.poked = null; let more = false; const now = Date.now();
      for (const c of [...this.all]) {
        if (!c.line || !c.pend.length) continue;
        if (c.pend.length > 400) { this.end(c, 4007, 'slow'); continue; }
        more = true; const s = spares(c);
        if (!c.pend[0].x && s.length && now - c.pend[0].at > rto(c)) this.again(c, s);
      }
      if (more) this.poke();
    }, 200);
  }

  // вернулся после обрыва: страница сама рассказывает, сколько молчала связь и сколько успело прийти
  met(c, m) {
    c.who = word(m.name, 16); c.tag = word(m.tag, 16);
    if (!c.tag) return;
    for (const o of [...this.all]) if (o !== c && o.tag === c.tag && o.role) { o.dup = true; if (!o.socks.size) this.bye(o); } // старое соединение ещё числится живым
    const b = m.back && typeof m.back === 'object' ? m.back : null, l = this.lost.get(c.tag); this.lost.delete(c.tag);
    if (b) this.note({ end: 'back', who: c.who, role: m.op === 'host' ? 'host' : 'guest', away: num(b.away, 36e5), quiet: num(b.quiet, 36e5), code: num(b.code, 4999), sec: num(b.sec, 1e6), b: num(b.b, 1e9), n: num(b.n, 1e6), tries: num(b.tries, 999), hid: b.hid ? 1 : 0 });
    else if (l) this.note({ ...l.was, end: 'reload', away: Date.now() - l.at });
  }
  note(x) {
    if (++this.noted > NET_ROOM) return;
    const p = this.env.ROOM.get(this.env.ROOM.idFromName('!box')).fetch('https://room/box', { method: 'POST', body: JSON.stringify({ op: 'netadd', item: { room: this.code, ...x } }) }).then(r => r.text()).catch(() => {});
    if (this.ctx.waitUntil) this.ctx.waitUntil(p);
  }
  noteLost(all) { const now = Date.now(); for (const [k, l] of this.lost) if (all || now - l.at > NET_WAIT) { this.lost.delete(k); this.note({ ...l.was, end: 'gone', away: 0 }); } }

  hello(c, m) {
    const refuse = (op, code) => { send(c, { op }); this.end(c, code, op); };
    if (m.op === 'host') {
      const token = String(m.token || '');
      if (token.length < 16 || token.length > 64) return this.end(c, 4000, 'bad token');
      if (this.token && this.token !== token) return refuse('taken', 4002);
      const old = this.host;
      if (!this.token) { this.openAt = Date.now(); (this.st = this.st || {}).rooms = 1; this.lively = false; }
      this.token = token; this.host = c; this.goneAt = 0; this.busyAt = Date.now(); c.role = 'host'; this.met(c, m);
      if (old) { old.role = 'old'; this.end(old, 4001, 'replaced'); } // ведущий открыл комнату в другой вкладке
      this.ready(c, m, { op: 'ok', mic: !!this.env.AI }); this.peek(c);
      for (const g of this.guests.values()) send(g, { op: 'host', on: true }); // игроки представятся заново
    } else if (m.op === 'join') {
      if (!this.token) return refuse('noroom', 4005);
      if (this.guests.size >= MAX_GUESTS) return refuse('full', 4004);
      c.role = 'guest'; c.cid = 'c' + (++this.seq); this.met(c, m);
      this.guests.set(c.cid, c);
      if (!this.lively) { this.lively = true; (this.st = this.st || {}).joined = 1; } // в комнату пришёл хоть кто-то, кроме ведущего
      this.ready(c, m, { op: 'ok', on: !!this.host, mic: !!this.env.AI }); this.peek(c);
    } else this.end(c, 4000, 'bad hello');
  }

  // страница новой версии получает ключ линии, старая работает с одним соединением, как раньше
  ready(c, m, o) { const line = m.v >= 3 ? crypto.randomUUID() : ''; put(c.k, JSON.stringify(line ? { ...o, line } : o)); if (line) { c.line = line; this.lines.set(line, c); } }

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
      if (low(text).length > 3 && low(text).every(w => known.has(w)) && text.split(/[,，、]/).length > 3) text = ''; // на шуме модель может просто повторить подсказку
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

  // старые записи об обрывах удаляются сами, даже если никто не играет и не смотрит
  async netClean() {
    const st = this.ctx.storage, l = [...(await st.list({ prefix: 'n:', limit: 1000 })).keys()], old = 'n:' + new Date(Date.now() - NET_DAYS * 864e5).toISOString();
    const kill = l.filter((k, i) => k < old || i < l.length - NET_KEEP);
    for (let i = 0; i < kill.length; i += 100) await st.delete(kill.slice(i, i + 100));
    return l.length - kill.length;
  }
  async alarm() { if (await this.netClean()) await this.ctx.storage.setAlarm(Date.now() + 864e5); }

  // ящик с отзывами и журнал связи: одна комната с особым именем
  async box(q) {
    const st = this.ctx.storage, day = new Date().toISOString().slice(0, 10);
    if (q.op === 'netadd') {
      let m = await st.get('nday'); if (!m || m.day !== day) m = { day, n: 0 };
      if (++m.n > NET_DAY) return { error: 'limit' };
      await st.put({ nday: m, ['n:' + new Date().toISOString() + Math.random().toString(36).slice(2, 6)]: { at: Date.now(), ...q.item } });
      if (m.n % 50 === 0) await this.netClean();
      if (!await st.getAlarm()) await st.setAlarm(Date.now() + 864e5);
      return { ok: true };
    }
    if (q.op === 'net') { await this.netClean(); return { items: [...(await st.list({ prefix: 'n:', reverse: true, limit: NET_KEEP })).values()], days: NET_DAYS }; }
    if (q.op === 'netdel') { for (;;) { const l = [...(await st.list({ prefix: 'n:', limit: 100 })).keys()]; if (!l.length) return { ok: true }; await st.delete(l); } }
    if (q.op === 'list') return { items: [...(await st.list({ prefix: 'f:', reverse: true, limit: 500 })).entries()].map(([id, x]) => ({ id, ...x })), all: await st.get('fcount') || 0 };
    if (q.op === 'del') { if (!/^f:/.test(q.id) || !await st.delete(q.id)) return { ok: false }; await st.put('fcount', Math.max(0, (await st.get('fcount') || 0) - 1)); return { ok: true }; }
    if (q.op === 'ping') return { ok: true };
    if (q.op === 'tally' || q.op === 'solo') {
      const d = q.op === 'tally' ? q.d : { solo: 1, from: q.f ? { [q.f]: 1 } : {}, langs: q.l ? { [q.l]: 1 } : {} };
      if (q.op === 'solo') {
        let s = await st.get('sday'); if (!s || s.day !== day) s = { day, all: 0, ip: {} };
        if (s.all >= SOLO_DAY || (s.ip[q.ip] || 0) >= SOLO_IP) return { ok: false };
        s.all++; s.ip[q.ip] = (s.ip[q.ip] || 0) + 1; await st.put('sday', s);
      }
      const x = await st.get('d:' + day) || { day };
      for (const k of ['rooms', 'joined', 'start', 'done', 'ppl', 'tales', 'sec', 'solo']) if (d[k]) x[k] = (x[k] || 0) + num(d[k], 1e7);
      for (const k of ['langs', 'from']) for (const [w, n] of Object.entries(d[k] || {})) { const o = x[k] = x[k] || {}, y = o[w] || Object.keys(o).length < 30 ? w : 'other'; o[y] = (o[y] || 0) + num(n, 1e6); }
      await st.put('d:' + day, x); return { ok: true };
    }
    if (q.op === 'days') {
      const l = [...(await st.list({ prefix: 'd:', reverse: true, limit: 128 })).entries()];
      for (const [k] of l.slice(DAYS)) await st.delete(k);
      return { items: l.slice(0, DAYS).map(x => x[1]) };
    }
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

  bye(c, code) {
    if (!this.all.delete(c)) return;
    this.lines.delete(c.line); const k = c.k || c.last || {}, ago = c.gone ? Date.now() - c.gone : 0;
    // 1000 и 1005: вышел сам; 4001, 4006 и 4009 закрыли мы. Остальное похоже на обрыв
    if (c.role && c.tag && !c.dup && ![1000, 1005, 4001, 4006, 4009].includes(code || 1006) && (c.role === 'host' || this.token))
      this.lost.set(c.tag, { at: Date.now(), was: { who: c.who, role: c.role === 'host' ? 'host' : 'guest', quiet: num(Date.now() - c.seen, 36e5), code: code || 1006, sec: num((Date.now() - k.at) / 1000, 1e6), b: k.out, n: k.msgs, tries: 0, hid: 0 } });
    if (this.host === c) {
      this.host = null; this.goneAt = Date.now();
      for (const g of this.guests.values()) send(g, { op: 'host', on: false });
    } else if (c.role === 'guest' && this.guests.delete(c.cid)) send(this.host, { op: 'out', c: c.cid, ago });
  }

  tick() {
    const now = Date.now(), reset = ++this.beat % 5 === 0;
    for (const c of [...this.all]) {
      if (now - c.seen > DEAD) { this.end(c, 4007, 'silent'); continue; }
      if (reset) c.n = 0;
      if (!c.role) continue;
      put(c.k, '{"op":"hb"}');
      if (!c.line) continue;
      const deaf = c.k && now - c.k.seen > 5000; // вкладка нас по основному не слышит или мы её: говорим ей об этом по запасному
      for (const k of spares(c)) if (now - k.seen > 45000) this.drop(k); else if (deaf) put(k, '{"op":"hb","deaf":1}'); else if (this.beat % 10 === 0) put(k, '{"op":"hb"}');
    }
    if (this.host && now - this.busyAt > (this.guests.size ? IDLE : ALONE)) this.end(this.host, 4009, 'idle');
    if (this.token && !this.host && now - this.goneAt > (this.guests.size ? KEEP : EMPTY)) {
      this.token = null;
      for (const g of [...this.guests.values()]) this.end(g, 4006, 'room closed');
    }
    this.noteLost(!this.token);
    if (this.openAt && now - this.openAt > 30 * 60000) this.flush();
    if (!this.all.size && !this.token) { clearInterval(this.timer); this.timer = null; this.flush(); }
  }
}
