const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto, randomUUID } = require('node:crypto');

const root = path.resolve(__dirname, '..');
const connectorPath = '../supabase/functions/_shared/tracking/connectors.mjs';

function connection(name, provider = 'cartpanda', connected = true) {
  return {id: randomUUID(), name, provider, connected, account_id: `webhook:${randomUUID()}`,
    connection_generation: randomUUID(), mode: 'approved_test', last_received_at: '2026-12-22T12:00:00Z'};
}

function panel(rows, canManage = true) {
  const context = vm.createContext({window: {MAGEMIND_TRACKING_ENV: {supabaseUrl: 'https://example.test'}},
    crypto: webcrypto, Intl, URL, FormData: class { constructor(form) {return Object.entries(form.fields);} }});
  for (const file of ['tracking-connectors.js', 'tracking-integration-health.js', 'tracking-brands.js', 'tracking-connections.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context);
  }
  const actions = [];
  const state = {workspace: 'workspace', tab: 'integrations'};
  const screen = {title: '', html: ''};
  const module = context.window.MagemindTrackingConnections;
  context.window.MagemindTrackingBackend = {edge: async payload => {
    actions.push(payload);
    return {integration: rows[0]?.id, name: payload.name, webhook: 'https://example.test/checkout', reused: true};
  }};
  module.configure({state, brand: context.window.MagemindTrackingBrands, canManageCheckout: () => canManage,
    modal: (title, html) => Object.assign(screen, {title, html}), dt: () => '22/12 às 09:00',
    api: async (route, payload) => {if (route === '/integrations') return rows; actions.push({route, ...payload});},
    render: async () => {}, toast: () => {}, configureFee: async (_row, done) => done()});
  return {module, screen, actions, state};
}

test('checkout setup uses an independent identity, requires the label and validates reconnect targets', async () => {
  const { checkoutInstallRequest, webhookEndpoint, webhookConnectors, validateWebhookSetup } = await import(connectorPath);
  const a = randomUUID(), b = randomUUID(), generation = randomUUID(), requestId = randomUUID();
  const newStore = checkoutInstallRequest({request_id: requestId});
  assert.deepEqual(newStore, {requestId, existing: null, generation: null});
  assert.deepEqual(checkoutInstallRequest({request_id: requestId, integration: a, generation}), {requestId, existing: a, generation});
  for (const invalid of [{request_id: 'invalid'}, {integration: a}, {generation}, {integration: 'invalid', generation}]) {
    assert.throws(() => checkoutInstallRequest(invalid), /Atualize/);
  }
  for (const provider of Object.keys(webhookConnectors)) assert.throws(() => validateWebhookSetup(provider, {name: '   '}), /nome/);
  assert.equal(validateWebhookSetup('cartpanda', {name: ' Loja Vivaz '}).name, 'Loja Vivaz');
  const endpointA = new URL(webhookEndpoint('https://example.test', 'cartpanda', a, 'ingress-a'));
  const endpointB = new URL(webhookEndpoint('https://example.test', 'cartpanda', b, 'ingress-b'));
  assert.notEqual(endpointA.href, endpointB.href);
  assert.equal(endpointA.searchParams.get('integration'), a);
  assert.equal(endpointB.searchParams.get('integration'), b);
});

test('checkout management lists independent stores and archived history, scoped by platform', async () => {
  const a = connection('Loja Vivaz'), b = connection('Loja Miamispot'), removed = connection('Loja antiga', 'cartpanda', false);
  const other = connection('Outra operação', 'kiwify');
  const {module, screen} = panel([a,b,removed,other]);
  const card = module.checkoutCard('cartpanda',[a,b,removed],true);
  assert.match(card,/2 integrações ativas/);
  assert.match(card,/2\/10/);
  assert.match(card,/Loja Vivaz/);
  assert.match(card,/Loja Miamispot/);
  assert.doesNotMatch(card,/Loja antiga/);
  await module.checkoutHub('cartpanda');
  assert.match(screen.html,/Histórico de integrações/);
  assert.match(screen.html,/Loja antiga/);
  assert.doesNotMatch(screen.html,/Outra operação/);
  for (const row of [a,b]) {
    assert.ok(screen.html.includes(`data-action="webhook-details" data-provider="cartpanda" data-id="${row.id}"`));
    assert.ok(screen.html.includes(`data-action="checkout-remove" data-provider="cartpanda" data-id="${row.id}"`));
    assert.ok(screen.html.includes(`data-action="checkout-catalog" data-provider="cartpanda" data-id="${row.id}"`));
  }
  assert.ok(screen.html.includes(`data-action="checkout-reconnect" data-provider="cartpanda" data-id="${removed.id}"`));
  await module.checkoutAction('checkout-remove','cartpanda',a.id);
  assert.match(screen.html,/faturamento.*continuarão disponíveis/);
  assert.ok(screen.html.includes(`data-id="${a.id}"`));
});

test('new and renewed integration forms do not overwrite or reuse an unrelated source', async () => {
  const a=connection('Loja active'), b=connection('Loja antiga','cartpanda',false);
  const {module,screen,actions}=panel([a,b]);
  await module.checkoutForm('cartpanda');
  assert.match(screen.html,/name="name" required/);
  assert.match(screen.html,/name="request_id" value="[0-9a-f-]{36}"/);
  assert.doesNotMatch(screen.html,/name="integration"|name="generation"/);
  await assert.rejects(module.submit('webhook-create',{fields:{provider:'cartpanda',name:'   '}}),/nome/);
  assert.equal(actions.length,0);
  await module.submit('webhook-create',{fields:{provider:'cartpanda',name:'  Loja nova  ',request_id:randomUUID()},reset(){}});
  assert.equal(actions[0].name,'Loja nova');
  assert.equal(actions[0].integration,undefined);
  assert.equal(actions[0].action,'create_webhook');
  await module.checkoutForm('cartpanda',b.id);
  assert.ok(screen.html.includes(`name="integration" value="${b.id}"`));
  assert.ok(screen.html.includes(`name="generation" value="${b.connection_generation}"`));
  assert.match(screen.html,/name="name" required maxlength="120" value="Loja antiga"/);
  await module.checkoutAction('checkout-rename','cartpanda',a.id);
  assert.ok(screen.html.includes(`name="integration" value="${a.id}"`));
  await module.submit('checkout-rename',{fields:{integration:a.id,provider:'cartpanda',name:' Loja nova A '}});
  assert.deepEqual(JSON.parse(JSON.stringify(actions[1])),{route:'/integration/rename',id:a.id,name:'Loja nova A'});
});

test('ten active stores disable new integrations and restore actions while another platform remains available', async () => {
  const rows=Array.from({length:10},(_,i)=>connection(`Loja ${i+1}`));
  const historical=connection('Antiga','cartpanda',false);
  const {module,screen}=panel([...rows,historical]);
  const card=module.checkoutCard('cartpanda',rows,true);
  assert.match(card,/10\/10/);
  assert.match(card,/data-action="checkout-add"[^>]* disabled/);
  await module.checkoutHub('cartpanda');
  assert.match(screen.html,/data-action="checkout-add"[^>]* disabled/);
  assert.ok(screen.html.includes(`data-action="checkout-reconnect" data-provider="cartpanda" data-id="${historical.id}" disabled`));
  await assert.rejects(module.checkoutForm('cartpanda'),/Limite de 10/);
  await assert.rejects(module.checkoutForm('cartpanda',historical.id),/Limite de 10/);
  await module.checkoutForm('cartpanda',rows[0].id);
  assert.match(screen.html,/Renovar webhook/);
  await module.checkoutForm('kiwify');
  assert.match(screen.html,/name="provider" value="kiwify"/);
  rows[0].connected=false;
  await module.checkoutForm('cartpanda');
  assert.match(screen.html,/Criar integração/);
});

test('readonly users can inspect connection names but cannot manage credentials or integrations', async () => {
  const row=connection('Loja Vivaz');
  const {module,screen}=panel([row],false);
  await module.checkoutHub('cartpanda');
  assert.match(screen.html,/Loja Vivaz/);
  assert.doesNotMatch(screen.html,/data-action="(checkout-add|checkout-remove|webhook-details|checkout-rename)"/);
  await assert.rejects(module.checkoutForm('cartpanda'),/Somente os responsáveis/);
});

test('notifications identify the originating store without changing single-store copy or exposing the amount', async () => {
  const {notificationMessage}=await import('../supabase/functions/_shared/tracking/notifications.mjs');
  const order={gross_minor:10000,currency:'BRL',amount_scale:2};
  const original=notificationMessage('sale',order);
  assert.match(original.body,/^Valor: R\$\s*100,00$/);
  assert.deepEqual(notificationMessage('sale',{...order,integration_name:'Loja Vivaz'}),{title:original.title,body:original.body+' · Loja Vivaz'});
  assert.equal(notificationMessage('sale',{...order,integration_name:'Loja Vivaz'},true).body,'Valor oculto · Loja Vivaz');
});
