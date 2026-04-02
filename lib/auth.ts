import { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import GoogleProvider from "next-auth/providers/google";
import { PrismaAdapter } from "@auth/prisma-adapter";
import { prisma } from "@/lib/prisma";
import bcrypt from "bcryptjs";

export const authOptions: NextAuthOptions = {
  adapter: PrismaAdapter(prisma) as never,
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
        const dbUser = await prisma.user.findUnique({
          where: { id: token.id as string },
          select: { image: true, role: true, adminRole: true, onboardingCompleted: true },
        });
        if (dbUser) {
          token.picture = dbUser.image;
          token.role = dbUser.role;
          token.adminRole = dbUser.adminRole ?? "USER";
          token.onboardingCompleted = dbUser.onboardingCompleted;
        }
      }
      // BRAND FEATURE — commented out for now
      // if (user && (user as { role?: string }).role === "BRAND") {
      //   const brandUser = await prisma.user.findUnique({
      //     where: { id: user.id },
      //     select: { brandName: true, brandLogo: true, brandColors: true },
      //   });
      //   if (brandUser) {
      //     token.brandName = brandUser.brandName;
      //     token.brandLogo = brandUser.brandLogo;
      //     token.brandColors = brandUser.brandColors;
      //   }
      // }
      return token;
    },
    async session({ session, token }) {
      if (token && session.user) {
        const u = session.user as {
          id?: string;
          role?: string;
          adminRole?: string;
          onboardingCompleted?: boolean;
          // BRAND FEATURE — commented out for now
          // brandName?: string | null;
          // brandLogo?: string | null;
          // brandColors?: { primary: string; secondary: string } | null;
        };
        u.id = token.id as string;
        u.role = (token.role as string) ?? "CREATOR";
        u.adminRole = (token.adminRole as string) ?? "USER";
        u.onboardingCompleted = (token.onboardingCompleted as boolean) ?? false;
        if (token.name) session.user.name = token.name as string;
        session.user.image = (token.picture as string | null) ?? null;
        // BRAND FEATURE — commented out for now
        // u.brandName = (token.brandName as string | null) ?? null;
        // u.brandLogo = (token.brandLogo as string | null) ?? null;
        // u.brandColors = (token.brandColors as { primary: string; secondary: string } | null) ?? null;
      }
      return session;
    },
  },
};
