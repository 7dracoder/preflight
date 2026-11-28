#!/usr/bin/env node
/**
 * Preflight CLI — rehearse a Flagsmith change before it ships.
 *
 * Commands:
 *   proposals   list the changes Preflight can rehearse for this environment
 *   audit       find targeting that can never fire
 *   simulate    evaluate one change against a sample of identities
 *   check       simulate and fail when the blast radius exceeds a threshold
 *   verify      compare our evaluation with @flagsmith/nodejs, identity by identity
 *   apply       write a rehearsed change to Flagsmith (requires --yes)
 *   export      save the environment document for offline checks
 *   serve       start the web UI
 */
const { parseArgs } = require("node:util");
const fs = require("node:fs/promises");
const path = require("node:path");
const { spawn } = require("node:child_process");

const { simulate, sampleIdentities, evaluateIdentities } = require("../server/simulator.cjs");
const { buildProposals } = require("../server/proposals.cjs");
const { audit } = require("../server/audit.cjs");
const { readConfig, fetchDocument } = require("../server/config.cjs");
const { applyProposal } = require("../server/apply.cjs");

const ROOT = path.resolve(__dirname, "..");

// Match `npm start`: a local .env is enough for CLI commands. Shell-exported
// values still win, and a missing file is not an error.
if (typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile();
  } catch {
    /* .env is optional */
  }
}

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, text) => (useColor ? `\u001b[${code}m${text}\u001b[0m` : String(text));
const bold = (text) => paint("1", text);
const dim = (text) => paint("90", text);
const red = (text) => paint("31", text);
const green = (text) => paint("32", text);
const amber = (text) => paint("33", text);

function usage() {
  return `${bold("preflight")} — rehearse a Flagsmith change before it ships

${bold("Usage")}
  preflight proposals [--json]
  preflight audit [--strict] [--json]
  preflight simulate --proposal <id> [--count 5000]
  preflight check --proposal <id> [--max-blast 15]
  preflight check --all [--max-blast 15]
  preflight check --segment VIP --trait lifetime_value --value 1000
  preflight check --feature free_shipping_threshold --value 30
  preflight check --disable-feature beta_invite
  preflight check --disable-override --segment "Beta cohort" --feature beta_invite
  preflight verify [--count 50]
  preflight apply --proposal <id> --yes
  preflight export --out flagsmith-document.json
  preflight serve

${bold("Options")}
  --document <file>   evaluate a saved environment document instead of a live instance
  --count <n>         identities to sample (default 5000)
  --max-blast <pct>   fail a check above this share of identities (default 15)
  --strict            audit exits 1 when it finds a rule that never fires
  --json              machine-readable output
  --api-url <url>     Flagsmith base URL (default $FLAGSMITH_API_URL or http://localhost:8000)

${bold("Environment")}
  FLAGSMITH_API_URL       self-hosted base URL
  FLAGSMITH_SERVER_KEY    server-side SDK key, required for reads
  FLAGSMITH_ADMIN_KEY     master API key, only needed by apply
  VITE_FLAGSMITH_ENV_KEY  environment key used when PATCHing feature states

${bold("Exit codes")}
  0  change is within the blast-radius threshold
  1  change exceeds the threshold, or verification found a divergence
  2  the command could not run
`;
}

function fail(message) {
  process.stderr.write(`${red("error")} ${message}\n`);
  process.exitCode = 2;
}

function clip(text, max = 36) {
  if (text.length <= max) return text;
  return `${text.slice(0, 16)}…${text.slice(-15)}`;
}

function formatValue(value) {
  if (value === null || value === undefined) return "—";
  let parsed = value;
  if (typeof value === "string") {
    // Simulator values are JSON-encoded so that 25 and "25" stay distinct.
    try {
      parsed = JSON.parse(value);
    } catch {
      return clip(value);
    }
  }
  if (typeof parsed === "string") return clip(parsed);
  return JSON.stringify(parsed);
}

function verdictText(verdict) {
  const label = verdict.label.toUpperCase();
  if (verdict.level === "high") return red(label);
  if (verdict.level === "moderate") return amber(label);
  return green(label);
}

function printReport(result) {
  const share = `${(result.share * 100).toFixed(1)}%`;
  process.stdout.write(
    `\n  ${bold("Change")}    ${result.title}\n` +
      `  ${bold("Mutation")}  ${describeMutation(result.mutation)}\n` +
      `  ${bold("Sample")}    ${result.total.toLocaleString()} identities · ${result.elapsedMs} ms\n\n` +
      `  ${bold(result.changed.toLocaleString())} changed  (${share})   ${verdictText(result.verdict)}\n\n`,
  );

  if (result.reasons?.length) {
    process.stdout.write(`  ${dim("why")}\n`);
    for (const reason of result.reasons.slice(0, 4)) {
      process.stdout.write(`    ${reason.label}  ${dim(String(reason.count))}\n`);
    }
    process.stdout.write("\n");
  }

  if (!result.flags.length) {
    process.stdout.write(`  ${dim("No flag values change for this sample.")}\n`);
    return;
  }

  const width = Math.max(4, ...result.flags.map((entry) => entry.flag.length));
  process.stdout.write(`  ${dim("flag".padEnd(width))}  ${dim("changed".padStart(8))}  before → after\n`);
  for (const entry of result.flags) {
    const enabledNote = entry.enabledChanges ? dim(`  · enabled ×${entry.enabledChanges}`) : "";
    process.stdout.write(
      `  ${entry.flag.padEnd(width)}  ${String(entry.changed).padStart(8)}  ` +
        `${formatValue(entry.from)} → ${formatValue(entry.to)}${enabledNote}\n`,
    );
  }
}

function describeMutation(mutation) {
  if (mutation.kind === "segment-rule") {
    return `segment-rule · ${mutation.segment} · ${mutation.property} = ${mutation.value}`;
  }
  if (mutation.kind === "feature-value") return `feature-value · ${mutation.feature} = ${mutation.value}`;
  if (mutation.kind === "feature-enabled") return `feature-enabled · ${mutation.feature} = ${mutation.enabled}`;
  if (mutation.kind === "segment-feature-enabled") {
    return `segment-feature-enabled · ${mutation.segment}.${mutation.feature} = ${mutation.enabled}`;
  }
  return mutation.kind;
}

function resolveChange(values, document) {
  const proposals = buildProposals(document);

  if (values.proposal) {
    const proposal = proposals.find((entry) => entry.id === values.proposal);
    if (!proposal) {
      throw new Error(
        `Unknown proposal "${values.proposal}". Available: ${proposals.map((entry) => entry.id).join(", ")}`,
      );
    }
    return { proposal, mutation: proposal.mutation };
  }

  if (values["disable-override"]) {
    if (!values.segment || !values.feature) {
      throw new Error("--disable-override needs --segment and --feature");
    }
    const mutation = {
      kind: "segment-feature-enabled",
      segment: values.segment,
      feature: values.feature,
      enabled: false,
    };
    return { proposal: { id: "cli", title: `Disable ${values.feature} for ${values.segment}`, mutation }, mutation };
  }

  if (values["disable-feature"]) {
    const mutation = { kind: "feature-enabled", feature: values["disable-feature"], enabled: false };
    return { proposal: { id: "cli", title: `Disable ${values["disable-feature"]}`, mutation }, mutation };
  }

  if (values.segment && values.trait && values.value !== undefined) {
    const mutation = {
      kind: "segment-rule",
      segment: values.segment,
      property: values.trait,
      value: values.value,
    };
    return {
      proposal: { id: "cli", title: `${values.segment}: ${values.trait} → ${values.value}`, mutation },
      mutation,
    };
  }

  if (values.feature && values.value !== undefined) {
    const mutation = { kind: "feature-value", feature: values.feature, value: values.value };
    return { proposal: { id: "cli", title: `${values.feature} → ${values.value}`, mutation }, mutation };
  }

  throw new Error(
    "No change specified. Use --proposal <id>, or --segment/--trait/--value, or --feature/--value. Run: preflight proposals",
  );
}

async function loadDocument(values, config) {
  if (values.document) {
    const file = path.resolve(values.document);
    let raw;
    try {
      raw = await fs.readFile(file, "utf8");
    } catch {
      throw new Error(`Cannot read ${file}`);
    }
    return JSON.parse(raw);
  }
  return fetchDocument(config);
}

function simulateProposal(document, proposal, count) {
  const startedAt = Date.now();
  const result = simulate({ document, mutation: proposal.mutation, count });
  return {
    ...result,
    title: proposal.title,
    mutation: proposal.mutation,
    proposalId: proposal.id,
    elapsedMs: Date.now() - startedAt,
  };
}

async function runVerify({ config, document, count, json }) {
  let Flagsmith;
  try {
    ({ Flagsmith } = require("@flagsmith/nodejs"));
  } catch {
    throw new Error("@flagsmith/nodejs is not installed. Run: npm install");
  }

  const sdkApiUrl = `${config.apiUrl.replace(/\/api\/v1\/?$/, "")}/api/v1/`;
  const client = new Flagsmith({
    environmentKey: config.serverKey,
    apiUrl: sdkApiUrl,
    enableLocalEvaluation: true,
    enableAnalytics: false,
  });

  await client.updateEnvironment();

  try {
    return await compareWithSdk({ client, document, count, json });
  } finally {
    // The SDK keeps a polling manager and HTTP handles alive; close them so the
    // CLI can exit instead of hanging after a passing verification.
    await client.close(500).catch(() => {});
  }
}

async function compareWithSdk({ client, document, count, json }) {
  const identities = sampleIdentities(count);
  const ours = evaluateIdentities(document, identities);
  const mismatches = [];
  let comparedFlags = 0;

  for (let index = 0; index < identities.length; index += 1) {
    const identity = identities[index];
    const flags = await client.getIdentityFlags(identity.identifier, identity.traits);
    const theirs = {};
    for (const flag of flags.allFlags()) {
      theirs[flag.featureName] = { enabled: Boolean(flag.enabled), value: flag.value };
    }

    const names = new Set([...Object.keys(ours[index]), ...Object.keys(theirs)]);
    for (const name of names) {
      comparedFlags += 1;
      const a = ours[index][name];
      const b = theirs[name];
      if (!a || !b || a.enabled !== b.enabled || JSON.stringify(a.value) !== JSON.stringify(b.value)) {
        mismatches.push({
          identity: identity.identifier,
          flag: name,
          preflight: a ?? null,
          sdk: b ?? null,
        });
      }
    }
  }

  const report = {
    identities: identities.length,
    comparedFlags,
    mismatches,
    agreement: identities.length === 0 ? 0 : 1 - mismatches.length / Math.max(comparedFlags, 1),
  };

  if (json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    const line = `${identities.length} identities · ${comparedFlags.toLocaleString()} flag decisions compared`;
    if (!mismatches.length) {
      process.stdout.write(`${green("PASS")}  ${line}\n      Preflight and @flagsmith/nodejs agree on every decision.\n`);
    } else {
      process.stdout.write(`${red("FAIL")}  ${line}\n\n`);
      for (const mismatch of mismatches.slice(0, 10)) {
        process.stdout.write(
          `  ${mismatch.identity} ${mismatch.flag}: preflight=${JSON.stringify(mismatch.preflight)} sdk=${JSON.stringify(mismatch.sdk)}\n`,
        );
      }
      if (mismatches.length > 10) process.stdout.write(`  …and ${mismatches.length - 10} more\n`);
    }
  }

  return mismatches.length === 0 ? 0 : 1;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      json: { type: "boolean" },
      all: { type: "boolean" },
      strict: { type: "boolean" },
      yes: { type: "boolean", short: "y" },
      count: { type: "string", default: "5000" },
      "max-blast": { type: "string", default: "15" },
      proposal: { type: "string" },
      segment: { type: "string" },
      trait: { type: "string" },
      value: { type: "string" },
      feature: { type: "string" },
      "disable-feature": { type: "string" },
      "disable-override": { type: "boolean" },
      document: { type: "string" },
      out: { type: "string" },
      "api-url": { type: "string" },
      "server-key": { type: "string" },
      "admin-key": { type: "string" },
    },
  });

  const command = positionals[0] ?? "help";
  if (values.help || command === "help") {
    process.stdout.write(usage());
    return 0;
  }

  const config = readConfig({
    apiUrl: values["api-url"],
    serverKey: values["server-key"],
    adminKey: values["admin-key"],
  });
  const count = Math.min(Math.max(Number(values.count) || 5000, 10), 50_000);
  const maxBlast = Number(values["max-blast"]);

  if (command === "serve") {
    const viteBin = path.join(ROOT, "node_modules", "vite", "bin", "vite.js");
    const child = spawn(process.execPath, [viteBin, "--host", "127.0.0.1"], { cwd: ROOT, stdio: "inherit" });
    child.on("exit", (code) => process.exit(code ?? 0));
    return null;
  }

  const document = await loadDocument(values, config);

  if (command === "proposals") {
    const proposals = buildProposals(document);
    if (values.json) {
      process.stdout.write(`${JSON.stringify(proposals, null, 2)}\n`);
      return 0;
    }
    process.stdout.write(`\n${bold(document.project?.name ?? "project")} · ${document.name ?? "environment"}\n\n`);
    for (const proposal of proposals) {
      process.stdout.write(`  ${bold(proposal.id.padEnd(34))} ${proposal.title}\n`);
      process.stdout.write(`  ${" ".repeat(34)} ${dim(proposal.summary)}\n\n`);
    }
    return 0;
  }

  if (command === "audit") {
    const report = audit({ document, count });

    if (values.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      return values.strict && report.summary.high > 0 ? 1 : 0;
    }

    process.stdout.write(
      `\n${bold("Targeting audit")} ${dim(`· ${document.project?.name ?? ""} / ${document.name ?? ""}`)}\n` +
        `  ${report.total.toLocaleString()} identities · ${report.segments.length} segments · ${report.flags} flags\n\n`,
    );

    if (!report.findings.length) {
      process.stdout.write(`  ${green("CLEAN")}  every segment and override is reachable.\n\n`);
      return 0;
    }

    for (const finding of report.findings) {
      const tag = finding.severity === "high" ? red("HIGH") : amber("NOTE");
      process.stdout.write(`  ${tag}  ${bold(finding.title)}\n        ${dim(finding.detail)}\n\n`);
    }

    process.stdout.write(`  ${report.summary.high} high · ${report.summary.info} notes\n\n`);
    if (values.strict && report.summary.high > 0) {
      process.stdout.write(`  ${red("FAIL")}  --strict fails on high findings\n\n`);
      return 1;
    }
    return 0;
  }

  if (command === "export") {
    const out = path.resolve(values.out ?? "flagsmith-document.json");
    await fs.writeFile(out, `${JSON.stringify(document, null, 2)}\n`);
    process.stdout.write(`Wrote ${out}\n${dim("This file contains your environment configuration and SDK key. Do not commit it.")}\n`);
    return 0;
  }

  if (command === "verify") {
    return runVerify({ config, document, count: Number(values.count) || 50, json: Boolean(values.json) });
  }

  if (command === "simulate" || command === "check") {
    if (!Number.isFinite(maxBlast) || maxBlast < 0 || maxBlast > 100) {
      throw new Error("--max-blast must be a percentage between 0 and 100");
    }

    const proposals = values.all ? buildProposals(document) : [resolveChange(values, document).proposal];
    const results = proposals.map((proposal) => simulateProposal(document, proposal, count));
    const failures = results.filter((result) => result.share * 100 > maxBlast);

    if (values.json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            environment: document.name,
            maxBlast,
            passed: failures.length === 0,
            results,
          },
          null,
          2,
        )}\n`,
      );
      return command === "check" && failures.length ? 1 : 0;
    }

    process.stdout.write(`\n${bold("Preflight")} ${dim(`· ${document.project?.name ?? ""} / ${document.name ?? ""}`)}\n`);
    for (const result of results) printReport(result);

    if (command === "check") {
      if (failures.length) {
        process.stdout.write(`\n  ${red("FAIL")}  ${failures.length} change(s) above --max-blast ${maxBlast}%\n\n`);
        return 1;
      }
      process.stdout.write(`\n  ${green("PASS")}  every change is within --max-blast ${maxBlast}%\n\n`);
    }
    return 0;
  }

  if (command === "apply") {
    if (!values.proposal) throw new Error("apply needs --proposal <id>");
    if (!values.yes) throw new Error("apply writes to Flagsmith. Re-run with --yes once you have seen the blast radius.");

    const { proposal } = resolveChange(values, document);
    const result = simulateProposal(document, proposal, count);
    printReport(result);
    process.stdout.write(`\n  ${amber("Writing to Flagsmith…")}\n`);
    const outcome = await applyProposal({ config, document, proposal });
    process.stdout.write(`  ${green("Applied")} ${outcome.target}\n\n`);
    return 0;
  }

  process.stderr.write(`${red("unknown command")} ${command}\n\n${usage()}`);
  return 2;
}

// Setting exitCode rather than calling process.exit() lets undici close its
// sockets first; an abrupt exit on Windows trips a libuv handle assertion.
main()
  .then((code) => {
    if (code !== null) process.exitCode = code;
  })
  .catch((error) => fail(error.message));
