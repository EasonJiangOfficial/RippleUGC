/** Shared types for the Portfolio Builder admin dashboard. */

export interface PfBuilderOverview {
  portfolioTotal: number;
  portfoliosByStatus: Record<string, number>;
  jobsByStatus: Record<string, number>;
  queueDepth: {
    waiting: number;
    active: number;
    delayed: number;
    failed: number;
    available: boolean;
  };
  recentFailures: {
    jobId: string;
    portfolioId: string;
    slug: string;
    type: string;
    errorMessage: string | null;
    finishedAt: string | null;
    createdAt: string;
  }[];
}

export interface PfBuilderSettings {
  priceUsd: number;
  trialPreviewDays: number;
  generationEnabled: boolean;
  apiFallbackEnabled: boolean;
  maxGenerationsPerDay: number;
  defaultRegenLimit: number;
  updatedAt: string;
}

export interface PfBrand {
  id: string;
  name: string;
  slug: string;
  logoPath: string;
  logoUrl: string;
  websiteUrl: string | null;
  active: boolean;
  sortOrder: number;
  source: "ADMIN" | "USER_SUBMITTED";
  status: "PENDING" | "APPROVED" | "REJECTED";
  mergedIntoId: string | null;
  submittedByPortfolioId: string | null;
  createdAt: string;
}

export interface PfJob {
  id: string;
  type: string;
  status: string;
  feedback: string | null;
  errorMessage: string | null;
  errorPhase?: string | null;
  errorContext?: unknown;
  durationMs: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface PfPortfolioListItem {
  id: string;
  slug: string;
  email: string;
  status: string;
  subdomain: string | null;
  regenerationCount: number;
  regenLimit: number;
  createdAt: string;
  trialEndsAt: string | null;
  jobs: PfJob[];
  _count: { assets: number };
}

export interface PfPortfolioOwner {
  id: string;
  email: string;
  name: string | null;
}

export interface PfPortfolioDetail {
  id: string;
  slug: string;
  email: string;
  status: string;
  /** Linked Ripple account, or null when unclaimed / not yet linked. */
  owner: PfPortfolioOwner | null;
  formData: unknown;
  briefVersion: number;
  subdomain: string | null;
  customDomain: string | null;
  customDomainVerified: boolean;
  vercelDeploymentUrl: string | null;
  liveUrl: string | null;
  generationError: string | null;
  regenerationCount: number;
  regenLimit: number;
  paidAt: string | null;
  trialStartedAt: string | null;
  trialEndsAt: string | null;
  createdAt: string;
  updatedAt: string;
  jobs: PfJob[];
  assets: { id: string; kind: string; url: string; caption: string | null }[];
}
