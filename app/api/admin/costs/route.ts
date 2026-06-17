/**
 * GET  /api/admin/costs — Fetches live cost/usage data from integrated services.
 * PATCH /api/admin/costs — Save manual cost overrides for editable services.
 *
 * Auto-fetches: Stripe (revenue)
 * Manual entries: defaults with DB overrides from SiteSettings.costOverrides
 *   (RapidAPI Instagram scraping lives here as a manual line item — the
 *   provider does not expose a usage/billing endpoint we can poll.)
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";

type CostFrequency = "monthly" | "oneTime";

interface ServiceCost {
  name: string;
  category: "hosting" | "api" | "storage" | "email" | "revenue";
  monthlyCost: number | null; // null = couldn't fetch; the amount (per-mo OR one-time)
  usage?: string; // human-readable usage summary
  plan?: string; // current plan tier
  error?: string; // if fetch failed
  isManual: boolean; // true = user-configured, false = auto-fetched
  frequency?: CostFrequency; // recurring monthly (default) vs a one-time amount
}

// ─── Auto-fetch helpers ──────────────────────────────────────────────────────

async function fetchStripeRevenue(): Promise<ServiceCost> {
  try {
    const { stripe } = await import("@/lib/stripe");
    const balance = await stripe.balance.retrieve();
    const available = balance.available.reduce((sum, b) => sum + b.amount, 0) / 100;
    const pending = balance.pending.reduce((sum, b) => sum + b.amount, 0) / 100;

    // Count active subscriptions
    const subs = await stripe.subscriptions.list({ status: "active", limit: 100 });
    const mrr = subs.data.reduce((sum, s) => {
      const item = s.items.data[0];
      if (!item?.price?.unit_amount) return sum;
      const amount = item.price.unit_amount / 100;
      // Normalize to monthly
      if (item.price.recurring?.interval === "year") return sum + amount / 12;
      return sum + amount;
    }, 0);

    return {
      name: "Stripe (Revenue)",
      category: "revenue",
      monthlyCost: mrr,
      usage: `MRR: $${mrr.toFixed(2)} | Balance: $${available.toFixed(2)} available, $${pending.toFixed(2)} pending | ${subs.data.length} active subs`,
      isManual: false,
    };
  } catch (err) {
    return { name: "Stripe (Revenue)", category: "revenue", monthlyCost: null, error: err instanceof Error ? err.message : "Unknown error", isManual: false };
  }
}

function getResendService(overrides: CostOverrides): ServiceCost {
  const defaults: ServiceCost = {
    name: "Resend",
    category: "email",
    monthlyCost: 0,
    usage: "Free tier (3,000 emails/mo)",
    plan: "Free",
    isManual: true,
  };

  const ov = overrides["Resend"];
  if (!ov) return defaults;
  return {
    ...defaults,
    monthlyCost: ov.monthlyCost ?? defaults.monthlyCost,
    usage: ov.usage ?? defaults.usage,
    plan: ov.plan ?? defaults.plan,
  };
}

// ─── Editable services (admin can change cost/plan/usage from UI) ───────────

// Every manual/static line item is editable — admins override the monthly
// cost / plan / usage from the UI (the owner wants to adjust ALL of them, e.g.
// Vercel moving off Free, S3 growth). Auto-fetched rows (Stripe revenue) are
// the only non-editable ones; they're not in this set.
const EDITABLE_SERVICES = new Set([
  "Railway",
  "Supabase",
  "AWS S3",
  "RapidAPI",
  "Vercel",
  "Resend",
  "Instagram Graph API",
  "TikTok Content API",
  "Google OAuth + Drive",
  "Discord Bot",
  "Slack App",
  // Manual revenue adjustment — revenue not captured by Stripe MRR (annual
  // upfronts, off-Stripe deals, comps) or a correction to the auto figure.
  "Manual Revenue",
]);

/** Manual revenue line — editable, summed into totalRevenue alongside Stripe. */
function getManualRevenue(overrides: CostOverrides): ServiceCost {
  const ov = overrides["Manual Revenue"];
  return {
    name: "Manual Revenue",
    category: "revenue",
    monthlyCost: ov?.monthlyCost ?? 0,
    usage: ov?.usage ?? "Off-Stripe / manual monthly revenue adjustment",
    isManual: true,
  };
}

interface CostOverride {
  monthlyCost?: number;
  usage?: string;
  plan?: string;
  /** Set on admin-added custom expense lines (not one of the predefined services). */
  custom?: boolean;
  category?: ServiceCost["category"];
  frequency?: CostFrequency;
}

type CostOverrides = Record<string, CostOverride>;

/** Predefined (built-in) service names — anything else in overrides is a custom expense. */
const PREDEFINED_NAMES = new Set<string>([...EDITABLE_SERVICES, "Stripe (Revenue)"]);

/** Build ServiceCost rows for admin-added custom expense lines. */
function getCustomServices(overrides: CostOverrides): ServiceCost[] {
  return Object.entries(overrides)
    .filter(([name, ov]) => ov?.custom && !PREDEFINED_NAMES.has(name))
    .map(([name, ov]) => ({
      name,
      category: ov.category ?? "api",
      monthlyCost: ov.monthlyCost ?? 0,
      usage: ov.usage ?? (ov.frequency === "oneTime" ? "One-time" : "Custom line"),
      isManual: true,
      frequency: ov.frequency ?? "monthly",
    }));
}

async function loadCostOverrides(): Promise<CostOverrides> {
  const settings = await prisma.siteSettings.findUnique({
    where: { id: "default" },
    select: { costOverrides: true },
  });
  if (!settings?.costOverrides || typeof settings.costOverrides !== "object") return {};
  return settings.costOverrides as CostOverrides;
}

// ─── Manual/static service entries ───────────────────────────────────────────

function getManualServices(overrides: CostOverrides): ServiceCost[] {
  const defaults: ServiceCost[] = [
    {
      name: "Railway",
      category: "hosting",
      monthlyCost: 5,
      usage: "Hobby plan: Next.js app, worker, warmup, scraper services",
      plan: "Hobby ($5/mo + usage)",
      isManual: true,
    },
    {
      name: "Supabase",
      category: "hosting",
      monthlyCost: 0,
      usage: "Free tier: PostgreSQL + Storage",
      plan: "Free",
      isManual: true,
    },
    {
      name: "AWS S3",
      category: "storage",
      monthlyCost: 1,
      usage: "Video storage: ~$0.023/GB/mo",
      plan: "Pay-as-you-go",
      isManual: true,
    },
    {
      name: "RapidAPI",
      category: "api",
      monthlyCost: 0,
      // Migrated May 2026: instagram-scraper-stable-api → instagram-looter2
      // (irrors-apis). Same RAPIDAPI_KEY env var, separate per-API
      // subscription on the RapidAPI dashboard. Looter2 also serves
      // hashtag/user-feed work via the tiktok-api23 unrelated provider.
      usage: "Instagram scraping (instagram-looter2)",
      plan: "Free tier",
      isManual: true,
    },
    {
      name: "Vercel",
      category: "hosting",
      monthlyCost: 0,
      usage: "Analytics + SpeedInsights",
      plan: "Free",
      isManual: true,
    },
    {
      name: "Instagram Graph API",
      category: "api",
      monthlyCost: 0,
      usage: "Posting + business discovery",
      plan: "Free (Meta)",
      isManual: true,
    },
    {
      name: "TikTok Content API",
      category: "api",
      monthlyCost: 0,
      usage: "Video posting",
      plan: "Free (TikTok)",
      isManual: true,
    },
    {
      name: "Google OAuth + Drive",
      category: "api",
      monthlyCost: 0,
      usage: "Login + Drive watch folders",
      plan: "Free (Google)",
      isManual: true,
    },
    {
      name: "Discord Bot",
      category: "api",
      monthlyCost: 0,
      usage: "Approval notifications",
      plan: "Free",
      isManual: true,
    },
    {
      name: "Slack App",
      category: "api",
      monthlyCost: 0,
      usage: "Approval notifications",
      plan: "Free",
      isManual: true,
    },
  ];

  // Apply overrides from DB
  return defaults.map((s) => {
    const ov = overrides[s.name];
    if (!ov) return s;
    return {
      ...s,
      monthlyCost: ov.monthlyCost ?? s.monthlyCost,
      usage: ov.usage ?? s.usage,
      plan: ov.plan ?? s.plan,
    };
  });
}

// ─── Route handler ───────────────────────────────────────────────────────────

export async function GET(_req: NextRequest) {
  const session = await getServerSession(authOptions);
  const userId = (session?.user as { id?: string })?.id;
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { adminRole: true },
  });
  if (user?.adminRole !== "ADMIN") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // Load overrides + fetch auto services in parallel
  const [stripe, overrides] = await Promise.all([
    fetchStripeRevenue(),
    loadCostOverrides(),
  ]);

  const resend = getResendService(overrides);
  const manualServices = getManualServices(overrides);
  const manualRevenue = getManualRevenue(overrides);
  const customServices = getCustomServices(overrides);
  const allServices = [...manualServices, resend, stripe, manualRevenue, ...customServices];

  // Totals: recurring (monthly) sums EXCLUDE one-time lines so they don't
  // inflate MRR/burn; one-time amounts are summed separately.
  const isOneTime = (s: ServiceCost) => s.frequency === "oneTime";
  const sum = (pred: (s: ServiceCost) => boolean) =>
    allServices.filter((s) => s.monthlyCost !== null && pred(s)).reduce((acc, s) => acc + (s.monthlyCost ?? 0), 0);

  const totalMonthlyCost = sum((s) => s.category !== "revenue" && !isOneTime(s));
  const totalRevenue = sum((s) => s.category === "revenue" && !isOneTime(s));
  const totalOneTimeCost = sum((s) => s.category !== "revenue" && isOneTime(s));
  const totalOneTimeRevenue = sum((s) => s.category === "revenue" && isOneTime(s));

  // Mark which services are editable + which are admin-added custom (deletable).
  const customNames = new Set(customServices.map((s) => s.name));
  const servicesWithEditable = allServices.map((s) => ({
    ...s,
    editable: EDITABLE_SERVICES.has(s.name) || customNames.has(s.name),
    custom: customNames.has(s.name),
  }));

  return NextResponse.json({
    services: servicesWithEditable,
    summary: {
      totalMonthlyCost,
      totalRevenue,
      netProfit: totalRevenue - totalMonthlyCost,
      totalOneTimeCost,
      totalOneTimeRevenue,
    },
  });
}

// ─── PATCH: Save cost overrides ─────────────────────────────────────────────

const patchSchema = z.object({
  name: z.string().min(1).max(80),
  monthlyCost: z.number().min(0),
  usage: z.string().max(200).optional(),
  plan: z.string().max(80).optional(),
  // Present when adding/editing a custom expense line (not a predefined service).
  category: z.enum(["hosting", "api", "storage", "email", "revenue"]).optional(),
  frequency: z.enum(["monthly", "oneTime"]).optional(),
});

export async function PATCH(req: NextRequest) {
  const session = await getServerSession(authOptions);
  const userId = (session?.user as { id?: string })?.id;
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { adminRole: true },
  });
  if (user?.adminRole !== "ADMIN") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await req.json();
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
  }

  const { name, monthlyCost, usage, plan, category, frequency } = parsed.data;

  // "Stripe (Revenue)" is auto-fetched and must stay non-editable.
  if (name === "Stripe (Revenue)") {
    return NextResponse.json({ error: `${name} is auto-fetched and not editable` }, { status: 400 });
  }

  // Predefined services keep their existing shape; any other name is saved as
  // an admin-added custom expense line (so the owner can track arbitrary costs).
  const isPredefined = EDITABLE_SERVICES.has(name);
  const entry: CostOverride = isPredefined
    ? { monthlyCost, usage, plan }
    : { monthlyCost, usage, custom: true, category: category ?? "api", frequency: frequency ?? "monthly" };

  const existing = await loadCostOverrides();
  const updated: CostOverrides = { ...existing, [name]: entry };

  await prisma.siteSettings.upsert({
    where: { id: "default" },
    update: { costOverrides: updated as unknown as Prisma.InputJsonValue },
    create: { id: "default", costOverrides: updated as unknown as Prisma.InputJsonValue },
  });

  return NextResponse.json({ ok: true });
}

// ─── DELETE: remove an admin-added custom expense line ──────────────────────

export async function DELETE(req: NextRequest) {
  const session = await getServerSession(authOptions);
  const userId = (session?.user as { id?: string })?.id;
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { adminRole: true },
  });
  if (user?.adminRole !== "ADMIN") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const name = new URL(req.url).searchParams.get("name");
  if (!name) return NextResponse.json({ error: "Missing name" }, { status: 400 });

  const existing = await loadCostOverrides();
  if (!existing[name]?.custom) {
    return NextResponse.json({ error: "Only custom expenses can be deleted" }, { status: 400 });
  }
  const { [name]: _removed, ...rest } = existing;
  await prisma.siteSettings.upsert({
    where: { id: "default" },
    update: { costOverrides: rest as unknown as Prisma.InputJsonValue },
    create: { id: "default", costOverrides: rest as unknown as Prisma.InputJsonValue },
  });

  return NextResponse.json({ ok: true });
}
