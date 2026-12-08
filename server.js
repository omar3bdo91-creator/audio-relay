// خادم الترحيل (Relay): يستقبل الصوت من "المرسل" ويوزّعه على "المستقبلين" في نفس الغرفة.
// يعمل عبر الإنترنت، فلا يلزم أن يكون الجهازان على نفس الشبكة.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;
const SENDER_KEY = process.env.SENDER_KEY || 'change-me';
if (SENDER_KEY === 'change-me') {
  console.warn('[!] تحذير: غيّر SENDER_KEY عبر متغير البيئة قبل النشر على الإنترنت.');
}

const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.css': 'text/css' };

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  if (p === '/health') { res.writeHead(200); return res.end('ok'); }
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

// room code -> { sender, format, listeners:Set }
const rooms = new Map();
const getRoom = (code) => {
  if (!rooms.has(code)) rooms.set(code, { sender: null, format: null, listeners: new Set() });
  return rooms.get(code);
};
const safeEq = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const sendJSON = (ws, obj) => { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); };
const broadcastStatus = (room) => {
  for (const l of room.listeners) sendJSON(l, { type: 'status', senderOnline: !!room.sender, format: room.format });
  if (room.sender) sendJSON(room.sender, { type: 'listeners', count: room.listeners.size });
};

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 256 * 1024 });

wss.on('connection', (ws, req) => {
  const q = new URL(req.url, 'http://x').searchParams;
  const role = q.get('role');
  const code = (q.get('room') || '').trim();
  if (code.length < 6) { ws.close(4001, 'room code must be >= 6 chars'); return; }
  const room = getRoom(code);
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  if (role === 'sender') {
    if (!safeEq(q.get('key') || '', SENDER_KEY)) { ws.close(4003, 'bad sender key'); return; }
    if (room.sender) room.sender.close(4000, 'replaced by new sender');
    room.sender = ws;
    sendJSON(ws, { type: 'welcome' });
    console.log(`[+] sender connected room=${code.slice(0, 3)}***`);
    ws.on('message', (data, isBinary) => {
      if (!isBinary) {
        try {
          const m = JSON.parse(data.toString());
          if (m.type === 'format') { room.format = { codec: m.codec, rate: m.rate }; broadcastStatus(room); }
        } catch {}
        return;
      }
      for (const l of room.listeners) {
        // تخطَّ المستمع البطيء لتجنب تراكم التأخير
        if (l.readyState === 1 && l.bufferedAmount < 512 * 1024) l.send(data, { binary: true });
      }
    });
    ws.on('close', () => {
      if (room.sender === ws) { room.sender = null; broadcastStatus(room); console.log('[-] sender left'); }
      if (!room.sender && room.listeners.size === 0) rooms.delete(code);
    });
    broadcastStatus(room);
  } else if (role === 'listener') {
    room.listeners.add(ws);
    console.log(`[+] listener joined (${room.listeners.size})`);
    ws.on('close', () => {
      room.listeners.delete(ws);
      broadcastStatus(room);
      if (!room.sender && room.listeners.size === 0) rooms.delete(code);
    });
    broadcastStatus(room);
  } else {
    ws.close(4002, 'unknown role');
  }
});

// نبضات للحفاظ على الاتصال عبر الوكلاء (Proxies) واكتشاف الاتصالات الميتة
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false; ws.ping();
  }
}, 25000);

server.listen(PORT, () => console.log(`Relay server on http://localhost:${PORT}  (WebSocket: /ws)`));
