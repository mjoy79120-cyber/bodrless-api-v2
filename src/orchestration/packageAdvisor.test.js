'use strict';
const assert = require('assert');
const A = require('./packageAdvisor');
let n = 0; const t = (name, fn) => { try { fn(); n++; console.log('ok  ', name); } catch (e) { console.error('FAIL', name, '\n    ', e.message); process.exitCode = 1; } };

const fl = (price, dep, arr, o = {}) => ({ summary: { totalPrice: price }, transport: { transportType: 'flight', airline: o.airline || 'AA', departureTime: dep, arrivalTime: arr, stops: o.stops ?? 0, duration: o.duration, via: o.via, isRefundable: o.refundable, canBook: o.canBook, canHold: o.canHold }, hotel: null });
const bus = (price, dep, arr, p = 'Modern Coast') => ({ summary: { totalPrice: price }, transport: { transportType: 'bus', provider: p, departureTime: dep, arrivalTime: arr }, hotel: null });
const train = (price, dep, canBook = false) => ({ summary: { totalPrice: price }, transport: { transportType: 'train', serviceName: 'SGR', departureTime: dep, arrivalTime: '15:00', canBook }, hotel: null });
const stay = (price, stars, name) => ({ summary: { totalPrice: price }, transport: null, hotel: { name, stars } });

const flights = () => [
  fl(52000, '06:30', '09:00'), fl(48000, '18:10', '20:40'), fl(45000, '19:30', '23:50', { stops: 1, via: ['Addis Ababa'], duration: 'PT9H20M' }),
  fl(61000, '17:45', '20:15'), fl(39000, '21:05', '23:30'), fl(43000, '13:00', '15:30'), fl(70000, '20:00', '22:30', { airline: 'KQ' }),
];

t('parse: evening + cheapest + direct', () => {
  const p = A.parsePreferences('I want an evening flight, find me the most affordable, no layovers');
  assert.strictEqual(p.timeWindow.label, 'evening'); assert.strictEqual(p.sort, 'cheapest'); assert.strictEqual(p.directOnly, true); assert.strictEqual(p.mode, 'flight');
});
t('parse: after 5pm / before 10am / budget / stars / refundable / mode', () => {
  assert.strictEqual(A.parsePreferences('leaving after 5pm').timeWindow.from, 1020);
  assert.strictEqual(A.parsePreferences('something before 10am').timeWindow.to, 600);
  assert.strictEqual(A.parsePreferences('under 50k please').maxPriceKES, 50000);
  assert.strictEqual(A.parsePreferences('under KES 80,000').maxPriceKES, 80000);
  assert.strictEqual(A.parsePreferences('under $500').maxPriceKES, undefined);
  assert.strictEqual(A.parsePreferences('a 4 star hotel').minStars, 4);
  assert.strictEqual(A.parsePreferences('refundable only').refundable, true);
  assert.strictEqual(A.parsePreferences('non refundable is fine').refundable, undefined);
  assert.strictEqual(A.parsePreferences('go by bus').mode, 'bus');
  assert.strictEqual(A.parsePreferences('take the SGR').mode, 'train');
});
t('parse: non-requests produce no preferences', () => {
  assert.deepStrictEqual(A.parsePreferences('yes please'), {});
  assert.deepStrictEqual(A.parsePreferences('2 adults'), {});
});
t('merge: new request overrides, rest persists, null clears', () => {
  let p = A.mergePrefs({}, A.parsePreferences('evening flight, cheapest'));
  p = A.mergePrefs(p, A.parsePreferences('actually make it morning'));
  assert.strictEqual(p.timeWindow.label, 'morning'); assert.strictEqual(p.sort, 'cheapest');
  p = A.mergePrefs(p, A.parsePreferences('any time works'));
  assert.strictEqual(p.timeWindow, undefined);
  p = A.mergePrefs({ directOnly: true }, A.parsePreferences('layovers are fine'));
  assert.strictEqual(p.directOnly, undefined);
});
t('default (no prefs) is cheapest first, max 4, no mutation', () => {
  const src = flights(); const snap = JSON.stringify(src);
  const r = A.selectPackages(src, {});
  assert.strictEqual(r.packages.length, 4);
  const prices = r.packages.map((p) => p.summary.totalPrice);
  assert.deepStrictEqual(prices, [...prices].sort((a, b) => a - b));
  assert.strictEqual(prices[0], 39000);
  assert.strictEqual(JSON.stringify(src), snap);
});
t('evening cheapest: returns only evening flights, cheapest first', () => {
  const r = A.selectPackages(flights(), A.parsePreferences('evening flight, cheapest'));
  assert.deepStrictEqual(r.packages.map((p) => p.summary.totalPrice), [39000, 45000, 48000, 61000]);
  assert.ok(r.packages.every((p) => p._advice.matchesRequest));
  assert.ok(/cheapest evening flights/.test(r.intro), r.intro);
});
t('layover is called out, with the connecting city', () => {
  const r = A.selectPackages(flights(), A.parsePreferences('evening flight, cheapest'));
  const withStop = r.packages.find((p) => p.transport.stops === 1);
  assert.ok(withStop._advice.notes.some((x) => /layover in Addis Ababa/.test(x)), JSON.stringify(withStop._advice));
  assert.ok(/layover/.test(r.intro));
  assert.ok(r.packages[0]._advice.labels.includes('Cheapest'));
});
t('direct only drops the layover flight and says nothing about layovers', () => {
  const r = A.selectPackages(flights(), A.parsePreferences('evening, direct'));
  assert.ok(r.packages.every((p) => p.transport.stops === 0));
  assert.ok(!/layover/.test(r.intro));
});
t('fewer matches than 4: fills with close matches and says so', () => {
  const r = A.selectPackages(flights(), A.parsePreferences('evening, direct, under 50k'));
  const exact = r.packages.filter((p) => p._advice.matchesRequest);
  assert.deepStrictEqual(exact.map((p) => p.summary.totalPrice), [39000, 48000]);
  assert.ok(r.packages.some((p) => p._advice.labels.includes('Close match')));
  assert.ok(/Only 2/.test(r.intro), r.intro);
});
t('nothing matches: shows closest and explains', () => {
  const r = A.selectPackages([fl(50000, '07:00', '09:00'), fl(55000, '08:00', '10:00')], A.parsePreferences('evening flight'));
  assert.strictEqual(r.packages.length, 2); assert.ok(r.relaxed);
  assert.ok(/couldn't find anything/.test(r.intro), r.intro);
  assert.ok(r.packages[0]._advice.notes.some((x) => /outside your evening window/.test(x)));
});
t('fastest uses duration; others note how much longer they take', () => {
  const pk = [fl(40000, '10:00', '13:00', { duration: 'PT3H' }), fl(30000, '10:00', '19:00', { duration: 'PT9H', stops: 1 })];
  const r = A.selectPackages(pk, { sort: 'fastest' });
  assert.strictEqual(r.packages[0].summary.totalPrice, 40000);
  assert.ok(r.packages[1]._advice.notes.some((x) => /6h longer/.test(x)));
});
t('keeps a direct option in view when all cheap picks have stops', () => {
  const pk = [1, 2, 3, 4].map((i) => fl(30000 + i, '10:00', '20:00', { stops: 1, duration: 'PT10H', airline: 'X' + i })).concat([fl(90000, '10:00', '12:00', { stops: 0, airline: 'D' })]);
  const r = A.selectPackages(pk, {});
  assert.ok(r.packages.some((p) => p.transport.stops === 0));
});
t('buses: evening buses, overnight note, mode filter', () => {
  const mixed = [bus(2500, '20:00', '06:00'), bus(1800, '08:00', '14:00'), bus(2200, '18:30', '04:30'), fl(40000, '19:00', '21:00')];
  const r = A.selectPackages(mixed, A.parsePreferences('evening bus'));
  assert.ok(r.packages.slice(0, 2).every((p) => p.transport.transportType === 'bus'));
  assert.strictEqual(r.packages[0].summary.totalPrice, 2200);
  assert.ok(/buses/.test(r.intro), r.intro);
});
t('booking-availability is never mentioned (suppliers are live)', () => {
  const r = A.selectPackages([train(1500, '08:00', false), fl(40000, '19:00', '21:00', { canBook: false, canHold: true })], {});
  assert.ok(r.packages.every((p) => !p._advice.notes.some((x) => /provider|held|booked/i.test(x))));
});
t('hotels: min stars, cheapest first, top rated label', () => {
  const hs = [stay(30000, 3, 'A'), stay(52000, 4, 'B'), stay(41000, 4, 'C'), stay(90000, 5, 'D')];
  const r = A.selectPackages(hs, A.parsePreferences('4 star or better, cheapest'));
  assert.deepStrictEqual(r.packages.slice(0, 3).map((p) => p.hotel.name), ['C', 'B', 'D']);
  assert.ok(r.packages[0]._advice.matchesRequest);
  assert.ok(/stays/.test(r.intro), r.intro);
});
t('budget filter', () => {
  const r = A.selectPackages(flights(), { maxPriceKES: 45000 });
  assert.ok(r.packages.filter((p) => p._advice.matchesRequest).every((p) => p.summary.totalPrice <= 45000));
});
t('duplicates are collapsed', () => {
  const r = A.selectPackages([fl(40000, '19:00', '21:00'), fl(40000, '19:00', '21:00'), fl(45000, '20:00', '22:00')], {});
  assert.strictEqual(r.packages.length, 2);
});
t('missing data never throws', () => {
  const r = A.selectPackages([{}, { summary: {} }, { transport: {} }, null].filter(Boolean), A.parsePreferences('evening direct cheapest 4 star'));
  assert.ok(Array.isArray(r.packages));
  assert.deepStrictEqual(A.selectPackages([], {}).packages, []);
});
t('duration parser', () => {
  assert.strictEqual(A.durationMin('PT9H20M'), 560); assert.strictEqual(A.durationMin('9h 20m'), 560); assert.strictEqual(A.durationMin(95), 95); assert.strictEqual(A.durationMin('x'), null);
});
t('keepOrder annotates without reordering', () => {
  const src = [fl(60000, '10:00', '12:00'), fl(30000, '11:00', '19:00', { stops: 1, via: ['Doha'], duration: 'PT8H' })];
  const r = A.selectPackages(src, {}, { keepOrder: true });
  assert.deepStrictEqual(r.packages.map((p) => p.summary.totalPrice), [60000, 30000]);
  assert.ok(r.packages[1]._advice.notes.some((x) => /Doha/.test(x)));
});
t('describeOptions gives plain-text lines', () => {
  const r = A.selectPackages(flights(), A.parsePreferences('evening, cheapest'));
  const txt = A.describeOptions(r.packages);
  assert.ok(/\*Option 1\* \(Cheapest/.test(txt) && /layover in Addis Ababa/.test(txt), txt);
});
console.log(`\n${n} passed`);
