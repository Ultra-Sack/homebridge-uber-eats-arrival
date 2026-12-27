'use strict';

const URL = 'https://www.ubereats.com/api/getActiveOrdersV1?localeCode=gb';
const COOKIE_NAMES = ['sid', 'uev2.id.session'];
const DEFAULT_PHRASES = [
  'arriving now', 'almost there', 'almost here', 'nearly there', 'nearly here',
  'nearby', 'is outside', 'at your door', 'has arrived',
];
// Progress below this is never treated as "arriving", so a courier waiting at a
// restaurant near your home does not trip the distance trigger.
const MIN_PROGRESS_FOR_DISTANCE = 3;

class AuthError extends Error {}

const list = (v) => (Array.isArray(v) ? v : []);
const obj = (v) => (v && typeof v === 'object' ? v : {});

function point(raw) {
  const v = obj(raw);
  const lat = Number(v.latitude ?? v.lat);
  const lon = Number(v.longitude ?? v.lon ?? v.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) return null;
  return { lat, lon };
}

function metres(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2
    + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

function parseOrder(order) {
  const status = obj(list(order.feedCards).map(obj).find((c) => c.status)?.status);
  const timeline = status.timelineSummary;
  const text = [status.titleSummary?.summary?.text, typeof timeline === 'string' ? timeline : timeline?.text]
    .filter(Boolean).join(' | ');

  let home = null;
  let courier = null;
  for (const card of list(order.backgroundFeedCards)) {
    for (const entity of list(obj(card).mapEntity).map(obj)) {
      if (entity.type === 'EATER') home = point(entity) || point(entity.location) || home;
      if (entity.type === 'COURIER') {
        const path = list(entity.pathPoints).map(obj)
          .sort((a, b) => Number(a.epoch ?? a.timestamp ?? 0) - Number(b.epoch ?? b.timestamp ?? 0));
        courier = point(path[path.length - 1]) || point(entity) || point(entity.location) || courier;
      }
    }
  }

  return {
    id: String(order.uuid || ''),
    progress: Number.isInteger(status.currentProgress) ? status.currentProgress : null,
    text,
    distance: home && courier ? Math.round(metres(home, courier)) : null,
  };
}

/** Returns why this order counts as arriving, or null. */
function arrivalReason(order, { radiusMetres, phrases }) {
  const text = order.text.toLowerCase();
  const phrase = phrases.find((p) => text.includes(p.toLowerCase()));
  if (phrase) return `status says "${phrase}"`;
  if (radiusMetres > 0 && order.distance !== null && order.distance <= radiusMetres
      && order.progress >= MIN_PROGRESS_FOR_DISTANCE) {
    return `courier is ${order.distance} m away`;
  }
  return null;
}

/** Fetches active orders. `cookies` is updated in place when Uber rotates them. */
async function fetchOrders(cookies, timezone, fetchImpl = fetch) {
  const response = await fetchImpl(URL, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(20000),
    headers: {
      'content-type': 'application/json',
      'x-csrf-token': 'x',
      origin: 'https://www.ubereats.com',
      referer: 'https://www.ubereats.com/',
      cookie: COOKIE_NAMES.map((n) => `${n}=${cookies[n]}`).join('; '),
    },
    body: JSON.stringify({ orderUuid: null, timezone, showAppUpsellIllustration: true }),
  });

  if (response.headers.get('cf-mitigated') === 'challenge') {
    throw new Error('Uber\'s bot protection blocked the request');
  }
  if (response.status === 401 || response.status === 403) throw new AuthError(`HTTP ${response.status}`);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  for (const header of response.headers.getSetCookie?.() ?? []) {
    const [pair] = header.split(';');
    const at = pair.indexOf('=');
    const name = pair.slice(0, at).trim();
    const value = pair.slice(at + 1).trim();
    if (COOKIE_NAMES.includes(name) && value && value !== '""') cookies[name] = value;
  }

  const body = obj(await response.json());
  const data = obj(body.data);
  if (data.isLoggedIn === false || data.message === 'NO_USER_UUID'
      || ['UNAUTHORIZED', 'SESSION_EXPIRED', 'INVALID_TOKEN'].includes(body.error?.code)) {
    throw new AuthError('session rejected');
  }
  if (!Array.isArray(data.orders)) throw new Error('unexpected response shape');
  return data.orders.filter((o) => o && typeof o === 'object').map(parseOrder);
}

module.exports = { fetchOrders, parseOrder, arrivalReason, metres, AuthError, DEFAULT_PHRASES };
