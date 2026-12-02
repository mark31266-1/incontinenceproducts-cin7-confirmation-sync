// Near real time (checks every minute): copy each recent Shopify order's confirmation code (the "Confirmation #" on the
// thank-you page) into the Cin7 Core sale attribute "Shopify Confirmation", so it is searchable in Cin7.
import { pathToFileURL } from 'node:url';

const SHOP = process.env.SHOPIFY_SHOP || 'incontinenceproducts-com-au';
const API = '2026-10';
const CIN7 = 'https://inventory.dearsystems.com/ExternalApi/v2';
const ATTR = process.env.CIN7_ATTRIBUTE || 'AdditionalAttribute5'; // "Shopify Confirmation" in Sales Attributes
const LOOKBACK_HOURS = Number(process.env.LOOKBACK_HOURS || 6);
const DRY_RUN = process.env.DRY_RUN === 'true';
const GAP_MS = 1100; // Cin7 allows 60 calls a minute

// Sale-list rows -> the one live sale whose Reference is the Shopify order name, or null.
export function pickSale(rows, orderName) {
  const hits = (rows || []).filter((s) => s.CustomerReference === orderName && s.Status !== 'VOIDED');
  return hits.length === 1 ? hits[0] : null;
}

// Cin7's PUT /sale needs the sale header (it rejects a bare ID), so send the header back unchanged
// with only the attribute added. Lines, invoices and fulfilments are left out so they are not touched.
const NESTED = ['Quote', 'Order', 'Fulfilments', 'Invoices', 'CreditNotes', 'ManualJournals', 'Transactions', 'InventoryMovements', 'Attachments'];
export function buildPutBody(sale, code) {
  const body = Object.fromEntries(Object.entries(sale).filter(([k, v]) => !Array.isArray(v) && !NESTED.includes(k)));
  // Cin7 rejects a save whose address has no Line1 (some Shopify imports only fill the display lines).
  // Leaving the address out keeps it unchanged.
  for (const k of ['ShippingAddress', 'BillingAddress']) if (body[k] && !body[k].Line1) delete body[k];
  body.AdditionalAttributes = { ...sale.AdditionalAttributes, [ATTR]: code };
  body.Note = withNoteLine(sale.Note, code);
  return body;
}

// Also show the code in the sale's Comments ("Note" in the API), once.
export const noteLine = (code) => `Shopify confirmation: ${code}`;
export function withNoteLine(note, code) {
  const n = note || '';
  if (n.includes(noteLine(code))) return n;
  return n ? `${n.replace(/\s+$/, '')}\n${noteLine(code)}` : noteLine(code);
}

// True when the sale already has the code in both places.
export const isDone = (sale, code) => sale.AdditionalAttributes?.[ATTR] === code && (sale.Note || '').includes(noteLine(code));

function need(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing ${name} (add it under the repo's Settings > Secrets and variables > Actions)`);
  return v;
}

async function shopifyToken() {
  const res = await fetch(`https://${SHOP}.myshopify.com/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: need('SHOPIFY_CLIENT_ID'),
      client_secret: need('SHOPIFY_CLIENT_SECRET'),
    }),
  });
  if (!res.ok) throw new Error(`Shopify token request failed: ${res.status} ${await res.text()}`);
  return (await res.json()).access_token;
}

async function recentOrders(token) {
  const since = new Date(Date.now() - LOOKBACK_HOURS * 3600e3).toISOString();
  const query = `query($q: String!, $after: String) { orders(first: 100, after: $after, query: $q, sortKey: CREATED_AT) {
    pageInfo { hasNextPage endCursor } nodes { name confirmationNumber } } }`;
  const out = [];
  let after = null;
  do {
    const res = await fetch(`https://${SHOP}.myshopify.com/admin/api/${API}/graphql.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
      body: JSON.stringify({ query, variables: { q: `created_at:>='${since}'`, after } }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.errors) throw new Error(`Shopify API error ${res.status}: ${JSON.stringify(body.errors || body)}`);
    out.push(...body.data.orders.nodes);
    after = body.data.orders.pageInfo.hasNextPage ? body.data.orders.pageInfo.endCursor : null;
  } while (after);
  return out.filter((o) => o.confirmationNumber);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cin7(method, path, body) {
  for (let attempt = 0; ; attempt++) {
    await sleep(GAP_MS);
    const res = await fetch(`${CIN7}/${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'api-auth-accountid': need('CIN7_ACCOUNT_ID'),
        'api-auth-applicationkey': need('CIN7_API_KEY'),
      },
      body: body && JSON.stringify(body),
    });
    if ((res.status === 429 || res.status === 503) && attempt < 4) { await sleep(20000); continue; }
    const text = await res.text();
    if (!res.ok) throw new Error(`Cin7 ${method} ${path.split('?')[0]} failed: ${res.status} ${text.slice(0, 120)}`);
    return JSON.parse(text);
  }
}

// The repo is public, so logs show counts only: no order numbers, codes or customer data.
const RUN_MINUTES = Number(process.env.RUN_MINUTES || 0); // >0: keep checking every minute for this long
const finished = new Set(); // orders done (or left alone) during this run, not checked again
const failing = new Map(); // order name -> last error, retried every pass

async function pass() {
  const orders = (await recentOrders(await shopifyToken())).filter((o) => !finished.has(o.name));
  const tally = { set: 0, already: 0, notInCin7: 0, leftAlone: 0, failed: 0 };
  for (const o of orders) {
    try {
      const list = await cin7('GET', `saleList?Search=${encodeURIComponent(o.name)}&Limit=10`);
      const row = pickSale(list.SaleList, o.name);
      if (!row) { tally.notInCin7++; continue; } // not imported yet; the next pass tries again
      const sale = await cin7('GET', `sale?ID=${row.SaleID}&HideInventoryMovements=true`);
      const current = sale.AdditionalAttributes?.[ATTR];
      if (isDone(sale, o.confirmationNumber)) { tally.already++; finished.add(o.name); continue; }
      if (current && current !== o.confirmationNumber) { tally.leftAlone++; finished.add(o.name); continue; }
      if (DRY_RUN) { tally.set++; continue; }
      const saved = await cin7('PUT', 'sale', buildPutBody(sale, o.confirmationNumber));
      if (!isDone(saved, o.confirmationNumber)) throw new Error('attribute or comment did not save');
      tally.set++;
      finished.add(o.name);
      failing.delete(o.name);
    } catch (e) {
      failing.set(o.name, e.message.replace(/IP\d+|[A-Z0-9]{9}/g, '…').slice(0, 160));
      tally.failed++;
    }
  }
  if (orders.length || tally.failed) console.log(new Date().toISOString(), `${orders.length} to check:`, JSON.stringify(tally), DRY_RUN ? '(dry run)' : '');
}

async function main() {
  const stopAt = Date.now() + RUN_MINUTES * 60e3;
  do {
    const started = Date.now();
    try { await pass(); } catch (e) { console.error('pass failed:', e.message.slice(0, 200)); failing.set('_pass', e.message); }
    if (DRY_RUN || Date.now() + 60e3 > stopAt) break;
    await sleep(Math.max(0, 60e3 - (Date.now() - started)));
  } while (true);
  if (failing.size) {
    console.error(`${failing.size} still failing at the end of this run:`, [...new Set(failing.values())].join(' | '));
    process.exitCode = 1; // GitHub emails the repo owner on a failed run
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
