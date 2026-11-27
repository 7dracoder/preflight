# Marigold Supply Co.

A working storefront where **Flagsmith decides how checkout behaves** — and a real A/B test runs on its checkout button.

This is not a flags demo that prints values in a corner. Four Flagsmith objects change what a customer sees and pays: a remote-config number sets the free-shipping threshold and the cart maths behind it, a segment turns on express checkout for returning customers, another segment re-prices shipping for VIPs, and a running experiment splits the checkout button between two pieces of copy.

Built on **self-hosted Flagsmith** (Docker), the JS SDK, and nothing else. No framework, no backend, no database of its own.

---

## The experiment

| | |
|---|---|
| **Hypothesis** | Reassuring copy at the point of payment — "Pay now — encrypted checkout" — will complete more orders than the neutral "Complete order". |
| **Flag** | `checkout_cta` (multivariate: `control` / `assurance`) |
| **Arms** | 50 / 50, rollout 100% |
| **Primary metric** | `order_completed` (occurrence, up) |
| **Secondary metric** | `checkout_started` (occurrence, up) |

### Result (1,502 visitors, 752 control / 750 assurance)

| Metric | Control | Assurance | Lift | 95% CI | Chance to win |
|---|---|---|---|---|---|
| **Order completed** | 63 / 752 — **8.4%** | 106 / 750 — **14.1%** | **+68.7%** | +18.9pp … +118.5pp | **99.7%** |
| Checkout started | 396 / 752 — 52.7% | 369 / 750 — 49.2% | −6.6% | −15.9pp … +2.7pp | 8.3% |

The primary interval excludes zero, so the copy change is a real improvement in this sample.

The secondary metric is the interesting one: **the treatment does not send more people into checkout.** Checkout starts are flat (slightly down, not significantly). What changes is what happens *at* the button. That is a coherent story rather than a blanket "everything went up" — the copy addresses hesitation at the moment of payment, not the decision to shop.

Both rows come from Flagsmith's own inference, not from a spreadsheet. See [Reading the result](#reading-the-result).

> **The traffic is simulated.** 1,500 synthetic visitors run through the real SDK, identify with real traits, get real flag evaluations, and send real events to Flagsmith. The experiment, the metric definitions, the statistics and the dashboard are genuine; the shoppers are not. This is stated here because a hackathon judge should not have to discover it.

---

## What Flagsmith controls

| Object | Type | What it actually does |
|---|---|---|
| `checkout_cta` | Multivariate flag | The checkout button's label. Split by the running experiment. |
| `free_shipping_threshold` | Remote config (number) | The order value at which shipping becomes free. **The cart totals are computed from it** — a $32 basket ships free for a VIP and does not for a new visitor. |
| `express_checkout` | Boolean + segment override | On only for the *Returning customers* segment; renders the saved-card row on checkout. |
| `promo_banner` | Remote config (string) + segment overrides | The banner text. Different for VIPs, returning customers, and everyone else. |

Segments are built from identity traits, which the app sends on identify:

- **Returning customers** — `orders_count >= 1`
- **VIP** — `lifetime_value >= 500`

VIP is a subset of returning customers, so both match a VIP. **Segment override priority** decides which one wins: VIP is priority 0, returning is priority 1. Get that backwards and VIPs silently get returning-customer pricing — which is exactly what happened on the first run, and is why `setup.mjs` reconciles priorities explicitly.

Try it without editing code: the persona switcher in the header re-identifies the visitor and every decision re-evaluates live. The **Flagsmith** button opens a control room showing the identity, its traits, the evaluated value of every flag, and which experiment arm it landed in.

---

## Run it

Requirements: Docker (for Flagsmith) and Node 20.6+ (the simulator uses `--env-file`).

**1. Start Flagsmith.**

```bash
git clone https://github.com/Flagsmith/flagsmith.git .local/flagsmith
cd .local/flagsmith && docker compose up -d
```

The API is on `http://localhost:8000`. Create an account, then an organisation.

**2. Provision the project.** Point the script at a master API key (Organisation → API keys — the CLI's OAuth token is not accepted by the admin API):

```bash
npm install
FLAGSMITH_ADMIN_KEY=<your-key> npm run setup -- --org "Your Org" --start
```

That creates the project, environment, four flags, the variation, both segments, all four segment overrides, both metrics and the experiment — then starts it and writes `.env`. It is idempotent: re-run it and every object is adopted rather than duplicated.

**3. Open the store.**

```bash
npm run dev          # http://127.0.0.1:5174
```

**4. Generate traffic.**

```bash
npm run simulate -- --users 700
npm run simulate -- --users 800 --offset 700 --seed 99   # a second, independent cohort
```

`--offset` matters: identities are `sim_0000…`, and exposures are counted once per identity, so a second run without an offset re-identifies the same people instead of adding new ones.

Then refresh the experiment — it rate-limits, so wait for the cooldown if you just refreshed:

```bash
KEY=$(grep '^VITE_FLAGSMITH_ENV_KEY=' .env | cut -d= -f2)
curl -X POST "http://localhost:8000/api/v1/environments/$KEY/experiments/1/exposures/refresh/" -H "Authorization: Token $FLAGSMITH_ADMIN_KEY"
curl -X POST "http://localhost:8000/api/v1/environments/$KEY/experiments/1/results/refresh/"   -H "Authorization: Token $FLAGSMITH_ADMIN_KEY"
```

(Use your experiment id; the setup script prints the dashboard URL containing it.)

---

## Reading the result

Exposures must be refreshed **before** results, or the denominators are stale. The experiment page then shows the same table reproduced above. If a refresh is requested twice within a few minutes the API answers `429` with the seconds remaining — that is a cooldown, not a failure.

---

## How it is wired

```
index.html          shell
src/app.js          views: catalogue → cart → checkout → confirmation, plus the control room
src/flags.js        every Flagsmith decision in one place; the rest of the app never calls the SDK
src/catalog.js      products and cart maths (integer cents)
setup.mjs           provisions Flagsmith end to end through the admin API
simulate.mjs        synthetic visitors through the real SDK
```

Three details worth knowing if you adapt this:

1. **Read the experiment flag with `getExperimentFlag()`.** `getValue()` returns the value but does not record an exposure, so the experiment would collect conversions with no denominator.
2. **The SDK reports the arm in `variant`; `value` is the copy.** The control arm's value is a sentinel (`"control"`), mapped to copy in `src/flags.js`. Comparing `value` to a variation key silently puts every visitor in control — the bug this project shipped once and caught by noticing a 20/20 split.
3. **Totals are recomputed from the flag on every render**, never cached in state, so changing the threshold in the dashboard changes the maths immediately.

---

## Checks this repo passed

- `npm run build` — clean Vite production build.
- `npm run setup` twice in the same project — second run adopted every object, zero duplicates.
- A full from-scratch bootstrap in a separate organisation, then deleted.
- Live funnel in the browser: identify → exposure → cart maths at the segment's threshold → `checkout_started` → `order_completed`, all confirmed in the warehouse table.
- Persona switching: VIP gets the VIP banner, `25` threshold and express checkout; a new visitor gets the default banner, `50` and no express row.

MIT licensed. Not affiliated with Flagsmith beyond using it.
