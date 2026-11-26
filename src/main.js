import flagsmith from "@flagsmith/flagsmith";

const FLAG_NAME = "trial_cta_copy";
const EVENT_NAME = "purchase_completed";
const CONTROL_VALUE = "control";
const CONTROL_COPY = "Start free trial";

const ENV_KEY = import.meta.env.VITE_FLAGSMITH_ENV_KEY;
const API_URL = import.meta.env.VITE_FLAGSMITH_API_URL ?? "http://localhost:8000/api/v1/";
const EVENTS_URL = import.meta.env.VITE_FLAGSMITH_EVENTS_URL ?? "http://localhost:8000/api/";

const button = document.getElementById("cta");
const status = document.getElementById("status");

function fail(message) {
  status.textContent = message;
  status.dataset.state = "error";
  console.error(message);
}

function identity() {
  const fromUrl = new URLSearchParams(location.search).get("user");
  if (fromUrl) return fromUrl;

  const stored = localStorage.getItem("flagsmith_demo_user");
  if (stored) return stored;

  const fresh = `user_${crypto.randomUUID()}`;
  localStorage.setItem("flagsmith_demo_user", fresh);
  return fresh;
}

function copyFor(flag) {
  if (!flag?.enabled) return CONTROL_COPY;
  return !flag.value || flag.value === CONTROL_VALUE ? CONTROL_COPY : flag.value;
}

function render() {
  // Records the exposure: this is the place a visitor actually sees the variation.
  const flag = flagsmith.getExperimentFlag(FLAG_NAME);
  button.textContent = copyFor(flag);
  button.disabled = false;
  status.textContent = flag?.experiment?.inExperiment
    ? "You are enrolled in the experiment."
    : "Not enrolled in the experiment — showing the control copy.";
}

async function main() {
  if (!ENV_KEY) {
    fail("VITE_FLAGSMITH_ENV_KEY is missing. Copy .env.example to .env and add the key.");
    return;
  }

  try {
    await flagsmith.init({
      environmentID: ENV_KEY,
      enableEvents: true,
      api: API_URL,
      eventProcessorConfig: { eventsApiUrl: EVENTS_URL },
      onChange: (_oldFlags, params) => {
        if (params.isServerStateChanged) render();
      },
    });

    await flagsmith.identify(identity());
    render();
  } catch (error) {
    fail(`Flagsmith did not load: ${error?.message ?? error}`);
  }
}

button.addEventListener("click", async () => {
  button.disabled = true;
  flagsmith.trackEvent(EVENT_NAME);
  status.textContent = "Conversion tracked. Sending events…";

  try {
    await flagsmith.flushEvents();
    status.textContent = `Conversion sent: ${EVENT_NAME}`;
  } catch (error) {
    fail(`Could not send events: ${error?.message ?? error}`);
  }
});

// Don't lose buffered events when the page unloads.
addEventListener("pagehide", () => {
  flagsmith.flushEvents();
});

main();
