# WooCommerce Store Catalog Monitor

Apify Store Pay-Per-Event actor that queries the official public WooCommerce Store API (`/wp-json/wc/store/v1/products`) and reports new products, price drops, price increases, restocks, and out-of-stock events.

## What it does

- Reads public HTTPS WooCommerce store endpoints with SSRF protection.
- Converts `currency_minor_unit` minor prices accurately into decimal prices.
- Diffs each run against the prior Key-Value Store snapshot and pushes `product-event` items.

## Local test

```bash
node --test test/actor.test.mjs
```
