import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { validatePublicUrl } from './url-guard.js';

const EVENT_NAME = 'product-event';

export function normalizeWooProduct(raw) {
  const p = raw && typeof raw === 'object' ? raw : {};
  const minor = Number.isInteger(p.prices?.currency_minor_unit) ? p.prices.currency_minor_unit : 2;
  const rawPrice = Number(p.prices?.price ?? 0);
  const price = Number.isFinite(rawPrice) ? Number((rawPrice / (10 ** minor)).toFixed(minor)) : 0;
  return {
    id: String(p.id ?? ''),
    sku: String(p.sku ?? ''),
    name: String(p.name ?? ''),
    permalink: String(p.permalink ?? ''),
    currency: String(p.prices?.currency_code ?? 'USD'),
    price,
    inStock: Boolean(p.is_in_stock),
  };
}

export function diffCatalog(prevMap, items) {
  const nextMap = {};
  const events = [];
  for (const item of items) {
    if (!item.id) continue;
    nextMap[item.id] = item;
    const old = prevMap[item.id];
    if (!old) events.push({ eventType: 'new', product: item, previous: null });
    else if (item.price < old.price) events.push({ eventType: 'price_drop', product: item, previous: old });
    else if (item.price > old.price) events.push({ eventType: 'price_increase', product: item, previous: old });
    else if (!old.inStock && item.inStock) events.push({ eventType: 'restocked', product: item, previous: old });
    else if (old.inStock && !item.inStock) events.push({ eventType: 'out_of_stock', product: item, previous: old });
    else events.push({ eventType: 'unchanged', product: item, previous: old });
  }
  return { events, nextMap };
}

async function defaultFetchPage(baseUrl, page) {
  const origin = new URL(baseUrl).origin;
  const trimmedBase = String(baseUrl || '').replace(/\/+$/, '');
  const candidates = trimmedBase && trimmedBase !== origin
    ? [`${origin}/wp-json/wc/store/v1/products?per_page=100&page=${page}`, `${trimmedBase}/wp-json/wc/store/v1/products?per_page=100&page=${page}`]
    : [`${origin}/wp-json/wc/store/v1/products?per_page=100&page=${page}`];
  let lastErr = 'HTTP 500';
  for (const endpoint of candidates) {
    const res = await fetch(endpoint, {
      headers: { accept: 'application/json', 'user-agent': 'WooCatalogMonitor/1.0' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) { lastErr = `HTTP ${res.status}`; continue; }
    try {
      const json = await res.json();
      if (Array.isArray(json)) return { ok: true, items: json.map(normalizeWooProduct) };
      lastErr = 'invalid_json_array';
    } catch {
      lastErr = 'invalid_json';
    }
  }
  return { ok: false, error: lastErr, items: [] };
}

export async function runMonitor(rawInput, deps = {}) {
  const src = rawInput && typeof rawInput === 'object' ? rawInput : {};
  const urls = Array.isArray(src.storeUrls) ? src.storeUrls : [];
  const maxProducts = Math.max(1, Math.min(2000, Number(src.maxProductsPerStore) || 250));
  const onlyChanges = src.onlyChanges !== undefined ? Boolean(src.onlyChanges) : true;

  const validateUrl = deps.validatePublicUrl || validatePublicUrl;
  const fetchPage = deps.fetchPage || defaultFetchPage;
  const kvs = deps.kvs || { getValue: async () => undefined, setValue: async () => {} };
  const pushData = deps.pushData || (async () => ({ chargedCount: 1 }));
  const setValue = deps.setValue || (async () => {});

  const pushed = [];
  const summaries = [];

  for (const rawUrl of urls) {
    const g = await validateUrl(rawUrl);
    if (!g.valid) { summaries.push({ url: rawUrl, skipped: true, reason: g.reason }); continue; }

    const snapKey = `woo_${crypto.createHash('sha256').update(g.hostname).digest('hex').slice(0, 16)}`;
    const prevMap = (await kvs.getValue(snapKey)) || {};

    const items = [];
    let err = null;
    for (let page = 1; items.length < maxProducts; page++) {
      const pr = await fetchPage(g.url, page);
      if (!pr.ok) { err = pr.error; break; }
      if (!pr.items.length) break;
      for (const it of pr.items) {
        if (items.length >= maxProducts) break;
        items.push(it);
      }
      if (pr.items.length < 100) break;
    }

    if (err && !items.length) { summaries.push({ url: g.url, error: err }); continue; }
    const { events, nextMap } = diffCatalog(prevMap, items);
    let pushedCount = 0;
    for (const ev of events) {
      if (ev.eventType === 'unchanged' && onlyChanges) continue;
      const out = { domain: g.hostname, ...ev, checkedAt: new Date().toISOString() };
      const cr = await pushData(out, EVENT_NAME);
      const chargeLimitHit = Boolean(
        cr && (
          cr.eventChargeLimitReached === true ||
          (!('eventChargeLimitReached' in cr) && 'chargedCount' in cr && cr.chargedCount === 0)
        )
      );
      if (chargeLimitHit) break;
      pushed.push(out);
      pushedCount++;
    }
    await kvs.setValue(snapKey, nextMap);
    summaries.push({ url: g.url, fetchedProducts: items.length, pushedCount });
  }

  const output = { pushedEvents: pushed.length, stores: summaries };
  await setValue('OUTPUT', output);
  console.log(JSON.stringify(output));
  return { output, pushed };
}

async function runCli() {
  const { Actor } = await import('apify');
  await Actor.init();
  try {
    const input = await Actor.getInput();
    const kvs = await Actor.openKeyValueStore();
    const res = await runMonitor(input, {
      kvs,
      pushData: (item, ev) => Actor.pushData(item, ev),
      setValue: (k, v) => Actor.setValue(k, v),
    });
    Actor.log.info('Run summary', res.output);
    await Actor.exit();
  } catch (err) {
    Actor.log.error('Actor failed', { error: err?.message || String(err) });
    await Actor.fail(err?.message || String(err));
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runCli().catch((e) => { console.error(e); process.exitCode = 1; });
}
