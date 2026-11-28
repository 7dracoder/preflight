<p align="center">
  <img src="docs/preflight-hero.jpg" alt="Preflight's 3D population view — every dot is one identity, red means the change moves it" width="100%">
</p>

<h1 align="center">Preflight</h1>

<p align="center"><strong>Rehearse a Flagsmith change against 5,000 identities before it ships.</strong></p>

<p align="center">
  <a href="#try-it-in-60-seconds"><img alt="60-second demo" src="https://img.shields.io/badge/60--second-demo-111111?style=flat-square"></a>
  <a href="docs/preflight-demo.mp4"><img alt="84-second film" src="https://img.shields.io/badge/watch-84--second%20film-b42318?style=flat-square"></a>
  <img alt="14 tests passing" src="https://img.shields.io/badge/tests-14%20passing-2ea44f?style=flat-square">
  <img alt="Node 20.12+" src="https://img.shields.io/badge/node-20.12%2B-339933?style=flat-square&logo=node.js&logoColor=white">
  <img alt="Flagsmith engine" src="https://img.shields.io/badge/powered%20by-Flagsmith%20engine-6f42c1?style=flat-square">
  <img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square">
</p>

<p align="center">
  <a href="#the-four-round-experiment">The experiment</a> ·
  <a href="#use-it-on-your-own-flagsmith">Quickstart</a> ·
  <a href="#cli">CLI</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#honest-limits">Limits</a>
</p>

---

Flagsmith tells you what your configuration **is**. Preflight tells you what changing it will **do** — before you change it.

A one-line segment edit can silently re-price thousands of customers. The dashboard shows you the rule; it does not show you the people the rule moves. Preflight evaluates your real configuration and a proposed one against the same sample of identities, using **Flagsmith's own flag engine**, and reports exactly who ends up with something different — **why** each of them moved, and which targeting rules can never fire at all.

| | |
|---|---|
| **Rehearse** | Evaluate the live document and a mutated copy against the same 5,004 identities. No write, no guess. |
| **Explain** | Attribute every changed identity to a cause: left VIP, entered Beta cohort, an override, or the default. |
| **Gate** | `preflight check --max-blast 15` exits `1` in CI when a change reaches too many people. |

![Preflight rehearsing the VIP threshold move: 1,271 identities, 25.4% blast radius, causes, and the 3D population view](docs/slider-1500.png)

*A rehearsal from round 03, captured while the experiment was still live.*

---

## Try it in 60 seconds

No Flagsmith account, no Docker, no keys. You need Node 20.12 or newer.

```bash
git clone https://github.com/7dracoder/preflight.git
cd preflight
npm install
npm run demo
```

Open **http://127.0.0.1:8787**. If that port is already in use, start it on another one with `PORT=8788 npm run demo`.

The demo runs the real API and the real flag engine against a bundled, sanitized environment document, with a clearly labelled sample experiment. The header shows `demo data`; the experiment is marked `Sample experiment`; `apply` is refused on both the client and the server. It exists so you can see a blast radius before setting anything up.

Drag the VIP threshold, rehearse it, and watch the report and the population view move together.

> Prefer the film? [Watch the 84-second demo](docs/preflight-demo.mp4) — one continuous pass through the app, with narration and captions.

---

## The four-round experiment

The build includes a complete Flagsmith Experimentation loop on the Marigold demo environment — **Create a flag → Pick a metric → Split the traffic → Ship the winner**.

| Round | What happened | Outcome |
|---|---|---|
| **01 · Create a flag** | A multivariate `checkout_cta` flag: `control` (the existing “Complete order” button) and `assurance` (“Pay now — encrypted checkout”). | Two versions, one flag. |
| **02 · Pick a metric** | Primary: **Order completed**. Secondary: **Checkout started**. | Success is a completed order, not a click. |
| **03 · Split the traffic** | 100% rollout, 50/50 split, deterministic on the identity key. | **1,502 exposures**: 752 control, 750 assurance. |
| **04 · Ship the winner** | Rehearse the 100% rollout, then complete the experiment with the winning variant. | **99.66% chance to win** → `assurance` at **100%**. |

### The result

| Variant | Orders | Rate |
|---|---:|---:|
| control | 63 / 752 | 8.38% |
| **assurance** | **106 / 750** | **14.13%** |

**+68.7% relative lift** · 95% credible interval **+18.9% to +118.5%** · **99.66% chance to win**.

The secondary metric is the honest counterpoint: `Checkout started` favoured control (396 vs 369, only an 8.3% chance that assurance is better). The primary metric — completed orders — decided the rollout. Both numbers are in the evidence file, not just the winner.

### Round 04, measured

A winner is still a production change. Before completing the experiment, we rehearsed the winner rollout with Preflight's engine against the same 5,004-identity sample:

| | Identities |
|---|---:|
| control before rollout | 2,516 |
| assurance before rollout | 2,488 |
| identities that would move | **2,516 (50.3%)** |
| assurance after rollout | **5,004 / 5,004** |

Flagsmith completed the experiment with `rollout_decision: variant` and removed the `experiment-3-rollout` segment override. The flag's `assurance` allocation is now **100%**; the results are frozen; every evaluated identity receives the winning CTA.

```bash
curl -sS -X POST \
  "$FLAGSMITH_API_URL/api/v1/environments/$VITE_FLAGSMITH_ENV_KEY/experiments/3/complete/" \
  -H "Authorization: Token $FLAGSMITH_ADMIN_KEY" \
  -H "Content-Type: application/json" \
  -d '{"rollout_decision":"variant","rollout_variant":3}'
```

`rollout_variant` is the multivariate option **id**, not the variant key. Flagsmith 2.295.2+ supports choosing the rollout atomically on completion; the older “end it, then update the flag” order leaves the rollout override in place until the next experiment starts.

> **What is real here?** The flag, metrics, experiment, split, completion and rollout are real Flagsmith objects and real API calls on a self-hosted instance. The 1,502 exposures are **simulated sample traffic** on that demo environment, not production customers. The record is about the workflow and the evidence, not a revenue claim.

**Evidence:** [`docs/experiment-results.json`](docs/experiment-results.json) · **Full write-up:** [`docs/experiment.md`](docs/experiment.md).

---

## Use it on your own Flagsmith

Preflight reads a Flagsmith **environment document** with a server-side SDK key. Rehearsals, audits and CI need only that key. Applying a change also needs an admin key.

Use Flagsmith Cloud (`FLAGSMITH_API_URL=https://api.flagsmith.com`) or a self-hosted instance (API on `http://localhost:8000`).

### 1. Get the keys

| Variable | Needed for | Where to get it |
|---|---|---|
| `VITE_FLAGSMITH_ENV_KEY` | Addressing the environment; reading experiment results | Environment → SDK keys → Client-side |
| `FLAGSMITH_SERVER_KEY` | The environment document and every simulation | Environment → SDK keys → Server-side (`ser.…`) |
| `FLAGSMITH_ADMIN_KEY` | `apply` and experiment results | Organisation → API keys (master) |
| `FLAGSMITH_API_URL` | Self-hosted or Cloud | `http://localhost:8000` (self-hosted) or `https://api.flagsmith.com` |

### 2. Configure

```bash
cp .env.example .env
# edit .env — do not commit it
```

`.env` is gitignored. The document endpoint rejects client-side keys, which is why `FLAGSMITH_SERVER_KEY` is required.

### 3. Run

```bash
npm run build
npm start                 # http://127.0.0.1:8787
```

For development with hot reload:

```bash
npm run dev               # Vite prints the exact URL
```

`PORT` overrides the production port; `HOST` defaults to loopback. `GET /api/preflight/health` returns the connected environment, flag and segment counts, and the engine in use.

### Want a populated environment?

If you are running self-hosted Flagsmith and want the same flags, segments, metrics and experiment used above:

```bash
FLAGSMITH_ADMIN_KEY=<master-key> npm run setup -- --org Marigold --start
```

`setup.mjs` is idempotent: running it twice adopts the existing objects instead of duplicating them. It creates one deliberately broken segment so the targeting audit has something real to find.

### Offline and CI

Export once, then run any command against the saved document — no live instance in the job:

```bash
npm run preflight -- export --out flagsmith.json
npm run preflight -- check --document flagsmith.json --proposal tighten-vip --max-blast 10
```

---

## What it does

Given a proposed change — a segment boundary, a feature value, or a feature toggle — Preflight:

1. loads the live environment document with a server-side SDK key;
2. builds a Flagsmith `EnvironmentModel` from it, and a second model from a copy with the change applied;
3. evaluates the same sampled identities against both;
4. diffs the results per identity and per flag;
5. prints the blast radius, and in the CLI, fails the process above a threshold;
6. in the UI, exposes a slider on every numeric proposal — drag the threshold and the comparison re-runs, with the affected count shown on the card itself.

The UI adds an approval step: a change must be rehearsed before the apply button unlocks, and applying takes two clicks. The CLI requires `--yes`.

### Why, not just how many

Every changed identity is attributed to a cause taken from the engine's own segment membership:

- **Left VIP** — the identity no longer matches a segment, so that segment's overrides stop applying.
- **Entered VIP** — the threshold move brought it in.
- **Override in Beta cohort** — an override itself changed.
- **Default value** — no segment override covers it.

The report groups identities by cause, so 1,271 is not a wall of red. It is “1,271 left VIP”, followed by the flag values each one moves to.

### Targeting audit

`preflight audit` — and the panel in the UI — scans the same sample for configuration that cannot do anything:

- a segment that matches no identity;
- an override that never wins, because a higher-priority segment covers every member;
- a segment that matches everyone (the demo's `Beta cohort` is `IS_SET(country)`);
- an override that repeats the default value;
- a flag that resolves to the same value for every identity;
- **a default nobody receives**, because an override covers 100% of the sample. `beta_invite`'s default has never been served, so editing it is a no-op.

That last finding is the one operators cannot see today, and the one that wastes the most time. `--strict` exits `1` on high findings, so the audit can gate a configuration change the same way `check` gates a flag change.

![Preflight's targeting audit finding a default that is never served, a segment that matches everyone, and flags with no variation](docs/targeting-audit.png)

### The population view

Every point is one identity from the same 5,004-identity sample: X is lifetime value, Y is order count, Z is country. Points stay gray while their configuration is unchanged; the ones a rehearsal would move are redrawn larger and red. The two outlines mark the VIP boundary before and after the change, so the slice between them is the blast radius.

It is a rendering of the simulation above it, not a second calculation — and it is loaded as a separate chunk, so the base app stays under 12 kB.

### Why this belongs inside Flagsmith

Change Requests give Flagsmith an approval step already, but approvers see a diff, not the population it moves. Both features here are dashboard-shaped:

- **Impact preview on a change request** — run the two-model diff before approval and attach “1,271 identities, 1,271 left VIP” to the request.
- **Targeting lint** — flag dead segments, shadowed overrides and unreachable defaults next to the environment settings where they are created.

Neither needs a new evaluator. Both are the engine's own segment membership, aggregated — which is why Preflight can be a tab, a CLI and a CI check without three implementations.

---

## CLI

From a clone, `npx preflight <command>` runs the local CLI; no global install needed.

```
preflight proposals                  list what can be rehearsed for this environment
preflight audit [--strict]           find segments and overrides that can never fire
preflight simulate --proposal <id>   evaluate one change, exit 0
preflight check --proposal <id>      evaluate and enforce --max-blast (default 15%)
preflight check --all                check every proposal; fail if any exceeds the limit
preflight verify                     compare Preflight with @flagsmith/nodejs, decision by decision
preflight apply --proposal <id> --yes  rehearse, then write to Flagsmith
preflight export --out doc.json      save the environment document for offline checks
preflight serve                      start the UI
```

Explicit changes, without a named proposal:

```bash
preflight check --segment VIP --trait lifetime_value --value 1000
preflight check --feature free_shipping_threshold --value 30
preflight check --disable-feature beta_invite
preflight check --disable-override --segment "Beta cohort" --feature beta_invite
```

`--document doc.json` runs any command against a saved document, so CI does not need a live instance. `--json` emits the full result for another tool to consume.

A failing check looks like this:

```
$ preflight check --proposal tighten-vip --max-blast 15

  Change    Raise VIP entry to $1,000
  Mutation  segment-rule · VIP · lifetime_value = 1000
  Sample    5,004 identities · 420 ms

  1,271 changed  (25.4%)   HIGH BLAST RADIUS

  why
    Left VIP  1271

  flag                      changed  before → after
  free_shipping_threshold      1271  25 → 50
  promo_banner                 1271  VIP: free shippi…lready applied. → Welcome back — y…ng at checkout.

  FAIL  1 change(s) above --max-blast 15%
```

Exit code `1` fails a CI job. Nothing is written to Flagsmith.

---

## In CI

```yaml
- run: npm ci
- run: npx preflight check --proposal tighten-vip --max-blast 10
  env:
    FLAGSMITH_API_URL: ${{ vars.FLAGSMITH_API_URL }}
    FLAGSMITH_SERVER_KEY: ${{ secrets.FLAGSMITH_SERVER_KEY }}
```

A change above the threshold fails the job. The tool is read-only unless `apply` is invoked.

---

## How Flagsmith is used

This is not a wrapper around the API — Flagsmith is the thing doing the evaluating.

| Where | What it does |
|---|---|
| `GET /api/v1/environment-document/` | The live configuration, fetched with a server-side key. This is the input to every simulation. |
| `@flagsmith/nodejs` engine | `buildEnvironmentModel`, `getEvaluationContext`, `evaluateSegments`, `evaluateFeatures` — the same evaluator the server SDK runs. Preflight does not reimplement targeting, so its decisions cannot drift from production. Keeping the segment and feature calls separate is what exposes *which* segments matched and which override won, so the blast radius can be explained. |
| Admin API | Reads experiment results for the UI; applies an approved change with `PATCH`. The round 04 rollout used the experiment completion endpoint with `rollout_decision`. |
| Segments and overrides | The unit of change. A mutation is applied to a clone of the document, never to a hand-written approximation. |

The delete test: remove Flagsmith and Preflight has no evaluator, no document, and no numbers. The flag engine is the product.

---

## How it works

```mermaid
flowchart LR
  A[Live environment document] --> B[EnvironmentModel]
  C[Proposed change] --> D[Clone + mutate]
  D --> E[Proposed EnvironmentModel]
  B --> F[Evaluate the same identities]
  E --> F
  F --> G[Per-identity diff]
  G --> H[Blast radius · causes · audit]
```

```
bin/preflight.cjs      CLI: proposals, simulate, check, verify, apply, export, serve
server/app.cjs         HTTP routes shared by Vite and the standalone server
server/index.cjs       production server: dist/ + API on one port
server/simulator.cjs   document -> two EnvironmentModels -> evaluation -> per-flag diff + causes
server/audit.cjs       finds segments and overrides that never fire
server/proposals.cjs   curated demo changes + generic changes for any environment
server/apply.cjs       the only write path; normalises segment rules for the admin API
server/config.cjs      environment variables and the document request
vite.config.js         mounts the same handler in development
src/preflight.js       the interface
src/population.js      the 3D population view (Three.js, lazy-loaded)
test/                  node:test suite over a sanitized document
docs/experiment.md     the four-round experiment record
```

Three details worth knowing:

1. **Sample, not proof.** 5,000 random identities plus 4 boundary identities (0 and the extremes of every numeric trait). Boundary cases catch a threshold that lands exactly on a value. A larger `--count` is slower, not different.
2. **Same engine, two models.** The mutation never touches the live document. `mutate()` deep-clones it, and both models are built from documents in memory.
3. **`verify` is a wiring check.** It runs the official `@flagsmith/nodejs` client with local evaluation and compares its decisions with Preflight's, identity by identity. Same underlying engine, different call path: it proves the traits and context are wired correctly.

---

## Honest limits

- **A sample cannot prove absence.** “0 changed” means none of the 5,004 sampled identities changed, not that nobody would.
- **The sample is generated, not production data.** It is shaped like a customer base (lifetime value, order count, country) so the mechanics are realistic; it is not a copy of anyone's users.
- **The experiment traffic is simulated.** The four-round record above is a real Flagsmith workflow with sample exposures, not a production revenue test.
- **Identity-level overrides are not modelled.** Segment rules, segment overrides, and defaults are.
- **One change at a time.** Preflight answers “what does *this* change do”, not “what does this batch do”.
- **Generic proposals only understand numeric segment conditions** and numeric feature values. The curated demo proposals are explicit.
- **Apply needs a master API key.** Reads, simulations, checks and verification need only a server SDK key.
- **The population view is a rendering, not extra evidence.** It draws the same 5,004-identity sample the report is computed from.
- **Not a hosted service.** It is a local developer tool and a CI step.
- **The bundled demo is sample data.** `npm run demo` uses a sanitized environment document and a labelled sample experiment, not a live Flagsmith instance.

---

## Checks this repository passed

- `npm test` — **14 / 14** passing.
- `npm run build` — clean Vite build.
- `preflight verify --count 25` — 29 identities, 174 flag decisions, zero divergence from `@flagsmith/nodejs`.
- `preflight check --proposal tighten-vip` — 1,271 / 5,004 changed (25.4%), exit code 1 at `--max-blast 15`.
- Slider rehearsal in the UI: VIP threshold dragged from $1,000 to $1,500 → 2,517 / 5,004 (50.3%), with the card, report and population view all updating.
- `preflight check --proposal retire-beta` — 5,004 / 5,004 changing, because the Beta cohort override shadows the default.
- Segment-rule apply round-trip against a live instance: `500 → 1000 → 500`, each step read back from the environment document.
- Feature-value apply round-trip: `50 → 30 → 50`.
- `preflight audit` — 1 high (the `beta_invite` default is never served) and 3 notes over 5,004 identities.
- `preflight simulate --proposal tighten-vip` — 1,271 changed, all attributed to “Left VIP”.
- Round 04 rollout: experiment completed, `assurance` at 100%, **5,004 / 5,004** evaluated identities on the winner, and the experiment override removed.
- `npm run demo` — serves the bundled environment with no Flagsmith instance: 5,004 identities, 8 proposals, a sample experiment, and `apply` refused with HTTP 400.
- Production smoke test: `/api/preflight/health` 200, UI 200, missing asset 404, SPA route 200, wrong method 405, non-numeric slider value 400.
- UI rendered against the live environment with no console errors, including the WebGL population view at 5,004 points and the 1,271-identity highlight after a rehearsal.

---

## Built for

**WeMakeDevs × Flagsmith — Toggle Wars**, Track 03: Build on Open Source Flagsmith.

MIT licensed. The demo film was built with [Bang Motion](https://github.com/bangtutorial/bang-motion) from real captures of this app; the shot list and rebuild instructions are in [`video/README.md`](video/README.md).
