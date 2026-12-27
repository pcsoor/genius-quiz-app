// ---------- small helpers
const $app = document.getElementById('app');
const $net = document.getElementById('net');
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(9).filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}
function duck(cls = '') {
  const NS = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('class', 'duck ' + cls);
  s.setAttribute('viewBox', '0 0 200 180');
  s.setAttribute('aria-hidden', 'true');
  // copied rather than <use>d so that team colours apply everywhere
  for (const n of document.getElementById('duck').children) s.append(n.cloneNode());
  return s;
}
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem('kacsa:' + k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('kacsa:' + k, JSON.stringify(v)); } catch { /* private mode */ } },
  del(k) { try { localStorage.removeItem('kacsa:' + k); } catch { /* private mode */ } },
};

// ---------- where are we
const parts = location.pathname.split('/').filter(Boolean);
let code = (parts[0] || '').toUpperCase();
let role = !code ? 'home' : parts[1] === 'jatekmester' ? 'host' : parts[1] === 'kijelzo' ? 'screen' : 'player';
let S = null, you = null, error = null, needJoin = false, sent = false, joining = false;
const draft = { name: store.get('name') || '', team: null };

function go(path) {
  history.pushState(null, '', path);
  location.reload();
}
addEventListener('popstate', () => location.reload());

// ---------- connection and clock
let ws, retry = 0, retryTimer, offset = 0, samples = [];
const localNow = () => performance.timeOrigin + performance.now();
const serverNow = () => localNow() + offset;
const tell = (msg) => { if (ws?.readyState === 1) { ws.send(JSON.stringify(msg)); return true; } return false; };
const host = (cmd, extra = {}) => tell({ t: 'host', cmd, ...extra });

function sync() { tell({ t: 'sync', c: localNow() }); }
function onSync(d) {
  const t1 = localNow();
  samples.push({ rtt: t1 - d.c, off: d.s - (d.c + t1) / 2 });
  if (samples.length > 20) samples.shift();
  offset = samples.reduce((a, b) => (b.rtt < a.rtt ? b : a)).off;   // least delayed answer is the most exact
}
function connect() {
  clearTimeout(retryTimer);
  const sock = ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  sock.onopen = () => {
    if (sock !== ws) return;
    retry = 0; samples = []; $net.hidden = true;
    for (let i = 0; i < 8; i++) setTimeout(sync, i * 120);
    if (role !== 'home') enter();
  };
  sock.onmessage = (e) => { if (sock === ws) receive(JSON.parse(e.data)); };
  sock.onclose = () => {
    if (sock !== ws) return;
    $net.hidden = false;
    retryTimer = setTimeout(connect, Math.min(4000, 300 * 2 ** retry++));
  };
}
function enter() {
  tell({ t: 'enter', code, role, token: store.get(`${role}:${code}`), backup: role === 'host' ? store.get('backup:' + code) : undefined });
}
setInterval(sync, 2000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (ws.readyState > 1) connect(); else { samples = []; sync(); }
  keepAwake();
});

function receive(d) {
  if (d.t === 'sync') return onSync(d);
  if (d.t === 'created') { store.set('host:' + d.code, d.token); return go(`/${d.code}/jatekmester`); }
  if (d.t === 'joined') { store.set('player:' + code, d.token); needJoin = joining = false; return; }
  if (d.t === 'needjoin') { needJoin = true; return render(); }
  if (d.t === 'kicked') { store.del('player:' + code); you = null; needJoin = true; enter(); return; }
  if (d.t === 'error') {
    error = d.code; joining = false;
    if (d.code === 'noroom' && (store.get('player:' + code) || role === 'screen')) setTimeout(enter, 3000); // the host may bring it back
    return render();
  }
  if (d.t === 'state') {
    const before = S;
    S = d.state; error = null;
    if (d.you) { you = d.you; needJoin = false; }
    if (d.backup) { store.set('backup:' + code, d.backup); store.set('settings', S.settings); }
    if (S.m.buzz.status !== 'open' && S.m.buzz.status !== 'judging') sent = false;
    if (before) sounds(before.m, S.m);
    render();
  }
}

// ---------- sound and screen
let audio;
function unlockAudio() {
  try { audio ||= new (window.AudioContext || window.webkitAudioContext)(); if (audio.state !== 'running') audio.resume(); } catch { /* silent */ }
}
let lock = null;
async function keepAwake() {
  if (role === 'home' || document.hidden || (lock && !lock.released)) return;
  try { lock = await navigator.wakeLock.request('screen'); } catch { /* unsupported or denied */ }
}
addEventListener('pointerdown', () => { unlockAudio(); keepAwake(); }, { capture: true });
function tone(from, to, start, len, type = 'square', vol = 0.12) {
  if (audio?.state !== 'running') return;
  const t = audio.currentTime + start, o = audio.createOscillator(), g = audio.createGain();
  o.type = type;
  o.frequency.setValueAtTime(from, t);
  o.frequency.exponentialRampToValueAtTime(to, t + len);
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + len);
  o.connect(g).connect(audio.destination);
  o.start(t); o.stop(t + len);
}
const quack = (team) => { const f = team ? 420 : 760; tone(f, f * 1.7, 0, 0.09, 'sawtooth', 0.2); tone(f * 1.6, f * 0.7, 0.09, 0.2, 'sawtooth', 0.2); };
function sounds(a, b) {
  if (role === 'player' && !(b.buzz.status === 'answer' && b.buzz.player === you?.name)) return;
  if (a.buzz.status !== 'answer' && b.buzz.status === 'answer') return quack(b.buzz.team);
  if (a.buzz.status !== 'tie' && b.buzz.status === 'tie') { quack(0); quack(1); return; }
  const points = b.score[0] + b.score[1] - a.score[0] - a.score[1];
  if (a.gameNo === b.gameNo && points === 1) { tone(660, 660, 0, 0.12, 'triangle', 0.25); tone(990, 990, 0.12, 0.25, 'triangle', 0.25); }
}
let beeped = null;
function tick() {
  const t = S?.timer;
  if (t) {
    const left = t.endsAt - serverNow();
    for (const el of document.querySelectorAll('[data-count]')) {
      const txt = left > 0 ? String(Math.min(Math.ceil(left / 1000), t.ms / 1000)) : 'Lejárt az idő';
      if (el.textContent !== txt) el.textContent = txt;
      el.classList.toggle('over', left <= 0);
    }
    if (left <= 0 && beeped !== t.endsAt) {
      beeped = t.endsAt;
      if (left > -500 && role !== 'player') tone(200, 140, 0, 0.5, 'sawtooth', 0.2);
    }
  }
  requestAnimationFrame(tick);
}

// ---------- shared pieces
const tn = (t) => S.teamNames[t];
const counter = () => (S.timer ? h('div', { class: 'count', 'data-count': true, role: 'timer' }) : null);
const gameLabel = () => `${S.m.gameNo}. játszma, ${{ theme: 'témakörös', manual: 'témakörös a táblán', lightning: 'villámkérdések' }[S.m.type]}`;
const starterText = () => (S.m.starter === null ? 'A játékmester kijelöli a kezdő csapatot' : `Kezd: ${tn(S.m.starter)}`);
const topicsText = () => (S.m.offered.length ? `${S.m.offered.length > 1 ? 'Témák' : 'Téma'}: ${S.m.offered.join(', ')}` : null);
const target = () => (S.m.type !== 'lightning' ? S.settings.themeTarget : S.settings.lightningTarget);
const winsText = (n) => (n === 0 ? 'még nincs játszma' : `${n} nyert játszma`);
const scoreStrip = () => h('div', { class: 'score' }, [0, 1].map((t) =>
  h('div', { class: `t${t} fill` }, h('span', { class: 'nm' }, tn(t)), h('span', { class: 'pt' }, S.m.type === 'manual' ? S.m.games[t] : S.m.score[t]), h('span', { class: 'gm' }, S.m.type === 'manual' ? 'nyert játszma' : winsText(S.m.games[t])))));
const btn = (label, onclick, cls = '', extra = {}) => h('button', { class: 'btn ' + cls, type: 'button', onclick, ...extra }, label);

// ---------- home and joining
const ERR = {
  noroom: 'Nincs ilyen játék. Ellenőrizd a kódot, vagy kérd meg a játékmestert, hogy nyissa meg újra a telefonján.',
  nothost: 'Ezt a játékot egy másik telefon vezeti.',
  full: 'Most túl sok játék fut. Próbáld újra később.',
  joinfail: 'Nem sikerült csatlakozni. Írj be egy nevet, és válassz csapatot.',
};
function homeView() {
  return h('main', { class: 'page' },
    h('div', { class: 'home-duck' }, duck()),
    h('h1', {}, 'Kacsagomb'),
    h('p', {}, 'Nyomógomb és játékvezető kvízestékhez. A telefon eldönti, melyik csapat volt gyorsabb.'),
    error && h('p', { class: 'err', role: 'alert' }, ERR[error]),
    h('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); const c = e.target.elements.code.value.trim().toUpperCase(); if (/^[A-Z]{4}$/.test(c)) go('/' + c); } },
      h('label', { for: 'code' }, 'Csatlakozás kóddal'),
      h('div', { class: 'row' },
        h('input', { class: 'field code-in grow', id: 'code', name: 'code', maxlength: 4, pattern: '[A-Za-z]{4}', title: 'Négy betű', required: true, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false' }),
        h('button', { class: 'btn' }, 'Belépés'))),
    h('div', { class: 'stack' },
      h('p', {}, 'Te olvasod fel a kérdéseket?'),
      btn('Új játék indítása', () => tell({ t: 'create', settings: store.get('settings') }), 't0 fill big')));
}
function errorView() {
  return h('main', { class: 'page' }, h('div', { class: 'home-duck' }, duck()), h('p', { class: 'err', role: 'alert' }, ERR[error] || ERR.noroom), btn('Vissza a kezdőlapra', () => go('/')));
}
function joinView() {
  const join = (e) => {
    e.preventDefault();
    if (!draft.name.trim() || draft.team === null) { error = 'joinfail'; return render(); }
    store.set('name', draft.name.trim());
    joining = tell({ t: 'join', name: draft.name, team: draft.team });
    render();
  };
  return h('main', { class: 'page' },
    h('h1', {}, 'Kivel vagy?'),
    error && h('p', { class: 'err', role: 'alert' }, ERR[error]),
    h('form', { class: 'stack', onsubmit: join },
      h('label', { for: 'name' }, 'Neved'),
      h('input', { class: 'field', id: 'name', value: draft.name, maxlength: 20, autocomplete: 'given-name', oninput: (e) => { draft.name = e.target.value; } }),
      h('div', { class: 'stack', role: 'radiogroup', 'aria-label': 'Csapat' }, [0, 1].map((t) =>
        h('button', { type: 'button', role: 'radio', 'aria-checked': String(draft.team === t), class: `btn big t${t} fill`, style: draft.team === t ? 'outline:5px solid #fff' : draft.team !== null ? 'opacity:.55' : '',
          onclick: () => { draft.team = t; error = null; render(); } }, tn(t)))),
      h('button', { class: 'btn big', disabled: joining }, 'Csatlakozom')),
    h('a', { class: 'link', href: `/${code}/kijelzo` }, 'Ez a közös kijelző (tévé vagy laptop)'));
}

// ---------- player
function panel(cls, title, note, extra) {
  return h('div', { class: 'buzz ' + cls }, duck(), h('div', { class: 'stack', 'aria-live': 'polite' }, h('strong', {}, title), note && h('p', {}, note), extra));
}
let early = 0;
function press(e) {
  e.preventDefault();
  const b = S.m.buzz;
  if (sent || (b.status !== 'open' && b.status !== 'judging') || performance.now() < early) return;
  // the browser's own timestamp of the touch; ignore it if it uses another clock
  const lag = performance.now() - e.timeStamp;
  const at = serverNow() - (lag >= 0 && lag < 200 ? lag : 0);
  sent = tell({ t: 'buzz', at });
  if (sent) { navigator.vibrate?.(60); render(); }
}
function playerView() {
  const { m } = S, b = m.buzz, mine = you.team;
  let body;
  if (m.phase === 'lobby') {
    body = panel(`t${mine} fill`, `Szia, ${you.name}!`, `A csapatod: ${tn(mine)}. Mindjárt kezdünk.`,
      btn(`Átülök ide: ${tn(1 - mine)}`, () => tell({ t: 'team', team: 1 - mine })));
  } else if (m.phase === 'draw') {
    body = panel(`t${m.starter !== null && m.type === 'theme' ? m.starter : mine} closed`, gameLabel(),
      m.type === 'theme' ? [starterText(), m.topic && `. Első téma: ${m.topic}`] : topicsText() || 'Aki előbb nyom, az válaszol.');
  } else if (m.phase === 'manual') {
    body = panel(`t${m.starter ?? mine} closed`, 'Most a táblán játszotok', starterText(), counter());
  } else if (m.phase === 'theme') {
    const now = m.steal ? 1 - m.turn : m.turn;
    body = panel(`t${now} fill`, now === mine ? (m.steal ? 'Rabolhattok!' : 'Ti válaszoltok') : `Válaszol: ${tn(now)}`, m.topic && `Téma: ${m.topic}`, counter());
  } else if (m.phase === 'pick') {
    body = m.picker === mine
      ? h('div', { class: 'page' }, h('h2', {}, 'Ti választotok témát az ellenfélnek'), m.offered.map((t) => btn(t, () => tell({ t: 'pick', topic: t }), 'big')))
      : panel(`t${m.picker} closed`, 'Az ellenfél témát választ nektek');
  } else if (m.phase === 'lightning') {
    if (b.status === 'answer') {
      const me = b.team === mine;
      body = panel(`t${b.team} fill`, me ? (b.player === you.name ? 'Te voltál az első!' : `${b.player} nyomott, ti válaszoltok`) : `Gyorsabb volt: ${tn(b.team)}`, !me && b.margin !== null ? `${b.margin} ezredmásodperccel` : null, counter());
    } else if (b.status === 'tie') body = panel(`t${mine} closed`, 'Döntetlen!', 'Túl szoros volt. Jön egy új kérdés.');
    else if (b.status === 'missed') body = panel(`t${mine} closed`, 'Rossz válasz', b.team === mine ? 'Az ellenfél még próbálkozhat.' : 'Lehet, hogy ti jöttök. Figyelj!');
    else {
      const open = (b.status === 'open' || b.status === 'judging') && (b.only === null || b.only === mine);
      const live = open && !sent;
      body = h('button', { type: 'button', id: 'buzzer', class: `buzz t${mine} ${live ? 'open' : 'closed'} ${sent ? 'sent' : ''}`,
        // hammering a closed buzzer blocks it briefly, so guessing the opening moment doesn't pay
        onpointerdown: (e) => { if (S.m.buzz.status === 'closed') { early = performance.now() + 500; e.preventDefault(); } else press(e); },
        onkeydown: (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) press(e); }, oncontextmenu: (e) => e.preventDefault() },
      duck(), h('strong', {}, sent ? 'Megnyomtad' : live ? 'Nyomd!' : b.status === 'closed' ? 'Várj a kérdésre' : 'Most az ellenfél jön'), topicsText() && h('p', {}, topicsText()));
    }
  } else {
    body = panel(`t${m.winner} fill`, m.phase === 'matchEnd' ? `A mérkőzés győztese: ${tn(m.winner)}` : `A játszma győztese: ${tn(m.winner)}`, `Játszmák: ${m.games[0]}–${m.games[1]}`);
  }
  return [m.phase !== 'lobby' && scoreStrip(), body];
}

// ---------- game master
const MODES = [
  ['board', 'Témakör a táblán, villámkör itt', 'A témakörös játszmákat kártyákkal játsszátok, itt csak a győztest jelölöd. A 3., 5. (7., 9.) játszma villámkör.'],
  ['lightning', 'Csak villámkörök', 'Minden játszma villámkör, telefonos gombokkal.'],
  ['app', 'Minden az alkalmazásban', 'A témakörös játszmák pontjait és témáit is itt vezeted.'],
];
let newTopic = '';
const setTo = (settings) => host('settings', { settings });
function choice(label, key, options) {
  return h('div', { class: 'choice', role: 'radiogroup', 'aria-label': label }, h('span', { class: 'lbl' }, label), h('div', { class: 'opts' }, options.map(([v, name]) =>
    h('button', { type: 'button', role: 'radio', 'aria-checked': String(S.settings[key] === v), onclick: () => setTo({ [key]: v }) }, name))));
}
function topicPicker() {
  const list = S.settings.topics;
  const save = (topics) => setTo({ topics });
  const add = (e) => {
    e.preventDefault();
    if (!newTopic.trim()) return;
    save([...list, { name: newTopic.trim(), on: true }]);
    newTopic = '';
    document.getElementById('newtopic').value = '';
  };
  return h('div', { class: 'stack' }, h('span', { class: 'lbl' }, `Témák (${list.filter((t) => t.on).length} bekapcsolva)`),
    h('ul', { class: 'topics' }, list.map((t) => h('li', {},
      h('button', { type: 'button', 'aria-pressed': String(t.on), onclick: () => save(list.map((x) => (x === t ? { ...x, on: !x.on } : x))) }, t.name),
      t.custom && h('button', { type: 'button', 'aria-label': `${t.name} törlése`, onclick: () => save(list.filter((x) => x !== t)) }, '✕')))),
    h('form', { class: 'row', onsubmit: add },
      h('input', { class: 'field grow', type: 'text', id: 'newtopic', 'aria-label': 'Saját téma', placeholder: 'Saját téma', maxlength: 30, value: newTopic, oninput: (e) => { newTopic = e.target.value; } }),
      h('button', { class: 'btn' }, 'Hozzáadás')));
}
function hostLobby() {
  const s = S.settings;
  // fine steps below ten, fives above, so 60 seconds is still a few taps away
  const next = (v, dir, coarse) => (!coarse ? v + dir : dir > 0 ? (v < 10 ? v + 1 : v + 5) : v <= 10 ? v - 1 : v - 5);
  const step = (label, key, { coarse = false, by = 1, show = (v) => v } = {}) => h('div', { class: 'set' }, h('span', {}, label), h('div', { class: 'step' },
    h('button', { type: 'button', 'aria-label': `${label}: kevesebb`, onclick: () => setTo({ [key]: next(s[key], -by, coarse) }) }, '−'),
    h('b', {}, show(s[key])),
    h('button', { type: 'button', 'aria-label': `${label}: több`, onclick: () => setTo({ [key]: next(s[key], by, coarse) }) }, '+')));
  const count = [0, 1].map((t) => S.players.filter((p) => p.team === t).length);
  return h('main', { class: 'page' },
    h('div', { class: 'invite' }, h('img', { src: `/qr/${code}.svg`, alt: 'QR-kód a csatlakozáshoz' }),
      h('div', {}, h('div', { class: 'code' }, code), h('p', {}, 'Olvassák be a játékosok, vagy írják be a kódot itt: ', h('b', {}, location.host)))),
    [0, 1].map((t) => h('section', { class: `team t${t}` },
      h('input', { class: 'field', id: 'tn' + t, 'aria-label': `${t + 1}. csapat neve`, value: tn(t), maxlength: 18, onchange: (e) => host('teamName', { team: t, name: e.target.value }) }),
      count[t] ? h('ul', { class: 'chips' }, S.players.filter((p) => p.team === t).map((p) => h('li', { class: 'chip' + (p.online ? '' : ' off') }, h('span', {}, p.name),
        h('button', { type: 'button', 'aria-label': `${p.name} átültetése`, title: 'Átültetés', onclick: () => host('swap', { id: p.id }) }, '⇅'),
        h('button', { type: 'button', 'aria-label': `${p.name} eltávolítása`, title: 'Eltávolítás', onclick: () => host('kick', { id: p.id }) }, '✕')))) : h('p', { style: 'margin-top:.5rem' }, 'Még nincs játékos'))),
    h('section', { class: 'modes', role: 'radiogroup', 'aria-label': 'Játékmód' }, h('h2', {}, 'Játékmód'), MODES.map(([v, name, about]) =>
      h('button', { type: 'button', role: 'radio', 'aria-checked': String(s.mode === v), onclick: () => setTo({ mode: v }) }, h('b', {}, name), h('span', {}, about)))),
    h('details', { id: 'topics' }, h('summary', {}, 'Témák'),
      choice(s.mode === 'app' ? 'Témák minden játszma előtt' : 'Témák minden villámkör előtt', 'topicMode', [['random', 'Sorsolás'], ['host', 'Játékmester választ'], ['off', 'Nincs téma']]),
      s.topicMode !== 'off' && step('Hány téma legyen', 'topicCount'),
      s.topicMode !== 'off' && topicPicker()),
    h('details', { id: 'rules' }, h('summary', {}, 'Szabályok'),
      step('Nyert játszma a győzelemhez', 'gamesToWin'),
      step('Pont a villámkör megnyeréséhez', 'lightningTarget'), step('Szükséges előny a villámkörben', 'winBy'),
      s.mode === 'app' && step('Pont a témakörös játszma megnyeréséhez', 'themeTarget'),
      step('Válaszidő', 'answerSec', { coarse: true, show: (v) => (v ? `${v} mp` : 'nincs') }),
      s.mode !== 'lightning' && choice('Kezdő csapat a témakörös játszmában', 'starterMode', [['host', 'Játékmester dönt'], ['random', 'Sorsolás, majd felváltva']]),
      step('Döntetlen, ha közelebb', 'tieMs', { by: 5, show: (v) => `${v} ms` }),
      h('label', { class: 'set' }, h('span', {}, 'Rossz villámválasz: −1 pont'), h('input', { type: 'checkbox', id: 'pen', checked: s.penalty, style: 'width:1.8rem;height:1.8rem', onchange: (e) => host('settings', { settings: { penalty: e.target.checked } }) }))),
    h('a', { class: 'link', href: `/${code}/kijelzo`, target: '_blank' }, 'Közös kijelző megnyitása'),
    h('div', { class: 'dock' }, !(count[0] && count[1]) && h('p', { class: 'muted' }, 'Mindkét csapatba kell legalább egy játékos.'),
      btn('Mérkőzés indítása', () => host('start'), 'big t0 fill', { disabled: !(count[0] && count[1]) })));
}
let confirmEnd = false;
function hostView() {
  const { m } = S, b = m.buzz;
  if (m.phase === 'lobby') return hostLobby();
  let team = null, title, note, extra = null, actions = [];
  const judge = () => h('div', { class: 'row' }, btn('Helyes', () => host('judge', { ok: true }), 'good big grow'), btn('Hibás', () => host('judge', { ok: false }), 'bad big grow'));
  const starterPick = () => h('div', { class: 'stack' }, h('p', {}, 'Melyik csapat kezd?'), h('div', { class: 'row' }, [0, 1].map((t) =>
    btn(tn(t), () => host('starter', { team: t }), `grow t${t} fill` + (m.starter === t ? ' chosen' : m.starter === null ? '' : ' dim'), { 'aria-pressed': String(m.starter === t) }))),
    btn('Sorsoljuk ki', () => host('starter'), 'quiet'));
  if (m.phase === 'manual') {
    title = gameLabel();
    team = m.starter;
    note = m.starter === null ? 'Jelöld ki, melyik csapat kezd.' : `${starterText()}. Játsszátok le kártyákkal, aztán jelöld a győztest.`;
    extra = counter();
    actions = [starterPick(), S.settings.answerSec > 0 && btn(`Óra indítása (${S.settings.answerSec} mp)`, () => host('timer'), 'quiet'),
      h('p', {}, 'Ki nyerte a játszmát?'), h('div', { class: 'row' }, [0, 1].map((t) => btn(`Nyert: ${tn(t)}`, () => host('manualWin', { team: t }), `big grow t${t} fill`)))];
  } else if (m.phase === 'draw') {
    const { topicMode, topicCount, topics, winBy } = S.settings, theme = m.type === 'theme';
    title = gameLabel();
    note = [theme ? `${starterText()}. ` : `${target()} pontig${winBy > 1 ? `, legalább ${winBy} pont előnnyel` : ''}. `, topicsText(), theme && m.offered.length > 1 && `. Az első: ${m.topic}`];
    const active = topics.filter((t) => t.on);
    const ready = !theme || (m.starter !== null && (topicMode !== 'host' || m.offered.length || !active.length));
    actions = [theme && starterPick(),
      topicMode === 'host' && active.length > 0 && h('div', { class: 'stack' }, h('p', {}, `Válassz témát (${m.offered.length}/${Math.min(topicCount, active.length)})`),
        h('ul', { class: 'topics' }, active.map((t) => h('li', {}, h('button', { type: 'button', 'aria-pressed': String(m.offered.includes(t.name)),
          disabled: !m.offered.includes(t.name) && m.offered.length >= topicCount, onclick: () => host('offer', { topic: t.name }) }, t.name + (m.usedTopics.includes(t.name) ? ' (volt már)' : '')))))),
      btn('Kezdjük', () => host('begin'), 'big', { disabled: !ready }),
      topicMode === 'random' && m.offered.length > 0 && btn('Új témák sorsolása', () => host('redraw'), 'quiet')];
  } else if (m.phase === 'theme') {
    team = m.steal ? 1 - m.turn : m.turn;
    title = m.steal ? `Rabolhat: ${tn(team)}` : `Válaszol: ${tn(team)}`;
    note = m.topic ? `Téma: ${m.topic}` : '';
    extra = counter();
    actions = [!S.timer && S.settings.answerSec > 0 && btn(m.steal ? 'Óra indítása' : 'Felolvastam, indul az óra', () => host('timer'), 'quiet'), judge()];
  } else if (m.phase === 'pick') {
    team = m.picker;
    title = `Témát választ: ${tn(m.picker)}`;
    note = `A kérdéseket kapja: ${tn(m.turn)}. A választó csapat a telefonján is dönthet.`;
    actions = m.offered.map((t) => btn(t, () => host('pick', { topic: t }), 'big'));
  } else if (m.phase === 'lightning') {
    if (b.status === 'closed') {
      title = 'Olvasd fel a kérdést';
      note = [topicsText() && `${topicsText()}. `, 'Nyisd meg a gombokat, amikor már lehet nyomni.'];
      actions = [btn('Gombok megnyitása', () => host('open'), 'big')];
    } else if (b.status === 'open' || b.status === 'judging') {
      title = b.only === null ? 'Nyomhatnak' : `Nyomhat: ${tn(b.only)}`;
      note = 'Várjuk az első gombnyomást.';
      actions = [btn('Senki sem tudja, új kérdés', () => host('close'), 'quiet big')];
    } else if (b.status === 'answer') {
      team = b.team;
      title = `${b.player} nyomott először`;
      note = tn(b.team) + (b.margin !== null ? `, ${b.margin} ezredmásodperc előnnyel` : '');
      extra = counter();
      actions = [judge()];
    } else if (b.status === 'tie') {
      title = 'Döntetlen';
      note = `Csak ${b.margin} ezredmásodperc volt köztük. Olvass fel új kérdést.`;
      actions = [btn('Gombok megnyitása', () => host('open'), 'big')];
    } else {
      title = `Hibázott: ${tn(b.team)}`;
      note = 'Megpróbálhatja a másik csapat is?';
      actions = [btn(`Nyomhat: ${tn(1 - b.team)}`, () => host('open', { rebound: true }), `big t${1 - b.team} fill`), btn('Új kérdés', () => host('close'), 'quiet')];
    }
  } else {
    team = m.winner;
    title = m.phase === 'matchEnd' ? `A mérkőzés győztese: ${tn(team)}` : `A játszma győztese: ${tn(team)}`;
    note = `Játszmák: ${m.games[0]}–${m.games[1]}`;
    actions = [m.phase === 'gameEnd' ? btn('Következő játszma', () => host('next'), 'big') : btn('Új mérkőzés', () => host('newMatch'), 'big')];
  }
  const live = ['theme', 'pick', 'lightning'].includes(m.phase);
  const off = S.players.filter((p) => !p.online);
  return [scoreStrip(), h('main', { class: 'page' },
    h('section', { class: 'now' + (team === null ? '' : ` t${team} fill`), 'aria-live': 'polite' }, h('h2', {}, title), h('p', {}, note), extra),
    h('div', { class: 'stack' }, actions),
    off.length > 0 && h('p', { class: 'muted' }, `Nincs kapcsolatban: ${off.map((p) => p.name).join(', ')}`),
    h('div', { class: 'dock' },
      live && h('div', { class: 'fix' }, [0, 1].map((t) => h('div', { class: `step t${t}` },
        h('button', { type: 'button', 'aria-label': `${tn(t)}: egy pont levonása`, onclick: () => host('adjust', { team: t, by: -1 }) }, '−'), h('span', {}, 'pont'),
        h('button', { type: 'button', 'aria-label': `${tn(t)}: egy pont hozzáadása`, onclick: () => host('adjust', { team: t, by: 1 }) }, '+')))),
      h('div', { class: 'row' }, btn('Visszavonás', () => host('undo'), 'quiet grow', { disabled: !S.canUndo || b.status === 'judging' }),
        m.phase !== 'matchEnd' && btn(confirmEnd ? 'Biztosan befejezed?' : 'Befejezés', () => {
          if (confirmEnd) { confirmEnd = false; host('newMatch'); return; }
          confirmEnd = true; render(); setTimeout(() => { confirmEnd = false; render(); }, 3000);
        }, 'quiet grow'))))];
}

// ---------- shared screen
let lanePos = [0, 0];
function lanes() {
  const { m } = S, n = Math.max(target(), ...m.score);
  const el = h('div', { class: 'lanes' }, [0, 1].map((t) => {
    const d = duck();
    d.style.left = lanePos[t] + '%';
    const to = (m.score[t] / n) * 100;
    requestAnimationFrame(() => { d.getBoundingClientRect(); d.style.left = to + '%'; });
    lanePos[t] = to;
    return h('div', { class: `lane t${t}` }, h('div', { class: 'nm' }, tn(t), h('small', {}, winsText(m.games[t]))),
      h('div', { class: 'pool' }, Array.from({ length: n }, (_, i) => h('i', { style: `left:${((i + 1) / n) * 100}%` })), d),
      h('div', { class: 'pt' }, m.score[t]));
  }));
  return el;
}
// During a board game the app doesn't know the points, only the games won.
function gamesRow() {
  return h('div', { class: 'lanes games' }, [0, 1].map((t) => h('div', { class: `lane t${t}` }, h('div', { class: 'nm' }, tn(t)),
    h('div', { class: 'wins', role: 'img', 'aria-label': winsText(S.m.games[t]) }, Array.from({ length: S.settings.gamesToWin }, (_, i) => duck(i < S.m.games[t] ? '' : 'ghost'))))));
}
function screenView() {
  const { m } = S, b = m.buzz;
  if (m.phase === 'lobby') {
    return h('main', { class: 'tv-lobby' }, h('img', { src: `/qr/${code}.svg`, alt: 'QR-kód a csatlakozáshoz' }),
      h('div', { class: 'stack' }, h('p', {}, 'Olvasd be a kódot, vagy nyisd meg: ', h('b', {}, location.host)), h('div', { class: 'code' }, code),
        [0, 1].map((t) => h('section', { class: `team t${t}` }, h('h2', {}, tn(t)), h('p', {}, S.players.filter((p) => p.team === t).map((p) => p.name).join(', ') || 'Még nincs játékos')))));
  }
  let team = null, title, note = null, extra = null;
  const topics = () => m.offered.length > 0 && h('ul', { class: 'tv-topics' }, m.offered.map((t) => h('li', { class: t === m.topic && m.phase !== 'pick' ? 'on' : '' }, t)));
  if (m.phase === 'draw') {
    title = m.type === 'theme' ? starterText() : 'Villámkérdések';
    note = m.type === 'theme' ? m.topic && `Az első téma: ${m.topic}` : 'Aki előbb nyom, az válaszol';
    extra = topics();
  } else if (m.phase === 'manual') {
    team = m.starter; title = starterText(); note = 'Témakörös játszma a táblán'; extra = counter();
  } else if (m.phase === 'theme') {
    team = m.steal ? 1 - m.turn : m.turn;
    title = m.steal ? `Rabolhat: ${tn(team)}` : `Válaszol: ${tn(team)}`; note = m.topic; extra = counter();
  } else if (m.phase === 'pick') {
    title = `Témát választ: ${tn(m.picker)}`; note = `A kérdéseket kapja: ${tn(m.turn)}`; extra = topics();
  } else if (m.phase === 'lightning') {
    if (b.status === 'answer') { team = b.team; title = b.player; note = tn(b.team) + (b.margin !== null ? `, ${b.margin} ezredmásodperccel gyorsabb` : ''); extra = counter(); }
    else if (b.status === 'tie') { title = 'Döntetlen!'; note = 'Jön egy új kérdés'; }
    else if (b.status === 'missed') title = 'Rossz válasz';
    else if (b.status === 'closed') { title = 'Figyelem, kérdés!'; extra = topics(); }
    else title = b.only === null ? 'Nyomjátok!' : `Nyomhat: ${tn(b.only)}`;
  } else {
    team = m.winner;
    title = m.phase === 'matchEnd' ? `A mérkőzés győztese: ${tn(team)}` : `A játszma győztese: ${tn(team)}`;
    note = `Játszmák: ${m.games[0]}–${m.games[1]}`;
  }
  return h('main', { class: 'tv' },
    h('div', { class: 'tv-top' }, h('span', {}, gameLabel()), h('span', {}, `${location.host}, kód: ${code}`)),
    h('div', { class: 'tv-mid' + (team === null ? '' : ` t${team} fill`) }, h('h1', {}, title), note && h('p', {}, note), extra), m.type === 'manual' ? gamesRow() : lanes());
}

// ---------- render. Keeps focus, typed text and open <details> across redraws.
function render() {
  let view;
  if (role === 'home') view = homeView();
  else if (error && error !== 'joinfail') view = errorView();
  else if (!S) view = h('main', { class: 'page' }, h('p', {}, 'Kapcsolódás…'));
  else if (role === 'host') view = hostView();
  else if (role === 'screen') view = screenView();
  else view = you && !needJoin ? playerView() : joinView();
  const a = document.activeElement, keep = a?.id && $app.contains(a) ? { id: a.id, value: a.value, sel: a.type === 'text' ? [a.selectionStart, a.selectionEnd] : null } : null;
  const open = [...$app.querySelectorAll('details[open]')].map((d) => d.id);
  $app.replaceChildren(...[view].flat().filter(Boolean));
  open.forEach((id) => { const d = document.getElementById(id); if (d) d.open = true; });
  const el = keep && document.getElementById(keep.id);
  if (el) { el.focus({ preventScroll: true }); if (keep.sel) { el.value = keep.value; el.setSelectionRange(...keep.sel); } }
}

render();
connect();
requestAnimationFrame(tick);
