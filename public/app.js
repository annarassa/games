import { html, render, useState, useEffect, useRef } from "https://unpkg.com/htm@3.1.1/preact/standalone.module.js";

const socket = io();
let flash = () => {};
const LS = {
  get: (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del: (k) => { try { localStorage.removeItem(k); } catch {} },
};
const act = (m) => socket.emit("action", m);
const rid = () => Math.random().toString(36).slice(2, 10);
let offset = 0;
const nowS = () => Date.now() + offset;
const AVATARS = ["😎", "🦊", "🐼", "🐯", "🦄", "🐙", "🐸", "🦁", "🐵", "👽", "🤖", "🧙", "🦉", "🐧", "🐲", "🍕"];
const REACTS = ["😂", "👍", "😱", "🤔", "😡", "🔥", "👏", "🙈"];
const PH = { night: "🌙 Ніч", day_discussion: "☀️ Обговорення", day_voting: "🗳 Голосування", playing: "🎲 Гра", voting: "🗳 Голосування", drawing: "🎨 Малювання", between: "⏳ Наступний раунд", finished: "🏁 Кінець", reveal: "🃏 Розкриття карток", discussion: "💬 Обговорення", question: "❓ Питання", answer: "✅ Відповіді", play: "🃏 Ходимо", turn: "🃏 Хід гравця", result: "🏁 Підсумок раунду" };
const ROLE = { mafia: ["🔪", "Мафія"], doctor: ["🩺", "Лікар"], sheriff: ["⭐", "Шериф"], civilian: ["🙂", "Мирний"] };

/* =============== ГОЛОС / ВІДЕО (WebRTC) =============== */
const V = { on: false, video: false, muted: false, canSpeak: true, me: null, local: null, pcs: {}, streams: {}, state: {}, retries: {}, offerer: {}, speaking: {}, mons: {}, ice: null, reacts: [], listeners: new Set() };
const bump = () => V.listeners.forEach((f) => f());
function useV() {
  const [, set] = useState(0);
  useEffect(() => { const f = () => set((x) => x + 1); V.listeners.add(f); return () => V.listeners.delete(f); }, []);
  return V;
}
const NO_MEDIA = !(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
const IN_APP = /FBAN|FBAV|Instagram|Line\/|MicroMessenger|Viber|Telegram|; wv\)/i.test(navigator.userAgent || "");
function micError(e) {
  if (NO_MEDIA) return "Цей браузер не дає доступу до мікрофона. Відкрийте посилання в Chrome або Safari (у Telegram/Viber: меню ⋯ → «Відкрити в браузері»).";
  const n = e && e.name;
  if (n === "NotAllowedError" || n === "SecurityError") return "Доступ до мікрофона заборонено. Натисніть 🔒 біля адреси сайту й оберіть «Дозволити», потім спробуйте ще раз.";
  if (n === "NotFoundError") return "Мікрофон не знайдено на цьому пристрої.";
  if (n === "NotReadableError") return "Мікрофон зайнятий іншою програмою. Закрийте її й спробуйте ще раз.";
  return "Не вдалося увімкнути мікрофон: " + ((e && e.message) || e);
}
function stopMon(id) {
  const m = V.mons[id];
  if (m) { clearInterval(m.iv); m.ac.close().catch(() => {}); delete V.mons[id]; }
  delete V.speaking[id];
}
function monitor(id, stream) {
  stopMon(id);
  if (!stream.getAudioTracks().length) return;
  try {
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    ac.resume && ac.resume();
    const an = ac.createAnalyser(); an.fftSize = 256;
    ac.createMediaStreamSource(stream).connect(an);
    const buf = new Uint8Array(an.frequencyBinCount);
    const iv = setInterval(() => {
      an.getByteFrequencyData(buf);
      const sp = buf.reduce((a, b) => a + b, 0) / buf.length > 14;
      if (!!V.speaking[id] !== sp) { V.speaking[id] = sp; bump(); }
    }, 200);
    V.mons[id] = { ac, iv };
  } catch {}
}
function applyMute() {
  V.local?.getAudioTracks().forEach((t) => (t.enabled = !V.muted && V.canSpeak));
  bump();
}
const desc = (pc) => ({ type: pc.localDescription.type, sdp: pc.localDescription.sdp });
function closePc(id) {
  const pc = V.pcs[id];
  if (pc) { pc.onicecandidate = pc.ontrack = pc.onconnectionstatechange = pc.oniceconnectionstatechange = null; pc.close(); }
  delete V.pcs[id]; delete V.streams[id]; delete V.state[id]; delete V.offerer[id]; stopMon(id); bump();
}
function makePc(id) {
  const pc = new RTCPeerConnection({ iceServers: V.ice });
  pc._q = []; V.pcs[id] = pc; V.state[id] = "connecting";
  V.local.getTracks().forEach((t) => pc.addTrack(t, V.local));
  pc.onicecandidate = (e) => e.candidate && socket.emit("rtc:signal", { to: id, data: { candidate: e.candidate } });
  pc.ontrack = (e) => { V.streams[id] = e.streams[0] || new MediaStream([e.track]); monitor(id, V.streams[id]); bump(); };
  const onState = () => {
    if (V.pcs[id] !== pc) return;
    const st = pc.connectionState || pc.iceConnectionState;
    V.state[id] = st === "completed" ? "connected" : st;
    if (V.state[id] === "connected") V.retries[id] = 0;
    if (st === "failed" && V.offerer[id] && (V.retries[id] || 0) < 3 && !pc._retry) {
      pc._retry = true; V.retries[id] = (V.retries[id] || 0) + 1;
      setTimeout(() => V.on && V.pcs[id] === pc && callPeer(id), 1500);
    }
    bump();
  };
  pc.onconnectionstatechange = onState; pc.oniceconnectionstatechange = onState;
  return pc;
}
async function flushQ(pc) { for (const c of pc._q.splice(0)) await pc.addIceCandidate(c).catch(() => {}); }
async function callPeer(id) {
  if (!V.on) return;
  try {
    closePc(id); V.offerer[id] = true;
    const pc = makePc(id);
    await pc.setLocalDescription(await pc.createOffer());
    socket.emit("rtc:signal", { to: id, data: { sdp: desc(pc) } });
  } catch (e) { console.warn(e); }
}
async function startVoice(video) {
  if (NO_MEDIA) return flash(micError());
  try {
    if (!V.ice) V.ice = await (await fetch("/api/ice")).json();
    let st;
    try {
      st = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: video ? { width: 320, height: 240, facingMode: "user" } : false });
    } catch (e) {
      if (!video) throw e;
      flash("Камера недоступна — підключаю лише звук");
      st = await navigator.mediaDevices.getUserMedia({ audio: true });
      video = false;
    }
    V.local = st; V.on = true; V.video = video && st.getVideoTracks().length > 0;
    applyMute(); monitor(V.me, st);
    socket.emit("voice:join");
    bump();
  } catch (e) { flash(micError(e)); }
}
function stopVoice() {
  Object.keys(V.pcs).forEach(closePc);
  V.local?.getTracks().forEach((t) => t.stop());
  stopMon(V.me); V.local = null; V.on = false; V.video = false;
  socket.emit("voice:leave"); bump();
}
socket.on("voice:peers", async (ids) => { for (const id of ids) await callPeer(id); });
socket.on("rtc:signal", async ({ from, data }) => {
  if (!V.on) return;
  try {
    if (data.sdp) {
      if (data.sdp.type === "offer") {
        closePc(from); V.offerer[from] = false;
        const pc = makePc(from);
        await pc.setRemoteDescription(data.sdp); await flushQ(pc);
        await pc.setLocalDescription(await pc.createAnswer());
        socket.emit("rtc:signal", { to: from, data: { sdp: desc(pc) } });
      } else if (V.pcs[from]) { await V.pcs[from].setRemoteDescription(data.sdp); await flushQ(V.pcs[from]); }
    } else if (data.candidate) {
      const pc = V.pcs[from];
      if (!pc) return;
      if (pc.remoteDescription) await pc.addIceCandidate(data.candidate).catch(() => {}); else pc._q.push(data.candidate);
    }
  } catch (e) { console.warn(e); }
});
function syncPeers(st) {
  const keep = new Set([...st.players, ...(st.watchers || [])].filter((p) => p.voice && p.connected && p.id !== st.you).map((p) => p.id));
  Object.keys(V.pcs).forEach((id) => !keep.has(id) && closePc(id));
}

/* Один спільний програвач звуку для всіх екранів: звук не пропадає при зміні екрана */
function AudioSink() {
  const v = useV();
  const [blocked, setBlocked] = useState(false);
  const refs = useRef({});
  const tryPlay = () => Object.values(refs.current).forEach((el) => { if (el && el.srcObject && el.paused) el.play().catch(() => setBlocked(true)); });
  useEffect(() => {
    Object.entries(refs.current).forEach(([id, el]) => { const st = v.streams[id] || null; if (el && el.srcObject !== st) el.srcObject = st; });
    tryPlay();
  });
  return html`<div>
    <div style="position:fixed;left:-9999px;top:0;width:1px;height:1px;overflow:hidden">${Object.keys(v.streams).map((id) => html`<audio key=${id} ref=${(el) => { refs.current[id] = el; }} autoplay playsinline></audio>`)}</div>
    ${blocked && html`<button class="btn a" style="position:fixed;left:50%;transform:translateX(-50%);top:12px;z-index:90" onClick=${() => { setBlocked(false); tryPlay(); }}>🔊 Натисніть, щоб увімкнути звук</button>`}
  </div>`;
}

/* =============== КРОКОДИЛ: спільне полотно =============== */
const CROC = { strokes: [], draw: null, repaint: null };
function mergeStroke(m) {
  let s = CROC.strokes.find((x) => x.id === m.id);
  const from = s ? s.pts.length : 0;
  if (!s) { s = { id: m.id, color: m.color, w: m.w, pts: [] }; CROC.strokes.push(s); }
  s.pts.push(...m.pts);
  CROC.draw?.(s, from);
}
socket.on("croc:stroke", mergeStroke);
socket.on("croc:strokes", (list) => { CROC.strokes = []; list.forEach(mergeStroke); CROC.repaint?.(); });
socket.on("croc:clear", () => { CROC.strokes = []; CROC.repaint?.(); });

/* =============== Дрібні компоненти =============== */
function Stream({ tag, stream, muted }) {
  const ref = useRef();
  useEffect(() => { if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream; });
  return tag === "audio"
    ? html`<audio ref=${ref} autoplay />`
    : html`<video ref=${ref} autoplay playsinline muted=${muted} class="w-full h-full object-cover" />`;
}

const hueOf = (id) => { let h = 0; for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
const faceBg = (id) => `linear-gradient(135deg,hsl(${hueOf(id)} 80% 62%),hsl(${(hueOf(id) + 50) % 360} 75% 42%))`;
const THEME = { mafia: ["#ef4444", "#7c3aed"], spy: ["#06b6d4", "#2563eb"], croc: ["#f59e0b", "#ec4899"], bunker: ["#84cc16", "#ca8a04"], quiz: ["#6366f1", "#ec4899"], durak: ["#10b981", "#0ea5e9"], blackjack: ["#16a34a", "#eab308"], uno: ["#ef4444", "#3b82f6"], who: ["#f43f5e", "#f59e0b"] };

function Chip({ s, p, badge, dim, sel, onClick, sub }) {
  const v = useV();
  const me = p.id === s.you, sp = v.speaking[p.id];
  const st = me ? v.local : v.streams[p.id];
  const hasVid = st && st.getVideoTracks().length > 0;
  const rx = v.reacts.filter((r) => r.id === p.id);
  return html`<div class=${"seat " + (dim ? "dim " : "") + (!p.connected ? "off" : "")} style=${onClick ? "cursor:pointer" : ""} onClick=${onClick}>
    <div class=${"ring " + (sel ? "sel" : sp ? "speak" : "")}>
      <div class="face" style=${"--c:" + faceBg(p.id)}>${hasVid ? html`<${Stream} tag="video" stream=${st} muted=${true} />` : p.avatar}</div>
    </div>
    ${badge ? html`<div class="bdg">${badge}</div>` : null}
    <div class="nm">${p.id === s.hostId ? "👑 " : ""}${p.name}${me ? " · ви" : ""}</div>
    ${!p.connected ? html`<div class="sub" style="color:#fda4af">офлайн</div>` : sub ? html`<div class="sub">${sub}</div>` : null}
    ${rx.map((r) => html`<div key=${r.k} class="float-up" style="position:absolute;top:0;font-size:32px">${r.emoji}</div>`)}
  </div>`;
}
const Grid = ({ children }) => html`<div class="seats">${children}</div>`;

function useTick(ms = 250) { const [, t] = useState(0); useEffect(() => { const i = setInterval(() => t((x) => x + 1), ms); return () => clearInterval(i); }, []); }
function Timer({ s }) {
  useTick(500);
  if (!s.phaseEndsAt) return null;
  const left = Math.max(0, Math.ceil((s.phaseEndsAt - nowS()) / 1000));
  return html`<span class=${"pill " + (left <= 10 ? "hot" : "")}>⏱ ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}</span>`;
}
function Progress({ s }) {
  useTick(200);
  const ref = useRef({ e: 0, t: 1 });
  if (!s.phaseEndsAt) return html`<div class="bar"><i style="width:0"></i></div>`;
  if (ref.current.e !== s.phaseEndsAt) ref.current = { e: s.phaseEndsAt, t: Math.max(1000, s.phaseEndsAt - nowS()) };
  const pct = Math.max(0, Math.min(100, ((s.phaseEndsAt - nowS()) / ref.current.t) * 100));
  return html`<div class="bar"><i style=${"width:" + pct + "%"}></i></div>`;
}
function Confetti() {
  const items = useRef(Array.from({ length: 26 }, (_, i) => ({ e: ["🎉", "✨", "🏆", "⭐", "🎊"][i % 5], l: Math.random() * 100, d: Math.random() * 1.2, t: 2.4 + Math.random() * 2 }))).current;
  return html`<div>${items.map((x, i) => html`<span key=${i} class="conf" style=${`left:${x.l}%;animation-delay:${x.d}s;animation-duration:${x.t}s`}>${x.e}</span>`)}</div>`;
}

function VoiceStrip({ s }) {
  const v = useV();
  const ppl = [...s.players, ...(s.watchers || [])].filter((p) => p.voice || (p.id === s.you && v.on));
  if (!ppl.length) return null;
  return html`<div class="strip">${ppl.map((p) => {
    const me = p.id === s.you, st = me ? v.local : v.streams[p.id];
    const vid = st && st.getVideoTracks().length > 0, stt = v.state[p.id];
    return html`<div key=${p.id} class=${"vt " + (v.speaking[p.id] ? "speak" : "")} style=${"background:" + faceBg(p.id)}>
      ${vid ? html`<${Stream} tag="video" stream=${st} muted=${true} />` : html`<div class="vav">${p.avatar}</div>`}
      <span class="vn">${p.name}${me ? " · ви" : ""}</span>
      ${!me && stt && stt !== "connected" ? html`<span class="vs">${stt === "failed" || stt === "disconnected" ? "❌" : "⏳"}</span>` : null}
    </div>`;
  })}</div>`;
}
function VoiceBar({ s }) {
  const v = useV();
  const others = [...s.players, ...(s.watchers || [])].filter((p) => p.voice && p.connected && p.id !== s.you);
  const okN = others.filter((p) => v.state[p.id] === "connected").length;
  const bad = others.filter((p) => v.state[p.id] === "failed" || v.state[p.id] === "disconnected");
  if (!v.on) return html`<div class="glass vbar" style="flex-wrap:wrap">
    <span style="flex:1;font-size:14px">🎧 Голосовий зв'язок</span>
    <button class="btn g sm" onClick=${() => startVoice(false)}>🎙 Голос</button>
    <button class="btn p sm" onClick=${() => startVoice(true)}>📹 Відео</button>
    ${(NO_MEDIA || IN_APP) && html`<div style="flex-basis:100%;font-size:12px;color:#fcd34d">⚠️ ${NO_MEDIA ? "Цей браузер не підтримує мікрофон." : "Схоже, ви у вбудованому браузері (Telegram/Viber)."} Відкрийте посилання в Chrome або Safari: меню ⋯ → «Відкрити в браузері».</div>`}
  </div>`;
  const forced = !v.canSpeak;
  return html`<div class="glass vbar" style="flex-wrap:wrap">
    <button class=${"btn sm " + (v.muted || forced ? "r" : "g")} onClick=${() => { v.muted = !v.muted; applyMute(); }}>${v.muted || forced ? "🔇 Вимкнено" : "🎙 Говорю"}</button>
    <button class="btn sm" onClick=${async () => { const nv = !v.video; stopVoice(); await startVoice(nv); }}>${v.video ? "📷 Без камери" : "📹 Камера"}</button>
    <button class="btn sm" style="margin-left:auto" onClick=${stopVoice}>Вийти</button>
    <div style="flex-basis:100%;display:flex;justify-content:space-between;font-size:12px;opacity:.9">
      <span>${v.muted || forced ? "🔇 мікрофон вимкнено" : v.speaking[s.you] ? "🟢 вас чути" : "🎙 скажіть щось — тут загориться індикатор"}</span>
      <span>${others.length ? `зв'язок: ${okN}/${others.length}` : "в голосовому поки нікого"}</span>
    </div>
    ${bad.length > 0 && html`<div style="flex-basis:100%;font-size:12px;color:#fca5a5">⚠️ Немає зв'язку з: ${bad.map((p) => p.name).join(", ")}. Мережа блокує прямий зв'язок. Спробуйте перемкнути Wi-Fi/мобільний інтернет і заново натиснути «Голос».</div>`}
    ${forced && html`<div style="flex-basis:100%;text-align:center;font-size:12px;color:#fcd34d">${s.phase === "night" ? "🌙 Ніч — усі мовчать (мафія пише в чаті)" : "Зараз ви не можете говорити"}</div>`}
  </div>`;
}

function Chat({ s }) {
  const [t, setT] = useState("");
  const box = useRef();
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [s.chat.length]);
  const send = (e) => { e.preventDefault(); if (!t.trim()) return; socket.emit("chat:send", { text: t }); setT(""); };
  return html`<div class="glass" style="padding:12px;margin-top:14px">
    <div ref=${box} class="chat">
      ${s.chat.length === 0 && html`<div style="opacity:.5;font-size:13px">Чат порожній — напишіть щось 👋</div>`}
      ${s.chat.map((m) => html`<div key=${m.id} class=${"msg " + (m.to ? "priv" : "")}><div class="mav" style=${"--c:" + faceBg(m.from)}>${m.avatar}</div><div class="bub"><small>${m.name}${m.to ? " 🔒" : ""}</small>${m.text}</div></div>`)}
    </div>
    <form onSubmit=${send} style="display:flex;gap:8px;margin-top:8px">
      <input style="flex:1;min-width:0" value=${t} onInput=${(e) => setT(e.target.value)} placeholder="Напишіть повідомлення…" maxlength="200" />
      <button class="btn p">➤</button>
    </form>
    <div class="rx">${REACTS.map((e) => html`<button type="button" key=${e} onClick=${() => socket.emit("reaction:send", { emoji: e })}>${e}</button>`)}</div>
  </div>`;
}

const LogBox = ({ s }) => html`<div class="log">${s.log.slice(-4).map((l, i) => html`<div key=${i}>${l.text}</div>`)}</div>`;

function PlayAgain({ s }) {
  const host = s.you === s.hostId;
  return html`<div style="margin:14px 0">
    ${host
      ? html`<div style="display:grid;gap:10px"><button class="btn g big" style="margin-top:0" onClick=${() => socket.emit("game:restart")}>🔁 Грати ще раз</button><button class="btn p big" style="margin-top:0" onClick=${() => socket.emit("game:menu")}>🏠 Обрати іншу гру</button></div>`
      : html`<div class="glass" style="padding:12px;font-size:14px;text-align:center">Чекаємо, поки господар обере, що грати далі…</div>`}
  </div>`;
}

/* =============== ПРАВИЛА ГРИ =============== */
const RULES = {
  mafia: { title: "🔪 Мафія", goal: "Мирні мешканці шукають мафію. Мафія вночі вбиває мирних. Перемагає та команда, що лишилась.", sections: [
    ["Ролі", ["🔪 Мафія (1 на кожні 3 гравці) — знає своїх. Вночі обирає жертву.", "🩺 Лікар — щоночі рятує одного гравця (можна й себе). Якщо мафія обрала саме його, жертва виживає.", "⭐ Шериф — щоночі перевіряє одного гравця й дізнається, мафія він чи ні. Результат бачить лише він.", "🙂 Мирні — без здібностей, шукають мафію голосуванням."]],
    ["Ніч (мікрофони вимкнені)", "Усі «сплять» і мовчать. Мафія радиться в закритому чаті й тапає жертву, Лікар і Шериф тапають свою ціль. Коли всі обрали, настає день. Ночі не обов'язково чекати до кінця таймера."],
    ["День", "Спочатку обговорення: говоріть голосом, підозрюйте, захищайтесь. Коли всі натиснули «Готовий голосувати» (або вийшов час), починається голосування."],
    ["Голосування", "Тапніть гравця, якого хочете виключити. Хто набрав найбільше голосів, той вибуває, і його роль відкривається. Якщо голоси розділились порівну, ніхто не вибуває. Можна пропустити голос."],
    ["Хто виграв", "Мирні виграють, коли вся мафія знешкоджена. Мафія виграє, коли її стає не менше, ніж решти гравців."],
    ["Вибулі", "Не говорять і не пишуть у загальний чат. Спілкуватися можна лише з іншими вибулими. Не підказуйте живим!"],
  ]},
  spy: { title: "🕵️ Шпигун", goal: "Усі гравці знають таємну локацію, крім шпигуна. Гравці шукають шпигуна, а шпигун намагається вгадати локацію.", sections: [
    ["Як грати", "Кожен бачить назву локації, а шпигун — ні. Той, кого назвала гра, першим ставить питання будь-кому. Відповідайте так, щоб інші зрозуміли, що ви знаєте місце, а шпигун не здогадався. Питати «Це банк?» не можна."],
    ["Шпигун", "Слухає відповіді й намагається зрозуміти, де ви. У будь-який момент може тапнути 🎯 біля локації й назвати її. Вгадав — перемога шпигуна. Помилився — перемога гравців."],
    ["Голосування", "Будь-хто може натиснути «Оголосити голосування», або воно почнеться, коли вийде час гри. Тапніть підозрюваного (60 секунд). Якщо найбільше голосів отримав шпигун — перемога гравців. Якщо обрали невинного або голоси розділились — перемагає шпигун."],
    ["Порада", "Тапайте по локаціях у списку, щоб викреслювати ті, які вже не підходять."],
  ]},
  croc: { title: "🎨 Крокодил", goal: "Хтось малює слово, решта намагається його вгадати. Перемагає той, хто набрав найбільше очок.", sections: [
    ["Хід гри", "Гравці по черзі стають художниками. Художник бачить слово й малює його пальцем або мишею. Не можна писати літери й цифри, не можна говорити слово чи писати його в чаті."],
    ["Як вгадувати", "Пишіть здогадки в чат. Слово має збігтися повністю (регістр неважливий). Хто вгадав, тому слово приховується, а чат бачать лише художник і ті, хто вже вгадав."],
    ["Очки", "Той, хто вгадав швидше, отримує більше (від 2 до 10). Художник отримує +2 за кожного, хто вгадав. Раунд закінчується, коли вгадали всі або вийшов час."],
    ["Кінець", "Кожен малює стільки разів, скільки кіл обрав господар. Потім показують підсумкову таблицю."],
  ]},
  bunker: { title: "☢️ Бункер", goal: "Сталась катастрофа, а місць у бункері лише для половини гравців. Переконайте інших, що саме ви потрібні для виживання.", sections: [
    ["Картка", "Кожен має таємну картку: біологія (стать і вік), професія, здоров'я, хобі, багаж і особливий факт. Свою картку бачите тільки ви, поки не розкриєте характеристики."],
    ["Раунд", ["1) Розкриття: кожен відкриває ОДНУ характеристику за раунд (45 секунд, інакше відкриється випадкова).", "2) Обговорення: розкажіть, чим ви корисні, і шукайте слабкі місця в інших. Розкриті характеристики — правда, а про приховані можна розповідати що завгодно (блефувати).", "3) Голосування: тапніть, кого виключити. Хто набрав найбільше голосів, той залишає гру. При рівності вирішує жереб."]],
    ["Кінець", "Раунди повторюються, поки в грі не залишиться стільки гравців, скільки місць у бункері. Усі, хто лишився, перемагають. Усі картки відкриваються."],
    ["Виключені", "Бачать усі картки, але не говорять із живими й пишуть лише в чат виключених."],
  ]},
  quiz: { title: "❓ Вікторина", goal: "Відповідайте на питання швидше за інших. Перемагає той, хто набрав найбільше очок.", sections: [
    ["Як грати", "На кожне питання є 4 варіанти відповіді й обмежений час. Тапніть варіант. Змінити відповідь не можна."],
    ["Очки", "Правильна відповідь дає 100 очок плюс до 100 бонусних за швидкість. Неправильна дає 0. Якщо всі вже відповіли, питання завершується раніше."],
    ["Після питання", "Показується правильна відповідь і хто що обрав, потім через кілька секунд наступне питання. Кількість питань і час на кожне обирає господар у кімнаті."],
  ]},
  durak: { title: "🃏 Дурень", goal: "Позбутися всіх карт. Хто лишиться з картами останнім — дурень.", sections: [
    ["Колода", "36 карт (від 6 до туза), кожному по 6. Остання карта колоди показує козир — масть, яка б'є всі інші. Першим атакує той, у кого найменший козир."],
    ["Атака і захист", "Атакуючий кладе карту. Захисник має побити її старшою картою тієї ж масті або козирем (козир б'є некозир; старший козир б'є молодший). Після цього атакувати можуть усі, крім захисника, підкидаючи карти тих значень, що вже лежать на столі. Усього не більше 6 карт і не більше, ніж карт у захисника."],
    ["Як керувати", "Тапніть зелену карту, щоб піти нею або побити. Якщо на столі кілька карт, які ви можете побити, спершу тапніть потрібну карту на столі, а потім свою."],
    ["Якщо побив", "Коли підкидати більше нічого (або ніхто не хоче), натисніть «Бито». Карти йдуть у відбій, усі добирають до 6 карт (спершу атакуючий, захисник останній), а захисник стає наступним атакуючим."],
    ["Якщо не можеш", "Захисник натискає «Беру» і забирає всі карти зі столу. Наступним атакує гравець після нього."],
    ["Кінець", "Коли колода скінчилась, той, хто позбувся карт, виходить з гри. Хто лишився з картами останнім — дурень. Якщо всі вийшли одночасно, нічия."],
  ]},
  blackjack: { title: "♠️ 21 (Очко)", goal: "Набрати 21 очко або ближче до 21, ніж у дилера, і не перебрати.", sections: [
    ["Вартість карт", "Від 2 до 10 — за номіналом, валет, дама і король — по 10, туз — 11 (або 1, якщо інакше перебір)."],
    ["Хід", "Кожен отримує 2 карти, у дилера одна відкрита. Натисніть «Ще карту», щоб взяти, або «Досить», щоб зупинитись. Усі грають одночасно. Більше 21 — перебір, ви програли раунд."],
    ["Дилер", "Після всіх гравців дилер відкриває карти й добирає, поки не набере хоча б 17."],
    ["Фішки", "У кожного старт 100 фішок, ставка 10 за раунд. Перемога +10, блекджек (21 з двох карт) +15, нічия 0, програш −10."],
    ["Кінець", "Після обраної кількості раундів перемагає той, у кого найбільше фішок."],
  ]},
  uno: { title: "🌈 UNO", goal: "Першим позбутися всіх карт.", sections: [
    ["Хід", "Покладіть карту того ж кольору або того ж номера/символу, що зверху. Нема що покласти — натисніть «Взяти карту». Якщо взята карта підходить, її можна одразу зіграти, інакше хід переходить далі («Пас»)."],
    ["Спеціальні карти", ["⊘ Пропуск — наступний гравець пропускає хід.", "⇄ Реверс — змінює напрямок гри (у грі вдвох діє як пропуск).", "+2 — наступний бере 2 карти й пропускає хід.", "★ Джокер — можна покласти будь-коли й обрати колір.", "+4 — джокер, наступний бере 4 карти й пропускає хід."]],
    ["UNO!", "Коли у вас лишається ОДНА карта, ви маєте крикнути UNO: натисніть кнопку «UNO!» ДО того, як зіграєте передостанню карту. Забули — штраф +2 карти."],
    ["Таймер", "Якщо ви не встигли зробити хід, ви автоматично берете карту, і хід переходить далі."],
    ["Кінець", "Перемагає той, хто першим скинув усі карти."],
  ]},
  who: { title: "🎭 Хто я?", goal: "Дізнатися, який саме персонаж вам дістався. Усі бачать вашого персонажа, крім вас.", sections: [
    ["Як це працює", "Кожному випадково дістається персонаж: мультгерой, кіногерой, відома людина, казковий образ і таке інше. Під іменем кожного гравця ви бачите його персонажа. Свого бачите лише категорію (підказку)."],
    ["Ваш хід", "Ставте іншим питання, на які можна відповісти «так» або «ні» (голосом або в чаті): «Я людина?», «Я живу в наш час?». Інші відповідають кнопками ✅ Так, ❌ Ні, 🤷 Може. Їх відповіді з'являються біля аватарок. Нове питання починайте кнопкою «Нове питання». Якщо відповідь «ні», натисніть «Далі», і хід перейде наступному."],
    ["Вгадування", "Коли здогадались, натисніть «Вгадую!» і впишіть ім'я. Правильно — ви вийшли з гри як переможець раунду. Помилились — хід переходить далі. Якщо відповідь майже правильна, але гра не зарахувала її, більшість інших гравців може натиснути «Зарахувати»."],
    ["Таймер", "Якщо ви не встигли, хід автоматично переходить далі."],
    ["Кінець", "Гра триває, поки не залишиться один гравець, який не вгадав. Перший, хто вгадав, і є переможцем."],
  ]},
};
const ROLE_DESC = { mafia: "Вночі обирайте жертву з напарниками в чаті", doctor: "Щоночі рятуйте одного гравця", sheriff: "Щоночі перевіряйте одного гравця", civilian: "Шукайте мафію голосуванням" };

function RulesModal({ game, onClose, cta }) {
  const r = RULES[game];
  return html`<div class="modal" onClick=${onClose}><div class="sheet" onClick=${(e) => e.stopPropagation()}>
    <h3>${r.title}: правила</h3>
    <div class="rule"><b>Мета</b><p>${r.goal}</p></div>
    ${r.sections.map(([h, t]) => html`<div class="rule" key=${h}><b>${h}</b>${Array.isArray(t) ? html`<ul style="margin:0;padding-left:18px">${t.map((x, i) => html`<li key=${i}>${x}</li>`)}</ul>` : html`<p>${t}</p>`}</div>`)}
    <button class="btn g big" onClick=${onClose}>${cta || "Зрозуміло"}</button>
  </div></div>`;
}

function leaveRoom(code) {
  socket.emit("room:leave");
  LS.del("session");
  setTimeout(() => { location.href = "/?room=" + code; }, 200);
}

/* =============== Вхід =============== */
function Login() {
  const [name, setName] = useState(LS.get("name") || "");
  const [av, setAv] = useState(LS.get("avatar") || AVATARS[Math.floor(Math.random() * AVATARS.length)]);
  const urlCode = (new URLSearchParams(location.search).get("room") || "").toUpperCase();
  const [code, setCode] = useState(urlCode);
  const go = (ev, payload) => { if (!name.trim()) return flash("Введіть ім'я"); LS.set("name", name); LS.set("avatar", av); socket.emit(ev, { name, avatar: av, ...payload }); };
  return html`<div class="pop" style="padding-top:20px">
    <div style="text-align:center;font-size:40px;display:flex;gap:12px;justify-content:center">${["🔪", "🕵️", "🎨", "☢️", "❓"].map((e, i) => html`<span class="fl" style=${"animation-delay:" + i * 0.35 + "s"}>${e}</span>`)}</div>
    <div class="logo" style="margin-top:12px">ІГРИ<br />З ДРУЗЯМИ</div>
    <div style="text-align:center;opacity:.8;font-size:14px;margin:10px 0 18px">Грайте разом з будь-яких міст — з голосом і відео</div>
    <div class="glass" style="padding:16px">
      <div class="lbl" style="margin-top:0">Ваше ім'я</div>
      <input value=${name} maxlength="14" onInput=${(e) => setName(e.target.value)} placeholder="Наприклад, Анна" />
      <div class="lbl">Оберіть героя</div>
      <div class="avs">${AVATARS.map((a) => html`<button key=${a} class=${"avb " + (a === av ? "on" : "")} onClick=${() => setAv(a)}>${a}</button>`)}</div>
      ${urlCode
        ? html`<button class="btn g big" onClick=${() => go("room:join", { code: urlCode, link: true, token: LS.get("seat:" + urlCode) })}>▶ Приєднатися до ${urlCode}</button>
               <div style="text-align:center;margin-top:10px"><button class="btn sm" onClick=${() => { location.href = "/"; }}>або створити свою кімнату</button></div>`
        : html`<button class="btn g big" onClick=${() => go("room:create", {})}>▶ Створити кімнату</button>`}
      ${!urlCode && html`<div class="or">або за кодом</div>
      <div style="display:flex;gap:8px">
        <input style="flex:1;min-width:0;text-align:center;letter-spacing:.3em;text-transform:uppercase;font-size:20px" value=${code} maxlength="5" placeholder="КОД" onInput=${(e) => setCode(e.target.value.toUpperCase())} />
        <button class="btn p" onClick=${() => go("room:join", { code, token: LS.get("seat:" + code) })}>Увійти</button>
      </div>`}
      ${(NO_MEDIA || IN_APP) && html`<div style="margin-top:12px;font-size:12px;color:#fcd34d;text-align:center">⚠️ Для голосу й відео відкрийте цю сторінку в Chrome або Safari (меню ⋯ → «Відкрити в браузері»).</div>`}
    </div>
  </div>`;
}

function Watching({ s }) {
  const c = s.catalog[s.game];
  return html`<div class="pop">
    <div style="display:flex;justify-content:space-between;align-items:center"><div class="pill" style="background:linear-gradient(135deg,var(--g1),var(--g2));border:0">${c.icon} ${c.name}</div><button class="btn sm" onClick=${() => leaveRoom(s.code)}>Вийти</button></div>
    <div class="glass" style="padding:16px;margin-top:12px;text-align:center"><div style="font-size:34px">👀</div><div style="font-size:18px;font-weight:900">Ви спостерігаєте</div><div style="font-size:14px;opacity:.85;margin-top:4px">Гра вже йде. Ви можете спілкуватись голосом і в чаті, а в наступну гру приєднаєтесь автоматично, коли господар запустить новий раунд.</div></div>
    <${VoiceBar} s=${s} />
    <${VoiceStrip} s=${s} />
    <div class="lbl">Гравці</div>
    <${Grid}>${s.players.map((p) => html`<${Chip} key=${p.id} s=${s} p=${p} />`)}<//>
    <${Chat} s=${s} />
  </div>`;
}

/* =============== Лобі =============== */
const SETS = {
  mafia: [["nightSec", "Ніч, сек"], ["discussionSec", "Обговорення, сек"], ["votingSec", "Голосування, сек"]],
  spy: [["spySec", "Час гри, сек"]],
  croc: [["crocSec", "Час на малюнок, сек"], ["crocRounds", "Кіл (кожен малює)"]],
  bunker: [["discussionSec", "Обговорення, сек"], ["votingSec", "Голосування, сек"]],
  quiz: [["quizCount", "Кількість питань"], ["quizSec", "Секунд на питання"]],
  durak: [["durSec", "Секунд на дію"]],
  blackjack: [["bjRounds", "Кількість раундів"], ["bjSec", "Секунд на хід"]],
  uno: [["unoSec", "Секунд на хід"]],
  who: [["whoSec", "Секунд на хід"]],
};
function Lobby({ s }) {
  const host = s.you === s.hostId, link = `${location.origin}/?room=${s.code}`, c = s.catalog[s.game];
  const share = async () => {
    try { if (navigator.share) await navigator.share({ title: "Ігри з друзями", text: `Заходь грати! Код: ${s.code}`, url: link }); else { await navigator.clipboard.writeText(link); flash("Посилання скопійовано"); } }
    catch { try { await navigator.clipboard.writeText(link); flash("Посилання скопійовано"); } catch {} }
  };
  const need = c.min - s.players.length;
  const [rules, setRules] = useState(false);
  return html`<div class="pop">
    <div style="display:flex;justify-content:space-between;align-items:center"><div class="logo" style="font-size:26px">КІМНАТА</div><button class="btn sm" onClick=${() => leaveRoom(s.code)}>Вийти</button></div>
    <div class="glass" style="padding:16px;margin-top:12px;text-align:center">
      <div class="lbl" style="margin-top:0">Код кімнати</div>
      <div class="codes">${s.code.split("").map((ch, i) => html`<div class="ct" key=${i}>${ch}</div>`)}</div>
      <button class="btn p big" onClick=${share}>🔗 Запросити друзів</button>
    </div>
    <${VoiceBar} s=${s} />
    <${VoiceStrip} s=${s} />
    <div class="lbl">Гравці · ${s.players.length}</div>
    <${Grid}>${s.players.map((p) => html`<${Chip} key=${p.id} s=${s} p=${p} />`)}<//>
    <div class="lbl">Гра ${host ? "" : "(обирає господар)"}</div>
    <div class="gcs">${Object.entries(s.catalog).map(([k, g]) => html`<button key=${k} disabled=${!host} onClick=${() => socket.emit("room:game", k)} class=${"gc " + (k === s.game ? "on" : "")} style=${`--a:${THEME[k][0]};--b:${THEME[k][1]}`}><span class="ic">${g.icon}</span><b>${g.name}</b><small>${g.min}–${g.max} гравців</small></button>`)}</div>
    <div style="display:flex;gap:10px;align-items:center;margin:10px 4px"><div style="font-size:13px;opacity:.8;flex:1">${c.desc}</div><button class="btn a sm" onClick=${() => setRules(true)}>📖 Правила</button></div>
    ${rules && html`<${RulesModal} game=${s.game} onClose=${() => setRules(false)} />`}
    ${host && html`<div class="glass" style="padding:12px;display:grid;gap:10px">${SETS[s.game].map(([k, label]) => html`<label key=${k} style="display:flex;align-items:center;justify-content:space-between;font-size:14px">${label}<select value=${s.settings[k]} onChange=${(e) => socket.emit("room:settings", { [k]: e.target.value })}>${s.options[k].map((o) => html`<option value=${o}>${o}</option>`)}</select></label>`)}</div>`}
    ${host
      ? html`<button class=${"btn big " + (need <= 0 ? "g" : "off")} onClick=${() => socket.emit("game:start")}>${need <= 0 ? "▶ ПОЧАТИ ГРУ" : `Потрібно ще гравців: ${need}`}</button>`
      : html`<div class="glass" style="padding:14px;text-align:center;margin-top:14px">⏳ Чекаємо, поки господар почне гру…</div>`}
    <${Chat} s=${s} />
  </div>`;
}

/* =============== МАФІЯ =============== */
function Mafia({ s }) {
  const g = s.g, ph = s.phase, me = s.you, fin = s.status === "finished", role = g.myRole, alive = g.alive[me];
  const night = ph === "night", voting = ph === "day_voting";
  const mine = night ? g.night?.my : voting ? g.votes[me] : null;
  const canAct = alive && ((night && role !== "civilian") || voting);
  const counts = {};
  const src = night ? g.night?.mafiaVotes || {} : g.votes;
  Object.values(src).forEach((t) => t && (counts[t] = (counts[t] || 0) + 1));
  const prompt = !alive ? "☠️ Ви вибули. Дивіться за грою (чат — лише для вибулих)" :
    night ? ({ mafia: "🔪 Оберіть жертву (можна радитись у чаті)", doctor: "🩺 Кого вилікувати цієї ночі?", sheriff: "⭐ Кого перевірити?", civilian: "😴 Місто спить… чекайте ранку" })[role] :
    ph === "day_discussion" ? "☀️ Обговорюйте, хто мафія" : voting ? "🗳 Тапніть гравця, щоб проголосувати" : "";
  const onPick = (p) => {
    if (!canAct || !g.alive[p.id]) return;
    if (night && role === "mafia" && g.roles[p.id] === "mafia") return;
    if (night && role === "sheriff" && p.id === me) return;
    act({ type: night ? "night" : "vote", target: p.id });
  };
  return html`<div>
    <div class="bg-slate-800 rounded-xl p-3 mb-2 flex items-center gap-3">
      <div class="text-3xl">${ROLE[role][0]}</div>
      <div><div class="text-xs text-slate-300">Ваша роль</div><div class="font-bold text-lg">${ROLE[role][1]}</div><div class="rdesc">${ROLE_DESC[role]}</div></div>
      <div class="ml-auto text-xs text-slate-300 text-right">День ${g.round}<br/>живих: ${g.aliveCount}</div>
    </div>
    ${fin
      ? html`<div class="bg-slate-800 rounded-xl p-4 mb-2 text-center"><div class="text-2xl font-bold">${g.winner === "mafia" ? "🔪 Перемогла мафія" : "🎉 Перемогли мирні"}</div><div class="text-sm text-slate-300 mt-1">${g.reason}</div></div>`
      : html`<div class="text-center text-sm my-2">${prompt}</div>`}
    <${Grid}>${s.players.map((p) => {
      const r = g.roles[p.id];
      const badge = (r ? ROLE[r][0] : "") + (!g.alive[p.id] ? "☠️" : "") + (counts[p.id] ? ` ×${counts[p.id]}` : "");
      return html`<${Chip} key=${p.id} s=${s} p=${p} dim=${!g.alive[p.id]} sel=${mine === p.id} badge=${badge} onClick=${canAct && g.alive[p.id] ? () => onPick(p) : null} />`;
    })}<//>
    ${voting && alive && html`<div class="text-center"><button class="px-4 py-2 rounded-lg bg-slate-600 text-sm" onClick=${() => act({ type: "vote", target: null })}>Пропустити голосування</button></div>`}
    ${ph === "day_discussion" && alive && html`<div class="text-center"><button class="px-4 py-2 rounded-lg bg-indigo-600 text-sm" onClick=${() => act({ type: "ready" })}>✅ Готовий голосувати (${g.ready}/${g.aliveCount})</button></div>`}
    ${role === "sheriff" && g.sheriffLog.length > 0 && html`<div class="bg-slate-800 rounded-xl p-2 mt-3 text-sm"><b>⭐ Ваші перевірки:</b>${g.sheriffLog.map((x) => html`<div key=${x.round}>Ніч ${x.round}: ${s.players.find((p) => p.id === x.target)?.name} — ${x.mafia ? "🔪 МАФІЯ" : "мирний"}</div>`)}</div>`}
    ${fin && html`<${PlayAgain} s=${s} />`}
  </div>`;
}

/* =============== ШПИГУН =============== */
function Spy({ s }) {
  const g = s.g, ph = s.phase, fin = s.status === "finished", [cross, setCross] = useState({});
  const nm = (id) => s.players.find((p) => p.id === id)?.name || "?";
  const counts = {}; Object.values(g.votes).forEach((t) => (counts[t] = (counts[t] || 0) + 1));
  const guess = (i) => { if (confirm(`Це «${g.locations[i]}»?`)) act({ type: "guess", index: i }); };
  return html`<div>
    <div class="bg-slate-800 rounded-xl p-3 mb-2 text-center">
      ${g.isSpy
        ? html`<div class="text-2xl font-bold text-red-400">🕵️ Ви — шпигун!</div><div class="text-sm text-slate-300">Дізнайтесь локацію з відповідей інших</div>`
        : html`<div class="text-sm text-slate-300">Локація</div><div class="text-2xl font-bold text-emerald-300">${g.location}</div><div class="text-xs text-slate-400">Не називайте її прямо — шпигун слухає!</div>`}
      ${!fin && html`<div class="text-xs mt-1">Першим питає: <b>${nm(g.first)}</b></div>`}
    </div>
    ${fin && html`<div class="bg-slate-800 rounded-xl p-4 mb-2 text-center"><div class="text-2xl font-bold">${g.winner === "spy" ? "🕵️ Переміг шпигун" : "🎉 Перемогли гравці"}</div><div class="text-sm mt-1">${g.reason}</div><div class="text-sm text-slate-300 mt-1">Шпигун: ${nm(g.spy)} · Локація: ${g.location}</div></div>`}
    ${ph === "voting" && html`<div class="text-center text-sm">🗳 Хто шпигун? Тапніть гравця</div>`}
    <${Grid}>${s.players.map((p) => html`<${Chip} key=${p.id} s=${s} p=${p} sel=${g.votes[s.you] === p.id} badge=${counts[p.id] ? "×" + counts[p.id] : ""} sub=${g.spy === p.id ? "🕵️ шпигун" : ""} onClick=${ph === "voting" && p.id !== s.you ? () => act({ type: "vote", target: p.id }) : null} />`)}<//>
    ${ph === "playing" && html`<div class="text-center mb-2"><button class="px-4 py-2 rounded-lg bg-indigo-600 text-sm" onClick=${() => act({ type: "callVote" })}>🗳 Оголосити голосування</button></div>`}
    <div class="text-xs text-slate-300 mb-1">Локації (тапніть, щоб викреслити${g.isSpy && !fin ? "; 🎯 — назвати локацію" : ""}):</div>
    <div class="grid grid-cols-3 gap-1">${g.locations.map((l, i) => html`<div key=${i} class=${"relative rounded-lg bg-slate-800 px-1 py-2 text-center text-xs " + (cross[i] ? "line-through opacity-40" : "")} onClick=${() => setCross({ ...cross, [i]: !cross[i] })}>${l}${g.isSpy && !fin && html`<button class="absolute -top-1 -right-1 text-sm" onClick=${(e) => { e.stopPropagation(); guess(i); }}>🎯</button>`}</div>`)}</div>
    ${fin && html`<${PlayAgain} s=${s} />`}
  </div>`;
}

/* =============== КРОКОДИЛ =============== */
const COLORS = ["#111827", "#ef4444", "#f59e0b", "#22c55e", "#3b82f6", "#a855f7", "#ffffff"];
function Board({ s }) {
  const g = s.g, ref = useRef(), isDrawer = g.drawer === s.you && s.phase === "drawing";
  const [color, setColor] = useState(COLORS[0]), [w, setW] = useState(5);
  const tool = useRef({ color, w, isDrawer });
  tool.current = { color, w, isDrawer };
  useEffect(() => {
    const cv = ref.current, ctx = cv.getContext("2d");
    const seg = (st, from) => {
      if (!st.pts.length) return;
      ctx.strokeStyle = st.color; ctx.lineWidth = st.w * (cv.width / 640); ctx.lineCap = ctx.lineJoin = "round";
      ctx.beginPath();
      const a = st.pts[Math.max(from - 1, 0)];
      ctx.moveTo(a[0] * cv.width, a[1] * cv.height);
      if (st.pts.length === 1) ctx.lineTo(a[0] * cv.width + 0.01, a[1] * cv.height);
      for (let i = Math.max(from, 1); i < st.pts.length; i++) ctx.lineTo(st.pts[i][0] * cv.width, st.pts[i][1] * cv.height);
      ctx.stroke();
    };
    const repaint = () => { ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height); CROC.strokes.forEach((x) => seg(x, 0)); };
    CROC.draw = seg; CROC.repaint = repaint; repaint();
    // малювання (лише для художника)
    let cur = null, pending = [], timer = null;
    const pos = (e) => { const r = cv.getBoundingClientRect(); return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))]; };
    const flush = () => { if (cur && pending.length) { act({ type: "stroke", id: cur.id, color: cur.color, w: cur.w, pts: pending }); pending = []; } timer = null; };
    const down = (e) => {
      if (!tool.current.isDrawer) return;
      cv.setPointerCapture(e.pointerId);
      cur = { id: rid(), color: tool.current.color, w: tool.current.w, pts: [pos(e)] };
      pending = [cur.pts[0]]; seg(cur, 0);
    };
    const move = (e) => {
      if (!cur) return;
      const p = pos(e), from = cur.pts.length; cur.pts.push(p); pending.push(p); seg(cur, from);
      if (!timer) timer = setTimeout(flush, 60);
    };
    const up = () => { if (cur) { flush(); cur = null; } };
    cv.addEventListener("pointerdown", down); cv.addEventListener("pointermove", move);
    cv.addEventListener("pointerup", up); cv.addEventListener("pointercancel", up);
    return () => { CROC.draw = CROC.repaint = null; cv.removeEventListener("pointerdown", down); cv.removeEventListener("pointermove", move); cv.removeEventListener("pointerup", up); cv.removeEventListener("pointercancel", up); };
  }, []);
  return html`<div>
    <canvas ref=${ref} width="640" height="480" class="w-full rounded-xl bg-white" style=${isDrawer ? "cursor:crosshair" : ""}></canvas>
    ${isDrawer && html`<div class="flex items-center gap-2 mt-2 flex-wrap">
      ${COLORS.map((c) => html`<button key=${c} onClick=${() => setColor(c)} class=${"w-8 h-8 rounded-full border-2 " + (c === color ? "border-amber-400 scale-110" : "border-slate-500")} style=${"background:" + c}></button>`)}
      <select class="bg-slate-700 rounded-lg px-2 py-1 text-sm" value=${w} onChange=${(e) => setW(+e.target.value)}><option value="3">тонка</option><option value="5">середня</option><option value="12">товста</option><option value="26">ластик/пензель</option></select>
      <button class="ml-auto px-3 py-1 rounded-lg bg-slate-600 text-sm" onClick=${() => { act({ type: "clear" }); CROC.strokes = []; CROC.repaint?.(); }}>🗑 Стерти</button>
    </div>`}
  </div>`;
}
function Croc({ s }) {
  const g = s.g, fin = s.status === "finished", ph = s.phase, me = s.you;
  const nm = (id) => s.players.find((p) => p.id === id)?.name || "?";
  const sorted = [...s.players].sort((a, b) => (g.scores[b.id] || 0) - (g.scores[a.id] || 0));
  return html`<div>
    ${fin
      ? html`<div class="bg-slate-800 rounded-xl p-4 mb-2 text-center"><div class="text-2xl font-bold">${g.reason}</div></div>`
      : html`<div class="bg-slate-800 rounded-xl p-3 mb-2 text-center">
          <div class="text-xs text-slate-300">Раунд ${g.turn}/${g.total} · малює <b>${nm(g.drawer)}</b></div>
          ${ph === "between" ? html`<div class="text-lg font-bold mt-1">Слово було: ${g.word}</div>`
            : g.drawer === me ? html`<div class="text-sm mt-1">Малюйте: <b class="text-2xl text-amber-300">${g.word}</b></div>`
            : g.guessed[me] ? html`<div class="mt-1 text-emerald-300 font-bold">✅ Ви вгадали! Чекайте інших</div>`
            : html`<div class="mt-1 text-2xl tracking-widest font-mono">${g.hint.split("").join(" ")}</div><div class="text-xs text-slate-300">Пишіть здогадки в чаті нижче</div>`}
        </div>`}
    <${Board} s=${s} />
    <div class="bg-slate-800 rounded-xl p-2 mt-2 text-sm">
      ${sorted.map((p, i) => html`<div key=${p.id} class="flex justify-between py-0.5"><span>${i + 1}. ${p.avatar} ${p.name} ${g.guessed[p.id] ? "✅" : ""}${g.drawer === p.id && !fin ? "🎨" : ""}</span><b>${g.scores[p.id] || 0}${g.gain && g.gain[p.id] ? html` <span style="color:#4ade80">+${g.gain[p.id]}</span>` : ""}</b></div>`)}
    </div>
    ${fin && html`<${PlayAgain} s=${s} />`}
  </div>`;
}


/* =============== БУНКЕР =============== */
const BL = { bio: "🧬 Біологія", profession: "💼 Професія", health: "❤️ Здоров'я", hobby: "🎯 Хобі", baggage: "🎒 Багаж", fact: "💡 Факт" };
function Bunker({ s }) {
  const g = s.g, ph = s.phase, me = s.you, fin = s.status === "finished", alive = g.alive[me];
  const voting = ph === "voting", canReveal = ph === "reveal" && alive && !g.roundRev[me];
  const counts = {}; Object.values(g.votes).forEach((t) => t && (counts[t] = (counts[t] || 0) + 1));
  const prompt = !alive ? "☠️ Вас виключено. Дивіться за грою (чат — лише для виключених)" :
    ph === "reveal" ? (canReveal ? "🃏 Розкрийте ОДНУ свою характеристику (кнопка «Розкрити» нижче)" : "Чекаємо, поки інші розкриють картки…") :
    ph === "discussion" ? "💬 Обговорюйте, кого виключити з бункера" : voting ? "🗳 Тапніть гравця, якого виключити" : "";
  return html`<div>
    <div class="bg-slate-800 rounded-xl p-3 mb-2 text-center">
      <div class="text-xs text-slate-300">Катастрофа</div>
      <div class="text-lg font-bold text-amber-300">☢️ ${g.catastrophe}</div>
      <div class="text-sm mt-1">Місць у бункері: <b>${g.capacity}</b> · у грі: <b>${g.aliveCount}</b> · раунд ${g.round}</div>
    </div>
    ${fin ? html`<div class="bg-slate-800 rounded-xl p-4 mb-2 text-center"><div class="text-xl font-bold">${g.reason}</div></div>` : html`<div class="text-center text-sm my-2">${prompt}</div>`}
    <${Grid}>${s.players.map((p) => html`<${Chip} key=${p.id} s=${s} p=${p} dim=${!g.alive[p.id]} sel=${g.votes[me] === p.id} badge=${(!g.alive[p.id] ? "🚪" : "") + (counts[p.id] ? " ×" + counts[p.id] : "")} onClick=${voting && alive && g.alive[p.id] && p.id !== me ? () => act({ type: "vote", target: p.id }) : null} />`)}<//>
    ${voting && alive && html`<div class="text-center mb-2"><button class="px-4 py-2 rounded-lg bg-slate-600 text-sm" onClick=${() => act({ type: "vote", target: null })}>Пропустити голос</button></div>`}
    ${ph === "discussion" && alive && html`<div class="text-center mb-2"><button class="px-4 py-2 rounded-lg bg-indigo-600 text-sm" onClick=${() => act({ type: "ready" })}>✅ Готовий голосувати (${g.ready}/${g.aliveCount})</button></div>`}
    <div class="bg-slate-800 rounded-xl p-3 mb-2">
      <div class="font-bold mb-1">Ваша картка</div>
      ${Object.keys(BL).map((k) => html`<div key=${k} class="flex items-center justify-between py-1 text-sm border-b border-slate-700 last:border-0">
        <span>${BL[k]}: <b>${g.cards[me]?.[k]}</b></span>
        ${g.revealed[me]?.[k] ? html`<span class="text-xs text-emerald-300">👁 відкрито</span>` : canReveal ? html`<button class="px-2 py-1 rounded-lg bg-amber-600 text-xs" onClick=${() => act({ type: "reveal", key: k })}>Розкрити</button>` : html`<span class="text-xs text-slate-400">приховано</span>`}
      </div>`)}
    </div>
    ${s.players.filter((p) => p.id !== me).map((p) => html`<div key=${p.id} class=${"bg-slate-800 rounded-xl p-2 mb-2 text-sm " + (g.alive[p.id] ? "" : "opacity-60")}>
      <div class="font-bold">${p.avatar} ${p.name} ${g.alive[p.id] ? "" : "🚪 виключено"}</div>
      ${Object.keys(g.cards[p.id] || {}).length === 0 ? html`<div class="text-xs text-slate-400">Поки нічого не розкрито</div>` : Object.entries(g.cards[p.id]).map(([k, v]) => html`<div key=${k} class="text-xs">${BL[k]}: <b>${v}</b></div>`)}
    </div>`)}
    ${fin && html`<${PlayAgain} s=${s} />`}
  </div>`;
}

/* =============== ВІКТОРИНА =============== */
function Quiz({ s }) {
  const g = s.g, ph = s.phase, fin = s.status === "finished", rev = g.correct !== null;
  const sorted = [...s.players].sort((a, b) => (g.scores[b.id] || 0) - (g.scores[a.id] || 0));
  const cls = (i) => rev ? (i === g.correct ? "bg-emerald-600" : i === g.mine ? "bg-red-600" : "bg-slate-800 opacity-60") : (g.mine === i ? "bg-amber-600" : "bg-slate-700");
  return html`<div>
    ${fin ? html`<div class="bg-slate-800 rounded-xl p-4 mb-2 text-center"><div class="text-xl font-bold">${g.reason}</div></div>` : null}
    <div class="bg-slate-800 rounded-xl p-3 mb-2 text-center">
      <div class="text-xs text-slate-300">Питання ${g.i}/${g.total}${ph === "question" ? ` · відповіли ${g.answered}/${s.players.length}` : ""}</div>
      <div class="text-lg font-bold mt-1">${g.q}</div>
    </div>
    <div class="grid grid-cols-1 gap-2">${g.options.map((o, i) => html`<button key=${i} disabled=${g.mine !== null || ph !== "question"} onClick=${() => act({ type: "answer", a: i })} class=${"rounded-xl px-3 py-3 text-left font-medium " + cls(i)}>${o}${rev && Object.values(g.answers).filter((a) => a === i).length ? html`<span class="float-right text-xs">${s.players.filter((p) => g.answers[p.id] === i).map((p) => p.avatar).join(" ")}</span>` : ""}</button>`)}</div>
    ${rev && html`<div class="text-center text-sm mt-2">${Object.keys(g.gain).length ? "Бали за питання: " + s.players.filter((p) => g.gain[p.id]).map((p) => `${p.name} +${g.gain[p.id]}`).join(", ") : "Ніхто не відповів правильно"}</div>`}
    <${Grid}>${s.players.map((p) => html`<${Chip} key=${p.id} s=${s} p=${p} sub=${(g.scores[p.id] || 0) + " очок"} />`)}<//>
    <div class="bg-slate-800 rounded-xl p-2 text-sm">${sorted.map((p, i) => html`<div key=${p.id} class="flex justify-between py-0.5"><span>${i + 1}. ${p.avatar} ${p.name}</span><b>${g.scores[p.id] || 0}${g.gain && g.gain[p.id] ? html` <span style="color:#4ade80">+${g.gain[p.id]}</span>` : ""}</b></div>`)}</div>
    ${fin && html`<${PlayAgain} s=${s} />`}
  </div>`;
}

/* =============== КАРТКОВІ ІГРИ =============== */
const RL = { 11: "В", 12: "Д", 13: "К", 14: "Т" };
function Pcard({ c, cls = "", onClick }) {
  if (!c) return html`<div class=${"pcard back " + cls}></div>`;
  const red = c.s === "♥" || c.s === "♦";
  return html`<div class=${"pcard " + (red ? "red " : "") + cls} onClick=${onClick}><div>${RL[c.r] || c.r}<br />${c.s}</div><div class="big">${c.s}</div></div>`;
}
const UCOL = { R: "#ef4444", Y: "#eab308", G: "#22c55e", B: "#3b82f6" };
const USYM = { S: "⊘", R: "⇄", D2: "+2", W: "★", W4: "+4" };
const UWILD = "conic-gradient(#ef4444 0 25%,#eab308 0 50%,#22c55e 0 75%,#3b82f6 0)";
function Ucard({ c, cls = "", onClick }) {
  if (!c) return html`<div class=${"ucard back " + cls}></div>`;
  return html`<div class=${"ucard " + cls} style=${"--b:" + (c.c === "W" ? UWILD : UCOL[c.c])} onClick=${onClick}>${USYM[c.v] || c.v}</div>`;
}

/* ---------- 21 ---------- */
const OUT = { win: "Перемога", blackjack: "Блекджек!", push: "Нічия", lose: "Програш", bust: "Перебір" };
function Blackjack({ s }) {
  const g = s.g, me = s.you, ph = s.phase, fin = s.status === "finished";
  return html`<div>
    ${fin && html`<div class="glass" style="padding:14px;text-align:center;margin-bottom:10px"><div class="text-2xl font-bold">${g.reason}</div></div>`}
    <div class="glass hrow">
      <div class="top"><b>🎩 Дилер</b><span>${g.dealerTotal !== null ? g.dealerTotal : "?"}</span></div>
      <div class="row">${g.dealer.map((c, i) => html`<${Pcard} key=${i} c=${c} />`)}</div>
    </div>
    ${s.players.map((p) => {
      const h = g.hands[p.id] || [], r = g.result && g.result[p.id];
      return html`<div key=${p.id} class="glass hrow" style=${p.id === me ? "outline:2px solid var(--g2)" : ""}>
        <div class="top"><span>${p.avatar} <b>${p.name}${p.id === me ? " (ви)" : ""}</b> · ${g.chips[p.id]} фішок</span>
          ${r ? html`<span class=${"res " + (r.delta > 0 ? "win" : r.delta < 0 ? "lose" : "push")}>${OUT[r.out]} ${r.delta > 0 ? "+" : ""}${r.delta || ""}</span>` : g.totals[p.id] > 21 ? html`<span class="res lose">Перебір</span>` : g.done[p.id] ? html`<span class="res push">Стоїть</span>` : html`<span class="res">Думає…</span>`}</div>
        <div class="row">${h.map((c) => html`<${Pcard} key=${c.id} c=${c} />`)}<b style="margin-left:6px;font-size:20px">${g.totals[p.id]}</b></div>
      </div>`;
    })}
    ${ph === "play" && !g.done[me] && html`<div style="display:flex;gap:10px"><button class="btn g big" style="margin-top:6px" onClick=${() => act({ type: "hit" })}>Ще карту</button><button class="btn a big" style="margin-top:6px" onClick=${() => act({ type: "stand" })}>Досить</button></div>`}
    <div style="text-align:center;font-size:13px;opacity:.8;margin-top:8px">Раунд ${g.round}/${g.total} · ставка ${g.bet}</div>
    <${Grid}>${s.players.map((p) => html`<${Chip} key=${p.id} s=${s} p=${p} sub=${g.chips[p.id] + " фішок"} />`)}<//>
    ${fin && html`<${PlayAgain} s=${s} />`}
  </div>`;
}

/* ---------- UNO ---------- */
function Uno({ s }) {
  const g = s.g, me = s.you, fin = s.status === "finished", my = g.turn === me;
  const [wild, setWild] = useState(null);
  const nm = (id) => s.players.find((p) => p.id === id)?.name;
  const tap = (c) => {
    if (!my || !g.playable.includes(c.id)) return;
    if (c.c === "W") setWild(c.id); else act({ type: "play", id: c.id });
  };
  return html`<div>
    ${fin && html`<div class="glass" style="padding:14px;text-align:center;margin-bottom:10px"><div class="text-2xl font-bold">${g.reason}</div></div>`}
    <${Grid}>${s.players.map((p) => html`<${Chip} key=${p.id} s=${s} p=${p} sel=${g.turn === p.id && !fin} badge=${g.counts[p.id] + "🃏"} />`)}<//>
    <div class="glass" style="padding:14px;display:flex;gap:18px;align-items:center;justify-content:center">
      <div style="text-align:center"><${Ucard} c=${null} cls=${"lg " + (my && !g.drawn && !fin ? "ok" : "")} onClick=${() => my && !g.drawn && act({ type: "draw" })} /><div class="sub" style="margin-top:6px">колода: ${g.deckCount}</div></div>
      <div style="text-align:center"><${Ucard} c=${g.top} cls="lg" /><div style="margin-top:8px"><span class="cdot" style=${"background:" + UCOL[g.color]}></span> ${g.dir === 1 ? "↻" : "↺"}</div></div>
    </div>
    <div style="text-align:center;margin:10px 0;font-weight:900">${fin ? "" : my ? (g.drawn ? "Зіграйте взяту карту або натисніть «Пас»" : "🟢 Ваш хід") : "Ходить " + nm(g.turn)}</div>
    ${wild && html`<div class="glass" style="padding:12px;text-align:center"><div class="lbl" style="margin-top:0">Оберіть колір</div><div style="display:flex;gap:10px;justify-content:center">${Object.entries(UCOL).map(([k, col]) => html`<button key=${k} class="avb" style=${"width:54px;background:" + col} onClick=${() => { act({ type: "play", id: wild, color: k }); setWild(null); }}></button>`)}</div></div>`}
    <div class="hand">${g.hand.map((c) => html`<${Ucard} key=${c.id} c=${c} cls=${my && !fin ? (g.playable.includes(c.id) ? "ok" : "no") : ""} onClick=${() => tap(c)} />`)}</div>
    ${my && !fin && html`<div style="display:flex;gap:8px"><button class="btn a" style="flex:1" onClick=${() => act({ type: "uno" })}>🔔 UNO!</button>${!g.drawn ? html`<button class="btn p" style="flex:1" onClick=${() => act({ type: "draw" })}>Взяти карту</button>` : html`<button class="btn" style="flex:1" onClick=${() => act({ type: "pass" })}>Пас</button>`}</div>`}
    ${fin && html`<${PlayAgain} s=${s} />`}
  </div>`;
}

/* ---------- ДУРЕНЬ ---------- */
function Durak({ s }) {
  const g = s.g, me = s.you, fin = s.status === "finished", h = g.hints, amDef = g.defender === me;
  const [sel, setSel] = useState(null);
  const nm = (id) => s.players.find((p) => p.id === id)?.name;
  const red = g.trump === "♥" || g.trump === "♦";
  const tap = (c) => {
    if (h.defend[c.id]) { const sl = h.defend[c.id]; act({ type: "defend", id: c.id, slot: sl.includes(sel) ? sel : sl[0] }); setSel(null); }
    else if (h.attack.includes(c.id)) act({ type: "attack", id: c.id });
  };
  const hintOf = (c) => (h.defend[c.id] || h.attack.includes(c.id) ? "ok" : "no");
  return html`<div>
    ${fin && html`<div class="glass" style="padding:14px;text-align:center;margin-bottom:10px"><div class="text-2xl font-bold">${g.reason}</div></div>`}
    <${Grid}>${s.players.map((p) => html`<${Chip} key=${p.id} s=${s} p=${p} dim=${!!g.out[p.id]} badge=${(g.attacker === p.id ? "🗡" : "") + (g.defender === p.id ? "🛡" : "") + (g.out[p.id] ? "✅" : g.counts[p.id] + "🃏")} />`)}<//>
    <div class="glass" style="padding:12px;display:flex;align-items:center;gap:14px">
      <div style="text-align:center"><div class="sub">Козир</div><div style=${"font-size:34px;font-weight:900;color:" + (red ? "#f87171" : "#fff")}>${g.trump}</div></div>
      ${g.trumpCard ? html`<${Pcard} c=${g.trumpCard} cls="sm" />` : null}
      <div style="flex:1;text-align:right;font-size:13px"><div>У колоді: <b>${g.deckCount}</b></div><div class="sub">${g.attacker ? "🗡 " + nm(g.attacker) + " → 🛡 " + nm(g.defender) : ""}</div></div>
    </div>
    <div class="glass" style="padding:14px;margin-top:10px;min-height:128px">
      ${g.table.length === 0 ? html`<div style="opacity:.6;text-align:center;padding-top:30px">${g.attacker === me ? "Ваш хід: покладіть карту" : "Чекаємо на атаку…"}</div>` :
        html`<div class="row" style="gap:14px">${g.table.map((x, i) => html`<div key=${i} class=${"pair " + (!x.d && amDef ? "und " : "") + (sel === i ? "sel" : "")} onClick=${() => !x.d && amDef && setSel(sel === i ? null : i)}><${Pcard} c=${x.a} />${x.d ? html`<${Pcard} c=${x.d} cls="d" />` : null}</div>`)}</div>`}
    </div>
    <div style="text-align:center;margin:10px 0;font-weight:900">${fin ? "" : amDef ? (g.table.some((x) => !x.d) ? "🛡 Бийте карти (або «Беру»)" : "Чекаємо підкидання…") : g.out[me] ? "Ви вийшли з гри 🎉" : h.attack.length ? "Підкидайте зелені карти" : ""}</div>
    <div class="hand">${g.hand.map((c) => html`<${Pcard} key=${c.id} c=${c} cls=${hintOf(c)} onClick=${() => tap(c)} />`)}</div>
    <div style="display:flex;gap:8px">
      ${h.canTake && html`<button class="btn r" style="flex:1" onClick=${() => act({ type: "take" })}>🤲 Беру</button>`}
      ${h.canPass && html`<button class="btn g" style="flex:1" onClick=${() => act({ type: "pass" })}>✅ Бито</button>`}
    </div>
    ${fin && html`<${PlayAgain} s=${s} />`}
  </div>`;
}

/* ---------- ХТО Я? ---------- */
const ANS = { yes: "✅", no: "❌", maybe: "🤷" };
function Who({ s }) {
  const g = s.g, me = s.you, fin = s.status === "finished", my = g.turn === me && !g.solved[me] && !fin;
  const [guess, setGuess] = useState(null);
  const nm = (id) => s.players.find((p) => p.id === id)?.name;
  const submit = (e) => { e.preventDefault(); if (!guess || !guess.trim()) return; act({ type: "guess", text: guess }); setGuess(null); };
  const lg = g.lastGuess;
  return html`<div>
    ${fin && html`<div class="glass" style="padding:14px;text-align:center;margin-bottom:10px"><div class="text-2xl font-bold">${g.reason}</div></div>`}
    <${Grid}>${s.players.map((p) => {
      const ch = g.chars[p.id];
      return html`<${Chip} key=${p.id} s=${s} p=${p} sel=${g.turn === p.id && !fin} dim=${!!g.solved[p.id] && !fin && false}
        badge=${g.answers[p.id] ? ANS[g.answers[p.id]] : g.solved[p.id] ? "🏅" : ""}
        sub=${ch ? html`<span class="tag">${ch.name}</span>` : html`<span class="tag q">❓ ???</span>`} />`;
    })}<//>
    ${g.myCat && !g.solved[me] && !fin && html`<div class="glass" style="padding:10px;text-align:center;font-size:14px;margin-bottom:10px">💡 Підказка: категорія — <b>${g.myCat}</b></div>`}
    <div style="text-align:center;margin:8px 0;font-weight:900">${fin ? "" : my ? "🟢 Ваш хід: ставте питання «так/ні»" : g.solved[me] ? "🏅 Ви вгадали! Допомагайте іншим відповідями" : "Ходить " + nm(g.turn) + ". Відповідайте на його питання!"}</div>
    ${!fin && g.turn !== me && html`<div style="display:flex;gap:8px"><button class="btn g" style="flex:1" onClick=${() => act({ type: "say", ans: "yes" })}>✅ Так</button><button class="btn r" style="flex:1" onClick=${() => act({ type: "say", ans: "no" })}>❌ Ні</button><button class="btn" style="flex:1" onClick=${() => act({ type: "say", ans: "maybe" })}>🤷 Може</button></div>`}
    ${my && guess === null && html`<div style="display:flex;gap:8px"><button class="btn" style="flex:1" onClick=${() => act({ type: "clear" })}>🔄 Нове питання</button><button class="btn a" style="flex:1" onClick=${() => setGuess("")}>🙋 Вгадую!</button><button class="btn p" style="flex:1" onClick=${() => act({ type: "next" })}>➡ Далі</button></div>`}
    ${my && guess !== null && html`<form onSubmit=${submit} class="glass" style="padding:12px;display:flex;gap:8px"><input autofocus style="flex:1;min-width:0" value=${guess} onInput=${(e) => setGuess(e.target.value)} placeholder="Хто я?" maxlength="40" /><button class="btn g">Так!</button><button type="button" class="btn" onClick=${() => setGuess(null)}>✕</button></form>`}
    ${lg && !fin && lg.pid !== me && !g.solved[lg.pid] && html`<div class="glass" style="padding:10px;margin-top:10px;font-size:14px;display:flex;align-items:center;gap:8px"><span style="flex:1">${nm(lg.pid)} вгадував(ла): «${lg.text}». Майже правильно?</span><button class="btn sm g" onClick=${() => act({ type: "accept" })}>Зарахувати ${g.accepts}/${g.need}</button></div>`}
    ${fin && html`<${PlayAgain} s=${s} />`}
  </div>`;
}

const GAME_UI = { mafia: Mafia, spy: Spy, croc: Croc, bunker: Bunker, quiz: Quiz, durak: Durak, blackjack: Blackjack, uno: Uno, who: Who };

/* =============== Ігровий стіл =============== */
function Table({ s }) {
  const c = s.catalog[s.game], fin = s.status === "finished";
  const [rules, setRules] = useState(!LS.get("seen:" + s.game));
  const closeRules = () => { LS.set("seen:" + s.game, 1); setRules(false); };
  return html`<div class="pop">
    ${fin && html`<${Confetti} />`}
    ${rules && html`<${RulesModal} game=${s.game} onClose=${closeRules} cta="Зрозуміло, грати!" />`}
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
      <div class="pill" style="background:linear-gradient(135deg,var(--g1),var(--g2));border:0">${c.icon} ${c.name}</div>
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end"><${Timer} s=${s} /><button class="btn a sm" onClick=${() => setRules(true)}>📖</button>${s.you === s.hostId && html`<button class="btn p sm" onClick=${() => { if (confirm("Закінчити гру й повернутись у меню вибору гри? Усі потраплять у лобі цієї ж кімнати.")) socket.emit("game:menu"); }}>🏠 Меню</button>`}<button class="btn sm" onClick=${() => { if (confirm("Вийти з гри? Повернутись можна за тим самим посиланням.")) leaveRoom(s.code); }}>✕</button></div>
    </div>
    <div class="phase">${PH[s.phase] || ""}</div>
    <${Progress} s=${s} />
    <${VoiceStrip} s=${s} />
    <${LogBox} s=${s} />
    ${html`<${GAME_UI[s.game]} s=${s} />`}
    <${VoiceBar} s=${s} />
    <${Chat} s=${s} />
  </div>`;
}

/* =============== Додаток =============== */
function App() {
  const [s, setS] = useState(null), [toast, setToast] = useState(""), [boot, setBoot] = useState(true);
  useEffect(() => {
    flash = (m) => { setToast(m); setTimeout(() => setToast(""), Math.max(3500, m.length * 70)); };
    const urlCode = (new URLSearchParams(location.search).get("room") || "").toUpperCase();
    socket.on("connect", () => {
      const ses = LS.get("session");
      if (ses && (!urlCode || ses.code === urlCode)) socket.emit("session:resume", ses);
      else { if (ses) LS.del("session"); setBoot(false); }
      if (V.on) { Object.keys(V.pcs).forEach(closePc); socket.emit("voice:join"); }
    });
    socket.on("state", (st) => {
      offset = st.now - Date.now();
      V.me = st.you;
      V.canSpeak = st.g ? st.g.voice !== false : true;
      applyMute(); syncPeers(st);
      setS(st); setBoot(false);
    });
    socket.on("session", (x) => { LS.set("session", x); LS.set("seat:" + x.code, x.token); });
    socket.on("notice", (e) => flash(e.msg));
    socket.on("session:invalid", () => { LS.del("session"); setS(null); setBoot(false); });
    socket.on("problem", (e) => flash(e.msg));
    socket.on("reaction", (r) => { V.reacts.push(r); bump(); setTimeout(() => { V.reacts = V.reacts.filter((x) => x.k !== r.k); bump(); }, 2500); });
    socket.on("disconnect", () => flash("Зʼєднання втрачено, відновлюю…"));
  }, []);
  useEffect(() => {
    const t = s && s.status !== "lobby" ? THEME[s.game] : s ? THEME[s.game] : ["#8b5cf6", "#ec4899"];
    document.documentElement.style.setProperty("--g1", t[0]);
    document.documentElement.style.setProperty("--g2", t[1]);
    document.body.classList.toggle("night", !!s && s.game === "mafia" && s.phase === "night");
  }, [s && s.game, s && s.phase]);
  if (boot) return html`<div class="app" style="text-align:center;padding-top:40vh"><div class="logo fl">ЗАВАНТАЖЕННЯ…</div></div>`;
  return html`<div><div class="orb a"></div><div class="orb b"></div><${AudioSink} /><div class="app">
    ${!s ? html`<${Login} />` : s.watching ? html`<${Watching} s=${s} />` : s.status === "lobby" ? html`<${Lobby} s=${s} />` : html`<${Table} s=${s} />`}
    ${toast && html`<div class="toast">${toast}</div>`}
  </div></div>`;
}
render(html`<${App} />`, document.getElementById("root"));
