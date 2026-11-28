# The four-round experiment

Preflight was built for **Track 03 — Build on Open Source Flagsmith**, but the build includes a complete Flagsmith Experimentation loop on the Marigold demo environment. This is the record of all four rounds, frozen when the experiment ended.

> **What is real here?** The flag, metrics, experiment, split, completion and winner rollout are real objects and real API calls on a self-hosted Flagsmith instance. The 1,502 exposures are simulated sample traffic on that demo environment, not production customers. This is a record of the workflow and the evidence, not a claim about real revenue.

## Round 01 — Create a flag

| | |
|---|---|
| Feature | `checkout_cta` (multivariate) |
| Control | `control` — the existing “Complete order” button |
| Variation | `assurance` — “Pay now — encrypted checkout” |
| Hypothesis | Reassuring checkout copy converts more completed orders than the neutral control. |

Created by [`setup.mjs`](../setup.mjs), which is idempotent: running it twice adopts the existing objects instead of duplicating them.

## Round 02 — Pick a metric

| Role | Metric | Aggregation | Direction |
|---|---|---|---|
| **Primary** | **Order completed** | occurrence | increase |
| Secondary | Checkout started | occurrence | increase |

Orders, not clicks. A checkout-copy change can increase checkout starts while reducing completed orders if the new copy adds friction; the primary metric has to be the outcome the business cares about.

## Round 03 — Split the traffic

- Rollout: **100%** of eligible identities.
- Split: **50 / 50** between `control` and `assurance`, bucketed deterministically on the identity key.
- Started: `2026-11-27T03:24:12Z`.
- Exposures: **1,502** — 752 control, 750 assurance.

Results, frozen at `2026-11-28T15:34:12Z`:

| Variant | Orders | Rate |
|---|---:|---:|
| control | 63 / 752 | 8.38% |
| **assurance** | **106 / 750** | **14.13%** |

- Relative lift: **+68.7%**
- 95% credible interval: **+18.9% to +118.5%**
- Chance to win: **99.66%**

The secondary metric is the honest counterpoint: `Checkout started` favoured control, 396 / 752 (52.7%) vs 369 / 750 (49.2%), with only an 8.3% chance that assurance is better. The primary metric — completed orders — decided the rollout. That trade-off is visible in [`experiment-results.json`](experiment-results.json), not hidden.

## Round 04 — Ship the winner

A winner is still a production change. Before completing the experiment, Preflight evaluated the 100% rollout against the same 5,004-identity sample it uses everywhere else:

| | Identities |
|---|---:|
| control before rollout | 2,516 |
| assurance before rollout | 2,488 |
| identities that would move | **2,516 (50.3%)** |
| assurance after rollout | **5,004 / 5,004** |

The blast radius was high — half the population — but it was measured, explained and intentional: every moving identity was on the losing control arm of a conclusive experiment.

Flagsmith completed the experiment with the winning variant and removed the experiment's segment override:

```bash
curl -sS -X POST \
  "$FLAGSMITH_API_URL/api/v1/environments/$VITE_FLAGSMITH_ENV_KEY/experiments/3/complete/" \
  -H "Authorization: Token $FLAGSMITH_ADMIN_KEY" \
  -H "Content-Type: application/json" \
  -d '{"rollout_decision":"variant","rollout_variant":3}'
```

`rollout_variant` is the multivariate option **id** (3), not the variant key. The response:

```json
{
  "status": "completed",
  "ended_at": "2026-11-28T15:36:54.014002Z",
  "rollout_decision": "variant",
  "rollout_variant": 3
}
```

After completion:

- the experiment's `experiment-3-rollout` segment override was removed;
- the flag's `assurance` allocation is **100%**;
- **5,004 / 5,004** evaluated identities receive `assurance` and the “Pay now — encrypted checkout” value;
- the results are frozen; the winner is the permanent configuration.

> Flagsmith 2.295.2+ supports choosing the rollout atomically when completing an experiment. The older “end it, then update the flag” order leaves the rollout override in place until the next experiment starts ([Flagsmith #9120](https://github.com/Flagsmith/flagsmith/issues/9120)); the rollout used the atomic completion path and then verified the served configuration instead of trusting the write.

## Evidence

- [`experiment-results.json`](experiment-results.json) — the frozen metrics, inference, winner and post-rollout verification, with no keys.
- [`setup.mjs`](../setup.mjs) — the environment, flags, segments, metrics and experiment.
- [`server/simulator.cjs`](../server/simulator.cjs) — the engine we used to rehearse the rollout.

## What this proves

The four rounds are a loop, not four separate screens: a flag carries the variants, a metric defines success, a split produces evidence, and the winner becomes the default through the same configuration system. Preflight closes the last gap — it shows the population a rollout moves **before** the flag is written.
