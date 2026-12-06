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
 *    online, sem "entrou/saiu". Uma mensagem é só o ciphertext dela.
 *  - O servidor NÃO VÊ O CONTEÚDO: desde a v2, o cliente cifra com
 *    AES-GCM antes de enviar (E2E). O que trafega e o que fica em
 *    RAM é só { iv, ct } — bytes opacos. A chave nunca chega aqui.
 *  - Sem autor, sem IP associado a mensagem, sem hora. O IP da
 *    conexão é lido APENAS para um contador em RAM de conexões
 *    simultâneas por IP (antiabuso, some em ≤60s, nunca cruzado
 *    com mensagens). Ver README, seção "Limites honestos".
 *  - A cor é sorteada POR MENSAGEM, não por autor: cada mensagem
 *    recebe uma cor pastel aleatória da paleta abaixo (nunca a
 *    mesma da mensagem anterior, para mensagens seguidas se
 *    distinguirem). A mesma pessoa terá cores diferentes ao longo
 *    da conversa. Cor não identifica ninguém.
 *  - Sem notificações. Sem CRUD/REST. Só WebSocket: o cliente
 *    envia { type: 'message', iv, ct } e recebe o mesmo formato.
 *
 * ACESSO POR TOKEN (item 2):
 *  - A primeira conexão de uma sala vazia define o tokenHash
 *    (SHA-256 do token de convite, calculado no navegador). As
 *    seguintes precisam do MESMO hash, comparado com
 *    timingSafeEqual.
 *  - O servidor NUNCA vê o token: só o hash. Como o token é a
 *    semente da chave E2E (HKDF), quem tem o token lê a conversa;
 *    quem não tem, não decifra nada mesmo que o servidor vaze.
 *
 * NADA É SALVO:
 *  - Sem banco, sem arquivo, sem log de mensagem, sem cookie.
 *  - Quando a última pessoa sai, a RAM é limpa (mensagens + sala).
 *  - Reiniciar o servidor também apaga tudo.
 *  - TTL absoluto de 1h encerra a sala mesmo com gente ativa.
 *  - Uma única conversa para todos. Máximo 7 pessoas ao mesmo
 *    tempo. A 8ª é recusada até alguém sair e liberar a vaga.
 */

const http = require('http');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 10000;
const MAX_USERS = 7;
const MAX_CT_LEN = 2000;         // base64 do ciphertext (≈1000 chars UTF-8)
const MAX_IV_LEN = 32;           // base64 do IV (12 bytes)
const MAX_FRAME = 4096;          // bytes por frame WebSocket (proteção contra DoS de memória)
const MAX_MESSAGES_IN_RAM = 200; // só as últimas 200, em RAM
const ROOM_TTL_MS = 60 * 60 * 1000; // 1h absoluta — a sala é efêmera de verdade
const PING_MS = 30 * 1000;       // ping para derrubar conexão ociosa
const AUTH_TIMEOUT_MS = 5000;    // tempo para o handshake { type:'auth', tokenHash }
const RATE_BURST = 5;            // mensagens por janela
const RATE_REFILL_MS = 1000;     // 1 msg/s sustentada

// Lista de origens permitidas (CSV). Vazio = aceita qualquer origem
// (útil no dev local). Em produção, definir no painel do Render:
//   ALLOWED_ORIGINS=https://chat-efemero.netlify.app
//
// Observação honesta: Origin é falsificável por clientes fora do
// navegador. É uma barreira contra CSRF/abuso casual, NÃO é
// autenticação. A autenticação real é o token (handshake abaixo).
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

function validateOrigin(req) {
  if (!ALLOWED_ORIGINS.length) return true;
  const origin = req.headers.origin || '';
  return ALLOWED_ORIGINS.includes(origin);
}

// ---- Estado: somente RAM, nunca disco ----
// Cada item é só { ct, iv, color }. Sem autor, sem hora, sem IP, sem ID.
// ct e iv são base64; o servidor não consegue decifrar (não tem a chave).
const messages = [];
const clients = new Set(); // só as conexões ativas, sem identidade

// Sala (uma única conversa para todos). Some quando todos saem
// ou quando o TTL absoluto estoura.
// { tokenHash: Buffer, createdAt: number }
let room = null;
let ttlTimer = null;

// Contador de conexões por IP, só para antiabuso. Some em ≤60s,
// nunca é cruzado com mensagens. Se ALLOWED_ORIGINS já limita o
// abuso, este contador é uma segunda camada.
const ipConns = new Map(); // ip -> { count, timer }
const MAX_CONNS_PER_IP = 10;

function trackIp(req, delta) {
  const ip = req.socket.remoteAddress || 'unknown';
  let entry = ipConns.get(ip);
  if (!entry) {
    if (delta < 0) return;
    entry = { count: 0, timer: null };
    ipConns.set(ip, entry);
  }
  entry.count += delta;
  if (entry.count <= 0) {
    clearTimeout(entry.timer);
    ipConns.delete(ip);
    return;
  }
  // Se o IP zerar por inatividade, esquece (não vira log).
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    const cur = ipConns.get(ip);
    if (cur && cur.count <= 0) ipConns.delete(ip);
  }, 60000);
}

function ipAllowed(req) {
  const ip = req.socket.remoteAddress || 'unknown';
  const entry = ipConns.get(ip);
  return !entry || entry.count < MAX_CONNS_PER_IP;
}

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
  if (clients.size === 0) {
    messages.length = 0;
    room = null;
    clearTimeout(ttlTimer);
    ttlTimer = null;
  }
}

function scheduleRoomExpiry() {
  clearTimeout(ttlTimer);
  if (!room) return;
  const elapsed = Date.now() - room.createdAt;
  const remaining = Math.max(0, ROOM_TTL_MS - elapsed);
  ttlTimer = setTimeout(() => {
    // TTL absoluto: a sala morre mesmo com gente ativa. Avisa e fecha.
    broadcast({ type: 'expired' });
    for (const ws of clients) {
      try { ws.close(1001, 'room-expired'); } catch {}
    }
    clients.clear();
    messages.length = 0;
    room = null;
    ttlTimer = null;
  }, remaining);
  if (ttlTimer.unref) ttlTimer.unref();
}

// Token bucket simples por conexão (item 3c).
function makeLimiter(burst = RATE_BURST, refillMs = RATE_REFILL_MS) {
  let tokens = burst;
  let last = Date.now();
  return () => {
    const now = Date.now();
    tokens = Math.min(burst, tokens + (now - last) / refillMs);
    last = now;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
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
// maxPayload: o ws fecha sozinho (código 1009) acima disso. Evita
// alocação de buffers grandes por frame malicioso.
const wss = new WebSocketServer({ server, maxPayload: MAX_FRAME });

wss.on('connection', (ws, req) => {
  // (item 3a) validação de Origin antes de qualquer coisa.
  if (!validateOrigin(req)) {
    ws.close(1008, 'origin');
    return;
  }
  // (item 3c, 2ª camada) limite de conexões por IP.
  if (!ipAllowed(req)) {
    ws.close(1013, 'ip-limit');
    return;
  }
  // Limite de 7 simultâneos — por conexão ativa, sem identidade.
  if (clients.size >= MAX_USERS) {
    ws.send(JSON.stringify({ type: 'full' }));
    ws.close(1013);
    return;
  }

  trackIp(req, +1);
  let authed = false;

  // Ping periódico para derrubar conexão ociosa (item 3d).
  const pingTimer = setInterval(() => {
    if (ws.readyState === 1) {
      try { ws.ping(); } catch {}
    }
  }, PING_MS);
  if (pingTimer.unref) pingTimer.unref();

  // (item 2) Handshake: a PRIMEIRA mensagem precisa ser
  // { type:'auth', tokenHash:'<hex sha256 do token>' }.
  // O servidor NUNCA vê o token — só o hash. Compara com
  // timingSafeEqual para não vazar por timing.
  const authTimer = setTimeout(() => {
    if (!authed) {
      ws.close(1008, 'auth-timeout');
    }
  }, AUTH_TIMEOUT_MS);
  if (authTimer.unref) authTimer.unref();

  // Limiter de mensagens por conexão (item 3c).
  const allow = makeLimiter();

  function fail(code, reason) {
    try { ws.send(JSON.stringify({ type: 'error', reason })); } catch {}
    try { ws.close(code, reason); } catch {}
  }

  ws.on('message', (raw) => {
    // Handshake ainda pendente: só aceita { type:'auth' }.
    if (!authed) {
      let m;
      try { m = JSON.parse(raw.toString()); } catch { return fail(1008, 'auth-required'); }
      if (!m || m.type !== 'auth' || typeof m.tokenHash !== 'string') {
        return fail(1008, 'auth-required');
      }
      let hashBuf;
      try {
        if (!/^[0-9a-f]{64}$/i.test(m.tokenHash)) return fail(1008, 'auth-format');
        hashBuf = Buffer.from(m.tokenHash, 'hex');
      } catch {
        return fail(1008, 'auth-format');
      }

      // Primeira conexão de sala vazia define o token; as demais
      // precisam do MESMO hash. A comparação é constant-time.
      if (!room) {
        room = { tokenHash: hashBuf, createdAt: Date.now() };
        scheduleRoomExpiry();
      } else if (
        room.tokenHash.length !== hashBuf.length ||
        !crypto.timingSafeEqual(room.tokenHash, hashBuf)
      ) {
        return fail(1008, 'unauthorized');
      }

      authed = true;
      clearTimeout(authTimer);
      clients.add(ws);
      // Histórico atual: só ciphertext. Sem autor, sem hora, sem ID.
      ws.send(JSON.stringify({ type: 'welcome', history: messages }));
      return;
    }

    // Conexão autenticada: só mensagem cifrada.
    if (!allow()) return; // rate limit: descarta silenciosamente

    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (!msg || msg.type !== 'message') return;
    if (typeof msg.iv !== 'string' || typeof msg.ct !== 'string') return;
    if (msg.iv.length > MAX_IV_LEN || msg.ct.length > MAX_CT_LEN) return;
    // Validação defensiva: base64 canônico. O servidor não decifra,
    // mas não deve relayar lixo que quebre o cliente.
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(msg.iv)) return;
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(msg.ct)) return;

    const color = randomPastel();
    messages.push({ iv: msg.iv, ct: msg.ct, color });
    if (messages.length > MAX_MESSAGES_IN_RAM) messages.shift();
    broadcast({ type: 'message', iv: msg.iv, ct: msg.ct, color });
  });

  const leave = () => {
    clearInterval(pingTimer);
    clearTimeout(authTimer);
    trackIp(req, -1);
    if (!clients.has(ws)) return;
    clients.delete(ws);
    clearIfEmpty(); // última saída apaga tudo da RAM (mensagens + sala)
  };

  ws.on('close', leave);
  ws.on('error', leave);
});

server.listen(PORT, () => {
  // Log mínimo, sem conteúdo de mensagem, sem IP, sem identificação.
  console.log(`Chat Efêmero (servidor) no ar na porta ${PORT} — máx. ${MAX_USERS} online, nada salvo, conteúdo cifrado E2E.`);
});
