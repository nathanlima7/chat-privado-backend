/**
 * Chat Efêmero — servidor SOZINHO no Render Free
 *
 * SEPARAÇÃO:
 *  - A pasta public/ vai para o NETLIFY (é o site/PWA).
 *  - ESTE arquivo vai sozinho para o RENDER (é só o servidor).
 *  - O endereço do Render é colado em public/app.js, na constante
 *    SERVER_URL. Este arquivo NÃO serve nenhum arquivo HTML/CSS/JS.
 *
 * ANONIMATO TOTAL — NÃO HÁ IDENTIDADE NESTE ARQUIVO:
 *  - Sem nick, sem ID de usuário, sem horário, sem contador de
 *    online, sem "entrou/saiu". Uma mensagem é só o texto dela.
 *  - O servidor não guarda quem enviou o quê: `messages` é uma
 *    lista de { text, color } em RAM, sem autor, sem IP, sem hora.
 *  - A cor é sorteada POR MENSAGEM, não por autor: cada mensagem
 *    recebe uma cor pastel aleatória da paleta abaixo (nunca a
 *    mesma da mensagem anterior, para mensagens seguidas se
 *    distinguirem). A mesma pessoa terá cores diferentes ao longo
 *    da conversa, e pessoas diferentes podem repetir a mesma cor
 *    — a cor ajuda a se localizar num intervalo curto, mas não
 *    identifica quem escreveu. Ela não é derivada de nick, ID ou IP.
 *  - Não há como cruzar uma mensagem com um IP ou uma máquina
 *    a partir do que o servidor guarda — porque ele não guarda
 *    nada disso. Nem o IP da conexão é lido ou registrado.
 *  - Sem notificações. Sem CRUD/REST. Só WebSocket: o cliente
 *    envia { type: 'message', text } e recebe o mesmo formato.
 *
 * NADA É SALVO:
 *  - Sem banco, sem arquivo, sem log de mensagem, sem cookie.
 *  - Quando a última pessoa sai, a RAM é limpa.
 *  - Reiniciar o servidor também apaga tudo.
 *  - Uma única conversa para todos. Máximo 7 pessoas ao mesmo
 *    tempo. A 8ª é recusada até alguém sair e liberar a vaga.
 */

const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 10000;
const MAX_USERS = 7;
const MAX_TEXT = 1000;          // limite por mensagem, só texto
const MAX_MESSAGES_IN_RAM = 200; // só as últimas 200, em RAM

// ---- Estado: somente RAM, nunca disco ----
// Cada item é só { text, color }. Sem autor, sem hora, sem IP, sem ID.
const messages = [];
const clients = new Set(); // só as conexões ativas, sem identidade

// 12 tons pastel — cor sorteada por mensagem, nunca por autor.
const PASTELS = [
  { bg: '#dbeafe', border: '#bfdbfe' }, // azul bebê
  { bg: '#fce7f3', border: '#fbcfe8' }, // rosa bebê
  { bg: '#dcfce7', border: '#bbf7d0' }, // verde pastel
  { bg: '#fef9c3', border: '#fde68a' }, // amarelo pastel
  { bg: '#ede9fe', border: '#ddd6fe' }, // lavanda
  { bg: '#ffedd5', border: '#fed7aa' }, // pêssego
  { bg: '#ccfbf1', border: '#99f6e4' }, // menta
  { bg: '#e0f2fe', border: '#bae6fd' }, // céu
  { bg: '#f3e8ff', border: '#e9d5ff' }, // lilás
  { bg: '#ffe4e6', border: '#fecdd3' }, // rosa claro
  { bg: '#d1fae5', border: '#a7f3d0' }, // verde água
  { bg: '#e0e7ff', border: '#c7d2fe' }, // azul acinzentado
];
let deck = [];
function randomPastel() {
  // Baralho embaralhado: as 12 cores saem em ordem aleatória e
  // só repetem depois que todas já apareceram — assim a conversa
  // usa o máximo de tons possível, sem repetir em seguida.
  // Continua sendo por mensagem, nunca por autor.
  if (deck.length === 0) {
    deck = PASTELS.map((c, i) => i);
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
  }
  return PASTELS[deck.pop()];
}

function broadcast(obj) {
  const data = JSON.stringify(obj);
  for (const ws of clients) {
    if (ws.readyState === 1) ws.send(data);
  }
}

function clearIfEmpty() {
  // Regra central: ninguém online = nada na memória.
  if (clients.size === 0) messages.length = 0;
}

// ---- HTTP mínimo: só para o Render saber que está vivo ----
// Não serve a pasta public/. Ela está no Netlify.
// Responde só ok:true — nem a contagem de online é exposta aqui.
const server = http.createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ ok: true }));
});

// ---- WebSocket: a conversa ao vivo, só em RAM ----
const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  // Limite de 7 simultâneos — por conexão ativa, sem identidade.
  if (clients.size >= MAX_USERS) {
    ws.send(JSON.stringify({ type: 'full' }));
    ws.close(1013);
    return;
  }

  clients.add(ws);

  // Boas-vindas + histórico atual (só o que ainda está na RAM).
  // Sem ID, sem nick, sem contagem: só as mensagens, sem autor.
  ws.send(JSON.stringify({ type: 'welcome', history: messages }));

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    // Só texto. Qualquer outro tipo é ignorado.
    if (!msg || msg.type !== 'message') return;
    if (typeof msg.text !== 'string') return;

    const text = msg.text.trim().slice(0, MAX_TEXT);
    if (!text) return;

    const color = randomPastel();
    messages.push({ text, color });
    if (messages.length > MAX_MESSAGES_IN_RAM) messages.shift();
    broadcast({ type: 'message', text, color });
  });

  const leave = () => {
    if (!clients.has(ws)) return;
    clients.delete(ws);
    clearIfEmpty(); // última saída apaga tudo da RAM
  };

  ws.on('close', leave);
  ws.on('error', leave);
});

server.listen(PORT, () => {
  // Log mínimo, sem conteúdo de mensagem, sem IP, sem identificação.
  console.log(`Chat Efêmero (servidor) no ar na porta ${PORT} — máx. ${MAX_USERS} online, nada salvo.`);
});
