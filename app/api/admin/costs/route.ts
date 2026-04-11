/**
 * GET  /api/admin/costs — Fetches live cost/usage data from integrated services.
 * PATCH /api/admin/costs — Save manual cost overrides for editable services.
 *
 * Auto-fetches: Apify, Resend, Stripe (revenue)
 * Manual entries: defaults with DB overrides from SiteSettings.costOverrides
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";

interface ServiceCost {
  name: string;
  category: "hosting" | "api" | "storage" | "email" | "revenue";
  monthlyCost: number | null; // null = couldn't fetch
  usage?: string; // human-readable usage summary
  plan?: string; // current plan tier
  error?: string; // if fetch failed
  isManual: boolean; // true = user-configured, false = auto-fetched
}

// ─── Auto-fetch helpers ──────────────────────────────────────────────────────

async function fetchApifyUsage(): Promise<ServiceCost> {
  const token = process.env.APIFY_TOKEN;
  if (!token) {
    return { name: "Apify", category: "api", monthlyCost: null, error: "No APIFY_TOKEN configured", isManual: false };
  }

  try {
    const res = await fetch("https://api.apify.com/v2/users/me", {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    const plan = data.data?.plan?.id ?? data.data?.subscription?.plan?.id ?? "unknown";
    const usageUsd = data.data?.plan?.usageTotal?.USD ?? data.data?.usage?.USD ?? null;
    const creditLimit = data.data?.plan?.monthlyUsageCreditsUsd ?? null;

    return {
      name: "Apify",
      category: "api",
      monthlyCost: typeof usageUsd === "number" ? usageUsd : 0,
      usage: creditLimit ? `$${usageUsd?.toFixed(2) ?? "0"} / $${creditLimit} credits` : undefined,
      plan,
      isManual: false,
    };
  } catch (err) {
    return { name: "Apify", category: "api", monthlyCost: null, error: err instanceof Error ? err.message : "Unknown error", isManual: false };
  }
}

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

const EDITABLE_SERVICES = new Set(["Railway", "Supabase", "Resend"]);

interface CostOverride {
  monthlyCost?: number;
  usage?: string;
  plan?: string;
}

type CostOverrides = Record<string, CostOverride>;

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
      usage: "Hobby plan — Next.js app, worker, warmup, scraper services",
      plan: "Hobby ($5/mo + usage)",
      isManual: true,
    },
    {
      name: "Supabase",
      category: "hosting",
      monthlyCost: 0,
      usage: "Free tier — PostgreSQL + Storage",
      plan: "Free",
      isManual: true,
    },
    {
      name: "AWS S3",
      category: "storage",
      monthlyCost: 1,
      usage: "Video storage — ~$0.023/GB/mo",
      plan: "Pay-as-you-go",
      isManual: true,
    },
    {
      name: "RapidAPI",
      category: "api",
      monthlyCost: 0,
      usage: "Instagram scraping fallback",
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
  const [apify, stripe, overrides] = await Promise.all([
    fetchApifyUsage(),
    fetchStripeRevenue(),
    loadCostOverrides(),
  ]);

  const resend = getResendService(overrides);
  const manualServices = getManualServices(overrides);
  const allServices = [apify, ...manualServices, resend, stripe];

  // Calculate totals
  const totalMonthlyCost = allServices
    .filter((s) => s.category !== "revenue" && s.monthlyCost !== null)
    .reduce((sum, s) => sum + (s.monthlyCost ?? 0), 0);

  const totalRevenue = allServices
    .filter((s) => s.category === "revenue" && s.monthlyCost !== null)
    .reduce((sum, s) => sum + (s.monthlyCost ?? 0), 0);

  // Mark which services are editable
  const servicesWithEditable = allServices.map((s) => ({
    ...s,
    editable: EDITABLE_SERVICES.has(s.name),
  }));

  return NextResponse.json({
    services: servicesWithEditable,
    summary: {
      totalMonthlyCost,
      totalRevenue,
      netProfit: totalRevenue - totalMonthlyCost,
    },
  });
}

// ─── PATCH: Save cost overrides ─────────────────────────────────────────────

const patchSchema = z.object({
  name: z.string().min(1),
  monthlyCost: z.number().min(0),
  usage: z.string().optional(),
  plan: z.string().optional(),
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

  const { name, monthlyCost, usage, plan } = parsed.data;

  if (!EDITABLE_SERVICES.has(name)) {
    return NextResponse.json({ error: `${name} is not an editable service` }, { status: 400 });
  }

  const existing = await loadCostOverrides();
  const updated: CostOverrides = {
    ...existing,
    [name]: { monthlyCost, usage, plan },
  };

  await prisma.siteSettings.upsert({
    where: { id: "default" },
    update: { costOverrides: updated as unknown as Prisma.InputJsonValue },
    create: { id: "default", costOverrides: updated as unknown as Prisma.InputJsonValue },
  });

  return NextResponse.json({ ok: true });
}
