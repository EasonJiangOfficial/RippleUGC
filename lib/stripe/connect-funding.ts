import type Stripe from "stripe";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getStripe } from "@/lib/stripe";

export const BRAND_FUNDING_MANDATE_VERSION =
  "stripe-us-bank-account-financial-connections-v1";

export interface BrandFundingSourceStatusResponse {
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
} as const;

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
        financial_connections: {
          // Only `payment_method` is needed to collect + instantly verify the
          // bank for ACH debits. `balances`/`ownership` require a separate
          // Stripe Financial Connections product registration we have not filed
          // (Stripe rejects the SetupIntent otherwise), and we consume neither
          // data set — we only store last4 / holder type / the ACH mandate.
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
      status: "ACTIVE",
    },
    select: brandFundingSourceSelect,
  });

  return saved;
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
    };
  }
  return source;
}

export function isPrismaUniqueError(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
  );
}
