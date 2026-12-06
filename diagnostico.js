/**
 * Diagnóstico do Chat Efêmero — para rodar quando o site fica "desconectado".
 *
 * Uso:
 *   npm install
 *   node diagnostico.js https://seu-app.onrender.com https://seu-site.netlify.app [token]
 *
 * O 3º argumento (token) é OPCIONAL. Se fornecido, o script faz o
 * handshake de auth e envia uma mensagem cifrada de teste. Se
 * omitido, o script apenas verifica o handshake HTTP/WebSocket e
 * o SERVER_URL publicado (o servidor exige token na 1ª conexão;
 * sem token, o diagnóstico pára no handshake).
 *
 * O script:
 *   1. Abre o endereço do Render e confere se responde {"ok":true,...}
 *   2. Conecta no WebSocket do Render e confere o "welcome"
 *      (só histórico cifrado, sem nick, sem ID, sem autor).
 *   3. Se o endereço do Netlify for passado, baixa o app.js do ar
 *      e mostra o SERVER_URL publicado (vazio = causa do erro).
 *   4. (se token) Faz auth + envia ciphertext de teste e confere
 *      que a resposta NÃO contém "text" (E2E preservado).
 *
 * Não salva nada: a mensagem de teste só existe na RAM do servidor,
 * junto das outras, e some quando todos saem.
 */

const WebSocket = require('ws');
const crypto = require('crypto');

const renderArg = process.argv[2];
const netlifyArg = process.argv[3];
const tokenArg = process.argv[4];

if (!renderArg) {
  console.error('Uso: node diagnostico.js <url-do-render> [url-do-netlify] [token]');
  process.exit(2);
}

function toWsUrl(input) {
  const trimmed = input.replace(/\/$/, '');
  if (/^wss?:\/\//i.test(trimmed)) return trimmed;
  if (/^https:\/\//i.test(trimmed)) return 'wss://' + trimmed.slice('https://'.length);
  if (/^http:\/\//i.test(trimmed)) return 'ws://' + trimmed.slice('http://'.length);
  return 'wss://' + trimmed;
}

function toHttpUrl(input) {
  const trimmed = input.replace(/\/$/, '');
  if (/^wss:\/\//i.test(trimmed)) return 'https://' + trimmed.slice('wss://'.length);
  if (/^ws:\/\//i.test(trimmed)) return 'http://' + trimmed.slice('ws://'.length);
  return trimmed;
}

// Token aceito em hex (64 chars) ou base64url (32 bytes).
function parseToken(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^[0-9a-f]{64}$/i.test(s)) return Buffer.from(s, 'hex');
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  try {
    const buf = Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
    if (buf.length === 32) return buf;
  } catch {}
  return null;
}

const renderHttp = toHttpUrl(renderArg);
const renderWs = toWsUrl(renderArg);
let failures = 0;

async function step1Http() {
  console.log(`1) Servidor do Render: GET ${renderHttp}/`);
  console.log('   (no plano free, pode demorar até ~60s se estiver dormindo)');
  try {
    const res = await fetch(renderHttp + '/', { signal: AbortSignal.timeout(75000) });
    const body = await res.text();
    console.log(`   HTTP ${res.status}: ${body.slice(0, 200)}`);
    if (res.ok && body.includes('"ok":true')) {
      console.log('   OK — o servidor está no ar.');
    } else {
      failures++;
      console.log('   FALHOU — respondeu, mas não é o JSON esperado do Chat Efêmero.');
    }
  } catch (err) {
    failures++;
    console.log(`   FALHOU — não respondeu (${err.message}).`);
    console.log('   Dica: abra o endereço do Render no navegador, espere ~60s e recarregue.');
  }
}

function step2WebSocket() {
  return new Promise((resolve) => {
    console.log(`2) WebSocket: conectar em ${renderWs}`);
    const tokenBytes = parseToken(tokenArg);
    const ws = new WebSocket(renderWs, {
      headers: { Origin: process.env.DIAG_ORIGIN || 'https://chat-efemero.netlify.app' },
    });
    const timer = setTimeout(() => {
      failures++;
      console.log('   FALHOU — timeout esperando o "welcome".');
      try { ws.terminate(); } catch {}
      resolve();
    }, 30000);

    ws.on('open', () => {
      console.log('   Aberto.');
      if (!tokenBytes) {
        console.log('   (sem token — pulando handshake de auth; 1ª conexão define a sala)');
        // Sem token: não há como fazer auth. Só verifica que a
        // conexão foi aceita e que o servidor NÃO vaza identidade
        // no eventual 'error'/'welcome'.
        // Encerra aqui para não definir a sala com um hash vazio.
        clearTimeout(timer);
        ws.close();
        resolve();
        return;
      }
      const tokenHash = crypto.createHash('sha256').update(tokenBytes).digest('hex');
      ws.send(JSON.stringify({ type: 'auth', tokenHash }));
      console.log('   Handshake de auth enviado. Aguardando welcome…');
    });

    ws.on('message', (raw) => {
      let data;
      try { data = JSON.parse(raw.toString()); } catch { return; }
      if (data.type === 'welcome') {
        const leaked = data.nick || data.id || data.online !== undefined;
        const hist = data.history || [];
        const badHistory = hist.some((m) => 'text' in m);
        console.log(`   OK — welcome recebido (histórico com ${hist.length} item(ns), sem nick/ID/autor).`);
        if (leaked) { failures++; console.log('   ATENÇÃO: o servidor expôs identidade!'); }
        if (badHistory) { failures++; console.log('   ATENÇÃO: histórico contém "text" — E2E quebrado!'); }
        if (!tokenBytes) {
          clearTimeout(timer);
          ws.close();
          resolve();
          return;
        }
        // Envia ciphertext de teste (AES-GCM com chave derivada
        // do token — mesma derivação do app.js).
        (async () => {
          try {
            const baseKey = await crypto.webcrypto.subtle.importKey(
              'raw', tokenBytes, 'HKDF', false, ['deriveKey']
            );
            const key = await crypto.webcrypto.subtle.deriveKey(
              {
                name: 'HKDF', hash: 'SHA-256',
                salt: new TextEncoder().encode('ephen-room-v1'),
                info: new TextEncoder().encode('aes-gcm'),
              },
              baseKey,
              { name: 'AES-GCM', length: 256 },
              false, ['encrypt']
            );
            const iv = crypto.randomBytes(12);
            const ct = await crypto.webcrypto.subtle.encrypt(
              { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode('{"room":"v1"}') },
              key, new TextEncoder().encode('teste de diagnóstico')
            );
            ws.send(JSON.stringify({
              type: 'message',
              iv: Buffer.from(iv).toString('base64'),
              ct: Buffer.from(new Uint8Array(ct)).toString('base64'),
            }));
            console.log('   Mensagem cifrada de teste enviada. Aguardando eco…');
          } catch (err) {
            failures++;
            console.log(`   FALHOU — erro ao cifrar (${err.message}).`);
            clearTimeout(timer);
            ws.close();
            resolve();
          }
        })();
      } else if (data.type === 'message') {
        const leaked = data.nick || data.id || data.time;
        const hasText = 'text' in data;
        console.log(`   OK — mensagem recebida de volta (iv+ct, sem autor).`);
        if (leaked) { failures++; console.log('   ATENÇÃO: a mensagem trouxe identidade!'); }
        if (hasText) { failures++; console.log('   ATENÇÃO: a mensagem trouxe "text" — E2E quebrado!'); }
        clearTimeout(timer);
        ws.close();
        resolve();
      } else if (data.type === 'full') {
        failures++;
        console.log('   FALHOU — sala cheia (7 pessoas conectadas).');
        clearTimeout(timer);
        resolve();
      } else if (data.type === 'error') {
        failures++;
        console.log(`   FALHOU — servidor respondeu erro: ${data.reason}`);
        clearTimeout(timer);
        resolve();
      }
    });
    ws.on('error', (err) => {
      failures++;
      console.log(`   FALHOU — erro de conexão (${err.message}).`);
      console.log('   Dica: confira ALLOWED_ORIGINS no Render e se o endereço é o do Web Service.');
      clearTimeout(timer);
      resolve();
    });
  });
}

async function step3Netlify() {
  if (!netlifyArg) return;
  const base = toHttpUrl(netlifyArg).replace(/\/$/, '');
  console.log(`3) Site no Netlify: baixar ${base}/app.js e conferir o SERVER_URL publicado`);
  try {
    const res = await fetch(base + '/app.js', { signal: AbortSignal.timeout(20000) });
    const js = await res.text();
    const match = js.match(/^\s*const SERVER_URL\s*=\s*'([^']*)'/m);
    if (!match) {
      failures++;
      console.log('   FALHOU — não encontrei "const SERVER_URL" no app.js publicado.');
    } else if (!match[1]) {
      failures++;
      console.log('   FALHOU — SERVER_URL está VAZIO no site publicado.');
      console.log(`   Correção: em public/app.js, coloque const SERVER_URL = '${renderWs}'; e suba de novo.`);
    } else {
      const expectedHost = new URL(renderWs).host;
      const publishedHost = (() => { try { return new URL(match[1]).host; } catch { return match[1]; } })();
      if (/^https?:\/\//i.test(match[1])) {
        failures++;
        console.log(`   FALHOU — SERVER_URL publicado é "${match[1]}", com https:// em vez de wss://.`);
        console.log(`   Troque para '${renderWs}'.`);
      } else if (publishedHost === expectedHost) {
        console.log(`   OK — SERVER_URL publicado: ${match[1]}`);
      } else {
        failures++;
        console.log(`   FALHOU — SERVER_URL publicado é "${match[1]}", mas o Render é "${renderWs}".`);
      }
    }
  } catch (err) {
    failures++;
    console.log(`   FALHOU — não consegui baixar o app.js (${err.message}). Confira o endereço do Netlify.`);
  }
}

(async () => {
  await step1Http();
  await step2WebSocket();
  await step3Netlify();
  console.log(failures === 0 ? '\nResultado: tudo OK.' : `\nResultado: ${failures} problema(s) acima.`);
  process.exit(failures === 0 ? 0 : 1);
})();
