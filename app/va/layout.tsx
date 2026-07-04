"use client";

import { useEffect } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { Flame, LayoutDashboard } from "lucide-react";
import { Spinner } from "@/components/ui/Spinner";
import { WorkspaceShell, type WorkspaceNavItem } from "@/components/layout/WorkspaceShell";
import { sessionIsVa, type VaSessionUser } from "@/lib/va/session";

const VA_NAV: readonly WorkspaceNavItem[] = [
  { name: "Dashboard", href: "/va", icon: LayoutDashboard },
  { name: "Warmup", href: "/va/warmup", icon: Flame },
];

export default function VaLayout({ children }: { children: React.ReactNode }) {
  const { data: session, status } = useSession();
  const router = useRouter();
  const isVa = sessionIsVa(session?.user as VaSessionUser | undefined);

  useEffect(() => {
    if (status === "unauthenticated") router.replace("/login");
    else if (status === "authenticated" && !isVa) router.replace("/dashboard");
  }, [status, isVa, router]);

  if (status === "loading" || !isVa) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--background)]">
        <Spinner />
      </div>
    );
  }

  return (
    <WorkspaceShell roleLabel="VA" homeHref="/va" navItems={VA_NAV}>
      {children}
    </WorkspaceShell>
  );
}
