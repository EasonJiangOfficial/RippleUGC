"use client";

import { useCallback, useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { Spinner } from "@/components/ui/Spinner";
import { UltraApplyCard } from "@/components/ultra/UltraApplyCard";
import {
  UltraStatusCard,
  type UltraHubStatus,
} from "@/components/ultra/UltraStatusCard";
import { VaInviteCard } from "@/components/ultra/VaInviteCard";
import { AssignedVaCard } from "@/components/ultra/AssignedVaCard";

interface ApplyPayload {
  status: UltraHubStatus;
  plan: string;
  application: {
    appliedAt: string;
    status: string;
  } | null;
  assignedVa: {
    name: string | null;
    email: string;
    image: string | null;
  } | null;
}

interface VaPayload {
  invites: Array<{ id: string; vaEmail: string; expiresAt: string }>;
  assignedVa: ApplyPayload["assignedVa"];
}

export default function UltraDashboardPage() {
  const { status: authStatus } = useSession();
  const [applyData, setApplyData] = useState<ApplyPayload | null>(null);
  const [vaData, setVaData] = useState<VaPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const applyRes = await fetch("/api/ultra/apply");
      const applyJson = await applyRes.json();
      if (!applyRes.ok) throw new Error(applyJson.error ?? "Could not load status");
      setApplyData(applyJson);

      if (applyJson.status === "APPROVED" || applyJson.plan === "ULTRA") {
        const vaRes = await fetch("/api/ultra/va-invites");
        if (vaRes.ok) setVaData(await vaRes.json());
      } else {
        setVaData(null);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authStatus === "loading") return;
    void load();
  }, [authStatus, load]);

  if (authStatus === "loading" || loading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  if (error || !applyData) {
    return (
      <div className="max-w-lg mx-auto py-12 text-center text-themed-muted">
        {error ?? "Could not load Ultra status"}
      </div>
    );
  }

  const hubStatus = applyData.status;
  const assignedVa = vaData?.assignedVa ?? applyData.assignedVa;

  return (
    <div className="mx-auto max-w-3xl px-4 py-10 space-y-8">
      <div className="text-center mb-2">
        <h1 className="text-3xl font-bold text-themed">Ripple Ultra</h1>
        <p className="text-themed-muted mt-2">Managed posting, daily scripts, and VA support.</p>
      </div>

      {hubStatus === "NONE" && <UltraApplyCard onApplied={() => void load()} />}

      {hubStatus !== "NONE" && hubStatus !== "APPROVED" && (
        <UltraStatusCard
          status={hubStatus}
          appliedAt={applyData.application?.appliedAt}
        />
      )}

      {hubStatus === "APPROVED" && (
        <>
          <UltraStatusCard status="APPROVED" appliedAt={applyData.application?.appliedAt} />
          {assignedVa ? (
            <AssignedVaCard va={assignedVa} />
          ) : (
            <VaInviteCard invites={vaData?.invites ?? []} onChanged={() => void load()} />
          )}
        </>
      )}
    </div>
  );
}
