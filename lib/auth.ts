import { newCreatorTrialOfferData } from "@/lib/plan/creator-trial-offer-date";
import { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import GoogleProvider from "next-auth/providers/google";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { verifyCredentials, type VerifiedUser } from "@/lib/auth/credentials";
import { passesTwoFactorGate } from "@/lib/auth/authorize-gate";
import { isTokenRevoked } from "@/lib/auth/session-revocation";
import { normaliseEmail } from "@/lib/email/outbox";
// Grants are SANITISED at every hop (lib/admin/surfaces.ts). The token field
// keeps its name `adminCapabilities` so no session shape changes and nobody is
// forced to re-log-in; legacy capability strings on the row are expanded here.
// The token is a HINT for edge middleware, never the authority — every route
// re-reads the row.
import { sanitizeGrants } from "@/lib/admin/surfaces";
import { isFullAdmin, isShutDown, isShutOut, SHUTDOWN_PAGE_PATH } from "@/lib/shutdown";

/**
 * Redirect target returned from the `signIn` callback when the Google-linking
 * DB work fails on a (likely transient) error. Returning a string from a
 * NextAuth v4 `signIn` callback redirects the browser there, so the user lands
 * on a page explaining the retryable error rather than NextAuth's permanent
 * `AccessDenied` (which a thrown error / `return false` would produce).
 *
 * Target is /auth/notice, NOT /login (Google Safe Browsing "deceptive site").
 * This redirect fires FROM `/api/auth/callback/google?code=…&state=…&scope=…`,
 * so landing it on a page with email + password fields produced exactly the
 * credential-harvesting shape the classifier flags. /auth/notice has no form;
 * it explains the failure and links to sign-in.
 */
export const GOOGLE_SIGNIN_RETRY_REDIRECT =
  "/auth/notice?reason=oauth_temporarily_unavailable";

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

/**
 * The User fields the periodic role re-check copies onto the token. Selected
 * together with `sessionsValidFrom` in the jwt callback's one per-request read
 * when the snapshot is due (see `jwt` below).
 */
const ROLE_SNAPSHOT_SELECT = {
  role: true,
  adminRole: true,
  adminCapabilities: true,
  orgType: true,
  brandName: true,
  isCoachingAccount: true,
  showNotificationBell: true,
  isCreatorEnabled: true,
} as const;
type RoleSnapshot = Prisma.UserGetPayload<{ select: typeof ROLE_SNAPSHOT_SELECT }>;

/** Minimal shape of the request NextAuth hands `authorize` (headers only). */
interface AuthorizeRequest {
  headers?: Record<string, unknown>;
}

/** Team-membership claim carried on the JWT/session for workspace routing. */
export interface TeamMembershipClaim {
  brandId: string;
  role: string;
  brandName: string | null;
  orgType: string;
}

/**
 * Fresh team-membership claims for a non-BRAND user's JWT, read from the DB.
 *
 * Returns `undefined` (not `[]`) when the user has no BrandTeamMember rows so
 * that EVERY assignment site clears stale claims — a returning coach who was
 * removed from all teams must not keep workspace nav/access in a re-issued
 * token (Bugbot: the sign-in path previously assigned only when rows existed,
 * leaving `token.teamMemberships` stale). Deterministically ordered (oldest
 * membership first) so no consumer ever depends on arbitrary row order.
 *
 * Exported for unit tests; used by every JWT-callback path that (re)builds
 * membership claims (sign-in, periodic role re-check, `update` trigger).
 */
export async function loadTeamMembershipClaims(
  userId: string,
): Promise<TeamMembershipClaim[] | undefined> {
  const memberships = await prisma.brandTeamMember.findMany({
    where: { userId },
    include: { brand: { select: { brandName: true, orgType: true } } },
    orderBy: [{ invitedAt: "asc" }, { id: "asc" }],
  });
  if (memberships.length === 0) return undefined;
  return memberships.map((m) => ({
    brandId: m.brandId,
    role: m.role,
    brandName: m.brand.brandName ?? null,
    orgType: m.brand.orgType,
  }));
}

/**
 * The Credentials-provider `authorize` logic, extracted + exported so it can be
 * unit-tested directly (NextAuth's CredentialsProvider does not expose the
 * user-supplied authorize on the returned provider object).
 *
 * Two gates, in order:
 *   1. `verifyCredentials` — shared password check (rate limit + email-verified
 *      + bcrypt). Identical to the check /api/auth/2fa/start runs.
 *   2. `passesTwoFactorGate` — the device MUST be trusted (a TrustedDevice
 *      row, any IP) OR carry a fresh "2fa-passed" flag from /api/auth/2fa/verify.
 *      Without this, a caller could skip the email-code step by invoking
 *      signIn("credentials") directly. Scoped to this provider only — Google
 *      OAuth flows through the `signIn` callback and is never gated.
 *
 * Returns the session user on success, or null (NextAuth renders a generic
 * "invalid" error and re-shows the login page) on any failure.
 */
export async function authorizeCredentials(
  credentials: Record<"email" | "password", string> | undefined,
  req: AuthorizeRequest | undefined,
): Promise<VerifiedUser | null> {
  const result = await verifyCredentials(
    credentials?.email,
    credentials?.password,
    // countTowardRateLimit:false — this signIn re-checks the SAME password the
    // user already submitted at /2fa/start (which counted it). The credential
    // login funnels start → (verify) → authorize for ONE attempt; counting here
    // too would burn a third slot of the ~10/15-min per-email budget per login.
    // A limit already tripped by start still blocks this call (peek), so brute
    // force stays metered at the oracle (start) without triple-counting.
    { countTowardRateLimit: false },
  );
  if (!result.ok) return null;

  // Shutdown mode (lib/shutdown.ts): only full admins may sign in. Before the
  // 2FA gate, so a refused account never touches the device/Redis state.
  if (await isShutOut(result.user.adminRole)) return null;

  const passed = await passesTwoFactorGate(result.user.id, req?.headers);
  if (!passed) return null;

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
        // Canonicalize BEFORE the lookup/create — register + credentials
        // login already store/match the lowercased form (plain `String
        // @unique`, not citext), so a mixed-case Google profile email
        // (`Foo@Bar.COM`) would otherwise miss an existing row entirely and
        // spin up a second, disconnected User for the same real address.
        const googleEmail = normaliseEmail(profile.email);
        const existingUser = await prisma.user.findUnique({
          where: { email: googleEmail },
          include: { accounts: true },
        });

        // Shutdown mode: refuse before any link/create write. The string is a
        // redirect target, so the visitor lands on the shutdown page instead of
        // NextAuth's generic AccessDenied.
        if (await isShutOut(existingUser?.adminRole)) return SHUTDOWN_PAGE_PATH;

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
          (user as { adminCapabilities?: string[] }).adminCapabilities =
            existingUser.adminCapabilities ?? [];
          (user as { onboardingCompleted?: boolean }).onboardingCompleted = existingUser.onboardingCompleted;
          return true;
        }

        // New creators choose their trial before any MAX clock or credits start.
        const newUser = await prisma.user.create({
          data: {
            email: googleEmail,
            name: profile.name ?? null,
            image: (profile as { picture?: string }).picture ?? null,
            emailVerified: true,
            plan: "FREE",
            trialEndsAt: null,
            ...newCreatorTrialOfferData(),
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
        (user as { adminCapabilities?: string[] }).adminCapabilities =
          newUser.adminCapabilities ?? [];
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

      // Every other provider (credentials today). `authorizeCredentials`
      // already refused a non-admin; this keeps a future provider covered.
      if (await isShutOut((user as { adminRole?: string }).adminRole)) return false;

      return true;
    },
    async jwt({ token, user, account, trigger, session: updateData }) {
      if (user) {
        token.id = user.id;
        token.name = user.name;
        token.picture = (user as { image?: string | null }).image ?? null;
        token.role = (user as { role?: string }).role ?? "CREATOR";
        token.adminRole = (user as { adminRole?: string }).adminRole ?? "USER";
        // Scoped admin privileges — carried so middleware.ts (edge, no Prisma)
        // can let a partner account reach /admin at all. NOT the authority:
        // every capability-gated route re-reads the row (lib/admin-auth.ts).
        token.adminCapabilities = sanitizeGrants(
          (user as { adminCapabilities?: unknown }).adminCapabilities,
        );
        token.onboardingCompleted = (user as { onboardingCompleted?: boolean }).onboardingCompleted ?? false;
        token.orgType = (user as { orgType?: string }).orgType ?? "BRAND";
        token.roleCheckedAt = Date.now();
        // When credentials were actually presented (#121). Written ONCE, at
        // sign-in, and never refreshed — unlike `iat`, which NextAuth rolls
        // forward on every session fetch. The password-reset revocation check
        // below compares this against User.sessionsValidFrom.
        token.authAt = Date.now();
        // A fresh sign-in is by definition post-revocation; clear any flag a
        // recycled token object might carry.
        token.revoked = undefined;
        token.shutDown = undefined;
      }
      if (account && user) token.id = user.id;

      // ── Password-reset session revocation (#121) ──────────────────────────
      // Runs on EVERY validation of an existing token, NOT on the 5-minute
      // role-refresh cadence below: a reset must kick the attacker out
      // immediately, not "within ~5 minutes". `getServerSession` invokes this
      // callback on every server request, so a revoked token stops working
      // app-wide (see the `session` callback for how it becomes a 401).
      //
      // Costs one primary-key read per session validation. That is the price
      // of real revocation in a stateless-JWT app; the alternative is a window
      // during which a reset provably does nothing.
      //
      // ── Periodic role re-check (audit scenarios P1-8) ──────────────────────
      // `role`/`adminRole` gate privileged routes in middleware.ts. They are
      // baked into the JWT at sign-in, so without this an admin demotion or a
      // CREATOR↔BRAND change wouldn't take effect until the token expired. Re-
      // read them from the DB once the snapshot is older than the refresh
      // interval. Runs only between full refreshes (not on the `update`
      // trigger, which already does a full re-read below).
      //
      // ONE read serves both. When the role snapshot is due, the revocation
      // read also selects the role fields, so a stale cookie costs one read of
      // the User row, not two (2026-11-16 data-architecture audit, R7). The
      // revocation check still runs first, on every call, from that same row.
      const roleDue =
        !user &&
        trigger !== "update" &&
        !!token.id &&
        shouldRefreshRole(token.roleCheckedAt as number | undefined);
      let fresh: RoleSnapshot | null = null;
      let userRowRead = false;
      if (!user && token.id) {
        // Shutdown mode (lib/shutdown.ts): the same per-request read also
        // carries adminRole, so an existing non-admin cookie stops yielding a
        // session at once. Cached flag; no extra query while Ripple runs.
        // Never throws, so it sits outside the try for the catch to use.
        const shutDown = await isShutDown();
        try {
          const where = { id: token.id as string };
          let validFrom: Date | null | undefined;
          let adminRole: string | null | undefined;
          if (roleDue) {
            const row = await prisma.user.findUnique({
              where,
              select: { sessionsValidFrom: true, ...ROLE_SNAPSHOT_SELECT },
            });
            validFrom = row?.sessionsValidFrom;
            adminRole = row?.adminRole;
            fresh = row;
          } else {
            const row = await prisma.user.findUnique({
              where,
              select: shutDown
                ? { sessionsValidFrom: true, adminRole: true }
                : { sessionsValidFrom: true },
            });
            validFrom = row?.sessionsValidFrom;
            adminRole = (row as { adminRole?: string | null } | null)?.adminRole;
          }
          if (isTokenRevoked(token.authAt, validFrom)) {
            token.revoked = true;
            return token;
          }
          token.revoked = undefined;
          if (shutDown && !isFullAdmin(adminRole)) {
            token.shutDown = true;
            return token;
          }
          token.shutDown = undefined;
          userRowRead = true;
        } catch (err) {
          console.error("[auth] session revocation check failed:", err);
          // The combined read can fail on a role column alone (e.g. an enum
          // value the deployed Prisma client cannot decode). That failure
          // repeats on every request, because roleCheckedAt is not bumped, so
          // without this fallback revocation would never run again. Retry the
          // narrow read; it applies no role fields and bumps no stamp.
          if (roleDue) {
            try {
              const row = await prisma.user.findUnique({
                where: { id: token.id as string },
                select: { sessionsValidFrom: true },
              });
              if (isTokenRevoked(token.authAt, row?.sessionsValidFrom)) {
                token.revoked = true;
                return token;
              }
              token.revoked = undefined;
            } catch (narrowErr) {
              // Fail OPEN, matching the role re-check below: a transient DB
              // blip must not log the entire user base out. The window is
              // bounded by the next successful read.
              console.error(
                "[auth] session revocation check failed:",
                narrowErr,
              );
            }
          }
          // Shutdown mode with the row unreadable: fall back to the token's
          // role hint instead of failing open for a non-admin.
          if (shutDown && !isFullAdmin(token.adminRole)) {
            token.shutDown = true;
            return token;
          }
        }
      }

      // A failed read leaves the snapshot as it is and does NOT bump
      // roleCheckedAt: the re-check then rides the very next request's
      // revocation read, which runs anyway, so retrying costs no extra query.
      if (roleDue && userRowRead) {
        try {
          if (fresh) {
            token.role = fresh.role;
            token.adminRole = fresh.adminRole ?? "USER";
            token.adminCapabilities = sanitizeGrants(
              fresh.adminCapabilities,
            );
            token.orgType = fresh.orgType;
            token.isCoachingAccount = fresh.isCoachingAccount;
            // Dual-account creator opt-in — refreshed on the SAME cadence as
            // role so flipping the flag in Settings reaches middleware within
            // ~5 min without a re-login (the immediate path is the `update`
            // trigger below, fired by the enable/disable route). Undefined
            // reads as false (locked) everywhere.
            token.isCreatorEnabled = fresh.isCreatorEnabled ?? false;
            // showNotificationBell only ever means "this org's OWN owner
            // session" — mirrors orgType's own team-member limitation (a
            // team member's token reflects THEIR row, not the org they
            // manage). ALWAYS assign (even to undefined) so a role flip
            // clears a stale claim, same principle as teamMemberships.
            token.showNotificationBell =
              fresh.role === "BRAND"
                ? (fresh.showNotificationBell ?? true)
                : undefined;
            // Refresh team memberships alongside the role snapshot so an
            // EXISTING creator who was just added to a brand/community team
            // (coaching status alongside their creator account) can reach
            // the org workspace within ~5 min instead of only after a full
            // re-login. BRAND-role orgs are always their own OWNER seat.
            if (fresh.role === "BRAND") {
              token.teamMemberships = [
                {
                  brandId: token.id as string,
                  role: "OWNER",
                  brandName: fresh.brandName ?? null,
                  orgType: fresh.orgType,
                },
              ];
            } else {
              token.teamMemberships = await loadTeamMembershipClaims(
                token.id as string,
              );
            }
          } else {
            // The user no longer exists (deleted as part of access
            // revocation). The JWT can't be force-invalidated here, but we
            // can strip every privilege so a deleted admin's lingering
            // token can't reach admin tooling (audit codex review) — and
            // every COACHING claim, or a deleted coach's token keeps
            // org-workspace routing/layout access until the cookie expires
            // (Bugbot). API guards re-check the DB regardless; this closes
            // the client-side window.
            token.role = "CREATOR";
            token.adminRole = "USER";
            token.adminCapabilities = [];
            token.isCoachingAccount = false;
            token.teamMemberships = undefined;
            // Strip the creator opt-in too so a deleted row's lingering token
            // can't keep an unlocked surface (mirrors the role/admin strip).
            token.isCreatorEnabled = false;
          }
        } catch (err) {
          // A transient DB error (the membership read) must not invalidate
          // the session — keep the existing snapshot.
          console.error("[auth] role re-check failed:", err);
        }
        // Bump once the row was read, even if the membership read failed, so
        // a blip there does not re-run it on every request.
        token.roleCheckedAt = Date.now();
      }
      // Handle session update (e.g. name change from settings page)
      if (trigger === "update" && updateData?.name) {
        token.name = updateData.name;
      }
      if (trigger === "update") {
        const refreshId = token.id as string;
        const dbUser = await prisma.user.findUnique({
          where: { id: refreshId },
          select: { image: true, role: true, adminRole: true, adminCapabilities: true, onboardingCompleted: true, brandName: true, orgType: true, isCoachingAccount: true, showNotificationBell: true, isCreatorEnabled: true },
        });
        if (dbUser) {
          token.picture = dbUser.image;
          token.role = dbUser.role;
          token.adminRole = dbUser.adminRole ?? "USER";
          // Immediate refresh on the `update` trigger, so granting or revoking
          // a capability reaches middleware on the very next request.
          token.adminCapabilities = sanitizeGrants(dbUser.adminCapabilities);
          token.onboardingCompleted = dbUser.onboardingCompleted;
          token.orgType = dbUser.orgType;
          token.isCoachingAccount = dbUser.isCoachingAccount;
          // Immediate creator opt-in refresh: the enable/disable route fires a
          // NextAuth `update`, so the JWT reflects the new flag on the very next
          // request instead of waiting for the ~5-min re-check above.
          token.isCreatorEnabled = dbUser.isCreatorEnabled ?? false;
          // See the periodic re-check above: only a role=BRAND owner session
          // carries this claim; always assign so it's cleared on a role flip.
          token.showNotificationBell =
            dbUser.role === "BRAND" ? (dbUser.showNotificationBell ?? true) : undefined;
          token.roleCheckedAt = Date.now();

          if (dbUser.role === "BRAND") {
            token.teamMemberships = [
              { brandId: refreshId, role: "OWNER", brandName: dbUser.brandName ?? null, orgType: dbUser.orgType },
            ];
          } else {
            token.teamMemberships = await loadTeamMembershipClaims(refreshId);
          }
        }
      }
      // Load team memberships on initial sign-in
      if (user) {
        const userRole = (user as { role?: string }).role;
        if (userRole === "BRAND") {
          const brandUser = await prisma.user.findUnique({
            where: { id: user.id },
            select: { brandName: true, orgType: true, showNotificationBell: true, isCreatorEnabled: true },
          });
          token.orgType = brandUser?.orgType ?? "BRAND";
          token.isCoachingAccount = false;
          token.showNotificationBell = brandUser?.showNotificationBell ?? true;
          // Dual-account creator opt-in, baked in at sign-in so a BRAND owner
          // who already enabled it reaches the creator surfaces immediately on
          // a fresh login (not only after the ~5-min re-check). Undefined ⇒
          // false (locked).
          token.isCreatorEnabled = brandUser?.isCreatorEnabled ?? false;
          token.teamMemberships = [
            { brandId: user.id, role: "OWNER", brandName: brandUser?.brandName ?? null, orgType: brandUser?.orgType ?? "BRAND" },
          ];
        } else {
          // Non-BRAND sign-in (creator, or a team member whose own personal
          // row is not the org): no showNotificationBell claim — the pref
          // only exists on the org's own row. `undefined` reads as "show".
          token.showNotificationBell = undefined;
          // One parallel read for both the membership claims (with each
          // org's sub-type, so the client can route brand vs community
          // workspaces) and the coaching-account provenance flag (post-login
          // landing).
          const [membershipClaims, dbUser] = await Promise.all([
            loadTeamMembershipClaims(user.id),
            prisma.user.findUnique({
              where: { id: user.id },
              select: { isCoachingAccount: true, isCreatorEnabled: true },
            }),
          ]);
          token.isCoachingAccount = dbUser?.isCoachingAccount ?? false;
          // Team members (editor/VA/manager) and plain creators alike carry
          // the opt-in from their own row — a flagged editor/VA reaches creator
          // routes (middleware exemptions) right away on sign-in. Undefined ⇒
          // false (locked).
          token.isCreatorEnabled = dbUser?.isCreatorEnabled ?? false;
          // ALWAYS assign — `undefined` when no rows, so a returning user
          // who was removed from every team has stale claims CLEARED on
          // sign-in, matching the role re-check + `update` paths (Bugbot).
          token.teamMemberships = membershipClaims;
        }
      }
      return token;
    },
    async session({ session, token }) {
      // Revoked by a password reset (#121). Returning null makes NextAuth send
      // an empty session body, which `getServerSession` reports as `null`
      // (next-auth/next: a falsy/empty body ⇒ null) — so `requireSession`
      // 401s and `useSession` sees an unauthenticated client. The cast is
      // required only because NextAuth v4 types the callback as returning a
      // Session; null is what the runtime actually understands as "no session".
      // Shut out by shutdown mode (lib/shutdown.ts): same null session.
      if (token?.revoked || token?.shutDown) {
        return null as unknown as typeof session;
      }
      if (token && session.user) {
        const u = session.user as {
          id?: string;
          role?: string;
          adminRole?: string;
          adminCapabilities?: string[];
          orgType?: string;
          onboardingCompleted?: boolean;
          isCoachingAccount?: boolean;
          showNotificationBell?: boolean;
          isCreatorEnabled?: boolean;
          teamMemberships?: { brandId: string; role: string; brandName: string | null; orgType?: string }[];
        };
        u.id = token.id as string;
        u.role = (token.role as string) ?? "CREATOR";
        u.adminRole = (token.adminRole as string) ?? "USER";
        // Always sanitised on the way out: a hand-edited row or an old token
        // can only ever yield capabilities this build actually recognises.
        u.adminCapabilities = sanitizeGrants(token.adminCapabilities);
        u.orgType = (token.orgType as string) ?? "BRAND";
        u.onboardingCompleted = (token.onboardingCompleted as boolean) ?? false;
        // Coaching-account provenance (team-invite auto-provisioned). Tokens
        // minted before this field existed simply read as false.
        u.isCoachingAccount = (token.isCoachingAccount as boolean) ?? false;
        // Dual-account creator opt-in. Every session carries it (default false),
        // so the client switcher + the middleware wall read one uniform boolean.
        // Undefined/malformed ⇒ false (locked) — never coerced true.
        u.isCreatorEnabled = token.isCreatorEnabled === true;
        // Deliberately NOT defaulted here (unlike role/orgType above): only a
        // role=BRAND owner session ever carries this claim. Leaving it
        // `undefined` for everyone else is the "show" default — see
        // lib/notification-bell-visibility.ts.
        u.showNotificationBell =
          typeof token.showNotificationBell === "boolean"
            ? token.showNotificationBell
            : undefined;
        if (token.name) session.user.name = token.name as string;
        session.user.image = (token.picture as string | null) ?? null;
        if (token.teamMemberships) {
          // `orgType` is optional: entries written by pre-coaching tokens lack
          // it; readers treat missing as "BRAND" (matches the documented
          // community staleness lag elsewhere).
          u.teamMemberships = token.teamMemberships as {
            brandId: string;
            role: string;
            brandName: string | null;
            orgType?: string;
          }[];
        }
      }
      return session;
    },
  },
};
