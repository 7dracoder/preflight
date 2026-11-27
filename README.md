# Flagsmith X-Ray

**A customer says the checkout looks different for them. You have their user id. What did Flagsmith actually decide, and why?**

X-Ray answers that in one screen — then pushes 200 synthetic identities through the same SDK your users hit to find the configuration nobody notices: the segment that matches everyone, the override that can never win, the variation that is never served.

Works against any self-hosted Flagsmith environment. Self-hosted only, because it reads your SDK key and evaluates locally.

![The decision ledger: every flag, its value for this identity, and the SDK's own reason](docs/screenshot-ledger.png)

---

## The two things it does

### 1. Decision ledger — the real provenance, not a guess

Pick an identity, set its traits, and X-Ray shows every flag with the value that identity receives **and the SDK's own reason** for it:

```
checkout_cta             Pay now — encrypted checkout   split · 50% weight      SPLIT; weight=50.0
free_shipping_threshold  25                             segment · VIP           TARGETING_MATCH; segment=VIP
express_checkout         true                            segment · Returning…    TARGETING_MATCH; segment=Returning customers
beta_invite              You're in the beta…             segment · Beta cohort   TARGETING_MATCH; segment=Beta cohort
```

The reason strings come straight out of the Flagsmith JS SDK (`getAllFlags()`), so this is the same evaluation your users get — not a reimplementation that can drift from production. The receipt link reproduces an exact decision for a support thread:

```
?identity=customer_1042&orders_count=12&lifetime_value=940&country=US
```

### 2. Coverage sweep — find configuration that never fires

Send 200 generated identities (trait ranges plus boundary cases) through the SDK, then aggregate what came back:

| Finding | What it means |
|---|---|
| **`Beta cohort` swallows the environment** | A segment matched 200/200 identities. Anything below it — including the default — is unreachable. |
| **`beta_invite` never varies** | One value for every visitor. Either dead config or a flag doing nothing. |
| **`Beta cohort` matches everyone** | The override applies to the whole sample, so the flag's default is dead weight. |

Plus segment coverage bars, experiment arm balance, and flags with no segment in play. Every finding is derived from observed evaluations, and the panel says so: *sampled, not proven.*

![The coverage sweep finding a segment that swallows the environment](docs/screenshot-findings.png)

---

## Why this exists

While building a storefront on self-hosted Flagsmith, a VIP customer was silently getting returning-customer pricing. Both segments matched; both overrides were created at priority 0; the first one won. Nothing in the UI said so — the flag just returned the wrong value.

That class of bug is invisible from the outside and expensive from the inside. X-Ray makes the decision chain visible, and the sweep looks for the shapes that produce it.

---

## Run it

Requirements: Node 20.6+, and a Flagsmith instance (this repo was built against self-hosted, `http://localhost:8000`).

```bash
# 1. Flagsmith, if you do not have it running
git clone https://github.com/Flagsmith/flagsmith.git .local/flagsmith
cd .local/flagsmith && docker compose up -d

# 2. A sample environment worth inspecting (flags, segments, an experiment,
#    and one deliberately broken segment so the sweep has something to find)
cd ../..
npm install
FLAGSMITH_ADMIN_KEY=<master API key> npm run setup -- --org "Your Org" --start

# 3. Open it
npm run dev            # http://127.0.0.1:5174
```

`setup.mjs` writes `.env` with the environment key. It is idempotent — run it twice and every object is adopted rather than duplicated.

The sample environment contains `beta_invite`, whose `Beta cohort` segment uses `IS_SET` on `country` and therefore matches everyone. That is a fixture, not an accident: it is the misconfiguration the sweep is supposed to catch.

---

## How it works

```
src/xray.js   SDK boot, per-identity evaluation, provenance parsing, sweep + analysis
src/app.js    the interface: forge, ledger, findings
src/style.css plain light styling
setup.mjs     provisions the sample environment (including the broken fixture)
```

Three implementation notes:

1. **Provenance is read, not inferred.** `getAllFlags()` returns `reason` for every flag. `TARGETING_MATCH; segment=VIP` becomes a chip; `SPLIT; weight=50.0` becomes the experiment badge. Experiment rollouts arrive as a synthetic segment named `experiment-N-rollout`, which is mapped to "experiment rollout" rather than shown as a segment.
2. **The sweep counts identities, not matches.** A segment that overrides four flags must not report 400% coverage — segment hits are deduplicated per sampled identity.
3. **Sampling, not proof.** 200 identities is enough to catch "matches everyone" and "never varies"; it cannot prove a segment never fires for anyone. The UI says this rather than implying certainty.

---

## Limits, stated plainly

- **Client-side key only.** X-Ray sees what the SDK sees. Segment *definitions* and priorities live behind the admin API and are not shown, which is why findings are phrased as observations ("matched 200/200") rather than assertions about your rules.
- **No write access.** It reads; it never changes your flags.
- **200 identities per sweep** takes roughly 30–40 seconds, because each one is a real identify round-trip. That is the honest cost of evaluating through the SDK instead of reimplementing it.
- **Not a hosted service.** Run it locally; it is a developer tool.

---

## Checks this repo passed

- `npm run build` — clean Vite build.
- Ledger verified against the SDK for a VIP identity and a new visitor: correct segment, correct value, correct arm.
- Sweep run twice (200 identities each): 3 findings, stable across runs, coverage percentages correct after the per-identity fix.
- Desktop layout at 1440px: three columns, no horizontal overflow (`300px | 780px | 360px`). Responsive at 672px.

MIT licensed. Built for the WeMakeDevs × Flagsmith *Toggle Wars* hackathon, Track 03.
