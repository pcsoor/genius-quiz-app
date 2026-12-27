import test from 'node:test';
import assert from 'node:assert/strict';
import { Room, COLLECT_MS, TOPICS, cleanSettings } from '../game.js';

const inApp = (r) => { r.host('settings', { settings: { mode: 'app', starterMode: 'random' } }); return r; };
function lightning() {
  let t = 1000;
  const r = new Room('ABCD', () => {}, () => t);
  const a = r.addPlayer('Anna', 0), b = r.addPlayer('Bence', 1);
  r.host('start');
  r.setupGame(3);
  r.host('begin');
  return { r, a, b, tick: (ms) => { t += ms; } };
}
const settle = (r) => { clearTimeout(r.collect); r.decide(); };
const score = (r, team) => { r.host('open'); r.press([...r.players.values()][team], NaN); settle(r); r.host('judge', { ok: true }); };

test('the earlier touch wins even if its message arrives later', () => {
  const { r, a, b, tick } = lightning();
  r.host('open');
  tick(500);
  r.press(b, 1450);
  tick(100);
  r.press(a, 1400);
  settle(r);
  assert.equal(r.m.buzz.status, 'answer');
  assert.equal(r.m.buzz.player, 'Anna');
  assert.equal(r.m.buzz.margin, 50);
});
test('near-simultaneous touches are a tie; teammates are not', () => {
  const { r, a, b, tick } = lightning();
  const c = r.addPlayer('Csilla', 0);
  r.host('open'); tick(500);
  r.press(a, 1400); r.press(b, 1410); settle(r);
  assert.equal(r.m.buzz.status, 'tie');
  r.host('open'); tick(100);
  r.press(a, 1590); r.press(c, 1595); settle(r);
  assert.equal(r.m.buzz.team, 0);
});
test('closed buzzer ignores presses, and backdating is limited', () => {
  const { r, a, b, tick } = lightning();
  assert.equal(r.press(a, 1000), false);
  r.host('open'); tick(2000);
  r.press(a, 0);
  assert.equal(r.presses[0].at, 2600);
  settle(r);
});
test('lightning needs target and two point lead; wrong costs a point; rebound', () => {
  const { r, a, b } = lightning();
  for (let i = 0; i < 6; i++) { score(r, 0); score(r, 1); }
  score(r, 0);
  assert.deepEqual(r.m.score, [7, 6]);
  assert.equal(r.m.phase, 'lightning');
  r.host('open'); r.press(a, NaN); settle(r); r.host('judge', { ok: false });
  assert.deepEqual(r.m.score, [6, 6]);
  assert.equal(r.m.buzz.status, 'missed');
  r.host('open', { rebound: true });
  assert.equal(r.press(a, NaN), false);
  r.press(b, NaN); settle(r); r.host('judge', { ok: true });
  score(r, 1);
  assert.equal(r.m.phase, 'gameEnd');
  assert.deepEqual(r.m.games, [0, 1]);
  r.host('undo');
  assert.deepEqual([r.m.phase, r.m.games[1], r.m.score[1]], ['lightning', 0, 7]);
});
test('steal passes the turn and lets the losing team pick', () => {
  const r = inApp(new Room('ABCD'));
  r.host('start'); r.host('begin');
  const first = r.m.turn;
  r.host('judge', { ok: false });
  assert.equal(r.m.steal, true);
  r.host('judge', { ok: false });
  assert.deepEqual([r.m.steal, r.m.turn], [false, first]);
  r.host('judge', { ok: false }); r.host('judge', { ok: true });
  assert.deepEqual([r.m.phase, r.m.picker, r.m.turn, r.m.score[1 - first]], ['pick', first, 1 - first, 1]);
  assert.equal(r.pickTopic('Nincs ilyen'), false);
  assert.equal(r.pickTopic(r.m.offered[2]), true);
  assert.equal(r.m.phase, 'theme');
});
test('full five game match: topics rotate, starter alternates', () => {
  const r = inApp(new Room('ABCD'));
  const drawn = [];
  r.addPlayer('A', 0); r.addPlayer('B', 1);
  r.host('start');
  const starters = [];
  for (let g = 1; g <= 5; g++) {
    assert.equal(r.m.gameNo, g);
    assert.equal(r.m.type, g === 3 || g === 5 ? 'lightning' : 'theme');
    if (r.m.type === 'theme') starters.push(r.m.starter);
    drawn.push(...r.m.offered);
    r.host('begin');
    const w = g % 2;
    while (['theme', 'lightning'].includes(r.m.phase)) r.host('adjust', { team: w, by: 1 });
    r.host('next');
  }
  assert.equal(r.m.phase, 'matchEnd');
  assert.equal(r.m.winner, 1);
  assert.equal(drawn.length, 9);          // three topic games, none in lightning
  assert.equal(new Set(drawn).size, 9);
  assert.equal(starters[0], starters[2]);
  assert.notEqual(starters[0], starters[1]);
});
test('backup restores a match and rejects rubbish', () => {
  const r = inApp(new Room('ABCD'));
  const p = r.addPlayer('Zoé', 1);
  r.host('start'); r.host('begin'); r.host('judge', { ok: true });
  const q = Room.restore(JSON.parse(JSON.stringify(r.backup())));
  assert.deepEqual(q.m.score, r.m.score);
  assert.equal(q.m.topic, r.m.topic);
  assert.equal(q.findPlayer(p.token).name, 'Zoé');
  for (const bad of [null, 1, {}, { code: 'ABCD' }, { ...r.backup(), hostToken: {} }]) assert.equal(Room.restore(bad), null);
  const odd = Room.restore({ ...r.backup(), m: { phase: 'theme', score: 'x', offered: 5 }, players: [null, 3], settings: null, teamNames: null });
  assert.equal(odd.m.phase, 'manual');
  assert.deepEqual(odd.m.score, [0, 0]);
});
test('collection window is short', () => assert.ok(COLLECT_MS <= 400));

test('settings: defaults, limits and custom topics', () => {
  const s = cleanSettings();
  assert.deepEqual(s.topics.map((x) => x.name), TOPICS);
  assert.deepEqual([s.mode, s.topicMode, s.starterMode, s.answerSec, s.topicCount], ['board', 'random', 'host', 5, 3]);
  const c = cleanSettings({ mode: 'x', answerSec: 999, winBy: 0, topics: [{ name: 'Sport', on: false }, { name: ' Autók ', on: true }, { name: 'zene' }, null] });
  assert.deepEqual([c.mode, c.answerSec, c.winBy, c.topics.length], ['board', 60, 1, 11]);
  assert.equal(c.topics.find((x) => x.name === 'Sport').on, false);
  assert.deepEqual(c.topics[10], { name: 'Autók', on: true, custom: true });
});
test('board mode: manual topic games, lightning in the app, lightning has no topics', () => {
  const r = new Room('ABCD');
  r.host('start');
  assert.deepEqual([r.m.phase, r.m.starter, r.m.offered.length], ['manual', null, 0]);
  r.host('starter', { team: 1 });
  assert.equal(r.m.starter, 1);
  assert.equal(Room.restore(JSON.parse(JSON.stringify(r.backup()))).m.phase, 'manual');
  r.host('manualWin', { team: 0 }); r.host('undo');
  assert.deepEqual([r.m.phase, r.m.games[0], r.m.starter], ['manual', 0, 1]);
  r.host('manualWin', { team: 0 }); r.host('next'); r.host('manualWin', { team: 1 }); r.host('next');
  assert.deepEqual([r.m.phase, r.m.type, r.m.offered.length], ['lightning', 'lightning', 0]);
  // a match saved by an earlier version, waiting on the old lightning intro screen
  const old = r.backup();
  const q = Room.restore(JSON.parse(JSON.stringify({ ...old, m: { ...old.m, phase: 'draw', offered: ['Sport'] } })));
  assert.deepEqual([q.m.phase, q.m.offered.length], ['lightning', 0]);
});
test('game master chooses topics and starter; begin waits for both', () => {
  const r = new Room('ABCD');
  r.host('settings', { settings: { mode: 'app', topicMode: 'host', topicCount: 2, answerSec: 0 } });
  r.host('start'); r.host('begin');
  assert.equal(r.m.phase, 'draw');
  for (const topic of ['Sport', 'Zene', 'Bulvár', 'Nincs']) r.host('offer', { topic });
  assert.deepEqual(r.m.offered, ['Sport', 'Zene']);
  r.host('begin');
  assert.equal(r.m.phase, 'draw');
  r.host('starter', { team: 0 }); r.host('begin'); r.host('timer');
  assert.deepEqual([r.m.phase, r.m.turn, r.m.topic, r.timer], ['theme', 0, 'Sport', null]);
});
test('lightning-only mode with custom target and no lead rule', () => {
  const r = new Room('ABCD');
  r.addPlayer('A', 0); r.addPlayer('B', 1);
  r.host('settings', { settings: { mode: 'lightning', lightningTarget: 2, winBy: 1, gamesToWin: 5 } });
  r.host('start');
  for (let g = 1; g <= 9; g++) {
    assert.deepEqual([r.m.gameNo, r.m.type, r.m.offered.length], [g, 'lightning', 0]);
    r.host('begin'); score(r, g % 2); score(r, 1 - g % 2); score(r, g % 2);
    r.host('next');
  }
  assert.deepEqual([r.m.phase, r.m.games], ['matchEnd', [4, 5]]);
});
