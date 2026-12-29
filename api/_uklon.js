// Акаунти Uklon, з яких дашборд бере дані. Файл з «_» Vercel не рахує окремою функцією.
//   trad — традиційний парк: UKLON_CLIENT_ID, UKLON_CLIENT_SECRET, UKLON_FLEET_ID
//   rent — орендний парк: беремо ТИМ САМИМ ключем — акаунт бачить обидва парки (/api/account/fleets, тип Rental).
//          Окремі UKLON_RENT_CLIENT_ID / UKLON_RENT_CLIENT_SECRET потрібні лише тоді, коли основний ключ
//          орендного парку не бачить. UKLON_RENT_FLEET_ID — необовʼязково, якщо орендних парків кілька.
// Якщо орендного парку немає зовсім — усе працює як з одним парком.
export const BASE = 'https://fleets-public-api.uklon.com.ua';

export async function auth(id, secret) {
  const r = await fetch(BASE + '/api/auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret }).toString(),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error('Токен Uklon не отримано: ' + JSON.stringify(j).slice(0, 150));
  return j.access_token;
}

export function uklonParks(only) {
  const e = process.env, main = { id: e.UKLON_CLIENT_ID, secret: e.UKLON_CLIENT_SECRET };
  const list = [{ park: 'trad', ...main, fleetId: e.UKLON_FLEET_ID },
    { park: 'rent', main, id: e.UKLON_RENT_CLIENT_ID, secret: e.UKLON_RENT_CLIENT_SECRET, fleetId: e.UKLON_RENT_FLEET_ID || '' }];
  const one = list.filter(p => p.park === String(only || ''));
  return one.length ? one : list;
}
const headers = async k => ({ 'Authorization': 'Bearer ' + (await auth(k.id, k.secret)), 'Accept': 'application/json' });

export async function accountFleets(H) {
  const r = await fetch(BASE + '/api/account/fleets', { headers: H });
  const t = await r.text();
  if (!r.ok) throw new Error('Uklon, список парків: ' + r.status + ' ' + t.slice(0, 120));
  const j = JSON.parse(t);
  return (Array.isArray(j) ? j : (j.items || [])).map(f => ({ id: f.id, name: f.name, type: f.fleet_type, role: f.role }));
}

// Вхід в один парк -> { H, fleetId }; null — орендного парку немає
export async function openPark(p) {
  if (p.park === 'trad') {
    if (!p.id || !p.secret) throw new Error('Немає UKLON_CLIENT_ID / UKLON_CLIENT_SECRET');
    if (!p.fleetId) throw new Error('Немає UKLON_FLEET_ID');
    return { H: await headers(p), fleetId: p.fleetId, via: 'main' };
  }
  // свій традиційний парк сюди не беремо, інакше цифри подвоїлись би
  const find = async H => (await accountFleets(H)).filter(f => f.id && f.id !== process.env.UKLON_FLEET_ID && f.type === 'Rental' && (!p.fleetId || f.id === p.fleetId));
  const pick = (list, H, via) => {
    if (list.length > 1) throw new Error('Знайдено кілька орендних парків: ' + list.map(f => f.name + ' (' + f.id + ')').join(', ') + ' — вкажіть UKLON_RENT_FLEET_ID');
    return { H, fleetId: list[0].id, via };
  };
  const H = await headers(p.main), list = await find(H);
  if (list.length) return pick(list, H, 'main');
  if (!p.id || !p.secret) return null;
  const H2 = await headers(p), list2 = await find(H2);
  if (!list2.length) throw new Error('За ключами UKLON_RENT_... немає орендного парку');
  return pick(list2, H2, 'rent');
}

// Виконати fn для кожного парку. Один не відповів — другий усе одно працює; причина в parks.
export async function eachPark(only, fn) {
  const parks = {}, data = {};
  for (const p of uklonParks(only)) {
    try { const o = await openPark(p); if (!o) continue; data[p.park] = await fn(o, p.park); parks[p.park] = { ok: true }; }
    catch (e) { parks[p.park] = { ok: false, error: e.message }; }
  }
  if (!Object.values(parks).some(x => x.ok)) throw new Error(Object.values(parks).map(x => x.error).join('; ') || 'Орендного парку Uklon немає');
  return { parks, data };
}
