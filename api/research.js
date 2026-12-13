import Stripe from 'stripe';
import { randomBytes, createHmac, timingSafeEqual } from 'node:crypto';

// Public Stripe.js identifier. No secret or webhook signing key is shipped with the site.
const publicKey =
  'pk_live_51UmB4i8w2Sjsc3xQCVEhxBGTV8YzZyEVGsy3SvmWgF1r0MyHUWdHw0h3HoPoaXl9ByYJPBquTzPruTLp1kiQaXZe006Gsr3Lsx';
const offers = new Map(
  Object.entries({
    intelligence: {
      priceId: 'price_1UmBGh8w2Sjsc3xQQPoFAptG',
      productId: 'prod_VnmqSMJp9hI0EN',
      amount: 8000,
    },
    coverage: {
      priceId: 'price_1UmBIr8w2Sjsc3xQ48puJk79',
      productId: 'prod_VnmsKAxIhLFUf9',
      amount: 10000,
    },
    strategy: {
      priceId: 'price_1UmBHb8w2Sjsc3xQt9m1pmPf',
      productId: 'prod_VnmrM6p0blQDlE',
      amount: 15000,
    },
    risk: {
      priceId: 'price_1UmBIH8w2Sjsc3xQTmWgcV5k',
      productId: 'prod_VnmseWGncd16wl',
      amount: 20000,
    },
    evaluation: {
      priceId: 'price_1UmBJc8w2Sjsc3xQGCEtcX70',
      productId: 'prod_Vnmtr1Zm04tegi',
      amount: 25000,
    },
    automation: {
      priceId: 'price_1UmBJE8w2Sjsc3xQnN9KjmQ6',
      productId: 'prod_VnmtgJ5faKFozT',
      amount: 50000,
    },
  }),
);
const area = 'titan_services_v1';
const origin = 'https://titanmarketsllc.com';
const cookie = (sku) => '__Host-titan-' + sku;
const hour = 3600000;
const headers = {
  'cache-control': 'private, no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};
const reply = (body, status = 200, browser) =>
  Response.json(body, {
    status,
    headers: { ...headers, ...(browser ? { 'set-cookie': browser } : {}) },
  });
const closed = () => reply({ available: false }, 503);
const signing = (key, data) =>
  createHmac('sha256', key)
    .update('titan-order-v1:' + data)
    .digest('base64url');
const seal = (key, order) => {
  const token = Buffer.from(JSON.stringify(order)).toString('base64url');
  return (
    cookie(order.sku) +
    '=' +
    token +
    '.' +
    signing(key, token) +
    '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=86400'
  );
};
function browserOrder(request, key, sku) {
  const name = cookie(sku);
  const field = (request.headers.get('cookie') || '')
    .split(/;\s*/)
    .find((p) => p.startsWith(name + '='));
  if (!field) return;
  const [raw, sig] = field.slice(name.length + 1).split('.');
  if (!raw || !sig || raw.length > 640 || !/^[\w-]{43}$/.test(sig)) return;
  if (!timingSafeEqual(Buffer.from(sig), Buffer.from(signing(key, raw))))
    return;
  const o = JSON.parse(Buffer.from(raw, 'base64url').toString());
  if (
    o.v !== area ||
    o.sku !== sku ||
    !/^[a-f0-9]{48}$/.test(o.ref) ||
    Date.now() - o.time > 24 * hour
  )
    return;
  return o;
}
async function verifyOffer(stripe, { priceId, productId, amount }) {
  const price = await stripe.prices.retrieve(priceId, { expand: ['product'] });
  const product = price.product;
  return (
    price.id === priceId &&
    price.active &&
    price.livemode === true &&
    price.type === 'one_time' &&
    price.currency === 'usd' &&
    price.unit_amount === amount &&
    price.billing_scheme === 'per_unit' &&
    product.id === productId &&
    product.active &&
    product.livemode === true
  );
}
function verifySession(s, order) {
  const { amount, priceId } = offers.get(order.sku);
  const line = s.line_items?.data?.[0];
  if (
    !s.id?.startsWith('cs_live_') ||
    (order.session && s.id !== order.session) ||
    s.livemode !== true ||
    s.metadata?.source !== area ||
    s.metadata?.sku !== order.sku ||
    s.client_reference_id !== order.ref ||
    s.mode !== 'payment' ||
    s.ui_mode !== 'embedded_page' ||
    s.redirect_on_completion !== 'never' ||
    s.currency !== 'usd' ||
    s.amount_total !== amount ||
    s.amount_subtotal !== amount ||
    s.automatic_tax?.enabled !== false ||
    s.line_items?.has_more !== false ||
    s.line_items?.data.length !== 1 ||
    line?.price?.id !== priceId ||
    line.quantity !== 1
  )
    throw Error('Mismatched checkout');
  if (s.status === 'complete' && s.payment_status === 'paid') return 'paid';
  if (s.status === 'expired') return 'expired';
  return s.status === 'open' ? 'open' : 'processing';
}
const retrieve = (stripe, id) =>
  stripe.checkout.sessions.retrieve(id, { expand: ['line_items'] });
function params(ref, sku) {
  const { priceId } = offers.get(sku);
  return {
    mode: 'payment',
    ui_mode: 'embedded_page',
    origin_context: 'web',
    redirect_on_completion: 'never',
    integration_identifier: 'embedded_web_0001_bfxtdaqm',
    line_items: [{ price: priceId, quantity: 1 }],
    expand: ['line_items'],
    metadata: { source: area, sku },
    payment_intent_data: { metadata: { source: area, order: ref, sku } },
    client_reference_id: ref,
    billing_address_collection: 'required',
    adaptive_pricing: { enabled: false },
    automatic_tax: { enabled: false },
    branding_settings: {
      button_color: '#11283F',
      background_color: '#FFFFFF',
      border_style: 'rounded',
      font_family: 'inter',
    },
  };
}
async function webhook(req, stripe, secret) {
  if (!secret) return closed();
  let event;
  try {
    event = stripe.webhooks.constructEvent(
      Buffer.from(await req.arrayBuffer()),
      req.headers.get('stripe-signature'),
      secret,
    );
  } catch {
    return reply({}, 400);
  }
  const s = event.data.object;
  if (
    !event.livemode ||
    s.metadata?.source !== area ||
    ![
      'checkout.session.completed',
      'checkout.session.async_payment_succeeded',
    ].includes(event.type)
  )
    return reply({ received: true });
  if (!offers.has(s.metadata.sku)) return reply({}, 400);
  const current = await retrieve(stripe, s.id);
  if (
    verifySession(current, {
      session: s.id,
      ref: s.client_reference_id,
      sku: s.metadata.sku,
    }) === 'paid' &&
    !current.metadata.titan_delivery
  ) {
    // Queue once for staff in Stripe. Never send or grant access on a browser redirect.
    await stripe.checkout.sessions.update(
      s.id,
      { metadata: { titan_delivery: 'awaiting_review' } },
      { idempotencyKey: 'titan-queue-' + s.id },
    );
  }
  return reply({ received: true });
}
export function buildService(
  env,
  makeClient = (key) =>
    new Stripe(key, {
      apiVersion: '2026-11-18.endive',
      maxNetworkRetries: 1,
      timeout: 9000,
    }),
) {
  return async (request) => {
    const url = new URL(request.url),
      step = url.searchParams.get('step') || 'offer';
    const key = env.STRIPE_SECRET_KEY;
    if (
      !/^(?:rk|sk)_live_[A-Za-z0-9]{16,}$/.test(key || '') ||
      url.origin !== origin ||
      (env.VERCEL_ENV && env.VERCEL_ENV !== 'production')
    )
      return reply({ available: false }, step === 'offer' ? 200 : 503);
    try {
      const stripe = makeClient(key);
      const signer = env.TITAN_ORDER_SECRET || signing(key, 'cookies');
      if (request.method === 'POST' && step === 'webhook')
        return await webhook(request, stripe, env.STRIPE_WEBHOOK_SECRET);
      const sku = url.searchParams.get('service');
      const offer = offers.get(sku);
      if (
        !offer ||
        url.searchParams.getAll('service').length !== 1 ||
        [...url.searchParams.keys()].some(
          (k) => !['step', 'service'].includes(k),
        )
      )
        return reply({}, 400);
      const order = browserOrder(request, signer, sku);
      if (request.method === 'GET' && step === 'offer') {
        if (order?.session) {
          const status = verifySession(
            await retrieve(stripe, order.session),
            order,
          );
          if (status !== 'expired')
            return reply({ available: true, status, amount: offer.amount });
        }
        if (!(await verifyOffer(stripe, offer))) return closed();
        if (order && !order.session && Date.now() - order.time < 12 * hour)
          return reply({
            available: true,
            status: 'review',
            amount: offer.amount,
          });
        return reply(
          { available: true, status: 'review', amount: offer.amount },
          200,
          seal(signer, {
            v: area,
            sku,
            ref: randomBytes(24).toString('hex'),
            time: Date.now(),
          }),
        );
      }
      if (
        request.method !== 'POST' ||
        step !== 'session' ||
        request.headers.get('origin') !== origin ||
        !order
      )
        return reply({}, 403);
      if (
        request.headers.get('content-length') &&
        request.headers.get('content-length') !== '0'
      )
        return reply({}, 400);
      if (!order.session && Date.now() - order.time >= 12 * hour)
        return reply({ reload: true }, 409);
      if (!(await verifyOffer(stripe, offer))) return closed();
      const session = order.session
        ? await retrieve(stripe, order.session)
        : await stripe.checkout.sessions.create(params(order.ref, sku), {
            idempotencyKey: 'titan-web-v1-' + order.ref,
          });
      const status = verifySession(session, order);
      const saved = seal(signer, { ...order, session: session.id });
      if (status !== 'open') return reply({ status }, 200, saved);
      if (!session.client_secret?.startsWith(session.id + '_secret_'))
        return closed();
      return reply(
        {
          status,
          publishableKey: publicKey,
          clientSecret: session.client_secret,
        },
        200,
        saved,
      );
    } catch {
      // Never return Stripe's exception, credentials, session secrets or customer details.
      return closed();
    }
  };
}
const service = buildService(process.env);
export const GET = service;
export const POST = service;
