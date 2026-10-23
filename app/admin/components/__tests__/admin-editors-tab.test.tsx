// @vitest-environment jsdom
/**
 * AdminEditorsTab — the admin UI driving /api/admin/editors (owner spec
 * Q15). Before this tab, the route existed with no caller; these tests pin
 * that the tab actually lists editors, adds one by email (POST), flips scope
 * (PATCH), and revokes/reactivates (DELETE / POST) — not just that it renders.
 */
import { createElement, type ReactNode } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { configure, render, screen, fireEvent, waitFor } from "@testing-library/react";

/**
 * ⚠️ THE UNNAMED FLAKE, NAMED (V2 epic catch-up, 2026-08-10).
 *
 * This file was reported red on 1 of 4 full runs with no name attached,
 * because the run that caught it was piped. It is this file, and it is a
 * TIMEOUT, not a logic fault: 47 `findBy*` queries and 8 `waitFor`s resolve
 * against a mocked fetch on Testing Library's DEFAULT 1000ms budget, and this
 * repo's suite is routinely run with ten-plus workers on a box that hit a
 * 5-minute load average of 42 tonight. When a jsdom worker is starved past a
 * second, every one of those queries reports "Unable to find an element" — a
 * sentence that reads like the feature is broken and is really the machine
 * being busy.
 *
 * Proven, not guessed: squeezing `asyncUtilTimeout` to 1ms turns exactly this
 * file red (26 of 58 cases, all TestingLibraryElementError) and leaves
 * editor-earnings-view.component.test.tsx green. Five consecutive unpiped full
 * runs of the whole suite were green on this tree, so the fault is load, not
 * order or state.
 *
 * NOTHING IS WEAKENED BY THIS. Every assertion, count and negative case is
 * untouched; only the patience is. A query that never resolves still fails —
 * five seconds later instead of one.
 */
configure({ asyncUtilTimeout: 5000 });

vi.mock("framer-motion", () => ({
  motion: new Proxy({} as Record<string, unknown>, {
    get:
      (_target, tag) =>
      (props: Record<string, unknown>) => {
        const { children, initial: _i, animate: _a, exit: _e, transition: _t, ...rest } = props;
        return createElement(String(tag), rest, children as ReactNode);
      },
  }),
}));

import AdminEditorsTab from "@/app/admin/components/AdminEditorsTab";

interface EditorRow {
  id: string;
  userId: string;
  globalScope: boolean;
  active: boolean;
  /** NULL ⇒ a self-serve applicant waiting on the owner (owner, 2026-08-11). */
  approvedAt: string | null;
  grantedAt: string;
  /** The application answers (owner, 2026-08-15). NULL ⇒ added by an admin. */
  applicationAnswers?: Record<string, unknown> | null;
  portfolioUrl?: string | null;
  weeklyVideoCapacity?: number | null;
  user: { name: string | null; email: string };
}

/**
 * An APPROVED editor by default. `approvedAt` is set because every assertion
 * written before the approval gate existed means "an editor who can work" — a
 * fixture that defaulted to null would silently reclassify all of them as
 * pending applicants and assert the wrong product.
 */
function makeRow(overrides: Partial<EditorRow> = {}): EditorRow {
  return {
    id: "ep_1",
    userId: "user_1",
    globalScope: false,
    active: true,
    approvedAt: "2026-01-02T00:00:00.000Z",
    grantedAt: "2026-01-01T00:00:00.000Z",
    user: { name: "Jamie Editor", email: "jamie@example.com" },
    ...overrides,
  };
}

interface EarningRow {
  id: string;
  editorUserId: string;
  amountCents: number;
  currency: string;
  status: string;
  createdAt: string;
  editor: { name: string | null; email: string };
  creatorName: string | null;
}

function makeEarning(overrides: Partial<EarningRow> = {}): EarningRow {
  return {
    id: "ee_1",
    editorUserId: "user_1",
    amountCents: 400,
    currency: "USD",
    status: "RECORDED",
    createdAt: "2026-08-01T00:00:00.000Z",
    editor: { name: "Jamie Editor", email: "jamie@example.com" },
    creatorName: "Maya Creator",
    ...overrides,
  };
}

/**
 * One row of `GET /api/admin/editor-withdrawals` — owner 2026-08-09, "dont make
 * it automatically then just have it send a notification to my email".
 * MASKED PayPal address only; the real one lives in the owner's email.
 */
interface WithdrawalRow {
  id: string;
  editorUserId: string;
  amountCents: number;
  amountCredits: string;
  status: string;
  /**
   * The DISPLAY word, serialised by the route rather than derived per screen.
   * Stored `REQUESTED`/`SETTLED` (CHECK-constrained, so renaming them would be
   * a migration); shown as "Pending"/"Paid". The admin tab and the editor's own
   * payout card both read THIS field, which is what stops one row being
   * described two different ways on two surfaces.
   */
  statusLabel: string;
  paypalEmailMasked: string;
  requestedAt: string;
  settledAt: string | null;
  cancelledAt: string | null;
  editor: { name: string | null; email: string };
}

function makeWithdrawal(overrides: Partial<WithdrawalRow> = {}): WithdrawalRow {
  return {
    id: "wr_1",
    editorUserId: "user_1",
    amountCents: 1050,
    amountCredits: "10.50",
    status: "REQUESTED",
    statusLabel: "Pending",
    paypalEmailMasked: "ja****@example.com",
    requestedAt: "2026-08-09T12:00:00.000Z",
    settledAt: null,
    cancelledAt: null,
    editor: { name: "Jamie Editor", email: "jamie@example.com" },
    ...overrides,
  };
}

/**
 * One row of `GET /api/admin/editor-tax-forms` — owner 2026-08-09, "can I just
 * send them a form through ripple and they have to fill it out and reupload it
 * into ripple and we're good".
 *
 * ⚠️ NOTE WHAT IS NOT ON THIS TYPE: no storage key, no download URL, no
 * filename. A list is the surface that gets screenshotted and pasted into a
 * support thread, and a signed W-8BEN carries a legal name, a home address and
 * a date of birth.
 */
interface TaxFormRow {
  editorUserId: string;
  editor: { name: string | null; email: string };
  usPerson: boolean | null;
  onFile: boolean;
  formType: string | null;
  label: string | null;
  uploadedAt: string | null;
}

function makeTaxForm(overrides: Partial<TaxFormRow> = {}): TaxFormRow {
  return {
    editorUserId: "user_1",
    editor: { name: "Jamie Editor", email: "jamie@example.com" },
    usPerson: false,
    onFile: true,
    formType: "W8BEN",
    label: "W-8BEN",
    uploadedAt: "2026-08-10T09:00:00.000Z",
    ...overrides,
  };
}

function stubFetch(opts: {
  listEditors: () => EditorRow[];
  listEarnings?: () => EarningRow[];
  /** Omitted = the route answers with NO `editors` key — an older/partial
   *  response the tab must survive rather than crash on. */
  listTaxForms?: () => TaxFormRow[];
  taxRetrieveResponse?: { status: number; body: Record<string, unknown> };
  /** Omitted = the route answers with NO `requests` key — an older/partial
   *  response the tab must survive rather than crash on. */
  listWithdrawals?: () => WithdrawalRow[];
  liabilities?: Record<string, unknown>;
  withdrawalResponse?: { status: number; body: Record<string, unknown> };
  payoutsEnabled?: boolean;
  /** The free-trial auto-edit subsidy block. Omitted = an older/partial
   *  response, which the card must survive rather than crash on. */
  trialSubsidy?: Record<string, unknown> | null;
  postResponse?: { status: number; body: Record<string, unknown> };
  patchResponse?: { status: number; body: Record<string, unknown> };
  deleteResponse?: { status: number; body: Record<string, unknown> };
  payResponse?: { status: number; body: Record<string, unknown> };
}) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const fetchMock = vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: String(url), body });

    if (method === "GET" && String(url).includes("/api/admin/editor-tax-forms")) {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve(
            opts.listTaxForms ? { editors: opts.listTaxForms() } : {},
          ),
      });
    }
    if (method === "POST" && String(url).includes("/api/admin/editor-tax-forms")) {
      const r =
        opts.taxRetrieveResponse ?? {
          status: 200,
          body: {
            formId: "tf_1",
            formType: "W8BEN",
            label: "W-8BEN",
            contentType: "application/pdf",
            downloadUrl: "https://bucket.example/signed?X-Amz-Signature=z",
            expiresInSeconds: 120,
            logged: true,
            accesses: [
              {
                id: "acc_1",
                viewedByEmail: "owner@rippleugc.com",
                viewedAt: "2026-08-12T10:00:00.000Z",
              },
            ],
          },
        };
      return Promise.resolve({
        ok: r.status < 300,
        status: r.status,
        json: () => Promise.resolve(r.body),
      });
    }
    if (method === "GET" && String(url).includes("/api/admin/editor-withdrawals")) {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve(
            opts.listWithdrawals ? { requests: opts.listWithdrawals(), liabilities: opts.liabilities } : {},
          ),
      });
    }
    if (method === "POST" && String(url).includes("/api/admin/editor-withdrawals")) {
      const r =
        opts.withdrawalResponse ?? {
          status: 200,
          body: { request: { id: "wr_1", status: "SETTLED" } },
        };
      return Promise.resolve({
        ok: r.status < 300,
        status: r.status,
        json: () => Promise.resolve(r.body),
      });
    }
    if (method === "GET" && String(url).includes("/api/admin/editor-earnings")) {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            earnings: opts.listEarnings ? opts.listEarnings() : [],
            payoutsEnabled: opts.payoutsEnabled ?? false,
            ...(opts.trialSubsidy === undefined
              ? {}
              : { trialSubsidy: opts.trialSubsidy }),
          }),
      });
    }
    if (method === "GET" && String(url).includes("/api/admin/editors")) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ editors: opts.listEditors() }),
      });
    }
    if (method === "POST" && String(url).includes("/api/admin/editor-earnings")) {
      const r = opts.payResponse ?? { status: 200, body: { ok: true, rail: "WISE" } };
      return Promise.resolve({ ok: r.status < 300, status: r.status, json: () => Promise.resolve(r.body) });
    }
    if (method === "POST") {
      const r = opts.postResponse ?? { status: 200, body: { ok: true } };
      return Promise.resolve({ ok: r.status < 300, status: r.status, json: () => Promise.resolve(r.body) });
    }
    if (method === "PATCH") {
      const r = opts.patchResponse ?? { status: 200, body: { ok: true } };
      return Promise.resolve({ ok: r.status < 300, status: r.status, json: () => Promise.resolve(r.body) });
    }
    if (method === "DELETE") {
      const r = opts.deleteResponse ?? { status: 200, body: { ok: true } };
      return Promise.resolve({ ok: r.status < 300, status: r.status, json: () => Promise.resolve(r.body) });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("AdminEditorsTab", () => {
  it("lists editors returned by GET /api/admin/editors", async () => {
    stubFetch({ listEditors: () => [makeRow()] });
    render(<AdminEditorsTab />);

    expect(await screen.findByText("Jamie Editor")).toBeTruthy();
    expect(screen.getByText("jamie@example.com")).toBeTruthy();
    expect(screen.getByText("Active")).toBeTruthy();
  });

  it("adding an editor POSTs {email, decision: GRANT, globalScope} and refreshes the list", async () => {
    let listed: EditorRow[] = [];
    const { calls } = stubFetch({ listEditors: () => listed });
    render(<AdminEditorsTab />);

    await waitFor(() => expect(screen.getByText("No editors yet.")).toBeTruthy());

    // The next GET (post-add refresh) should return the new row.
    listed = [makeRow({ user: { name: null, email: "new@example.com" } })];

    fireEvent.change(screen.getByLabelText("Account email"), {
      target: { value: "new@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: /add editor/i }));

    // Two nodes render the email for a nameless row (the name cell falls back
    // to it, and the dim sub-line always shows it) — assert both refreshed.
    expect(await screen.findAllByText("new@example.com")).toHaveLength(2);

    const post = calls.find((c) => c.method === "POST");
    // ⚠️ `globalScope: true` — the owner's 2026-08-11 default ("All the editors
    // on the platform should be already included in general for Ripple… Don't
    // limit them"). The toggle now starts ON, so unticking it is the deliberate
    // act. This assertion used to read `false`.
    //
    // ⚠️ `decision: "GRANT"` — the route 400s a POST with no decision, on
    // purpose, so a client that forgets the field can never mint a seat. This
    // body had no decision at all and was rejected in production while this
    // assertion stayed green against a stubbed fetch.
    expect(post?.body).toEqual({
      email: "new@example.com",
      decision: "GRANT",
      globalScope: true,
    });
  });

  it("clicking the scope badge PATCHes the flipped globalScope for that userId", async () => {
    const { calls } = stubFetch({ listEditors: () => [makeRow({ globalScope: false })] });
    render(<AdminEditorsTab />);

    const scopeButton = await screen.findByRole("button", { name: /brand-scoped/i });
    fireEvent.click(scopeButton);

    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch?.body).toEqual({ userId: "user_1", globalScope: true });
    // Optimistic local update flips the label without a refetch.
    expect(await screen.findByRole("button", { name: /^global$/i })).toBeTruthy();
  });

  it("Revoke DELETEs {userId} and the row shows Revoked with a Reactivate action", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const { calls } = stubFetch({ listEditors: () => [makeRow()] });
    render(<AdminEditorsTab />);

    const revokeBtn = await screen.findByRole("button", { name: /revoke/i });
    fireEvent.click(revokeBtn);

    await screen.findByText("Revoked");
    const del = calls.find((c) => c.method === "DELETE");
    expect(del?.body).toEqual({ userId: "user_1" });
    expect(screen.getByRole("button", { name: /reactivate/i })).toBeTruthy();
  });

  it("a failed add surfaces the server's error banner and does NOT clear the form", async () => {
    stubFetch({
      listEditors: () => [],
      postResponse: { status: 404, body: { error: "No user with that email." } },
    });
    render(<AdminEditorsTab />);
    await waitFor(() => expect(screen.getByText("No editors yet.")).toBeTruthy());

    fireEvent.change(screen.getByLabelText("Account email"), {
      target: { value: "ghost@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: /add editor/i }));

    expect(await screen.findByText("Error: No user with that email.")).toBeTruthy();
    expect((screen.getByLabelText("Account email") as HTMLInputElement).value).toBe(
      "ghost@example.com",
    );
  });
});

describe("AdminEditorsTab — editor earnings payout wiring", () => {
  it("shows the flag as OFF and lists a RECORDED earning", async () => {
    stubFetch({
      listEditors: () => [],
      listEarnings: () => [makeEarning()],
      payoutsEnabled: false,
    });
    render(<AdminEditorsTab />);

    expect(await screen.findByText("Jamie Editor")).toBeTruthy();
    expect(screen.getByText("$4.00 USD")).toBeTruthy();
    expect(screen.getByText(/currently OFF/i)).toBeTruthy();
  });

  /**
   * THE ENTRY POINT for the 2026-08-08 credit economics. `EDITOR_PAY_RATE_CENTS_V3
   * = 350` is stated by the owner in CREDITS ("3.5 credits per vid"), and this
   * table is the only surface in the app where an editor accrual is ever shown.
   * Rendering cents alone would leave an admin converting in their head against
   * a spec written in credits. Both units, one row.
   */
  it("renders an accrual in DOLLARS and in CREDITS (1 credit = $1)", async () => {
    stubFetch({
      listEditors: () => [],
      listEarnings: () => [makeEarning({ amountCents: 350 })],
    });
    render(<AdminEditorsTab />);

    expect(await screen.findByText("$3.50 USD")).toBeTruthy();
    expect(screen.getByText("3.50 credits")).toBeTruthy();
  });

  it("shows the flag as ON when the route reports it enabled", async () => {
    stubFetch({ listEditors: () => [], listEarnings: () => [makeEarning()], payoutsEnabled: true });
    render(<AdminEditorsTab />);

    expect(await screen.findByText(/currently ON/i)).toBeTruthy();
  });

  it("no unpaid earnings renders the empty state", async () => {
    stubFetch({ listEditors: () => [], listEarnings: () => [] });
    render(<AdminEditorsTab />);

    expect(await screen.findByText("No unpaid earnings.")).toBeTruthy();
  });

  it("labels a detached creator without confusing them with the editor", async () => {
    stubFetch({ listEditors: () => [], listEarnings: () => [makeEarning({ creatorName: null })] });
    render(<AdminEditorsTab />);
    expect(await screen.findByText("Unavailable")).toBeTruthy();
    expect(screen.getByText("Jamie Editor")).toBeTruthy();
  });

  it("Pay opens a form pre-filled from the row, and submitting POSTs earningId/rail/email/name", async () => {
    const { calls } = stubFetch({
      listEditors: () => [],
      listEarnings: () => [makeEarning()],
      payResponse: { status: 200, body: { ok: true, rail: "WISE" } },
    });
    render(<AdminEditorsTab />);

    const payBtn = await screen.findByRole("button", { name: /^pay$/i });
    expect(screen.getByRole("columnheader", { name: "Creator" })).toBeTruthy();
    expect(screen.getByText("Maya Creator")).toBeTruthy();
    fireEvent.click(payBtn);

    const emailInput = (await screen.findByLabelText("Payout email")) as HTMLInputElement;
    expect(emailInput.value).toBe("jamie@example.com");
    const nameInput = screen.getByLabelText("Legal name") as HTMLInputElement;
    expect(nameInput.value).toBe("Jamie Editor");

    fireEvent.click(screen.getByRole("button", { name: /send payout/i }));

    await waitFor(() =>
      expect(
        calls.some((c) => c.method === "POST" && c.url.includes("/api/admin/editor-earnings")),
      ).toBe(true),
    );
    const post = calls.find(
      (c) => c.method === "POST" && c.url.includes("/api/admin/editor-earnings"),
    );
    expect(post?.body).toEqual({
      earningId: "ee_1",
      rail: "WISE",
      email: "jamie@example.com",
      name: "Jamie Editor",
    });
  });

  it("a refused send (payouts disabled) surfaces the server's error banner", async () => {
    stubFetch({
      listEditors: () => [],
      listEarnings: () => [makeEarning()],
      payResponse: {
        status: 403,
        body: { error: "Editor payouts are disabled.", refusal: "PAYOUTS_DISABLED" },
      },
    });
    render(<AdminEditorsTab />);

    fireEvent.click(await screen.findByRole("button", { name: /^pay$/i }));
    fireEvent.click(await screen.findByRole("button", { name: /send payout/i }));

    expect(await screen.findByText("Error: Editor payouts are disabled.")).toBeTruthy();
  });
});

describe("AdminEditorsTab — the free trial's auto-edit subsidy", () => {
  // Owner, 2026-08-08, verbatim: "they get five posts autoposted for free and
  // auto-warm up and auto-edited. For the posting and warm up, that's already
  // included with my partnership but auto-editing is not. I'm going to have to
  // subsidize that." Posting and warm-up are free to Ripple; a delivered edit
  // accrues real cash to a human editor. This panel is where that money is
  // visible without a SQL prompt.
  const SUBSIDY = {
    allTime: { totalCents: 5250, totalCredits: "52.50", jobCount: 15 },
    thisMonth: { totalCents: 1400, totalCredits: "14.00", jobCount: 4 },
    lastMonth: { totalCents: 3850, totalCredits: "38.50", jobCount: 11 },
    thisMonthKey: "2026-08",
    lastMonthKey: "2026-07",
    centsPerEdit: 350,
    editsPerTrial: 5,
    maxPerTrialCents: 1750,
  };

  it("shows LAST MONTH's subsidy — the owner's literal question", async () => {
    stubFetch({ listEditors: () => [], trialSubsidy: SUBSIDY });
    render(createElement(AdminEditorsTab));

    const panel = await screen.findByTestId("trial-subsidy");
    expect(panel).toHaveTextContent("Last month (2026-07)");
    expect(panel).toHaveTextContent("$38.50");
    expect(panel).toHaveTextContent("11 edits");
  });

  it("shows this month and all time alongside it", async () => {
    stubFetch({ listEditors: () => [], trialSubsidy: SUBSIDY });
    render(createElement(AdminEditorsTab));

    const panel = await screen.findByTestId("trial-subsidy");
    expect(panel).toHaveTextContent("This month (2026-08)");
    expect(panel).toHaveTextContent("$14.00");
    expect(panel).toHaveTextContent("$52.50");
  });

  it("states the per-account CEILING, so the exposure is a number and not a worry", async () => {
    // The bound `assertTrialEditBudget` actually enforces: 5 edits x $3.50.
    stubFetch({ listEditors: () => [], trialSubsidy: SUBSIDY });
    render(createElement(AdminEditorsTab));

    const panel = await screen.findByTestId("trial-subsidy");
    expect(panel).toHaveTextContent("5 subsidised edits");
    expect(panel).toHaveTextContent("$3.50");
    expect(panel).toHaveTextContent("$17.50");
  });

  it("renders NOTHING (and does not crash) when the response carries no subsidy block", async () => {
    // An older/partial response must degrade to no panel, not to a blank
    // earnings card — the payout wiring above it is the operational surface.
    stubFetch({ listEditors: () => [], listEarnings: () => [makeEarning()] });
    render(createElement(AdminEditorsTab));

    await screen.findByText("Editor earnings");
    expect(screen.queryByTestId("trial-subsidy")).toBeNull();
  });

  it("renders zeros honestly rather than hiding an empty month", async () => {
    stubFetch({
      listEditors: () => [],
      trialSubsidy: {
        ...SUBSIDY,
        lastMonth: { totalCents: 0, totalCredits: "0.00", jobCount: 0 },
      },
    });
    render(createElement(AdminEditorsTab));

    const panel = await screen.findByTestId("trial-subsidy");
    expect(panel).toHaveTextContent("$0.00");
    expect(panel).toHaveTextContent("0 edits");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * THE WITHDRAWAL QUEUE — the surface the owner's notification email links to.
 *
 * Owner, 2026-08-09: "dont make it automatically then just have it send a
 * notification to my email, have them input their paypal email though".
 *
 * ⛔ The property the copy carries is a SAFETY property, not decoration: an
 * admin who believes "I paid this" sends money will never open PayPal, and the
 * editor is then marked paid and never actually paid.
 */
describe("AdminEditorsTab — editor withdrawal requests", () => {
  it("lists an open request with the amount in BOTH units and a MASKED address", async () => {
    stubFetch({
      listEditors: () => [],
      listWithdrawals: () => [makeWithdrawal()],
    });
    render(<AdminEditorsTab />);

    expect(await screen.findByText("$10.50")).toBeTruthy();
    // 1 credit = $1.00, but an editor earns CREDITS and is paid DOLLARS — a
    // bare figure is read in whichever unit the reader already had in mind.
    expect(screen.getByText("10.50 credits")).toBeTruthy();
    // MASKED. The real address only ever went to the owner's email.
    expect(screen.getByText("ja****@example.com")).toBeTruthy();
    // "Pending"/"Paid", not the old local "Waiting"/"Paid by hand": the tab now
    // renders the SHARED editorWithdrawalStatusLabel that the editor side also
    // uses, so the two surfaces cannot describe one row differently.
    expect(screen.getByText("Pending")).toBeTruthy();
  });

  it("says plainly that Ripple sends nothing automatically", async () => {
    stubFetch({ listEditors: () => [], listWithdrawals: () => [] });
    render(<AdminEditorsTab />);
    await screen.findByText("No withdrawal requests yet.");
    expect(screen.getByText(/Ripple sends nothing automatically/i)).toBeTruthy();
    expect(screen.getByText(/does not send money/i)).toBeTruthy();
  });

  it("'I paid this' POSTs SETTLE and refreshes", async () => {
    const { calls } = stubFetch({
      listEditors: () => [],
      listWithdrawals: () => [makeWithdrawal()],
    });
    render(<AdminEditorsTab />);

    fireEvent.click(await screen.findByRole("button", { name: /i paid this/i }));

    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === "POST" && c.url.includes("/api/admin/editor-withdrawals"),
        ),
      ).toBe(true),
    );
    const post = calls.find(
      (c) => c.method === "POST" && c.url.includes("/api/admin/editor-withdrawals"),
    );
    expect(post?.body).toMatchObject({ requestId: "wr_1", action: "SETTLE" });
  });

  it("the confirmation says the ADMIN paid it, not that Ripple sent it", async () => {
    stubFetch({
      listEditors: () => [],
      listWithdrawals: () => [makeWithdrawal()],
    });
    render(<AdminEditorsTab />);
    fireEvent.click(await screen.findByRole("button", { name: /i paid this/i }));
    expect(
      await screen.findByText(/recorded YOUR payment. Ripple sent nothing/i),
    ).toBeTruthy();
  });

  it("Cancel POSTs CANCEL and says the balance is released", async () => {
    const { calls } = stubFetch({
      listEditors: () => [],
      listWithdrawals: () => [makeWithdrawal()],
      withdrawalResponse: {
        status: 200,
        body: { request: { id: "wr_1", status: "CANCELLED" } },
      },
    });
    render(<AdminEditorsTab />);

    fireEvent.click(await screen.findByRole("button", { name: /^cancel$/i }));

    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === "POST" && c.url.includes("/api/admin/editor-withdrawals"),
        ),
      ).toBe(true),
    );
    const post = calls.find(
      (c) => c.method === "POST" && c.url.includes("/api/admin/editor-withdrawals"),
    );
    expect(post?.body).toMatchObject({ requestId: "wr_1", action: "CANCEL" });
    expect(await screen.findByText(/can request that balance again/i)).toBeTruthy();
  });

  it("a settled request shows no action buttons — terminal is never re-decided", async () => {
    stubFetch({
      listEditors: () => [],
      listWithdrawals: () => [
        makeWithdrawal({ status: "SETTLED", statusLabel: "Paid", settledAt: "2026-08-10T09:00:00.000Z" }),
      ],
    });
    render(<AdminEditorsTab />);

    expect(await screen.findByText("Paid")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /i paid this/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^cancel$/i })).toBeNull();
  });

  it("the optional note rides along on SETTLE", async () => {
    const { calls } = stubFetch({
      listEditors: () => [],
      listWithdrawals: () => [makeWithdrawal()],
    });
    render(<AdminEditorsTab />);

    fireEvent.click(await screen.findByRole("button", { name: /^note$/i }));
    fireEvent.change(await screen.findByLabelText(/Your note/i), {
      target: { value: "PayPal 8XY123" },
    });
    fireEvent.click(screen.getByRole("button", { name: /i paid this/i }));

    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === "POST" && c.url.includes("/api/admin/editor-withdrawals"),
        ),
      ).toBe(true),
    );
    const post = calls.find(
      (c) => c.method === "POST" && c.url.includes("/api/admin/editor-withdrawals"),
    );
    expect(post?.body).toMatchObject({
      requestId: "wr_1",
      action: "SETTLE",
      note: "PayPal 8XY123",
    });
  });

  it("survives a response with NO `requests` key rather than crashing the tab", async () => {
    // `listWithdrawals` omitted ⇒ the stub answers `{}`. The whole tab (editors
    // list, earnings card and all) must still render — a partial response from
    // one section must never take the others down.
    stubFetch({ listEditors: () => [makeRow()] });
    render(<AdminEditorsTab />);
    expect(await screen.findByText("Jamie Editor")).toBeTruthy();
    expect(await screen.findByText("No withdrawal requests yet.")).toBeTruthy();
  });

  it("a failed decision surfaces the server's error banner", async () => {
    stubFetch({
      listEditors: () => [],
      listWithdrawals: () => [makeWithdrawal()],
      withdrawalResponse: {
        status: 409,
        body: { error: "Withdrawal request wr_1 is already SETTLED." },
      },
    });
    render(<AdminEditorsTab />);
    fireEvent.click(await screen.findByRole("button", { name: /i paid this/i }));
    expect(await screen.findByText(/already SETTLED/i)).toBeTruthy();
  });
});


// ═══════════════════════════════════════════════════════════════════════════
/**
 * THE TAX-FORM SECTION. Owner, 2026-08-09: "can I just send them a form through
 * ripple and they have to fill it out and reupload it into ripple and we're
 * good".
 *
 * The two properties worth a test each:
 *   1. ⛔ THE LIST SHOWS PRESENCE, NEVER THE DOCUMENT — no key, no URL until
 *      somebody deliberately asks for one.
 *   2. ⛔ ASKING IS RECORDED, and the admin who asks is TOLD it was recorded.
 *      A silent audit log changes nobody's behaviour.
 */
describe("AdminEditorsTab — editor tax forms", () => {
  const openSpy = () => vi.spyOn(window, "open").mockImplementation(() => null);

  it("lists who has a certificate on file and who does not", async () => {
    stubFetch({
      listEditors: () => [makeRow()],
      listTaxForms: () => [
        makeTaxForm(),
        makeTaxForm({
          editorUserId: "user_2",
          editor: { name: null, email: "nothing@example.com" },
          usPerson: null,
          onFile: false,
          formType: null,
          label: null,
          uploadedAt: null,
        }),
      ],
    });
    render(<AdminEditorsTab />);

    // ⚠️ AWAIT A ROW, NOT THE HEADING COPY. The section's own blurb names
    // "W-8BEN", so awaiting that would resolve before the fetch had landed and
    // every assertion after it would race an empty table.
    expect(await screen.findByText(/Missing: cannot be paid/i)).toBeTruthy();
    // ⚠️ NAMES THE CONSEQUENCE, not just the absence — an admin scanning this
    // table needs to know a missing form is a BLOCKER, not a to-do.
    expect(screen.getByText(/W-8BEN · /)).toBeTruthy();
    expect(screen.getByText(/1 missing/)).toBeTruthy();
  });

  it("says a withdrawal cannot be requested without one", async () => {
    stubFetch({ listEditors: () => [makeRow()], listTaxForms: () => [makeTaxForm()] });
    render(<AdminEditorsTab />);
    const emphasised = await screen.findByText(
      /A withdrawal cannot be requested without one/i,
    );
    // The <strong> above only carries the clause; the WHY is its parent.
    const blurb = emphasised.parentElement;
    expect(blurb?.textContent).toMatch(/before the first payment/i);
    expect(blurb?.textContent).toMatch(/recorded against your account/i);
    expect(blurb?.textContent).toMatch(/never\s*sends them to the IRS/i);
  });

  it("⛔ THE LIST CARRIES NO KEY AND NO URL", async () => {
    stubFetch({ listEditors: () => [makeRow()], listTaxForms: () => [makeTaxForm()] });
    render(<AdminEditorsTab />);
    // Await the ROW (the button only exists once a form is on file), so the
    // scan below runs against a fully-rendered table rather than a spinner.
    await screen.findByRole("button", { name: /open form \(logged\)/i });
    expect(document.body.innerHTML).not.toContain("editor-tax-forms/");
    expect(document.body.innerHTML).not.toContain("X-Amz-Signature");
    expect(document.body.innerHTML).not.toContain("bucket.example");
  });

  it("opening a form POSTs for it, and TELLS the admin it was recorded", async () => {
    const open = openSpy();
    const { calls } = stubFetch({
      listEditors: () => [makeRow()],
      listTaxForms: () => [makeTaxForm()],
    });
    render(<AdminEditorsTab />);

    fireEvent.click(
      await screen.findByRole("button", { name: /open form \(logged\)/i }),
    );

    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === "POST" && c.url.includes("/api/admin/editor-tax-forms"),
        ),
      ).toBe(true),
    );
    const post = calls.find(
      (c) => c.method === "POST" && c.url.includes("/api/admin/editor-tax-forms"),
    );
    expect(post?.body).toEqual({ editorUserId: "user_1" });

    const banner = await screen.findByRole("alert");
    expect(banner.textContent).toMatch(/recorded against your account/i);
    // The document itself opens in a new tab — the signed URL expires in two
    // minutes and the admin must not lose this page to it.
    expect(open).toHaveBeenCalledWith(
      "https://bucket.example/signed?X-Amz-Signature=z",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("shows WHO has opened that editor's documents, including the read just made", async () => {
    openSpy();
    stubFetch({ listEditors: () => [makeRow()], listTaxForms: () => [makeTaxForm()] });
    render(<AdminEditorsTab />);
    fireEvent.click(
      await screen.findByRole("button", { name: /open form \(logged\)/i }),
    );
    expect(await screen.findByText(/owner@rippleugc\.com/)).toBeTruthy();
    expect(
      screen.getByText(/Who has opened jamie@example\.com/i),
    ).toBeTruthy();
  });

  it("⚠️ SHOUTS when the access log could not be written", async () => {
    // An unrecorded read of a tax document has to be visible, not silent.
    openSpy();
    stubFetch({
      listEditors: () => [makeRow()],
      listTaxForms: () => [makeTaxForm()],
      taxRetrieveResponse: {
        status: 200,
        body: {
          formId: "tf_1",
          label: "W-8BEN",
          downloadUrl: "https://bucket.example/signed?X-Amz-Signature=z",
          expiresInSeconds: 120,
          logged: false,
          accesses: [],
        },
      },
    });
    render(<AdminEditorsTab />);
    fireEvent.click(
      await screen.findByRole("button", { name: /open form \(logged\)/i }),
    );
    const banner = await screen.findByRole("alert");
    expect(banner.textContent).toMatch(/could NOT be written/i);
  });

  it("offers NO open button for an editor with no form", async () => {
    stubFetch({
      listEditors: () => [makeRow()],
      listTaxForms: () => [makeTaxForm({ onFile: false, label: null, uploadedAt: null })],
    });
    render(<AdminEditorsTab />);
    await screen.findByText(/Missing: cannot be paid/i);
    expect(screen.queryByRole("button", { name: /open form/i })).toBeNull();
  });

  it("surfaces a refused retrieval instead of opening nothing silently", async () => {
    const open = openSpy();
    stubFetch({
      listEditors: () => [makeRow()],
      listTaxForms: () => [makeTaxForm()],
      taxRetrieveResponse: {
        status: 404,
        body: { error: "No tax form is on file for that editor." },
      },
    });
    render(<AdminEditorsTab />);
    fireEvent.click(
      await screen.findByRole("button", { name: /open form \(logged\)/i }),
    );
    expect(await screen.findByText(/No tax form is on file/i)).toBeTruthy();
    expect(open).not.toHaveBeenCalled();
  });

  it("survives a route that answers without an `editors` key", async () => {
    // Same defensiveness the withdrawals and earnings sections already apply.
    stubFetch({ listEditors: () => [makeRow()] });
    render(<AdminEditorsTab />);
    expect(
      await screen.findByText(/No editors have set up a payout account yet/i),
    ).toBeTruthy();
  });
});

/**
 * ═══ THE OTHER HALF OF THE FEATURE (owner, 2026-08-15) ═════════════════════
 * *"for the application there should be questions"*. Collecting the answers is
 * worth nothing if the person deciding never sees them: an Approve button next
 * to a name and an email is a decision made blind. These pin that the answers
 * REACH this screen, that the links are safe to click, and that the panel opens
 * itself for the rows that need a decision.
 */
describe("AdminEditorsTab — the application is on the review screen", () => {
  const APPLICATION = {
    portfolioUrls: [
      "https://drive.google.com/drive/folders/1a2b3c",
      "https://www.youtube.com/@noa.edits",
    ],
    yearsEditing: "THREE_TO_FIVE",
    software: ["CAPCUT", "OTHER"],
    softwareOther: "Alight Motion",
    weeklyVideoCapacity: 8,
    turnaround: "ONE_TO_TWO_DAYS",
    discordHandle: "noa.edits",
    niches: "fitness, talking-head",
    timezone: "Europe/Lisbon",
    notes: "Happy to take a paid test edit.",
  };

  function applicant(overrides: Partial<EditorRow> = {}): EditorRow {
    return makeRow({
      id: "ep_pending",
      userId: "u_pending",
      approvedAt: null,
      applicationAnswers: APPLICATION,
      portfolioUrl: APPLICATION.portfolioUrls[0],
      weeklyVideoCapacity: APPLICATION.weeklyVideoCapacity,
      user: { name: "Noa Ferreira", email: "noa@example.com" },
      ...overrides,
    });
  }

  it("shows a pending applicant's answers WITHOUT anyone having to click", async () => {
    stubFetch({ listEditors: () => [applicant()] });
    render(<AdminEditorsTab />);

    // Material behind a click is material that does not get read, and this is
    // the one queue where reading before deciding is the whole job.
    expect(await screen.findByTestId("editor-application-ep_pending")).toBeTruthy();
    const panel = screen.getByTestId("editor-application-ep_pending");
    // "3 to 5 years" — production de-dashed this label (546d3b3fb); the option
    // list in lib/editor/application.ts is the source of truth.
    expect(panel.textContent).toMatch(/3 to 5 years/);
    expect(panel.textContent).toMatch(/CapCut/);
    // "Other" resolves to what they typed, never the raw enum.
    expect(panel.textContent).toMatch(/Alight Motion/);
    expect(panel.textContent).not.toMatch(/OTHER/);
    expect(panel.textContent).toMatch(/8 videos \/ week/);
    expect(panel.textContent).toMatch(/1 to 2 days/);
    expect(panel.textContent).toMatch(/noa\.edits/);
    expect(panel.textContent).toMatch(/fitness, talking-head/);
    expect(panel.textContent).toMatch(/Europe\/Lisbon/);
    expect(panel.textContent).toMatch(/paid test edit/);
  });

  it("⛔ every portfolio link is a NEW TAB with rel=noopener noreferrer", async () => {
    stubFetch({ listEditors: () => [applicant()] });
    render(<AdminEditorsTab />);

    const panel = await screen.findByTestId("editor-application-ep_pending");
    const links = Array.from(panel.querySelectorAll("a"));
    expect(links).toHaveLength(2);
    for (const a of links) {
      // These are URLs a STRANGER typed and the OWNER clicks. `noopener` is
      // what stops the opened page reaching back through `window.opener`.
      expect(a.getAttribute("target")).toBe("_blank");
      expect(a.getAttribute("rel")).toBe("noopener noreferrer");
      expect(a.getAttribute("href")).toMatch(/^https:\/\//);
    }
  });

  it("⛔ refuses to render a stored non-http link as a clickable anchor", async () => {
    // Defence in depth: the boundary already refuses these, but this component
    // renders BLOBS, and a blob is data — it may predate any given validator.
    stubFetch({
      listEditors: () => [
        applicant({
          applicationAnswers: {
            ...APPLICATION,
            portfolioUrls: ["javascript:alert(1)", "https://ok.example/reel"],
          },
        }),
      ],
    });
    render(<AdminEditorsTab />);

    const panel = await screen.findByTestId("editor-application-ep_pending");
    const hrefs = Array.from(panel.querySelectorAll("a")).map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(["https://ok.example/reel"]);
    // And it SAYS one was dropped — a shorter list with no explanation would
    // have the reviewer judging an application they cannot see all of.
    expect(panel.textContent).toMatch(/not http\(s\)/i);
  });

  it("puts the first link and the capacity ON the row, before any expansion", async () => {
    stubFetch({ listEditors: () => [applicant()] });
    render(<AdminEditorsTab />);

    const portfolio = await screen.findByRole("link", { name: /portfolio/i });
    expect(portfolio.getAttribute("href")).toBe(APPLICATION.portfolioUrls[0]);
    expect(portfolio.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.getByText("8/wk")).toBeTruthy();
  });

  it("collapses and re-opens on the row's own control", async () => {
    stubFetch({ listEditors: () => [applicant()] });
    render(<AdminEditorsTab />);

    // ⚠️ RE-QUERIED after every click, never held across one. Collapsing
    // unmounts the panel `<tr>` inside the same row Fragment, and a node
    // captured before that is not guaranteed to be the node React kept.
    const toggle = () => screen.getByTestId("editor-application-toggle-ep_pending");
    await screen.findByTestId("editor-application-toggle-ep_pending");
    expect(toggle().getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(toggle());
    await waitFor(() =>
      expect(screen.queryByTestId("editor-application-ep_pending")).toBeNull(),
    );
    expect(toggle().getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle());
    expect(await screen.findByTestId("editor-application-ep_pending")).toBeTruthy();
  });

  it("an ADMIN-added editor gets no panel and no toggle at all", async () => {
    // `makeRow()` is an approved editor with no application — exactly the
    // ADMIN_DIRECT case. An empty panel would be worse than none.
    stubFetch({ listEditors: () => [makeRow()] });
    render(<AdminEditorsTab />);

    await screen.findByText("jamie@example.com");
    expect(screen.queryByTestId("editor-application-toggle-ep_1")).toBeNull();
    expect(screen.queryByTestId("editor-application-ep_1")).toBeNull();
  });

  it("keeps a REVOKED editor's application readable, but shut", async () => {
    stubFetch({
      listEditors: () => [
        applicant({
          id: "ep_revoked",
          approvedAt: "2026-05-01T00:00:00.000Z",
          active: false,
        }),
      ],
    });
    render(<AdminEditorsTab />);

    const toggle = await screen.findByTestId("editor-application-toggle-ep_revoked");
    // No decision is outstanding, so it does not open itself…
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    // …but the record the decision was made on is still there.
    fireEvent.click(toggle);
    expect(await screen.findByTestId("editor-application-ep_revoked")).toBeTruthy();
  });

  it("still shows Approve and Decline next to the answers", async () => {
    stubFetch({ listEditors: () => [applicant()] });
    render(<AdminEditorsTab />);

    // The panel is an ADDITION to the queue, not a replacement for it.
    expect(await screen.findByTestId("editor-approve-ep_pending")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^decline$/i })).toBeTruthy();
    expect(screen.getByTestId("editors-pending-count").textContent).toMatch(
      /1 waiting for approval/i,
    );
  });
});


it("shows complete liability totals independently from a capped activity list", async () => {
  stubFetch({listEditors:()=>[],listWithdrawals:()=>[],liabilities:{totals:{outstandingCents:13000,reservedCents:1500,availableCents:11500,paidCents:2000},editors:[{editorUserId:"editor-a",name:"Liability Editor",email:"liability@example.invalid",outstandingCents:13000,reservedCents:1500,availableCents:11500,paidCents:2000}]}});
  render(<AdminEditorsTab/>);
  const balances=await screen.findByTestId("editor-liabilities");
  expect(balances).toHaveTextContent("Total owed");
  expect(balances).toHaveTextContent("$130.00");
  expect(balances).toHaveTextContent("$15.00");
  expect(balances).toHaveTextContent("$115.00");
  expect(balances).toHaveTextContent("Liability Editor");
  expect(await screen.findByText("No withdrawal requests yet.")).toBeTruthy();
});
