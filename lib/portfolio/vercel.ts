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

export function getBaseDomain(): string {
  return process.env.PORTFOLIO_BASE_DOMAIN ?? "rippleugc.com";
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
