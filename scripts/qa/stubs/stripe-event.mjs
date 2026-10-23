/**
 * scripts/qa/stubs/stripe-event.mjs — FORGE A SIGNED STRIPE WEBHOOK, OFFLINE.
 *
 * The webhook route verifies with `stripe.webhooks.constructEvent(body, sig,
 * STRIPE_WEBHOOK_SECRET)`, so an event only has to be signed with the SAME
 * secret the app is running with — no Stripe account, no CLI, no network. The
 * SDK ships the signer for exactly this (`generateTestHeaderString`), so this
 * is a wrapper around it plus a handful of canned event bodies, not a
 * re-implementation of Stripe's signature scheme.
 *
 * ⚠️ `livemode: false` on every event, and the QA secret must be a
 * `whsec_qa_…` string paired with an `sk_test_qa_…` key. `appStripeLivemode()`
 * in the webhook route branches on the KEY, and escrow stamps LIVE vs SANDBOX
 * from it — a forged event replayed against a live-keyed app would stamp real
 * rows.
 *
 * ═══ USE ═══════════════════════════════════════════════════════════════════
 *   # print the body and the Stripe-Signature header (pipe into curl yourself)
 *   node scripts/qa/stubs/stripe-event.mjs --type checkout.session.completed
 *
 *   # send it straight at the QA app
 *   node scripts/qa/stubs/stripe-event.mjs \
 *     --type customer.subscription.deleted \
 *     --post http://localhost:3100/api/stripe/webhook
 *
 *   # override any field of the object, by JSON merge
 *   node scripts/qa/stubs/stripe-event.mjs --type checkout.session.completed \
 *     --data '{"metadata":{"userId":"qa-creator-boosted","credits":"100"}}' --post …
 *
 *   # replay the SAME event id twice — the idempotency test
 *   node scripts/qa/stubs/stripe-event.mjs --type invoice.paid --id evt_qa_fixed --post …
 *
 * Env: STRIPE_WEBHOOK_SECRET (required). Nothing else is read.
 */
import Stripe from "stripe";
import { pathToFileURL } from "node:url";

const now = () => Math.floor(Date.now() / 1000);

/** Canned objects for the events the handlers actually branch on. Each is the
 *  minimum the route reads; `--data` merges over it for anything else. */
const TEMPLATES = {
  "checkout.session.completed": () => ({
    id: "cs_qa_0001",
    object: "checkout.session",
    livemode: false,
    mode: "payment",
    payment_status: "paid",
    payment_intent: "pi_qa_0001",
    customer: "cus_qa_0001",
    customer_email: "creator-credits@qa.ripple.local",
    amount_total: 4900,
    currency: "usd",
    metadata: { kind: "credit_topup" },
    subscription: null,
  }),
  "customer.subscription.created": () => subscription("active"),
  "customer.subscription.updated": () => subscription("active"),
  "customer.subscription.deleted": () => subscription("canceled"),
  "invoice.paid": () => invoice("paid"),
  "invoice.payment_failed": () => invoice("open"),
  "charge.refunded": () => ({
    id: "ch_qa_0001",
    object: "charge",
    livemode: false,
    amount: 4900,
    amount_refunded: 4900,
    currency: "usd",
    payment_intent: "pi_qa_0001",
    refunded: true,
    customer: "cus_qa_0001",
  }),
  "charge.dispute.created": () => ({
    id: "dp_qa_0001",
    object: "dispute",
    livemode: false,
    amount: 4900,
    currency: "usd",
    charge: "ch_qa_0001",
    status: "warning_needs_response",
  }),
};

function subscription(status) {
  const t = now();
  return {
    id: "sub_qa_0001",
    object: "subscription",
    livemode: false,
    status,
    customer: "cus_qa_0001",
    cancel_at_period_end: false,
    current_period_start: t - 86_400,
    current_period_end: t + 86_400 * 29,
    items: {
      object: "list",
      data: [
        {
          id: "si_qa_0001",
          object: "subscription_item",
          current_period_start: t - 86_400,
          current_period_end: t + 86_400 * 29,
          price: {
            id: process.env.STRIPE_PRICE_MONTHLY ?? "price_qa_pro_monthly",
            object: "price",
            recurring: { interval: "month" },
          },
        },
      ],
    },
    metadata: {},
  };
}

function invoice(status) {
  return {
    id: "in_qa_0001",
    object: "invoice",
    livemode: false,
    status,
    customer: "cus_qa_0001",
    subscription: "sub_qa_0001",
    amount_paid: status === "paid" ? 4900 : 0,
    amount_due: 4900,
    currency: "usd",
    billing_reason: "subscription_cycle",
    lines: { object: "list", data: [] },
  };
}

/** Deep merge, objects only — arrays and scalars are replaced wholesale. */
function merge(base, patch) {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return patch;
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    out[k] = k in out && typeof out[k] === "object" && !Array.isArray(out[k])
      ? merge(out[k], v)
      : v;
  }
  return out;
}

/**
 * Build the {event, payload, header} triple. Exported so a vitest can sign
 * inline without shelling out.
 *
 * @param {object} args
 * @param {string} args.type Stripe event type, e.g. "invoice.paid".
 * @param {Record<string, unknown>} [args.data] Merged over the template object.
 * @param {string} [args.id] Fix the event id — replaying one id is the
 *   idempotency test, so it must be steerable.
 * @param {string} [args.secret] Defaults to `STRIPE_WEBHOOK_SECRET`.
 * @param {number} [args.timestamp] Unix seconds; move it to test staleness.
 * @returns {{event: Record<string, any>, payload: string, header: string}}
 */
export function buildSignedStripeEvent({ type, data, id, secret, timestamp }) {
  const whsec = secret ?? process.env.STRIPE_WEBHOOK_SECRET;
  if (!whsec) throw new Error("STRIPE_WEBHOOK_SECRET is not set");
  const template = TEMPLATES[type];
  if (!template && !data) {
    throw new Error(
      `no template for "${type}" — pass --data with the full object, or add one. Known: ${Object.keys(TEMPLATES).join(", ")}`,
    );
  }
  const object = merge(template ? template() : {}, data ?? {});
  const event = {
    id: id ?? `evt_qa_${Date.now().toString(36)}`,
    object: "event",
    api_version: "2026-02-25.clover",
    created: now(),
    livemode: false,
    type,
    pending_webhooks: 0,
    request: { id: null, idempotency_key: null },
    data: { object },
  };
  const payload = JSON.stringify(event);
  const header = Stripe.webhooks.generateTestHeaderString({
    payload,
    secret: whsec,
    timestamp: timestamp ?? now(),
  });
  return { event, payload, header };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) out[key] = true;
    else {
      out[key] = next;
      i += 1;
    }
  }
  return out;
}

/** True only when this file is the entrypoint. `process.argv[1]` may be a
 *  RELATIVE path, so it must be resolved before it can be compared. */
const isMain =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.type) {
    console.error(
      `usage: node scripts/qa/stubs/stripe-event.mjs --type <event.type> [--data '<json>'] [--id evt_…] [--post <url>]\n` +
        `known types: ${Object.keys(TEMPLATES).join(", ")}`,
    );
    process.exit(2);
  }
  const { event, payload, header } = buildSignedStripeEvent({
    type: String(args.type),
    data: args.data ? JSON.parse(String(args.data)) : undefined,
    id: args.id ? String(args.id) : undefined,
  });

  if (args.post) {
    const res = await fetch(String(args.post), {
      method: "POST",
      headers: { "Content-Type": "application/json", "Stripe-Signature": header },
      body: payload,
    });
    const text = await res.text();
    console.log(`${event.id} ${event.type} -> HTTP ${res.status}`);
    console.log(text.slice(0, 2000));
    process.exit(res.ok ? 0 : 1);
  }

  console.log(JSON.stringify({ id: event.id, type: event.type, header, payload }, null, 2));
}
