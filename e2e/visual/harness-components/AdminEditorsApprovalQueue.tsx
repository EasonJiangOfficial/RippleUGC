"use client";

/**
 * Visual harness for the REAL `app/admin/components/AdminEditorsTab.tsx` — the
 * owner's manual approval queue (2026-08-11: *"they can sign up and then I
 * manually approve them"*).
 *
 * The component is IMPORTED, never copied.
 *
 * ⚠️ WHAT TO LOOK AT: the THREE row states in one table. "Waiting for approval"
 * (amber, Approve + Decline), "Active" (green, Revoke) and "Revoked" (dim,
 * Reactivate) have to be distinguishable at a glance, and the pending rows must
 * be at the TOP — a queue that sorts its decisions in among everything else is a
 * queue that stops being worked. The header count is the other half of that.
 *
 * `window.fetch` is stubbed here, ONCE, for every endpoint this tab calls. Four
 * sections load in parallel; leaving any of them to hit the real route would put
 * an error state on screen and make the screenshot evidence of nothing. Nothing
 * reaches the (production) database.
 */
import { useEffect, useState } from "react";
import AdminEditorsTab from "@/app/admin/components/AdminEditorsTab";

const EDITORS = [
  {
    id: "ep_pending_1",
    userId: "u_pending_1",
    globalScope: true,
    active: true,
    approvedAt: null,
    grantedAt: "2026-08-11T09:15:00.000Z",
    // The applicant with a full answer sheet — this is what the owner is
    // actually deciding on, and it opens by default.
    applicationAnswers: {
      portfolioUrls: [
        "https://drive.google.com/drive/folders/1a2b3c-reel",
        "https://www.youtube.com/@noa.edits",
      ],
      yearsEditing: "THREE_TO_FIVE",
      software: ["CAPCUT", "AFTER_EFFECTS", "OTHER"],
      softwareOther: "Alight Motion",
      weeklyVideoCapacity: 8,
      turnaround: "ONE_TO_TWO_DAYS",
      discordHandle: "noa.edits",
      niches: "fitness, talking-head, faceless",
      timezone: "Europe/Lisbon",
      notes: "Happy to take a paid test edit before you decide.",
    },
    portfolioUrl: "https://drive.google.com/drive/folders/1a2b3c-reel",
    weeklyVideoCapacity: 8,
    user: { name: "Noa Ferreira", email: "noa@example.com" },
  },
  {
    id: "ep_pending_2",
    userId: "u_pending_2",
    globalScope: true,
    active: true,
    approvedAt: null,
    grantedAt: "2026-08-10T18:02:00.000Z",
    // The THIN application: one link, no optional answers, and a turnaround
    // longer than Ripple's own 72h deadline. It has to be visibly weaker than
    // the one above at a glance, or the panel is decoration.
    applicationAnswers: {
      portfolioUrls: ["https://vimeo.com/kai/reel"],
      yearsEditing: "UNDER_1",
      software: ["CAPCUT"],
      weeklyVideoCapacity: 1,
      turnaround: "MORE_THAN_THREE_DAYS",
      discordHandle: "kai_e",
    },
    portfolioUrl: "https://vimeo.com/kai/reel",
    weeklyVideoCapacity: 1,
    user: { name: null, email: "kai.editor@example.com" },
  },
  {
    id: "ep_active_1",
    userId: "u_active_1",
    globalScope: true,
    active: true,
    approvedAt: "2026-07-06T00:43:00.000Z",
    grantedAt: "2026-07-06T00:43:00.000Z",
    // An editor an ADMIN added directly: no application, ever. The row must
    // not grow a chevron that opens an empty panel.
    applicationAnswers: null,
    portfolioUrl: null,
    weeklyVideoCapacity: null,
    user: { name: "Jamie Editor", email: "jamie@example.com" },
  },
  {
    id: "ep_active_2",
    userId: "u_active_2",
    globalScope: false,
    active: true,
    approvedAt: "2026-07-03T18:36:00.000Z",
    grantedAt: "2026-07-03T18:36:00.000Z",
    applicationAnswers: null,
    portfolioUrl: null,
    weeklyVideoCapacity: null,
    user: { name: "Community Lead", email: "lead@ugmotion.example" },
  },
  {
    id: "ep_revoked_1",
    userId: "u_revoked_1",
    globalScope: true,
    active: false,
    approvedAt: "2026-05-01T10:00:00.000Z",
    grantedAt: "2026-06-20T10:00:00.000Z",
    // Applied, was let in, then switched off. The application is KEPT and
    // stays readable — it is the record the decision was made on — but the row
    // is collapsed, because no decision is outstanding on it.
    applicationAnswers: {
      portfolioUrls: ["https://former.example/reel"],
      yearsEditing: "FIVE_PLUS",
      software: ["PREMIERE_PRO"],
      weeklyVideoCapacity: 12,
      turnaround: "UNDER_24H",
      discordHandle: "former_ed",
    },
    portfolioUrl: "https://former.example/reel",
    weeklyVideoCapacity: 12,
    user: { name: "Former Editor", email: "former@example.com" },
  },
];

const STUBS: Record<string, unknown> = {
  "/api/admin/editors": { editors: EDITORS },
  "/api/admin/editor-tax-forms": { editors: [] },
  "/api/admin/editor-withdrawals": { requests: [], liabilities: {totals:{recordedCents:15000,paidCents:2000,outstandingCents:13000,reservedCents:1500,availableCents:11500},editors:[{editorUserId:"editor-demo",name:"Alex Editor",email:"alex@example.invalid",recordedCents:15000,paidCents:2000,outstandingCents:13000,reservedCents:1500,availableCents:11500}]} },
  "/api/admin/editor-earnings": {
    earnings: [],
    payoutsEnabled: false,
    trialSubsidy: null,
  },
};

export function AdminEditorsApprovalQueue() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const real = window.fetch.bind(window);
    const showEarnings = new URLSearchParams(window.location.search).get("earnings") === "1";
    const earningsFixture = showEarnings ? {
      earnings: [
        { id: "earning-named", editorUserId: "u_active_1", amountCents: 350, currency: "USD", status: "RECORDED", createdAt: "2026-09-22T14:00:00.000Z", editor: { name: "Jamie Editor", email: "jamie@example.com" }, creatorName: "Maya Chen" },
        { id: "earning-unknown", editorUserId: "u_active_1", amountCents: 350, currency: "USD", status: "RECORDED", createdAt: "2026-09-21T14:00:00.000Z", editor: { name: "Jamie Editor", email: "jamie@example.com" }, creatorName: null },
      ], payoutsEnabled: false, trialSubsidy: null,
    } : null;
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      // The Add editor CREATE is answered (nothing is written) so the shown-once
      // login hand-over panel can be captured.
      if (url === "/api/admin/editors" && init?.method === "POST" && JSON.parse(String(init.body)).decision === "CREATE") {
        return new Response(JSON.stringify({ ok: true, userId: "u_fixture_new", editorProfileId: "ep_fixture_new", globalScope: true, platformSeatId: null }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (init?.method && init.method !== "GET") throw new Error("Fixture blocks mutations.");
      if (url.startsWith("/api/admin/editor-earnings") && earningsFixture) {
        return new Response(JSON.stringify(earningsFixture), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      for (const [prefix, body] of Object.entries(STUBS)) {
        if (url.startsWith(prefix)) {
          return new Response(JSON.stringify(body), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
      }
      // Everything else (Next's dev-time HMR traffic) goes to the real fetch.
      return real(input, init);
    }) as typeof window.fetch;
    setReady(true);
    return () => {
      window.fetch = real;
    };
  }, []);

  if (!ready) return null;
  return (
    <div className="min-h-screen bg-[var(--surface-primary)] p-6">
      <AdminEditorsTab />
    </div>
  );
}
