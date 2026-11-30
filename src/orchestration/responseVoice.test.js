'use strict';
const assert = require('assert');
const V = require('./responseVoice');
const A = require('./packageAdvisor');
let n = 0; const t = (name, fn) => { try { fn(); n++; console.log('ok  ', name); } catch (e) { console.error('FAIL', name, '\n    ', e.message); process.exitCode = 1; } };
const BANNED = /leave it with me|i want to get this right|taken care of the planning|lovely choice|let'?s get you to/i;

t('destination question echoes what the user already asked for', () => {
  const q = V.rephraseQuestion('I want to get this right — where would you like to travel to?', { type: 'destination', prompt: 'I want an evening flight, find me the most affordable', history: [], seed: 's1' });
  assert.ok(/cheapest evening flights/.test(q), q); assert.ok(!BANNED.test(q), q);
});
t('destination question without a specific ask is short and plain', () => {
  const q = V.rephraseQuestion('Which city or country would you like to travel to?', { type: 'destination', prompt: 'hi', history: [], seed: 's2' });
  assert.ok(/where/i.test(q) && q.length < 60, q);
});
t('origin question names the destination', () => {
  const q = V.rephraseQuestion('x', { type: 'single_origin', dest: 'cape town', history: [], seed: 'a' });
  assert.ok(/Cape Town/.test(q), q);
  assert.ok(!/Cape Town/.test(V.rephraseQuestion('x', { type: 'overall_origin', history: [], seed: 'a' })));
});
t('date question: normal vs retry', () => {
  assert.ok(/Mombasa/.test(V.rephraseQuestion('When are you looking to travel to Mombasa?', { type: 'departure_date', dest: 'mombasa', history: [], seed: 'x' })));
  const r = V.rephraseQuestion("I didn't quite catch that — what date are you thinking?", { type: 'departure_date', dest: 'mombasa', history: [], seed: 'x' });
  assert.ok(/couldn't read|didn't get/.test(r), r);
});
t('unknown question types pass through untouched', () => {
  assert.strictEqual(V.rephraseQuestion('Which Nairobi stay do you mean?', { type: 'edit_choice' }), 'Which Nairobi stay do you mean?');
  assert.strictEqual(V.rephraseQuestion('Hello?', {}), 'Hello?');
});
t('never repeats the same opener in consecutive replies (20 turns)', () => {
  let history = []; let prev = null;
  for (let i = 0; i < 20; i++) {
    const q = V.resultsIntro({ dest: 'Mombasa', count: 4, dateLabel: ' — 12 Aug', history, seed: 'conv1' });
    assert.notStrictEqual(q.slice(0, 14), prev, `repeat at turn ${i}: ${q}`);
    prev = q.slice(0, 14); history = [...history, { role: 'user', content: 'x' }, { role: 'assistant', content: q }];
  }
});
t('same state gives the same wording (stable, testable)', () => {
  const a = V.resultsIntro({ dest: 'Mombasa', count: 3, history: [], seed: 'z' }); const b = V.resultsIntro({ dest: 'Mombasa', count: 3, history: [], seed: 'z' });
  assert.strictEqual(a, b);
});
t('results intro with preferences: one sentence set, destination and date included, no stacking', () => {
  const prefs = A.parsePreferences('evening flight, cheapest');
  const pk = [1, 2, 3, 4].map((i) => ({ summary: { totalPrice: 30000 + i }, transport: { transportType: 'flight', airline: 'A' + i, departureTime: '19:0' + i, arrivalTime: '21:00', stops: i === 2 ? 1 : 0 }, hotel: null }));
  const adv = A.selectPackages(pk, prefs);
  const s = V.resultsIntro({ dest: 'Cape Town', count: 4, dateLabel: ' — 15 Dec', adv, history: [], seed: 'q' });
  assert.ok(/^Here are the 4 cheapest evening flights to Cape Town — 15 Dec\./.test(s), s);
  assert.ok(/layover/.test(s), s); assert.strictEqual((s.match(/Here are/g) || []).length, 1); assert.ok(!BANNED.test(s));
});
t('results intro handles singular and plural', () => {
  assert.ok(/1 option(?!s)/.test(V.resultsIntro({ dest: 'Kisumu', count: 1, history: [], seed: 'a' })));
  assert.ok(/3 options/.test(V.resultsIntro({ dest: 'Kisumu', count: 3, history: [], seed: 'a' })));
});
t('trip intro has no boilerplate and rotates', () => {
  const seen = new Set(); let history = [];
  for (let i = 0; i < 6; i++) { const s = V.tripIntro({ history, seed: 'c' }); assert.ok(!BANNED.test(s), s); seen.add(s); history = [...history, { role: 'assistant', content: s }]; }
  assert.ok(seen.size >= 2);
});
t('describeAsk', () => {
  assert.strictEqual(V.describeAsk({}), null);
  assert.strictEqual(V.describeAsk({ sort: 'cheapest', mode: 'bus', timeWindow: { label: 'evening' } }), 'the cheapest evening buses');
  assert.strictEqual(V.describeAsk({ directOnly: true, mode: 'flight' }), 'direct flights');
});
console.log(`\n${n} passed`);
