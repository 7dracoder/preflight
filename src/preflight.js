const API = "/api/preflight";

const els = {
  envBadge: document.getElementById("env-badge"),
  experiment: document.getElementById("experiment-body"),
  experimentTitle: document.getElementById("experiment-title"),
  proposals: document.getElementById("proposal-list"),
  report: document.getElementById("report"),
  reportHint: document.getElementById("report-hint"),
  auditBody: document.getElementById("audit-body"),
  auditHint: document.getElementById("audit-hint"),
  configSummary: document.getElementById("config-summary"),
  status: document.getElementById("status-line"),
};

let state = null;
let selected = null;
let lastSimulation = null;
let population = null;
let populationPromise = null;
let simulationSeq = 0;
const proposalValues = new Map();
const sliderTimers = new Map();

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
  const completed = experiment?.status === "completed";
  if (els.experimentTitle) {
    els.experimentTitle.textContent = experiment?.sample
      ? "Sample experiment"
      : completed
        ? "Completed experiment"
        : "Live experiment";
  }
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
  const headline = completed
    ? `<strong>${winner.name}</strong> won · ${pct(experiment.chanceToWin)} confidence`
    : `<strong>${winner.name}</strong> leads by ${pct(experiment.lift)} · ${pct(experiment.chanceToWin)} chance to win`;
  const ended = experiment.endedAt ? experiment.endedAt.slice(0, 10) : null;
  const outcome =
    experiment.rolloutDecision === "control"
      ? "control kept for 100%"
      : experiment.rolloutDecision === "disable"
        ? "flag disabled"
        : experiment.rolloutDecision === "variant"
          ? "winner rolled out to 100%"
          : "results frozen";
  const evidence = experiment.sample
    ? "Bundled sample results for this demo."
    : completed
      ? `Read live from Flagsmith. Ended ${ended ?? "—"}; ${outcome}.`
      : "Read live from Flagsmith. This is the evidence behind the proposals.";

  els.experiment.innerHTML = `
    <div class="metric-line">${experiment.metric}</div>
    ${rows}
    <div class="inference">${headline}</div>
    <p class="muted small">${evidence}</p>
  `;
}

function displayProposalValue(proposal, value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return String(value);
  const money =
    proposal.mutation.property === "lifetime_value" ||
    proposal.mutation.feature === "free_shipping_threshold";
  return money ? `$${numeric.toLocaleString()}` : numeric.toLocaleString();
}

function cardFor(proposalId) {
  return [...els.proposals.children].find((child) => child.dataset?.id === proposalId) ?? null;
}

function renderProposals(proposals) {
  if (!proposals.length) {
    els.proposals.innerHTML = '<p class="muted">No proposals for this environment.</p>';
    return;
  }

  els.proposals.innerHTML = proposals
    .map((proposal) => {
      const slider = proposal.slider
        ? `
          <div class="slider-row">
            <input type="range"
                   min="${proposal.slider.min}"
                   max="${proposal.slider.max}"
                   step="${proposal.slider.step}"
                   value="${proposal.mutation.value}"
                   data-role="slider"
                   aria-label="${proposal.title} value">
            <span class="slider-value" data-role="readout">${displayProposalValue(proposal, proposal.mutation.value)}</span>
          </div>`
        : "";

      return `
        <article class="proposal" data-id="${proposal.id}">
          <h3>${proposal.title}</h3>
          <p>${proposal.summary}</p>
          ${slider}
          <div class="proposal-actions">
            <button class="btn" data-action="simulate">Rehearse change</button>
            <button class="btn ghost" data-action="apply" hidden>Approve &amp; apply</button>
          </div>
          <p class="proposal-result" data-role="result" hidden></p>
        </article>`;
    })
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

  const mutationLine = simulation.mutation
    ? `<div class="metric-line">${describeMutation(simulation.mutation)}</div>`
    : "";

  els.report.innerHTML = `
    ${mutationLine}
    <div class="verdict-row">
      <span class="${verdictClass(simulation.verdict.level)}">${simulation.verdict.label}</span>
      <span class="muted small">${simulation.elapsedMs} ms · ${simulation.total.toLocaleString()} identities</span>
    </div>

    <div class="big-number">${simulation.changed.toLocaleString()}</div>
    <div class="big-caption">
      identities see a different configuration — ${pct(simulation.share)} of the sample
    </div>

    <div class="blast-bar"><span class="${simulation.verdict.level}" style="width:${(barShare * 100).toFixed(1)}%"></span></div>

    ${renderReasons(simulation.reasons)}

    <table class="flags">
      <thead><tr><th>Flag</th><th class="num">Identities</th><th>Value before → after</th></tr></thead>
      <tbody>${flagRows}</tbody>
    </table>

    <p class="muted small">
      Evaluated with Flagsmith's engine against the current environment document. Nothing has been written.
    </p>
  `;
}

function renderReasons(reasons) {
  if (!reasons?.length) return "";
  const rows = reasons
    .slice(0, 4)
    .map(
      (reason) => `
        <div class="reason">
          <span>${reason.label}</span>
          <span class="num">${reason.count.toLocaleString()}</span>
        </div>`,
    )
    .join("");
  return `<div class="reasons"><div class="reasons-title">Why these identities</div>${rows}</div>`;
}

function renderAudit(report) {
  if (!report?.findings?.length) {
    els.auditBody.innerHTML =
      '<p class="muted small">Every segment and override is reachable in this sample.</p>';
    els.auditHint.textContent = "clean";
    return;
  }

  els.auditBody.innerHTML = `
    ${report.findings
      .map(
        (finding) => `
          <div class="audit-item ${finding.severity}">
            <span class="audit-dot"></span>
            <div>
              <strong>${finding.title}</strong>
              <p class="muted small">${finding.detail}</p>
            </div>
          </div>`,
      )
      .join("")}
    <p class="muted small audit-summary">
      ${report.summary.high} high · ${report.summary.info} notes ·
      ${report.total.toLocaleString()} identities scanned
    </p>`;
  els.auditHint.textContent = report.summary.high ? "needs attention" : "no dead rules";
}

async function loadAudit() {
  try {
    renderAudit(await request("/audit"));
  } catch (error) {
    els.auditBody.innerHTML = `<p class="error small">Audit failed: ${error.message}</p>`;
  }
}

function describeMutation(mutation) {
  if (mutation.kind === "segment-rule") {
    return `${mutation.segment} · ${mutation.property} = ${mutation.value}`;
  }
  if (mutation.kind === "feature-value") return `${mutation.feature} = ${mutation.value}`;
  if (mutation.kind === "segment-feature-enabled") {
    return `${mutation.segment} · ${mutation.feature} = ${mutation.enabled}`;
  }
  return `${mutation.feature} = ${mutation.enabled}`;
}

function thresholdsFor(simulation) {
  const mutation = simulation?.mutation;
  if (!mutation || mutation.kind !== "segment-rule") return [];
  if (mutation.property !== "lifetime_value") return [];
  const list = [];
  const previous = simulation.previousValue ?? selected?.previousValue;
  if (previous !== undefined && previous !== null) {
    list.push({ value: Number(previous), color: 0x9aa0aa });
  }
  list.push({ value: Number(mutation.value), color: 0xb42318 });
  return list;
}

function scheduleSimulate(proposalId, value) {
  clearTimeout(sliderTimers.get(proposalId));
  sliderTimers.set(
    proposalId,
    setTimeout(() => onSimulate(proposalId, null, value), 240),
  );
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

async function onSimulate(proposalId, button, value) {
  selected = state.proposals.find((proposal) => proposal.id === proposalId);
  if (!selected) return;

  const card = cardFor(proposalId);
  const seq = ++simulationSeq;

  if (button) {
    button.disabled = true;
    button.textContent = "Evaluating…";
  }
  setStatus(`Evaluating ${selected.title.toLowerCase()}…`);

  try {
    const body = { proposalId };
    if (value !== undefined) body.value = value;
    const simulation = await request("/simulate", {
      method: "POST",
      body: JSON.stringify(body),
    });

    // A dragged slider fires many requests; only the newest may paint.
    if (seq !== simulationSeq) return;
    proposalValues.set(proposalId, value);

    renderReport(simulation, selected);
    const view = await ensurePopulation();
    if (view) {
      view.setChanged(simulation.changedIds ?? []);
      view.setThresholds(thresholdsFor(simulation));
    }

    const resultEl = card?.querySelector('[data-role="result"]');
    if (resultEl) {
      resultEl.hidden = false;
      resultEl.className = `proposal-result ${simulation.verdict.level}`;
      resultEl.textContent =
        `${simulation.changed.toLocaleString()} affected · ${pct(simulation.share)} · ` +
        simulation.verdict.label;
    }

    if (card) {
      const apply = card.querySelector('[data-action="apply"]');
      apply.hidden = Boolean(state.demo);
      if (state.demo) apply.title = "The bundled demo document is read-only.";
    }
    setStatus(
      state.demo
        ? `Rehearsed: ${simulation.changed.toLocaleString()} identities affected. Demo data is read-only.`
        : `Rehearsed: ${simulation.changed.toLocaleString()} identities affected.`,
    );
  } catch (error) {
    if (seq === simulationSeq) setStatus(error.message, "error");
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = "Rehearse change";
    }
  }
}

async function onApply(proposalId, button) {
  if (state.demo) {
    setStatus("The bundled demo document is read-only.", "error");
    return;
  }
  if (button.dataset.confirmed !== "true") {
    button.dataset.confirmed = "true";
    button.textContent = "Confirm — write to Flagsmith";
    setStatus("Second click writes this change to the live environment.");
    return;
  }

  button.disabled = true;
  button.textContent = "Applying…";
  try {
    const value = proposalValues.get(proposalId);
    const body = { proposalId };
    if (value !== undefined) body.value = value;
    await request("/apply", { method: "POST", body: JSON.stringify(body) });
    setStatus("Applied to Flagsmith. Refreshing configuration…", "ok");
    await load();
    els.reportHint.textContent = "applied";
  } catch (error) {
    setStatus(error.message, "error");
    button.disabled = false;
    button.textContent = "Confirm — write to Flagsmith";
  }
}

els.proposals.addEventListener("input", (event) => {
  const slider = event.target.closest('input[data-role="slider"]');
  if (!slider) return;

  const card = slider.closest(".proposal");
  const proposalId = card.dataset.id;
  const proposal = state.proposals.find((entry) => entry.id === proposalId);
  const readout = card.querySelector('[data-role="readout"]');
  if (readout && proposal) readout.textContent = displayProposalValue(proposal, slider.value);

  scheduleSimulate(proposalId, Number(slider.value));
});

els.proposals.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;

  const card = button.closest(".proposal");
  const proposalId = card.dataset.id;
  const slider = card.querySelector('input[data-role="slider"]');
  const value = slider ? Number(slider.value) : undefined;

  if (button.dataset.action === "simulate") onSimulate(proposalId, button, value);
  if (button.dataset.action === "apply") onApply(proposalId, button);
});

async function load() {
  try {
    state = await request("/state");
    els.envBadge.textContent = state.demo
      ? `demo data · ${state.project.name}`
      : `${state.environment.name} · ${state.project.name}`;
    els.envBadge.classList.remove("muted");

    renderExperiment(state.experiment);
    proposalValues.clear();
    renderProposals(state.proposals);
    ensurePopulation();
    loadAudit();

    els.configSummary.textContent = `${state.flags.length} flags · ${state.segments.length} segments · environment ${state.environment.name}`;
    if (!lastSimulation) {
      setStatus(state.demo ? "Demo data — no Flagsmith instance needed." : "Ready.");
    }
  } catch (error) {
    setStatus(error.message, "error");
    els.envBadge.textContent = "not connected";
  }
}

load();
