const API = "/api/preflight";

const els = {
  envBadge: document.getElementById("env-badge"),
  experiment: document.getElementById("experiment-body"),
  proposals: document.getElementById("proposal-list"),
  report: document.getElementById("report"),
  reportHint: document.getElementById("report-hint"),
  configSummary: document.getElementById("config-summary"),
  status: document.getElementById("status-line"),
};

let state = null;
let selected = null;
let lastSimulation = null;
let population = null;
let populationPromise = null;

const pct = (value, digits = 1) =>
  typeof value === "number" && Number.isFinite(value) ? `${(value * 100).toFixed(digits)}%` : "—";

function displayValue(value) {
  if (value === null || value === undefined) return "—";
  if (typeof value !== "string") return String(value);
  try {
    const parsed = JSON.parse(value);
    return String(parsed);
  } catch {
    /* a plain string, not JSON */
  }
  return value;
}

function setStatus(text, tone = "") {
  els.status.textContent = text;
  els.status.className = tone;
}

async function request(path, options) {
  const response = await fetch(`${API}${path}`, {
    headers: { "content-type": "application/json" },
    ...options,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Request failed (HTTP ${response.status})`);
  return payload;
}

function renderExperiment(experiment) {
  if (!experiment) {
    els.experiment.innerHTML = '<p class="muted">No experiment results available.</p>';
    return;
  }
  if (experiment.error) {
    els.experiment.innerHTML = `<p class="error">Could not read results: ${experiment.error}</p>`;
    return;
  }

  const rows = experiment.arms
    .map(
      (arm) => `
        <div class="arm">
          <span class="arm-name">${arm.name}</span>
          <span class="arm-rate">${pct(arm.rate)}</span>
          <span class="arm-detail">${arm.conversions}/${arm.sample}</span>
        </div>`,
    )
    .join("");

  const winner = experiment.arms.reduce((best, arm) =>
    (arm.rate ?? 0) > (best.rate ?? 0) ? arm : best,
  );

  els.experiment.innerHTML = `
    <div class="metric-line">${experiment.metric}</div>
    ${rows}
    <div class="inference">
      <strong>${winner.name}</strong> leads by ${pct(experiment.lift)} ·
      ${pct(experiment.chanceToWin)} chance to win
    </div>
    <p class="muted small">Read live from Flagsmith. This is the evidence behind the proposals.</p>
  `;
}

function renderProposals(proposals) {
  if (!proposals.length) {
    els.proposals.innerHTML = '<p class="muted">No proposals for this environment.</p>';
    return;
  }

  els.proposals.innerHTML = proposals
    .map(
      (proposal) => `
        <article class="proposal" data-id="${proposal.id}">
          <h3>${proposal.title}</h3>
          <p>${proposal.summary}</p>
          <div class="proposal-actions">
            <button class="btn" data-action="simulate">Rehearse change</button>
            <button class="btn ghost" data-action="apply" hidden>Approve &amp; apply</button>
          </div>
        </article>`,
    )
    .join("");
}

function verdictClass(level) {
  return `verdict verdict-${level}`;
}

function renderReport(simulation, proposal) {
  lastSimulation = simulation;
  els.reportHint.textContent = proposal.title;
  els.report.className = "report";

  const barShare = Math.min(1, simulation.share);
  const flagRows = simulation.flags.length
    ? simulation.flags
        .map(
          (entry) => `
            <tr>
              <td class="flag-name">${entry.flag}</td>
              <td class="num">${entry.changed.toLocaleString()}</td>
              <td class="change">${displayValue(entry.from)} <span class="arrow">→</span> ${displayValue(entry.to)}</td>
            </tr>`,
        )
        .join("")
    : '<tr><td colspan="3" class="muted">No flag value changes.</td></tr>';

  els.report.innerHTML = `
    <div class="verdict-row">
      <span class="${verdictClass(simulation.verdict.level)}">${simulation.verdict.label}</span>
      <span class="muted small">${simulation.elapsedMs} ms · ${simulation.total.toLocaleString()} identities</span>
    </div>

    <div class="big-number">${simulation.changed.toLocaleString()}</div>
    <div class="big-caption">
      identities see a different configuration — ${pct(simulation.share)} of the sample
    </div>

    <div class="blast-bar"><span class="${simulation.verdict.level}" style="width:${(barShare * 100).toFixed(1)}%"></span></div>

    <table class="flags">
      <thead><tr><th>Flag</th><th class="num">Identities</th><th>Value before → after</th></tr></thead>
      <tbody>${flagRows}</tbody>
    </table>

    <p class="muted small">
      Evaluated with Flagsmith's engine against the live environment document. Nothing has been written.
    </p>
  `;
}

function thresholdsFor(proposal) {
  if (!proposal || proposal.mutation.kind !== "segment-rule") return [];
  if (proposal.mutation.property !== "lifetime_value") return [];
  const list = [];
  if (proposal.previousValue !== undefined) {
    list.push({ value: Number(proposal.previousValue), color: 0x9aa0aa });
  }
  list.push({ value: Number(proposal.mutation.value), color: 0xb42318 });
  return list;
}

async function ensurePopulation() {
  if (population) return population;
  if (!state?.identities?.length) return null;
  if (!populationPromise) {
    populationPromise = import("./population.js")
      .then(({ createPopulation }) => {
        population = createPopulation(document.getElementById("population"), state.identities);
        return population;
      })
      .catch((error) => {
        const container = document.getElementById("population");
        if (container) {
          container.innerHTML = `<p class="population-fallback">3D view unavailable: ${error.message}</p>`;
        }
        return null;
      });
  }
  return populationPromise;
}

async function onSimulate(proposalId, button) {
  selected = state.proposals.find((proposal) => proposal.id === proposalId);
  button.disabled = true;
  button.textContent = "Evaluating…";
  setStatus(`Evaluating ${selected.title.toLowerCase()}…`);

  try {
    const simulation = await request("/simulate", {
      method: "POST",
      body: JSON.stringify({ proposalId }),
    });
    renderReport(simulation, selected);
    const view = await ensurePopulation();
    if (view) {
      view.setChanged(simulation.changedIds ?? []);
      view.setThresholds(thresholdsFor(selected));
    }
    const card = button.closest(".proposal");
    card.querySelector('[data-action="apply"]').hidden = false;
    setStatus(`Rehearsed: ${simulation.changed.toLocaleString()} identities affected.`);
  } catch (error) {
    setStatus(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "Rehearse change";
  }
}

async function onApply(proposalId, button) {
  if (button.dataset.confirmed !== "true") {
    button.dataset.confirmed = "true";
    button.textContent = "Confirm — write to Flagsmith";
    setStatus("Second click writes this change to the live environment.");
    return;
  }

  button.disabled = true;
  button.textContent = "Applying…";
  try {
    await request("/apply", { method: "POST", body: JSON.stringify({ proposalId }) });
    setStatus("Applied to Flagsmith. Refreshing configuration…", "ok");
    await load();
    els.reportHint.textContent = "applied";
  } catch (error) {
    setStatus(error.message, "error");
    button.disabled = false;
    button.textContent = "Confirm — write to Flagsmith";
  }
}

els.proposals.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const card = button.closest(".proposal");
  const proposalId = card.dataset.id;
  if (button.dataset.action === "simulate") onSimulate(proposalId, button);
  if (button.dataset.action === "apply") onApply(proposalId, button);
});

async function load() {
  try {
    state = await request("/state");
    els.envBadge.textContent = `${state.environment.name} · ${state.project.name}`;
    els.envBadge.classList.remove("muted");

    renderExperiment(state.experiment);
    renderProposals(state.proposals);
    ensurePopulation();

    els.configSummary.textContent = `${state.flags.length} flags · ${state.segments.length} segments · environment ${state.environment.name}`;
    if (!lastSimulation) setStatus("Ready.");
  } catch (error) {
    setStatus(error.message, "error");
    els.envBadge.textContent = "not connected";
  }
}

load();
