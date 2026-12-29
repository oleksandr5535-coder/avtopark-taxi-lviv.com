// /api/uklon.js — Uklon наживо: каса/чисте по водіях + УСІ окремі поїздки (cursor-пагінація)
// auth -> report-by-orders (uklon_agg) + orders з cursor (uklon_trips)
// Змінні оточення: UKLON_CLIENT_ID, UKLON_CLIENT_SECRET, UKLON_FLEET_ID



/* Пошук імені водія й номера авто. Винесено на верхній рівень, щоб
   ними могла користуватись і діагностика: Uklon міняє назви полів
   між версіями (fullName → first_name/last_name, licencePlate →
   license_plate), тому перевіряємо всі відомі варіанти. */
const pickName = src => {
  if (!src || typeof src !== 'object') return '';
  const direct = src.fullName || src.full_name || src.name
    || src.driverName || src.driver_name || src.displayName;
  if (direct && String(direct).trim()) return String(direct).trim();
  const fn = src.firstName || src.first_name || '';
  const ln = src.lastName || src.last_name || '';
  const joined = (fn + ' ' + ln).trim();
  return joined;
};
const deepFind = (obj, keys, depth) => {
  if (!obj || typeof obj !== 'object' || (depth || 0) > 4) return '';
  for (const k of Object.keys(obj)) {
    const kl = k.toLowerCase();
    if (keys.some(x => kl === x) && obj[k] && typeof obj[k] !== 'object') {
      const v = String(obj[k]).trim();
      if (v) return v;
    }
  }
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (v && typeof v === 'object') {
      const got = deepFind(v, keys, (depth || 0) + 1);
      if (got) return got;
    }
  }
  return '';
};

function kyivOffsetSec(date) {
  const dtf = new Intl.DateTimeFormat('en-US', { timeZone:'Europe/Kyiv', hour12:false,
    year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit' });
  const p = dtf.formatToParts(date).reduce((a, x) => { a[x.type] = x.value; return a; }, {});
  const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return (asUTC - date.getTime()) / 1000;
}

function reportToAgg(items) {
  const uah = c => (c && typeof c.amount === 'number') ? (c.amount / 100) : 0;
  const hoursStr = sec => { if (!sec) return ''; const m = Math.round(sec / 60); return Math.floor(m / 60) + ' год ' + (m % 60) + ' хв'; };
  return (items || []).map(it => {
    const d = it.driver || {}, p = it.profit || {};
    return {
      'Водій': ((d.first_name || '') + ' ' + (d.last_name || '')).trim(),
      'Вартість (Вся), грн': uah(p.order).toFixed(2),
      'Разом, грн': uah(p.total).toFixed(2),
      'Вартість готівкою, грн': uah(p.cash || p.cash_amount || p.cash_collected).toFixed(2),
      'Чайові, грн': uah(it.tips).toFixed(2),
      'Кількість замовлень': String(it.total_orders_count || 0),
      'Тривалість замовлень, год': hoursStr(it.total_executing_time),
      'Час онлайн, год': '',
    };
  });
}

// тип продукту -> укр. підпис (щоб клас визначався як у CSV)
const PROD = {
  econom:'Економ', standard:'Стандарт', wagon:'Стандарт', van:'Стандарт', green:'Стандарт', pool:'Стандарт', covidprotected:'Стандарт', driver:'Стандарт',
  comfort:'Комфорт', comfortplus:'Комфорт', premium:'Комфорт', business:'Бізнес',
  delivery:'Доставка',
};

// Uklon переніс тип із vehicle.productType у product_type самого замовлення (стара назва — про запас)
function productOf(o) {
  const v = (o && o.vehicle) || {};
  const raw = o.product_type || o.productType || v.productType || v.product_type || '';
  return PROD[normCode(raw)] || String(raw).trim();   // невідомий тип показуємо як є
}

// метод отримання замовлення -> укр. підпис (як у порталі: «Швидкий пошук», «Ланцюжок», …)
const UMETHOD = {
  fast:'Швидкий пошук', fastsearch:'Швидкий пошук', fastorder:'Швидкий пошук', instant:'Швидкий пошук', search:'Швидкий пошук', regular:'Швидкий пошук', usual:'Швидкий пошук', standard:'Швидкий пошук', quick:'Швидкий пошук',
  chain:'Ланцюжок', chained:'Ланцюжок', orderchain:'Ланцюжок', chainorder:'Ланцюжок', consecutive:'Ланцюжок',
  prebooked:'Попереднє', preliminary:'Попереднє', scheduled:'Попереднє', reserve:'Попереднє', reserved:'Попереднє', preorder:'Попереднє', prearranged:'Попереднє',
};
// acceptance_method (як Uklon віддає в API) -> укр. підпис (як у порталі)
const ACC_METHOD = {
  byhomefilter:'Швидкий пошук', homefilter:'Швидкий пошук', fastsearch:'Швидкий пошук', bysearch:'Швидкий пошук', search:'Швидкий пошук', fast:'Швидкий пошук', quicksearch:'Швидкий пошук', byfilter:'Швидкий пошук',
  chain:'Ланцюжок', bychain:'Ланцюжок', orderchain:'Ланцюжок', bychainorder:'Ланцюжок',
  offer:'Пропозиція', byoffer:'Пропозиція', manual:'Пропозиція', bymanual:'Пропозиція', byoffermanual:'Пропозиція',
  radar:'Радар', byradar:'Радар',
  prebooked:'Попереднє', byprebooked:'Попереднє', scheduled:'Попереднє', preorder:'Попереднє', reserve:'Попереднє', byprebook:'Попереднє',
};

// Глибокий пошук методу отримання замовлення в сирому об'єкті замовлення.
// Не залежить від точної назви поля: рекурсивно обходимо весь об'єкт.
const METHOD_KEY_RE = /(acquisition|acceptance|assignment|pipeline|ordertype|order_type|searchtype|search_type|obtain|receiv|method|chain)/i;
function normCode(s) { return String(s).toLowerCase().replace(/[\s_-]+/g, ''); }
function mapMethodVal(v) {
  if (v == null || v === '') return '';
  const s = String(v).trim();
  if (!s) return '';
  if (/[а-яіїєґ]/i.test(s)) return s.length <= 40 ? s : '';   // вже українською — беремо як є
  const k = normCode(s);
  if (ACC_METHOD[k]) return ACC_METHOD[k];
  if (UMETHOD[k]) return UMETHOD[k];                          // впізнаний код
  return '';
}
function findMethod(obj, depth) {
  if (obj == null || typeof obj !== 'object' || depth > 5) return '';
  // Крок 1: ключі, що схожі на поле методу
  for (const key of Object.keys(obj)) {
    if (!METHOD_KEY_RE.test(key)) continue;
    const val = obj[key];
    if (key.toLowerCase().indexOf('chain') >= 0 && (val === true || val === 'true')) return 'Ланцюжок';
    if (typeof val === 'string' || typeof val === 'number') {
      const m = mapMethodVal(val);
      if (m) return m;
      const s = String(val).trim();                          // невідомий код, але з поля-методу — показуємо як є
      if (s && s.length <= 40 && !/^\d+$/.test(s) && s !== 'true' && s !== 'false') return s;
    }
  }
  // Крок 2: значення, що точно збігаються зі словником методів (де б не лежали)
  for (const key of Object.keys(obj)) {
    const val = obj[key];
    if (typeof val === 'string') { const m = mapMethodVal(val); if (m && !/[а-яіїєґ]/i.test(val)) return m; }
  }
  // Крок 3: рекурсія у вкладені об'єкти
  for (const key of Object.keys(obj)) {
    const val = obj[key];
    if (val && typeof val === 'object') { const r = findMethod(val, (depth || 0) + 1); if (r) return r; }
  }
  return '';
}
// Класифікатор коду acceptance_method за ключовими словами (стійкий до нових варіантів).
// Порядок важливий: спершу специфічні режими, потім фільтр/пошук, потім пропозиція.
function classifyAcc(code) {
  const s = String(code == null ? '' : code).toLowerCase();
  if (!s) return '';
  if (s.indexOf('chain') >= 0) return 'Ланцюжок';
  if (s.indexOf('prebook') >= 0 || s.indexOf('preorder') >= 0 || s.indexOf('scheduled') >= 0 || s.indexOf('reserve') >= 0) return 'Попереднє';
  if (s.indexOf('radar') >= 0) return 'Радар';
  if (s.indexOf('filter') >= 0 || s.indexOf('loop') >= 0 || s.indexOf('search') >= 0 || s.indexOf('fast') >= 0 || s.indexOf('home') >= 0) return 'Швидкий пошук';
  if (s.indexOf('offer') >= 0 || s.indexOf('manual') >= 0) return 'Пропозиція';
  return String(code).trim();   // зовсім невідоме — покажемо сире, щоб додати згодом
}
// Основне: читаємо acceptance_method напряму (як віддає Uklon API), класифікуємо в укр. підпис.
function methodOf(o) {
  const am = o && (o.acceptance_method != null ? o.acceptance_method : o.acceptanceMethod);
  if (am != null && am !== '') return classifyAcc(am);
  return findMethod(o, 0);
}

function ordersToTrips(items) {
  const fmtDate = ts => { const p = new Intl.DateTimeFormat('en-CA', { timeZone:'Europe/Kyiv', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false }).formatToParts(new Date(ts * 1000)); const g = t => p.find(x => x.type === t).value; return g('day')+'.'+g('month')+'.'+g('year')+' '+g('hour')+':'+g('minute'); };
  const stMap = s => { s = (s || '').toLowerCase(); if (s === 'completed') return 'Виконано'; if (s === 'running' || s === 'waiting_for_processing') return 'Виконується'; return 'Скасовано'; };
  const payMap = f => { f = (f || '').toLowerCase(); if (f === 'cash') return 'Готівка'; if (f.indexOf('mix') >= 0) return 'Змішаний'; return 'Безготівковий'; };
  /* Uklon міняє назви полів між версіями API. Щоб не ламатись щоразу,
     шукаємо імʼя водія й номер авто в усіх відомих варіантах, а якщо
     не знайдено — рекурсивно по всьому обʼєкту замовлення.
     Було: brав тільки o.driver.fullName — після оновлення Uklon воно
     стало порожнім, і кожна поїздка ставала «водієм без імені». */
  return (items || []).map(o => {
    const pay = o.payment || {}, drv = o.driver || {}, veh = o.vehicle || {};
    let _name = pickName(drv) || pickName(o.driverInfo) || pickName(o.executor) || pickName(o);
    if (!_name) _name = deepFind(o, ['fullname','full_name','drivername','driver_name'], 0);
    let _plate = veh.licencePlate || veh.licensePlate || veh.licence_plate
      || veh.license_plate || veh.plate || veh.number || '';
    if (!_plate) _plate = deepFind(o, ['licenceplate','licenseplate','licence_plate','license_plate','plate'], 0);
    // Доїзд до клієнта у хвилинах: acceptedAt -> pickupTime (беремо лише правдоподібні значення 0..60 хв)
    let deadheadMin = '';
    if (o.acceptedAt && o.pickupTime) {
      const dm = Math.round((o.pickupTime - o.acceptedAt) / 60);
      if (dm >= 0 && dm <= 60) deadheadMin = String(dm);
    }
    return {
      'Водій': _name || '',
      'Держ номер авто': _plate || '',
      'Подача': o.pickupTime ? fmtDate(o.pickupTime) : '',
      'Статус': stMap(o.status),
      'Тип продукту': productOf(o),
      'Метод': methodOf(o),
      'Доїзд хв': deadheadMin,
      'Тип оплати': payMap(pay.feeType || pay.paymentType),
      'Відст. за маршрутом, км': (pay.distance != null) ? String(pay.distance) : '',
      'Вартість замовлення, грн': (pay.cost != null) ? String(pay.cost) : '',
    };
  });
}

// усі поїздки через cursor
async function fetchAllOrders(fleetId, from, to, H) {
  const all = []; let cursor = null; let guard = 0;
  do {
    let url = BASE + '/api/fleets/orders?fleetId=' + fleetId + '&from=' + from + '&to=' + to + '&limit=100';
    if (cursor) url += '&cursor=' + encodeURIComponent(cursor);
    const r = await fetch(url, { headers: H });
    if (!r.ok) throw new Error('Uklon, поїздки: ' + r.status + ' ' + (await r.text()).slice(0, 120));
    const j = await r.json();
    const items = (j && j.items) ? j.items : [];
    all.push(...items);
    cursor = (j && (j.cursor || j.next_cursor || j.nextCursor || j.next || (j.paging && j.paging.cursor) || (j.pagination && j.pagination.cursor))) || null;
    if (!items.length) cursor = null;
    guard++;
  } while (cursor && guard < 60);
  return all;
}

// звіт по водіях з пагінацією (cursor -> offset fallback), дедуплікація по водію
async function fetchAllReport(fleetId, from, to, H) {
  const base = BASE + '/api/fleets/reports/' + fleetId + '/drivers-orders?dateFrom=' + from + '&dateTo=' + to;
  const all = []; const seen = new Set();
  let cursor = null, offset = 0, useOffset = false, guard = 0;
  do {
    let url = base;
    if (cursor) url += '&cursor=' + encodeURIComponent(cursor);
    else if (useOffset) url += '&offset=' + offset;
    const r = await fetch(url, { headers: H });
    if (!r.ok) throw new Error('Uklon, звіт: ' + r.status + ' ' + (await r.text()).slice(0, 120));
    const j = await r.json();
    const items = (j && j.items) ? j.items : [];
    let added = 0;
    for (const it of items) {
      const d = it.driver || {};
      const key = (d.id != null ? String(d.id) : ((d.first_name || '') + '|' + (d.last_name || '')));
      if (seen.has(key)) continue;
      seen.add(key); all.push(it); added++;
    }
    const more = !!(j && (j.has_more_items || j.has_more || j.hasMore));
    cursor = (j && (j.cursor || j.next_cursor || j.nextCursor || j.next || (j.paging && j.paging.cursor) || (j.pagination && j.pagination.cursor))) || null;
    if (more && !cursor) { useOffset = true; offset += items.length; }
    if (!more || added === 0 || items.length === 0) { cursor = null; useOffset = false; }
    guard++;
  } while ((cursor || useOffset) && guard < 60);
  return all;
}

import { requireStaff } from './_auth.js';
import { BASE, openPark, uklonParks, accountFleets, eachPark } from './_uklon.js';
import { kyivDayRange } from './_day.js';
export default async function handler(req, res) {
  if (!(await requireStaff(req, res))) return;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  try {
    const only = req.query && req.query.park;   // ?park=trad | rent — лише один парк; без параметра — усі

    let dateStr = (req.query && req.query.date) ? String(req.query.date) : null;
    if (!dateStr) {
      const p = new Intl.DateTimeFormat('en-CA', { timeZone:'Europe/Kyiv', year:'numeric', month:'2-digit', day:'2-digit' }).formatToParts(new Date());
      const g = t => p.find(x => x.type === t).value;
      dateStr = g('year')+'-'+g('month')+'-'+g('day');
    }
    const { from, to } = kyivDayRange(dateStr);   // з урахуванням переходу на зимовий/літній час

    // Перевірка ключів: /api/uklon?fleets=1 -> які парки бачить кожен акаунт і якого вони типу
    if (req.query && req.query.fleets) {
      const out = {};
      for (const p of uklonParks()) {
        try { const o = await openPark(p); if (!o) continue; out[p.park] = { ok: true, using: o.fleetId, via: o.via, fleets: await accountFleets(o.H) }; }
        catch (e) { out[p.park] = { ok: false, error: e.message }; }
      }
      res.status(200).send(JSON.stringify({ ok: true, accounts: out }, null, 2));
      return;
    }

    // Діагностика: /api/uklon?date=YYYY-MM-DD&debug=1 -> повертає ЛИШЕ сире перше замовлення
    // (без сотень поїздок), щоб знайти точну назву поля з методом («Швидкий пошук», «Ланцюжок»…).
    if (req.query && (req.query.debug === '1' || req.query.debug === 'true')) {
      const { H, fleetId } = (await openPark(uklonParks(only)[0])) || {};
      if (!fleetId) throw new Error('Орендного парку Uklon немає');
      const ordItemsD = await fetchAllOrders(fleetId, from, to, H);
      const sample = ordItemsD.find(o => (o.status || '').toLowerCase() === 'completed') || ordItemsD[0] || null;
      res.status(200).send(JSON.stringify({
        ok: true, date: dateStr, count_orders: ordItemsD.length,
        _sample_keys: sample ? Object.keys(sample) : [],
        /* Як саме Uklon зараз називає поля водія й авто — щоб при
           наступній зміні API було видно одразу, без здогадів. */
        _driver_fields: sample && sample.driver ? Object.keys(sample.driver) : [],
        _vehicle_fields: sample && sample.vehicle ? Object.keys(sample.vehicle) : [],
        _name_found: sample ? (function(){
          try{ return pickName(sample.driver||{}) || deepFind(sample,['fullname','full_name','drivername','driver_name'],0) || '(не знайдено)'; }
          catch(e){ return '(помилка: '+e.message+')'; }
        })() : '',
        _plate_found: sample ? (function(){
          try{
            const v=sample.vehicle||{};
            return v.licencePlate||v.licensePlate||v.plate||deepFind(sample,['licenceplate','licenseplate','plate'],0)||'(не знайдено)';
          }catch(e){ return '(помилка)'; }
        })() : '',
        _sample_order: sample,
      }, null, 2));
      return;
    }

    const { parks, data } = await eachPark(only, async ({ H, fleetId }, park) => {
      const a = await fetchAllReport(fleetId, from, to, H), o = await fetchAllOrders(fleetId, from, to, H);
      const tag = r => park === 'rent' ? Object.assign({ 'Парк': 'rent' }, r) : r;
      return { agg: reportToAgg(a).map(tag), trips: ordersToTrips(o).map(tag) };
    });
    const both = k => ['trad', 'rent'].reduce((x, p) => x.concat(data[p] ? data[p][k] : []), []);
    const agg = both('agg'), trips = both('trips');
    Object.keys(data).forEach(p => { parks[p].drivers = data[p].agg.length; parks[p].orders = data[p].trips.length; });
    const methodFound = trips.filter(t => t['Метод']).length;

    const out = {
      ok: true, date: dateStr,
      _v: 'uklon-method-4', _method_found: methodFound + '/' + trips.length,
      parks,
      uklon_agg: agg,
      uklon_trips: trips,
      count_drivers: agg.length, count_orders: trips.length,
    };

    res.status(200).send(JSON.stringify(out));
  } catch (err) {
    res.status(200).send(JSON.stringify({ ok: false, error: err.message }));
  }
}
