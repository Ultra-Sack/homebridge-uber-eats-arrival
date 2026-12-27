'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fetchOrders, arrivalReason, AuthError, DEFAULT_PHRASES } = require('../src/uber');

const options = { radiusMetres: 200, phrases: DEFAULT_PHRASES };
const order = (progress, courierLat, text = 'Heading your way') => ({
  uuid: 'abc',
  feedCards: [{ status: { currentProgress: progress, titleSummary: { summary: { text } } } }],
  backgroundFeedCards: [{ mapEntity: [
    { type: 'EATER', latitude: 52.586, longitude: -1.982 },
    { type: 'COURIER', latitude: courierLat, longitude: -1.982 },
  ] }],
});
const reply = (orders, status = 200, headers = {}) => async () => new Response(
  JSON.stringify({ data: { orders } }), { status, headers });
const get = async (raw) => (await fetchOrders({}, 'Europe/London', reply([raw])))[0];

test('distance triggers only once the courier is on the way', async () => {
  assert.ok(arrivalReason(await get(order(3, 52.5869)), options));
  assert.strictEqual(arrivalReason(await get(order(1, 52.5869)), options), null);
  assert.strictEqual(arrivalReason(await get(order(3, 52.60)), options), null);
});

test('status wording triggers; an ETA alone does not', async () => {
  assert.ok(arrivalReason(await get(order(3, 52.60, 'Your courier is almost there')), options));
  assert.strictEqual(arrivalReason(await get(order(3, 52.60, 'Arriving at 8:30')), options), null);
});

test('expired session and rotated cookies', async () => {
  await assert.rejects(fetchOrders({}, 'x', reply([], 401)), AuthError);
  const cookies = { sid: 'old' };
  await fetchOrders(cookies, 'x', reply([], 200, { 'set-cookie': 'sid=new; Path=/' }));
  assert.strictEqual(cookies.sid, 'new');
});

test('switch turns on once per order, then off', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const values = [];
  const characteristic = { onGet() { return this; }, onSet() { return this; } };
  const service = { updateCharacteristic: (_, v) => values.push(v), getCharacteristic: () => characteristic };
  const handlers = {};
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ue-'));
  const api = {
    on: (e, f) => { handlers[e] = f; },
    hap: { Service: { Switch: 'S' }, Characteristic: { On: 'On' }, uuid: { generate: () => 'u' } },
    platformAccessory: class { constructor() { this.context = {}; } getService() { return service; } },
    registerPlatformAccessories() {}, updatePlatformAccessories() {},
    user: { storagePath: () => dir },
  };
  const { Platform } = require('../src');
  const log = { info() {}, warn() {}, error() {} };
  const plugin = new Platform(log, { sid: 'a', sessionId: 'b' }, api, reply([order(3, 52.5869)]));
  handlers.didFinishLaunching();
  await new Promise(setImmediate); await new Promise(setImmediate);
  assert.deepStrictEqual(values, [false, true]);
  plugin.handle([await get(order(3, 52.5869))]);
  t.mock.timers.tick(60000);
  assert.deepStrictEqual(values, [false, true, false]);
  handlers.shutdown();
});
