/**
 * Diagnóstico do Chat Efêmero — para rodar quando o site fica "desconectado".
 *
 * Uso:
 *   npm install
 *   node diagnostico.js https://seu-app.onrender.com https://seu-site.netlify.app
 *
 * O segundo endereço (Netlify) é opcional. O script:
 *   1. Abre o endereço do Render e confere se responde {"ok":true,...}
 *      (no plano free, a 1ª abertura pode demorar ~60s para acordar).
 *   2. Conecta no WebSocket do Render e confere se recebe o "welcome"
 *      (nick aleatório, online, máx. 7) e uma mensagem de teste de volta.
 *   3. Se o endereço do Netlify for passado, baixa o app.js que está NO AR
 *      e mostra qual é o SERVER_URL publicado (vazio = causa do erro).
 *
 * Não salva nada: a mensagem de teste só existe na RAM do servidor,
 * junto das outras, e some quando todos saem.
 */

const WebSocket = require('ws');

const renderArg = process.argv[2];
const netlifyArg = process.argv[3];

if (!renderArg) {
  console.error('Uso: node diagnostico.js <url-do-render> [url-do-netlify]');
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
    console.log('   Se der erro de deploy, olhe os logs do serviço no painel do Render.');
  }
}

function step2WebSocket() {
  return new Promise((resolve) => {
    console.log(`2) WebSocket: conectar em ${renderWs}`);
    const ws = new WebSocket(renderWs);
    const timer = setTimeout(() => {
      failures++;
      console.log('   FALHOU — timeout esperando o "welcome".');
      try { ws.terminate(); } catch {}
      resolve();
    }, 30000);

    ws.on('open', () => console.log('   Aberto. Aguardando welcome…'));
    ws.on('message', (raw) => {
      let data;
      try { data = JSON.parse(raw.toString()); } catch { return; }
      if (data.type === 'welcome') {
        console.log(`   OK — welcome recebido: nick=${data.nick}, online=${data.online}, máx=${data.max}.`);
        ws.send(JSON.stringify({ type: 'message', text: 'teste de diagnóstico' }));
        console.log('   Mensagem de teste enviada. Aguardando eco…');
      } else if (data.type === 'message') {
        console.log(`   OK — mensagem recebida de volta: "${data.text}" de ${data.nick}.`);
        clearTimeout(timer);
        ws.close();
        resolve();
      } else if (data.type === 'full') {
        failures++;
        console.log('   FALHOU — sala cheia (7 pessoas conectadas).');
        clearTimeout(timer);
        resolve();
      }
    });
    ws.on('error', (err) => {
      failures++;
      console.log(`   FALHOU — erro de conexão (${err.message}).`);
      console.log('   Dica: confira se o endereço é o do Web Service do Render (não o do Netlify).');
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
    // Só a constante de verdade (linha começando com const, sem // na frente) —
    // o app.js tem um exemplo comentado com outro endereço, que não vale.
    const match = js.match(/^\s*const SERVER_URL\s*=\s*'([^']*)'/m);
    if (!match) {
      failures++;
      console.log('   FALHOU — não encontrei "const SERVER_URL" no app.js publicado.');
    } else if (!match[1]) {
      failures++;
      console.log('   FALHOU — SERVER_URL está VAZIO no site publicado. É essa a causa do "desconectado".');
      console.log(`   Correção: em public/app.js, coloque const SERVER_URL = '${renderWs}'; e suba de novo para o Netlify.`);
    } else {
      const expectedHost = new URL(renderWs).host;
      const publishedHost = (() => { try { return new URL(match[1]).host; } catch { return match[1]; } })();
      if (/^https?:\/\//i.test(match[1])) {
        failures++;
        console.log(`   FALHOU — SERVER_URL publicado é "${match[1]}", com https:// em vez de wss://.`);
        console.log(`   O host está certo, mas o protocolo está errado: troque para '${renderWs}'.`);
        console.log('   (A versão nova do app.js já converte https:// para wss:// sozinha, mas corrija mesmo assim.)');
      } else if (publishedHost === expectedHost) {
        console.log(`   OK — SERVER_URL publicado: ${match[1]}`);
      } else {
        failures++;
        console.log(`   FALHOU — SERVER_URL publicado é "${match[1]}", mas o Render é "${renderWs}".`);
      }
    }
    console.log('   Dica: se você já corrigiu e continua vendo o antigo, feche a aba, limpe o cache do site ou abra em janela anônima (o PWA v2 já busca o app.js novo primeiro).');
  } catch (err) {
    failures++;
    console.log(`   FALHOU — não consegui baixar o app.js (${err.message}). Confira o endereço do Netlify.`);
  }
}

(async () => {
  await step1Http();
  await step2WebSocket();
  await step3Netlify();
  console.log(failures === 0 ? '\nResultado: tudo OK. Se o site ainda mostra desconectado, é cache do navegador — feche tudo e reabra.' : `\nResultado: ${failures} problema(s) acima.`);
  process.exit(failures === 0 ? 0 : 1);
})();
