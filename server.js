const express = require("express");
const http = require("http");
const cors = require("cors");
const { Server } = require("socket.io");

const app = express();
app.use(cors());

app.get("/health", (_req, res) => {
  res.status(200).json({ status: "ok", rooms: rooms.size });
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: process.env.ALLOWED_ORIGINS
      ? process.env.ALLOWED_ORIGINS.split(",")
      : "*",
    methods: ["GET", "POST"]
  },
  transports: ["websocket", "polling"]
});

const rooms = new Map();

function generateCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return rooms.has(code) ? generateCode() : code;
}

function publicRoom(room) {
  return {
    code: room.code,
    overs: room.overs,
    phase: room.phase,
    players: room.players.map((p) => ({
      id: p.id,
      name: p.name,
      isHost: p.isHost,
      team: p.team,
      xiConfirmed: p.xiConfirmed,
      ready: p.ready
    }))
  };
}

io.on("connection", (socket) => {
  socket.on("network:ping", (clientTime, cb) => {
    if (typeof cb === "function") cb(clientTime);
  });

  socket.on("room:create", ({ name, overs }, cb) => {
    const code = generateCode();
    const room = {
      code,
      overs: [2, 5, 10, 20].includes(Number(overs)) ? Number(overs) : 5,
      phase: "LOBBY",
      players: [
        {
          id: socket.id,
          name: (name || "Host").slice(0, 20),
          isHost: true,
          team: null,
          xi: null,
          xiConfirmed: false,
          ready: false
        }
      ]
    };
    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;
    if (typeof cb === "function") cb({ ok: true, room: publicRoom(room) });
  });

  socket.on("room:join", ({ code, name }, cb) => {
    const cleanCode = String(code || "").trim().toUpperCase();
    const room = rooms.get(cleanCode);
    if (!room) return cb?.({ ok: false, error: "Room not found" });
    if (room.players.length >= 2) return cb?.({ ok: false, error: "Room is full" });

    room.players.push({
      id: socket.id,
      name: (name || "Guest").slice(0, 20),
      isHost: false,
      team: null,
      xi: null,
      xiConfirmed: false,
      ready: false
    });
    socket.join(cleanCode);
    socket.data.roomCode = cleanCode;

    io.to(cleanCode).emit("room:update", publicRoom(room));
    cb?.({ ok: true, room: publicRoom(room) });
  });

  socket.on("team:select", ({ team }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const player = room.players.find((p) => p.id === socket.id);
    if (!player) return;
    player.team = team;
    io.to(room.code).emit("room:update", publicRoom(room));
  });

  socket.on("squad:confirm", ({ xi }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !Array.isArray(xi) || xi.length !== 11) return;
    const player = room.players.find((p) => p.id === socket.id);
    if (!player) return;
    player.xi = xi;
    player.xiConfirmed = true;
    io.to(room.code).emit("room:update", publicRoom(room));

    if (room.players.length === 2 && room.players.every((p) => p.xiConfirmed)) {
      room.phase = "TOSS";
      const winnerIdx = Math.random() < 0.5 ? 0 : 1;
      io.to(room.code).emit("toss:result", {
        winnerId: room.players[winnerIdx].id,
        winnerName: room.players[winnerIdx].name,
        coin: Math.random() < 0.5 ? "HEADS" : "TAILS"
      });
    }
  });

  // Real-time match sync events relayed to the opponent
  const relayEvents = [
    "toss:decision",
    "match:start",
    "bowler:select",
    "batter:select",
    "field:update",
    "bowling:input",
    "batting:input",
    "running:input",
    "delivery:result",
    "innings:complete",
    "match:complete",
    "match:rematch"
  ];

  relayEvents.forEach((evt) => {
    socket.on(evt, (payload) => {
      const code = socket.data.roomCode;
      if (!code) return;
      socket.to(code).emit(evt, { ...payload, senderId: socket.id, serverTime: Date.now() });
    });
  });

  socket.on("disconnect", () => {
    const code = socket.data.roomCode;
    if (!code) return;
    const room = rooms.get(code);
    if (!room) return;
    room.players = room.players.filter((p) => p.id !== socket.id);
    if (room.players.length === 0) {
      rooms.delete(code);
    } else {
      io.to(code).emit("room:opponent_disconnected", { playerId: socket.id });
      io.to(code).emit("room:update", publicRoom(room));
    }
  });
});

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`Cricket Arena server running on port ${PORT}`);
});
