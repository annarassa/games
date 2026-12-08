import { ctx, log, startTimer, emitState } from "./core.js";
import { WHO } from "./characters.js";

export const CATALOG = {
  mafia: { name: "Мафія", icon: "🔪", min: 5, max: 12, desc: "Мирні проти мафії: ночі, ролі, голосування" },
  spy: { name: "Шпигун", icon: "🕵️", min: 3, max: 10, desc: "Усі знають локацію, крім шпигуна" },
  croc: { name: "Крокодил", icon: "🎨", min: 2, max: 10, desc: "Малюй слово — друзі вгадують" },
  bunker: { name: "Бункер", icon: "☢️", min: 4, max: 12, desc: "Катастрофа! Розкривайте картки й голосуйте, хто лишиться в бункері" },
  quiz: { name: "Вікторина", icon: "❓", min: 2, max: 12, desc: "Швидкі питання: хто відповів швидше — той отримує більше очок" },
  durak: { name: "Дурень", icon: "🃏", min: 2, max: 6, desc: "Підкидний дурень: відбивайтесь, підкидайте, не лишайтесь із картами" },
  blackjack: { name: "21 (Очко)", icon: "♠️", min: 1, max: 8, desc: "Наберіть 21 або ближче за дилера. Усі грають проти банку" },
  uno: { name: "UNO", icon: "🌈", min: 2, max: 8, desc: "Позбувайтесь карт першим. Не забудьте крикнути UNO!" },
  who: { name: "Хто я?", icon: "🎭", min: 3, max: 12, desc: "Усі бачать, хто ви, крім вас. Ставте питання «так/ні» й вгадуйте" },
};

const shuffle = (a) => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const pname = (room, id) => room.players.find((p) => p.id === id)?.name ?? "?";
const tally = (votes) => { const c = {}; for (const t of Object.values(votes)) if (t) c[t] = (c[t] || 0) + 1; return c; };
const top = (c) => { let best = 0, ids = []; for (const [id, n] of Object.entries(c)) { if (n > best) { best = n; ids = [id]; } else if (n === best) ids.push(id); } return { best, ids }; };

function finish(room, winner, reason) {
  room.status = "finished";
  startTimer(room, "finished", 0, null);
  room.g.winner = winner;
  room.g.reason = reason;
  log(room, reason);
}

/* ===================== МАФІЯ ===================== */
const ROLE = { mafia: "Мафія", doctor: "Лікар", sheriff: "Шериф", civilian: "Мирний" };
const aliveIds = (g) => Object.keys(g.alive).filter((id) => g.alive[id]);

function nightStart(room) {
  const g = room.g;
  g.night = { kill: {}, save: null, check: null };
  log(room, `🌙 Ніч ${g.round}. Місто засинає`);
  startTimer(room, "night", room.settings.nightSec, () => nightEnd(room));
}
function nightEnd(room) {
  const g = room.g;
  const { ids } = top(tally(g.night.kill));
  const victim = ids.length ? pick(ids) : null;
  if (victim && victim !== g.night.save) {
    g.alive[victim] = false;
    log(room, `☠️ Вночі вбили: ${pname(room, victim)} (${ROLE[g.roles[victim]]})`);
  } else log(room, "Цієї ночі ніхто не загинув");
  if (g.night.check) g.sheriffLog.push({ round: g.round, target: g.night.check, mafia: g.roles[g.night.check] === "mafia" });
  if (!checkWin(room)) discussionStart(room);
}
function discussionStart(room) {
  room.g.ready = {};
  log(room, `☀️ День ${room.g.round}. Обговорюйте!`);
  startTimer(room, "day_discussion", room.settings.discussionSec, () => votingStart(room));
}
function votingStart(room) {
  room.g.votes = {};
  startTimer(room, "day_voting", room.settings.votingSec, () => votingEnd(room));
}
function votingEnd(room) {
  const g = room.g;
  const { ids } = top(tally(g.votes));
  if (ids.length === 1) {
    g.alive[ids[0]] = false;
    log(room, `⚖️ Місто стратило: ${pname(room, ids[0])} (${ROLE[g.roles[ids[0]]]})`);
  } else log(room, "Голоси розділилися — ніхто не вибув");
  if (!checkWin(room)) { g.round++; nightStart(room); }
}
function checkWin(room) {
  const g = room.g, ids = aliveIds(g);
  const m = ids.filter((id) => g.roles[id] === "mafia").length;
  if (m === 0) { finish(room, "civilians", "🎉 Мирні перемогли: мафію знешкоджено"); return true; }
  if (m >= ids.length - m) { finish(room, "mafia", "🔪 Мафія перемогла"); return true; }
  return false;
}

const mafia = {
  start(room) {
    const ids = shuffle(room.players.map((p) => p.id));
    const mc = Math.max(1, Math.floor(ids.length / 3));
    const roles = {}, alive = {};
    ids.forEach((id, i) => { roles[id] = i < mc ? "mafia" : i === mc ? "doctor" : i === mc + 1 ? "sheriff" : "civilian"; alive[id] = true; });
    room.g = { roles, alive, round: 1, night: null, votes: {}, ready: {}, sheriffLog: [], winner: null, reason: "" };
    log(room, `Гра почалась. Мафіозі: ${mc}`);
    nightStart(room);
  },
  action(room, p, m) {
    const g = room.g;
    if (!g.alive[p.id]) return;
    const role = g.roles[p.id];
    if (m.type === "night" && room.phase === "night") {
      const t = m.target;
      if (!g.alive[t]) return;
      if (role === "mafia") { if (g.roles[t] === "mafia") return; g.night.kill[p.id] = t; }
      else if (role === "doctor") g.night.save = t;
      else if (role === "sheriff") { if (t === p.id) return; g.night.check = t; }
      else return;
      const done = aliveIds(g).every((id) => {
        const r = g.roles[id];
        return r === "mafia" ? g.night.kill[id] : r === "doctor" ? g.night.save : r === "sheriff" ? g.night.check : true;
      });
      if (done) nightEnd(room);
    } else if (m.type === "vote" && room.phase === "day_voting") {
      const t = m.target ?? null;
      if (t !== null && (!g.alive[t] || t === p.id)) return;
      g.votes[p.id] = t;
      if (aliveIds(g).every((id) => id in g.votes)) votingEnd(room);
    } else if (m.type === "ready" && room.phase === "day_discussion") {
      g.ready[p.id] = true;
      if (aliveIds(g).every((id) => g.ready[id])) votingStart(room);
    }
  },
  view(room, pid) {
    const g = room.g, me = g.roles[pid], dead = !g.alive[pid], fin = room.status === "finished";
    const roles = {};
    for (const id in g.roles) {
      if (fin || dead || id === pid || !g.alive[id] || (me === "mafia" && g.roles[id] === "mafia")) roles[id] = g.roles[id];
    }
    const night = room.phase === "night"
      ? { my: me === "mafia" ? g.night.kill[pid] : me === "doctor" ? g.night.save : me === "sheriff" ? g.night.check : null,
          mafiaVotes: me === "mafia" ? g.night.kill : null }
      : null;
    return {
      round: g.round, myRole: me, alive: g.alive, roles, night,
      votes: room.phase === "day_voting" || fin ? g.votes : {},
      ready: Object.keys(g.ready).length, aliveCount: aliveIds(g).length,
      sheriffLog: me === "sheriff" ? g.sheriffLog : [],
      winner: g.winner, reason: g.reason,
      voice: fin ? true : !dead && (room.phase === "day_discussion" || room.phase === "day_voting"),
    };
  },
  chatTarget(room, p) {
    const g = room.g;
    if (room.status === "finished") return null;
    if (!g.alive[p.id]) return room.players.filter((x) => !g.alive[x.id]).map((x) => x.id);
    if (room.phase === "night") {
      if (g.roles[p.id] === "mafia") return room.players.filter((x) => g.roles[x.id] === "mafia").map((x) => x.id);
      return false;
    }
    return null;
  },
};

/* ===================== ШПИГУН ===================== */
const LOCATIONS = ["Літак", "Банк", "Пляж", "Казино", "Цирк", "Школа", "Лікарня", "Кінотеатр", "Ресторан", "Космічна станція",
  "Підводний човен", "Супермаркет", "Бібліотека", "Зоопарк", "Потяг", "Готель", "Університет", "Парк атракціонів",
  "Полярна станція", "Кіностудія", "Церква", "Поліцейська дільниця", "Пожежна станція", "Весілля"];

function spyVotingStart(room) {
  room.g.votes = {};
  log(room, "🗳 Голосування: хто шпигун?");
  startTimer(room, "voting", 60, () => spyVotingEnd(room));
}
function spyVotingEnd(room) {
  const g = room.g;
  const { ids } = top(tally(g.votes));
  if (ids.length === 1) {
    if (ids[0] === g.spy) finish(room, "players", `Шпигуна викрито: ${pname(room, g.spy)}`);
    else finish(room, "spy", `Обрали невинного (${pname(room, ids[0])}). Шпигун — ${pname(room, g.spy)}`);
  } else finish(room, "spy", `Голоси розділилися — шпигун (${pname(room, g.spy)}) лишився непоміченим`);
}

const spy = {
  start(room) {
    const ids = room.players.map((p) => p.id);
    room.g = { loc: Math.floor(Math.random() * LOCATIONS.length), spy: pick(ids), first: pick(ids), votes: {}, winner: null, reason: "" };
    log(room, "Гра почалась. Ставте питання одне одному!");
    startTimer(room, "playing", room.settings.spySec, () => spyVotingStart(room));
  },
  action(room, p, m) {
    const g = room.g;
    if (m.type === "callVote" && room.phase === "playing") spyVotingStart(room);
    else if (m.type === "vote" && room.phase === "voting") {
      const t = m.target;
      if (!room.players.some((x) => x.id === t) || t === p.id) return;
      g.votes[p.id] = t;
      if (room.players.every((x) => x.id in g.votes)) spyVotingEnd(room);
    } else if (m.type === "guess" && p.id === g.spy && (room.phase === "playing" || room.phase === "voting")) {
      const i = Number(m.index);
      if (!LOCATIONS[i]) return;
      if (i === g.loc) finish(room, "spy", `Шпигун вгадав локацію «${LOCATIONS[g.loc]}»`);
      else finish(room, "players", `Шпигун помилився: назвав «${LOCATIONS[i]}», а це «${LOCATIONS[g.loc]}»`);
    }
  },
  view(room, pid) {
    const g = room.g, fin = room.status === "finished", isSpy = pid === g.spy;
    return {
      locations: LOCATIONS, isSpy, location: !isSpy || fin ? LOCATIONS[g.loc] : null, first: g.first,
      votes: g.votes, spy: fin ? g.spy : null, winner: g.winner, reason: g.reason, voice: true,
    };
  },
};

/* ===================== КРОКОДИЛ ===================== */
const WORDS = ["Кіт", "Яблуко", "Літак", "Гітара", "Ведмідь", "Сніговик", "Піраміда", "Ракета", "Парасолька", "Велосипед", "Піца",
  "Динозавр", "Маяк", "Годинник", "Корона", "Місяць", "Вулкан", "Замок", "Павук", "Окуляри", "Мороз", "Зебра", "Капелюх", "Телефон",
  "Дракон", "Літній дощ", "Пінгвін", "Торт", "Робот", "Сова", "Міст", "Футбол", "Фотоапарат", "Квітка", "Космонавт", "Черепаха",
  "Бургер", "Намисто", "Тролейбус", "Гора", "Лижі", "Фараон", "Єдиноріг", "Борщ", "Вежа", "Папуга", "Ліхтар", "Намет", "Акула", "Суші"];
const norm = (s) => String(s).toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-яіїєґ0-9]/g, "");

function crocTurnStart(room) {
  const g = room.g;
  g.drawer = g.order[g.turn % g.order.length];
  g.word = pick(WORDS);
  g.strokes = [];
  g.guessed = {}; g.gain = {};
  ctx.io.to(room.code).emit("croc:clear");
  log(room, `🎨 Малює ${pname(room, g.drawer)}`);
  startTimer(room, "drawing", room.settings.crocSec, () => crocTurnEnd(room, "⏰ Час вийшов"));
}
function crocTurnEnd(room, why) {
  const g = room.g;
  log(room, `${why}. Слово було «${g.word}»`);
  g.turn++;
  if (g.turn >= g.total) {
    const best = Math.max(...Object.values(g.scores));
    const w = Object.keys(g.scores).filter((id) => g.scores[id] === best);
    finish(room, w[0], `🏆 Перемога: ${w.map((id) => pname(room, id)).join(", ")} (${best} очок)`);
  } else startTimer(room, "between", 5, () => crocTurnStart(room));
}

const croc = {
  start(room) {
    const order = shuffle(room.players.map((p) => p.id));
    const scores = {}; order.forEach((id) => (scores[id] = 0));
    room.g = { order, turn: 0, total: order.length * room.settings.crocRounds, drawer: null, word: "", strokes: [], guessed: {}, gain: {}, scores, winner: null, reason: "" };
    crocTurnStart(room);
  },
  action(room, p, m) {
    const g = room.g;
    if (room.phase !== "drawing" || p.id !== g.drawer) return;
    if (m.type === "clear") { g.strokes = []; ctx.io.to(room.code).except(p.socketId).emit("croc:clear"); }
    else if (m.type === "stroke") {
      if (typeof m.id !== "string" || m.id.length > 20 || !/^#[0-9a-f]{6}$/i.test(m.color) || !Array.isArray(m.pts)) return;
      const w = Math.min(30, Math.max(1, Number(m.w) || 4));
      const pts = m.pts.slice(0, 200).filter((q) => Array.isArray(q) && q[0] >= 0 && q[0] <= 1 && q[1] >= 0 && q[1] <= 1).map((q) => [+q[0].toFixed(4), +q[1].toFixed(4)]);
      let s = g.strokes.find((x) => x.id === m.id);
      if (!s) { s = { id: m.id, color: m.color, w, pts: [] }; g.strokes.push(s); if (g.strokes.length > 600) g.strokes.shift(); }
      if (s.pts.length + pts.length > 4000) return;
      s.pts.push(...pts);
      ctx.io.to(room.code).except(p.socketId).emit("croc:stroke", { id: s.id, color: s.color, w: s.w, pts });
    }
  },
  onChat(room, p, text) {
    const g = room.g;
    if (room.phase !== "drawing") return false;
    const hit = norm(text) === norm(g.word);
    if (p.id === g.drawer) return norm(text).includes(norm(g.word)); // художник не підказує
    if (g.guessed[p.id] || !hit) return false;
    const total = room.settings.crocSec, left = Math.max(0, (room.phaseEndsAt - Date.now()) / 1000);
    const pts = Math.max(2, Math.round((10 * left) / total));
    g.guessed[p.id] = true;
    g.scores[p.id] += pts;
    g.scores[g.drawer] += 2;
    g.gain[p.id] = pts;
    g.gain[g.drawer] = (g.gain[g.drawer] || 0) + 2;
    log(room, `✅ ${p.name} вгадав(ла) слово! (+${pts})`);
    if (room.players.every((x) => x.id === g.drawer || g.guessed[x.id])) crocTurnEnd(room, "🎉 Усі вгадали");
    return true;
  },
  chatTarget(room, p) {
    const g = room.g;
    if (room.phase === "drawing" && (p.id === g.drawer || g.guessed[p.id])) return [g.drawer, ...Object.keys(g.guessed)];
    return null;
  },
  onLeave(room, p) {
    const g = room.g, turn = g.turn;
    if (room.status === "playing" && room.phase === "drawing" && p.id === g.drawer) {
      setTimeout(() => {   // даємо 15 секунд, щоб повернутись (оновлення сторінки, збій інтернету)
        if (room.g === g && g.turn === turn && room.phase === "drawing" && !p.connected) { crocTurnEnd(room, "Художник вийшов"); emitState(room); }
      }, 15000);
    }
  },
  sync(room, p) {
    if (room.status === "playing") ctx.io.to(p.socketId).emit("croc:strokes", room.g.strokes);
  },
  view(room, pid) {
    const g = room.g, fin = room.status === "finished";
    const show = pid === g.drawer || room.phase === "between" || fin;
    return {
      drawer: g.drawer, word: show ? g.word : null, hint: g.word.replace(/[^\s-]/g, "_"), guessed: g.guessed,
      scores: g.scores, gain: g.gain, turn: Math.min(g.turn + 1, g.total), total: g.total, winner: g.winner, reason: g.reason, voice: true,
    };
  },
};

/* ===================== БУНКЕР ===================== */
const CATA = ["Ядерна війна", "Падіння астероїда", "Зомбі-вірус", "Льодовиковий період", "Повстання машин", "Глобальна повінь", "Вторгнення прибульців", "Токсичний туман"];
const BT = {
  profession: ["Лікар", "Інженер", "Кухар", "Фермер", "Вчитель", "Програміст", "Електрик", "Психолог", "Військовий", "Ветеринар", "Будівельник", "Музикант", "Блогер", "Юрист", "Пілот", "Слюсар"],
  health: ["Абсолютно здоровий", "Астма", "Алергія на пил", "Слабкий зір", "Діабет", "Відмінний імунітет", "Хронічна втома", "Гіпертонія", "Залізне здоров'я", "Проблеми зі спиною"],
  hobby: ["Садівництво", "Рибалка", "Шахи", "Гра на гітарі", "Кулінарія", "Скелелазіння", "Вишивка", "Радіоаматор", "Йога", "Стендап"],
  baggage: ["Аптечка", "Насіння рослин", "Ящик консервів", "Набір інструментів", "Рація", "Колода карт", "Генератор", "Ноутбук з іграми", "Мішок борошна", "Фільтр для води"],
  fact: ["Вміє готувати з нічого", "Боїться темряви", "Знає 3 мови", "Колишній боксер", "Лунатик", "Ніколи не бреше", "Хропе на весь бункер", "Вміє надавати першу допомогу", "Бреше без упину", "Чорний пояс з карате"],
};
const BKEYS = ["bio", "profession", "health", "hobby", "baggage", "fact"];

function bRoundStart(room) {
  const g = room.g;
  g.roundRev = {};
  log(room, `🃏 Раунд ${g.round}: кожен розкриває одну характеристику`);
  startTimer(room, "reveal", 45, () => bRevealEnd(room));
}
function bRevealEnd(room) {
  const g = room.g;
  for (const id of aliveIds(g)) {
    if (g.roundRev[id]) continue;
    const left = BKEYS.filter((k) => !g.revealed[id][k]);
    if (left.length) { g.revealed[id][pick(left)] = true; }
  }
  bDiscussion(room);
}
function bDiscussion(room) {
  room.g.ready = {};
  startTimer(room, "discussion", room.settings.discussionSec, () => bVotingStart(room));
}
function bVotingStart(room) {
  room.g.votes = {};
  log(room, "🗳 Голосування: кого виключити з бункера?");
  startTimer(room, "voting", room.settings.votingSec, () => bVotingEnd(room));
}
function bVotingEnd(room) {
  const g = room.g;
  const { ids } = top(tally(g.votes));
  const victim = ids.length ? pick(ids) : pick(aliveIds(g));
  g.alive[victim] = false;
  log(room, `🚪 Виключено: ${pname(room, victim)} (${g.traits[victim].profession})${ids.length > 1 ? " — за жеребом" : ""}`);
  if (aliveIds(g).length <= g.capacity) {
    finish(room, "survivors", `🏠 Бункер заселено! Вижили: ${aliveIds(g).map((id) => pname(room, id)).join(", ")}`);
  } else { g.round++; bRoundStart(room); }
}

const bunker = {
  start(room) {
    const ids = room.players.map((p) => p.id);
    const profs = shuffle(BT.profession), traits = {}, revealed = {}, alive = {};
    ids.forEach((id, i) => {
      traits[id] = {
        bio: `${pick(["Чоловік", "Жінка"])}, ${18 + Math.floor(Math.random() * 50)} р.`, profession: profs[i % profs.length],
        health: pick(BT.health), hobby: pick(BT.hobby), baggage: pick(BT.baggage), fact: pick(BT.fact),
      };
      revealed[id] = {}; alive[id] = true;
    });
    room.g = { catastrophe: pick(CATA), capacity: Math.ceil(ids.length / 2), traits, revealed, alive, round: 1, roundRev: {}, votes: {}, ready: {}, winner: null, reason: "" };
    log(room, `☢️ Катастрофа: ${room.g.catastrophe}. У бункері місць: ${room.g.capacity}`);
    bRoundStart(room);
  },
  action(room, p, m) {
    const g = room.g;
    if (!g.alive[p.id]) return;
    if (m.type === "reveal" && room.phase === "reveal") {
      if (g.roundRev[p.id] || !BKEYS.includes(m.key) || g.revealed[p.id][m.key]) return;
      g.revealed[p.id][m.key] = true; g.roundRev[p.id] = true;
      if (aliveIds(g).every((id) => g.roundRev[id])) bDiscussion(room);
    } else if (m.type === "ready" && room.phase === "discussion") {
      g.ready[p.id] = true;
      if (aliveIds(g).every((id) => g.ready[id])) bVotingStart(room);
    } else if (m.type === "vote" && room.phase === "voting") {
      const t = m.target ?? null;
      if (t !== null && (!g.alive[t] || t === p.id)) return;
      g.votes[p.id] = t;
      if (aliveIds(g).every((id) => id in g.votes)) bVotingEnd(room);
    }
  },
  view(room, pid) {
    const g = room.g, fin = room.status === "finished", cards = {};
    for (const id in g.traits) {
      const all = fin || id === pid || !g.alive[id];
      cards[id] = {};
      for (const k of BKEYS) if (all || g.revealed[id][k]) cards[id][k] = g.traits[id][k];
    }
    return {
      catastrophe: g.catastrophe, capacity: g.capacity, aliveCount: aliveIds(g).length, alive: g.alive, round: g.round,
      cards, revealed: g.revealed, roundRev: g.roundRev, ready: Object.keys(g.ready).length,
      votes: room.phase === "voting" || fin ? g.votes : {}, winner: g.winner, reason: g.reason, voice: fin ? true : !!g.alive[pid],
    };
  },
  chatTarget(room, p) {
    const g = room.g;
    if (room.status !== "finished" && !g.alive[p.id]) return room.players.filter((x) => !g.alive[x.id]).map((x) => x.id);
    return null;
  },
};

/* ===================== ВІКТОРИНА ===================== */
const QB = [
  ["Столиця Австралії?", "Канберра", "Сідней", "Мельбурн", "Перт"],
  ["Скільки планет у Сонячній системі?", "8", "7", "9", "10"],
  ["Хто написав «Кобзар»?", "Тарас Шевченко", "Іван Франко", "Леся Українка", "Григорій Сковорода"],
  ["Який океан найбільший?", "Тихий", "Атлантичний", "Індійський", "Північний Льодовитий"],
  ["Хімічний символ золота?", "Au", "Ag", "Fe", "Gd"],
  ["Скільки кісток у дорослої людини?", "206", "186", "226", "256"],
  ["Найвища гора світу?", "Еверест", "Канченджанга", "Монблан", "Кіліманджаро"],
  ["У якому році почалася Друга світова війна?", "1939", "1914", "1941", "1936"],
  ["Який континент найбільший за площею?", "Азія", "Африка", "Північна Америка", "Європа"],
  ["Хто авторка «Лісової пісні»?", "Леся Українка", "Ліна Костенко", "Марко Вовчок", "Ольга Кобилянська"],
  ["Столиця Японії?", "Токіо", "Кіото", "Осака", "Сеул"],
  ["Чому дорівнює корінь квадратний із 144?", "12", "14", "11", "16"],
  ["Найбільший хижак на суші?", "Білий ведмідь", "Лев", "Тигр", "Гризлі"],
  ["Яка планета найближча до Сонця?", "Меркурій", "Венера", "Марс", "Земля"],
  ["Хто намалював «Мону Лізу»?", "Леонардо да Вінчі", "Мікеланджело", "Рафаель", "Ван Гог"],
  ["Столиця Канади?", "Оттава", "Торонто", "Ванкувер", "Монреаль"],
  ["Яка найдовша річка України?", "Дніпро", "Дністер", "Південний Буг", "Дунай"],
  ["Скільки клавіш у стандартному піаніно?", "88", "76", "92", "100"],
  ["Яка країна — батьківщина піци?", "Італія", "Греція", "Франція", "Іспанія"],
  ["Найтвердіший природний матеріал?", "Алмаз", "Кварц", "Граніт", "Залізо"],
  ["Яка найменша держава світу?", "Ватикан", "Монако", "Сан-Марино", "Мальта"],
  ["Столиця Туреччини?", "Анкара", "Стамбул", "Анталія", "Ізмір"],
  ["Яка тварина найшвидша на суші?", "Гепард", "Лев", "Антилопа", "Страус"],
  ["Яка валюта в Японії?", "Єна", "Юань", "Вона", "Рупія"],
  ["Який метал рідкий за кімнатної температури?", "Ртуть", "Свинець", "Олово", "Цинк"],
  ["Найвища гора України?", "Говерла", "Петрос", "Піп Іван", "Ай-Петрі"],
  ["У якому місті розташований Колізей?", "Рим", "Афіни", "Мілан", "Неаполь"],
  ["Скільки днів у високосному році?", "366", "365", "364", "367"],
  ["Яка планета відома своїми кільцями?", "Сатурн", "Марс", "Меркурій", "Венера"],
  ["Який орган людини найбільший?", "Шкіра", "Печінка", "Легені", "Мозок"],
  ["Столиця Єгипту?", "Каїр", "Александрія", "Луксор", "Асуан"],
  ["Скільки років тривала Столітня війна?", "116", "100", "99", "87"],
  ["Хто створив теорію відносності?", "Альберт Ейнштейн", "Ісаак Ньютон", "Нікола Тесла", "Стівен Гокінг"],
  ["Який газ найбільше в атмосфері Землі?", "Азот", "Кисень", "Вуглекислий газ", "Аргон"],
  ["Скільки струн у класичної гітари?", "6", "4", "5", "7"],
];

function quizAsk(room) {
  const g = room.g;
  g.answers = {}; g.gain = {};
  startTimer(room, "question", room.settings.quizSec, () => quizReveal(room));
}
function quizReveal(room) {
  const g = room.g, q = g.qs[g.i];
  g.gain = {};
  for (const [pid, a] of Object.entries(g.answers)) {
    if (a.a === q.c) { const pts = 100 + Math.round((100 * a.left) / room.settings.quizSec); g.gain[pid] = pts; g.scores[pid] += pts; }
  }
  startTimer(room, "answer", 5, () => {
    if (g.i + 1 >= g.qs.length) {
      const best = Math.max(...Object.values(g.scores));
      const w = Object.keys(g.scores).filter((id) => g.scores[id] === best);
      finish(room, w[0], `🏆 Перемога: ${w.map((id) => pname(room, id)).join(", ")} (${best} очок)`);
    } else { g.i++; quizAsk(room); }
  });
}

const quiz = {
  start(room) {
    const qs = shuffle(QB).slice(0, room.settings.quizCount).map(([q, ...opts]) => {
      const o = shuffle(opts.map((t, i) => ({ t, ok: i === 0 })));
      return { q, o: o.map((x) => x.t), c: o.findIndex((x) => x.ok) };
    });
    const scores = {}; room.players.forEach((p) => (scores[p.id] = 0));
    room.g = { qs, i: 0, answers: {}, gain: {}, scores, winner: null, reason: "" };
    quizAsk(room);
  },
  action(room, p, m) {
    const g = room.g;
    if (m.type !== "answer" || room.phase !== "question" || g.answers[p.id]) return;
    const a = Number(m.a);
    if (!(a >= 0 && a < 4)) return;
    g.answers[p.id] = { a, left: Math.max(0, (room.phaseEndsAt - Date.now()) / 1000) };
    if (room.players.every((x) => g.answers[x.id])) quizReveal(room);
  },
  view(room, pid) {
    const g = room.g, q = g.qs[g.i], reveal = room.phase === "answer" || room.status === "finished";
    const answers = {};
    if (reveal) for (const id in g.answers) answers[id] = g.answers[id].a;
    return {
      i: g.i + 1, total: g.qs.length, q: q.q, options: q.o, correct: reveal ? q.c : null,
      mine: g.answers[pid]?.a ?? null, answered: Object.keys(g.answers).length, answers, gain: reveal ? g.gain : {},
      scores: g.scores, winner: g.winner, reason: g.reason, voice: true,
    };
  },
};

/* ===================== КАРТКОВІ ІГРИ ===================== */
const SUITS = ["♠", "♥", "♦", "♣"];
const mkDeck = (ranks) => { const d = []; let n = 0; for (const s of SUITS) for (const r of ranks) d.push({ id: "c" + n++, s, r }); return d; };
const takeCard = (hand, id) => { const i = hand.findIndex((c) => c.id === id); return i < 0 ? null : hand.splice(i, 1)[0]; };

/* ---------- 21 (Очко) ---------- */
const BET = 10;
const bjVal = (r) => (r === 14 ? 11 : r >= 11 ? 10 : r);
function bjTotal(h) {
  let t = h.reduce((a, c) => a + bjVal(c.r), 0), aces = h.filter((c) => c.r === 14).length;
  while (t > 21 && aces) { t -= 10; aces--; }
  return t;
}
const isBJ = (h) => h.length === 2 && bjTotal(h) === 21;

function bjDeal(room) {
  const g = room.g;
  g.deck = shuffle(mkDeck([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]));
  g.hands = {}; g.done = {}; g.result = null; g.revealed = false;
  g.dealer = [g.deck.pop(), g.deck.pop()];
  for (const id of g.ids) { g.hands[id] = [g.deck.pop(), g.deck.pop()]; g.done[id] = bjTotal(g.hands[id]) >= 21; }
  log(room, `🃏 Раунд ${g.round}/${g.total}`);
  if (g.ids.every((id) => g.done[id])) bjResolve(room);
  else startTimer(room, "play", room.settings.bjSec, () => { g.ids.forEach((id) => (g.done[id] = true)); bjResolve(room); });
}
function bjResolve(room) {
  const g = room.g;
  if (g.ids.some((id) => bjTotal(g.hands[id]) <= 21)) while (bjTotal(g.dealer) < 17) g.dealer.push(g.deck.pop());
  const dt = bjTotal(g.dealer), dbj = isBJ(g.dealer);
  g.result = {}; g.revealed = true;
  for (const id of g.ids) {
    const h = g.hands[id], pt = bjTotal(h), pbj = isBJ(h);
    let out, delta;
    if (pt > 21) { out = "bust"; delta = -BET; }
    else if (pbj && !dbj) { out = "blackjack"; delta = 15; }
    else if (dbj && !pbj) { out = "lose"; delta = -BET; }
    else if (dt > 21 || pt > dt) { out = "win"; delta = BET; }
    else if (pt === dt) { out = "push"; delta = 0; }
    else { out = "lose"; delta = -BET; }
    g.chips[id] += delta;
    g.result[id] = { out, delta };
  }
  startTimer(room, "result", 7, () => {
    if (g.round >= g.total) {
      const best = Math.max(...Object.values(g.chips));
      const w = Object.keys(g.chips).filter((id) => g.chips[id] === best);
      finish(room, w[0], `🏆 Перемога: ${w.map((id) => pname(room, id)).join(", ")} (${best} фішок)`);
    } else { g.round++; bjDeal(room); }
  });
}
const blackjack = {
  start(room) {
    const ids = room.players.map((p) => p.id), chips = {};
    ids.forEach((id) => (chips[id] = 100));
    room.g = { ids, chips, round: 1, total: room.settings.bjRounds, deck: [], hands: {}, done: {}, dealer: [], result: null, revealed: false, winner: null, reason: "" };
    bjDeal(room);
  },
  action(room, p, m) {
    const g = room.g;
    if (room.phase !== "play" || g.done[p.id] || !g.ids.includes(p.id)) return;
    if (m.type === "hit") { g.hands[p.id].push(g.deck.pop()); if (bjTotal(g.hands[p.id]) >= 21) g.done[p.id] = true; }
    else if (m.type === "stand") g.done[p.id] = true;
    else return;
    if (g.ids.every((id) => g.done[id])) bjResolve(room);
  },
  view(room, pid) {
    const g = room.g, totals = {};
    for (const id of g.ids) totals[id] = bjTotal(g.hands[id]);
    return {
      round: g.round, total: g.total, hands: g.hands, totals, done: g.done, chips: g.chips, bet: BET,
      dealer: g.revealed ? g.dealer : [g.dealer[0], null], dealerTotal: g.revealed ? bjTotal(g.dealer) : null,
      result: g.result, winner: g.winner, reason: g.reason, voice: true,
    };
  },
};

/* ---------- UNO ---------- */
const UC = ["R", "Y", "G", "B"];
function unoDeck() {
  const d = []; let n = 0;
  const add = (c, v) => d.push({ id: "u" + n++, c, v });
  for (const c of UC) { add(c, "0"); for (let i = 1; i <= 9; i++) { add(c, String(i)); add(c, String(i)); } for (const v of ["S", "R", "D2"]) { add(c, v); add(c, v); } }
  for (let i = 0; i < 4; i++) { add("W", "W"); add("W", "W4"); }
  return shuffle(d);
}
const uTop = (g) => g.discard[g.discard.length - 1];
const uPlayable = (g, c) => c.c === "W" || c.c === g.color || c.v === uTop(g).v;
function uDraw(g, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    if (!g.deck.length) { const top = g.discard.pop(); g.deck = shuffle(g.discard); g.discard = [top]; }
    if (!g.deck.length) break;
    out.push(g.deck.pop());
  }
  return out;
}
const uNext = (g, step = 1) => { const n = g.order.length, i = g.order.indexOf(g.turn); return g.order[(((i + g.dir * step) % n) + n) % n]; };
function uTurnStart(room) {
  const g = room.g;
  g.drawnId = null; g.said = false;
  startTimer(room, "turn", room.settings.unoSec, () => {
    if (!g.drawnId) { const c = uDraw(g, 1); g.hands[g.turn].push(...c); log(room, `⏰ ${pname(room, g.turn)} не встиг(ла) і бере карту`); }
    uAdvance(room, 1);
  });
}
function uAdvance(room, step) { room.g.turn = uNext(room.g, step); uTurnStart(room); }

const uno = {
  start(room) {
    const ids = shuffle(room.players.map((p) => p.id));
    const g = { order: ids, deck: unoDeck(), discard: [], hands: {}, dir: 1, turn: ids[0], color: "R", drawnId: null, said: false, winner: null, reason: "" };
    ids.forEach((id) => (g.hands[id] = uDraw(g, 7)));
    let first;
    for (;;) { first = g.deck.pop(); if (/^\d$/.test(first.v)) break; g.deck.unshift(first); }
    g.discard.push(first); g.color = first.c;
    room.g = g;
    log(room, `🌈 Починає ${pname(room, g.turn)}`);
    uTurnStart(room);
  },
  action(room, p, m) {
    const g = room.g;
    if (g.turn !== p.id) return;
    const hand = g.hands[p.id];
    if (m.type === "uno") { g.said = true; return; }
    if (m.type === "draw") {
      if (g.drawnId) return;
      const c = uDraw(g, 1);
      if (!c.length) return uAdvance(room, 1);
      hand.push(c[0]); g.drawnId = c[0].id;
      if (!uPlayable(g, c[0])) { log(room, `${p.name} бере карту`); uAdvance(room, 1); }
      return;
    }
    if (m.type === "pass") { if (g.drawnId) uAdvance(room, 1); return; }
    if (m.type !== "play") return;
    const c = hand.find((x) => x.id === m.id);
    if (!c || (g.drawnId && g.drawnId !== c.id) || !uPlayable(g, c)) return;
    let color = c.c;
    if (c.c === "W") { if (!UC.includes(m.color)) return; color = m.color; }
    takeCard(hand, c.id); g.discard.push(c); g.color = color;
    if (hand.length === 0) { finish(room, p.id, `🏆 ${p.name} першим позбувся карт!`); return; }
    if (hand.length === 1) {
      if (!g.said) { hand.push(...uDraw(g, 2)); log(room, `😬 ${p.name} забув(ла) крикнути UNO: +2 карти`); }
      else log(room, `🔔 ${p.name}: UNO!`);
    }
    const n = g.order.length;
    if (c.v === "S") { log(room, `⊘ ${pname(room, uNext(g, 1))} пропускає хід`); uAdvance(room, 2); }
    else if (c.v === "R") { g.dir *= -1; uAdvance(room, n === 2 ? 2 : 1); }
    else if (c.v === "D2") { const v = uNext(g, 1); g.hands[v].push(...uDraw(g, 2)); log(room, `+2 для ${pname(room, v)}`); uAdvance(room, 2); }
    else if (c.v === "W4") { const v = uNext(g, 1); g.hands[v].push(...uDraw(g, 4)); log(room, `+4 для ${pname(room, v)}`); uAdvance(room, 2); }
    else uAdvance(room, 1);
  },
  view(room, pid) {
    const g = room.g, counts = {};
    for (const id of g.order) counts[id] = g.hands[id].length;
    const mine = g.hands[pid] || [];
    return {
      hand: mine, counts, top: uTop(g), color: g.color, dir: g.dir, turn: g.turn, deckCount: g.deck.length,
      drawn: g.turn === pid ? g.drawnId : null,
      playable: g.turn === pid && room.status === "playing" ? mine.filter((c) => (!g.drawnId || g.drawnId === c.id) && uPlayable(g, c)).map((c) => c.id) : [],
      winner: g.winner, reason: g.reason, voice: true,
    };
  },
};

/* ---------- ДУРЕНЬ (підкидний) ---------- */
const dBeats = (g, d, a) => (d.s === a.s && d.r > a.r) || (d.s === g.trump && a.s !== g.trump);
const dIn = (g) => g.order.filter((id) => !g.out[id]);
function dNext(g, id) {
  const n = g.order.length; let i = g.order.indexOf(id);
  for (let k = 0; k < n; k++) { i = (i + 1) % n; if (!g.out[g.order[i]]) return g.order[i]; }
  return id;
}
const dTimer = (room) => startTimer(room, "play", room.settings.durSec, () => dTimeout(room));
function dRound(room, attacker) {
  const g = room.g;
  g.attacker = attacker; g.defender = dNext(g, attacker); g.table = []; g.pass = {};
  g.limit = Math.min(6, g.hands[g.defender].length);
  log(room, `🗡 Атакує ${pname(room, g.attacker)}, відбивається ${pname(room, g.defender)}`);
  dTimer(room);
}
function dTimeout(room) {
  const g = room.g;
  if (g.table.some((x) => !x.d)) dEnd(room, false);
  else if (g.table.length) dEnd(room, true);
  else {
    const h = g.hands[g.attacker];
    const c = [...h].sort((a, b) => (a.s === g.trump) - (b.s === g.trump) || a.r - b.r)[0];
    takeCard(h, c.id); g.table.push({ a: c, d: null }); dTimer(room);
  }
}
function dCheckBito(room) {
  const g = room.g;
  if (!g.table.length || g.table.some((x) => !x.d)) return;
  const ranks = new Set(g.table.flatMap((x) => [x.a.r, x.d.r]));
  if (g.table.length < g.limit && g.hands[g.defender].length > 0) {
    const need = dIn(g).filter((id) => id !== g.defender && g.hands[id].some((c) => ranks.has(c.r)));
    if (!need.every((id) => g.pass[id])) return;
  }
  dEnd(room, true);
}
function dEnd(room, defended) {
  const g = room.g, D = g.defender, A = g.attacker;
  const cards = g.table.flatMap((x) => (x.d ? [x.a, x.d] : [x.a]));
  if (!defended) { g.hands[D].push(...cards); log(room, `📥 ${pname(room, D)} забирає карти`); }
  else { g.discarded += cards.length; log(room, `✅ Бито`); }
  g.table = [];
  const start = g.order.indexOf(A);
  const rot = g.order.map((_, i) => g.order[(start + i) % g.order.length]);
  const seq = rot.filter((id) => !g.out[id] && id !== D).concat(g.out[D] ? [] : [D]);
  for (const id of seq) while (g.hands[id].length < 6 && g.deck.length) g.hands[id].push(g.deck.pop());
  if (!g.deck.length) {
    for (const id of g.order) if (!g.out[id] && g.hands[id].length === 0) { g.out[id] = true; log(room, `🏅 ${pname(room, id)} вийшов(ла) з гри`); }
  }
  const left = dIn(g);
  if (left.length <= 1) {
    g.durak = left[0] || null;
    finish(room, null, g.durak ? `🃏 Дурень: ${pname(room, g.durak)}` : "Нічия: дурня немає");
    return;
  }
  dRound(room, defended && !g.out[D] ? D : dNext(g, D));
}
const durak = {
  start(room) {
    const order = shuffle(room.players.map((p) => p.id));
    const deck = shuffle(mkDeck([6, 7, 8, 9, 10, 11, 12, 13, 14]));
    const g = { order, deck, trumpCard: deck[0], trump: deck[0].s, hands: {}, out: {}, table: [], pass: {}, discarded: 0, limit: 6, attacker: null, defender: null, durak: null, winner: null, reason: "" };
    order.forEach((id) => (g.hands[id] = [deck.pop(), deck.pop(), deck.pop(), deck.pop(), deck.pop(), deck.pop()]));
    let att = order[0], low = 99;
    for (const id of order) for (const c of g.hands[id]) if (c.s === g.trump && c.r < low) { low = c.r; att = id; }
    room.g = g;
    log(room, `Козир: ${g.trump}`);
    dRound(room, att);
  },
  action(room, p, m) {
    const g = room.g;
    if (room.phase !== "play" || g.out[p.id]) return;
    const hand = g.hands[p.id];
    if (m.type === "attack") {
      if (p.id === g.defender) return;
      const c = hand.find((x) => x.id === m.id);
      if (!c) return;
      if (!g.table.length) { if (p.id !== g.attacker) return; }
      else if (!g.table.some((x) => x.a.r === c.r || (x.d && x.d.r === c.r))) return;
      const und = g.table.filter((x) => !x.d).length;
      if (g.table.length >= g.limit || und >= g.hands[g.defender].length) return;
      takeCard(hand, c.id); g.table.push({ a: c, d: null }); g.pass = {};
      dTimer(room);
    } else if (m.type === "defend") {
      if (p.id !== g.defender) return;
      const slot = g.table[Number(m.slot)], c = hand.find((x) => x.id === m.id);
      if (!slot || slot.d || !c || !dBeats(g, c, slot.a)) return;
      takeCard(hand, c.id); slot.d = c; g.pass = {};
      dTimer(room); dCheckBito(room);
    } else if (m.type === "take") {
      if (p.id === g.defender && g.table.length) dEnd(room, false);
    } else if (m.type === "pass") {
      if (p.id === g.defender) return;
      g.pass[p.id] = true; dCheckBito(room);
    }
  },
  view(room, pid) {
    const g = room.g, counts = {}, hints = { attack: [], defend: {}, canTake: false, canPass: false };
    for (const id of g.order) counts[id] = g.hands[id].length;
    const hand = g.hands[pid] || [];
    if (room.phase === "play" && !g.out[pid]) {
      if (pid === g.defender) {
        g.table.forEach((x, i) => { if (!x.d) for (const c of hand) if (dBeats(g, c, x.a)) (hints.defend[c.id] ||= []).push(i); });
        hints.canTake = g.table.length > 0;
      } else if (!g.table.length) {
        if (pid === g.attacker) hints.attack = hand.map((c) => c.id);
      } else {
        const ranks = new Set(g.table.flatMap((x) => (x.d ? [x.a.r, x.d.r] : [x.a.r])));
        const und = g.table.filter((x) => !x.d).length;
        if (g.table.length < g.limit && und < g.hands[g.defender].length) hints.attack = hand.filter((c) => ranks.has(c.r)).map((c) => c.id);
        hints.canPass = !g.table.some((x) => !x.d) && !g.pass[pid] && hand.some((c) => ranks.has(c.r));
      }
    }
    return {
      hand, counts, trump: g.trump, trumpCard: g.deck.length ? g.trumpCard : null, deckCount: g.deck.length, table: g.table,
      attacker: g.attacker, defender: g.defender, out: g.out, hints, durak: g.durak, winner: g.winner, reason: g.reason, voice: true,
    };
  },
};

/* ===================== ХТО Я? ===================== */
function lev(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
function wMatch(guess, name) {
  const g = norm(guess);
  if (!g) return false;
  const cands = [norm(name)];
  if (/\s/.test(name)) cands.push(...name.split(/[\s-]+/).map(norm).filter((t) => t.length >= 4));
  return cands.some((c) => lev(g, c) <= (c.length >= 8 ? 2 : c.length >= 5 ? 1 : 0));
}
function wTurn(room) {
  const g = room.g;
  g.answers = {};
  startTimer(room, "turn", room.settings.whoSec, () => { log(room, `⏰ ${pname(room, g.turn)} не встиг(ла) — хід далі`); wAdvance(room); });
}
function wAdvance(room) {
  const g = room.g, n = g.order.length;
  let i = g.order.indexOf(g.turn);
  for (let k = 0; k < n; k++) { i = (i + 1) % n; if (!g.solved[g.order[i]]) { g.turn = g.order[i]; break; } }
  wTurn(room);
}
function wSolve(room, id) {
  const g = room.g;
  if (g.solved[id]) return false;
  g.solved[id] = ++g.place;
  if (g.place === 1) g.winner = id;
  log(room, `🎉 ${pname(room, id)} вгадав(ла): ${g.chars[id][0]}!`);
  const left = g.order.filter((x) => !g.solved[x]);
  if (left.length <= 1) {
    finish(room, g.winner, left.length ? `🏁 Не вгадав(ла): ${pname(room, left[0])} (це був(ла) ${g.chars[left[0]][0]})` : "🎉 Усі вгадали!");
    return true;
  }
  return false;
}
const who = {
  start(room) {
    const order = shuffle(room.players.map((p) => p.id)), picks = shuffle(WHO).slice(0, order.length), chars = {};
    order.forEach((id, i) => (chars[id] = picks[i]));
    room.g = { order, chars, solved: {}, place: 0, turn: order[0], answers: {}, lastGuess: null, accept: {}, winner: null, reason: "" };
    log(room, `🎭 Починає ${pname(room, order[0])}`);
    wTurn(room);
  },
  action(room, p, m) {
    const g = room.g;
    if (!g.order.includes(p.id)) return;
    if (m.type === "say") { if (p.id !== g.turn && ["yes", "no", "maybe"].includes(m.ans)) g.answers[p.id] = m.ans; return; }
    if (m.type === "accept") {
      const lg = g.lastGuess;
      if (!lg || lg.pid === p.id || g.solved[lg.pid]) return;
      g.accept[p.id] = true;
      if (Object.keys(g.accept).length >= Math.floor((g.order.length - 1) / 2) + 1) {
        g.lastGuess = null;
        if (wSolve(room, lg.pid)) return;
        if (g.solved[g.turn]) wAdvance(room);
      }
      return;
    }
    if (p.id !== g.turn) return;
    if (m.type === "clear") g.answers = {};
    else if (m.type === "next") { log(room, `➡ ${p.name} передає хід`); wAdvance(room); }
    else if (m.type === "guess") {
      const text = String(m.text || "").trim().slice(0, 40);
      if (!text) return;
      if (wMatch(text, g.chars[p.id][0])) { if (!wSolve(room, p.id)) wAdvance(room); }
      else { g.lastGuess = { pid: p.id, text }; g.accept = {}; log(room, `❌ ${p.name} думає, що він(вона) «${text}» — ні`); wAdvance(room); }
    }
  },
  view(room, pid) {
    const g = room.g, fin = room.status === "finished", chars = {};
    for (const id of g.order) {
      const [name, cat] = g.chars[id];
      if (id !== pid || g.solved[id] || fin) chars[id] = { name, cat };
    }
    return {
      order: g.order, turn: g.turn, chars, myCat: g.chars[pid]?.[1] || null, solved: g.solved, answers: g.answers,
      lastGuess: g.lastGuess, accepts: Object.keys(g.accept).length, need: Math.floor((g.order.length - 1) / 2) + 1,
      winner: g.winner, reason: g.reason, voice: true,
    };
  },
};

export const games = { mafia, spy, croc, bunker, quiz, durak, blackjack, uno, who };
