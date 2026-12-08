import crypto from "crypto";

export const rooms = new Map();
export const ctx = { io: null, games: {}, catalog: {} };
export const rid = (n = 6) => crypto.randomBytes(n).toString("hex");

const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function newCode() {
  let c;
  do { c = Array.from({ length: 5 }, () => A[crypto.randomInt(A.length)]).join(""); } while (rooms.has(c));
  return c;
}

export const DEFAULTS = { nightSec: 40, discussionSec: 90, votingSec: 30, spySec: 480, crocSec: 80, crocRounds: 1, quizSec: 15, quizCount: 10, bjRounds: 5, bjSec: 30, unoSec: 30, durSec: 45, whoSec: 60 };
export const OPTIONS = {
  nightSec: [20, 40, 60], discussionSec: [60, 90, 120, 180], votingSec: [20, 30, 60],
  spySec: [300, 480, 600], crocSec: [60, 80, 120], crocRounds: [1, 2, 3], quizSec: [10, 15, 20], quizCount: [5, 10, 15], bjRounds: [3, 5, 8], bjSec: [20, 30, 45], unoSec: [20, 30, 45], durSec: [30, 45, 60], whoSec: [45, 60, 90],
};

export function createRoom(code) {
  const room = {
    code: code || newCode(), hostId: null, watchers: [], status: "lobby", game: "mafia", players: [], chat: [], log: [],
    settings: { ...DEFAULTS }, g: null, phase: null, phaseEndsAt: 0, timer: null, emptyAt: 0,
  };
  rooms.set(room.code, room);
  return room;
}

export function addPlayer(room, name, avatar) {
  const p = {
    id: rid(4), token: rid(16),
    name: String(name || "").trim().slice(0, 14) || "Гравець",
    avatar: String(avatar || "🙂").slice(0, 8),
    connected: false, socketId: null, voice: false, dcTimer: null, chatTimes: [],
  };
  room.players.push(p);
  return p;
}

export function log(room, text) {
  room.log.push({ t: Date.now(), text });
  if (room.log.length > 100) room.log.shift();
}

export function addChat(room, p, text, to) {
  room.chat.push({ id: rid(3), from: p.id, name: p.name, avatar: p.avatar, text, to: to || null });
  if (room.chat.length > 200) room.chat.shift();
}

export function startTimer(room, phase, sec, fn) {
  clearTimeout(room.timer);
  room.phase = phase;
  room.phaseEndsAt = sec ? Date.now() + sec * 1000 : 0;
  room.timer = sec
    ? setTimeout(() => {
        room.timer = null;
        try { fn(); } catch (e) { console.error(e); }
        emitState(room);
      }, sec * 1000)
    : null;
}

export const people = (room) => [...room.players, ...room.watchers];

// Кожен гравець отримує ТІЛЬКИ те, що йому дозволено бачити
export function view(room, pid) {
  const G = ctx.games[room.game];
  const watching = room.watchers.some((w) => w.id === pid);
  const pub = (p) => ({ id: p.id, name: p.name, avatar: p.avatar, connected: p.connected, voice: p.voice });
  return {
    code: room.code, you: pid, hostId: room.hostId, status: room.status, game: room.game, watching,
    settings: room.settings, options: OPTIONS, catalog: ctx.catalog,
    phase: room.phase, phaseEndsAt: room.phaseEndsAt, now: Date.now(),
    players: room.players.map(pub), watchers: room.watchers.map(pub),
    log: room.log.slice(-30),
    chat: room.chat.filter((m) => !m.to || m.to.includes(pid)).slice(-60),
    g: room.status === "lobby" || !room.g || watching ? null : G.view(room, pid),
  };
}

export function emitState(room) {
  for (const p of people(room)) {
    if (p.connected && p.socketId) ctx.io.to(p.socketId).emit("state", view(room, p.id));
  }
}
