/**
 * Thin wrapper over the Vercel REST API for the Portfolio Maker.
 *
 * Each portfolio gets its own Vercel project so it can have its own domain
 * and be hard-deleted independently. Static `dist/` output is uploaded via the
 * Vercel deployments API (file-hash upload). Subdomains are added as project
 * domains under the wildcard `*.rippleugc.com` zone — instant, auto-SSL.
 *
 * Every call is gated on `VERCEL_TOKEN`; missing env throws a descriptive
 * runtime error (never at import time) so the build stays green without it.
 *
 * Required env:
 *  - VERCEL_TOKEN           — API token with project + domain scope
 *  - VERCEL_TEAM_ID         — team id (optional for personal accounts)
 *  - PORTFOLIO_BASE_DOMAIN  — e.g. "rippleugc.com"
 */
import { createHash } from "crypto";

const VERCEL_API = "https://api.vercel.com";

function getToken(): string {
  const token = process.env.VERCEL_TOKEN;
  if (!token) {
    throw new Error(
      "VERCEL_TOKEN is not configured — portfolio deployment is disabled",
    );
  }
  return token;
}

function teamQuery(): string {
  const team = process.env.VERCEL_TEAM_ID;
  return team ? `?teamId=${encodeURIComponent(team)}` : "";
}

/**
 * Last two DNS labels — a good-enough registrable-domain ("eTLD+1") proxy.
 * ponytail: naive last-two-labels; wrong for multi-part public suffixes
 * (.co.uk, .com.au). Swap in the PSL only if we ever host on one.
 */
function eTldPlusOne(host: string): string {
  return host.toLowerCase().replace(/\.$/, "").split(".").slice(-2).join(".");
}

/**
 * The registrable domain creator portfolios are published under.
 *
 * SAFETY INVARIANT: it must NOT be the app's own registrable domain.
 *
 * Google Safe Browsing reputation is scored per SITE, not per host. Portfolios
 * are anonymous, unreviewed, creator-authored pages with arbitrary outbound
 * links (`app/api/portfolio/submit/route.ts` is public/no-auth, and the worker
 * publishes straight to a live host with no human step). While they sat on
 * `<slug>.rippleugc.com`, one spammy page poisoned the whole registrable
 * domain and put a red interstitial on the sign-in surface. A review clears
 * it, the next bad page re-flags it — which is exactly the recurrence the
 * owner reported. Separate domains mean a bad portfolio can only burn the
 * portfolio domain.
 *
 * There is deliberately NO fallback: an unset (or same-domain) value throws at
 * submit and at deploy rather than silently re-sharing the app's reputation.
 */
export function getBaseDomain(): string {
  const base = process.env.PORTFOLIO_BASE_DOMAIN?.trim();
  if (!base) {
    throw new Error(
      "PORTFOLIO_BASE_DOMAIN is required and must be a domain SEPARATE from the app domain. " +
        "Creator portfolios are unreviewed user content; hosting them under the app's registrable " +
        "domain lets one bad page flag the whole site in Google Safe Browsing.",
    );
  }
  let appHost = "";
  try {
    appHost = new URL(process.env.NEXTAUTH_URL ?? "").hostname;
  } catch {
    appHost = "";
  }
  if (appHost && eTldPlusOne(base) === eTldPlusOne(appHost)) {
    throw new Error(
      `PORTFOLIO_BASE_DOMAIN ("${base}") shares a registrable domain with the app ` +
        `("${appHost}"). Publish creator portfolios on a separate domain so their content ` +
        "cannot affect the app's Safe Browsing reputation.",
    );
  }
  return base;
}

/** Build the full subdomain host for a slug. */
export function subdomainFor(slug: string): string {
  return `${slug}.${getBaseDomain()}`;
}

async function vercelFetch<T>(
  path: string,
  init: Omit<RequestInit, "body"> & {
    body?: string;
    /** Raw bytes for file uploads (sent as application/octet-stream). */
    rawBody?: Buffer;
  },
): Promise<T> {
  const sep = path.includes("?") ? "&" : "?";
  const team = process.env.VERCEL_TEAM_ID;
  const url = `${VERCEL_API}${path}${team ? `${sep}teamId=${encodeURIComponent(team)}` : ""}`;
  const { rawBody, body, ...rest } = init;
  const res = await fetch(url, {
    ...rest,
    // A Buffer is a Uint8Array — a valid BodyInit; cast for the DOM lib types.
    body: rawBody
      ? (new Uint8Array(rawBody) as unknown as BodyInit)
      : body,
    headers: {
      Authorization: `Bearer ${getToken()}`,
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `Vercel API ${init.method ?? "GET"} ${path} failed: ${res.status} ${text}`,
    );
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

// ─── Projects ────────────────────────────────────────────────────────────────

export interface VercelProject {
  id: string;
  name: string;
}

/** Create a new (empty) Vercel project for a portfolio. */
export async function createPortfolioProject(
  slug: string,
): Promise<VercelProject> {
  return vercelFetch<VercelProject>("/v11/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: `pf-${slug}`,
      framework: null, // pre-built static output
    }),
  });
}

/** Permanently delete a project (and all its deployments). */
export async function deleteProject(projectId: string): Promise<void> {
  await vercelFetch<void>(`/v9/projects/${encodeURIComponent(projectId)}`, {
    method: "DELETE",
  });
}

// ─── Static deployment ───────────────────────────────────────────────────────

export interface StaticFile {
  /** Path relative to the deployment root, e.g. "index.html". */
  file: string;
  data: Buffer;
}

interface DeploymentResult {
  id: string;
  url: string;
  readyState?: string;
}

/**
 * Deploy a directory of pre-built static files to a project.
 *
 * Two-step: upload each file by its sha1 to `/v2/files`, then create a
 * deployment referencing those hashes. The site is built with `target:
 * "production"` so the project's production domain points at it.
 */
export async function deployStaticSite(params: {
  projectName: string;
  files: StaticFile[];
}): Promise<DeploymentResult> {
  const { projectName, files } = params;

  // 1. Upload every file, keyed by sha1.
  const fileManifest = await Promise.all(
    files.map(async (f) => {
      const sha = createHash("sha1").update(f.data).digest("hex");
      await vercelFetch<unknown>("/v2/files", {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "x-vercel-digest": sha,
        },
        rawBody: f.data,
      });
      return { file: f.file, sha, size: f.data.length };
    }),
  );

  // 2. Create the deployment.
  return vercelFetch<DeploymentResult>("/v13/deployments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: projectName,
      project: projectName,
      target: "production",
      files: fileManifest,
      projectSettings: { framework: null },
    }),
  });
}

// ─── Domains ─────────────────────────────────────────────────────────────────

export interface DomainVerification {
  domain: string;
  verified: boolean;
  /** DNS records the creator must add for a custom domain. */
  verification: { type: string; domain: string; value: string }[];
}

/** Attach `{slug}.rippleugc.com` (or any host) to a project. */
export async function addProjectDomain(
  projectId: string,
  host: string,
): Promise<DomainVerification> {
  const res = await vercelFetch<{
    name: string;
    verified: boolean;
    verification?: { type: string; domain: string; value: string }[];
  }>(`/v10/projects/${encodeURIComponent(projectId)}/domains`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: host }),
  });
  return {
    domain: res.name,
    verified: res.verified,
    verification: res.verification ?? [],
  };
}

/** Remove a domain from a project (used when a trial is taken down). */
export async function removeProjectDomain(
  projectId: string,
  host: string,
): Promise<void> {
  await vercelFetch<void>(
    `/v9/projects/${encodeURIComponent(projectId)}/domains/${encodeURIComponent(host)}`,
    { method: "DELETE" },
  );
}

/** Attach a creator-owned custom domain (PAID only). */
export function addCustomDomain(
  projectId: string,
  host: string,
): Promise<DomainVerification> {
  return addProjectDomain(projectId, host);
}

/** Re-query verification state + required DNS records for a domain. */
export async function getDomainVerification(
  projectId: string,
  host: string,
): Promise<DomainVerification> {
  const res = await vercelFetch<{
    name: string;
    verified: boolean;
    verification?: { type: string; domain: string; value: string }[];
  }>(
    `/v9/projects/${encodeURIComponent(projectId)}/domains/${encodeURIComponent(host)}`,
    { method: "GET" },
  );
  return {
    domain: res.name,
    verified: res.verified,
    verification: res.verification ?? [],
  };
}

/** Whether deployment is configured in this environment. */
export function isVercelConfigured(): boolean {
  return Boolean(process.env.VERCEL_TOKEN);
}

// Exported for tests / callers that need the raw team query fragment.
export { teamQuery };
