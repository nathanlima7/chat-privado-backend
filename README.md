# Ephen — Chat Efêmero

Chat simples, só de texto, **cifrado ponta a ponta**, que **não salva absolutamente nada**.

- **Só texto** — sem imagem, arquivo ou áudio.
- **Cifrado ponta a ponta (E2E)** — o servidor só vê `{ iv, ct }`; a chave nunca sai do navegador. Ela é derivada do token de convite via HKDF-SHA256.
- **Acesso por token** — só entra quem tem o token (32 bytes aleatórios). O servidor guarda apenas o SHA-256; nunca vê o token em si.
- **Só na memória RAM** — sem banco, arquivo, log de mensagem ou cookie.
- **Sem identidade** — sem nick, ID, hora, autor, "entrou/saiu", contador de online.
- **Uma única conversa** — sem salas, sem canais.
- **Máximo de 7 pessoas** ao mesmo tempo.
- **TTL de 1h** — a sala expira mesmo com gente ativa. Reiniciar o servidor também zera tudo.
- **Sem notificações.**
- **PWA instalável.**

## Segurança — o que mudou

| Item | Como é garantido |
|---|---|
| **E2E** | Cliente cifra com AES-GCM 256 (WebCrypto). Chave derivada de HKDF-SHA256(token) — nunca transmitida. Formato no fio: `{ type:'message', iv, ct }`. AAD = `{"room":"v1"}`. |
| **Token de convite** | 32 bytes aleatórios. Servidor guarda só `sha256(token)` (comparação com `timingSafeEqual`). Primeira conexão de sala vazia define o token; as demais precisam do mesmo. |
| **Validação de Origin** | `ALLOWED_ORIGINS` (CSV) no Render. Origin é falsificável por clientes fora do navegador — é barreira CSRF, não autenticação. |
| **Limites** | `maxPayload=4096` no WebSocket (DoS de memória), `MAX_CT_LEN=2000`, `MAX_IV_LEN=32`, rate limit token-bucket 5/s + 1/s sustentada, timeout de auth 5s, ping a cada 30s, 10 conexões/IP em RAM (≤60s). |
| **Retenção** | `clearIfEmpty()` zera mensagens + sala quando `clients.size === 0`. TTL absoluto de 1h encerra a sala e desconecta todos. Reinício do servidor zera tudo. |

### Política de retenção

| Evento | O que acontece com a RAM |
|---|---|
| Todos desconectam | `messages`, `room`, contadores zerados |
| Servidor reinicia / Render dorme | Tudo zerado |
| TTL de 1h atinge | Sala encerrada, todos desconectados, RAM zerada |
| Cliente cai | Cliente reconecta por até ~10s (3 tentativas); histórico reenviado do que ainda está em RAM |
| Cliente volta após >10s | Entra como novo participante; vê o histórico atual |
| 200 mensagens atingidas | A mais antiga é descartada (ring buffer) |

### Limites honestos da E2E

- **O token É a chave da sala.** Quem tem o token lê tudo. Compartilhe por canal seguro (Signal, presencial) e trate como senha.
- **Sem forward secrecy.** O token é fixo durante a vida da sala. Forward secrecy real exigiria um protocolo tipo Signal (Double Ratchet), que precisa de identidade — incompatível com o design.
- **Autoria continua anônima.** E2E protege o conteúdo do servidor, não permite provar quem escreveu o quê.
- **IP na camada de rede.** O app não coleta, registra ou cruza IP com mensagens. O servidor lê o IP só para um contador em RAM de conexões simultâneas por IP (antiabuso, some em ≤60s, nunca cruzado com mensagens). A rede em si (Render, Netlify, provedor) pode registrar IPs no nível da conexão — isso nenhum app elimina sozinho.
- **Histórico limitado.** Só as últimas 200 mensagens ficam em RAM. Ao reconectar, o que foi evictado se perde — anonimato impede atribuição, então não há como "recuperar buraco" de forma confiável.

## Como entrar

O organizador gera um token e compartilha como link `https://site.netlify.app/#t=<token>` (o `#` mantém o token fora de logs e do `Referer`). Quem recebe, abre o link e já entra. Sem link, cole o token na tela inicial. O token nunca vai ao servidor: o cliente calcula `sha256(token)` para o handshake e `HKDF(token)` para a chave AES-GCM.

Para gerar um token no navegador (console do DevTools):

```js
crypto.getRandomValues(new Uint8Array(32))
  .reduce((s, b) => s + b.toString(16).padStart(2, '0'), '')
