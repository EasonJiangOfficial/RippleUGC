import type Stripe from "stripe";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getStripe } from "@/lib/stripe";
import { STRIPE_FC_BALANCES_ENABLED } from "@/lib/feature-flags";

export const BRAND_FUNDING_MANDATE_VERSION =
  "stripe-us-bank-account-financial-connections-v1";

export interface BankBalanceSnapshot {
  balanceCents: number | null;
  balanceCurrency: string | null;
  balanceAsOf: Date | null;
  balanceFetchedAt: Date | null;
}

export interface BrandFundingSourceStatusResponse extends BankBalanceSnapshot {
  status: "NOT_STARTED" | "PENDING" | "VERIFYING" | "ACTIVE" | "FAILED" | "DISABLED";
  bankLast4: string | null;
  accountHolderType: string | null;
  mandateAcceptedAt: Date | null;
}

const brandFundingSourceSelect = {
  status: true,
  bankLast4: true,
  accountHolderType: true,
  mandateAcceptedAt: true,
  balanceCents: true,
  balanceCurrency: true,
  balanceAsOf: true,
  balanceFetchedAt: true,
} as const;

const EMPTY_BALANCE: BankBalanceSnapshot = {
  balanceCents: null,
  balanceCurrency: null,
  balanceAsOf: null,
  balanceFetchedAt: null,
};

/** Pull the linked Financial Connections account id off a collected PM. */
function financialConnectionsAccountIdOf(
  paymentMethod: Stripe.PaymentMethod,
): string | null {
  return paymentMethod.us_bank_account?.financial_connections_account ?? null;
}

function asStripeId(value: string | { id: string } | null | undefined): string | null {
  if (!value) return null;
  return typeof value === "string" ? value : value.id;
}

function mandateAcceptedAt(mandate: Stripe.Mandate | null): Date {
  const acceptedAt =
    mandate?.customer_acceptance?.accepted_at != null
      ? mandate.customer_acceptance.accepted_at * 1000
      : Date.now();
  return new Date(acceptedAt);
}

function mandateAcceptedIp(
  mandate: Stripe.Mandate | null,
  fallbackIp: string | null,
): string | null {
  const online = mandate?.customer_acceptance?.online;
  return online?.ip_address ?? fallbackIp;
}

async function retrievePaymentMethod(
  paymentMethod: string | Stripe.PaymentMethod | null,
): Promise<Stripe.PaymentMethod> {
  if (!paymentMethod) {
    throw new Error("SetupIntent has no payment method");
  }
  if (typeof paymentMethod !== "string") return paymentMethod;
  return getStripe().paymentMethods.retrieve(paymentMethod);
}

async function ensureStripeCustomerForBrand(brandId: string): Promise<string> {
  const existingSource = await prisma.brandFundingSource.findUnique({
    where: { brandId },
    select: { stripeCustomerId: true },
  });
  if (existingSource) return existingSource.stripeCustomerId;

  const brand = await prisma.user.findUnique({
    where: { id: brandId },
    select: { id: true, email: true, name: true, brandName: true, stripeCustomerId: true },
  });
  if (!brand) {
    throw new Error("Brand not found");
  }
  if (brand.stripeCustomerId) return brand.stripeCustomerId;

  const customer = await getStripe().customers.create({
    email: brand.email,
    name: brand.brandName ?? brand.name ?? undefined,
    metadata: { brandId, kind: "brand_funding_source" },
  });

  await prisma.user.update({
    where: { id: brandId },
    data: { stripeCustomerId: customer.id },
  });
  return customer.id;
}

export async function createBrandFundingSetupIntent(
  brandId: string,
): Promise<Stripe.SetupIntent> {
  const customerId = await ensureStripeCustomerForBrand(brandId);

  await prisma.brandFundingSource.upsert({
    where: { brandId },
    create: {
      brandId,
      stripeCustomerId: customerId,
      status: "VERIFYING",
    },
    update: {
      stripeCustomerId: customerId,
      status: "VERIFYING",
    },
  });

  return getStripe().setupIntents.create({
    customer: customerId,
    usage: "off_session",
    payment_method_types: ["us_bank_account"],
    payment_method_options: {
      us_bank_account: {
        verification_method: "instant",
        // `payment_method` alone collects + instantly verifies the bank for ACH
        // debits. `balances` additionally enables the pre-cycle funds check —
        // but it requires a completed Stripe Financial Connections registration
        // (Stripe rejects the SetupIntent otherwise), so it is gated behind
        // STRIPE_FC_BALANCES_ENABLED. `prefetch: ['balances']` pulls the first
        // snapshot at connect time so the UI has data without an extra call.
        financial_connections: STRIPE_FC_BALANCES_ENABLED
          ? {
              permissions: ["payment_method", "balances"],
              prefetch: ["balances"],
            }
          : {
              permissions: ["payment_method"],
            },
      },
    },
    metadata: {
      brandId,
      kind: "brand_funding_source",
      mandateVersion: BRAND_FUNDING_MANDATE_VERSION,
    },
  } satisfies Stripe.SetupIntentCreateParams);
}

export async function confirmBrandFundingSetupIntent(params: {
  brandId: string;
  setupIntentId: string;
  mandateAcceptedIp: string | null;
}): Promise<BrandFundingSourceStatusResponse> {
  const setupIntent = await getStripe().setupIntents.retrieve(
    params.setupIntentId,
    { expand: ["payment_method", "mandate"] },
  );

  // M1 (IDOR defense-in-depth): REQUIRE the metadata.brandId to match — an
  // absent brandId must NOT pass (the old `metadata?.brandId && …` let a
  // SetupIntent with no brandId through). Combined with the customer-ownership
  // assertion below, a brand can only confirm a SetupIntent that both names it
  // in metadata AND is bound to its own Stripe customer.
  if (setupIntent.metadata?.brandId !== params.brandId) {
    throw new Error("SetupIntent does not belong to this brand");
  }
  // Re-derive the brand's OWN Stripe customer via the same helper the funding
  // flow uses to create/get it, then assert the SetupIntent is attached to it.
  // metadata is set by OUR create path so it is trustworthy, but the customer
  // is the actual money-movement linkage — pin it so a foreign SetupIntent
  // (even one with a spoofed/copied brandId) can never save a foreign bank
  // account against this brand's funding source.
  const expectedCustomerId = await ensureStripeCustomerForBrand(params.brandId);
  const setupIntentCustomerId = asStripeId(setupIntent.customer);
  if (setupIntentCustomerId !== expectedCustomerId) {
    throw new Error("SetupIntent customer does not belong to this brand");
  }
  if (setupIntent.status !== "succeeded") {
    await prisma.brandFundingSource.updateMany({
      where: { brandId: params.brandId },
      data: {
        status:
          setupIntent.status === "requires_payment_method" ||
          setupIntent.status === "canceled"
            ? "FAILED"
            : "VERIFYING",
      },
    });
    throw new Error(`SetupIntent is not complete (${setupIntent.status})`);
  }

  const paymentMethod = await retrievePaymentMethod(setupIntent.payment_method);
  if (paymentMethod.type !== "us_bank_account" || !paymentMethod.us_bank_account) {
    throw new Error("SetupIntent payment method is not a US bank account");
  }

  const mandateId = asStripeId(setupIntent.mandate);
  if (!mandateId) {
    throw new Error("SetupIntent has no ACH mandate");
  }
  const mandate =
    typeof setupIntent.mandate === "string"
      ? await getStripe().mandates.retrieve(mandateId)
      : setupIntent.mandate;

  // The SetupIntent's customer is already proven to equal the brand's own
  // customer (asserted above against ensureStripeCustomerForBrand), so persist
  // that verified id rather than re-reading the (untrusted) SetupIntent field.
  const customerId = expectedCustomerId;

  // Linked Financial Connections account (only present when the bank was
  // connected with the `balances`/FC permission set). Stored so the pre-cycle
  // funds check can refresh the balance later; null when FC balances are off.
  const fcAccountId = financialConnectionsAccountIdOf(paymentMethod);

  const saved = await prisma.brandFundingSource.upsert({
    where: { brandId: params.brandId },
    create: {
      brandId: params.brandId,
      stripeCustomerId: customerId,
      stripePaymentMethodId: paymentMethod.id,
      bankLast4: paymentMethod.us_bank_account.last4 ?? null,
      accountHolderType:
        paymentMethod.us_bank_account.account_holder_type ?? null,
      stripeMandateId: mandateId,
      mandateVersion: BRAND_FUNDING_MANDATE_VERSION,
      mandateAcceptedAt: mandateAcceptedAt(mandate),
      mandateAcceptedIp: mandateAcceptedIp(mandate, params.mandateAcceptedIp),
      financialConnectionsAccountId: fcAccountId,
      status: "ACTIVE",
    },
    update: {
      stripeCustomerId: customerId,
      stripePaymentMethodId: paymentMethod.id,
      bankLast4: paymentMethod.us_bank_account.last4 ?? null,
      accountHolderType:
        paymentMethod.us_bank_account.account_holder_type ?? null,
      stripeMandateId: mandateId,
      mandateVersion: BRAND_FUNDING_MANDATE_VERSION,
      mandateAcceptedAt: mandateAcceptedAt(mandate),
      mandateAcceptedIp: mandateAcceptedIp(mandate, params.mandateAcceptedIp),
      financialConnectionsAccountId: fcAccountId,
      // A fresh connection invalidates the prior balance snapshot.
      balanceCents: null,
      balanceCurrency: null,
      balanceAsOf: null,
      balanceFetchedAt: null,
      status: "ACTIVE",
    },
    select: brandFundingSourceSelect,
  });

  return saved;
}

/**
 * Server-authoritative Connect ROUTING signal for a brand (Codex F1).
 *
 * A cycle-close routes its creators through Stripe Connect (auto-pay) for THIS
 * brand ONLY when the brand has a usable ACH funding source: `status === "ACTIVE"`
 * with a saved `stripePaymentMethodId`. This is the EXACT predicate the fund job
 * debits on (`runStripeConnectFundJob`), and — because an ACTIVE source is only
 * ever written together with `stripePaymentMethodId` in
 * `confirmBrandFundingSetupIntent` — it is equivalent to the plain `status ===
 * "ACTIVE"` that the Close-Cycle button label derives from the funding-source
 * probe. Sharing this one predicate is what keeps the label promise and the close
 * routing from ever diverging.
 *
 * When this is false, `closePayCycle` MUST route the cycle WHOLLY to the legacy
 * lane (no sentinel stamp, no prep). Routing a no-usable-source brand into Connect
 * strands every such cycle on a default-ON deploy: the fund job flips the funding
 * to FAILED while the Payment rows stay sentinel-locked, so neither lane can pay.
 */
export async function brandHasUsableConnectFundingSource(
  brandId: string,
): Promise<boolean> {
  const source = await prisma.brandFundingSource.findUnique({
    where: { brandId },
    select: { status: true, stripePaymentMethodId: true },
  });
  return source?.status === "ACTIVE" && source.stripePaymentMethodId != null;
}

export async function getBrandFundingSourceStatus(
  brandId: string,
): Promise<BrandFundingSourceStatusResponse> {
  const source = await prisma.brandFundingSource.findUnique({
    where: { brandId },
    select: brandFundingSourceSelect,
  });
  if (!source) {
    return {
      status: "NOT_STARTED",
      bankLast4: null,
      accountHolderType: null,
      mandateAcceptedAt: null,
      ...EMPTY_BALANCE,
    };
  }
  return source;
}

/**
 * Disconnect the brand's funding source: detach the Stripe payment method (so
 * it can NEVER be debited again) and clear the stored bank/mandate/balance,
 * leaving a DISABLED row that keeps the brand's Stripe customer for a clean
 * reconnect. Idempotent — a missing source returns NOT_STARTED, and a
 * Stripe-side "already detached" is treated as success.
 */
export async function disconnectBrandFundingSource(
  brandId: string,
): Promise<BrandFundingSourceStatusResponse> {
  const existing = await prisma.brandFundingSource.findUnique({
    where: { brandId },
    select: { stripePaymentMethodId: true },
  });
  if (!existing) {
    return {
      status: "NOT_STARTED",
      bankLast4: null,
      accountHolderType: null,
      mandateAcceptedAt: null,
      ...EMPTY_BALANCE,
    };
  }

  if (existing.stripePaymentMethodId) {
    try {
      await getStripe().paymentMethods.detach(existing.stripePaymentMethodId);
    } catch (err) {
      // Already detached / not found is fine — we still clear our row. Re-throw
      // anything else so the caller surfaces a real Stripe error.
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? (err as { code?: string }).code
          : undefined;
      if (code !== "resource_missing") throw err;
    }
  }

  return prisma.brandFundingSource.update({
    where: { brandId },
    data: {
      status: "DISABLED",
      stripePaymentMethodId: null,
      bankLast4: null,
      accountHolderType: null,
      stripeMandateId: null,
      mandateAcceptedAt: null,
      mandateAcceptedIp: null,
      financialConnectionsAccountId: null,
      balanceCents: null,
      balanceCurrency: null,
      balanceAsOf: null,
      balanceFetchedAt: null,
    },
    select: brandFundingSourceSelect,
  });
}

/**
 * Parse the Financial Connections account `balance` into a single
 * currency/amount snapshot. Prefers spendable cash `available`, then the
 * `current` balance. Returns nulls when no balance has been fetched yet.
 */
function parseFinancialConnectionsBalance(
  account: Stripe.FinancialConnections.Account,
): BankBalanceSnapshot {
  const balance = account.balance;
  if (!balance) return { ...EMPTY_BALANCE };

  const pick = (
    map: { [currency: string]: number } | null | undefined,
  ): { currency: string; cents: number } | null => {
    if (!map) return null;
    const currency = Object.keys(map)[0];
    if (!currency) return null;
    return { currency, cents: map[currency] };
  };

  const picked =
    (balance.type === "cash" ? pick(balance.cash?.available) : null) ??
    pick(balance.current);

  return {
    balanceCents: picked?.cents ?? null,
    balanceCurrency: picked?.currency ?? null,
    balanceAsOf: balance.as_of ? new Date(balance.as_of * 1000) : null,
    balanceFetchedAt: null,
  };
}

/**
 * Refresh + persist the connected bank's balance for the pre-cycle funds check.
 * No-op (returns empty) when FC balances are off or no FC account is linked.
 * The Stripe refresh is best-effort — if it fails we still retrieve whatever
 * snapshot Stripe already has (prefetched at connect time).
 */
export async function refreshBrandBankBalance(
  brandId: string,
): Promise<BankBalanceSnapshot & { available: boolean }> {
  if (!STRIPE_FC_BALANCES_ENABLED) return { ...EMPTY_BALANCE, available: false };

  const source = await prisma.brandFundingSource.findUnique({
    where: { brandId },
    select: { financialConnectionsAccountId: true },
  });
  const accountId = source?.financialConnectionsAccountId ?? null;
  if (!accountId) return { ...EMPTY_BALANCE, available: false };

  const stripe = getStripe();
  try {
    await stripe.financialConnections.accounts.refresh(accountId, {
      features: ["balance"],
    });
  } catch {
    // Refresh can fail transiently or be unsupported by the institution; fall
    // through to retrieve the existing snapshot rather than hard-failing.
  }

  const account = await stripe.financialConnections.accounts.retrieve(accountId);
  const parsed = parseFinancialConnectionsBalance(account);
  const fetchedAt = new Date();

  const saved = await prisma.brandFundingSource.update({
    where: { brandId },
    data: {
      balanceCents: parsed.balanceCents,
      balanceCurrency: parsed.balanceCurrency,
      balanceAsOf: parsed.balanceAsOf,
      balanceFetchedAt: fetchedAt,
    },
    select: {
      balanceCents: true,
      balanceCurrency: true,
      balanceAsOf: true,
      balanceFetchedAt: true,
    },
  });

  return { ...saved, available: saved.balanceCents !== null };
}

export function isPrismaUniqueError(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
  );
}
