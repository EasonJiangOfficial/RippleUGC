"use client";

import { useState } from "react";

import { CreateWizardShell } from "@/components/campaigns/wizard/CreateWizardChrome";
import { StepPartnerCall } from "@/components/campaigns/wizard/StepPartnerCall";

/** Answers StepPartnerCall's one GET (the join wizard's campaign-less mode). */
function installFetchStub() {
  const real = window.fetch.bind(window);
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith("/api/creator/partner-call")) {
      return new Response(
        JSON.stringify({ bookingUrl: "https://calendly.com/example/onboarding" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return real(input, init);
  }) as typeof fetch;
}

export function BoostedFacebookCrosspostWizardHarness() {
  // Installed during the first render, before the child's fetch effect runs.
  useState(() => {
    if (typeof window !== "undefined") installFetchStub();
    return null;
  });
  const [on, setOn] = useState(true);
  return (
    <CreateWizardShell step={6} fulfilment="BOOSTED" onExit={() => {}}>
      <StepPartnerCall
        campaign={null}
        facebookCrosspost={on}
        onFacebookCrosspostChange={setOn}
        onNext={() => {}}
        onBack={() => {}}
        stepNumber={6}
      />
    </CreateWizardShell>
  );
}
