const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);

// Substitua 'SUA_URL_DO_FRONTEND' pela URL onde seu front está hospedado (ex: Vercel, Netlify ou Render)
const FRONTEND_URL = process.env.FRONTEND_URL || "*";

const io = new Server(server, {
  cors: { origin: FRONTEND_URL, methods: ["GET", "POST"] }
});

const connectedUsers = {};
const lastMessageTimes = {}; // Controle de rate-limiting (anti-spam)

io.on("connection", (socket) => {
  // Notifica quando reconecta ou entra
  socket.on("join", (rawUsername) => {
    const username = String(rawUsername).slice(0, 30); // Limita tamanho do nome
    connectedUsers[socket.id] = username;
    
    // Notifica APENAS os outros usuários que alguém entrou (evita auto-notificação)
    socket.broadcast.emit("user-joined", username);
  });

  // Indicador de "digitando..."
  socket.on("typing", (isTyping) => {
    const username = connectedUsers[socket.id];
    if (username) {
      socket.broadcast.emit("user-typing", { username, isTyping });
    }
  });

  socket.on("message", ({ username, message }) => {
    const now = Date.now();
    const lastTime = lastMessageTimes[socket.id] || 0;

    // Rate-limit: impede envio de mais de 1 mensagem a cada 500ms
    if (now - lastTime < 500) return;
    lastMessageTimes[socket.id] = now;

    // Sanitização e validação de tamanho da mensagem
    const cleanMessage = String(message).trim().slice(0, 500);
    const cleanUsername = String(username).slice(0, 30);

    if (!cleanMessage) return;

    // Transmite com Timestamp para formatação no front
    const timestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    socket.broadcast.emit("message", {
      username: cleanUsername,
      message: cleanMessage,
      timestamp
    });
  });

  socket.on("disconnect", () => {
    const username = connectedUsers[socket.id];
    if (username) {
      io.emit("system-message", `${username} saiu do chat.`);
      delete connectedUsers[socket.id];
      delete lastMessageTimes[socket.id];
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Servidor rodando na porta ${PORT}`);
});
