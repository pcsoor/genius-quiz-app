import http from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import { Room, cleanSettings } from './game.js';

const PORT = Number(process.env.PORT) || 3000;
const ROOM_TTL = 12 * 3600e3, MAX_ROOMS = 500;
const LETTERS = 'ABCDEFGHJKLMNPRSTUVXYZ';
const rooms = new Map();

// ---- static files, loaded once
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml', woff2: 'font/woff2', webmanifest: 'application/manifest+json' };
const files = new Map();
const root = new URL('./public/', import.meta.url);
for (const dir of ['', 'fonts/']) {
  for (const e of readdirSync(new URL(dir, root), { withFileTypes: true })) {
    const type = TYPES[e.name.split('.').pop()];
    if (e.isFile() && type) files.set('/' + dir + e.name, { type, body: readFileSync(new URL(dir + e.name, root)) });
  }
}

const server = http.createServer(async (req, res) => {
  let path;
  try { path = new URL(req.url, 'http://x').pathname; } catch { res.writeHead(400).end(); return; }
  if (path === '/healthz') { res.end('ok'); return; }
  const qr = path.match(/^\/qr\/([A-Z]{4})\.svg$/);
  if (qr) {
    const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0] === 'https' ? 'https' : 'http';
    try {
      const svg = await QRCode.toString(`${proto}://${req.headers.host}/${qr[1]}`, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' });
      res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'private, max-age=600' }).end(svg);
    } catch { res.writeHead(500).end(); }
    return;
  }
  const page = path === '/' || /^\/[A-Za-z]{4}(\/(jatekmester|kijelzo))?$/.test(path);
  const file = files.get(page ? '/index.html' : path);
  if (!file) { res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found'); return; }
  res.writeHead(200, {
    'content-type': file.type,
    'cache-control': path.startsWith('/fonts/') ? 'public, max-age=604800' : 'no-cache',
    'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  }).end(file.body);
});

// ---- rooms
function newCode() {
  let c;
  do c = Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join(''); while (rooms.has(c));
  return c;
}
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 32 * 1024 });
const send = (ws, msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };

function broadcast(room) {
  const state = room.view();
  for (const ws of wss.clients) {
    if (ws.room !== room) continue;
    if (ws.role === 'player') {
      const p = ws.player;
      if (room.players.get(p.id) !== p) {
        ws.room = ws.player = ws.role = null;
        send(ws, { t: 'kicked' });
        continue;
      }
      send(ws, { t: 'state', state, you: { id: p.id, name: p.name, team: p.team } });
    } else if (ws.role === 'host') send(ws, { t: 'state', state, backup: room.backup() });
    else send(ws, { t: 'state', state });
  }
}
function leave(ws) {
  const { room, player } = ws;
  ws.room = ws.player = ws.role = null;
  if (room && player) { player.online--; broadcast(room); }
}
function enter(ws, room, role, player = null) {
  leave(ws);
  Object.assign(ws, { room, role, player });
  if (player) player.online++;
  room.touched = Date.now();
}

function handle(ws, d) {
  if (d.t === 'sync') { send(ws, { t: 'sync', c: d.c, s: Date.now() }); return; }

  if (d.t === 'create') {
    if (rooms.size >= MAX_ROOMS) return send(ws, { t: 'error', code: 'full' });
    const room = new Room(newCode(), () => broadcast(room));
    room.settings = cleanSettings(d.settings);   // the game master's last used settings
    rooms.set(room.code, room);
    enter(ws, room, 'host');
    send(ws, { t: 'created', code: room.code, token: room.hostToken });
    return broadcast(room);
  }

  if (d.t === 'enter') {
    let room = rooms.get(d.code);
    if (!room && d.role === 'host' && d.backup && rooms.size < MAX_ROOMS && d.backup.hostToken === d.token) {
      room = Room.restore(d.backup, () => broadcast(room));
      if (room && !rooms.has(room.code)) rooms.set(room.code, room); else room = null;
    }
    if (!room) return send(ws, { t: 'error', code: 'noroom' });
    if (d.role === 'host') {
      if (d.token !== room.hostToken) return send(ws, { t: 'error', code: 'nothost' });
      enter(ws, room, 'host');
    } else {
      const p = d.role === 'player' && room.findPlayer(d.token);
      enter(ws, room, p ? 'player' : 'screen', p || null);
      if (d.role === 'player' && !p) send(ws, { t: 'needjoin' });
    }
    return broadcast(room);
  }

  const { room } = ws;
  if (!room) return;
  room.touched = Date.now();

  if (d.t === 'join' && ws.role === 'screen') {
    const p = room.addPlayer(d.name, d.team);
    if (!p) return send(ws, { t: 'error', code: 'joinfail' });
    enter(ws, room, 'player', p);
    send(ws, { t: 'joined', token: p.token });
    return broadcast(room);
  }
  if (ws.role === 'host' && d.t === 'host') {
    room.host(d.cmd, d);
    return broadcast(room);
  }
  if (ws.role === 'player') {
    if (d.t === 'buzz') { if (room.press(ws.player, d.at)) broadcast(room); return; }
    if (d.t === 'pick' && room.m.picker === ws.player.team && room.pickTopic(d.topic)) return broadcast(room);
    if (d.t === 'team' && room.m.phase === 'lobby' && (d.team === 0 || d.team === 1)) {
      ws.player.team = d.team;
      return broadcast(room);
    }
  }
}

wss.on('connection', (ws) => {
  ws.alive = true;
  ws.budget = 60;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});
  ws.on('close', () => leave(ws));
  ws.on('message', (raw) => {
    if (--ws.budget < 0) return;
    let d;
    try { d = JSON.parse(raw); } catch { return; }
    if (!d || typeof d !== 'object') return;
    try { handle(ws, d); } catch (e) { console.error('message failed', e); }
  });
});
setInterval(() => { for (const ws of wss.clients) ws.budget = Math.min(60, ws.budget + 20); }, 1000);
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
  for (const [code, room] of rooms) if (Date.now() - room.touched > ROOM_TTL) rooms.delete(code);
}, 20000);

server.listen(PORT, () => console.log(`Kacsagomb: http://localhost:${PORT}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => process.exit(0));
