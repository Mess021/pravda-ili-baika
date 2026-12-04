// Сервер соединения (signaling) для «Правда или байка».
// Он только знакомит браузеры друг с другом; сама игра и истории идут напрямую между игроками.
const { PeerServer } = require('peer');

const port = Number(process.env.PORT) || 9000;
let online = 0;

const server = PeerServer({
  port,
  path: '/',
  proxied: true,            // за прокси хостинга (Render и т.п.)
  allow_discovery: false,   // нельзя получить список всех подключённых
  alive_timeout: 60000,
  concurrent_limit: 5000,
  corsOptions: { origin: true },
});

server.on('connection', () => { online++; });
server.on('disconnect', () => { online = Math.max(0, online - 1); });

setInterval(() => console.log(new Date().toISOString(), 'online:', online), 10 * 60 * 1000).unref();
console.log('Signal server listening on port', port);
