/**
 * Browser-side Stripe.js loader — used by the brand bank-connect (ACH /
 * Financial Connections) flow. We deliberately load Stripe.js from the
 * official CDN via a <script> tag instead of bundling `@stripe/stripe-js`:
 * the worktree/CI dependency tree is symlinked and can't take a new package,
 * and Stripe's own docs support manual include of `https://js.stripe.com/v3`.
 * The script is only injected when the brand actually starts a bank connect,
 * so flag-off / non-interacting brands never load it.
 *
 * Only the narrow slice of the Stripe.js API we call is typed here — enough to
 * collect a US bank account for a SetupIntent and confirm its ACH mandate.
 */

const STRIPE_JS_SRC = "https://js.stripe.com/v3";

/** The subset of a confirmed/collected SetupIntent we read client-side. */
interface BrowserSetupIntent {
  id: string;
  status: string;
}

export interface BrowserStripeError {
  message?: string;
  code?: string;
}

interface CollectResult {
  setupIntent?: BrowserSetupIntent;
  error?: BrowserStripeError;
}

/** Narrow handle over the Stripe.js instance methods this flow uses. */
export interface BrowserStripe {
  collectBankAccountForSetup(options: {
    clientSecret: string;
    params: {
      payment_method_type: "us_bank_account";
      payment_method_data: {
        billing_details: { name: string; email?: string };
      };
    };
    expand?: string[];
  }): Promise<CollectResult>;
  confirmUsBankAccountSetup(
    clientSecret: string,
  ): Promise<CollectResult>;
}

type StripeConstructor = (publishableKey: string) => BrowserStripe;

declare global {
  interface Window {
    Stripe?: StripeConstructor;
  }
}

let loadPromise: Promise<StripeConstructor | null> | null = null;

/** Inject the Stripe.js CDN script once and resolve the global constructor. */
function loadStripeScript(): Promise<StripeConstructor | null> {
  if (typeof window === "undefined") return Promise.resolve(null);
  if (window.Stripe) return Promise.resolve(window.Stripe);
  if (loadPromise) return loadPromise;

  loadPromise = new Promise<StripeConstructor | null>((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${STRIPE_JS_SRC}"]`,
    );
    const onReady = () => resolve(window.Stripe ?? null);
    const onError = () => {
      loadPromise = null; // allow a later retry
      resolve(null);
    };

    if (existing) {
      if (window.Stripe) {
        resolve(window.Stripe);
      } else {
        existing.addEventListener("load", onReady, { once: true });
        existing.addEventListener("error", onError, { once: true });
      }
      return;
    }

    const script = document.createElement("script");
    script.src = STRIPE_JS_SRC;
    script.async = true;
    script.addEventListener("load", onReady, { once: true });
    script.addEventListener("error", onError, { once: true });
    document.head.appendChild(script);
  });

  return loadPromise;
}

/**
 * Resolve a ready-to-use Stripe.js instance for the brand bank-connect flow,
 * or null if the publishable key is missing or the script fails to load.
 */
export async function getBrowserStripe(): Promise<BrowserStripe | null> {
  const publishableKey = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
  if (!publishableKey) return null;
  const ctor = await loadStripeScript();
  if (!ctor) return null;
  return ctor(publishableKey);
}
