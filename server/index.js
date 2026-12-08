import express from "express";
import http from "http";
import path from "path";
import { fileURLToPath } from "url";
import { Server } from "socket.io";
import { ctx, rooms, createRoom, addPlayer, emitState, addChat, startTimer, people, OPTIONS } from "./core.js";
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

// ICE-сервери для голосу/відео. TURN потрібен, щоб звук і відео доходили між різними мережами.
const STUN = [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }];
const PUBLIC_TURN = ["turn:openrelay.metered.ca:80", "turn:openrelay.metered.ca:443", "turn:openrelay.metered.ca:443?transport=tcp"]
  .map((urls) => ({ urls, username: "openrelayproject", credential: "openrelayproject" }));
let meteredCache = null, meteredAt = 0;
app.get("/api/ice", async (_, res) => {
  try {
    if (process.env.METERED_APP && process.env.METERED_KEY) {
      if (!meteredCache || Date.now() - meteredAt > 3600_000) {
        const r = await fetch(`https://${process.env.METERED_APP}.metered.live/api/v1/turn/credentials?apiKey=${process.env.METERED_KEY}`);
        if (r.ok) { meteredCache = await r.json(); meteredAt = Date.now(); }
      }
      if (meteredCache) return res.json([...STUN, ...meteredCache]);
    }
  } catch (e) { console.error("metered", e.message); }
  if (process.env.TURN_URL) return res.json([...STUN, { urls: process.env.TURN_URL.split(","), username: process.env.TURN_USER, credential: process.env.TURN_PASS }]);
  res.json([...STUN, ...PUBLIC_TURN]);
});

const REACTIONS = ["😂", "👍", "😱", "🤔", "😡", "🔥", "👏", "🙈"];
const rid = () => Math.random().toString(36).slice(2, 9);
const find = (room, f) => people(room).find(f);

function ensureHost(room) {
  const h = room.players.find((p) => p.id === room.hostId);
  if (!h || !h.connected) {
    const n = room.players.find((p) => p.connected);
    if (n) room.hostId = n.id;
  }
}
function addWatcher(room, name, avatar) {
  const p = addPlayer(room, name, avatar);
  room.players = room.players.filter((x) => x !== p);
  room.watchers.push(p);
  return p;
}
function dropIfEmpty(room) {
  if (people(room).length) return false;
  clearTimeout(room.timer);
  rooms.delete(room.code);
  return true;
}

// Повернення кімнати в лобі (вибір гри). Спостерігачі стають гравцями, тих, хто вийшов, прибираємо.
function toLobby(room) {
  clearTimeout(room.timer);
  room.timer = null; room.phase = null; room.phaseEndsAt = 0;
  room.status = "lobby"; room.g = null; room.log = [];
  room.players.push(...room.watchers);
  room.watchers = [];
  room.players = room.players.filter((p) => p.connected);
  ensureHost(room);
}
function startGame(room, err) {
  const c = CATALOG[room.game];
  if (room.players.length < c.min) return err(`Для гри «${c.name}» потрібно щонайменше ${c.min} гравців`), false;
  if (room.players.length > c.max) return err(`Для гри «${c.name}» максимум ${c.max} гравців`), false;
  room.status = "playing";
  room.log = [];
  games[room.game].start(room);
  emitState(room);
  room.players.forEach((x) => x.connected && games[room.game].sync?.(room, x));
  return true;
}

io.on("connection", (socket) => {
  let cur = null; // { room, p }
  const err = (msg) => socket.emit("problem", { msg });
  const isWatcher = () => cur && cur.room.watchers.includes(cur.p);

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
    if (room.players.includes(p)) games[room.game]?.sync?.(room, p);
  }

  socket.on("room:create", ({ name, avatar } = {}) => {
    const room = createRoom();
    const p = addPlayer(room, name, avatar);
    room.hostId = p.id;
    bind(room, p);
  });

  // Приєднання. Працює ЗАВЖДИ: у лобі, посеред гри (як спостерігач) і навіть якщо кімнату було скинуто.
  socket.on("room:join", ({ code, name, avatar, token, link } = {}) => {
    code = String(code || "").trim().toUpperCase();
    let room = rooms.get(code), revived = false;
    if (!room) {
      if (link && /^[A-Z2-9]{5}$/.test(code)) { room = createRoom(code); revived = true; }
      else return err("Кімнату не знайдено. Перевірте код.");
    }
    // 1) повернення на своє місце: за збереженим ключем, або за ім'ям (якщо те місце зараз вільне)
    let p = token ? find(room, (x) => x.token === token) : null;
    const nm = String(name || "").trim().toLowerCase();
    if (!p && nm) p = find(room, (x) => !x.connected && x.name.toLowerCase() === nm);
    if (p) return bind(room, p);
    // 2) новий гравець у лобі
    if (room.status === "lobby") {
      if (room.players.length >= 12) return err("Кімната заповнена (максимум 12)");
      const np = addPlayer(room, name, avatar);
      if (!room.players.some((x) => x.id === room.hostId)) room.hostId = np.id;
      if (revived) socket.emit("notice", { msg: "Кімнату відновлено — ви тепер господар" });
      return bind(room, np);
    }
    // 3) гра вже йде: заходить як спостерігач і долучається до наступної гри
    socket.emit("notice", { msg: "Гра вже йде. Ви спостерігаєте й приєднаєтесь до наступної гри" });
    bind(room, addWatcher(room, name, avatar));
  });

  socket.on("session:resume", ({ token, code } = {}) => {
    const room = rooms.get(String(code || "").toUpperCase());
    const p = room && find(room, (x) => x.token === token);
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
    startGame(room, err);
  });

  socket.on("action", (m = {}) => {
    if (!cur || cur.room.status !== "playing" || isWatcher()) return;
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
    if (!isWatcher() && room.status !== "lobby" && room.g) {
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

  // Господар у будь-який момент може повернути всіх у меню й обрати іншу гру
  socket.on("game:menu", () => {
    if (!cur) return;
    const { room, p } = cur;
    if (p.id !== room.hostId || room.status === "lobby") return;
    toLobby(room);
    emitState(room);
  });
  socket.on("game:again", () => socket.emit("problem", { msg: "Оновіть сторінку, щоб отримати нову версію" }));
  // Та сама гра ще раз, без повернення в меню
  socket.on("game:restart", () => {
    if (!cur) return;
    const { room, p } = cur;
    if (p.id !== room.hostId || room.status !== "finished") return;
    toLobby(room);
    if (!startGame(room, err)) emitState(room);
  });

  // Вихід: місце лишається за вами, повернутись можна за тим самим посиланням
  socket.on("room:leave", () => {
    if (!cur) return;
    const { room, p } = cur;
    socket.leave(room.code);
    cur = null;
    p.connected = false; p.voice = false;
    if (room.watchers.includes(p)) room.watchers = room.watchers.filter((x) => x !== p);
    else if (room.status === "lobby") room.players = room.players.filter((x) => x !== p);
    else { try { games[room.game].onLeave?.(room, p); } catch (e) { console.error(e); } }
    if (dropIfEmpty(room)) return;
    ensureHost(room);
    emitState(room);
  });

  socket.on("voice:join", () => {
    if (!cur) return;
    const { room, p } = cur;
    p.voice = true;
    socket.emit("voice:peers", people(room).filter((x) => x !== p && x.voice && x.connected).map((x) => x.id));
    emitState(room);
  });
  socket.on("voice:leave", () => {
    if (!cur) return;
    cur.p.voice = false;
    emitState(cur.room);
  });
  socket.on("rtc:signal", ({ to, data } = {}) => {
    if (!cur) return;
    const t = find(cur.room, (x) => x.id === to);
    if (t?.connected) io.to(t.socketId).emit("rtc:signal", { from: cur.p.id, data });
  });

  socket.on("disconnect", () => {
    if (!cur) return;
    const { room, p } = cur;
    if (p.socketId !== socket.id) return;
    p.connected = false;
    p.voice = false;
    if (room.status === "playing" && room.players.includes(p)) { try { games[room.game].onLeave?.(room, p); } catch (e) { console.error(e); } }
    clearTimeout(p.dcTimer);
    p.dcTimer = setTimeout(() => {
      if (p.connected) return;
      if (room.watchers.includes(p)) room.watchers = room.watchers.filter((x) => x !== p);
      else if (room.status === "lobby") room.players = room.players.filter((x) => x !== p);
      if (dropIfEmpty(room)) return;
      if (room.hostId === p.id || !room.players.some((x) => x.id === room.hostId)) ensureHost(room);
      emitState(room);
    }, 30000);
    emitState(room);
  });
});

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (people(room).some((p) => p.connected)) { room.emptyAt = 0; continue; }
    if (!room.emptyAt) room.emptyAt = now;
    else if (now - room.emptyAt > 12 * 3600 * 1000) { clearTimeout(room.timer); rooms.delete(code); }
  }
}, 60000);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Games server on http://localhost:${PORT}`));
