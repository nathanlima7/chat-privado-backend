/**
 * Chat Efêmero — servidor SOZINHO no Render Free
 *
 * SEPARAÇÃO:
 *  - A pasta public/ vai para o NETLIFY (é o site/PWA).
 *  - ESTE arquivo vai sozinho para o RENDER (é só o servidor).
 *  - O endereço do Render é colado em public/app.js, na constante
 *    SERVER_URL. Este arquivo NÃO serve mais nenhum arquivo HTML/CSS/JS.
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
 *  8. Não há CRUD/REST de mensagens. A conversa é só WebSocket:
 *     o cliente envia { type: 'message', text } e recebe o mesmo
 *     formato de volta. Não há editar nem apagar mensagem depois.
 */

const http = require('http');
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

// ---- HTTP mínimo: só / e /healthz, para o Render saber que está vivo ----
// Não serve a pasta public/. Ela está no Netlify.
const server = http.createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({
    ok: true,
    name: 'chat-efemero-server',
    online: clients.size,
    max: MAX_USERS,
    note: 'Servidor só de WebSocket. O site (PWA) está no Netlify.',
  }));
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
  console.log(`Chat Efêmero (servidor) no ar na porta ${PORT} — máx. ${MAX_USERS} online, nada salvo.`);
});
