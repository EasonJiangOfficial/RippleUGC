import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getServerSession } from "next-auth";

import { authOptions } from "@/lib/auth";
import { mcpIssuer } from "@/lib/mcp/config";
import { hasCommunityLens } from "@/lib/mcp/lenses";
import {
  MCP_AUTH_REQUEST_COOKIE,
  authRequestBoundTo,
  readAuthRequest,
  refusalFor,
  type AuthRequest,
  type ConsentRefusal as ServerRefusal,
} from "@/lib/mcp/authorize";
import { ConsentCard, type ConsentCardProps, type ConsentRefusal } from "@/components/oauth/ConsentCard";

/**
 * Ripple MCP consent page (docs/plans/mcp-connector-spec.md §6.3).
 *
 * /api/mcp-oauth/authorize validated the request, stored it under an opaque id
 * and set the `mcp_ar` cookie in THIS browser. The page re-checks every fact
 * server-side and hands the card plain props; the card never decides.
 */
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Connect an AI app · RippleUGC",
  robots: { index: false, follow: false },
};

const REFUSAL: Record<Exclude<ServerRefusal, "signed_out">, ConsentRefusal> = {
  unavailable: "mode_off",
  impersonating: "impersonating",
  staff: "staff",
  brand_only: "brand_only",
  needs_plan: "plan",
};

/** claude.ai, claude.com, chatgpt.com, grok.com, console.x.ai, or localhost for any loopback redirect. */
function hostChip(redirectUri: string): string {
  const host = new URL(redirectUri).hostname;
  return host === "127.0.0.1" || host === "[::1]" ? "localhost" : host;
}

export default async function ConnectAiPage({ searchParams }: { searchParams: Promise<{ req?: string | string[] }> }) {
  if (!mcpIssuer()) notFound();
  const raw = (await searchParams).req;
  const rid = typeof raw === "string" && /^[A-Za-z0-9_-]{22}$/.test(raw) ? raw : "";

  const session = await getServerSession(authOptions);
  const user = session?.user as { id?: string; name?: string | null; email?: string | null } | undefined;
  if (!user?.id) redirect(`/login?callbackUrl=${encodeURIComponent(`/connect/ai?req=${rid}`)}`);

  const jar = await cookies();
  const pending: AuthRequest | null = rid ? await readAuthRequest(rid) : null;
  const bound = pending !== null && authRequestBoundTo(jar.get(MCP_AUTH_REQUEST_COOKIE)?.value, rid);

  let refusal: ConsentRefusal = null;
  if (!bound) refusal = "expired";
  else {
    const server = await refusalFor({ session, userId: user.id, cookieNames: jar.getAll().map((c) => c.name) });
    if (server === "signed_out") redirect(`/login?callbackUrl=${encodeURIComponent(`/connect/ai?req=${rid}`)}`);
    if (server) refusal = REFUSAL[server];
  }

  const props: ConsentCardProps = {
    clientKind: pending?.clientKind ?? "claude",
    host: pending ? hostChip(pending.redirectUri) : "",
    scopes: (pending?.scopes ?? []).map((s) => s.replace(/^ripple:/, "")),
    userName: user.name ?? "",
    userEmail: user.email ?? "",
    isCommunityLeader: refusal === null ? await hasCommunityLens(user.id) : false,
    rid,
    refusal,
  };

  return (
    <main className="flex min-h-[100dvh] items-center justify-center bg-[var(--background)] px-4 py-10">
      <ConsentCard {...props} />
    </main>
  );
}
