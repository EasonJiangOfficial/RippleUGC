"use client";

import { GlassCard } from "@/components/ui/GlassCard";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Hourglass,
  Mail,
} from "lucide-react";
import type { ReactNode } from "react";

export type UltraHubStatus =
  | "NONE"
  | "PENDING"
  | "APPROVED"
  | "REJECTED"
  | "WAITLISTED";

const STATUS_COPY: Record<
  Exclude<UltraHubStatus, "NONE">,
  { title: string; body: string; icon: ReactNode; tone: string }
> = {
  PENDING: {
    title: "Application under review",
    body: "Thanks for applying. Our team is reviewing your application and will email you when there is an update.",
    icon: <Clock className="h-12 w-12 text-amber-500 mx-auto mb-4" />,
    tone: "border-amber-500/25 bg-amber-500/5",
  },
  APPROVED: {
    title: "You're on Ripple Ultra",
    body: "Your application was approved. Invite your VA below to start managed posting and daily scripts.",
    icon: <CheckCircle2 className="h-12 w-12 text-green-500 mx-auto mb-4" />,
    tone: "border-green-500/25 bg-green-500/5",
  },
  REJECTED: {
    title: "Application not approved",
    body: "Ultra is capacity-bound right now. If you think this was a mistake, reach out and our team can take another look.",
    icon: <AlertCircle className="h-12 w-12 text-red-500 mx-auto mb-4" />,
    tone: "border-red-500/25 bg-red-500/5",
  },
  WAITLISTED: {
    title: "You're on the Ultra waitlist",
    body: "You're a strong fit, but Ultra is at capacity. We'll email you as spots open up — keep an eye on your inbox.",
    icon: <Hourglass className="h-12 w-12 text-indigo-500 mx-auto mb-4" />,
    tone: "border-indigo-500/25 bg-indigo-500/5",
  },
};

export function UltraStatusCard({
  status,
  appliedAt,
}: {
  status: Exclude<UltraHubStatus, "NONE">;
  appliedAt?: string | null;
}) {
  const copy = STATUS_COPY[status];
  return (
    <GlassCard className={`max-w-lg mx-auto text-center border ${copy.tone}`}>
      {copy.icon}
      <h1 className="text-2xl font-bold text-themed mb-2">{copy.title}</h1>
      <p className="text-themed-muted mb-4">{copy.body}</p>
      {appliedAt && (
        <p className="text-xs text-themed-dim mb-4">
          Applied {new Date(appliedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
        </p>
      )}
      {status === "REJECTED" && (
        <a
          href="mailto:support@rippleugc.com"
          className="inline-flex items-center justify-center gap-2 h-11 px-6 rounded-xl glass-button text-themed text-sm font-medium"
        >
          <Mail className="h-4 w-4" />
          Contact support
        </a>
      )}
    </GlassCard>
  );
}
