import express from "express";
import http from "http";
import path from "path";
import { fileURLToPath } from "url";
import { Server } from "socket.io";
import { ctx, rooms, createRoom, addPlayer, emitState, addChat, startTimer, OPTIONS } from "./core.js";
import { games, CATALOG } from "./games.js";

ctx.games = games;
ctx.catalog = CATALOG;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const server = http.createServer(app);
const io = new Server(server, { pingInterval: 10000, pingTimeout: 15000 });
ctx.io = io;

app.use(express.static(path.join(__dirname, "../public")));
app.get("/healthz", (_, res) => res.send("ok"));
app.get("/api/ice", (_, res) => {
  const ice = [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }];
  if (process.env.TURN_URL) ice.push({ urls: process.env.TURN_URL.split(","), username: process.env.TURN_USER, credential: process.env.TURN_PASS });
  res.json(ice);
});

const REACTIONS = ["😂", "👍", "😱", "🤔", "😡", "🔥", "👏", "🙈"];
const rid = () => Math.random().toString(36).slice(2, 9);

function ensureHost(room) {
  const h = room.players.find((p) => p.id === room.hostId);
  if (!h || !h.connected) {
    const n = room.players.find((p) => p.connected);
    if (n) room.hostId = n.id;
  }
}

io.on("connection", (socket) => {
  let cur = null; // { room, p }
  const err = (msg) => socket.emit("problem", { msg });

  function bind(room, p) {
    p.socketId = socket.id;
    p.connected = true;
    clearTimeout(p.dcTimer);
    room.emptyAt = 0;
    socket.join(room.code);
    cur = { room, p };
    socket.emit("session", { token: p.token, code: room.code });
    ensureHost(room);
    emitState(room);
    games[room.game]?.sync?.(room, p);
  }

  socket.on("room:create", ({ name, avatar } = {}) => {
    const room = createRoom();
    const p = addPlayer(room, name, avatar);
    room.hostId = p.id;
    bind(room, p);
  });

  socket.on("room:join", ({ code, name, avatar } = {}) => {
    const room = rooms.get(String(code || "").trim().toUpperCase());
    if (!room) return err("Кімнату не знайдено. Перевірте код.");
    if (room.status !== "lobby") return err("Гра в цій кімнаті вже йде. Дочекайтесь її кінця.");
    if (room.players.length >= CATALOG[room.game].max && room.players.length >= 12) return err("Кімната заповнена");
    bind(room, addPlayer(room, name, avatar));
  });

  socket.on("session:resume", ({ token, code } = {}) => {
    const room = rooms.get(String(code || "").toUpperCase());
    const p = room?.players.find((x) => x.token === token);
    if (!p) return socket.emit("session:invalid");
    bind(room, p);
  });

  socket.on("room:game", (game) => {
    if (!cur) return;
    const { room, p } = cur;
    if (p.id !== room.hostId || room.status !== "lobby" || !CATALOG[game]) return;
    room.game = game;
    emitState(room);
  });

  socket.on("room:settings", (patch = {}) => {
    if (!cur) return;
    const { room, p } = cur;
    if (p.id !== room.hostId || room.status !== "lobby") return;
    for (const k of Object.keys(OPTIONS)) if (OPTIONS[k].includes(Number(patch[k]))) room.settings[k] = Number(patch[k]);
    emitState(room);
  });

  socket.on("game:start", () => {
    if (!cur) return;
    const { room, p } = cur;
    if (p.id !== room.hostId || room.status !== "lobby") return;
    const c = CATALOG[room.game];
    if (room.players.length < c.min) return err(`Для гри «${c.name}» потрібно щонайменше ${c.min} гравців`);
    if (room.players.length > c.max) return err(`Для гри «${c.name}» максимум ${c.max} гравців`);
    room.status = "playing";
    room.log = [];
    games[room.game].start(room);
    emitState(room);
    room.players.forEach((x) => x.connected && games[room.game].sync?.(room, x));
  });

  socket.on("action", (m = {}) => {
    if (!cur || cur.room.status !== "playing") return;
    try { games[cur.room.game].action(cur.room, cur.p, m); } catch (e) { console.error(e); }
    emitState(cur.room);
  });

  socket.on("chat:send", ({ text } = {}) => {
    if (!cur) return;
    const { room, p } = cur;
    text = String(text || "").trim().slice(0, 200);
    if (!text) return;
    const now = Date.now();
    p.chatTimes = p.chatTimes.filter((t) => now - t < 4000);
    if (p.chatTimes.length >= 5) return err("Не так швидко 🙂");
    p.chatTimes.push(now);
    const G = games[room.game];
    let to = null;
    if (room.status !== "lobby" && room.g) {
      if (G.onChat?.(room, p, text)) { emitState(room); return; }
      to = G.chatTarget ? G.chatTarget(room, p) : null;
      if (to === false) return err("Зараз чат недоступний (ніч)");
    }
    addChat(room, p, text, to);
    emitState(room);
  });

  socket.on("reaction:send", ({ emoji } = {}) => {
    if (!cur || !REACTIONS.includes(emoji)) return;
    io.to(cur.room.code).emit("reaction", { id: cur.p.id, emoji, k: rid() });
  });

  socket.on("game:again", () => {
    if (!cur) return;
    const { room, p } = cur;
    if (p.id !== room.hostId || room.status !== "finished") return;
    room.status = "lobby";
    room.g = null;
    room.log = [];
    startTimer(room, null, 0, null);
    emitState(room);
  });

  socket.on("room:leave", () => {
    if (!cur) return;
    const { room, p } = cur;
    socket.leave(room.code);
    cur = null;
    p.connected = false; p.voice = false;
    if (room.status === "lobby") room.players = room.players.filter((x) => x !== p);
    else games[room.game].onLeave?.(room, p);
    if (!room.players.length) { clearTimeout(room.timer); rooms.delete(room.code); return; }
    ensureHost(room);
    emitState(room);
  });

  socket.on("voice:join", () => {
    if (!cur) return;
    const { room, p } = cur;
    p.voice = true;
    socket.emit("voice:peers", room.players.filter((x) => x !== p && x.voice && x.connected).map((x) => x.id));
    emitState(room);
  });
  socket.on("voice:leave", () => {
    if (!cur) return;
    cur.p.voice = false;
    emitState(cur.room);
  });
  socket.on("rtc:signal", ({ to, data } = {}) => {
    if (!cur) return;
    const t = cur.room.players.find((x) => x.id === to);
    if (t?.connected) io.to(t.socketId).emit("rtc:signal", { from: cur.p.id, data });
  });

  socket.on("disconnect", () => {
    if (!cur) return;
    const { room, p } = cur;
    if (p.socketId !== socket.id) return;
    p.connected = false;
    p.voice = false;
    if (room.status === "playing") { try { games[room.game].onLeave?.(room, p); } catch (e) { console.error(e); } }
    clearTimeout(p.dcTimer);
    p.dcTimer = setTimeout(() => {
      if (p.connected) return;
      if (room.status === "lobby") room.players = room.players.filter((x) => x !== p);
      if (!room.players.length) { clearTimeout(room.timer); rooms.delete(room.code); return; }
      if (room.hostId === p.id || !room.players.some((x) => x.id === room.hostId)) ensureHost(room);
      emitState(room);
    }, 30000);
    emitState(room);
  });
});

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (room.players.some((p) => p.connected)) { room.emptyAt = 0; continue; }
    if (!room.emptyAt) room.emptyAt = now;
    else if (now - room.emptyAt > 20 * 60 * 1000) { clearTimeout(room.timer); rooms.delete(code); }
  }
}, 60000);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Games server on http://localhost:${PORT}`));
