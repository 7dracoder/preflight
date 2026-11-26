# Flagsmith Experimentation starter

A one-page app plus a traffic simulator that runs a real A/B test on **self-hosted Flagsmith**.
One flag, one metric, one conversion event, and a setup command that creates all of it for you.

Built for [Toggle Wars](https://www.wemakedevs.org/hackathons/flagsmith), Track 03 — Build on Open
Source Flagsmith. MIT licensed, so take it and change the experiment.

## The experiment it runs out of the box

| | |
|---|---|
| **Question** | Does "Try it free" convert better than "Start free trial" on the primary CTA? |
| **Hypothesis** | "Try it free" converts more visitors to a completed purchase than "Start free trial". |
| **Flag** | `trial_cta_copy` — multivariate, default value `control`, enabled |
| **Variations** | `control` → renders "Start free trial" · `try_it_free` → renders "Try it free" |
| **Metric** | `Purchase completed`, occurrence, direction up, event `purchase_completed` |
| **Split** | 50 / 50, rollout 100% |

## Quickstart

You need a running Flagsmith with experimentation enabled. With the
[official Docker Compose stack](https://docs.flagsmith.com/deployment-self-hosting/hosting-guides/docker):

```bash
git clone --depth 1 https://github.com/Flagsmith/flagsmith.git
cd flagsmith && docker compose up -d          # API on :8000, Postgres, EXPERIMENTATION_ENABLED=true
```

The UI is a separate image. Add this `docker-compose.override.yml` next to the compose file:

```yaml
services:
  frontend:
    image: docker.flagsmith.com/flagsmith/flagsmith-frontend:latest
    environment:
      # The browser calls the API directly, so this must be reachable from the host.
      FLAGSMITH_API_URL: http://localhost:8000/api/v1/
    ports:
      - 8080:8080
    depends_on:
      - flagsmith
```

```bash
docker compose up -d frontend                 # UI on :8080
```

Create the first account at http://localhost:8080, then in **Environment Settings › Warehouse**
choose **Flagsmith database** and enable it. Events then go to the same instance, which is what the
app is configured for.

Now this repo:

```bash
npm install
flagsmith login --api-url http://localhost:8000   # once; the setup script reads this token
npm run setup -- --start                         # creates the flag, metric, experiment; writes .env
npm run dev                                      # http://127.0.0.1:5173
```

Click the button, then send traffic and read the result:

```bash
npm run simulate                                 # 300 identified users
npm run simulate -- --users 500 --lift 1 --seed 7
```

## What `npm run setup` does

It is idempotent — run it as often as you like, it adopts whatever already exists instead of
creating duplicates:

1. organisation → project → environment (mints the client-side SDK key)
2. multivariate flag `trial_cta_copy`, enabled, default value `control`
3. variation `try_it_free` with `key` set (a variation without a key records **no exposures**)
4. metric `Purchase completed` on `purchase_completed`
5. experiment at 50/50, rollout 100% (`--start` starts it, which locks the flag)
6. writes `.env` with the SDK key and the self-hosted API and events URLs

Credentials come from `FLAGSMITH_ADMIN_KEY` if set, otherwise from `flagsmith auth token`. Options:
`--org`, `--project`, `--environment`, `--start`.

**Plan limit:** a free/OSS organisation allows one project. If you see
`403 You do not have permission to perform this action` on a fresh instance, it is that limit —
pass a new `--org "Another Org"` to get a fresh allowance.

## How Flagsmith does the work

Flagsmith is the mechanism here, not a wrapper around it. Delete it and the page has no copy to
render and the experiment has no data.

1. **Identify** — each visitor gets a stable ID (localStorage, or `?user=name`). The *same* ID is
   used for the exposure and the conversion, which is how Flagsmith joins them. A fresh ID per
   request would re-bucket the same person on every load and quietly invalidate the split.
2. **Exposure** — `flagsmith.getExperimentFlag('trial_cta_copy')` runs in `render()`, the place the
   visitor actually sees the button. That call records the exposure.
3. **Conversion** — the click handler calls `flagsmith.trackEvent('purchase_completed')`.
4. **Flush** — `flushEvents()` after the conversion and again on `pagehide`; the simulator drains
   with `close()`.
5. **Serving** — the button text is `flag.value`. Nothing per-variant is hardcoded in markup.

A note on values vs variation keys: the canonical Flagsmith example branches on `flag.variant`
(`=== 'show-paypal'`). This starter branches on the flag **value**, because the value *is* the copy,
so wording can change without a deploy; `control` is the flag's reserved value and maps to the
control copy in `src/main.js`. The variation key (`try_it_free`) is what Flagsmith reports.

## Four checks before you trust a result

These are the traps that produce a healthy-looking dashboard with meaningless numbers:

| Check | This repo |
|---|---|
| Identifier is stable per visitor | localStorage UUID, `?user=` override, `sim_0001…` in the simulator |
| Exposures on both sides | both variations accumulate, roughly with the split |
| Conversions actually firing | event on click, same identity as the exposure |
| Multivariate from day one | flag created multivariate, never converted from a boolean |

## Result of the recorded run

300 simulated users, 50/50, one exposure each and a conversion for those who converted:

| Variation | Exposed | Conversions | Rate |
|---|---|---|---|
| `control` ("Start free trial") | 149 | 12 | 8.1% |
| `try_it_free` ("Try it free") | 152 | 30 | 19.7% |

Flagsmith's inference: **lift +145%**, 95% credible interval **−0.099 to 3.000**, **96.7% chance to
win**. The interval still spans zero, so this is not a win yet — and the traffic is simulated, with
the uplift set by `--lift`, so read it as arithmetic, not as a finding about real users.

## Files

```
index.html      the page
src/main.js     init, identify, exposure, conversion, flush
src/style.css   styles
simulate.mjs    N identified users, exposures, conversions, then drains events
setup.mjs       creates org/project/environment/flag/metric/experiment, writes .env
.env.example    configuration (npm run setup writes .env for you)
```

## Notes

- `.env` and `flagsmith.json` are gitignored; only `.env.example` is committed.
- Self-hosted URLs: API `http://localhost:8000/api/v1/`, events `http://localhost:8000/api/` (the
  instance appends `v1/events`).
- The prebuilt UI image only serves `/`, so deep links such as
  `/project/1/environment/1/experiments/1` return 404 from the server. Open http://localhost:8080/
  and navigate: project → environment → experiment. The API route works directly.
- The Flagsmith-database warehouse keeps events in the Flagsmith Postgres database. The docs rate
  that for evaluating experimentation, not production traffic.
