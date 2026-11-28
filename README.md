# Preflight

**Rehearse a Flagsmith change against 5,000 identities before it ships.**

Flagsmith tells you what your configuration *is*. Preflight tells you what changing it will *do* — before you change it.

A one-line segment edit can silently re-price thousands of customers. The dashboard shows you the rule; it does not show you the people the rule moves. Preflight evaluates your real configuration and a proposed one against the same sample of identities, using **Flagsmith's own flag engine**, and reports exactly who ends up with something different — **why** each of them moved, and which targeting rules can never fire at all.

## Demo

[Watch the 84-second demo](docs/preflight-demo.mp4) — one continuous camera pass through the real app: the rehearsal, the 1,271 identities it moves, the 3D population, the targeting audit, and the CI gate.

[![Preflight demo](docs/preflight-demo-poster.png)](docs/preflight-demo.mp4)

The film is built with [Bang Motion](https://github.com/bangtutorial/bang-motion) from real captures of this app; rebuild instructions and the shot list are in [`video/README.md`](video/README.md).

## Try it in 60 seconds (no Flagsmith required)

```bash
npm install
npm run demo          # builds the UI and serves it on http://127.0.0.1:8787
```

The demo runs the real API and the real flag engine against a bundled, sanitized environment document, with a clearly labelled sample experiment result. The header shows `demo data`, and `apply` is disabled. It exists so you can see a blast radius before setting anything up; the live path is below.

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

## The problem

Feature flags move behaviour at runtime, which means a configuration change is a production change. Most teams review the *diff*, not the *population*.

Two failures this catches:

1. **A threshold move re-prices people.** Raising VIP entry from $500 to $1,000 doesn't just exclude new customers — every existing customer between $500 and $1,000 loses VIP pricing on their next request. That is 25.4% of the sample above.
2. **An override shadows the default.** The demo environment has `beta_invite` with a `Beta cohort` segment whose rule is `IS_SET(country)`. That matches every identified customer, so the environment default has never been served to anyone. Turning the flag off changes nothing: the simulation reports **0 of 5,004** changed, which is the useful answer — the obvious fix is a no-op.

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

It also reads the running experiment's results, so the evidence behind a change sits next to its consequences.

### Why, not just how many

A count is only useful if you can act on it. Every changed identity is attributed to a cause taken from the engine's own segment membership:

- **Left VIP** — the identity no longer matches a segment, so that segment's overrides stop applying.
- **Entered VIP** — the threshold move brought it in.
- **Override in Beta cohort** — an override itself changed.
- **Default value** — no segment override covers it.

The report groups identities by cause, so 1,271 is not a wall of red. It is "1,271 left VIP", followed by the flag values each one moves to.

### Targeting audit

`preflight audit` — and the panel in the UI — scans the same sample for configuration that cannot do anything:

- a segment that matches no identity;
- an override that never wins, because a higher-priority segment covers every member;
- a segment that matches everyone (the demo's `Beta cohort` is `IS_SET(country)`);
- an override that repeats the default value;
- a flag that resolves to the same value for every identity;
- **a default nobody receives**, because an override covers 100% of the sample. `beta_invite`'s default has never been served, so editing it is a no-op.

That last finding is the one operators cannot see today, and the one that wastes the most time. `--strict` exits `1` on high findings, so the audit can gate a configuration change the same way `check` gates a flag change.

### The population view

![Preflight with the VIP threshold dragged to $1,500](docs/slider-1500.png)

Every point is one identity from the same 5,004-identity sample: X is lifetime value, Y is order count, Z is country. Points stay gray while their configuration is unchanged; the ones a rehearsal would move are redrawn larger and red. The two outlines mark the VIP boundary before and after the change, so the slice between them is the blast radius.

It is a rendering of the simulation above it, not a second calculation — and it is loaded as a separate chunk, so the base app stays under 8 kB.

![A rehearsal with its causes, and the targeting audit](docs/targeting-audit.png)

### Why this belongs inside Flagsmith

Change Requests give Flagsmith an approval step already, but approvers see a diff, not the population it moves. Both features here are dashboard-shaped:

- **Impact preview on a change request** — run the two-model diff before approval and attach "1,271 identities, 1,271 left VIP" to the request.
- **Targeting lint** — flag dead segments, shadowed overrides and unreachable defaults next to the environment settings where they are created.

Neither needs a new evaluator. Both are the engine's own segment membership, aggregated — which is why Preflight can be a tab, a CLI and a CI check without three implementations.

---

## Quickstart

Requirements: Node 20.6+ for the bundled demo. The live path also needs Docker and a self-hosted Flagsmith instance.

```bash
# 1. Flagsmith, if you do not have it
git clone https://github.com/Flagsmith/flagsmith.git ../flagsmith
(cd ../flagsmith && docker compose up -d)

# 2. This project
npm install
cp .env.example .env

# 3. A sample environment: flags, segments, an experiment, and one deliberately
#    broken segment so there is something real to find.
FLAGSMITH_ADMIN_KEY=<master API key> npm run setup -- --org Marigold --start

# 4. Add to .env:
#    VITE_FLAGSMITH_ENV_KEY  client-side environment key
#    FLAGSMITH_SERVER_KEY    server-side SDK key (starts with "ser.")
#    FLAGSMITH_ADMIN_KEY     master API key (only needed to apply)
#
#    The document endpoint rejects client keys, so the server key is required.
#    Mint one at Environment settings -> SDK keys.

# 5. Rehearse something
npm run preflight -- check --proposal tighten-vip

# 6. Or open the UI (Vite prints the exact URL)
npm run dev
```

## Run it as a service

`vite.config.js` mounts the API during development. The same handler runs standalone, serving the built UI and the API from one origin. `npm run demo` is that server pointed at the bundled document instead of a live instance:

```bash
npm run build
npm start            # http://127.0.0.1:8787
```

`GET /api/preflight/health` returns the connected environment, its flag and segment counts, and the engine in use. `PORT` overrides the port; `HOST` defaults to loopback.

Nothing in `server/app.cjs` imports Vite. Routing, validation, caching and error codes are plain Node, which is what keeps the dev server and the production server from drifting apart.

## Tests

```bash
npm test
```

Fourteen tests over a sanitized environment document: override coverage, monotonic threshold moves, a change to the current value being a no-op, deterministic sampling, the document staying immutable, rejection of unknown segments, full attribution of every changed identity, the audit's findings (including the unreachable default), and the offline demo serving the bundled document without a Flagsmith key while refusing writes.

`setup.mjs` is idempotent: run it twice and every object is adopted rather than duplicated. Its sample environment is where the numbers above come from.

---

## CLI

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
| `@flagsmith/nodejs` engine | `buildEnvironmentModel`, `getEvaluationContext`, `evaluateSegments`, `evaluateFeatures` — the same evaluator the server SDK runs. Preflight does not reimplement targeting, so its decisions cannot drift from production. Keeping the segment and feature calls separate is what exposes *which* segments matched and which offset won, so the blast radius can be explained. |
| Admin API | Reads experiment results for the UI; applies an approved change with `PATCH`. |
| Segments and overrides | The unit of change. A mutation is applied to a clone of the document, never to a hand-written approximation. |

The delete test: remove Flagsmith and Preflight has no evaluator, no document, and no numbers. The flag engine is the product.

---

## How it works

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
```

Three details worth knowing:

1. **Sample, not proof.** 5,000 random identities plus 4 boundary identities (0 and the extremes of every numeric trait). Boundary cases catch a threshold that lands exactly on a value. A larger `--count` is slower, not different.
2. **Same engine, two models.** The mutation never touches the live document. `mutate()` deep-clones it, and both models are built from documents in memory.
3. **`verify` is a wiring check.** It runs the official `@flagsmith/nodejs` client with local evaluation and compares its decisions with Preflight's, identity by identity. Same underlying engine, different call path: it proves the traits and context are wired correctly.

---

## Honest limits

- **A sample cannot prove absence.** "0 changed" means none of the 5,004 sampled identities changed, not that nobody would.
- **Identity-level overrides are not modelled.** Segment rules, segment overrides, and defaults are.
- **One change at a time.** Preflight answers "what does *this* change do", not "what does this batch do".
- **Generic proposals only understand numeric segment conditions** and numeric feature values. The curated demo proposals are explicit.
- **Apply needs a master API key.** Reads, simulations, checks and verification need only a server SDK key.
- **The population view is a rendering, not extra evidence.** It draws the same 5,004-identity sample the report is computed from.
- **Not a hosted service.** It is a local developer tool and a CI step.
- **The bundled demo is sample data.** `npm run demo` uses a sanitized environment document and a labelled sample experiment, not a live Flagsmith instance.

---

## Checks this repository passed

- `npm run build` — clean Vite build.
- `preflight verify --count 25` — 29 identities, 174 flag decisions, zero divergence from `@flagsmith/nodejs`.
- `preflight check --proposal tighten-vip` — 1,271 / 5,004 changed (25.4%), exit code 1 at `--max-blast 15`.
- Slider rehearsal in the UI: VIP threshold dragged from $1,000 to $1,500 → 2,517 / 5,004 (50.3%), with the card, report and population view all updating.
- `preflight check --proposal retire-beta` — 5,004 / 5,004 changing, because the Beta cohort override shadows the default.
- Segment-rule apply round-trip against a live instance: `500 → 1000 → 500`, each step read back from the environment document.
- Feature-value apply round-trip: `50 → 30 → 50`.
- `preflight audit` — 1 high (the `beta_invite` default is never served) and 4 notes over 5,004 identities.
- `preflight simulate --proposal tighten-vip` — 1,271 changed, all attributed to "Left VIP".
- `npm test` — 14 / 14 passing.
- `npm run demo` — serves the bundled environment with no Flagsmith instance: 5,004 identities, 8 proposals, a sample experiment, and `apply` refused with HTTP 400.
- Production smoke test: `/api/preflight/health` 200, UI 200, missing asset 404, SPA route 200, wrong method 405, non-numeric slider value 400.
- UI rendered against the live environment with no console errors, including the WebGL population view at 5,004 points and the 1,271-identity highlight after a rehearsal.

---

MIT licensed. Built for the WeMakeDevs × Flagsmith **Toggle Wars** hackathon, Track 03 — Build on Open Source Flagsmith.
