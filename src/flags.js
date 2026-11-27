import flagsmith from "@flagsmith/flagsmith";

/**
 * Everything Flagsmith knows is read through this module, so the rest of the app
 * never touches the SDK directly. Each export maps to one real decision the
 * storefront makes, not to a flag that only exists to be displayed.
 */

const ENV_KEY = import.meta.env.VITE_FLAGSMITH_ENV_KEY;
const API_URL = import.meta.env.VITE_FLAGSMITH_API_URL ?? "http://localhost:8000/api/v1/";
const EVENTS_URL = import.meta.env.VITE_FLAGSMITH_EVENTS_URL ?? "http://localhost:8000/api/";

export const FLAG_KEYS = {
  checkoutCta: "checkout_cta",
  shippingThreshold: "free_shipping_threshold",
  expressCheckout: "express_checkout",
  promoBanner: "promo_banner",
};

// The free shipping figure the store falls back to if Flagsmith is unreachable.
export const FALLBACK_THRESHOLD_CENTS = 5000;

// A "control" variation is one the code owns, so the default value stays a
// sentinel rather than duplicating copy in two places.
export const CONTROL_CTA = "Complete order";

const CTA_COPY = {
  control: CONTROL_CTA,
  assurance: "Pay now — encrypted checkout",
  speed: "Place order in 10 seconds",
};

export const PERSONAS = {
  new: {
    label: "New visitor",
    identity: "demo_new_visitor",
    traits: { orders_count: 0, country: "US", lifetime_value: 0 },
  },
  returning: {
    label: "Returning customer",
    identity: "demo_returning",
    traits: { orders_count: 3, country: "US", lifetime_value: 186 },
  },
  vip: {
    label: "VIP",
    identity: "demo_vip",
    traits: { orders_count: 12, country: "US", lifetime_value: 940 },
  },
};

export async function boot({ onChange } = {}) {
  if (!ENV_KEY) {
    throw new Error(
      "VITE_FLAGSMITH_ENV_KEY is missing — copy .env.example to .env and add your environment key.",
    );
  }

  await flagsmith.init({
    environmentID: ENV_KEY,
    enableEvents: true,
    api: API_URL,
    eventProcessorConfig: { eventsApiUrl: EVENTS_URL },
    onChange: (_old, params) => {
      if (params?.isServerStateChanged) onChange?.();
    },
  });
}

export async function identify(identity, traits) {
  await flagsmith.identify(identity, traits);
}

function numericValue(key, fallback) {
  const raw = flagsmith.getValue(key);
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function enabled(key) {
  return Boolean(flagsmith.hasFeature(key));
}

/**
 * Read the complete decision set in one place. Called on every render: reading
 * the experiment flag is what records the exposure for the running experiment.
 */
export function decisions() {
  // getExperimentFlag() records an exposure; getValue() alone would not, so the
  // checkout button must be built from this object.
  //
  // The SDK reports the arm in `variant` and the copy in `value`. The control
  // arm's value is the sentinel "control", so it maps to copy owned by this file.
  const ctaFlag = flagsmith.getExperimentFlag(FLAG_KEYS.checkoutCta);
  const variant = ctaFlag?.variant ?? (ctaFlag?.value === "control" ? "control" : null);
  const isControl = !ctaFlag?.enabled || !variant || variant === "control";

  return {
    cta: {
      label: isControl ? CONTROL_CTA : ctaFlag.value || CTA_COPY[variant] || CONTROL_CTA,
      variation: isControl ? "control" : variant,
      inExperiment: Boolean(ctaFlag?.experiment?.inExperiment),
    },
    shippingThresholdCents: Math.round(
      numericValue(FLAG_KEYS.shippingThreshold, FALLBACK_THRESHOLD_CENTS / 100) * 100,
    ),
    expressCheckout: enabled(FLAG_KEYS.expressCheckout),
    promoBanner:
      flagsmith.getValue(FLAG_KEYS.promoBanner) ||
      "Free shipping on orders over $50, applied automatically at checkout.",
  };
}

/** The raw flag list, for the control room panel. */
export function flagTable() {
  return Object.values(FLAG_KEYS).map((key) => {
    const flag = flagsmith.getState()?.flags?.[key];
    return {
      key,
      enabled: Boolean(flag?.enabled),
      value: flag?.value ?? "—",
      type: flag?.type ?? "unknown",
    };
  });
}

export function track(eventName) {
  flagsmith.trackEvent(eventName);
}

export function flushEvents() {
  return flagsmith.flushEvents();
}
