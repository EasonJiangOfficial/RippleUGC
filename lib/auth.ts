import { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import GoogleProvider from "next-auth/providers/google";
import { prisma } from "@/lib/prisma";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import {
  verifyCredentials,
  countLoginAttempt,
  type VerifiedUser,
} from "@/lib/auth/credentials";
import {
  passesTwoFactorGate,
  deviceIdFromHeaders,
} from "@/lib/auth/authorize-gate";
import {
  hasPassedFlag,
  hasLoginCountedMarker,
  consumeLoginCountedState,
} from "@/lib/auth/two-factor-store";

/**
 * Redirect target returned from the `signIn` callback when the Google-linking
 * DB work fails on a (likely transient) error. Returning a string from a
 * NextAuth v4 `signIn` callback redirects the browser there, so the user lands
 * on the login page with a retryable error rather than NextAuth's permanent
 * `AccessDenied` (which a thrown error / `return false` would produce).
 */
export const GOOGLE_SIGNIN_RETRY_REDIRECT =
  "/login?error=oauth_temporarily_unavailable";

/**
 * How long (ms) a token's `role`/`adminRole` snapshot is trusted before the
 * `jwt` callback re-reads it from the DB (audit scenarios P1-8).
 *
 * Note on reach: the `jwt` callback runs when NextAuth re-issues the session
 * cookie — i.e. on `/api/auth/session` calls (which `useSession` triggers on
 * mount + window focus) and on the explicit `update` trigger. It does NOT run
 * inside `middleware.ts`'s `getToken()`, which only decodes the existing
 * cookie. So this re-check accelerates role propagation to ~the next session
 * fetch (typically minutes for any active user), and the shortened 24h
 * `maxAge` is the hard upper bound. It is not a guaranteed 5-min ceiling for a
 * client that never hits a session route.
 */
export const ROLE_REFRESH_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Whether the JWT's cached `role`/`adminRole` snapshot is stale enough that the
 * `jwt` callback should re-read it from the DB. Pure + exported for testing.
 */
export function shouldRefreshRole(
  roleCheckedAt: number | undefined,
  now: number = Date.now(),
): boolean {
  return now - (roleCheckedAt ?? 0) > ROLE_REFRESH_INTERVAL_MS;
}

/** Minimal shape of the request NextAuth hands `authorize` (headers only). */
interface AuthorizeRequest {
  headers?: Record<string, unknown>;
}

/**
 * The Credentials-provider `authorize` logic, extracted + exported so it can be
 * unit-tested directly (NextAuth's CredentialsProvider does not expose the
 * user-supplied authorize on the returned provider object).
 *
 * Two gates, in order:
 *   1. `verifyCredentials` — shared password check (rate limit + email-verified
 *      + bcrypt). Identical to the check /api/auth/2fa/start runs.
 *   2. `passesTwoFactorGate` — the device MUST be trusted (a TrustedDevice row
 *      exists — device-only, regardless of IP) OR carry a fresh "2fa-passed"
 *      flag from /api/auth/2fa/verify. Without this, a caller could skip the
 *      email-code step by invoking signIn("credentials") directly. Scoped to
 *      this provider only — Google OAuth flows through the `signIn` callback and
 *      is never gated.
 *
 * Rate-limit metering (Codex fix): every real login attempt must count against
 * the per-email login limiter EXACTLY once.
 *   - A full 2FA login already spent its slot at /api/auth/2fa/start (which both
 *     counts the slot AND sets a short-lived "login-counted" marker, and — on
 *     the unrecognized path — /api/auth/2fa/verify sets a "2fa-passed" flag).
 *     When EITHER marker is present here we must NOT count again.
 *   - A RECOGNIZED-device login through /2fa/start sets the "login-counted"
 *     marker but NO 2fa-passed flag (it never visits /2fa/verify). Reading only
 *     the passed flag would miss it and double-count; we read BOTH.
 *   - A DIRECT trusted-device login never hits /2fa/start, so neither marker
 *     exists. This `authorize` call IS the password-submission point, so we
 *     consume one slot here. We can't pass the right boolean to verifyCredentials
 *     up front (the markers are keyed by userId, which only the credential lookup
 *     yields), so we PEEK the credentials first (one bcrypt, no slot spent) and
 *     then, when no fresh marker is present, spend exactly one slot via
 *     `countLoginAttempt` — mirroring /2fa/start, which counts every
 *     non-over-limit attempt regardless of password validity. We HONOUR that
 *     count's result: if a close race pushed it over the limit, we deny rather
 *     than fail open.
 *
 * SINGLE-USE skip (Bugbot "Stale flag skips metering"): the flag/marker last
 * ~5 min. If we only READ them, a LATER credentials signIn for the same
 * (userId, deviceId) that bypassed /2fa/start within that window would still
 * see the stale signal and complete WITHOUT spending a slot — a window of
 * uncounted logins. So once a login fully succeeds we CONSUME both
 * (`consumeLoginCountedState`), making the upstream-already-counted skip a
 * one-shot: the next signIn finds no signal and meters normally.
 *   - We peek (not consume) for the count decision and consume only at the END,
 *     AFTER the device gate runs, because the gate (`passesTwoFactorGate`) also
 *     consults the still-present 2fa-passed flag to admit a freshly-verified
 *     new device before its TrustedDevice row is visible. Consuming earlier
 *     would yank that flag out from under the gate and deny a legitimate
 *     new-device login. Consuming after a successful gate keeps the count
 *     coverage (count stays before the gate, so an untrusted valid-password
 *     submission still meters) while closing the stale-skip window.
 *   - An invalid login never reaches the consume (we bail on !result.ok before
 *     it), so a wrong password can't burn the flag.
 *
 * Returns the session user on success, or null (NextAuth renders a generic
 * "invalid" error and re-shows the login page) on any failure.
 */
export async function authorizeCredentials(
  credentials: Record<"email" | "password", string> | undefined,
  req: AuthorizeRequest | undefined,
): Promise<VerifiedUser | null> {
  // Peek the credentials: runs the bcrypt compare ONCE and still honours an
  // already-tripped limit, but does not record a slot yet. The metering
  // decision below depends on the resolved userId, so we can't decide before
  // this call.
  const result = await verifyCredentials(
    credentials?.email,
    credentials?.password,
    { countTowardRateLimit: false },
  );

  // Already over the limit (the peek tripped) → deny without recording more.
  if (!result.ok && result.reason === "rate_limited") return null;

  // A fresh marker means /2fa/start already counted this login. Either marker
  // suffices: the "2fa-passed" flag (set by /2fa/verify on the unrecognized
  // path) OR the "login-counted" marker (set by /2fa/start on BOTH paths,
  // including the recognized one that never sets a passed flag). Both only exist
  // for a resolved user + a valid device cookie; an invalid/unverified attempt
  // can't legitimately carry one. We only PEEK here — the single-use CONSUME
  // happens at the very end, after the device gate (which also reads the passed
  // flag) has run on a fully-successful login.
  //
  // deviceId comes from the SAME source /2fa/start uses to key the marker: the
  // signed `rc_device` cookie (deviceIdFromHeaders → verifyDeviceToken, the same
  // verify /2fa/start runs). So a normal recognized-device flow — where the
  // browser carries the cookie /2fa/start set — finds the marker and skips the
  // second count. Bugbot finding #2 (cookie-missing double-count): if the signIn
  // request genuinely lacks a valid cookie, deviceIdFromHeaders returns null and
  // we CANNOT prove this flow was counted. We deliberately fall through to
  // COUNT (safe over-count) rather than skip — skipping on an unprovable flow
  // would open an UNMETERED password-guessing path (call authorize directly with
  // no cookie). An over-count only costs the legit user a fraction of their
  // generous per-email budget on an edge case; an under-count is a security gap.
  const rawDeviceId = await deviceIdFromHeaders(req?.headers);
  const funnelAlreadyCounted =
    result.ok && rawDeviceId
      ? (await hasPassedFlag(result.user.id, rawDeviceId)) ||
        (await hasLoginCountedMarker(result.user.id, rawDeviceId))
      : false;

  // No marker → this is the metering point for this login. Spend exactly one
  // slot. The earlier peek confirmed we were under the limit, but a concurrent
  // login on the same email could have crossed it in between; honour this
  // count's result and DENY when it reports over-limit (fail-closed, no race
  // window to fail open).
  if (!funnelAlreadyCounted) {
    if (!(await countLoginAttempt(credentials?.email))) return null;
  }

  if (!result.ok) return null;

  const passed = await passesTwoFactorGate(result.user.id, req?.headers);
  if (!passed) return null;

  // Login fully succeeded. Make the "already counted upstream" skip SINGLE-USE:
  // consume the 2fa-passed flag AND the login-counted marker now (Bugbot "Stale
  // flag skips metering"). They otherwise linger for their ~5-min TTL, so a
  // LATER credentials signIn for the same (userId, deviceId) that bypassed
  // /2fa/start would reuse the stale signal and skip metering. Consuming here —
  // AFTER the gate, which itself reads the passed flag to admit a freshly-
  // verified new device — closes that uncounted window without breaking the
  // gate. (deviceId is required to key the flags; a login without one carries
  // no flag to consume anyway.)
  if (rawDeviceId) {
    await consumeLoginCountedState(result.user.id, rawDeviceId);
  }

  return result.user;
}

export const authOptions: NextAuthOptions = {
  // No adapter — we handle Google OAuth user creation/linking manually in signIn callback
  // to support merging with existing email+password accounts
  //
  // maxAge 24h (was 7d): the hard upper bound on how long a stale role/
  // adminRole snapshot in a JWT can survive (audit scenarios P1-8). NextAuth
  // rolls the expiry forward on activity (default updateAge 24h), so an active
  // user is never logged out mid-use — only ~24h of total inactivity forces a
  // re-login. The 5-min DB role re-check in the `jwt` callback accelerates
  // propagation well below 24h for any active session; see
  // ROLE_REFRESH_INTERVAL_MS for the precise reach.
  session: { strategy: "jwt", maxAge: 24 * 60 * 60 },
  pages: {
    signIn: "/login",
  },
  providers: [
    // ── Google OAuth ─────────────────────────────────────────────────────────
    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
      // Ensure we always get a refresh token
      authorization: {
        params: { prompt: "consent", access_type: "offline", response_type: "code" },
      },
    }),

    // ── Email + Password ─────────────────────────────────────────────────────
    CredentialsProvider({
      name: "credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      // Delegates to the exported `authorizeCredentials` (verifyCredentials +
      // the 2FA device gate). Kept as a thin wrapper so the gate logic is
      // unit-testable directly — NextAuth does not expose this inner authorize
      // on the constructed provider object.
      authorize(credentials, req) {
        return authorizeCredentials(credentials, req);
      },
    }),
  ],
  callbacks: {
    async signIn({ user, account, profile }) {
      // Google OAuth: merge with existing email account or create new.
      // The DB work below runs unguarded out of the box; a transient DB error
      // would propagate and NextAuth would treat it as access-denied, hard-
      // failing a login with otherwise-valid Google credentials. Wrap it so a
      // blip surfaces a RETRYABLE redirect (not a permanent deny) and records
      // an alert for observability.
      if (account?.provider === "google" && profile?.email) {
       try {
        const existingUser = await prisma.user.findUnique({
          where: { email: profile.email },
          include: { accounts: true },
        });

        if (existingUser) {
          // Check if Google account is already linked
          const hasGoogleAccount = existingUser.accounts.some(
            (a) => a.provider === "google"
          );

          if (!hasGoogleAccount) {
            // Link Google account to existing user
            await prisma.account.create({
              data: {
                userId: existingUser.id,
                type: account.type,
                provider: account.provider,
                providerAccountId: account.providerAccountId,
                refresh_token: account.refresh_token,
                access_token: account.access_token,
                expires_at: account.expires_at,
                token_type: account.token_type,
                scope: account.scope,
                id_token: account.id_token,
                session_state: account.session_state as string | null,
              },
            });
          }

          // Update user info from Google if missing
          await prisma.user.update({
            where: { id: existingUser.id },
            data: {
              emailVerified: true,
              ...((!existingUser.name && profile.name) ? { name: profile.name } : {}),
              ...((!existingUser.image && (profile as { picture?: string }).picture) ? { image: (profile as { picture?: string }).picture } : {}),
            },
          });

          // Override the user.id so JWT callback uses the existing user
          user.id = existingUser.id;
          (user as { role?: string }).role = existingUser.role;
          (user as { adminRole?: string }).adminRole = existingUser.adminRole;
          (user as { onboardingCompleted?: boolean }).onboardingCompleted = existingUser.onboardingCompleted;
          return true;
        }

        // No existing user — create new one with MAX trial
        const newUser = await prisma.user.create({
          data: {
            email: profile.email,
            name: profile.name ?? null,
            image: (profile as { picture?: string }).picture ?? null,
            emailVerified: true,
            plan: "MAX",
            trialEndsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          },
        });

        await prisma.account.create({
          data: {
            userId: newUser.id,
            type: account.type,
            provider: account.provider,
            providerAccountId: account.providerAccountId,
            refresh_token: account.refresh_token,
            access_token: account.access_token,
            expires_at: account.expires_at,
            token_type: account.token_type,
            scope: account.scope,
            id_token: account.id_token,
            session_state: account.session_state as string | null,
          },
        });

        user.id = newUser.id;
        user.email = newUser.email;
        user.name = newUser.name;
        (user as { role?: string }).role = newUser.role;
        (user as { adminRole?: string }).adminRole = newUser.adminRole;
        (user as { onboardingCompleted?: boolean }).onboardingCompleted = newUser.onboardingCompleted;
        return true;
       } catch (err) {
        // Transient DB failure during Google linking/creation. Don't hard-deny
        // a valid Google login — record an alert and redirect to login with a
        // retryable error so the user can try again. recordAlert never throws.
        await recordAlert({
          severity: "ERROR",
          source: ALERT_SOURCES.INTERNAL_ALERTS,
          code: ALERT_CODES.ROUTE_UNHANDLED_ERROR,
          message: "Google signIn DB op failed",
          error: err,
          context: { provider: "google", email: profile.email },
        });
        return GOOGLE_SIGNIN_RETRY_REDIRECT;
      }
      }

      return true;
    },
    async jwt({ token, user, account, trigger, session: updateData }) {
      if (user) {
        token.id = user.id;
        token.name = user.name;
        token.picture = (user as { image?: string | null }).image ?? null;
        token.role = (user as { role?: string }).role ?? "CREATOR";
        token.adminRole = (user as { adminRole?: string }).adminRole ?? "USER";
        token.onboardingCompleted = (user as { onboardingCompleted?: boolean }).onboardingCompleted ?? false;
        token.orgType = (user as { orgType?: string }).orgType ?? "BRAND";
        token.roleCheckedAt = Date.now();
      }
      if (account && user) token.id = user.id;

      // ── Periodic role re-check (audit scenarios P1-8) ──────────────────────
      // `role`/`adminRole` gate privileged routes in middleware.ts. They are
      // baked into the JWT at sign-in, so without this an admin demotion or a
      // CREATOR↔BRAND change wouldn't take effect until the token expired. Re-
      // read them from the DB once the snapshot is older than the refresh
      // interval. Runs only between full refreshes (not on the `update`
      // trigger, which already does a full re-read below).
      if (!user && trigger !== "update" && token.id) {
        if (shouldRefreshRole(token.roleCheckedAt as number | undefined)) {
          try {
            const fresh = await prisma.user.findUnique({
              where: { id: token.id as string },
              select: { role: true, adminRole: true, orgType: true },
            });
            if (fresh) {
              token.role = fresh.role;
              token.adminRole = fresh.adminRole ?? "USER";
              token.orgType = fresh.orgType;
            } else {
              // The user no longer exists (deleted as part of access
              // revocation). The JWT can't be force-invalidated here, but we
              // can strip every privilege so a deleted admin's lingering
              // token can't reach admin tooling (audit codex review).
              token.role = "CREATOR";
              token.adminRole = "USER";
            }
          } catch (err) {
            // A transient DB error must not invalidate the session — keep the
            // existing snapshot and retry on the next access.
            console.error("[auth] role re-check failed:", err);
          }
          // Bump regardless so a DB blip doesn't hot-loop the query.
          token.roleCheckedAt = Date.now();
        }
      }
      // Handle session update (e.g. name change from settings page)
      if (trigger === "update" && updateData?.name) {
        token.name = updateData.name;
      }
      if (trigger === "update") {
        const refreshId = token.id as string;
        const dbUser = await prisma.user.findUnique({
          where: { id: refreshId },
          select: { image: true, role: true, adminRole: true, onboardingCompleted: true, brandName: true, orgType: true },
        });
        if (dbUser) {
          token.picture = dbUser.image;
          token.role = dbUser.role;
          token.adminRole = dbUser.adminRole ?? "USER";
          token.onboardingCompleted = dbUser.onboardingCompleted;
          token.orgType = dbUser.orgType;
          token.roleCheckedAt = Date.now();

          if (dbUser.role === "BRAND") {
            token.teamMemberships = [
              { brandId: refreshId, role: "OWNER", brandName: dbUser.brandName ?? null },
            ];
          } else {
            const memberships = await prisma.brandTeamMember.findMany({
              where: { userId: refreshId },
              include: { brand: { select: { id: true, brandName: true } } },
            });
            token.teamMemberships =
              memberships.length > 0
                ? memberships.map((m) => ({
                    brandId: m.brandId,
                    role: m.role,
                    brandName: m.brand.brandName ?? null,
                  }))
                : undefined;
          }
        }
      }
      // Load team memberships on initial sign-in
      if (user) {
        const userRole = (user as { role?: string }).role;
        if (userRole === "BRAND") {
          const brandUser = await prisma.user.findUnique({
            where: { id: user.id },
            select: { brandName: true, orgType: true },
          });
          token.orgType = brandUser?.orgType ?? "BRAND";
          token.teamMemberships = [
            { brandId: user.id, role: "OWNER", brandName: brandUser?.brandName ?? null },
          ];
        } else {
          const memberships = await prisma.brandTeamMember.findMany({
            where: { userId: user.id },
            include: { brand: { select: { id: true, brandName: true } } },
          });
          if (memberships.length > 0) {
            token.teamMemberships = memberships.map((m) => ({
              brandId: m.brandId,
              role: m.role,
              brandName: m.brand.brandName ?? null,
            }));
          }
        }
      }
      return token;
    },
    async session({ session, token }) {
      if (token && session.user) {
        const u = session.user as {
          id?: string;
          role?: string;
          adminRole?: string;
          orgType?: string;
          onboardingCompleted?: boolean;
          teamMemberships?: { brandId: string; role: string; brandName: string | null }[];
        };
        u.id = token.id as string;
        u.role = (token.role as string) ?? "CREATOR";
        u.adminRole = (token.adminRole as string) ?? "USER";
        u.orgType = (token.orgType as string) ?? "BRAND";
        u.onboardingCompleted = (token.onboardingCompleted as boolean) ?? false;
        if (token.name) session.user.name = token.name as string;
        session.user.image = (token.picture as string | null) ?? null;
        if (token.teamMemberships) {
          u.teamMemberships = token.teamMemberships as {
            brandId: string;
            role: string;
            brandName: string | null;
          }[];
        }
      }
      return session;
    },
  },
};
