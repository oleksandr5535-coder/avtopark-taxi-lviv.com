// /api/bolt.js — тягне поїздки Bolt за день (getFleetOrders) з ПАГІНАЦІЄЮ.
//   /api/bolt?date=YYYY-MM-DD            -> сирі поїздки (як було, але всі сторінки)
//   /api/bolt?date=YYYY-MM-DD&summary=1  -> таблиця чистого по водіях (сума net_earnings)
//   ...&summary=1&json=1                 -> те саме у JSON
//   ...&park=trad | rent                 -> лише один парк (без параметра — обидва; кожна поїздка має _park)
// OAuth2 (client_credentials). Змінні оточення: BOLT_CLIENT_ID, BOLT_CLIENT_SECRET

import { parksFor } from './_parks.js';
const COMPANY_ID = 25859;   // традиційний парк (для діагностики ?probe=1)
const API = 'https://node.bolt.eu/fleet-integration-gateway/fleetIntegration/v1';

// дозволити функції працювати довше за дефолтні 10 c (щоб не падала на холодному старті)
export const maxDuration = 60;

// fetch із таймаутом, щоб завислий запит не валив усю функцію
async function fetchT(url, opts, ms) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms || 12000);
  try {
    return await fetch(url, Object.assign({}, opts, { signal: ac.signal }));
  } finally {
    clearTimeout(t);
  }
}

async function getToken() {
  const id = process.env.BOLT_CLIENT_ID, secret = process.env.BOLT_CLIENT_SECRET;
  if (!id || !secret) throw new Error('Немає BOLT_CLIENT_ID або BOLT_CLIENT_SECRET');
  const body = new URLSearchParams({
    client_id: id, client_secret: secret,
    grant_type: 'client_credentials', scope: 'fleet-integration:api',
  });
  const r = await fetchT('https://oidc.bolt.eu/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  }, 12000);
  const j = await r.json();
  if (!j.access_token) throw new Error('Токен не отримано: ' + JSON.stringify(j).slice(0, 200));
  return j.access_token;
}

function kyivOffsetSec(date) {
  const dtf = new Intl.DateTimeFormat('en-US', { timeZone:'Europe/Kyiv', hour12:false,
    year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit' });
  const p = dtf.formatToParts(date).reduce((a, x) => { a[x.type] = x.value; return a; }, {});
  const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return (asUTC - date.getTime()) / 1000;
}

const RETRY_MS = +process.env.BOLT_RETRY_MS || 1300;
const nap = ms => new Promise(r => setTimeout(r, ms));

async function fetchPage(company, token, start_ts, end_ts, offset, limit, trt) {
  const reqBody = {
    company_ids: [company], company_id: company,
    start_ts, end_ts, offset, limit,
  };
  if (trt) reqBody.time_range_filter_type = trt;   // напр. "price_review"
  const r = await fetchT(API + '/getFleetOrders', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(reqBody),
  }, 15000);
  const txt = await r.text();
  try { return JSON.parse(txt); }
  catch (e) { throw new Error('Bolt відповів не-JSON (' + r.status + '): ' + txt.slice(0, 160)); }
}

async function fetchAll(company, token, start_ts, end_ts, trt) {
  const limit = 1000;
  let offset = 0, all = [], meta = {}, total = null;
  for (let guard = 0; guard < 50; guard++) {
    // 1005 TOO_MANY_REQUESTS: Bolt просить зачекати — чекаємо й повторюємо (разом до ~20 с)
    let j = null;
    for (let t = 0; t < 6; t++) {
      j = await fetchPage(company, token, start_ts, end_ts, offset, limit, trt);
      if (!j || j.code !== 1005) break;
      if (t < 5) await nap(RETRY_MS * (t + 1));
    }
    // Bolt повертає помилку зі статусом 200 і ненульовим code — без цієї перевірки вона виглядала як «0 поїздок»
    if (j && j.code) throw new Error('Bolt ' + j.code + ' ' + (j.message || ''));
    const d = (j && j.data) ? j.data : {};
    const arr = Array.isArray(d.orders) ? d.orders : [];
    if (offset === 0) {
      meta = { company_id: d.company_id, company_name: d.company_name, total_orders: d.total_orders };
      total = (typeof d.total_orders === 'number') ? d.total_orders : null;
    }
    all = all.concat(arr);
    if (arr.length < limit) break;
    if (total != null && all.length >= total) break;
    offset += limit;
  }
  return { meta, orders: all };
}

// Поїздки одного парку за день. mode: merge (як портал) | none | price_review
async function fetchPark(company, token, start_ts, end_ts, mode) {
  if (mode === 'none') return fetchAll(company, token, start_ts, end_ts, null);
  if (mode === 'price_review') return fetchAll(company, token, start_ts, end_ts, 'price_review');
  // по черзі, а не разом: два парки паралельно впираються в ліміт запитів Bolt
  const cr = await fetchAll(company, token, start_ts, end_ts, null);
  const pr = await fetchAll(company, token, start_ts, end_ts, 'price_review');
  const prSet = new Set(pr.orders.map(o => o.order_reference));
  // беремо всі поїздки price_review (гроші за правильний день) + скасування зі створеного набору
  return { meta: pr.meta, orders: pr.orders.concat(cr.orders.filter(o => !prSet.has(o.order_reference) && o.order_status !== 'finished')) };
}

function r2(n) { return Math.round((n + Number.EPSILON) * 100) / 100; }

// Гроші рахуються ТІЛЬКИ по справді завершених поїздках.
// Bolt інколи віддає той самий заїзд двічі:
//   • запис зі статусом driver_did_not_respond, у якому вже є net_earnings,
//     і поруч finished з тими самими грошима (поїздку переприсвоїли);
//   • два finished з однаковим часом підтвердження ціни й однаковою сумою.
// Кабінет Bolt рахує такий заїзд один раз — робимо так само.
function earningOrders(orders) {
  const fin = orders.filter(o => o.order_status === 'finished');
  const seen = new Set();
  const out = [];
  for (const o of fin) {
    const op = o.order_price || {};
    // ключ заїзду: час підтвердження ціни + ціна + водій
    const key = [
      o.payment_confirmed_timestamp || o.order_created_timestamp || '',
      op.ride_price != null ? op.ride_price : '',
      o.driver_name || '',
    ].join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(o);
  }
  return out;
}

function summarize(orders) {
  orders = earningOrders(orders);
  const by = {};
  for (const o of orders) {
    const op = o.order_price || {};
    const name = o.driver_name || '—';
    const d = by[name] || (by[name] = { name, net: 0, gross: 0, cash: 0, disc: 0, cdisc: 0, comm: 0, orders: 0 });
    if (op.net_earnings != null) { d.net += op.net_earnings; d.orders += 1; }
    if (op.ride_price != null) d.gross += op.ride_price;
    if (op.commission != null) d.comm += op.commission;
    if (op.in_app_discount != null) d.disc += op.in_app_discount;
    if (op.cash_discount != null) d.cdisc += op.cash_discount;
    if (o.payment_method === 'cash' && op.ride_price != null && op.ride_price > 0) d.cash += op.ride_price;
  }
  const rows = Object.values(by).map(d => ({
    name: d.name, orders: d.orders,
    gross: r2(d.gross), net: r2(d.net), cash: r2(d.cash), disc: r2(d.disc), cdisc: r2(d.cdisc), comm: r2(d.comm),
    hand: r2(d.cash - d.cdisc),
  })).sort((a, b) => b.net - a.net);
  const tot = rows.reduce((a, r) => ({
    orders: a.orders + r.orders, gross: a.gross + r.gross, net: a.net + r.net, cash: a.cash + r.cash,
  }), { orders: 0, gross: 0, net: 0, cash: 0 });
  return { rows, tot: { orders: tot.orders, gross: r2(tot.gross), net: r2(tot.net), cash: r2(tot.cash) } };
}

function htmlTable(dateStr, sum, totalOrders) {
  const f = n => n.toLocaleString('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const rows = sum.rows.map(r => '<tr><td>' + r.name + '</td><td class=r>' + r.orders + '</td><td class=r>' + f(r.gross) + '</td><td class=r>' + f(r.comm) + '</td><td class=r><b>' + f(r.net) + '</b></td><td class=r>' + f(r.cash) + '</td><td class=r>' + f(r.cdisc) + '</td><td class=r><b>' + f(r.hand) + '</b></td></tr>').join('');
  return '<!doctype html><meta charset=utf-8><title>Bolt чисте ' + dateStr + '</title>'
    + '<style>body{font:14px/1.5 system-ui;margin:24px;color:#1a1c22}h2{margin:0 0 4px}p{color:#666;margin:0 0 16px;max-width:760px}'
    + 'table{border-collapse:collapse;width:100%;max-width:760px}th,td{padding:7px 10px;border-bottom:1px solid #eee;text-align:left}'
    + '.r{text-align:right;font-variant-numeric:tabular-nums}thead th{border-bottom:2px solid #ccc;font-size:12px;color:#666}'
    + 'tfoot td{border-top:2px solid #ccc;font-weight:700}</style>'
    + '<h2>Bolt · чисте по водіях · ' + dateStr + '</h2>'
    + '<p>Усього записів-замовлень: ' + totalOrders + '. «Чисте» = сума net_earnings із getFleetOrders (поїздки). Промо та відшкодування автопарку сюди НЕ входять — це окремі суми.</p>'
    + '<table><thead><tr><th>Водій</th><th class=r>Поїздок</th><th class=r>Валове</th><th class=r>Комісія</th><th class=r>Чисте</th><th class=r>Готівка</th><th class=r>Знижка(гот)</th><th class=r>На руки</th></tr></thead>'
    + '<tbody>' + rows + '</tbody>'
    + '<tfoot><tr><td>РАЗОМ</td><td class=r>' + sum.tot.orders + '</td><td class=r>' + f(sum.tot.gross) + '</td><td class=r></td><td class=r>' + f(sum.tot.net) + '</td><td class=r>' + f(sum.tot.cash) + '</td><td class=r></td><td class=r></td></tr></tfoot>'
    + '</table>';
}

import { requireStaff } from './_auth.js';
import { kyivDayRange } from './_day.js';
export default async function handler(req, res) {
  if (!(await requireStaff(req, res))) return;
  try {
    // ===== ДІАГНОСТИКА: ?probe=1 — перебирає ймовірні методи Fleet API =====
    if (req.query && req.query.probe) {
      const token = await getToken();
      const now = Math.floor(Date.now()/1000);
      const weekAgo = now - 7*24*3600;
      const bases = [
        'https://node.bolt.eu/fleet-integration-gateway/fleetIntegration/v1',
        'https://node.bolt.eu/fleet-integration-gateway/fleetIntegration/v2',
      ];
      const methods = [
        'getFleetOrders','getDrivers','getDriversByDateRange','getVehicles',
        'getCompanyState','getFleetState','getCompanyBalance','getBalance',
        'getDriverEarnings','getEarnings','getCompanyEarnings','getFleetEarnings',
        'getCompensations','getBonuses','getPayouts','getInvoices',
        'getFleetEngagementData','getDriverEngagementData','getCampaigns',
        'getCommission','getCommissionInvoices','getEngagementData',
      ];
      const body = {
        company_ids:[COMPANY_ID], company_id:COMPANY_ID,
        start_ts:weekAgo, end_ts:now,
        start_date:new Date(weekAgo*1000).toISOString().slice(0,10),
        end_date:new Date(now*1000).toISOString().slice(0,10),
        offset:0, limit:10,
      };
      const rows = [];
      for (const base of bases) {
        for (const m of methods) {
          const url = base + '/' + m;
          let status='?', snippet='';
          try {
            const r = await fetchT(url, { method:'POST', headers:{'Authorization':'Bearer '+token,'Content-Type':'application/json'}, body:JSON.stringify(body) }, 9000);
            status = r.status;
            const txt = await r.text();
            snippet = txt.slice(0, 240).replace(/</g,'&lt;');
          } catch (e) { status='ERR'; snippet=(e.message||'').slice(0,120); }
          rows.push({ ver: base.endsWith('v2')?'v2':'v1', method:m, status, snippet });
        }
      }
      const esc = s => String(s);
      const html = '<html><head><meta charset="utf-8"><style>body{font:13px monospace;padding:14px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:4px 6px;vertical-align:top}th{background:#eee}.ok{background:#e7f7e7}.no{background:#f7e7e7}.snip{color:#333;max-width:640px;word-break:break-all}</style></head><body>'
        + '<h3>Bolt Fleet API — перебір методів (шукаємо брендування/бонуси/компенсації)</h3>'
        + '<p>Статус 200 = метод існує й відповів. Дивись у "відповідь" на поля bonus/compensation/campaign/branding.</p>'
        + '<table><thead><tr><th>API</th><th>Метод</th><th>Статус</th><th>Відповідь (початок)</th></tr></thead><tbody>'
        + rows.map(r => '<tr class="'+(String(r.status)==='200'?'ok':'no')+'"><td>'+r.ver+'</td><td>'+r.method+'</td><td>'+esc(r.status)+'</td><td class=snip>'+esc(r.snippet)+'</td></tr>').join('')
        + '</tbody></table></body></html>';
      res.setHeader('Content-Type','text/html; charset=utf-8');
      return res.status(200).send(html);
    }

    let dateStr = (req.query && req.query.date) ? String(req.query.date) : null;
    if (!dateStr) {
      const p = new Intl.DateTimeFormat('en-CA', { timeZone:'Europe/Kyiv', year:'numeric', month:'2-digit', day:'2-digit' }).formatToParts(new Date());
      const g = t => p.find(x => x.type === t).value;
      dateStr = g('year')+'-'+g('month')+'-'+g('day');
    }
    const { from: start_ts, to: end_ts } = kyivDayRange(dateStr);   // з урахуванням переходу на зимовий/літній час

    const token = await getToken();

    // ВІДНЕСЕННЯ ДО ДНЯ ЯК У BOLT (за замовчуванням, mode=merge):
    //  - завершені поїздки — за днем фіналізації ціни (price_review), як портал;
    //  - скасування/відмови — за днем створення (щоб не загубились).
    // ?trt=none -> лише за часом створення; ?trt=price_review -> лише фіналізація.
    let mode = 'merge';
    if (req.query && req.query.trt !== undefined) {
      const q = String(req.query.trt);
      mode = (q === 'none' || q === 'created' || q === '') ? 'none' : (q === 'price_review' ? 'price_review' : 'merge');
    }
    // Кожен парк тягнемо окремо: якщо один не відповів, другий усе одно показуємо.
    const parks = {}; let meta = {}, orders = [];
    for (const p of parksFor(req.query && req.query.park)) {
      try {
        const r = await fetchPark(p.id, token, start_ts, end_ts, mode);
        parks[p.park] = { ok: true, company_id: p.id, company_name: r.meta.company_name || null, orders: r.orders.length };
        if (!meta.company_id) meta = { company_id: r.meta.company_id, company_name: r.meta.company_name };
        orders = orders.concat(r.orders.map(o => Object.assign({}, o, { _park: p.park })));
      } catch (e) {
        parks[p.park] = { ok: false, company_id: p.id, error: e.message };
      }
    }
    if (!Object.values(parks).some(x => x.ok)) throw new Error(Object.values(parks).map(x => x.error).join('; '));
    meta.total_orders = orders.length;

    if (req.query && req.query.driver) {
      const q = String(req.query.driver).toLowerCase();
      const list = orders.filter(o => (o.driver_name || '').toLowerCase().indexOf(q) >= 0)
        .sort((a, b) => (a.order_created_timestamp || 0) - (b.order_created_timestamp || 0));
      const fmtT = ts => ts ? new Date(ts * 1000).toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
      const n = v => (v == null) ? '' : (Math.round(v * 100) / 100).toLocaleString('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const paid = new Set(earningOrders(list).map(o => o.order_reference));
      let sumNet = 0, cnt = 0, skipped = 0, skippedSum = 0;
      const rows = list.map(o => {
        const p = o.order_price || {};
        const counted = paid.has(o.order_reference);
        if (counted && p.net_earnings != null) { sumNet += p.net_earnings; cnt++; }
        else if (p.net_earnings != null) { skipped++; skippedSum += p.net_earnings; }
        return '<tr><td>' + fmtT(o.order_created_timestamp) + '</td><td>' + fmtT(o.payment_confirmed_timestamp) + '</td><td>' + (o.order_status || '') + '</td><td>' + ((o.category_info && o.category_info.name) || '') + '</td><td class=r>' + n(p.ride_price) + '</td><td class=r>' + n(p.commission) + '</td><td class=r><b>' + n(p.net_earnings) + '</b></td><td class=r>' + n(p.in_app_discount) + '</td><td class=r>' + n(p.booking_fee) + '</td><td class=r>' + n(p.cancellation_fee) + '</td><td class=r>' + n(p.tip) + '</td><td>' + (o.payment_method || '') + '</td></tr>';
      }).join('');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(200).send('<!doctype html><meta charset=utf-8><title>' + q + ' ' + dateStr + '</title>'
        + '<style>body{font:12px/1.4 system-ui;margin:16px}h2{margin:0 0 8px}table{border-collapse:collapse}td,th{border:1px solid #ddd;padding:4px 7px;white-space:nowrap}.r{text-align:right;font-variant-numeric:tabular-nums}thead th{background:#f3f3f3;font-size:11px}tfoot td{font-weight:700;border-top:2px solid #999}</style>'
        + '<h2>' + list.length + ' замовлень · ' + dateStr + ' · чисте (net!=null): ' + n(sumNet) + ' у ' + cnt + ' записах</h2>'
        + '<table><thead><tr><th>Створено</th><th>Підтв.ціни</th><th>Статус</th><th>Категорія</th><th class=r>Ціна</th><th class=r>Комісія</th><th class=r>Чисте</th><th class=r>Знижка(дод)</th><th class=r>Бронь</th><th class=r>Скасув.</th><th class=r>Чайові</th><th>Оплата</th></tr></thead><tbody>'
        + rows + '</tbody><tfoot><tr><td colspan=6>РАЗОМ чисте</td><td class=r>' + n(sumNet) + '</td><td colspan=5></td></tr></tfoot></table>');
    }

    if (req.query && req.query.summary) {
      const sum = summarize(orders);
      if (req.query.json) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        return res.status(200).send(JSON.stringify({ ok: true, date: dateStr, total_orders: meta.total_orders, rows: sum.rows, tot: sum.tot }));
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(200).send(htmlTable(dateStr, sum, meta.total_orders != null ? meta.total_orders : orders.length));
    }

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(200).send(JSON.stringify({
      ok: true, date: dateStr, start_ts, end_ts, parks,
      orders: { company_id: meta.company_id, company_name: meta.company_name,
        total_orders: meta.total_orders, fetched: orders.length, orders },
    }));
  } catch (err) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(200).send(JSON.stringify({ ok: false, error: err.message }));
  }
}
