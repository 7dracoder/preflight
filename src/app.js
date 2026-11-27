import {
  PRODUCTS,
  money,
  totals,
  productById,
} from "./catalog.js";
import {
  boot,
  identify,
  decisions,
  flagTable,
  track,
  flushEvents,
  PERSONAS,
} from "./flags.js";

const app = document.getElementById("app");

const state = {
  view: "shop", // shop | checkout | done
  cart: loadCart(),
  persona: null,
  identity: null,
  traits: {},
  decisions: null,
  flags: [],
  order: null,
  panelOpen: new URLSearchParams(location.search).has("panel"),
  notice: "",
  error: "",
};

/* ------------------------------------------------------------------ boot */

function loadCart() {
  try {
    return JSON.parse(localStorage.getItem("marigold_cart") ?? "{}") ?? {};
  } catch {
    return {};
  }
}

function saveCart() {
  localStorage.setItem("marigold_cart", JSON.stringify(state.cart));
}

function initialPersona() {
  const fromUrl = new URLSearchParams(location.search).get("persona");
  if (fromUrl && PERSONAS[fromUrl]) return fromUrl;
  const stored = localStorage.getItem("marigold_persona");
  return stored && PERSONAS[stored] ? stored : "new";
}

function initialIdentity(persona) {
  const fromUrl = new URLSearchParams(location.search).get("user");
  if (fromUrl) return fromUrl;
  const stored = localStorage.getItem("marigold_identity");
  if (stored) return stored;
  const fresh = `${persona}_${crypto.randomUUID().slice(0, 8)}`;
  localStorage.setItem("marigold_identity", fresh);
  return fresh;
}

function refreshDecisions() {
  state.decisions = decisions();
  state.flags = flagTable();
}

async function main() {
  state.persona = initialPersona();
  state.identity = initialIdentity(state.persona);
  state.traits = PERSONAS[state.persona].traits;

  try {
    await boot({ onChange: () => { refreshDecisions(); render(); } });
    await identify(state.identity, state.traits);
    refreshDecisions();
    render();
  } catch (error) {
    app.innerHTML = `
      <div class="fatal">
        <h1>Flagsmith did not load</h1>
        <p>${escapeHtml(error?.message ?? String(error))}</p>
        <p class="muted">Is the stack running? <code>docker compose up -d</code> in <code>.local/flagsmith</code>.</p>
      </div>`;
  }
}

/* ------------------------------------------------------------------ cart */

function cartCount() {
  return Object.values(state.cart).reduce((sum, qty) => sum + qty, 0);
}

function addToCart(id) {
  state.cart[id] = (state.cart[id] ?? 0) + 1;
  saveCart();
  state.notice = `${productById(id).name} added to your bag.`;
  render();
}

function changeQty(id, delta) {
  const next = (state.cart[id] ?? 0) + delta;
  if (next <= 0) delete state.cart[id];
  else state.cart[id] = next;
  saveCart();
  render();
}

/* --------------------------------------------------------------- helpers */

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char]);
}

function cartTotals() {
  return totals(state.cart, state.decisions.shippingThresholdCents);
}

/* ---------------------------------------------------------------- chrome */

function chrome(count) {
  return `
    <header class="topbar">
      <button class="brand" data-action="home">
        <span class="brand-mark">M</span>
        <span class="brand-name">Marigold Supply Co.</span>
      </button>

      <div class="personas" role="group" aria-label="Demo persona">
        <span class="personas-label">Act as</span>
        ${Object.entries(PERSONAS)
          .map(
            ([key, persona]) => `
          <button
            class="chip ${state.persona === key ? "is-on" : ""}"
            data-action="persona"
            data-persona="${key}"
            title="Traits: ${escapeHtml(JSON.stringify(persona.traits))}"
          >${persona.label}</button>`,
          )
          .join("")}
      </div>

      <button class="cart-pill" data-action="cart">
        Bag <span class="cart-count">${count}</span>
      </button>
    </header>`;
}

/* ------------------------------------------------------------------ shop */

function productCard(product) {
  return `
    <article class="product">
      <div class="product-media">
        <img src="${product.image}" alt="${escapeHtml(product.name)}" loading="lazy" onerror="this.remove()" />
        <span class="roast">${product.roast}</span>
      </div>
      <div class="product-body">
        <div class="product-head">
          <h3>${product.name}</h3>
          <span class="price">${money(product.price)}</span>
        </div>
        <p class="note">${product.note}</p>
        <button class="button button-ghost" data-action="add" data-id="${product.id}">Add to bag</button>
      </div>
    </article>`;
}

function cartPanel(t) {
  if (t.count === 0) {
    return `
      <aside class="panel cart" id="cart">
        <h2>Your bag</h2>
        <p class="empty">Nothing in it yet. The coffee is genuinely good.</p>
      </aside>`;
  }

  return `
    <aside class="panel cart" id="cart">
      <h2>Your bag</h2>
      <ul class="lines">
        ${t.lines
          .map(
            (line) => `
          <li class="line">
            <div class="line-name">
              <strong>${line.product.name}</strong>
              <span class="muted">${money(line.product.price)} each</span>
            </div>
            <div class="qty">
              <button data-action="dec" data-id="${line.product.id}" aria-label="Remove one">−</button>
              <span>${line.qty}</span>
              <button data-action="inc" data-id="${line.product.id}" aria-label="Add one">+</button>
            </div>
            <span class="line-total">${money(line.subtotal)}</span>
          </li>`,
          )
          .join("")}
      </ul>

      <dl class="totals">
        <div><dt>Subtotal</dt><dd>${money(t.subtotal)}</dd></div>
        <div><dt>Shipping</dt><dd>${t.shipping === 0 ? "Free" : money(t.shipping)}</dd></div>
        <div class="grand"><dt>Total</dt><dd>${money(t.total)}</dd></div>
      </dl>

      <p class="shipping-hint">
        ${
          t.qualifies
            ? "Free shipping applied."
            : `Add ${money(t.remainingForFreeShipping)} for free shipping.`
        }
      </p>

      <button class="button button-primary" data-action="checkout">Checkout</button>
      ${state.notice ? `<p class="notice">${escapeHtml(state.notice)}</p>` : ""}
    </aside>`;
}

function shopView() {
  const t = cartTotals();
  return `
    <div class="banner">${escapeHtml(state.decisions.promoBanner)}</div>

    <section class="hero">
      <p class="eyebrow">Roasted in small batches · shipped Thursday</p>
      <h1>Coffee that makes the<br />morning worth it.</h1>
      <p class="lede">
        Three coffees, one honest price. Every offer, threshold and button on this
        page is decided by Flagsmith at runtime — not baked into a deploy.
      </p>
    </section>

    <section class="layout">
      <div class="products">
        ${PRODUCTS.map(productCard).join("")}
      </div>
      ${cartPanel(t)}
    </section>`;
}

/* -------------------------------------------------------------- checkout */

function summaryPanel(t, d) {
  return `
    <aside class="panel summary">
      <h2>Order summary</h2>
      <ul class="lines">
        ${t.lines
          .map(
            (line) => `
          <li class="line">
            <div class="line-name"><strong>${line.product.name}</strong><span class="muted">× ${line.qty}</span></div>
            <span class="line-total">${money(line.subtotal)}</span>
          </li>`,
          )
          .join("")}
      </ul>
      <dl class="totals">
        <div><dt>Subtotal</dt><dd>${money(t.subtotal)}</dd></div>
        <div><dt>Shipping</dt><dd>${t.shipping === 0 ? "Free" : money(t.shipping)}</dd></div>
        <div class="grand"><dt>Total</dt><dd>${money(t.total)}</dd></div>
      </dl>
      <p class="variation" title="Which variation of the checkout_cta experiment this visitor was assigned">
        Experiment: <strong>${d.cta.variation}</strong>
        ${d.cta.inExperiment ? "" : "<span class='muted'>(not enrolled)</span>"}
      </p>
    </aside>`;
}

function checkoutView() {
  const t = cartTotals();
  const d = state.decisions;
  const progress = Math.min(100, Math.round((t.subtotal / d.shippingThresholdCents) * 100));

  return `
    <section class="checkout">
      <div class="checkout-main">
        <button class="link" data-action="back">← Back to the shop</button>
        <h1>Checkout</h1>

        ${
          d.expressCheckout
            ? `<div class="express">
                 <span class="express-card">Visa ···· 4242</span>
                 <span class="muted">Saved card — returning customer</span>
               </div>`
            : ""
        }

        <form id="checkout-form" novalidate>
          <label class="field">
            <span>Name</span>
            <input name="name" autocomplete="name" placeholder="Ada Lovelace" />
          </label>
          <label class="field">
            <span>Email</span>
            <input name="email" type="email" autocomplete="email" placeholder="ada@example.com" />
          </label>

          <div class="progress-block">
            <div class="progress-track"><div class="progress-fill" style="width:${progress}%"></div></div>
            <p class="shipping-hint">
              ${
                t.qualifies
                  ? `Free shipping unlocked at ${money(d.shippingThresholdCents)}.`
                  : `You're ${money(t.remainingForFreeShipping)} away from free shipping.`
              }
            </p>
          </div>

          ${
            state.error
              ? `<p class="error" role="alert">${escapeHtml(state.error)}</p>`
              : ""
          }

          <button class="button button-primary cta" type="submit">${d.cta.label}</button>
          <p class="secure">Encrypted in transit. No card is charged — this is a demo checkout.</p>
        </form>
      </div>
      ${summaryPanel(t, d)}
    </section>`;
}

/* ------------------------------------------------------------------ done */

function doneView() {
  const { number, total, email } = state.order;
  return `
    <section class="done">
      <p class="eyebrow">Order ${number}</p>
      <h1>That's the experiment working.</h1>
      <p class="lede">
        ${money(total)} charged to ${escapeHtml(email)}.<br />
        Your <code>order_completed</code> event has been sent to Flagsmith with this
        visitor's identity.
      </p>
      <div class="done-actions">
        <button class="button button-primary" data-action="home">Buy again</button>
        <button class="button button-ghost" data-action="panel">Inspect the flags</button>
      </div>
    </section>`;
}

/* ---------------------------------------------------------- control room */

function controlRoom() {
  if (!state.panelOpen) {
    return `<button class="cr-toggle" data-action="panel" title="Show the Flagsmith decisions behind this page">Flagsmith</button>`;
  }

  return `
    <aside class="cr" aria-label="Flagsmith control room">
      <header class="cr-head">
        <strong>Flagsmith</strong>
        <button class="cr-close" data-action="panel" aria-label="Close">×</button>
      </header>

      <p class="cr-label">Identity</p>
      <p class="cr-identity">${escapeHtml(state.identity)}</p>

      <p class="cr-label">Traits</p>
      <ul class="cr-traits">
        ${Object.entries(state.traits)
          .map(([key, value]) => `<li><span>${key}</span><code>${escapeHtml(value)}</code></li>`)
          .join("")}
      </ul>

      <p class="cr-label">Flags</p>
      <table class="cr-flags">
        <tbody>
          ${state.flags
            .map(
              (flag) => `
            <tr>
              <td><span class="dot ${flag.enabled ? "on" : ""}"></span>${flag.key}</td>
              <td class="cr-value">${escapeHtml(flag.value)}</td>
            </tr>`,
            )
            .join("")}
        </tbody>
      </table>

      <p class="cr-label">Experiment</p>
      <p class="cr-note">
        <code>checkout_cta</code> → variation
        <strong>${state.decisions.cta.variation}</strong>
        ${state.decisions.cta.inExperiment ? "(enrolled)" : "(not enrolled)"}
      </p>
      <p class="cr-note muted">
        Free shipping at ${money(state.decisions.shippingThresholdCents)}${
          state.decisions.expressCheckout ? " · express enabled" : ""
        }
      </p>

      <button class="cr-link" data-action="copy-link">Copy a shareable URL</button>
      ${state.notice ? `<p class="cr-note muted">${escapeHtml(state.notice)}</p>` : ""}
    </aside>`;
}

/* ---------------------------------------------------------------- render */

function render() {
  const view =
    state.view === "checkout"
      ? checkoutView()
      : state.view === "done"
        ? doneView()
        : shopView();

  app.innerHTML = `${chrome(cartCount())}${view}${controlRoom()}`;
}

/* ---------------------------------------------------------------- events */

app.addEventListener("click", async (event) => {
  const target = event.target.closest("[data-action]");
  if (!target) return;
  const { action } = target.dataset;

  if (action === "add") addToCart(target.dataset.id);
  else if (action === "inc") changeQty(target.dataset.id, 1);
  else if (action === "dec") changeQty(target.dataset.id, -1);
  else if (action === "home") {
    state.view = "shop";
    state.notice = "";
    render();
  } else if (action === "back") {
    state.view = "shop";
    state.error = "";
    render();
  } else if (action === "checkout") {
    if (cartCount() === 0) return;
    state.view = "checkout";
    state.error = "";
    track("checkout_started");
    flushEvents();
    render();
  } else if (action === "cart") {
    document.getElementById("cart")?.scrollIntoView({ behavior: "smooth", block: "center" });
  } else if (action === "panel") {
    state.panelOpen = !state.panelOpen;
    state.notice = "";
    render();
  } else if (action === "persona") {
    await switchPersona(target.dataset.persona);
  } else if (action === "copy-link") {
    const url = `${location.origin}${location.pathname}?user=${encodeURIComponent(state.identity)}&persona=${state.persona}`;
    try {
      await navigator.clipboard.writeText(url);
      state.notice = "URL copied.";
    } catch {
      state.notice = url;
    }
    render();
  }
});

app.addEventListener("submit", async (event) => {
  if (event.target.id !== "checkout-form") return;
  event.preventDefault();

  const data = new FormData(event.target);
  const name = String(data.get("name") ?? "").trim();
  const email = String(data.get("email") ?? "").trim();

  if (!name) {
    state.error = "We need a name for the parcel.";
    render();
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    state.error = "That email address doesn't look right.";
    render();
    return;
  }

  const t = cartTotals();
  state.order = {
    number: `MS-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
    total: t.total,
    email,
  };
  state.view = "done";
  state.error = "";
  state.cart = {};
  saveCart();

  track("order_completed");
  await flushEvents();

  render();
});

async function switchPersona(key) {
  const persona = PERSONAS[key];
  if (!persona) return;

  state.persona = key;
  state.identity = persona.identity;
  state.traits = persona.traits;
  localStorage.setItem("marigold_persona", key);
  localStorage.setItem("marigold_identity", persona.identity);

  await identify(persona.identity, persona.traits);
  refreshDecisions();
  state.notice = `Now acting as ${persona.label.toLowerCase()}.`;
  render();
}

addEventListener("pagehide", () => {
  flushEvents();
});

main();
