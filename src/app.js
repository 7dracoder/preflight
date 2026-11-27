import {
  boot,
  evaluate,
  sweep,
  encodeReceipt,
  decodeReceipt,
  environment,
  TRAITS,
} from "./xray.js";

const app = document.getElementById("app");

const state = {
  identity: "customer_1042",
  traits: { orders_count: 12, lifetime_value: 940, country: "US" },
  flags: [],
  sweep: null,
  sweeping: { running: false, done: 0, total: 0 },
  receipt: "",
  error: "",
  booted: false,
};

let evaluationToken = 0;

/* ---------------------------------------------------------------- boot */

function defaultIdentity() {
  return {
    identity: "customer_1042",
    traits: { orders_count: 12, lifetime_value: 940, country: "US" },
  };
}

async function main() {
  try {
    await boot();
    const fromUrl = decodeReceipt();
    const start = fromUrl ?? defaultIdentity();
    state.identity = start.identity;
    state.traits = { ...defaultIdentity().traits, ...start.traits };
    state.booted = true;

    render();
    await refreshDecisions();
  } catch (error) {
    app.innerHTML = `
      <div class="fatal">
        <h1>X-Ray cannot reach Flagsmith</h1>
        <p>${escapeHtml(error?.message ?? String(error))}</p>
        <p class="muted">Start the stack with <code>docker compose up -d</code> in <code>.local/flagsmith</code>, then reload.</p>
      </div>`;
  }
}

/* ------------------------------------------------------------- decisions */

async function refreshDecisions() {
  const token = ++evaluationToken;
  try {
    const flags = await evaluate(state.identity, state.traits);
    if (token !== evaluationToken) return;
    state.flags = flags;
    state.error = "";
    renderLedger();
    renderReceipt();
  } catch (error) {
    if (token !== evaluationToken) return;
    state.error = error?.message ?? String(error);
    renderLedger();
  }
}

let evaluateTimer;
function scheduleEvaluation(delay = 220) {
  clearTimeout(evaluateTimer);
  evaluateTimer = setTimeout(refreshDecisions, delay);
}

/* ---------------------------------------------------------------- render */

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char]);
}

function traitLabel(trait) {
  const value = state.traits[trait.key];
  if (trait.kind === "select") return value;
  if (trait.key === "lifetime_value") return `$${Number(value).toLocaleString()}`;
  return value;
}

function forge() {
  return `
    <section class="forge">
      <div class="section-title"><span>01</span> Identity forge</div>

      <label class="field">
        <span class="field-label">Identity</span>
        <input id="identity-input" value="${escapeHtml(state.identity)}" spellcheck="false" />
      </label>

      ${TRAITS.map((trait) => {
        if (trait.kind === "select") {
          return `
            <label class="field">
              <span class="field-label">${trait.label}</span>
              <select id="trait-${trait.key}">
                ${trait.options
                  .map(
                    (option) =>
                      `<option ${state.traits[trait.key] === option ? "selected" : ""}>${option}</option>`,
                  )
                  .join("")}
              </select>
            </label>`;
        }
        return `
          <label class="field">
            <span class="field-label">
              ${trait.label}
              <b id="readout-${trait.key}">${traitLabel(trait)}</b>
            </span>
            <input
              type="range"
              id="trait-${trait.key}"
              min="${trait.min}" max="${trait.max}" step="${trait.step}"
              value="${state.traits[trait.key]}"
            />
          </label>`;
      }).join("")}

      <div class="forge-actions">
        <button class="btn" data-action="randomise">Random identity</button>
      </div>

      <div class="receipt">
        <div class="section-title small"><span>↗</span> Shareable receipt</div>
        <p class="muted small">Reproduces this exact decision for support threads.</p>
        <div class="receipt-row">
          <code id="receipt-link">…</code>
          <button class="btn btn-small" data-action="copy">Copy</button>
        </div>
        <p class="notice" id="copy-notice"></p>
      </div>
    </section>`;
}

function reasonChip(flag) {
  const p = flag.provenance;
  if (p.kind === "segment") {
    return `<span class="chip chip-segment">segment · ${escapeHtml(p.segment)}</span>`;
  }
  if (p.kind === "split") {
    return `<span class="chip chip-split">split · ${p.weight ?? "?"}% weight</span>`;
  }
  if (p.kind === "experiment") {
    return `<span class="chip chip-experiment">experiment rollout</span>`;
  }
  return `<span class="chip chip-default">environment default</span>`;
}

function flagRow(flag) {
  const arm = flag.variant ? `<span class="chip chip-arm">${escapeHtml(flag.variant)}</span>` : "";
  const experimentName = flag.experiment?.name
    ? `<span class="flag-exp">${escapeHtml(flag.experiment.name)}</span>`
    : "";

  return `
    <article class="flag flag-${flag.provenance.kind} ${flag.enabled ? "" : "is-off"}">
      <header class="flag-head">
        <span class="flag-key">${escapeHtml(flag.key)}</span>
        ${arm}
        <span class="flag-state">${flag.enabled ? "enabled" : "disabled"}</span>
      </header>
      <div class="flag-value">${escapeHtml(flag.value === true ? "true" : flag.value === false ? "false" : flag.value)}</div>
      <footer class="flag-why">
        ${reasonChip(flag)}
        ${experimentName}
        <code class="raw">${escapeHtml(flag.provenance.raw)}</code>
      </footer>
    </article>`;
}

function renderLedger() {
  const ledger = document.getElementById("ledger");
  if (!ledger) return;

  if (state.error) {
    ledger.innerHTML = `<div class="empty">${escapeHtml(state.error)}</div>`;
    return;
  }

  if (!state.flags.length) {
    ledger.innerHTML = `<div class="empty">No flags in this environment.</div>`;
    return;
  }

  ledger.innerHTML = state.flags.map(flagRow).join("");
}

function renderReceipt() {
  const link = document.getElementById("receipt-link");
  if (!link) return;
  const query = encodeReceipt({ identity: state.identity, traits: state.traits });
  state.receipt = `${location.origin}${location.pathname}?${query}`;
  link.textContent = `?${query}`;
}

function findingsPanel() {
  if (state.sweeping.running) {
    const pct = Math.round((state.sweeping.done / state.sweeping.total) * 100);
    return `
      <div class="sweep-progress">
        <div class="sweep-bar"><div style="width:${pct}%"></div></div>
        <p class="muted small">${state.sweeping.done} / ${state.sweeping.total} identities evaluated through the SDK…</p>
      </div>`;
  }

  if (!state.sweep) {
    return `
      <div class="empty">
        <p>Push a few hundred synthetic identities through the same SDK your users hit, then look for configuration whose effect never shows up.</p>
        <button class="btn btn-primary" data-action="sweep">Run the sweep</button>
      </div>`;
  }

  const { findings, segments, count } = state.sweep;
  const order = { alert: 0, warn: 1, info: 2 };
  const sorted = [...findings].sort((a, b) => order[a.severity] - order[b.severity]);

  return `
    <div class="sweep-summary">
      <span><b>${count}</b> identities</span>
      <span><b>${findings.length}</b> findings</span>
      <button class="btn btn-small" data-action="sweep">Re-run</button>
    </div>

    <ul class="findings">
      ${
        sorted.length
          ? sorted
              .map(
                (finding) => `
            <li class="finding finding-${finding.severity}">
              <span class="finding-dot"></span>
              <div>
                <strong>${escapeHtml(finding.title)}</strong>
                <p>${escapeHtml(finding.detail)}</p>
              </div>
            </li>`,
              )
              .join("")
          : `<li class="finding finding-ok"><span class="finding-dot"></span><div><strong>Nothing suspicious</strong><p>Every flag varied, every arm was served, no segment covered the whole sample.</p></div></li>`
      }
    </ul>

    <div class="segment-coverage">
      <div class="section-title small"><span>◎</span> Segments seen</div>
      ${
        segments.length
          ? segments
              .map(([name, hits]) => {
                const pct = Math.round((hits / count) * 100);
                return `
                  <div class="seg">
                    <span class="seg-name">${escapeHtml(name)}</span>
                    <span class="seg-bar"><i style="width:${pct}%"></i></span>
                    <span class="seg-num">${pct}%</span>
                  </div>`;
              })
              .join("")
          : `<p class="muted small">No segment override matched any sampled identity.</p>`
      }
    </div>

    <p class="disclaimer">Sampled, not proven: a configuration that never fired in ${count} identities may still fire for someone.</p>`;
}

function renderFindings() {
  const panel = document.getElementById("findings");
  if (panel) panel.innerHTML = findingsPanel();
}

function shell() {
  return `
    <header class="hud">
      <div class="mark">
        <span class="mark-ring"></span>
        <span class="mark-text">FLAGSMITH <b>X-RAY</b></span>
      </div>
      <div class="hud-meta">
        <span class="meta-item"><i class="live"></i> connected</span>
        <span class="meta-item mono">${escapeHtml(environment.api.replace(/^https?:\/\//, "").replace(/\/api\/v1\/?$/, ""))}</span>
        <span class="meta-item mono">env ${escapeHtml(environment.key.slice(0, 6))}…</span>
      </div>
    </header>

    <main class="grid">
      ${forge()}

      <section class="ledger-col">
        <div class="section-title">
          <span>02</span> Decision ledger
          <em>what this identity actually receives</em>
        </div>
        <div id="ledger" class="ledger"></div>
      </section>

      <section class="findings-col">
        <div class="section-title">
          <span>03</span> Coverage sweep
          <em>configuration that never fires</em>
        </div>
        <div id="findings" class="findings-wrap"></div>
      </section>
    </main>`;
}

function render() {
  app.innerHTML = shell();
  renderLedger();
  renderFindings();
  renderReceipt();
}

/* ---------------------------------------------------------------- events */

app.addEventListener("input", (event) => {
  const target = event.target;

  if (target.id === "identity-input") {
    state.identity = target.value.trim() || "anonymous";
    scheduleEvaluation(300);
    return;
  }

  if (target.id?.startsWith("trait-")) {
    const key = target.id.slice("trait-".length);
    const trait = TRAITS.find((item) => item.key === key);
    const value = trait.kind === "number" ? Number(target.value) : target.value;
    state.traits[key] = value;

    const readout = document.getElementById(`readout-${key}`);
    if (readout) readout.textContent = traitLabel(trait);
    scheduleEvaluation();
  }
});

app.addEventListener("change", (event) => {
  if (event.target.id === "identity-input") refreshDecisions();
});

app.addEventListener("click", async (event) => {
  const target = event.target.closest("[data-action]");
  if (!target) return;

  if (target.dataset.action === "randomise") {
    state.identity = `visitor_${Math.random().toString(36).slice(2, 7)}`;
    state.traits = {
      orders_count: Math.floor(Math.random() * 21),
      lifetime_value: Math.round((Math.random() * 2000) / 10) * 10,
      country: TRAITS[2].options[Math.floor(Math.random() * TRAITS[2].options.length)],
    };
    render();
    await refreshDecisions();
  }

  if (target.dataset.action === "copy") {
    try {
      await navigator.clipboard.writeText(state.receipt);
      setNotice("Receipt copied.");
    } catch {
      setNotice("Copy failed — select the link manually.");
    }
  }

  if (target.dataset.action === "sweep") {
    if (state.sweeping.running) return;
    await runSweep();
  }
});

function setNotice(message) {
  const notice = document.getElementById("copy-notice");
  if (notice) notice.textContent = message;
}

async function runSweep() {
  const total = 200;
  state.sweeping = { running: true, done: 0, total };
  renderFindings();

  try {
    state.sweep = await sweep({
      count: total,
      onProgress: (done, count) => {
        state.sweeping.done = done;
        state.sweeping.total = count;
        renderFindings();
      },
    });
  } catch (error) {
    state.error = error?.message ?? String(error);
  }

  state.sweeping.running = false;
  await refreshDecisions();
  renderFindings();
}

main();
