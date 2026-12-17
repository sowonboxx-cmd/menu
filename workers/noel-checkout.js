// Paiement des commandes de Noël Drevici (Paris : plateaux, Surzur : huîtres fermées) via Stripe Checkout.
// Servi sur paiement.beltab.app. Voir wrangler.noel-checkout.jsonc et le guide claude/stripe-noel.md.
//
//  POST /checkout   { site, lines:[{ref,qty}], promo, pick:{day,slot,name,tel,mail}, path }
//                   → recalcule TOUS les prix ici (jamais ceux envoyés par la page), enregistre la commande
//                     « en attente » dans Supabase, crée la session Stripe et renvoie { url }.
//  POST /webhook    Stripe → vérifie la signature, passe la commande en « payée », envoie les emails (Brevo).
//  GET  /order?session_id=cs_…  → état de la commande pour l'écran de confirmation.
//
// Secrets Cloudflare (jamais dans le code) : STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, SUPABASE_SERVICE_KEY, BREVO_API_KEY

// ════════════════ Catalogue (doit rester identique aux pages noel.html / noel-surzur.html) ════════════════
const ITEMS = { // Paris, plateau composé : prix par portion
  huitres:   { price: 14, full: n => `${n * 6} huîtres n°3` },
  gambas:    { price: 12, full: n => `${n * 6} gambas` },
  langou:    { price: 18, full: n => `${n * 4} langoustines` },
  tourteau:  { price: 29, full: n => n > 1 ? `${n} tourteaux` : '1 tourteau' },
  homard:    { price: 70, full: n => n > 1 ? `${n} homards` : '1 homard' },
  bulots:    { price: 9,  full: n => `${n * 200} g de bulots` },
};
const ORDER = ['huitres', 'gambas', 'langou', 'tourteau', 'homard', 'bulots'];
const SAUCES = { mayo: 'mayonnaise maison', echalote: "vinaigre à l'échalote", algue: 'mayonnalgue' };
const PLATEAUX = {
  escale:    { name: 'Plateau Écume',     price: 49, c: { huitres: 2, gambas: 1, bulots: 1 } },
  large:     { name: 'Plateau Traversée', price: 89, c: { huitres: 3, gambas: 1, tourteau: 1, bulots: 1 } },
  reveillon: { name: 'Plateau Réveillon', price: 129, c: { huitres: 2, langou: 2, homard: 1 } },
};
const EXTRAS = {
  'ormeaux-de-lile-de-groix': ["Rillettes d'ormeaux de l'île de Groix", 16],
  'homard-bleu': ['Rillettes de homard bleu', 16],
  'saint-jacques-a-la-bretonne': ['Rillettes de Saint-Jacques à la bretonne', 11],
  'truite-de-bretagne': ['Rillettes de truite de Bretagne', 9],
  'maquereau-au-poivre-de-sichuan': ['Rillettes de maquereau au poivre de Sichuan', 9],
  'sardines-au-piment-despelette': ["Rillettes de sardines au piment d'Espelette", 9],
  'soleil': ["Tartare d'algues aux poivrons grillés", 9],
  'nature': ["Tartare d'algues nature", 9],
  'pomme-et-miel': ["Tartare d'algues pomme et miel", 9],
  'caviar-de-nori': ['Caviar de nori', 9],
};
const CAL = { '2': 7, '3': 6, '4': 5 };            // Surzur : prix de la douzaine fermée selon le calibre
const OFFRES = { a6: ['Demi-douzaine', 6], p12: ['Douzaine', 12] };
const GIFT_AT = 100;
const DELIVERY = 20;                                  // Paris : livraison à domicile, forfait en euros                                  // Paris : six huîtres offertes dès 100 € (avant code promo)

const SITES = {
  paris:  { prefix: 'DRV', slug: 'drevici-paris',  label: 'Drevici Oyster Paris', place: 'au 8 rue Biot, Paris 17e',
            days: ['24', '31'], deadlines: { '24': '2026-12-21T23:59:59+01:00', '31': '2026-12-28T23:59:59+01:00' }, slots: ['10 h – 12 h', '12 h – 14 h', '14 h – 16 h', '16 h – 18 h'] },
  surzur: { prefix: 'DRS', slug: 'drevici-surzur', label: 'Drevici Oyster Surzur', place: 'à Pentes, Surzur',
            days: ['24', '31'], deadlines: { '24': '2026-12-24T18:00:00+01:00', '31': '2026-12-30T18:00:00+01:00' }, slots: ['10 h – 12 h', '12 h – 14 h', '14 h – 16 h', '16 h – 18 h'] },
};

// Une ligne du panier → { name, desc, price (euros) } ou null si la référence est inconnue.
function priceLine(site, ref) {
  ref = String(ref || '');
  if (ref.startsWith('x:')) {
    const x = EXTRAS[ref.slice(2)];
    return x ? { name: x[0], desc: 'Le pot', price: x[1] } : null;
  }
  if (site === 'surzur') {
    const m = ref.match(/^(a6|p12)-([234])$/);
    if (!m) return null;
    const [nom, n] = OFFRES[m[1]];
    return { name: `${nom} d'huîtres n°${m[2]}`, desc: `${n} huîtres n°${m[2]} fermées, à emporter`, price: CAL[m[2]] * n / 12 };
  }
  if (PLATEAUX[ref]) {
    const p = PLATEAUX[ref];
    return { name: p.name, desc: ORDER.filter(k => p.c[k]).map(k => ITEMS[k].full(p.c[k])).join(', '), price: p.price };
  }
  const m = ref.match(/^custom:([a-z0-9-]*)\|([a-z,]*)$/);
  if (!m) return null;
  const comp = {};
  for (const part of m[1].split('-').filter(Boolean)) {
    const pm = part.match(/^([a-z]+)(\d{1,2})$/);
    if (!pm || !ITEMS[pm[1]] || comp[pm[1]]) return null;
    comp[pm[1]] = +pm[2];
  }
  const sauces = m[2].split(',').filter(Boolean);
  if (sauces.some(s => !SAUCES[s])) return null;
  const price = ORDER.reduce((t, k) => t + (comp[k] || 0) * ITEMS[k].price, 0);
  if (!price) return null;
  return { name: 'Plateau composé', desc: ORDER.filter(k => comp[k]).map(k => ITEMS[k].full(comp[k])).join(', ') + (sauces.length ? ' · ' + sauces.map(s => SAUCES[s]).join(', ') : ''), price };
}

const promos = env => { try { return JSON.parse(env.PROMOS || '{}'); } catch { return {}; } };

// ════════════════ Routes ════════════════
export default {
  async fetch(req, env) {
    const url = new URL(req.url), cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    try {
      if (url.pathname === '/webhook' && req.method === 'POST') return await webhook(req, env);
      if (url.pathname === '/checkout' && req.method === 'POST') return await checkout(req, env, cors);
      if (url.pathname === '/order' && req.method === 'GET') return await order(url, env, cors);
      if (url.pathname === '/promo' && req.method === 'GET') {
        const c = String(url.searchParams.get('code') || '').trim().toUpperCase(), p = promos(env)[c];
        return json(p ? { ok: true, code: c, pct: p } : { ok: false }, 200, cors);
      }
      return json({ ok: true, service: 'noel-checkout', mode: /^(sk|rk)_live_/.test(String(env.STRIPE_SECRET_KEY || '')) ? 'live' : 'test' }, 200, cors);
    } catch (e) {
      console.error(e);
      return json({ error: 'Erreur serveur, réessayez dans un instant.' }, 500, cors);
    }
  },
};

async function checkout(req, env, cors) {
  const origin = req.headers.get('origin') || '';
  if (!originOk(origin, env)) return json({ error: 'Origine refusée' }, 403, cors);
  if (!env.STRIPE_SECRET_KEY) return json({ error: 'Paiement pas encore branché' }, 503, cors);
  const b = await req.json().catch(() => null);
  if (!b) return json({ error: 'Requête invalide' }, 400, cors);
  const site = SITES[b.site] ? b.site : null;
  if (!site) return json({ error: 'Site inconnu' }, 400, cors);
  const S = SITES[site], pick = b.pick || {};

  // Panier recalculé ici
  const lines = [];
  for (const l of (Array.isArray(b.lines) ? b.lines : []).slice(0, 40)) {
    const qty = Math.floor(+l.qty);
    if (!(qty >= 1 && qty <= 50)) return json({ error: 'Quantité invalide' }, 400, cors);
    const p = priceLine(site, l.ref);
    if (!p) return json({ error: 'Article inconnu, rechargez la page' }, 400, cors);
    lines.push({ ref: String(l.ref), qty, ...p, cents: Math.round(p.price * 100) });
  }
  if (!lines.length) return json({ error: 'La bourriche est vide' }, 400, cors);

  // Retrait
  const name = String(pick.name || '').trim().slice(0, 80), tel = String(pick.tel || '').trim().slice(0, 30);
  const mail = String(pick.mail || '').trim().slice(0, 120);
  if (!S.days.includes(String(pick.day)) || !S.slots.includes(pick.slot)) return json({ error: 'Choisissez un jour et un créneau' }, 400, cors);
  const dl = (S.deadlines || {})[String(pick.day)];
  if (dl && Date.now() > Date.parse(dl)) return json({ error: 'Les commandes pour ce jour sont closes' }, 400, cors);
  if (name.length < 2 || tel.replace(/\D/g, '').length < 9) return json({ error: 'Nom et téléphone obligatoires' }, 400, cors);
  if (mail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) return json({ error: 'Email invalide' }, 400, cors);
  // Livraison à domicile (Paris uniquement) : adresse obligatoire, forfait fixe
  const deliv = site === 'paris' && pick.mode === 'livraison';
  const addr = deliv ? [pick.addr, `${pick.zip || ''} ${pick.city || ''}`].map(x => String(x || '').trim()).join(', ').slice(0, 200) : '';
  const note = deliv ? [String(pick.note || '').trim().slice(0, 120), String(pick.info || '').trim().slice(0, 300)].filter(Boolean).join(' · ') : '';
  if (deliv && !/^75(0(0[1-9]|1\d|20)|116)$/.test(String(pick.zip || '').trim())) return json({ error: 'Nous livrons uniquement dans Paris (75001 à 75020).' }, 400, cors);
  if (deliv && (String(pick.addr || '').trim().length < 5 || !/^\d{5}$/.test(String(pick.zip || '').trim()) || String(pick.city || '').trim().length < 2)) return json({ error: 'Adresse de livraison incomplète' }, 400, cors);
  const delivCents = deliv ? DELIVERY * 100 : 0;

  const subtotal = lines.reduce((t, l) => t + l.cents * l.qty, 0);
  const code = String(b.promo || '').trim().toUpperCase(), pct = promos(env)[code] || 0;
  const discount = pct ? Math.round(subtotal * pct / 100) : 0;
  const gift = site === 'paris' && subtotal >= GIFT_AT * 100;
  const id = `${S.prefix}-${pick.day}12-${rand(4)}`;

  // Chemin de retour sur la page (même origine que l'appel)
  const path = /^\/[a-z0-9/_-]{0,80}$/i.test(b.path || '') ? b.path : '/';
  const back = origin + path;

  const f = new URLSearchParams();
  f.set('mode', 'payment');
  f.set('locale', 'fr');
  f.set('adaptive_pricing[enabled]', 'false'); // toujours en euros, pas de conversion de devise
  f.set('success_url', `${back}?paid={CHECKOUT_SESSION_ID}`);
  f.set('cancel_url', `${back}?annule=1`);
  f.set('client_reference_id', id);
  f.set('expires_at', String(Math.floor(Date.now() / 1000) + 30 * 60));
  if (mail) f.set('customer_email', mail);
  lines.forEach((l, i) => {
    f.set(`line_items[${i}][quantity]`, String(l.qty));
    f.set(`line_items[${i}][price_data][currency]`, 'eur');
    f.set(`line_items[${i}][price_data][unit_amount]`, String(l.cents));
    f.set(`line_items[${i}][price_data][product_data][name]`, l.name);
    if (l.desc) f.set(`line_items[${i}][price_data][product_data][description]`, l.desc.slice(0, 300));
  });
  if (pct) f.set('discounts[0][coupon]', await coupon(env, code, pct));
  // Frais de livraison en « shipping » : le code promo ne s'applique pas dessus
  if (deliv) {
    f.set('shipping_options[0][shipping_rate_data][type]', 'fixed_amount');
    f.set('shipping_options[0][shipping_rate_data][display_name]', 'Livraison à domicile');
    f.set('shipping_options[0][shipping_rate_data][fixed_amount][amount]', String(delivCents));
    f.set('shipping_options[0][shipping_rate_data][fixed_amount][currency]', 'eur');
  }
  const md = { order: id, site, mode: deliv ? 'livraison' : 'retrait', day: String(pick.day), slot: pick.slot, name, tel, promo: pct ? code : '', gift: gift ? '1' : '', address: addr, note };
  for (const [k, v] of Object.entries(md)) { f.set(`metadata[${k}]`, v); f.set(`payment_intent_data[metadata][${k}]`, v); }
  f.set('payment_intent_data[description]', `${S.label} · Noël · ${id}`);
  f.set('custom_text[submit][message]', deliv ? `Livraison le ${pick.day} décembre, entre ${pick.slot.replace(' – ', ' et ')}, au ${addr}.` : `Retrait le ${pick.day} décembre, ${pick.slot.replace(' – ', ' à ')}, ${S.place}.`);

  // Moyens de paiement : carte (Apple Pay et Google Pay passent par la carte), Link et PayPal. Rien d'autre (pas de Klarna, Amazon Pay…).
  // Variable PAY_METHODS pour changer la liste ; si PayPal n'est pas encore activé dans Stripe, on retombe sur carte + Link.
  const methods = String(env.PAY_METHODS || 'card,link,paypal').split(',').map(x => x.trim()).filter(Boolean);
  const setMethods = list => { [...f.keys()].filter(k => k.startsWith('payment_method_types')).forEach(k => f.delete(k)); list.forEach((m, i) => f.set(`payment_method_types[${i}]`, m)); };
  setMethods(methods);
  let sess;
  try { sess = await stripe(env, 'checkout/sessions', f); }
  catch (e) {
    if (!/payment_method_types|payment method type/i.test(String(e.message))) throw e;
    console.warn('Moyen de paiement refusé par Stripe, repli sur carte + Link :', e.message);
    setMethods(methods.filter(m => m === 'card' || m === 'link'));
    sess = await stripe(env, 'checkout/sessions', f);
  }
  await sb(env, 'noel_orders', { method: 'POST', prefer: 'return=minimal', body: {
    id, site, client_slug: S.slug, status: 'pending', lines: lines.map(({ cents, ...l }) => ({ ...l, cents })),
    subtotal_cents: subtotal, discount_cents: discount, delivery_cents: delivCents, total_cents: subtotal - discount + delivCents, promo: pct ? code : null, gift,
    address: deliv ? (note ? `${addr} · ${note}` : addr) : null,
    pickup_day: String(pick.day), pickup_slot: pick.slot, name, tel, email: mail || null,
    stripe_session: sess.id, livemode: !!sess.livemode,
  } });
  return json({ url: sess.url, id }, 200, cors);
}

async function order(url, env, cors) {
  const s = String(url.searchParams.get('session_id') || '');
  if (!/^cs_[A-Za-z0-9_]{10,200}$/.test(s)) return json({ error: 'Session invalide' }, 400, cors);
  let [o] = await sb(env, `noel_orders?stripe_session=eq.${enc(s)}&select=id,site,status,lines,subtotal_cents,discount_cents,delivery_cents,total_cents,address,promo,gift,pickup_day,pickup_slot,name`) || [];
  if (!o) return json({ error: 'Commande introuvable' }, 404, cors);
  // Le webhook peut arriver une seconde après le retour du client : on demande à Stripe directement.
  if (o.status === 'pending' && env.STRIPE_SECRET_KEY) {
    const sess = await stripe(env, 'checkout/sessions/' + s, null, 'GET');
    if (sess.payment_status === 'paid') { await markPaid(env, sess); o.status = 'paid'; }
  }
  o.first = String(o.name || '').trim().split(/\s+/)[0]; delete o.name;
  return json(o, 200, cors);
}

async function webhook(req, env) {
  const raw = await req.text();
  if (!await verifySig(raw, req.headers.get('stripe-signature') || '', env.STRIPE_WEBHOOK_SECRET)) return new Response('signature', { status: 400 });
  const ev = JSON.parse(raw), sess = ev.data && ev.data.object;
  if ((ev.type === 'checkout.session.completed' && sess.payment_status === 'paid') || ev.type === 'checkout.session.async_payment_succeeded') await markPaid(env, sess);
  if (ev.type === 'checkout.session.expired' || ev.type === 'checkout.session.async_payment_failed')
    await sb(env, `noel_orders?stripe_session=eq.${enc(sess.id)}&status=eq.pending`, { method: 'PATCH', prefer: 'return=minimal', body: { status: ev.type.endsWith('expired') ? 'expired' : 'failed' } });
  return new Response('ok');
}

// Passe la commande en « payée » une seule fois (le filtre status=pending évite les doublons d'emails).
async function markPaid(env, sess) {
  const rows = await sb(env, `noel_orders?stripe_session=eq.${enc(sess.id)}&status=in.(pending,expired)`, { method: 'PATCH', prefer: 'return=representation', body: {
    status: 'paid', paid_at: new Date().toISOString(), stripe_payment_intent: sess.payment_intent || null,
    amount_paid_cents: sess.amount_total ?? null, email: (sess.customer_details && sess.customer_details.email) || undefined,
  } });
  if (rows && rows[0]) await Promise.all([mails(env, rows[0]).catch(e => console.error('mail', e)), notify(env, rows[0])]);
}

// ════════════════ Emails (Brevo) ════════════════
async function mails(env, o) {
  if (!env.BREVO_API_KEY) return;
  const S = SITES[o.site], e = c => (c / 100).toLocaleString('fr-FR', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 }) + ' €';
  const deliv = (o.delivery_cents || 0) > 0;
  const when = deliv ? `jeudi ${o.pickup_day} décembre, entre ${o.pickup_slot.replace(' – ', ' et ')}` : `jeudi ${o.pickup_day} décembre, ${o.pickup_slot.replace(' – ', ' à ')}`;
  const rows = o.lines.map(l => `<tr><td style="padding:6px 0">${l.qty > 1 ? l.qty + ' × ' : ''}<b>${esc(l.name)}</b><br><span style="color:#6b7280;font-size:13px">${esc(l.desc)}</span></td><td style="padding:6px 0;text-align:right;white-space:nowrap">${e(l.cents * l.qty)}</td></tr>`).join('')
    + (o.gift ? `<tr><td style="padding:6px 0"><b>Six huîtres n°3</b></td><td style="text-align:right">Offertes</td></tr>` : '')
    + (o.discount_cents ? `<tr><td style="padding:6px 0">Code ${esc(o.promo)}</td><td style="text-align:right">−${e(o.discount_cents)}</td></tr>` : '')
    + (deliv ? `<tr><td style="padding:6px 0">Livraison à domicile</td><td style="text-align:right">${e(o.delivery_cents)}</td></tr>` : '')
    + `<tr><td style="padding:10px 0 0;border-top:1px solid #e5dccb"><b>Payé</b></td><td style="padding:10px 0 0;border-top:1px solid #e5dccb;text-align:right"><b>${e(o.amount_paid_cents ?? o.total_cents)}</b></td></tr>`;
  const table = `<table style="width:100%;border-collapse:collapse;font-size:15px">${rows}</table>`;
  const wrap = inner => `<div style="background:#F6F1E7;padding:28px 16px;font-family:Inter,Arial,sans-serif;color:#0D255C"><div style="max-width:520px;margin:0 auto;background:#fff;border-radius:14px;padding:28px">${inner}</div></div>`;
  const send = (to, subject, html, replyTo) => fetch('https://api.brevo.com/v3/smtp/email', { method: 'POST',
    headers: { 'api-key': env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender: { name: S.label, email: env.SENDER_EMAIL }, to: [].concat(to).map(email => ({ email })), subject, htmlContent: html, ...(replyTo ? { replyTo: { email: replyTo } } : {}) }) });
  // NOTIFY_PARIS / NOTIFY_SURZUR : une ou plusieurs adresses séparées par des virgules
  const shopList = String(env['NOTIFY_' + o.site.toUpperCase()] || '').split(/[\s,;]+/).filter(x => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x));
  const jobs = [];
  if (o.email) jobs.push(send(o.email, `Votre commande de Noël ${o.id}`, wrap(
    `<p style="font-size:12px;letter-spacing:.16em;text-transform:uppercase;color:#D09D39;margin:0 0 6px">Commande ${o.id}</p>
     <h1 style="font-family:'Playfair Display',Georgia,serif;font-weight:500;font-size:26px;margin:0 0 12px">Merci, ${esc(String(o.name).split(' ')[0])}.</h1>
     <p style="margin:0 0 18px">${deliv ? `Votre commande sera livrée <b>${when}</b>, au ${esc(o.address)}.` : `Votre commande vous attend <b>${when}</b>, ${S.place}. Donnez simplement votre nom sur place.`}</p>${table}
     <p style="font-size:13px;color:#6b7280;margin:18px 0 0">${o.site === 'surzur' ? 'Huîtres fermées, à emporter.' : ''} Une question ? Répondez à cet email.</p>`), shopList[0]));
  const shop = shopList.length ? shopList : null;
  if (shop) jobs.push(send(shop, `Noël${deliv ? ' · LIVRAISON' : ''} · ${o.pickup_day}/12 ${o.pickup_slot} · ${o.name} · ${e(o.amount_paid_cents ?? o.total_cents)}`, wrap(
    `<h1 style="font-family:'Playfair Display',Georgia,serif;font-weight:500;font-size:22px;margin:0 0 10px">Nouvelle commande ${o.id}</h1>
     <p style="margin:0 0 16px"><b>${esc(o.name)}</b> · ${esc(o.tel)}${o.email ? ' · ' + esc(o.email) : ''}<br>${deliv ? `<b>Livraison</b> ${when}<br>${esc(o.address)}` : `Retrait ${when}`}</p>${table}`), o.email));
  await Promise.all(jobs);
}


// ════════════════ Notification sur les téléphones de l'équipe (Web Push) ════════════════
// Mêmes abonnements que le back-office (table push_subs, clés VAPID dans app_kv, créées par resa-notify).
// Paris → famille « drevici », Surzur → « drevici-surzur ». Une commande de test ne va qu'aux téléphones abonnés depuis la préview.
const FAM = { paris: 'drevici', surzur: 'drevici-surzur' };
async function notify(env, o) {
  try {
    const subs = await sb(env, `push_subs?fam=eq.${enc(FAM[o.site])}&select=*`) || [];
    const liv = (o.delivery_cents || 0) > 0;
    const what = o.lines.map(l => `${l.qty > 1 ? l.qty + ' × ' : ''}${l.name}`).join(', ');
    const data = { title: `${o.livemode ? '' : '[Test] '}Commande de Noël · ${(o.amount_paid_cents ?? o.total_cents) / 100} €`,
      body: `${o.name} · ${liv ? 'Livraison' : 'Retrait'} le ${o.pickup_day}/12, ${o.pickup_slot} · ${what}`, tag: 'noel-' + o.id };
    await Promise.allSettled(subs.filter(x => o.livemode ? !/-test$/.test(x.client_slug) : /-test$/.test(x.client_slug)).map(x => sendPush(env, x, data)));
  } catch (e) { console.log('notify', e && e.message); }
}
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4)), c => c.charCodeAt(0));
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
let VAPID = null;
async function vapid(env) {
  if (VAPID) return VAPID;
  const row = (await sb(env, 'app_kv?key=eq.vapid&select=value') || [])[0];
  if (!row) throw new Error('clés VAPID absentes');
  const key = await crypto.subtle.importKey('jwk', row.value.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  VAPID = { key, pub: row.value.pub }; return VAPID;
}
async function hmacB(key, data) { const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']); return new Uint8Array(await crypto.subtle.sign('HMAC', k, data)); }
async function pushBody(sub, text) {
  const te = new TextEncoder(), ua = unb64u(sub.p256dh), authS = unb64u(sub.auth);
  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const as = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, kp.privateKey, 256));
  const ikm = await hmacB(await hmacB(authS, shared), cat(te.encode('WebPush: info\0'), ua, as, new Uint8Array([1])));
  const salt = crypto.getRandomValues(new Uint8Array(16)), prk = await hmacB(salt, ikm);
  const cek = (await hmacB(prk, cat(te.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmacB(prk, cat(te.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
  const k = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, k, cat(te.encode(text), new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 16, 0]), new Uint8Array([as.length]), as, ct);
}
async function sendPush(env, sub, data) {
  try {
    const V = await vapid(env), aud = new URL(sub.endpoint).origin;
    const h = b64u(new TextEncoder().encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))), c = b64u(new TextEncoder().encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'https://beltab.app' })));
    const sig = b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, V.key, new TextEncoder().encode(h + '.' + c)));
    // Le toucher sur la notification ouvre la page des commandes de Noël, à côté du back-office de l'appareil
    let url = ''; try { url = new URL('noel-commandes', sub.app_url || '').href; } catch {}
    const payload = JSON.stringify({ title: data.title, body: String(data.body || '').slice(0, 180), url, tag: data.tag || '', badge: 0 });
    const r = await fetch(sub.endpoint, { method: 'POST', headers: { TTL: '86400', Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', Authorization: `vapid t=${h}.${c}.${sig}, k=${V.pub}` }, body: await pushBody(sub, payload) });
    if (r.status === 404 || r.status === 410) { await sb(env, `push_subs?id=eq.${enc(sub.id)}`, { method: 'DELETE' }).catch(() => {}); return false; }
    return r.ok;
  } catch (e) { console.log('push err', e && e.message); return false; }
}

// ════════════════ Stripe ════════════════
async function stripe(env, path, form, method = 'POST') {
  const r = await fetch('https://api.stripe.com/v1/' + path, { method,
    headers: { authorization: 'Bearer ' + env.STRIPE_SECRET_KEY, ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}), 'stripe-version': '2024-06-20' },
    body: form ? form.toString() : undefined });
  const j = await r.json();
  if (!r.ok) { const err = new Error('Stripe ' + r.status + ' ' + JSON.stringify(j.error || j)); err.code = j.error && j.error.code; throw err; }
  return j;
}
// Un coupon Stripe par code promo (créé à la première utilisation, réutilisé ensuite)
async function coupon(env, code, pct) {
  const id = `NOEL-${code}-${pct}`;
  const f = new URLSearchParams({ id, percent_off: String(pct), duration: 'once', name: `Code ${code}` });
  try { await stripe(env, 'coupons', f); } catch (e) { if (e.code !== 'resource_already_exists') throw e; }
  return id;
}
// Signature Stripe : en-tête « t=…,v1=… », HMAC-SHA256 de « t.corps », tolérance 5 minutes
async function verifySig(raw, header, secret) {
  if (!secret) return false;
  const parts = Object.fromEntries(header.split(',').map(p => p.split('=')).filter(p => p.length === 2).map(([k, v]) => [k.trim(), v]));
  const t = +parts.t, sigs = header.split(',').filter(p => p.startsWith('v1=')).map(p => p.slice(3));
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - t) > 300) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${raw}`)));
  const hex = [...mac].map(b => b.toString(16).padStart(2, '0')).join('');
  return sigs.some(s => s.length === hex.length && [...s].reduce((d, c, i) => d | (c.charCodeAt(0) ^ hex.charCodeAt(i)), 0) === 0);
}

// ════════════════ Outils ════════════════
async function sb(env, path, { method = 'GET', body, prefer } = {}) {
  const k = env.SUPABASE_SERVICE_KEY || '';
  const h = { apikey: k, 'content-type': 'application/json' };
  if (!k.startsWith('sb_')) h.authorization = 'Bearer ' + k;
  if (prefer) h.prefer = prefer;
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error('Supabase ' + r.status + ' ' + await r.text());
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}
const rand = n => { const a = crypto.getRandomValues(new Uint8Array(n)); return [...a].map(x => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[x % 32]).join(''); };
const enc = encodeURIComponent;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const originOk = (o, env) => String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean).some(a => o === a || (a.startsWith('*.') && o.endsWith(a.slice(1))));
function corsHeaders(req, env) {
  const o = req.headers.get('origin') || '';
  return { 'access-control-allow-origin': originOk(o, env) ? o : 'null', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type', vary: 'origin' };
}
const json = (o, s, h) => new Response(JSON.stringify(o), { status: s, headers: { ...h, 'content-type': 'application/json' } });
