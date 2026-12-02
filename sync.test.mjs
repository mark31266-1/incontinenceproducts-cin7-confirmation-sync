import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickSale, buildPutBody, withNoteLine, isDone } from './sync.mjs';

test('withNoteLine appends the code to Comments once', () => {
  assert.equal(withNoteLine('', 'ABC'), 'Shopify confirmation: ABC');
  assert.equal(withNoteLine(null, 'ABC'), 'Shopify confirmation: ABC');
  assert.equal(withNoteLine('NDIS Type: plan \n', 'ABC'), 'NDIS Type: plan\nShopify confirmation: ABC');
  const once = withNoteLine('x', 'ABC');
  assert.equal(withNoteLine(once, 'ABC'), once);
});

test('isDone needs both the attribute and the comment', () => {
  const a = { AdditionalAttributes: { AdditionalAttribute5: 'ABC' }, Note: 'x' };
  assert.equal(isDone(a, 'ABC'), false);
  assert.equal(isDone({ ...a, Note: 'x\nShopify confirmation: ABC' }, 'ABC'), true);
});

test('pickSale matches the Reference exactly and ignores voided sales', () => {
  const rows = [
    { SaleID: 'a', CustomerReference: 'IP1000010', Status: 'ORDERED' },
    { SaleID: 'b', CustomerReference: 'IP100001', Status: 'VOIDED' },
    { SaleID: 'c', CustomerReference: 'IP100001', Status: 'ORDERING' },
  ];
  assert.equal(pickSale(rows, 'IP100001').SaleID, 'c');
  assert.equal(pickSale([], 'IP100001'), null);
  assert.equal(pickSale([rows[2], { ...rows[2], SaleID: 'd' }], 'IP100001'), null); // ambiguous -> skip
});

test('buildPutBody keeps the header and other attributes, drops nested parts', () => {
  const sale = {
    ID: 'x', Customer: 'A', CustomerID: 'y', Status: 'ORDERED',
    BillingAddress: { Line1: '1 St' },
    AdditionalAttributes: { AdditionalAttribute1: '4 Weekly', AdditionalAttribute5: '' },
    Order: { Lines: [] }, Invoices: [{}], Fulfilments: [{}],
  };
  const body = buildPutBody(sale, 'ABC123XYZ');
  assert.equal(body.Customer, 'A');
  assert.deepEqual(body.BillingAddress, { Line1: '1 St' });
  assert.equal(body.AdditionalAttributes.AdditionalAttribute1, '4 Weekly');
  assert.equal(body.AdditionalAttributes.AdditionalAttribute5, 'ABC123XYZ');
  assert.equal('Order' in body || 'Invoices' in body || 'Fulfilments' in body, false);
  assert.equal(body.Note, 'Shopify confirmation: ABC123XYZ');
  const noLine1 = buildPutBody({ ...sale, ShippingAddress: { DisplayAddressLine1: '1 St', Line1: '' } }, 'X');
  assert.equal('ShippingAddress' in noLine1, false); // Cin7 rejects an address without Line1
  assert.deepEqual(noLine1.BillingAddress, { Line1: '1 St' });
  assert.equal(sale.AdditionalAttributes.AdditionalAttribute5, ''); // input not mutated
});
