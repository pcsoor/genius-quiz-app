// Game rules and room state. No networking in here, so it can be tested alone.
import { randomBytes, randomInt } from 'node:crypto';

export const TOPICS = ['Élővilág', 'Zene', 'Film és TV', 'Bulvár', 'Történelem és közélet', 'Földrajz',
  'Tudomány és technika', 'Életmód', 'Nyelv és irodalom', 'Sport'];
const MAX_TOPICS = 24;

export const COLLECT_MS = 300;    // wait this long after the first press for slower networks
const MAX_BACKDATE_MS = 400;      // a press can't claim to be older than this on arrival

const LIMITS = {
  gamesToWin: [1, 5, 3], lightningTarget: [1, 30, 7], winBy: [1, 3, 2], themeTarget: [1, 30, 10],
  answerSec: [0, 60, 5],          // 0: no timer
  tieMs: [0, 60, 20], topicCount: [1, 5, 3],
};
// The first value of each is the default.
const CHOICES = {
  mode: ['board', 'app', 'lightning'],      // topic games on the board / in the app / lightning games only
  topicMode: ['random', 'host', 'off'],     // topics of a topic game in the app: drawn / chosen by the game master / none
  starterMode: ['host', 'random'],          // starting team: chosen by the game master / drawn, then alternating
};
const token = () => randomBytes(12).toString('hex');
const other = (t) => 1 - t;
const int = (v, [min, max, def]) => Number.isInteger(v) ? Math.min(max, Math.max(min, v)) : def;
const text = (v, max) => (typeof v === 'string' ? v : '').replace(/\s+/g, ' ').trim().slice(0, max);
const pick = (list) => list[randomInt(list.length)];
const isTeam = (t) => t === 0 || t === 1;

function sample(list, n) {
  const pool = [...list], out = [];
  while (out.length < n && pool.length) out.push(pool.splice(randomInt(pool.length), 1)[0]);
  return out;
}

export function cleanSettings(s = {}) {
  s = s || {};
  const out = {};
  for (const k in LIMITS) out[k] = int(s[k], LIMITS[k]);
  for (const k in CHOICES) out[k] = CHOICES[k].includes(s[k]) ? s[k] : CHOICES[k][0];
  out.penalty = s.penalty !== false;
  out.topics = cleanTopics(s.topics);
  return out;
}
// The ten standard topics always exist and can be switched off; custom ones come after them.
function cleanTopics(list) {
  list = Array.isArray(list) ? list.slice(0, 60).filter((t) => t && typeof t === 'object') : [];
  const out = TOPICS.map((name) => ({ name, on: list.find((t) => t.name === name)?.on !== false, custom: false }));
  for (const t of list) {
    const name = text(t.name, 30);
    if (!name || out.length >= MAX_TOPICS || out.some((o) => o.name.toLowerCase() === name.toLowerCase())) continue;
    out.push({ name, on: t.on !== false, custom: true });
  }
  return out;
}

const freshMatch = () => ({
  phase: 'lobby', gameNo: 0, type: null, games: [0, 0], score: [0, 0],
  starter: null, turn: null, steal: false, usedTopics: [], offered: [], topic: null,
  picker: null, winner: null, last: null,
  buzz: { status: 'closed', team: null, player: null, margin: null, only: null },
});

export class Room {
  constructor(code, onChange = () => {}, now = Date.now) {
    this.code = code;
    this.now = now;
    this.onChange = onChange;
    this.hostToken = token();
    this.settings = cleanSettings();
    this.teamNames = ['Sárga csapat', 'Piros csapat'];
    this.players = new Map();
    this.m = freshMatch();
    this.timer = null;
    this.undoStack = [];
    this.presses = [];
    this.touched = now();
  }

  // ---- players
  addPlayer(name, team) {
    name = text(name, 20);
    if (!name || !isTeam(team)) return null;
    if (this.players.size >= 30) return null;
    const p = { id: randomBytes(4).toString('hex'), token: token(), name, team, online: 0 };
    this.players.set(p.id, p);
    return p;
  }
  findPlayer(tok) {
    if (typeof tok !== 'string') return null;
    for (const p of this.players.values()) if (p.token === tok) return p;
    return null;
  }

  // ---- history
  save() {
    this.undoStack.push(JSON.stringify(this.m));
    if (this.undoStack.length > 40) this.undoStack.shift();
  }
  undo() {
    if (this.m.buzz.status === 'judging' || !this.undoStack.length) return;
    this.m = JSON.parse(this.undoStack.pop());
    this.timer = null;
  }

  // ---- match flow
  typeOf(no) {
    if (this.settings.mode === 'lightning' || (no >= 3 && no % 2 === 1)) return 'lightning';
    return this.settings.mode === 'board' ? 'manual' : 'theme';
  }
  activeTopics() { return this.settings.topics.filter((t) => t.on).map((t) => t.name); }
  drawTopics() {
    const m = this.m, all = this.activeTopics(), n = this.settings.topicCount;
    const fresh = all.filter((t) => !m.usedTopics.includes(t));
    m.offered = sample(fresh, n);
    // everything has been played: fill up from the ones already used
    if (m.offered.length < n) m.offered.push(...sample(all.filter((t) => !m.offered.includes(t)), n - m.offered.length));
    m.topic = m.offered.length ? pick(m.offered) : null;
  }
  setStarter(team) { this.m.starter = this.m.turn = team; }
  winGame(team) {
    const m = this.m;
    m.games[team]++;
    m.winner = team;
    m.phase = m.games[team] >= this.settings.gamesToWin ? 'matchEnd' : 'gameEnd';
    this.resetBuzz();
  }
  setupGame(no) {
    const m = this.m;
    m.gameNo = no;
    m.type = this.typeOf(no);
    m.score = [0, 0];
    m.winner = null; m.last = null; m.steal = false; m.picker = null;
    m.offered = []; m.topic = null; m.turn = null;
    this.resetBuzz();
    if (m.type !== 'lightning') {   // nobody starts a lightning game, the buzzer decides
      if (this.settings.starterMode === 'host') this.setStarter(null);
      else this.setStarter(m.starter === null ? randomInt(2) : other(m.starter));
    }
    if (m.type === 'theme' && this.settings.topicMode === 'random') this.drawTopics();
    m.phase = m.type === 'theme' ? 'draw' : m.type;   // only topic games in the app need preparation
  }
  resetBuzz(only = null) {
    this.m.buzz = { status: 'closed', team: null, player: null, margin: null, only };
    this.presses = [];
    this.timer = null;
  }
  startTimer() {
    const ms = this.settings.answerSec * 1000;
    if (!ms) return;
    this.timer = { endsAt: this.now() + ms, ms };
  }
  checkWin() {
    const m = this.m, [a, b] = m.score, lead = a > b ? 0 : 1, top = Math.max(a, b);
    const won = m.type === 'theme' ? top >= this.settings.themeTarget
      : top >= this.settings.lightningTarget && Math.abs(a - b) >= this.settings.winBy;
    if (!won || a === b) return false;
    this.winGame(lead);
    return true;
  }

  // ---- host commands. Returns nothing; illegal commands are ignored.
  host(cmd, d = {}) {
    const m = this.m, b = m.buzz;
    if (cmd === 'undo') return this.undo();
    if (cmd === 'kick') { this.players.delete(d.id); return; }
    if (cmd === 'swap') {
      const p = this.players.get(d.id);
      if (p) p.team = other(p.team);
      return;
    }
    if (cmd === 'teamName' && isTeam(d.team)) {
      this.teamNames[d.team] = text(d.name, 18) || ['Sárga csapat', 'Piros csapat'][d.team];
      return;
    }
    if (b.status === 'judging') return;

    if (cmd === 'settings' && m.phase === 'lobby') {
      this.settings = cleanSettings({ ...this.settings, ...d.settings });
    } else if (cmd === 'start' && m.phase === 'lobby') {
      this.undoStack = [];
      this.m = freshMatch();
      this.setupGame(1);
    } else if (cmd === 'redraw' && m.phase === 'draw' && this.settings.topicMode === 'random') {
      this.drawTopics();
    } else if (cmd === 'offer' && m.phase === 'draw' && this.settings.topicMode === 'host') {
      if (m.offered.includes(d.topic)) m.offered = m.offered.filter((t) => t !== d.topic);
      else if (this.activeTopics().includes(d.topic) && m.offered.length < this.settings.topicCount) m.offered.push(d.topic);
      m.topic = m.offered[0] ?? null;
    } else if (cmd === 'starter' && ['draw', 'manual'].includes(m.phase) && m.type !== 'lightning') {
      this.setStarter(isTeam(d.team) ? d.team : randomInt(2));
    } else if (cmd === 'manualWin' && m.phase === 'manual' && isTeam(d.team)) {
      this.save();
      this.winGame(d.team);
    } else if (cmd === 'begin' && m.phase === 'draw') {
      if (m.starter === null
        || (this.settings.topicMode === 'host' && !m.offered.length && this.activeTopics().length)) return;
      this.save();
      if (m.offered.some((t) => m.usedTopics.includes(t))) m.usedTopics = [];
      m.usedTopics.push(...m.offered);
      m.phase = m.type;
    } else if (cmd === 'next' && m.phase === 'gameEnd') {
      this.save();
      this.setupGame(m.gameNo + 1);
    } else if (cmd === 'newMatch') {
      this.undoStack = [];
      this.m = freshMatch();
      this.timer = null;
    } else if (cmd === 'timer' && (['theme', 'manual'].includes(m.phase) || b.status === 'answer')) {
      this.startTimer();
    } else if (cmd === 'pick' && m.phase === 'pick') {
      this.pickTopic(d.topic);
    } else if (cmd === 'adjust' && isTeam(d.team) && (d.by === 1 || d.by === -1)
        && ['theme', 'pick', 'lightning'].includes(m.phase)) {
      if (m.score[d.team] + d.by < 0) return;
      this.save();
      m.score[d.team] += d.by;
      this.checkWin();
    } else if (cmd === 'open' && m.phase === 'lightning' && b.status !== 'open' && b.status !== 'answer') {
      this.save();
      const only = b.status === 'missed' && d.rebound ? other(b.team) : null;
      m.last = null;
      this.resetBuzz(only);
      m.buzz.status = 'open';
      this.openedAt = this.now();
    } else if (cmd === 'close' && m.phase === 'lightning') {
      this.resetBuzz();
    } else if (cmd === 'judge') {
      if (m.phase === 'theme') this.judgeTheme(d.ok === true);
      else if (m.phase === 'lightning' && b.status === 'answer') this.judgeLightning(d.ok === true);
    }
  }

  judgeTheme(ok) {
    const m = this.m;
    this.save();
    this.timer = null;
    const answering = m.steal ? other(m.turn) : m.turn;
    m.last = { team: answering, ok };
    if (ok) {
      m.score[answering]++;
      if (this.checkWin()) return;
      if (m.steal) {               // stolen: they take over, the losing team picks their topic
        const choice = m.offered.length > 1;
        m.picker = choice ? m.turn : null;
        m.turn = answering;
        if (choice) m.phase = 'pick';
      }
      m.steal = false;
    } else {
      m.steal = !m.steal;          // miss: the other team may try; both missed: turn stays
    }
  }

  judgeLightning(ok) {
    const m = this.m, team = m.buzz.team;
    this.save();
    this.timer = null;
    m.last = { team, ok };
    if (ok) {
      m.score[team]++;
      if (!this.checkWin()) this.resetBuzz();
      return;
    }
    if (this.settings.penalty) m.score[team] = Math.max(0, m.score[team] - 1);
    const wasRebound = m.buzz.only !== null;
    if (this.checkWin()) return;   // a penalty can create the two point lead
    if (wasRebound) this.resetBuzz();
    else m.buzz = { status: 'missed', team, player: null, margin: null, only: null };
  }

  pickTopic(topic) {
    const m = this.m;
    if (m.phase !== 'pick' || !m.offered.includes(topic)) return false;
    this.save();
    m.topic = topic;
    m.picker = null;
    m.phase = 'theme';
    m.last = null;
    return true;
  }

  // ---- buzzer
  // `at` is the moment of the touch, already converted to server time by the phone.
  press(player, at) {
    const m = this.m, b = m.buzz;
    if (m.phase !== 'lightning' || (b.status !== 'open' && b.status !== 'judging')) return false;
    if (b.only !== null && b.only !== player.team) return false;
    if (this.presses.some((p) => p.id === player.id)) return false;
    const arrived = this.now();
    if (!Number.isFinite(at)) at = arrived;
    at = Math.min(arrived, Math.max(at, arrived - MAX_BACKDATE_MS, this.openedAt));
    this.presses.push({ id: player.id, name: player.name, team: player.team, at });
    if (b.status === 'open') {
      b.status = 'judging';
      this.collect = setTimeout(() => { this.decide(); this.onChange(); }, COLLECT_MS);
      return true;
    }
    return false;
  }
  decide() {
    const b = this.m.buzz;
    if (b.status !== 'judging') return;
    const sorted = [...this.presses].sort((x, y) => x.at - y.at);
    const first = sorted[0];
    const rival = sorted.find((p) => p.team !== first.team);
    b.margin = rival ? Math.round(rival.at - first.at) : null;
    if (rival && rival.at - first.at < this.settings.tieMs) {
      b.status = 'tie';
      return;
    }
    b.status = 'answer';
    b.team = first.team;
    b.player = first.name;
    this.startTimer();
  }

  // ---- what clients see
  view() {
    return {
      code: this.code, settings: this.settings, teamNames: this.teamNames, m: this.m,
      timer: this.timer, canUndo: this.undoStack.length > 0,
      players: [...this.players.values()].map(({ id, name, team, online }) => ({ id, name, team, online: online > 0 })),
    };
  }

  // The host's phone keeps this copy, so a match survives a server restart.
  backup() {
    return {
      code: this.code, hostToken: this.hostToken, settings: this.settings, teamNames: this.teamNames, m: this.m,
      players: [...this.players.values()].map(({ id, token, name, team }) => ({ id, token, name, team })),
    };
  }
  static restore(b, onChange) {
    if (!b || typeof b !== 'object' || !/^[A-Z]{4}$/.test(b.code) || !/^[0-9a-f]{24}$/.test(b.hostToken)) return null;
    const r = new Room(b.code, onChange);
    r.hostToken = b.hostToken;
    r.settings = cleanSettings(b.settings);
    [0, 1].forEach((t) => { r.teamNames[t] = text(b.teamNames?.[t], 18) || r.teamNames[t]; });
    for (const p of Array.isArray(b.players) ? b.players.slice(0, 30) : []) {
      if (!p || !/^[0-9a-f]{8}$/.test(p.id) || !/^[0-9a-f]{24}$/.test(p.token) || !isTeam(p.team)) continue;
      r.players.set(p.id, { id: p.id, token: p.token, name: text(p.name, 20) || '?', team: p.team, online: 0 });
    }
    const s = b.m || {}, m = r.m;
    const pair = (v, max) => [0, 1].map((t) => int(v?.[t], [0, max, 0]));
    const topics = (v) => (Array.isArray(v) ? r.settings.topics.map((t) => t.name).filter((t) => v.includes(t)) : []);
    const team = (t) => (isTeam(t) ? t : null);
    if (!['draw', 'manual', 'theme', 'pick', 'lightning', 'gameEnd', 'matchEnd'].includes(s.phase)) return r;
    m.gameNo = int(s.gameNo, [1, 9, 1]);
    m.type = r.typeOf(m.gameNo);
    m.games = pair(s.games, 5);
    m.score = pair(s.score, 99);
    m.starter = team(s.starter);
    m.usedTopics = topics(s.usedTopics);
    m.winner = team(s.winner);
    m.phase = s.phase;
    if (m.type === 'theme') m.offered = topics(s.offered).slice(0, 5);
    if (m.type !== 'theme' && !['gameEnd', 'matchEnd'].includes(m.phase)) m.phase = m.type;
    else if (['manual', 'theme', 'pick', 'lightning'].includes(m.phase) && m.type !== (m.phase === 'pick' ? 'theme' : m.phase)) m.phase = 'draw';
    if (m.type === 'theme') {
      m.turn = team(s.turn) ?? (m.phase === 'draw' ? m.starter : 0);
      m.steal = s.steal === true;
      m.topic = m.offered.includes(s.topic) ? s.topic : m.offered[0] ?? null;
      if (m.phase === 'pick') { if (m.offered.length) m.picker = other(m.turn); else m.phase = 'theme'; }
    }
    if (['gameEnd', 'matchEnd'].includes(m.phase) && m.winner === null) m.winner = m.score[0] > m.score[1] ? 0 : 1;
    return r;
  }
}
