const el = (id) => document.getElementById(id);
const options = Array.from(document.querySelectorAll('input[name=service]'));
const usd = (n) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 0,
  }).format(n / 100);
let selected,
  lastRequest = 0;
const endpoint = (option, step) =>
  '/api/research?step=' + step + '&service=' + encodeURIComponent(option.value);
const refresh = () => location.reload();
function outcome(status) {
  const paid = status === 'paid';
  el('catalog').hidden = true;
  el('payment').hidden = true;
  el('outcome').hidden = false;
  el('order-name').textContent = selected.dataset.name.toUpperCase();
  el('result').textContent = paid ? 'Payment received' : 'Payment processing';
  el('summary').textContent = paid
    ? 'Stripe confirmed your ' +
      usd(selected.dataset.amount) +
      ' USD payment for ' +
      selected.dataset.name +
      '. Please keep your payment confirmation and contact Titan with any delivery questions.'
    : 'Your payment is being confirmed. Please check its status before placing another order.';
  el('outcome').querySelector('button').hidden = paid;
  el('result').focus();
}
async function select(option) {
  const stamp = ++lastRequest;
  selected = option;
  option.checked = true;
  const { name, desc, amount } = option.dataset;
  const url = new URL(location.href);
  if (url.searchParams.get('service') !== option.value)
    url.searchParams.delete('order');
  url.searchParams.set('service', option.value);
  history.replaceState(null, '', url);
  el('offer-name').textContent = name;
  el('description').textContent = desc;
  el('offer-price').textContent = usd(amount);
  el('pay-heading').textContent = name;
  el('pay-amount').textContent = usd(amount) + ' USD · One-time payment';
  el('contact').href =
    'mailto:contact@thetitanmarketsllc.com?subject=' +
    encodeURIComponent(name + ' inquiry');
  const pay = el('pay');
  el('contact').hidden = true;
  pay.onclick = null;
  pay.disabled = true;
  pay.firstChild.textContent = 'Checking price…';
  pay.hidden = false;
  el('caption').textContent = 'Confirming availability with Stripe…';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(endpoint(option, 'offer'), {
      cache: 'no-store',
      credentials: 'same-origin',
      signal: controller.signal,
    });
    if (!response.ok) return;
    const order = await response.json();
    if (
      stamp !== lastRequest ||
      !order.available ||
      order.amount !== Number(amount)
    )
      return;
    const confirmed = ['paid', 'processing'].includes(order.status);
    if (confirmed && url.searchParams.get('order') === 'check')
      return outcome(order.status);
    if (!confirmed && !['review', 'open'].includes(order.status)) return;
    pay.firstChild.textContent = confirmed
      ? 'View payment status'
      : order.status === 'open'
        ? 'Resume payment'
        : 'Continue to payment';
    el('caption').textContent = confirmed
      ? 'Existing order in this browser'
      : 'Secure payment on this page with Stripe';
    pay.onclick = () =>
      confirmed ? outcome(order.status) : openPayment(option);
    pay.disabled = false;
  } catch {
    // An offline or timed-out lookup uses the same inquiry fallback.
  } finally {
    clearTimeout(timer);
    if (stamp === lastRequest && pay.disabled && el('outcome').hidden) {
      pay.hidden = true;
      el('contact').hidden = false;
      el('caption').textContent =
        'Contact Titan for ordering and delivery details.';
    }
  }
}
function loadStripe() {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://js.stripe.com/endive/stripe.js';
    script.onload = resolve;
    script.onerror = reject;
    document.head.append(script);
  });
}
async function openPayment(option) {
  el('pay').disabled = true;
  el('catalog').hidden = true;
  el('payment').hidden = false;
  window.scrollTo(0, 0);
  el('pay-heading').focus({ preventScroll: true });
  try {
    await loadStripe();
    const response = await fetch(endpoint(option, 'session'), {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
    });
    if (!response.ok) throw Error();
    const s = await response.json();
    if (['paid', 'processing'].includes(s.status)) return outcome(s.status);
    if (s.status === 'expired') return refresh();
    if (
      s.status !== 'open' ||
      !s.publishableKey?.startsWith('pk_live_') ||
      !s.clientSecret?.startsWith('cs_live_')
    )
      throw Error();
    const stripe = window.Stripe(s.publishableKey);
    const checkout = await stripe.createEmbeddedCheckoutPage({
      clientSecret: s.clientSecret,
      onComplete: () => {
        checkout.destroy();
        el('loading').hidden = false;
        el('loading').textContent = 'Confirming your payment…';
        location.replace(
          '/research/?service=' +
            encodeURIComponent(option.value) +
            '&order=check',
        );
      },
    });
    checkout.mount('#checkout');
    el('loading').hidden = true;
  } catch {
    el('loading').hidden = true;
    el('fault').hidden = false;
  }
}
for (const radio of options)
  radio.addEventListener('change', () => select(radio));
el('back').addEventListener('click', refresh);
for (const button of document.querySelectorAll('[data-refresh]'))
  button.addEventListener('click', refresh);
window.addEventListener('pageshow', (e) => {
  if (e.persisted) refresh();
});
select(
  options.find(
    (o) => o.value === new URL(location.href).searchParams.get('service'),
  ) || options[0],
);
