const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const contracts = import('../supabase/functions/_shared/tracking/contracts.mjs');
const webhooks = import('../supabase/functions/_shared/tracking/webhooks.mjs');
const adapters = import('../supabase/functions/_shared/tracking/adapters.mjs');

const feeEditor = fs.readFileSync(require.resolve('../tracking-fees.js'), 'utf8');
const testFees = () => {
  const window = {};
  vm.runInNewContext(feeEditor, {window, document:{addEventListener(){}}});
  return window.MagemindTrackingFees;
};

function feeForm(method, values, tiers = []) {
  return {
    elements: {
      fee_method:{value:method},
      ...Object.fromEntries(Object.entries(values).map(([name,value]) => [name,{value}]))
    },
    querySelectorAll(selector) {
      if(selector==='[data-fee-tier]')return tiers.map(feeTier=>({dataset:{feeTier}}));
      return Object.keys(values).filter(name=>/^fee_installment_\d+_rate$/.test(name)).map(name=>({name}));
    }
  };
}

const minor = (value,scale) => {
  if(!value)return null;
  if(!/^\d+(,\d+)?$/.test(value))throw new Error('Invalid fixture amount');
  return Math.round(Number(value.replace(',','.'))*10**scale);
};
const persisted = (form,currency='BRL') => JSON.parse(JSON.stringify(testFees().read(form,currency,minor)));

test('card-only fees omit previously saved Pix rates and tiers',()=>{
  const form = feeForm('card',{
    fee_pix_rate:'6,48',fee_card_rate:'6,48',fee_card_fixed:'0,99',
    fee_installment_3_rate:'8,50',
    tier_0_min:'0',tier_0_max:'20',fee_tier_0_pix_rate:'1,00',
    tier_1_min:'25',tier_1_max:'50',fee_tier_1_card_rate:'7,00',fee_tier_1_pix_rate:'2,00'
  },['0','1']);
  assert.deepEqual(persisted(form),{
    card:{rate_bps:648,amount_minor:99},installments:{3:{rate_bps:850,amount_minor:99}},
    tiers:[{min_minor:2500,max_minor:5000,card:{rate_bps:700,amount_minor:0}}]
  });
});

test('Pix excludes dormant card inputs while both methods retain different amounts',()=>{
  const pix = feeForm('pix',{fee_pix_rate:'1,00',fee_pix_fixed:'0,99',fee_card_rate:'invalid',fee_installment_2_rate:'invalid'});
  assert.deepEqual(persisted(pix),{pix:{rate_bps:100,amount_minor:99},installments:{},tiers:[]});
  const both = feeForm('both',{fee_pix_rate:'0',fee_pix_fixed:'0,99',fee_card_rate:'6,48',fee_card_fixed:'1,50'});
  assert.deepEqual(persisted(both),{pix:{rate_bps:0,amount_minor:99},card:{rate_bps:648,amount_minor:150},installments:{},tiers:[]});
  assert.throws(()=>persisted(feeForm('both',{fee_pix_rate:'1'})),/Preencha uma taxa para Pix e outra para Cartão/);
  assert.throws(()=>persisted(feeForm('card',{fee_pix_rate:'1'})),/meio de pagamento selecionado/);
});

test('editing restores Pix, card or both from the saved payment schedule',()=>{
  const fees=testFees();
  const tariff={rate_bps:648,amount_minor:0};
  for(const [method,schedule] of [
    ['pix',{pix:tariff}],
    ['card',{card:tariff}],
    ['card',{installments:{2:tariff}}],
    ['both',{pix:tariff,card:tariff}],
    ['both',{card:tariff,tiers:[{min_minor:0,max_minor:20,pix:tariff}]}]
  ]){
    const methodInput={};
    const fields={querySelector:()=>methodInput,querySelectorAll:()=>[]};
    fees.fill({querySelector:selector=>selector==='[data-fee-editor]'?fields:null},'','BRL',schedule);
    assert.equal(methodInput.value,method);
    assert.match(fields.innerHTML,new RegExp('data-fee-tab="'+method+'" aria-pressed="true"'));
    assert.equal((fields.innerHTML.match(/aria-pressed="true"/g)||[]).length,1);
  }
});

test('normalized order preserves a valid installment count only for card payments', async () => {
  const {validateOrder} = await contracts;
  const time = new Date(Date.now() - 60_000).toISOString();
  const input = {
    schema_version: '1', event_id: 'evt-test', order_id: 'test-order', status: 'paid',
    currency: 'BRL', amount_scale: 2, gross_amount_minor: 10000, refunded_amount_minor: 0,
    is_test: true, created_at: time, approved_at: time, occurred_at: time,
    items: [{external_product_id: 'test', name: 'Produto', amount_minor: 10000, quantity: 1}]
  };
  const card = validateOrder({...input, payment_method: 'cc', installments: '12'});
  assert.equal(card.payment_method, 'CREDIT_CARD');
  assert.equal(card.installments, 12);
  assert.deepEqual(card.money_components, {payment_method: 'CREDIT_CARD', installments: 12});
  assert.equal(validateOrder(card).money_components.installments, 12);
  for (const count of [0, 61, -1, 2.5, '12x', true, null]) {
    assert.equal(validateOrder({...input, payment_method: 'card', installments: count}).installments, undefined);
  }
  assert.equal(validateOrder({...input, payment_method: 'pix', installments: 12}).money_components.installments, undefined);
});

test('Appmax card and Kirvano use their documented installment fields', async () => {
  const {normalizeAppmax, normalizeKirvano} = await webhooks;
  const created = '2026-11-19T13:00:00Z';
  const approved = '2026-11-19T13:05:00Z';
  const context = {eventId: 'test-webhook', isTest: true, manual_fees: true};
  const appmax = normalizeAppmax({
    event: 'order_approved', event_type: 'order',
    data: {
      order_id: 'appmax-test', total: 100, paid_at: approved, created_at: created,
      products: [{sku: 'test', name: 'Produto', price: 100, quantity: 1}],
      payment_info: {credit_card: {installments: 12}}
    }
  }, context);
  assert.equal(appmax.installments, 12);
  assert.equal(appmax.payment_method, 'CREDIT_CARD');
  assert.equal(appmax.money_components.manual_fees, true);
  const kirvano = normalizeKirvano({
    event: 'SALE_APPROVED', sale_id: 'kirvano-test', created_at: created,
    payment_method: 'CREDIT_CARD', payment: {finished_at: approved, installments: 5},
    total_price: '100,00', products: [{id: 'test', name: 'Produto', price: '100,00'}]
  }, context);
  assert.equal(kirvano.money_components.installments, 5);
});

test('Meta responses distinguish invalid authorization, account permissions and retryable failures', async () => {
  const {metaFailure, setMetaStatus, metaAccountManagement, oauthStart} = await adapters;
  const connection = {version: 'v25.0', access_token: 'simulated-token'};
  for (const [http, code, subcode, expected] of [
    [400, 190, 463, 'token_revoked'],
    [400, 190, 459, 'meta_confirmation_required'],
    [400, 200, 0, 'meta_manage_denied'],
    [403, 10, 0, 'meta_manage_denied'],
    [429, 4, 0, 'rate_limit'],
    [500, 0, 0, 'meta_update_unconfirmed']
  ]) {
    const fetcher = async () => Response.json({error: {code, error_subcode: subcode}}, {status: http});
    await assert.rejects(setMetaStatus(connection, '123456', 'PAUSED', fetcher),
      error => metaFailure(error, 'write') === expected);
  }
  assert.equal(metaAccountManagement({canManage: true}, {user_tasks: ['ANALYZE']}), false);
  assert.equal(metaAccountManagement({canManage: true}, {user_tasks: ['ADVERTISE']}), true);
  assert.equal(metaAccountManagement({canManage: null}, {}), null);
  const recovery = new URL(await oauthStart('meta', {
    clientId: '1', redirectUri: 'https://example.test/callback', state: 'state', reconnect: true,
    allowManagement: true
  }));
  assert.equal(recovery.searchParams.get('auth_type'), 'rerequest');
  assert.equal(recovery.searchParams.get('scope'), 'ads_read,ads_management');
});

test('Meta token exchange uses only the lifetime reported for the exchanged token', async () => {
  const {exchangeOAuth} = await adapters;
  const config = {version: 'v25.0', clientId: '1', clientSecret: 'test', redirectUri: 'https://example.test/callback'};
  for (const lifetime of [undefined, 0, 86400 * 60]) {
    const now = Date.now();
    const result = await exchangeOAuth('meta', config, 'fixture-code', async (_url, options) => {
      if (options.body.has('code')) return Response.json({access_token: 'short', expires_in: 3600});
      assert.equal(options.body.get('grant_type'), 'fb_exchange_token');
      assert.equal(options.body.get('fb_exchange_token'), 'short');
      return Response.json({access_token: 'long', expires_in: lifetime});
    });
    assert.equal(result.access_token, 'long');
    if (lifetime) {
      assert.ok(result.token_expires_at >= now + lifetime * 1000);
      assert.ok(result.token_expires_at <= Date.now() + lifetime * 1000);
    } else assert.equal(result.token_expires_at, null);
  }
});

test('Meta connection checks cover spend and accept valid accounts with no activity', async () => {
  const {verifyMetaRead, metaFailure} = await adapters;
  const connection = {version: 'v25.0', access_token: 'fixture-token', token_expires_at: Date.now() - 1000};
  const calls = [];
  await verifyMetaRead(connection, 'act_1', async url => {
    calls.push(url.pathname);
    return Response.json({data: []});
  });
  assert.deepEqual(calls.sort(), ['/v25.0/act_1/campaigns', '/v25.0/act_1/insights']);
  for (const [http, code, expected] of [
    [403, 10, 'meta_read_denied'],
    [403, 190, 'token_revoked'],
    [400, 102, 'token_revoked'],
    [403, null, 'sync_failed'],
    [500, null, 'sync_failed']
  ]) {
    const fetcher = async url => url.pathname.endsWith('/insights') ?
      Response.json({error: {code}}, {status: http}) : Response.json({data: []});
    await assert.rejects(verifyMetaRead(connection, 'act_1', fetcher), error => metaFailure(error) === expected);
  }
});
