import { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import GoogleProvider from "next-auth/providers/google";
import { prisma } from "@/lib/prisma";
import bcrypt from "bcryptjs";
import { checkRateLimit } from "@/lib/rate-limit";

export const authOptions: NextAuthOptions = {
  // No adapter — we handle Google OAuth user creation/linking manually in signIn callback
  // to support merging with existing email+password accounts
  session: { strategy: "jwt", maxAge: 7 * 24 * 60 * 60 },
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
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) return null;

        // Redis-backed rate limit (works across all instances, unlike middleware in-memory check)
        const rl = await checkRateLimit(`login:${credentials.email}`, {
          maxRequests: 10,
          windowSec: 900,
          failClosed: true,
        });
        if (!rl.allowed) return null;

        const user = await prisma.user.findUnique({
          where: { email: credentials.email },
        });

        if (!user || !user.passwordHash) return null;

        if (!user.emailVerified) return null;

        const valid = await bcrypt.compare(
          credentials.password,
          user.passwordHash
        );
        if (!valid) return null;

        return { id: user.id, email: user.email, name: user.name, image: user.image, role: user.role, adminRole: (user as { adminRole?: string }).adminRole ?? "USER", onboardingCompleted: user.onboardingCompleted };
      },
    }),
  ],
  callbacks: {
    async signIn({ user, account, profile }) {
      // Google OAuth: merge with existing email account or create new
      if (account?.provider === "google" && profile?.email) {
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

        // No existing user — create new one with PRO trial
        const newUser = await prisma.user.create({
          data: {
            email: profile.email,
            name: profile.name ?? null,
            image: (profile as { picture?: string }).picture ?? null,
            emailVerified: true,
            plan: "PRO",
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
      }
      if (account && user) token.id = user.id;
      // Handle session update (e.g. name change from settings page)
      if (trigger === "update" && updateData?.name) {
        token.name = updateData.name;
      }
      if (trigger === "update") {
        const refreshId = token.id as string;
        const dbUser = await prisma.user.findUnique({
          where: { id: refreshId },
          select: { image: true, role: true, adminRole: true, onboardingCompleted: true, brandName: true },
        });
        if (dbUser) {
          token.picture = dbUser.image;
          token.role = dbUser.role;
          token.adminRole = dbUser.adminRole ?? "USER";
          token.onboardingCompleted = dbUser.onboardingCompleted;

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
            select: { brandName: true },
          });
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
          onboardingCompleted?: boolean;
          teamMemberships?: { brandId: string; role: string; brandName: string | null }[];
        };
        u.id = token.id as string;
        u.role = (token.role as string) ?? "CREATOR";
        u.adminRole = (token.adminRole as string) ?? "USER";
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
