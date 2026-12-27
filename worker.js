// Сервер игры O RLY?! («Да Ладно?!») для Cloudflare Workers (бесплатный тариф, не засыпает).
// Страницу и картинки Cloudflare отдаёт сам, а этот код передаёт сообщения между ведущим и игроками.
// Каждая комната — отдельный объект Room. Партия живёт во вкладке ведущего, истории нигде не записываются.

const HB = 2000;                 // пульс для браузеров
const DEAD = 14000;              // столько молчит вкладка — считаем, что связь пропала
const KEEP = 10 * 60 * 1000;     // столько ждём ведущего, если он пропал
const IDLE = 3 * 3600 * 1000;    // столько в комнате ничего не происходит — отпускаем, чтобы не тратить лимит
const MAX_GUESTS = 24, MAX_MSG = 128 * 1024, MAX_MSGS_10S = 200;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname !== '/ws') return new Response('not found', { status: 404 });
    if (req.headers.get('upgrade') !== 'websocket') return new Response('websocket only', { status: 426 });
    const code = (url.searchParams.get('room') || '').toUpperCase();
    if (!/^[A-Z]{4}$/.test(code)) return new Response('bad room', { status: 400 });
    return env.ROOM.get(env.ROOM.idFromName(code)).fetch(req);
  },
};

const send = (c, o) => { if (c) try { c.ws.send(JSON.stringify(o)); } catch (e) {} };

export class Room {
  constructor() {
    this.all = new Set();      // все сокеты: { ws, role, cid, seen, n }
    this.guests = new Map();   // cid -> игрок
    this.host = null; this.token = null;
    this.goneAt = 0; this.busyAt = 0; this.beat = 0; this.seq = 0; this.timer = null;
  }

  fetch() {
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
      send(c, { op: 'ok' });
      for (const g of this.guests.values()) send(g, { op: 'host', on: true }); // игроки представятся заново
    } else if (m.op === 'join') {
      if (!this.token) return refuse('noroom', 4005);
      if (this.guests.size >= MAX_GUESTS) return refuse('full', 4004);
      c.role = 'guest'; c.cid = 'c' + (++this.seq);
      this.guests.set(c.cid, c);
      send(c, { op: 'ok', on: !!this.host });
    } else this.end(c, 4000, 'bad hello');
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
    if (this.host && now - this.busyAt > IDLE) this.end(this.host, 4009, 'idle');
    if (this.token && !this.host && now - this.goneAt > KEEP) {
      this.token = null;
      for (const g of [...this.guests.values()]) this.end(g, 4006, 'room closed');
    }
    if (!this.all.size && !this.token) { clearInterval(this.timer); this.timer = null; }
  }
}
