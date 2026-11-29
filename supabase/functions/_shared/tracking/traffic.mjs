export const trafficFields = [
  'mm_click_id', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'campaign_id', 'adset_id', 'ad_id', 'gclid', 'gbraid', 'wbraid', 'fbclid', 'ttclid',
  'tblci', 'ob_click_id', 'msclkid', 'twclid', 'li_fat_id', 'epik', 'ScCid', 'rdt_cid',
  'src', 'sck', 'xcod', 'referrer_source'
];

const keyMap = new Map(trafficFields.map(key => [key.toLowerCase().replaceAll('_', ''), key]));
const referrers = {
  meta: ['facebook.com', 'fb.com', 'instagram.com'], google: ['google.com', 'google.com.br', 'youtube.com', 'youtu.be'],
  tiktok: ['tiktok.com'], taboola: ['taboola.com'], outbrain: ['outbrain.com'], microsoft: ['bing.com'],
  pinterest: ['pinterest.com', 'pin.it'], linkedin: ['linkedin.com'], x: ['x.com', 'twitter.com', 't.co'],
  snapchat: ['snapchat.com'], reddit: ['reddit.com'], whatsapp: ['whatsapp.com', 'wa.me']
};

export function trafficReferrer(value) {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return Object.keys(referrers).find(key => referrers[key].some(domain => host === domain || host.endsWith('.' + domain)));
  } catch { return undefined; }
}

function readFields(value, result) {
  const entries = Array.isArray(value) ? value.flatMap(item => [[item?.name ?? item?.key, item?.value]]) :
    value && typeof value === 'object' ? Object.entries(value) : [];
  for (const [name, field] of entries) {
    const key = keyMap.get(String(name).toLowerCase().replaceAll('_', ''));
    if (key && ['string', 'number'].includes(typeof field) && String(field).trim()) result[key] = String(field).trim().slice(0, 250);
  }
}

function readURL(value, result) {
  if (typeof value !== 'string' || !value.includes('?')) return;
  try { readFields(Object.fromEntries(new URL(value, 'https://checkout.invalid').searchParams), result); } catch { /* Other checkout fields remain available. */ }
}

export function cartpandaTracking(order) {
  const signals = {};
  for (const value of [order.landing_site_ref, order.landing_site, order.landing_page_url, order.checkout_url,
    order.conversion_summary?.landing_site, order.conversion_summary?.landing_page]) readURL(value, signals);
  for (const fields of [order, order.utm, order.utm_parameters, order.tracking, order.note_attributes,
    order.conversion_summary, order.conversion_summary?.utm, order.conversion_summary?.parameters,
    order.conversionSummary, order.conversionSummary?.utm]) readFields(fields, signals);
  const referrer = [order.referring_site, order.referrer, order.conversion_summary?.referrer]
    .map(trafficReferrer).find(Boolean);
  if (referrer) signals.referrer_source = referrer;
  return signals;
}
