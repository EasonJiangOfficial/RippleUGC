import { Metadata } from "next";
import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { authOptions } from "@/lib/auth";
import { editorOnlyOnboardingHome } from "@/lib/creator/onboarding-access";
import { resolveEffectiveSession } from "@/lib/admin/effective-user";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Onboarding",
  robots: { index: false, follow: false },
};

export default async function OnboardingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getServerSession(authOptions);
  const effective = session ? await resolveEffectiveSession(session) : null;
  const userId = effective?.userId;
  if (userId) {
    const editorHome = await editorOnlyOnboardingHome(userId);
    if (editorHome) redirect(effective?.actingAsTarget ? editorHome : "/auth/editor-refresh");
  }
  return <>{children}</>;
}
