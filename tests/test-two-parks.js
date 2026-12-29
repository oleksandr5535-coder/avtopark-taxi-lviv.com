// Тест: два парки Bolt (традиційний + орендний) — суми, перемикач, збереження, збої, кабінет водіїв.
// Запуск: node tests/test-two-parks.js index.html
const { TextEncoder, TextDecoder } = require('util');
// у Звіті й на головній після перезапуску сторінки; кеш звіту оновлюється після «Оновити все».
// Запуск: node test-gps-old-days.js /шлях/до/index.html
const fs = require('fs');
const { JSDOM } = require('jsdom');
const FILE = process.argv[2];
let html = fs.readFileSync(FILE, 'utf8');
html = html.replace(/<script[^>]*src="https?:[^"]*"[^>]*><\/script>/g, ''); // без CDN

// ---- спільна «хмара» Supabase (app_data) між запусками ----
const CLOUD = new Map();
const FAIL = { upsert: false, select: false };
const PLATES = ['ВС1111АА', 'ВС2222ВВ'];
const BAD = { trad: false, rent: false };
const U = { on: false, trad: true, rent: true };
const PUB = [], PV = []; const _ce = console.error; console.error = (...a) => { if (a[0] === 'parkView' || a[0] === 'parkBar') PV.push(String(a[1])); else _ce(...a); };
const NAMES = ['Іван Петренко', 'Олег Коваль'];

function mockSupabase(win) {
  const CAB = { cars: [{ plate: 'ВС1111АА', driver_id: 'd1' }, { plate: 'ВС2222ВВ', driver_id: 'd2' }, { plate: 'ВС3333СС', driver_id: 'd3' }], drivers: [{ id: 'd1', full_name: 'Іван Петренко' }, { id: 'd2', full_name: 'Олег Коваль' }, { id: 'd3', full_name: 'Андрій Орендний' }] };
  function q(table) {
    if (table === 'api_days') return { upsert(o) { PUB.push(...o); return Promise.resolve({ error: null }); }, select() { return Promise.resolve({ data: [], error: null }); } };
    if (CAB[table]) return { select() { return Promise.resolve({ data: CAB[table], error: null }); } };
    let rows = () => [...CLOUD.entries()].map(([key, value]) => ({ key, value: JSON.parse(JSON.stringify(value)) }));
    let filt = [], ord = null, lim = null, single = false;
    const b = {
      select() { return b; },
      eq(c, v) { filt.push(r => r[c] === v); return b; },
      in(c, arr) { filt.push(r => arr.includes(r[c])); return b; },
      like(c, p) { const re = new RegExp('^' + p.replace(/%/g, '.*') + '$'); filt.push(r => re.test(r[c])); return b; },
      order(c, o) { ord = { c, asc: o && o.ascending }; return b; },
      limit(n) { lim = n; return b; },
      maybeSingle() { single = true; return b; },
      upsert(o) { if (FAIL.upsert) return Promise.resolve({ error: { message: 'JWT expired' } }); (Array.isArray(o) ? o : [o]).forEach(x => CLOUD.set(x.key, typeof x.value === 'string' ? (() => { try { return JSON.parse(x.value); } catch (e) { return x.value; } })() : JSON.parse(JSON.stringify(x.value)))); return Promise.resolve({ error: null }); },
      delete() { return { eq(c, v) { CLOUD.delete(v); return Promise.resolve({ error: null }); } }; },
      then(res, rej) {
        if (FAIL.select) return Promise.resolve({ data: null, error: { message: 'network' } }).then(res, rej);
        let r = rows().filter(x => filt.every(f => f(x)));
        if (ord) r.sort((a, b2) => (a[ord.c] < b2[ord.c] ? -1 : 1) * (ord.asc ? 1 : -1));
        if (lim) r = r.slice(0, lim);
        const out = single ? { data: r[0] || null, error: null } : { data: r, error: null };
        return Promise.resolve(out).then(res, rej);
      },
    };
    return b;
  }
  const session = { access_token: 'tok' };
  win.supabase = { createClient: () => ({
    from: q,
    auth: { getSession: async () => ({ data: { session } }), onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; }, signOut: async () => ({}) },
    channel() { const c = { on() { return c; }, subscribe() { return c; } }; return c; },
    removeChannel() {},
    rpc: async () => ({ data: null, error: null }),
  }) };
}

function ts(date, hh, mm) { return Math.floor(Date.parse(date + 'T' + String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0') + ':00+02:00') / 1000); }
function apiFor(url) {
  const date = (url.match(/date=([\d-]+)/) || [])[1];
  if (url.startsWith('/api/bolt-status')) return { ok: true, parks: { trad: { ok: true }, rent: { ok: !BAD.rent, error: 'Bolt 498810' } }, drivers: [
    { park: 'trad', car: 'BC1111AA', driver: 'Іван Петренко', label: 'Вільний', dot: '🟢', group: 'free' },
    { park: 'rent', car: 'BC3333CC', driver: 'Андрій Орендний', label: 'Вільний', dot: '🟢', group: 'free' }] };
  if (url.startsWith('/api/bolt')) {
    // trad: Іван 5×100 (чисте 75), Олег 5×100; rent: Андрій 4×200 (150), і Олег ще 2×200 (той самий водій у двох парках)
    const mk = (park, n, pl, cnt, pr, off) => Array.from({ length: cnt }, (_, k) => ({ _park: park, order_reference: park + date + n + k, order_status: 'finished', driver_name: n, vehicle_license_plate: pl, payment_method: k ? 'in_app' : 'cash',
      order_created_timestamp: ts(date, 8 + k + off, 5), payment_confirmed_timestamp: ts(date, 8 + k + off, 25), order_pickup_timestamp: ts(date, 8 + k + off, 5), order_drop_off_timestamp: ts(date, 8 + k + off, 25), ride_distance: 5000,
      category_info: { name: 'Bolt' }, order_price: { ride_price: pr, net_earnings: pr * .75, commission: pr * .25 } }));
    const trad = BAD.trad ? [] : [...mk('trad', NAMES[0], PLATES[0], 5, 100, 0), ...mk('trad', NAMES[1], PLATES[1], 5, 100, 0)];
    const rent = BAD.rent || date < '2026-10-20' ? [] : [...mk('rent', 'Андрій Орендний', 'ВС3333СС', 4, 200, 0), ...mk('rent', NAMES[1], PLATES[1], 2, 200, 6)];
    return { ok: true, parks: { trad: { ok: !BAD.trad, error: 'збій' }, rent: { ok: !BAD.rent, error: 'Bolt 498810 COMPANY_NOT_ALLOWED' } }, orders: { orders: trad.concat(rent) } };
  }
  if (url.startsWith('/api/uklon') && U.on) {
    const row = (park, n, o, net) => Object.assign(park === 'rent' ? { 'Парк': 'rent' } : {}, { 'Водій': n, 'Кількість замовлень': String(o), 'Разом, грн': String(net), 'Вартість (Вся), грн': String(net * 4 / 3), 'Вартість готівкою, грн': '50', 'Час онлайн, год': '', 'Тривалість замовлень, год': '1' });
    const trip = (park, n, pl) => Object.assign(park === 'rent' ? { 'Парк': 'rent' } : {}, { 'Водій': n, 'Держ номер авто': pl, 'Подача': date.split('-').reverse().join('.') + ' 15:00', 'Статус': 'Виконано', 'Тип оплати': 'Готівка', 'Відст. за маршрутом, км': '5', 'Вартість замовлення, грн': '100' });
    if (url.startsWith('/api/uklon-status')) return { ok: true, parks: { trad: { ok: true }, rent: { ok: true } }, drivers: [{ park: 'trad', car: 'BC5555EE', driver: 'Юрій Уклонський', label: 'Офлайн', dot: '', group: 'offline' }, { park: 'rent', car: 'BC5555EE', driver: 'Юрій Уклонський', label: 'Вільний', dot: '', group: 'free' }] };
    if (url.startsWith('/api/uklon-branding')) return U.rent ? { ok: true, parks: { trad: { ok: true }, rent: { ok: true } }, weeks: { '2026-10-26': { total: 3000, cars: { BC1111AA: { income: 2000, trad: 1250, rent: 750, orders: 100 }, BC5555EE: { income: 1000, trad: 0, rent: 1000, orders: 90 } } } } }
      : { ok: true, parks: { trad: { ok: true }, rent: { ok: false, error: '401' } }, weeks: { '2026-10-26': { total: 1500, cars: { BC1111AA: { income: 1500, trad: 1500, rent: 0, orders: 110 } } } } };
    // trad: Іван 300, Олег 300; rent: Олег ще 200, Юрій 900
    const T = U.trad ? { a: NAMES.map(n => row('trad', n, 2, 300)), t: NAMES.map((n, i) => trip('trad', n, PLATES[i])) } : { a: [], t: [] };
    const R = U.rent ? { a: [row('rent', NAMES[1], 1, 200), row('rent', 'Юрій Уклонський', 6, 900)], t: [trip('rent', NAMES[1], PLATES[1]), trip('rent', 'Юрій Уклонський', 'ВС5555ЕЕ')] } : { a: [], t: [] };
    return { ok: true, parks: { trad: { ok: U.trad, error: 'збій', orders: 4 }, rent: { ok: U.rent, error: '401 Unauthorized', orders: 7 } }, count_orders: 11, uklon_agg: T.a.concat(R.a), uklon_trips: T.t.concat(R.t) };
  }
  if (url.startsWith('/api/uklon')) return { ok: true, count_orders: 2, uklon_agg: NAMES.map(n => ({ 'Водій': n, 'Кількість замовлень': '2', 'Разом, грн': '300', 'Вартість (Вся), грн': '400', 'Час онлайн, год': '5', 'Тривалість замовлень, год': '1' })), uklon_trips: [] };
  if (url.startsWith('/api/wialon')) {
    const trips = [], stops = [];
    [...PLATES, 'ВС3333СС'].forEach((p, i) => {
      trips.push({ '№': '1', 'Групування': 'Toyota ' + p });
      trips.push({ '№': '1.1', 'Групування': 'Toyota ' + p, 'Початок': date + ' 08:00:00', 'Кінець': date + ' 09:00:00', 'Тривалість': '1:00:00', 'Пробіг': (40 + i) + ' km', 'Макс. швидкість': '80 km/h', 'Штраф': '0' });
      stops.push({ '№': '1.1', 'Групування': 'Toyota ' + p, 'Початок': '09:00:00', 'Кінець': '09:20:00', 'Тривалість': '0:20:00', 'Місцезнаходження': 'вул. Тест, Львів' });
    });
    return { ok: true, date, trips, stops };
  }
  if (url.startsWith('/api/rate')) return { ok: true, usd_buy: 41, usd_sale: 41.5 };
  return { ok: false, error: 'mock: ' + url };
}

async function boot(storage) {
  const dom = new JSDOM(html, {
    url: 'https://avtopark-taxi-lviv.com/', runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(win) {
      Object.entries(storage).forEach(([k, v]) => win.localStorage.setItem(k, v));
      // як у реальному браузері з переповненим сховищем: більше 3 днів із сирими даними не влазить
      const _set = win.Storage.prototype.setItem;
      win.Storage.prototype.setItem = function (k, v) { if (k === 'days_store' && (String(v).match(/"_parts"/g) || []).length > 3) { const e = new win.DOMException('quota', 'QuotaExceededError'); throw e; } return _set.call(this, k, v); };
      mockSupabase(win);
      win.fetch = async (u) => { const s = String(u); const j = apiFor(s); return { ok: true, status: 200, json: async () => j, text: async () => JSON.stringify(j) }; };
      win.scrollTo = () => {}; win.matchMedia = win.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
      win.HTMLCanvasElement.prototype.getContext = () => null;
      win.alert = () => {}; win.confirm = () => true; win.TextEncoder = TextEncoder; win.TextDecoder = TextDecoder;
    },
  });
  const errs = [];
  dom.window.addEventListener('error', e => errs.push(String(e.message)));
  await new Promise(r => setTimeout(r, 1500));
  return { dom, w: dom.window, errs };
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
function check(name, cond, extra) { if (cond) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + extra : '')); } }
function ev(w, code) { return w.eval(code); }



(async () => {
  const D1 = '2026-10-27', D2 = '2026-10-28', OLD = '2026-10-15';
  const s = await boot({}); const w = s.w;
  const day = async d => { ev(w, `document.getElementById('boltDate').value='${d}'`); await ev(w, 'updateAll()'); };
  await day(OLD); await day(D2); await day(D1); await sleep(300);
  const net = (d, m) => ev(w, `Math.round((rptHy('${d}','${m}').drivers||[]).reduce(function(a,o){return a+(o.net||0)},0)*100)/100`);
  const drv = (d, m, n) => ev(w, `JSON.stringify((rptHy('${d}','${m}').drivers||[]).find(function(o){return o.name.indexOf('${n}')>=0})||null)`);
  const uk = 600;   // Uklon: 2 водії × 300
  check('Усі: 750 + 900 Bolt + 600 Uklon', net(D1, 'all') === 750 + 900 + uk, net(D1, 'all'));
  check('Традиційний: 750 Bolt + 600 Uklon', net(D1, 'trad') === 750 + uk, net(D1, 'trad'));
  check('Орендний: 900 Bolt', net(D1, 'rent') === 900, net(D1, 'rent'));
  const ol = JSON.parse(drv(D1, 'all', 'Олег'));
  check('водій у двох парках: один рядок, 375+300 Bolt, позначка both', ol.b_net === 675 && ol.park === 'both' && ol.rp.net === 300 && ol.b_comp === 7, JSON.stringify([ol.b_net, ol.park, ol.rp]));
  check('орендний водій: позначка rent', JSON.parse(drv(D1, 'all', 'Андрій')).park === 'rent');
  check('старий день без оренди: суми однакові, водії без позначок', net(OLD, 'all') === net(OLD, 'trad') && net(OLD, 'rent') === 0 && !JSON.parse(drv(OLD, 'all', 'Олег')).park);

  ev(w, "saveDrvPass('Андрій Орендний',{type:'lease'})");
  check('орендний водій із типом «лізинг» у базі видний і в тижні, і на зведенні', ev(w, "DATA=hydrate(DAYS['" + D1 + "']);boot();shown().some(function(o){return /Андрій/.test(o.name)})&&weekAgg('2026-10-26').list.some(function(m){return /Андрій/.test(m.name)})"));
  check('у недобір до плану орендного водія не рахуємо', !ev(w, "fleetMiss().shortList.some(function(x){return /Андрій/.test(x.n)})"));

  // Олег: лізинг у базі, 375 Bolt trad + 300 Uklon + 300 rent → у «Усі» лише 300 орендних; сума «Традиційного» на кнопці = сума в режимі «Традиційний»
  ev(w, "saveDrvPass('Олег Коваль',{type:'lease'})");
  const wk = m => ev(w, "window._park='" + m + "';weekAgg('2026-10-26').list.reduce(function(a,x){return a+x.net},0)");
  const W = { all: wk('all'), trad: wk('trad'), rent: wk('rent') }; ev(w, "window._park='all'");
  check('лізинговий водій у двох парках: Усі = Традиційний + Орендний, Uklon лізингу не додається', W.all === W.trad + W.rent && W.trad === 2 * 675 && W.rent === 1800, JSON.stringify(W));
  const sh = ev(w, "DATA=hydrate(DAYS['" + D1 + "']);boot();shown().reduce(function(a,o){return a+(o.net||0)},0)");
  check('зведення так само: 675 + 900', sh === 1575, sh);
  ev(w, "saveDrvPass('Олег Коваль',{type:'taxi'})");

  console.log('Перемикач');
  const cloud0 = JSON.stringify(CLOUD.get('day:' + D1));
  for (const m of ['rent', 'trad', 'all']) {
    ev(w, `setPark('${m}')`); await sleep(50);
    const kasa = ev(w, "Math.round(DATA.drivers.reduce(function(a,o){return a+(o.net||0)},0))");
    check(m + ': головний екран показує ' + net(D1, m), kasa === Math.round(net(D1, m)), kasa);
    const bad = [];
    for (const v of ['overview','drivers','cars','week','compare','report','tracker','history','branding','coverage','standing','status','morning','rent','trent','settings','owner','cabinet','help','dyn']) { const e0 = s.errs.length; try { ev(w, "showView('" + v + "')"); await sleep(60); } catch (e) { bad.push(v + ': ' + e.message); } if (s.errs.length > e0) bad.push(v + ': ' + s.errs.slice(e0)); }
    check(m + ': усі 20 екранів без помилок', !bad.length, bad.join(' | '));
  }
  ev(w, "setPark('rent');showView('status')"); await sleep(400);
  check('Статус/Орендний: лише орендне авто', ev(w, "/BC3333CC/.test(document.getElementById('status').innerHTML)&&!/BC1111AA/.test(document.getElementById('status').innerHTML)"));
  ev(w, "rptDayKey='" + D1 + "';rptMode='day';showView('report')"); await sleep(300);
  const rep = ev(w, "document.getElementById('rptOut').textContent");
  check('Звіт/Орендний: Андрій є, Івана немає, GPS лише орендних авто', /Андрій/.test(rep) && !/Петренко|1111/.test(rep) && /3333/.test(rep), rep.slice(0, 200));
  await ev(w, 'updateAll()'); await sleep(2600);
  const c1 = CLOUD.get('day:' + D1);
  check('«Оновити все» при ввімкненому фільтрі: у хмарі повний день обох парків', c1._parts.bolt_income.length === 4 && c1._parts.uklon_agg.length === 2 && c1.drivers.length === 3 && !c1._parkView, JSON.stringify([c1._parts.bolt_income.length, c1.drivers.length]));
  await ev(w, "cloudSaveDay(DATA)"); check('відфільтрований вигляд у хмару не пишеться', CLOUD.get('day:' + D1).drivers.length === 3);
  ev(w, "setPark('all');rptDayKey='" + D1 + "';rptMode='day';showView('report')"); await sleep(200);
  const heads = ev(w, "[].map.call(document.querySelectorAll('#rptOut .rpt-sec[data-bolt] th'),function(x){return x.textContent}).join('|')");
  check('Звіт для таблиць: ті самі колонки, у клітинці імені немає зайвого тексту', heads === 'Водій|Завершені поїздки|Чистий дохід|₴|Отримано готівкою|₴|Загальна відстань поїздки|км|Промо ₴ (не копіюється)' && !/оренда/.test(ev(w, "document.querySelector('#rptOut .rpt-sec[data-bolt] tbody').textContent")), heads);

  console.log('Виплати водіям');
  ev(w, "rptMode='range';rptFrom='" + D1 + "';rptTo='" + D1 + "';rptDrvKeys=[rpt_toks('Олег Коваль').join('|')];renderReportOut()");
  const pd = JSON.parse(ev(w, 'JSON.stringify(window._pctData)'));
  check('розрахунок виплати: без орендних 300 ₴ (375 + 300 Uklon)', pd.net === 675 && pd.bComp === 5, JSON.stringify(pd));
  PUB.length = 0; await ev(w, "publishWeekCore('2026-10-26')");
  const p = n => PUB.filter(r => r.driver_id === n && r.day === D1)[0];
  check('кабінет водіїв: Олег 375, орендного Андрія немає', p('d2') && p('d2').bolt_net === 375 && !p('d3'), JSON.stringify(PUB));

  console.log('Файли брендування двох парків');
  const csv = rows => 'Застосовується до,Назва,Початок,Кінець,Номерний знак,Зароблені гроші|₴\n' + rows.map(([p, m]) => `Кампанія авто,Отримуйте додатково,2026-10-26 00:00,2026-11-01 23:59,${p},"${m}"`).join('\n');
  const W2 = '2026-10-26', brand = async (park, rows) => { w.__csv = csv(rows); ev(w, "window.__p=brandParseCampaignCsv(window.__csv)"); return ev(w, `brandApplyUploaded(window.__p,'${park}')`); };
  const bb = () => JSON.parse(ev(w, `JSON.stringify(['all','trad','rent'].map(function(m){return ['BC1111AA','BC2222BB','BC3333CC'].map(function(p){return boltBrandReal('${W2}',p,m)||0})}))`));
  ev(w, "RENT_SINCE='2026-10-26';weekMon='" + W2 + "'");
  let u = await brand('trad', [['BC1111AA', '1000.50'], ['BC2222BB', '500']]);
  const c0 = () => { const v = CLOUD.get('boltbrand:all'); return typeof v === 'string' ? JSON.parse(v) : v; };
  await brand('rent', [['BC2222BB', '300'], ['BC3333CC', '700']]);
  check('авто в обох файлах: 500 + 300 = 800, а не затирання', JSON.stringify(bb()) === JSON.stringify([[1000.5, 800, 700], [1000.5, 500, 0], [0, 300, 700]]), JSON.stringify(bb()));
  check('у хмарі обидва парки', c0()._meta[W2].parks.trad.total === 1500.5 && c0()._meta[W2].parks.rent.total === 1000 && c0()[W2].BC2222BB.income === 800, JSON.stringify(c0()));
  ev(w, "showView('branding')"); await sleep(100);
  const sh2 = ev(w, "document.querySelector('#branding .br-grand').textContent").replace(/\s/g, ' ');
  check('розрахунок як був: разом 2 500,50, водіям 50% = 1 250,25', /Разом брендування: 2.500,50/.test(sh2) && /1.250,25/.test(sh2), sh2);
  await brand('trad', [['BC1111AA', '1100']]);
  check('повторний файл традиційного замінює лише традиційний', JSON.stringify(bb()) === JSON.stringify([[1100, 300, 700], [1100, 0, 0], [0, 300, 700]]), JSON.stringify(bb()));
  u = await brand('trad', [['BC2222BB', '300'], ['BC3333CC', '700']]);
  check('той самий файл в інший парк — відмова, нічого не змінено', u.dup === 'rent' && bb()[0][0] === 1100, JSON.stringify(u));
  ev(w, "window.__p=brandParseCampaignCsv(window.__csv)"); check('переплутаний парк розпізнано', ev(w, "JSON.stringify(brandWrongPark({weeks:{'2026-10-26':{BC3333CC:700}}},'trad'))") === '["BC3333CC"]' && ev(w, "brandWrongPark({weeks:{'2026-10-26':{BC3333CC:700}}},'rent')") === null);
  ev(w, "showView('branding')"); await sleep(100);
  const bh = ev(w, "document.getElementById('branding').textContent");
  check('екран: дві кнопки, обидві плашки, разом 2 100', /Традиційний парк/.test(bh) && /Орендний парк/.test(bh) && /Bolt, традиційний парк: 1 авто/.test(bh) && /Bolt, орендний парк: 2 авто/.test(bh) && /2.100,00/.test(bh), bh.slice(0, 900));
  PUB.length = 0;
  ev(w, "window._boltBrand['2026-09-07']={BC1111AA:{income:900,src:'file'}}"); check('старі тижні без позначки — традиційний', ev(w, "boltBrandReal('2026-09-07','BC1111AA','trad')") === 900 && ev(w, "boltBrandReal('2026-09-07','BC1111AA','rent')") === 0);

  console.log('Збої');
  BAD.rent = true; await day(D1); await sleep(2600);
  let st = ev(w, "document.getElementById('boltStat').textContent");
  check('орендний парк не відповів: його цифри лишились, є попередження', net(D1, 'rent') === 900 && net(D1, 'all') === 2250 && /орендний парк не відповів/.test(st), net(D1, 'rent') + ' ' + st);
  BAD.rent = false; BAD.trad = true; await day(D1); await sleep(2600); st = ev(w, "document.getElementById('boltStat').textContent");
  check('традиційний не відповів: його цифри лишились, є попередження', net(D1, 'trad') === 1350 && /традиційний парк не відповів/.test(st), net(D1, 'trad') + ' ' + st);
  BAD.trad = false;
  ev(w, "(function(){var d=DAYS['" + D2 + "'];DAYS['" + D2 + "']=_stripDay(d);})()");
  check('полегшений день: ті самі суми по парках', net(D2, 'all') === 2250 && net(D2, 'trad') === 1350 && net(D2, 'rent') === 900, [net(D2, 'all'), net(D2, 'trad'), net(D2, 'rent')].join());
  check('без помилок JS і без запасного режиму фільтра', !s.errs.length && !PV.length, s.errs.concat(PV).join(' | '));

  console.log('Два акаунти Uklon');
  U.on = true; const D3 = '2026-10-29'; await day(D3);
  st = ev(w, "document.getElementById('boltStat').textContent");
  check('суми: Усі 750+900 Bolt + 600+1100 Uklon; трад 1350; оренда 2000', net(D3, 'all') === 3350 && net(D3, 'trad') === 1350 && net(D3, 'rent') === 2000, [net(D3, 'all'), net(D3, 'trad'), net(D3, 'rent')].join() + ' ' + st);
  const o3 = JSON.parse(drv(D3, 'all', 'Олег')), y3 = JSON.parse(drv(D3, 'all', 'Юрій'));
  check('Олег у двох парках Uklon: 300 + 200, один рядок', o3.u_net === 500 && o3.u_orders === 3 && o3.rp.net === 500 && o3.rp.u_net === 200 && o3.park === 'both', JSON.stringify(o3.rp));
  check('Юрій лише в орендному Uklon', y3.park === 'rent' && y3.rp.net === 900 && y3.plate_norm === 'BC5555EE', JSON.stringify([y3.park, y3.rp, y3.plate_norm]));
  ev(w, "rptMode='range';rptFrom='" + D3 + "';rptTo='" + D3 + "';rptDrvKeys=[rpt_toks('Олег Коваль').join('|')];renderReportOut()");
  const p3 = JSON.parse(ev(w, 'JSON.stringify(window._pctData)'));
  check('виплата Олегу: 375 Bolt + 300 Uklon, без орендних', p3.net === 675 && p3.uOrd === 2 && p3.bComp === 5, JSON.stringify(p3));
  PUB.length = 0; await ev(w, "publishWeekCore('2026-10-26')");
  check('кабінет водіїв: Uklon Олега 300', PUB.some(r => r.driver_id === 'd2' && r.day === D3 && r.uklon_net === 300), JSON.stringify(PUB.filter(r => r.day === D3)));
  U.rent = false; await day(D3); await sleep(300); st = ev(w, "document.getElementById('boltStat').textContent");
  check('орендний Uklon не відповів: цифри лишились + попередження', net(D3, 'rent') === 2000 && /Uklon: орендний парк не відповів/.test(st), net(D3, 'rent') + ' ' + st);
  U.rent = true; U.trad = false; await day(D3); await sleep(300); st = ev(w, "document.getElementById('boltStat').textContent");
  check('традиційний Uklon не відповів: цифри лишились', net(D3, 'trad') === 1350 && /Uklon: традиційний парк не відповів/.test(st), net(D3, 'trad') + ' ' + st); U.trad = true;
  ev(w, "DAYS['" + D3 + "']=_stripDay(DAYS['" + D3 + "'])");
  check('полегшений день: ті самі суми', net(D3, 'all') === 3350 && net(D3, 'trad') === 1350 && net(D3, 'rent') === 2000, [net(D3, 'all'), net(D3, 'trad'), net(D3, 'rent')].join());
  ev(w, "window._park='rent';showView('status')"); await sleep(400);
  check('статус: авто в обох парках видно в орендному, де водій на лінії', ev(w, "/BC5555EE[\\s\\S]*Вільний/.test(document.getElementById('status').innerHTML)")); ev(w, "window._park='all'");
  await ev(w, 'uklonRefresh()');
  const ub = (p, m) => ev(w, `uklonBrandReal('2026-10-26','${p}','${m}')`);
  check('брендування Uklon: 2000 разом, у кабінет водія лише 1250', ub('BC1111AA', 'all') === 2000 && ub('BC1111AA', 'trad') === 1250 && ub('BC5555EE', 'trad') === 0);
  U.rent = false; await ev(w, 'uklonRefresh()');
  check('орендний не відповів: його брендування лишилось (1500+750, 1000)', ub('BC1111AA', 'all') === 2250 && ub('BC5555EE', 'rent') === 1000, [ub('BC1111AA', 'all'), ub('BC5555EE', 'rent')].join()); U.rent = true;
  check('без помилок JS', !s.errs.length && !PV.length, s.errs.concat(PV).join(' | '));

  console.log('Сервер /api/bolt');
  const os = require('os'), path = require('path'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'api-'));
  fs.writeFileSync(tmp + '/package.json', '{"type":"module"}');
  const API = path.join(path.dirname(path.resolve(FILE)), 'api'); fs.readdirSync(API).forEach(f => fs.copyFileSync(path.join(API, f), path.join(tmp, f)));
  process.env.BOLT_CLIENT_ID = process.env.BOLT_CLIENT_SECRET = 'x'; delete process.env.REQUIRE_AUTH;
  let deny = 0, busy = 0; process.env.BOLT_RETRY_MS = '5';
  global.fetch = async (u, o) => { u = String(u); let j = { access_token: 't' };
    if (/getFleetOrders/.test(u)) { const b = JSON.parse(o.body); j = busy-- > 0 ? { code: 1005, message: 'TOO_MANY_REQUESTS' } : b.company_id === deny ? { code: 498810, message: 'COMPANY_NOT_ALLOWED' } : { code: 0, data: { company_id: b.company_id, orders: [{ order_reference: 'r' + b.company_id, order_status: 'finished' }] } }; }
    if (/getOnlineDrivers|getDrivers/.test(u)) { const b = JSON.parse(o.body); const rent = b.company_id === 387814; j = b.company_id === deny ? { code: 498810, message: 'COMPANY_NOT_ALLOWED' } : { code: 0, data: { drivers: /Online/.test(u) ? [{ uuid: rent ? 'b' : 'a', first_name: rent ? 'Р' : 'Т', vehicle: { registration_number: rent ? 'R' : 'T' }, current_state: { code: 'waiting' } }] : [] } }; }
    return { ok: true, status: 200, json: async () => j, text: async () => JSON.stringify(j) }; };
  const call = async (f, query) => { const m = await import(path.join(tmp, f)); let body; const res = { setHeader() {}, status() { return this; }, send(b) { body = b; return this; } }; console.warn = () => {}; await m.default({ query, headers: {}, url: '' }, res); return JSON.parse(body); };
  let j = await call('bolt.js', { date: D1 });
  check('обидва парки, кожна поїздка з _park', j.orders.orders.map(o => o._park + o.order_reference).join() === 'tradr25859,rentr387814', JSON.stringify(j));
  j = await call('bolt.js', { date: D1, park: 'trad' }); check('?park=trad — лише традиційний', j.orders.orders.length === 1 && !j.parks.rent);
  busy = 4; j = await call('bolt.js', { date: D1 }); check('Bolt просить зачекати (1005): повтор, обидва парки на місці', j.parks.trad.ok && j.parks.rent.ok && j.orders.orders.length === 2, JSON.stringify(j.parks)); busy = 0;
  deny = 387814; j = await call('bolt.js', { date: D1 }); check('немає доступу до орендного: традиційний працює, причина в parks', j.ok && j.orders.orders.length === 1 && /498810/.test(j.parks.rent.error));
  j = await call('bolt-status.js', {}); check('статус: те саме', j.ok && j.drivers.length === 1 && !j.parks.rent.ok);
  deny = 0; j = await call('bolt-status.js', {}); check('статус: обидва парки', j.drivers.map(d => d.park).sort().join() === 'rent,trad');
  console.log('Сервер /api/uklon');
  const E = process.env; E.UKLON_CLIENT_ID = 'a'; E.UKLON_CLIENT_SECRET = 'a'; E.UKLON_FLEET_ID = 'F1';
  const F12 = [{ id: 'F1', fleet_type: 'Commercial' }, { id: 'F2', name: 'Оренда', fleet_type: 'Rental' }]; let fleets = [F12[0]], deny2 = '', badKey = false, tk = '';
  global.fetch = async (u, o) => { u = String(u); let j = {}, okk = true; const F = (u.match(/F\d/) || [])[0];
    if (/api\/auth/.test(u)) { tk = /client_id=b/.test(o.body) ? 'b' : 'a'; j = badKey && tk === 'b' ? { message: 'api_key_incorrect' } : { access_token: 't' }; } else if (/account\/fleets/.test(u)) j = { items: tk === 'b' ? F12 : fleets };
    else if (F === deny2) { okk = false; j = { message: 'Forbidden' }; }
    else if (/drivers-orders/.test(u)) j = { items: [{ driver: { id: F, first_name: 'В' + F, last_name: 'П' }, total_orders_count: 1, profit: { total: { amount: 10000 }, order: { amount: 13000 } } }] };
    else if (/fleets\/orders/.test(u)) j = { items: [{ status: 'completed', driver: { fullName: 'В' + F + ' П' }, vehicle: { licencePlate: 'P' + F }, payment: {} }] };
    else if (/geolocation/.test(u)) j = { items: [{ status: 'Active', vehicle: { license_plate: 'P' + F }, driver: {} }] };
    else if (/bonus-programs/.test(u)) j = [{ id: 'p', name: 'Б', status: 'active' }];
    else if (/branding-periods/.test(u)) j = [{ calculation_id: 'c', period: { range: [1792962000, 1793566799] } }];
    else if (/calculations/.test(u)) j = { items: [{ vehicle: { license_plate: 'PX' }, bonus: { value: F === 'F1' ? 1250 : 750 }, driver: {} }] };
    return { ok: okk, status: okk ? 200 : 403, json: async () => j, text: async () => JSON.stringify(j) }; };
  j = await call('uklon.js', { date: D1 });
  check('орендного парку немає — як раніше, один парк без позначок', j.ok && j.count_drivers === 1 && !j.parks.rent && !('Парк' in j.uklon_agg[0]), JSON.stringify(j));
  fleets = F12; E.UKLON_RENT_CLIENT_ID = 'b'; E.UKLON_RENT_CLIENT_SECRET = 'b'; badKey = true;
  j = await call('uklon.js', { date: D1 }); check('старий ключ бачить обидва парки: невірні нові ключі не заважають', j.parks.rent.ok && j.count_drivers === 2, JSON.stringify(j.parks));
  fleets = [F12[0]]; badKey = false;
  E.UKLON_RENT_CLIENT_ID = 'b'; E.UKLON_RENT_CLIENT_SECRET = 'b';
  j = await call('uklon.js', { date: D1 });
  check('два акаунти: номер орендного парку знайдено сам, рядки позначені', j.uklon_agg.map(x => (x['Парк'] || 'trad') + x['Разом, грн']).join() === 'trad100.00,rent100.00' && j.uklon_trips[1]['Держ номер авто'] === 'PF2', JSON.stringify(j));
  j = await call('uklon.js', { date: D1, park: 'trad' }); check('?park=trad (кабінет водіїв) — лише традиційний', j.count_drivers === 1 && !j.parks.rent);
  j = await call('uklon.js', { fleets: '1' }); check('?fleets=1 показує тип парку', j.accounts.rent.using === 'F2' && j.accounts.rent.fleets[1].type === 'Rental');
  j = await call('uklon-status.js', {}); check('статус: обидва', j.drivers.map(d => d.park).join() === 'trad,rent', JSON.stringify(j));
  j = await call('uklon-branding.js', { weeks: '1' }); const cx = Object.values(j.weeks)[0].cars.PX; check('брендування: 1250 + 750 = 2000', cx.income === 2000 && cx.trad === 1250 && cx.rent === 750, JSON.stringify(j));
  deny2 = 'F2'; j = await call('uklon.js', { date: D1 }); check('відмова в орендному: традиційний працює', j.ok && j.count_drivers === 1 && /403/.test(j.parks.rent.error), JSON.stringify(j.parks));
  deny2 = ''; badKey = true; j = await call('uklon.js', { date: D1 }); check('старий ключ не бачить орендного, а новий невірний: традиційний працює, причину видно', j.count_drivers === 1 && /api_key_incorrect/.test(j.parks.rent.error), JSON.stringify(j.parks));
  console.log(`\nРезультат: ${pass} пройдено, ${fail} не пройдено`); w.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
