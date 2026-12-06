# Chat Efêmero

Chat simples, só de texto, que **não salva absolutamente nada**.

- **Só texto** — sem imagem, arquivo ou áudio.
- **Só na memória RAM** — não há banco de dados, arquivo, log de mensagem ou cookie. Fechou o app (ou saiu a última pessoa), tudo desaparece.
- **ID e nick aleatórios a cada conexão** — sem cadastro, sem login, sem senha. Reconectou, virou outra pessoa.
- **Uma única conversa para todos** — sem salas, sem canais.
- **Máximo de 7 pessoas** ao mesmo tempo. A 8ª pessoa é recusada até alguém sair.
- **Sem notificações** — nenhum push, nenhum alerta fora do app.
- **PWA** — instalável no celular e no computador, funciona como app.

## Como as regras são garantidas

Não é só uma promessa na tela. Está no código, em `server.js`:

| Regra | Onde está garantida |
|---|---|
| Nada salvo | Não há `fs.writeFile`, banco, `localStorage` ou log de mensagem em lugar nenhum. O estado é só `messages` e `clients`, variáveis em RAM. |
| Apaga quando todos saem | `clearIfEmpty()`: quando `clients.size === 0`, `messages.length = 0`. Reiniciar o servidor também zera tudo. |
| ID/nick aleatório | `crypto.randomUUID()` + nick `Animal-Número` sorteado a cada `connection`. |
| Máx. 7 | `if (clients.size >= MAX_USERS)` recusa a 8ª conexão com `Sala cheia`. |
| Só texto | O servidor só aceita `{ type: 'message', text: string }` com até 1000 caracteres. O cliente exibe com `textContent`, nunca `innerHTML`. |
| Sem notificações | Nenhuma chamada à Notification API, nenhum push no servidor. |
| PWA sem guardar conversa | `sw.js` cacheia só o layout estático. Mensagens nunca passam pelo cache. |

## Estrutura

```
chat-efemero/
├── server.js            # servidor Node + WebSocket, tudo em RAM
├── package.json         # única dependência: ws
├── render.yaml          # deploy no Render Free (Blueprint)
├── public/
│   ├── index.html       # layout: cabeçalho fixo + caixa de texto fixa
│   ├── style.css        # visual profissional, mobile-first
│   ├── app.js           # cliente: sem localStorage, sem notificações
│   ├── manifest.json    # PWA
│   ├── sw.js            # service worker: só o layout, nunca mensagens
│   └── icons/icon.svg
└── README.md
```

## Rodar localmente

```bash
npm install
npm start
# abra http://localhost:10000
# abra em outra aba/janela para simular a 2ª pessoa
```

## Colocar no ar de graça (Render Free)

1. Crie um repositório no GitHub e suba esta pasta.
2. No [Render](https://render.com): **New + → Web Service** → conecte o repositório.
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - O Render define a variável `PORT` sozinho. Não precisa configurar mais nada.
   - Ou use **New + → Blueprint** — o `render.yaml` já está pronto.
3. Pronto: o link `https://chat-efemero.onrender.com` (ou o nome que você escolher) é o app.

> **Atenção ao plano Free do Render:** após ~15 minutos sem ninguém acessar, o serviço “dorme” e a primeira abertura pode demorar ~30–60 segundos para acordar. Isso é normal no Free — e, no caso deste app, é até coerente: quando o servidor dorme/reinicia, a memória é apagada. Se um dia quiser que ele fique sempre acordado, aí sim seria preciso um plano pago, mas não é necessário para usar.

## Instalar como app (PWA)

No celular, abra o link no navegador e toque em **“Adicionar à tela inicial”** (Android/Chrome) ou **Compartilhar → Adicionar à Tela de Início** (iPhone/Safari). Abre em tela cheia, como um app, sem precisar de loja.

## Limites honestos

- Se a conexão cair, a pessoa volta com outro nick e não vê o que foi escrito enquanto estava fora — é o preço do anonimato total.
- Como não há identidade, não há como banir alguém. A proteção é o link ser compartilhado só entre as 7 pessoas.
- O app é para 7 pessoas de confiança, com assuntos pertinentes a todos. Não é uma rede social aberta.
