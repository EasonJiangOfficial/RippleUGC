import type { Metadata } from "next";
import { AuthShell, AuthCard } from "@/components/auth/AuthShell";

/**
 * /shutdown — where middleware sends everyone but a full admin while Ripple is
 * shut down (lib/shutdown-edge.ts). Static and shell-less, like /auth/notice.
 */
export const metadata: Metadata = {
  title: "Ripple has shut down · RippleUGC",
  robots: { index: false, follow: false },
};

export default function ShutdownPage() {
  return (
    <AuthShell>
      <div className="mb-5 text-center">
        <h1 className="text-2xl font-bold tracking-tight text-themed">
          Ripple has shut down.
        </h1>
      </div>
      <AuthCard>
        <p className="text-center text-sm leading-relaxed text-themed-muted">
          Thank you for creating with us.
        </p>
      </AuthCard>
    </AuthShell>
  );
}
