import { cartpandaCredentials } from './cartpanda-catalog.mjs';
import { bridgeClick, reconciliationIdentity } from './contracts.mjs';
import { cartpandaWebhookAttribution, isSyntheticWebhook, normalizeCartpanda } from './webhooks.mjs';

export async function queueCartpandaConfirmation(db, integration, payload) {
  const i = integration.id, g = integration.connection_generation;
  try {
    const signal = cartpandaWebhookAttribution(payload);
    if (signal && Object.keys(signal.tracking).length) {
      const saved = await db.rpc('tracking_save_checkout_signal', {
        i, g, external_id: signal.orderId, t: bridgeClick(signal.tracking)
      });
      if (saved.error) throw saved.error;
    }
  } catch {
    // Attribution is optional. The orders API can still confirm the payment.
    console.warn('tracking-webhook Cartpanda attribution unavailable:', i);
  }
  const pending = await db.rpc('tracking_request_cartpanda_sync', { i, g });
  if (pending.error) throw pending.error;
  return pending.data;
}

export function cartpandaSyncDue(integration, date) {
  const retryAfter = Date.parse(integration.retry_after_at);
  if (Number.isFinite(retryAfter)) return +date >= retryAfter;
  if (integration.cartpanda_sync_requested_at || integration.error_code === 'sync_requested' || integration.sync_cursor?.cartpanda_orders) return true;
  const previous = Date.parse(integration.last_sync_at);
  return !Number.isFinite(previous) || +date - previous >= (integration.sync_interval_seconds ?? 600) * 1000;
}

export async function cartpandaOrders(credentials, { from, to, page }, fetcher = fetch) {
  const { slug, token } = cartpandaCredentials(credentials);
  const url = new URL('https://accounts.cartpanda.com/api/' + slug + '/orders');
  url.search = new URLSearchParams({ updated_at_min: from, updated_at_max: to, page: String(page) }).toString();
  const { orders } = await requestOrders(url, token, 10000, fetcher);
  if (!Array.isArray(orders?.data) || orders.current_page !== page ||
      !Number.isInteger(orders.last_page) || orders.last_page < 1) {
    throw new Error('Unexpected Cartpanda orders page');
  }
  return { rows: orders.data, hasNextPage: page < orders.last_page };
}

export async function cartpandaOrderById(credentials, id, fetcher = fetch) {
  if (!/^[1-9][0-9]{0,19}$/.test(id)) throw new Error('Invalid Cartpanda order ID');
  const { slug, token } = cartpandaCredentials(credentials);
  const data = await requestOrders(new URL('https://accounts.cartpanda.com/api/' + slug + '/orders/' + id), token, 4500, fetcher);
  const order = data?.order ?? data?.data?.order ?? data?.data ?? data;
  if (String(order?.id) !== id) throw new Error('Cartpanda order identity mismatch');
  return order;
}

async function requestOrders(url, token, timeout, fetcher) {
  const response = await fetcher(url, {
    redirect: 'error', signal: AbortSignal.timeout(timeout),
    headers: { Accept: 'application/json', Authorization: 'Bearer ' + token }
  });
  if (response.status === 429) throw new Error('rate_limit');
  if (!response.ok) throw new Error('provider_http_' + response.status);
  return response.json();
}

export async function cartpandaOrderSnapshot(order, context) {
  if (isSyntheticWebhook('cartpanda', order)) return null;
  // The provider's update time is stable across scans and lets the ledger ignore stale events.
  if (!order.updated_at) throw new Error('Cartpanda order update time required');
  const event = normalizeCartpanda(order, { ...context, authoritative: true, eventId: 'cartpanda-order-snapshot' });
  return reconciliationIdentity(event);
}
