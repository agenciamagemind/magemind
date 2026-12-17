const assert = require('node:assert/strict');
const test = require('node:test');

const webhooks = import('../supabase/functions/_shared/tracking/webhooks.mjs');
const orders = import('../supabase/functions/_shared/tracking/cartpanda-orders.mjs');
const health = import('../supabase/functions/_shared/tracking/integration-health.mjs');
const cartpandaOrder = (fields = {}) => ({
  id: 4001, currency: 'BRL', total_price: '745,80', unformatted_total_price: 74580,
  test: 0, is_cartx_test: 1, payment_status: 3, payment_type: 'cc', no_of_installments: 12,
  payment_gateway: 'appmax', payment_gateway_id: '3001', source_name: 'checkout',
  shop: { cartxpayments_mode: 'production' },
  created_at: '2026-10-02 03:05:47', updated_at: '2026-10-02 03:07:48',
  payment: {
    gateway: 'appmax', status_id: 3, order_id: 4001, appmax_payment_id: '3001',
    updated_at: '2026-10-02 03:07:33'
  },
  line_items: [{ product_id: 21, quantity: 1, price: '697.90', title: 'Produto de exemplo' }],
  ...fields
});
const context = { manual_fees: true, receivedAt: '2026-10-02T06:08:00Z' };

test('Cartpanda keeps checkout source signals from relative URLs, conversion summaries and the signed hint', async () => {
  const {normalizeCartpanda,cartpandaWebhookAttribution}=await webhooks;
  const order=cartpandaOrder({
    landing_site:'/checkout?gclid=google-example&utm_source=',
    conversion_summary:{utm:{utmSource:'TikTok',utmCampaign:'novembro'},parameters:[{key:'ttclid',value:'tiktok-example'}]},
    referring_site:'https://www.tiktok.com/example',
    note_attributes:[{name:'sck',value:'mm_12345678-abcd-4def-8080-123456789abc'},{name:'cpf',value:'ignored-test-value'}]
  });
  const event=normalizeCartpanda(order,{...context,eventId:'fixture-origin'});
  assert.equal(event.tracking.utm_source,'TikTok');
  assert.equal(event.tracking.ttclid,'tiktok-example');
  assert.equal(event.tracking.gclid,'google-example');
  assert.equal(event.tracking.referrer_source,'tiktok');
  assert.equal(event.tracking.mm_click_id,'12345678-abcd-4def-8080-123456789abc');
  assert.equal(event.tracking.cpf,undefined);
  assert.equal(cartpandaWebhookAttribution({order}).tracking.utm_campaign,'novembro');
});

test('Cartpanda imports a real Appmax transaction with the legacy test flag', async () => {
  const { normalizeWebhook } = await webhooks;
  const event = await normalizeWebhook('cartpanda', { data: { order: cartpandaOrder() } }, context);
  assert.equal(event.status, 'paid');
  assert.equal(event.gross_amount_minor, 74580);
  assert.equal(event.items[0].amount_minor, 74580);
  assert.equal(event.payment_method, 'CREDIT_CARD');
  assert.equal(event.installments, 12);
  assert.equal(event.approved_at, '2026-10-02T06:07:33.000Z');
});

test('Cartpanda stores card orders before approval and distinguishes verified antifraud review', async () => {
  const { normalizeWebhook, cartpandaWebhookNeedsConfirmation } = await webhooks;
  const { cartpandaOrderSnapshot } = await orders;
  const approved = cartpandaOrder({ total_price: '1.291,00', unformatted_total_price: 129100 });
  const created = { ...approved, payment_status: 1, payment: { ...approved.payment, status_id: 1 } };
  const authorization = {
    ...created, payment_status: 2, paid_at: '2026-10-02 03:06:00', updated_at: '2026-10-02 03:06:00',
    payment: { ...created.payment, status_id: 2 }
  };
  const pending = await cartpandaOrderSnapshot(created, context);
  assert.equal(pending.status, 'pending');
  assert.equal(pending.money_components.payment_review, undefined);
  assert.equal(cartpandaWebhookNeedsConfirmation({ order: authorization }), false);
  const review = await normalizeWebhook('cartpanda', { order: authorization }, context);
  assert.equal(review.status, 'pending');
  assert.equal(review.money_components.payment_review, true);
  assert.equal(review.approved_at, null);
  assert.equal(review.gross_amount_minor, 129100);
  const paid = await cartpandaOrderSnapshot(approved, context);
  assert.equal(paid.order_id, review.order_id);
  assert.equal(paid.status, 'paid');
  assert.equal(paid.money_components.payment_review, undefined);
  assert.equal(paid.approved_at, '2026-10-02T06:07:33.000Z');
  assert.equal(await cartpandaOrderSnapshot({ ...authorization, test: 1 }, context), null);
  assert.equal(await cartpandaOrderSnapshot({ ...authorization, payment: null }, context), null);
  const pix = await cartpandaOrderSnapshot({ ...created, is_cartx_test: 0, payment_type: 'pix' }, context);
  assert.equal(pix.status, 'pending');
  assert.equal(pix.money_components.payment_review, undefined);
});

test('the Cartpanda webhook fallback queries the exact order and validates its identity', async () => {
  const { cartpandaOrderById } = await orders;
  const credentials = {slug:'loja-exemplo',token:'fake-token-123'};
  const order = await cartpandaOrderById(credentials, '4001', async (url, options) => {
    assert.equal(url.href, 'https://accounts.cartpanda.com/api/loja-exemplo/orders/4001');
    assert.equal(options.redirect, 'error');
    return Response.json({ order: cartpandaOrder() });
  });
  assert.equal(order.id, 4001);
  await assert.rejects(cartpandaOrderById(credentials, '4001', async () =>
    Response.json({ order: cartpandaOrder({ id: 4002 }) })), /identity mismatch/);
});

test('Appmax OrderPaid authorization does not approve the sale before antifraud clears', async () => {
  const { normalizeAppmax } = await webhooks;
  const data = {id:4001, status:'autorizado', total:1291, payment_type:'CreditCard',
    created_at:'2026-10-02 03:05:47', paid_at:'2026-10-02 03:06:00',
    products:[{sku:'21',name:'Produto de exemplo',quantity:1,price:1291}]};
  for(const event of ['OrderAuthorized','OrderPaid','order_paid']){
    const review=normalizeAppmax({ event,data },{...context,eventId:'appmax-review-'+event});
    assert.equal(review.status,'pending');
    assert.equal(review.approved_at,null);
    assert.equal(review.money_components.payment_review,true);
  }
  const paid=normalizeAppmax({event:'OrderPaid',data:{...data,status:'aprovado',updated_at:'2026-10-02 03:07:48'}},
    {...context,eventId:'appmax-approved'});
  assert.equal(paid.order_id,'4001');
  assert.equal(paid.status,'paid');
  assert.equal(paid.money_components.payment_review,undefined);
});

test('explicit tests, sandbox and unverified Cartpanda payments stay excluded', async () => {
  const { normalizeWebhook, isSyntheticWebhook } = await webhooks;
  for (const fields of [
    { test: 1 }, { is_test: true }, { shop: { cartxpayments_mode: 'sandbox' } },
    { payment_gateway_id: '0' }, { payment_gateway_id: '5001' },
    { payment: undefined }, { payment: { ...cartpandaOrder().payment, order_id: 4002 } },
    { payment: { ...cartpandaOrder().payment, test: true } },
    { payment: { ...cartpandaOrder().payment, status_id: 1 } }
  ]) {
    await assert.rejects(normalizeWebhook('cartpanda', { order: cartpandaOrder(fields) }, context), /Synthetic events/);
  }
  assert.equal(isSyntheticWebhook('appmax', { is_test: true }), true);
  assert.equal(isSyntheticWebhook('kiwify', { order: { test: '1' } }), true);
  assert.equal(isSyntheticWebhook('appmax', { is_cartx_test: 1 }), false);
});

test('Cartpanda recovery is stable across scans and skips confirmed synthetic orders', async () => {
  const { cartpandaOrderSnapshot } = await orders;
  const recovered = await cartpandaOrderSnapshot(cartpandaOrder(), context);
  const retried = await cartpandaOrderSnapshot(cartpandaOrder(), { ...context, receivedAt: '2026-10-03T12:00:00Z' });
  assert.deepEqual(retried, recovered);
  assert.equal(recovered.order_id, '4001');
  assert.equal(await cartpandaOrderSnapshot(cartpandaOrder({ test: 1 }), context), null);
});

test('a paid Cartpanda webhook with incomplete payment evidence requests API confirmation', async () => {
  const { cartpandaWebhookNeedsConfirmation, normalizeWebhook } = await webhooks;
  const { cartpandaOrderSnapshot } = await orders;
  const apiOrder = cartpandaOrder({ total_price: '636,22', unformatted_total_price: 63622 });
  const incompleteDelivery = { data: { order: { ...apiOrder, payment: undefined } } };
  assert.equal(cartpandaWebhookNeedsConfirmation(incompleteDelivery), true);
  await assert.rejects(normalizeWebhook('cartpanda', incompleteDelivery, context), /Synthetic events/);

  const verified = await cartpandaOrderSnapshot(apiOrder, context);
  assert.equal(verified.status, 'paid');
  assert.equal(verified.gross_amount_minor, 63622);
  assert.equal(verified.is_test, false);
  assert.equal(cartpandaWebhookNeedsConfirmation({ order: apiOrder }), false);
  assert.equal(cartpandaWebhookNeedsConfirmation({ test: 1, ...incompleteDelivery }), false);
  assert.equal(cartpandaWebhookNeedsConfirmation({ order: { ...apiOrder, test: 1, payment: undefined } }), false);
  assert.equal(cartpandaWebhookNeedsConfirmation({ order: { ...apiOrder, shop: { cartxpayments_mode: 'sandbox' }, payment: undefined } }), false);
  assert.equal(cartpandaWebhookNeedsConfirmation({ order: { ...apiOrder, id: '', payment: undefined } }), true);
});

test('Cartpanda requests a trusted order scan when a webhook cannot identify the order', async () => {
  const { normalizeWebhook } = await webhooks;
  const { queueCartpandaConfirmation } = await orders;
  const calls = [];
  const db = { async rpc(name, args) { calls.push({ name, args }); return { data: 'queued' }; } };
  const payload = { order: { payment_status: 3, utm: { utm_source: 'facebook' } } };
  await assert.rejects(normalizeWebhook('cartpanda', payload, context));
  assert.equal(await queueCartpandaConfirmation(db, { id: 'integration', connection_generation: 'generation' }, payload), 'queued');
  assert.deepEqual(calls, [{ name: 'tracking_request_cartpanda_sync', args: { i: 'integration', g: 'generation' } }]);
});

test('Cartpanda suppresses only legacy order review notifications', async () => {
  const { isCartpandaOrderReviewNotification } = await health;
  const review = { category: 'failure', integration_provider: 'cartpanda', incident_error_code: 'payload_incomplete' };
  assert.equal(isCartpandaOrderReviewNotification(review), true);
  assert.equal(isCartpandaOrderReviewNotification({ ...review, integration_error_code: 'provider_http_401' }), true);
  assert.equal(isCartpandaOrderReviewNotification({ ...review, incident_error_code: 'provider_http_401', integration_error_code: 'payload_incomplete' }), false);
  assert.equal(isCartpandaOrderReviewNotification({ ...review, integration_provider: 'kiwify' }), false);
  assert.equal(isCartpandaOrderReviewNotification({ ...review, category: 'sale' }), false);
});

test('Cartpanda can confirm a webhook before the periodic scan while respecting provider retries', async () => {
  const { cartpandaSyncDue } = await orders;
  const integration = { last_sync_at: '2026-11-25T17:03:00Z', sync_interval_seconds: 600 };
  const nextWorkerTick = new Date('2026-11-25T17:07:00Z');
  assert.equal(cartpandaSyncDue(integration, nextWorkerTick), false);
  assert.equal(cartpandaSyncDue({ ...integration, error_code: 'sync_requested' }, nextWorkerTick), true);
  assert.equal(cartpandaSyncDue({ ...integration, cartpanda_sync_requested_at: '2026-11-25T17:06:10Z' }, nextWorkerTick), true);
  assert.equal(cartpandaSyncDue({ ...integration, cartpanda_sync_requested_at: '2026-11-25T17:06:10Z', retry_after_at: '2026-11-25T17:08:00Z' }, nextWorkerTick), false);
  assert.equal(cartpandaSyncDue(integration, new Date('2026-11-25T17:13:00Z')), true);
  assert.equal(cartpandaSyncDue({ ...integration, sync_cursor: { cartpanda_orders: { page: 2 } } }, nextWorkerTick), true);
  assert.equal(cartpandaSyncDue({ ...integration, error_code: 'sync_requested', retry_after_at: '2026-11-25T17:08:00Z' }, nextWorkerTick), false);
  assert.equal(cartpandaSyncDue({ ...integration, error_code: 'rate_limit', retry_after_at: '2026-11-25T17:06:59Z' }, nextWorkerTick), true);
});

test('Cartpanda keeps a verified gateway approval newer than the order update', async () => {
  const {cartpandaOrderSnapshot}=await orders;
  const order=cartpandaOrder({updated_at:'2026-10-02 03:07:10'});
  const event=await cartpandaOrderSnapshot(order,context);
  assert.equal(event.status,'paid');
  assert.equal(event.approved_at,'2026-10-02T06:07:33.000Z');
  assert.equal(event.occurred_at,event.approved_at);
  assert.equal(event.money_components.timestamp_source,'payment_approval');
  assert.deepEqual(await cartpandaOrderSnapshot(order,{...context,receivedAt:'2026-10-04T06:08:00Z'}),event);
});

test('only the verified snapshot can recover an approval dated before the order', async () => {
  const {cartpandaOrderSnapshot}=await orders;
  const {normalizeWebhook}=await webhooks;
  const order=cartpandaOrder({paid_at:'2026-10-02 03:04:00'});
  await assert.rejects(normalizeWebhook('cartpanda',{order},context),/Invalid approval time/);
  const event=await cartpandaOrderSnapshot(order,context);
  assert.equal(event.approved_at,'2026-10-02T06:07:48.000Z');
  assert.equal(event.money_components.provider_approved_at,'2026-10-02T06:04:00.000Z');
  assert.equal(event.money_components.timestamp_source,'provider_update_invalid_approval');
  assert.equal(await cartpandaOrderSnapshot({...order,test:1},context),null);
});

test('Cartpanda recovery reads the requested page from the documented orders endpoint', async () => {
  const { cartpandaOrders } = await orders;
  const window = { from: '2026-10-01', to: '2026-10-03', page: 2 };
  const credentials = { slug: 'loja-exemplo', token: 'fake-token-123' };
  const receipt = await cartpandaOrders(credentials, window, async (url, options) => {
    assert.equal(url.origin + url.pathname, 'https://accounts.cartpanda.com/api/loja-exemplo/orders');
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      updated_at_min: window.from, updated_at_max: window.to, page: '2'
    });
    assert.equal(options.redirect, 'error');
    return Response.json({ orders: { data: [cartpandaOrder()], current_page: 2, last_page: 3 } });
  });
  assert.equal(receipt.hasNextPage, true);
  assert.equal(receipt.rows.length, 1);
  await assert.rejects(cartpandaOrders(credentials, window, async () =>
    Response.json({ orders: { data: [], current_page: 1, last_page: 1 } })), /Unexpected Cartpanda orders page/);
});
