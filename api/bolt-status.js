// /api/bolt-status.js — «хто зараз онлайн» по Bolt (окрема функція, не чіпає bolt.js)
//
// ДВИГУН: Bolt Fleet API v2 (v1 вимикають 31.01.2027)
//   getOnlineDrivers -> точний стан онлайн-водіїв (вільний / на замовленні / перерва) + авто + координати + замовлення
//   getDrivers       -> повний список водіїв (хто офлайн — з іменем і авто)
//
//   /api/bolt-status            -> JSON: лічильники + список авто зі статусом (формат як раніше)
//   /api/bolt-status?html=1     -> проста HTML-сторінка (глянути очима)
//   /api/bolt-status?brand=1    -> статуси брендування всіх авто (v2 getVehicles); + &html=1 — таблиця
//   /api/bolt-status?v1=1       -> ЗАПАСНИЙ ХІД: стара логіка на v1 state logs (до 31.01.2027)
//   /api/bolt-status?v1=1&hours=12 -> вікно пошуку станів для v1 (за замовч. 6 год)
//
// Змінні оточення: BOLT_V2_CLIENT_ID/BOLT_V2_CLIENT_SECRET (ключі v2 з кабінету);
// якщо їх нема — підхоплює старі BOLT_CLIENT_ID/BOLT_CLIENT_SECRET.

import { PARKS } from './_parks.js';
const COMPANY_ID = 25859;
const API = 'https://node.bolt.eu/fleet-integration-gateway/fleetIntegration/v1';
const API2 = 'https://node.bolt.eu/fleet-integration-gateway-v2/fleetIntegration/v2';
export const maxDuration = 60;

async function fetchT(url, opts, ms) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms || 12000);
  try { return await fetch(url, Object.assign({}, opts, { signal: ac.signal })); }
  finally { clearTimeout(t); }
}

async function getToken(v2) {
  const id = v2 ? (process.env.BOLT_V2_CLIENT_ID || process.env.BOLT_CLIENT_ID) : process.env.BOLT_CLIENT_ID;
  const secret = v2 ? (process.env.BOLT_V2_CLIENT_SECRET || process.env.BOLT_CLIENT_SECRET) : process.env.BOLT_CLIENT_SECRET;
  if (!id || !secret) throw new Error('Немає BOLT_CLIENT_ID або BOLT_CLIENT_SECRET');
  const body = new URLSearchParams({
    client_id: id, client_secret: secret,
    grant_type: 'client_credentials', scope: 'fleet-integration:api',
  });
  const r = await fetchT('https://oidc.bolt.eu/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body,
  }, 12000);
  const j = await r.json();
  if (!j.access_token) throw new Error('Токен не отримано: ' + JSON.stringify(j).slice(0, 200));
  return j.access_token;
}

async function post(base, token, method, bodyObj) {
  const r = await fetchT(base + '/' + method, {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(bodyObj),
  }, 15000);
  const txt = await r.text();
  try { return JSON.parse(txt); } catch (e) { throw new Error(method + ' не-JSON (' + r.status + '): ' + txt.slice(0, 160)); }
}

const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ===================== v2: статуси водіїв ===================== */

const STATE2 = {
  waiting:  { label: 'Вільний',       group: 'free',     dot: '🟢' },
  on_ride:  { label: 'На замовленні', group: 'on_order', dot: '🔵' },
  on_break: { label: 'Перерва',       group: 'break',    dot: '🟠' },
  offline:  { label: 'Офлайн',        group: 'offline',  dot: '⚪' },
};

function fullName(d) {
  if (!d) return '';
  const full = [d.first_name, d.last_name].filter(Boolean).join(' ');
  return full || d.display_name || '';
}

// v2 getDrivers: повний список водіїв (з пагінацією про запас)
async function allDrivers(token, company) {
  const out = []; const limit = 1000; let offset = 0;
  for (let guard = 0; guard < 5; guard++) {
    const j = await post(API2, token, 'getDrivers', { company_id: company, statuses: ['active'], offset, limit });
    const arr = (j && j.data && j.data.drivers) || [];
    if (j && j.code) throw new Error('Bolt ' + j.code + ' ' + (j.message || ''));
    out.push(...arr);
    if (arr.length < limit) break;
    offset += limit;
  }
  return out;
}

function orderFromStops(o) {
  if (!o || !Array.isArray(o.stops) || !o.stops.length) return null;
  let pickup = null, dest = null;
  for (const s of o.stops) {
    if (!pickup && s && s.type === 'pickup') pickup = s.address || '';
    if (s && (s.type === 'dropoff' || s.type === 'waypoint')) dest = s.address || dest;
  }
  if (pickup == null && dest == null) return null;
  return { pickup: pickup || '', dest: dest || '' };
}

async function buildV2() {
  const token = await getToken(true);
  const now = Math.floor(Date.now() / 1000);
  // обидва парки; якщо один не відповів — показуємо другий і пишемо причину в parks
  const parks = {}, online = [], roster = [];
  for (const p of PARKS) {
    try {
      const [onlineResp, list] = await Promise.all([
        post(API2, token, 'getOnlineDrivers', { company_id: p.id }),
        allDrivers(token, p.id),
      ]);
      if (onlineResp && onlineResp.code) throw new Error('Bolt ' + onlineResp.code + ' ' + (onlineResp.message || ''));
      const on = (onlineResp && onlineResp.data && onlineResp.data.drivers) || [];
      on.forEach(d => online.push(Object.assign({}, d, { _park: p.park })));
      list.forEach(d => roster.push(Object.assign({}, d, { _park: p.park })));
      parks[p.park] = { ok: true, online: on.length, drivers: list.length };
    } catch (e) { parks[p.park] = { ok: false, error: e.message }; }
  }
  if (!Object.values(parks).some(x => x.ok)) throw new Error(Object.values(parks).map(x => x.error).join('; '));

  const drivers = [];
  const seen = new Set();

  for (const d of online) {
    const code = (d.current_state && d.current_state.code) || 'waiting';
    const st = STATE2[code] || STATE2.waiting;
    let minsAgo = null;
    const ch = d.current_state && d.current_state.changed_at;
    if (ch) { const t = Date.parse(ch); if (!isNaN(t)) minsAgo = Math.max(0, Math.round((now - t / 1000) / 60)); }
    if (d.uuid) seen.add(d.uuid);
    drivers.push({
      park: d._park,
      car: (d.vehicle && d.vehicle.registration_number) || '—',
      driver: fullName(d),
      state: code, label: st.label, group: st.group, dot: st.dot,
      mins_ago: minsAgo,
      lat: d.current_location && d.current_location.lat,
      lng: d.current_location && d.current_location.lng,
      order: orderFromStops(d.current_order),
    });
  }

  // авто, які вже на лінії: офлайн-рядки по них не показуємо,
  // а кількох офлайн-водіїв одного авто зливаємо в один рядок
  const onlinePlates = new Set(drivers.map(d => String(d.car).toUpperCase()).filter(p => p && p !== '—'));
  const offByPlate = {};
  for (const d of roster) {
    if (d.is_online || (d.uuid && seen.has(d.uuid))) continue;
    const sel = d.vehicles && d.vehicles.selected;
    const car = (sel && sel.registration_number) || '—';
    const plate = String(car).toUpperCase();
    if (plate !== '—' && onlinePlates.has(plate)) continue;
    const name = fullName(d);
    const key = plate === '—' ? '—' + Object.keys(offByPlate).length : plate;
    if (offByPlate[key]) {
      if (offByPlate[key].park !== d._park) offByPlate[key].park = 'both';
      if (name && offByPlate[key].driver.indexOf(name) === -1) offByPlate[key].driver += ', ' + name;
    } else {
      const st = STATE2.offline;
      offByPlate[key] = {
        park: d._park, car, driver: name,
        state: 'offline', label: st.label, group: st.group, dot: st.dot,
        mins_ago: null, lat: null, lng: null, order: null,
      };
    }
  }
  drivers.push(...Object.values(offByPlate));

  // сортування: на замовленні -> вільні -> перерва -> офлайн; всередині — за номером авто
  const order = { on_order: 0, free: 1, break: 2, offline: 3 };
  drivers.sort((a, b) => (order[a.group] - order[b.group]) || String(a.car).localeCompare(String(b.car)));

  const counts = { free: 0, on_order: 0, break: 0, offline: 0, total: drivers.length };
  for (const d of drivers) counts[d.group] = (counts[d.group] || 0) + 1;
  counts.online = counts.free + counts.on_order + counts.break;

  return { ok: true, updated: new Date().toISOString(), source: 'v2', parks, counts, drivers };
}

function htmlV2(p) {
  const rows = p.drivers.map(d =>
    '<tr><td>' + d.dot + ' ' + esc(d.label) + '</td><td><b>' + esc(d.car) + '</b></td><td>' + esc(d.driver || '') + '</td><td class=r>'
    + (d.mins_ago == null ? '—' : (d.mins_ago + ' хв')) + '</td><td>'
    + (d.order ? esc(d.order.pickup || '') + ' → ' + esc(d.order.dest || '') : '') + '</td></tr>'
  ).join('');
  return '<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Bolt статус</title>'
    + '<style>body{font:14px/1.5 system-ui;margin:22px;color:#1a1c22}h2{margin:0 0 4px}'
    + '.sum{font-size:15px;margin:0 0 14px}table{border-collapse:collapse;width:100%;max-width:960px}'
    + 'td,th{padding:7px 10px;border-bottom:1px solid #eee;text-align:left}.r{text-align:right}'
    + 'thead th{border-bottom:2px solid #ccc;font-size:12px;color:#666}</style>'
    + '<h2>Bolt · статус водіїв <small style="color:#888;font-size:12px">(API v2)</small></h2>'
    + '<p class=sum>🟢 Вільних: <b>' + p.counts.free + '</b> · 🔵 На замовленні: <b>' + p.counts.on_order + '</b> · 🟠 Перерва: <b>' + (p.counts.break || 0) + '</b> · ⚪ Офлайн: <b>' + p.counts.offline + '</b> &nbsp; (усього ' + p.counts.total + ')</p>'
    + '<table><thead><tr><th>Статус</th><th>Авто</th><th>Водій</th><th class=r>У стані</th><th>Замовлення</th></tr></thead><tbody>' + rows + '</tbody></table>';
}

/* ===================== v2: брендування авто ===================== */

const BRAND = {
  verified:        { label: 'Підтверджене',   dot: '✅', rank: 3 },
  action_required: { label: 'ПОТРІБНА ДІЯ',   dot: '🔴', rank: 0 },
  processing:      { label: 'На перевірці',   dot: '🟡', rank: 1 },
  inactive:        { label: 'Закінчилось',    dot: '⚪', rank: 2 },
};

async function buildBrand() {
  const token = await getToken(true);
  const vehicles = []; const limit = 1000; let offset = 0;
  for (let guard = 0; guard < 5; guard++) {
    const j = await post(API2, token, 'getVehicles', { company_id: COMPANY_ID, statuses: ['active'], offset, limit });
    const arr = (j && j.data && j.data.vehicles) || [];
    vehicles.push(...arr);
    if (arr.length < limit) break;
    offset += limit;
  }
  const list = vehicles.map(v => {
    const b = v.branding || null;
    const info = b && BRAND[b.status];
    return {
      car: v.registration_number || '—',
      model: [v.make, v.model].filter(Boolean).join(' '),
      vehicle_status: v.status || '',
      branding: b ? b.status : null,
      label: b ? (info ? info.label : b.status) : 'Без брендування',
      dot: b ? (info ? info.dot : '•') : '—',
      verified_until: (b && b.verified_until) || null,
      rank: b ? (info ? info.rank : 1) : 4,
    };
  });
  list.sort((a, b) => (a.rank - b.rank) || String(a.car).localeCompare(String(b.car)));
  const counts = { verified: 0, action_required: 0, processing: 0, inactive: 0, none: 0, total: list.length };
  for (const v of list) counts[v.branding || 'none'] = (counts[v.branding || 'none'] || 0) + 1;
  return { ok: true, updated: new Date().toISOString(), source: 'v2', counts, vehicles: list.map(({ rank, ...rest }) => rest) };
}

function htmlBrand(p) {
  const rows = p.vehicles.map(v =>
    '<tr' + (v.branding === 'action_required' ? ' style="background:#fdeaea"' : (v.branding === 'inactive' ? ' style="background:#f4f4f4"' : '')) + '>'
    + '<td>' + v.dot + ' ' + esc(v.label) + '</td><td><b>' + esc(v.car) + '</b></td><td>' + esc(v.model) + '</td><td>'
    + (v.verified_until ? esc(v.verified_until) : '—') + '</td></tr>'
  ).join('');
  return '<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Bolt брендування</title>'
    + '<style>body{font:14px/1.5 system-ui;margin:22px;color:#1a1c22}h2{margin:0 0 4px}'
    + '.sum{font-size:15px;margin:0 0 14px}table{border-collapse:collapse;width:100%;max-width:820px}'
    + 'td,th{padding:7px 10px;border-bottom:1px solid #eee;text-align:left}'
    + 'thead th{border-bottom:2px solid #ccc;font-size:12px;color:#666}</style>'
    + '<h2>Bolt · брендування авто</h2>'
    + '<p class=sum>✅ Підтверджене: <b>' + (p.counts.verified || 0) + '</b> · 🔴 Потрібна дія: <b>' + (p.counts.action_required || 0) + '</b> · 🟡 На перевірці: <b>' + (p.counts.processing || 0) + '</b> · ⚪ Закінчилось: <b>' + (p.counts.inactive || 0) + '</b> · Без брендування: <b>' + (p.counts.none || 0) + '</b> &nbsp; (усього ' + p.counts.total + ')</p>'
    + '<table><thead><tr><th>Брендування</th><th>Авто</th><th>Модель</th><th>Діє до</th></tr></thead><tbody>' + rows + '</tbody></table>';
}

/* ===================== v1: ЗАПАСНИЙ ХІД (?v1=1), працює до 31.01.2027 ===================== */

// uuid авто -> номер. limit має бути невеликий (<=50), тому з пагінацією.
async function vehicleMap(token, diag) {
  const now = Math.floor(Date.now() / 1000);
  const start = now - 30 * 24 * 3600;
  const map = {};
  const limit = 50;
  let offset = 0;
  for (let guard = 0; guard < 20; guard++) {
    let j, raw = '';
    try {
      const r = await fetchT(API + '/getVehicles', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ company_id: COMPANY_ID, start_ts: start, end_ts: now, offset, limit, portal_status: 'active', search: 'BC' }),
      }, 15000);
      raw = await r.text();
      j = JSON.parse(raw);
    } catch (e) { if (diag) diag.push({ offset, error: (e.message || '').slice(0, 120) }); break; }
    const list = (j && j.data && j.data.vehicles) || [];
    if (diag) diag.push({ offset, code: j && j.code, count: list.length });
    for (const v of list) if (v.uuid) map[v.uuid] = v.reg_number || '—';
    if (list.length < limit) break;
    offset += limit;
  }
  return map;
}

// усі стани за вікно (з пагінацією) -> останній стан кожного водія
async function latestStates(token, start_ts, end_ts) {
  const limit = 1000; let offset = 0, total = null; const byDriver = {};
  for (let guard = 0; guard < 30; guard++) {
    const j = await post(API, token, 'getFleetStateLogs', { company_id: COMPANY_ID, start_ts, end_ts, offset, limit });
    const d = (j && j.data) ? j.data : {};
    const arr = Array.isArray(d.state_logs) ? d.state_logs : [];
    if (offset === 0 && typeof d.total_rows === 'number') total = d.total_rows;
    for (const s of arr) {
      const k = s.driver_uuid; if (!k) continue;
      if (!byDriver[k] || (s.created || 0) > (byDriver[k].created || 0)) byDriver[k] = s;
    }
    offset += arr.length;
    if (arr.length < limit) break;
    if (total != null && offset >= total) break;
  }
  return byDriver;
}

const STATE = {
  waiting_orders: { label: 'Вільний', group: 'free', dot: '🟢' },
  has_order:      { label: 'На замовленні', group: 'on_order', dot: '🔵' },
  busy:           { label: 'Зайнятий', group: 'on_order', dot: '🟠' },
  inactive:       { label: 'Офлайн', group: 'offline', dot: '⚪' },
};

async function handlerV1(req, res) {
  const hours = Math.max(1, Math.min(48, parseInt((req.query && req.query.hours) || '6', 10) || 6));
  const now = Math.floor(Date.now() / 1000);
  const start_ts = now - hours * 3600;

  const token = await getToken(false);
  const vdiag = [];
  const [vmap, states] = await Promise.all([
    vehicleMap(token, vdiag),
    latestStates(token, start_ts, now),
  ]);

  const drivers = Object.keys(states).map(k => {
    const s = states[k];
    const st = STATE[s.state] || { label: s.state || '—', group: 'offline', dot: '⚪' };
    const minsAgo = Math.round((now - (s.created || now)) / 60);
    return {
      car: vmap[s.vehicle_uuid] || '—',
      state: s.state, label: st.label, group: st.group, dot: st.dot,
      mins_ago: minsAgo,
      lat: s.lat, lng: s.lng,
      order: s.active_order ? { pickup: s.active_order.pickup_address, dest: s.active_order.destination_address } : null,
    };
  });

  const order = { on_order: 0, free: 1, offline: 2 };
  drivers.sort((a, b) => (order[a.group] - order[b.group]) || String(a.car).localeCompare(String(b.car)));

  const counts = { free: 0, on_order: 0, offline: 0, total: drivers.length };
  for (const d of drivers) counts[d.group]++;
  counts.online = counts.free + counts.on_order;

  const payload = { ok: true, updated: new Date().toISOString(), window_hours: hours, source: 'v1', counts, drivers };

  if (req.query && req.query.debug) {
    const vkeys = Object.keys(vmap);
    const sampleStateUuids = Object.keys(states).slice(0, 5).map(k => states[k].vehicle_uuid);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.status(200).send(JSON.stringify({
      vehicles_found: vkeys.length,
      vehicle_request_variants: vdiag,
      vehicle_sample: vkeys.slice(0, 3).map(u => ({ uuid: u, plate: vmap[u] })),
      state_vehicle_uuids_sample: sampleStateUuids,
      match_test: sampleStateUuids.map(u => ({ uuid: u, plate: vmap[u] || 'НЕ ЗНАЙДЕНО' })),
    }, null, 2));
  }

  if (req.query && req.query.html) {
    const rows = drivers.map(d =>
      '<tr><td>' + d.dot + ' ' + d.label + '</td><td><b>' + d.car + '</b></td><td class=r>' + d.mins_ago + ' хв тому</td><td>' + (d.order ? (d.order.pickup || '') + ' → ' + (d.order.dest || '') : '') + '</td></tr>'
    ).join('');
    const html = '<!doctype html><meta charset=utf-8><title>Bolt статус (v1)</title>'
      + '<style>body{font:14px/1.5 system-ui;margin:22px;color:#1a1c22}h2{margin:0 0 4px}'
      + '.sum{font-size:15px;margin:0 0 14px}table{border-collapse:collapse;width:100%;max-width:820px}'
      + 'td,th{padding:7px 10px;border-bottom:1px solid #eee;text-align:left}.r{text-align:right}'
      + 'thead th{border-bottom:2px solid #ccc;font-size:12px;color:#666}</style>'
      + '<h2>Bolt · статус водіїв (старий API v1)</h2>'
      + '<p class=sum>🟢 Вільних: <b>' + counts.free + '</b> · 🔵 На замовленні: <b>' + counts.on_order + '</b> · ⚪ Офлайн: <b>' + counts.offline + '</b> &nbsp; (усього ' + counts.total + ', вікно ' + hours + ' год)</p>'
      + '<table><thead><tr><th>Статус</th><th>Авто</th><th class=r>Оновлено</th><th>Замовлення</th></tr></thead><tbody>' + rows + '</tbody></table>';
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(html);
  }

  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  return res.status(200).send(JSON.stringify(payload));
}

/* ===================== роутер ===================== */

import { requireStaff } from './_auth.js';
export default async function handler(req, res) {
  // перегляд очима в браузері: ?key=CRON_SECRET замість входу в дашборд.
  // Терпимо до огріхів: пробіли по краях, '+' що став пробілом, '?key=' замість '&key='.
  const SEC = String(process.env.CRON_SECRET || '');
  const cands = [];
  if (req.query && req.query.key != null) cands.push(String(req.query.key));
  try {
    const m = /[?&]key=([^&#]*)/.exec(String(req.url || ''));
    if (m) { cands.push(m[1]); try { cands.push(decodeURIComponent(m[1])); } catch (e) {} }
  } catch (e) {}
  let byKey = false, keyGiven = false;
  for (const c0 of cands) {
    const c = String(c0).trim();
    if (!c) continue;
    keyGiven = true;
    if (SEC && (c === SEC || c.replace(/ /g, '+') === SEC)) { byKey = true; break; }
  }
  if (!byKey && keyGiven) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.status(200).send(JSON.stringify({ ok: false, error: 'Невірний key: не збігається з CRON_SECRET на Vercel' }));
  }
  if (!byKey && !(await requireStaff(req, res))) return;
  try {
    const q = req.query || {};

    // запасний хід на старому API (працює до 31.01.2027)
    if (q.v1) return await handlerV1(req, res);

    // статуси брендування авто
    if (q.brand) {
      const p = await buildBrand();
      if (q.html) {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.status(200).send(htmlBrand(p));
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.status(200).send(JSON.stringify(p));
    }

    // основний режим: статуси водіїв з v2
    const p = await buildV2();
    if (q.html) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(200).send(htmlV2(p));
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.status(200).send(JSON.stringify(p));
  } catch (err) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.status(200).send(JSON.stringify({ ok: false, error: err.message }));
  }
}
