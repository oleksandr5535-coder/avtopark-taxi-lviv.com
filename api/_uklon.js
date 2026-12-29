// Акаунти Uklon, з яких дашборд бере дані. Файл з «_» Vercel не рахує окремою функцією.
//   trad — традиційний парк: UKLON_CLIENT_ID, UKLON_CLIENT_SECRET, UKLON_FLEET_ID
//   rent — орендний парк:    UKLON_RENT_CLIENT_ID, UKLON_RENT_CLIENT_SECRET (UKLON_RENT_FLEET_ID — необовʼязково:
//          без нього номер парку знаходимо самі через /api/account/fleets)
// Поки ключів орендного немає — усе працює як з одним парком.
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
  const e = process.env, list = [{ park: 'trad', id: e.UKLON_CLIENT_ID, secret: e.UKLON_CLIENT_SECRET, fleetId: e.UKLON_FLEET_ID }];
  if (e.UKLON_RENT_CLIENT_ID || e.UKLON_RENT_CLIENT_SECRET) list.push({ park: 'rent', id: e.UKLON_RENT_CLIENT_ID, secret: e.UKLON_RENT_CLIENT_SECRET, fleetId: e.UKLON_RENT_FLEET_ID || '' });
  const one = list.filter(p => p.park === String(only || ''));
  return one.length ? one : (only === 'rent' ? [] : list);
}

export async function accountFleets(H) {
  const r = await fetch(BASE + '/api/account/fleets', { headers: H });
  const t = await r.text();
  if (!r.ok) throw new Error('Uklon, список парків: ' + r.status + ' ' + t.slice(0, 120));
  const j = JSON.parse(t);
  return (Array.isArray(j) ? j : (j.items || [])).map(f => ({ id: f.id, name: f.name, type: f.fleet_type, role: f.role }));
}

// Вхід в один парк -> { H, fleetId }
export async function openPark(p) {
  const n = p.park === 'rent' ? 'UKLON_RENT_' : 'UKLON_';
  if (!p.id || !p.secret) throw new Error('Немає ' + n + 'CLIENT_ID / ' + n + 'CLIENT_SECRET');
  if (p.park === 'trad' && !p.fleetId) throw new Error('Немає UKLON_FLEET_ID');
  const H = { 'Authorization': 'Bearer ' + (await auth(p.id, p.secret)), 'Accept': 'application/json' };
  let fleetId = p.fleetId;
  if (!fleetId) {
    // свій традиційний парк сюди не беремо, інакше цифри подвоїлись би
    const other = (await accountFleets(H)).filter(f => f.id && f.id !== process.env.UKLON_FLEET_ID);
    const rental = other.filter(f => f.type === 'Rental'), pick = rental.length ? rental : other;
    if (pick.length !== 1) throw new Error(pick.length ? 'Знайдено кілька парків: ' + pick.map(f => f.name + ' (' + f.id + ')').join(', ') + ' — вкажіть UKLON_RENT_FLEET_ID' : 'За цими ключами немає окремого орендного парку');
    fleetId = pick[0].id;
  }
  if (p.park === 'rent' && fleetId === process.env.UKLON_FLEET_ID) throw new Error('UKLON_RENT_FLEET_ID збігається з традиційним парком');
  return { H, fleetId };
}

// Виконати fn для кожного парку. Один не відповів — другий усе одно працює; причина в parks.
export async function eachPark(only, fn) {
  const parks = {}, data = {};
  for (const p of uklonParks(only)) {
    try { const o = await openPark(p); data[p.park] = await fn(o, p.park); parks[p.park] = { ok: true }; }
    catch (e) { parks[p.park] = { ok: false, error: e.message }; }
  }
  if (!Object.values(parks).some(x => x.ok)) throw new Error(Object.values(parks).map(x => x.error).join('; ') || 'Немає ключів орендного парку Uklon');
  return { parks, data };
}
