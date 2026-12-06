/**
 * Chat Efêmero — servidor simples para Render Free
 *
 * REGRAS GARANTIDAS NO CÓDIGO (não só na promessa):
 *  1. Só texto. Nenhum arquivo, imagem ou áudio é aceito.
 *  2. Nada é salvo. Não há banco de dados, arquivo, log de mensagem,
 *     cookie, localStorage no servidor ou qualquer persistência.
 *     Tudo vive em `messages` e `clients`, que são variáveis em RAM.
 *  3. Quando a última pessoa sai, a RAM é limpa: messages.length = 0.
 *     Reiniciar o servidor também apaga tudo.
 *  4. Cada conexão recebe um ID aleatório (UUID) e um nick aleatório.
 *     Reconectar = nova identidade. Não há cadastro, login ou senha.
 *  5. Sem notificações. Nenhum push, nenhum e-mail, nenhuma Notification API.
 *  6. Uma única conversa para todos. Sem salas, sem canais.
 *  7. Máximo 7 pessoas conectadas ao mesmo tempo. A 8ª é recusada
 *     até alguém sair e liberar a vaga.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 10000;
const MAX_USERS = 7;
const MAX_TEXT = 1000;          // limite por mensagem, só texto
const MAX_MESSAGES_IN_RAM = 200; // só as últimas 200, em RAM

// ---- Estado: somente RAM, nunca disco ----
const messages = [];            // { id, nick, text, time }
const clients = new Map();      // ws -> { id, nick }

const NICK_WORDS = [
  'Raposa', 'Coruja', 'Lobo', 'Gato', 'Onça', 'Tatu', 'Arara',
  'Golfinho', 'Pinguim', 'Coala', 'Panda', 'Falcão', 'Búfalo',
  'Cervo', 'Lontra', 'Guaxinim', 'Tigre', 'Leão', 'Urso', 'Zebra',
];

function randomNick() {
  const used = new Set([...clients.values()].map((c) => c.nick));
  for (let i = 0; i < 50; i++) {
    const nick = `${NICK_WORDS[Math.floor(Math.random() * NICK_WORDS.length)]}-${10 + Math.floor(Math.random() * 90)}`;
    if (!used.has(nick)) return nick;
  }
  return `Visitante-${100 + Math.floor(Math.random() * 900)}`;
}

function nowTime() {
  return new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function broadcast(obj) {
  const data = JSON.stringify(obj);
  for (const ws of clients.keys()) {
    if (ws.readyState === 1) ws.send(data);
  }
}

function broadcastPresence() {
  broadcast({ type: 'presence', online: clients.size, max: MAX_USERS });
}

function clearIfEmpty() {
  // Regra central: ninguém online = nada na memória.
  if (clients.size === 0) messages.length = 0;
}

// ---- Servidor HTTP: só serve os arquivos estáticos do PWA ----
const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const server = http.createServer((req, res) => {
  // Sem cookies, sem rastreamento. Headers anti-cache para conteúdo dinâmico.
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.url === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, online: clients.size, max: MAX_USERS }));
    return;
  }

  let filePath = req.url === '/' ? '/index.html' : decodeURIComponent(req.url.split('?')[0]);
  filePath = path.normalize(path.join(PUBLIC_DIR, filePath));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403); res.end(); return;
  }
  const ext = path.extname(filePath);
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Não encontrado');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
});

// ---- WebSocket: a conversa ao vivo, só em RAM ----
const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  // Limite de 7 simultâneos — sem identidade, é por conexão ativa.
  if (clients.size >= MAX_USERS) {
    ws.send(JSON.stringify({ type: 'full', max: MAX_USERS }));
    ws.close(1013, 'Sala cheia');
    return;
  }

  const me = { id: crypto.randomUUID(), nick: randomNick() };
  clients.set(ws, me);

  // Boas-vindas + histórico atual (só o que ainda está na RAM).
  ws.send(JSON.stringify({
    type: 'welcome',
    id: me.id,
    nick: me.nick,
    online: clients.size,
    max: MAX_USERS,
    history: messages,
  }));
  broadcastPresence();
  broadcast({ type: 'system', text: `${me.nick} entrou na conversa.` });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    // Só texto. Qualquer outro tipo é ignorado.
    if (!msg || msg.type !== 'message') return;
    if (typeof msg.text !== 'string') return;

    const text = msg.text.trim().slice(0, MAX_TEXT);
    if (!text) return;

    const item = {
      id: crypto.randomUUID(),
      nick: me.nick,
      text, // texto puro; o cliente exibe com textContent (sem HTML)
      time: nowTime(),
    };

    messages.push(item);
    if (messages.length > MAX_MESSAGES_IN_RAM) messages.shift();
    broadcast({ type: 'message', ...item });
  });

  const leave = () => {
    if (!clients.has(ws)) return;
    clients.delete(ws);
    broadcast({ type: 'system', text: `${me.nick} saiu da conversa.` });
    broadcastPresence();
    clearIfEmpty(); // última saída apaga tudo da RAM
  };

  ws.on('close', leave);
  ws.on('error', leave);
});

server.listen(PORT, () => {
  // Log mínimo, sem conteúdo de mensagem, sem IP, sem identificação.
  console.log(`Chat Efêmero no ar na porta ${PORT} — máx. ${MAX_USERS} online, nada salvo.`);
});
