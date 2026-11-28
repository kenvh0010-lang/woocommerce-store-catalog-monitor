import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { normalizeWooProduct, runMonitor } from '../src/main.js';

test('WooCommerce monitor fetches public Store API, normalizes minor units, and tracks diffs', async () => {
  let phase = 1;
  const srv = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url.includes('page=2')) { res.end('[]'); return; }
    if (phase === 1) {
      res.end(JSON.stringify([
        { id: 10, sku: 'A-1', name: 'Mug', permalink: 'https://woo.test/p/mug', prices: { price: '1999', currency_code: 'USD', currency_minor_unit: 2 }, is_in_stock: true },
      ]));
    } else {
      res.end(JSON.stringify([
        { id: 10, sku: 'A-1', name: 'Mug', permalink: 'https://woo.test/p/mug', prices: { price: '1499', currency_code: 'USD', currency_minor_unit: 2 }, is_in_stock: false },
      ]));
    }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const mem = new Map();
  const deps = {
    kvs: { getValue: async (k) => mem.get(k), setValue: async (k, v) => mem.set(k, v) },
    validatePublicUrl: async (u) => ({ valid: true, url: u, hostname: 'woo.test' }),
    fetchPage: async (_u, p) => {
      const r = await fetch(`http://127.0.0.1:${port}/wp-json/wc/store/v1/products?page=${p}`);
      const json = await r.json();
      return { ok: r.ok, items: json.map(normalizeWooProduct) };
    },
    pushData: async () => ({ chargedCount: 1 }),
  };

  try {
    const r1 = await runMonitor({ storeUrls: ['https://woo.test'] }, deps);
    assert.equal(r1.pushed.length, 1);
    assert.equal(r1.pushed[0].eventType, 'new');
    assert.equal(r1.pushed[0].product.price, 19.99);

    phase = 2;
    const r2 = await runMonitor({ storeUrls: ['https://woo.test'] }, deps);
    assert.equal(r2.pushed[0].eventType, 'price_drop');
    assert.equal(r2.pushed[0].product.price, 14.99);
    assert.equal(r2.pushed[0].product.inStock, false);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});
