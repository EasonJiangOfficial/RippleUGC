// @vitest-environment jsdom
/**
 * components/editor/__tests__/editor-earnings-view.component.test.tsx
 *
 * THE EDITOR'S OWN MONEY SCREEN — rendered, not described.
 *
 * Owner, 2026-08-09: "dont make it automatically then just have it send a
 * notification to my email, have them input their paypal email though". Earlier
 * the same day: "minimum threshold is 10 credits".
 *
 * ═══ THE HEADLINE CONTRACT: THIS SCREEN MUST NEVER IMPLY MONEY IS SENDING ══
 * Requesting a withdrawal emails the owner; the owner PayPals the editor BY
 * HAND, whenever he gets to it. An editor who reads "withdraw" as "the money is
 * on its way" will chase a payment that was never scheduled — and will
 * reasonably conclude Ripple lost it. So the copy is asserted here, as text,
 * not as a class name.
 *
 * ═══ THE SECOND CONTRACT: BOTH UNITS, EVERY TIME ═══════════════════════════
 * 1 credit = $1.00, so "10.50" is ten dollars fifty — but an editor earns 3.5
 * CREDITS per edit and is paid DOLLARS. A bare figure is read in whichever unit
 * the reader already had in mind.
 *
 * ⚠️ NO NETWORK. `fetch` is stubbed; no route, no provider, no money.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import {
  EditorEarningsView,
  type EditorTaxFormStatusDto,
  type EditorWithdrawalSummaryDto,
} from "@/components/editor/EditorEarningsView";

function summary(
  overrides: Partial<EditorWithdrawalSummaryDto> = {},
): EditorWithdrawalSummaryDto {
  return {
    availableCents: 1400,
    availableCredits: "14.00",
    recordedCents: 1400,
    committedCents: 0,
    minimumCents: 1000,
    shortfallCents: 0,
    canRequest: true,
    hasDestination: true,
    paypalEmailMasked: "ed****@example.com",
    // The default fixture is an editor who is fully set up — the tax gate is a
    // NEW blocker (owner 2026-08-09) and defaulting it to "unsatisfied" would
    // silently turn every pre-existing assertion in this file into a test of
    // the blocked state.
    usPerson: false,
    hasTaxForm: true,
    taxFormLabel: "W-8BEN",
    taxFormFiledAt: "2026-08-10T00:00:00.000Z",
    // The DISCORD gate (owner 2026-08-14) defaults to SATISFIED for exactly the
    // reason the tax gate above does: it is a new blocker in front of every
    // pre-existing assertion in this file, and defaulting it closed would
    // convert all of them into tests of the blocked state. Its own behaviour —
    // "not a member" vs "we could not check" — has its own describe block.
    discord: {
      allowed: true,
      reason: "member",
      message: "You're in the Ripple Discord, so withdrawals are open to you.",
      joinUrl: "https://discord.gg/KCC4QztBh",
      actionLabel: "Open Discord",
      userActionable: false,
    },
    openRequest: null,
    // ⚠️ EVERY test in this file renders the whole component, which now maps
    // `summary.history` unconditionally — an omitted field here would crash
    // every one of them, not just the ones about history.
    history: [],
    ...overrides,
  };
}

const W8BEN_LINK = {
  formType: "W8BEN",
  label: "W-8BEN",
  blankFormUrl: "https://www.irs.gov/pub/irs-pdf/fw8ben.pdf",
  instructionsUrl: "https://www.irs.gov/pub/irs-pdf/iw8ben.pdf",
  aboutUrl: "https://www.irs.gov/forms-pubs/about-form-w-8-ben",
  who: "An individual who is not a US person.",
};

const W8BENE_LINK = {
  formType: "W8BENE",
  label: "W-8BEN-E",
  blankFormUrl: "https://www.irs.gov/pub/irs-pdf/fw8bene.pdf",
  instructionsUrl: "https://www.irs.gov/pub/irs-pdf/iw8bene.pdf",
  aboutUrl: "https://www.irs.gov/forms-pubs/about-form-w-8-ben-e",
  who: "A company or other entity that is not a US person.",
};

function taxStatus(
  overrides: Partial<EditorTaxFormStatusDto> = {},
): EditorTaxFormStatusDto {
  return {
    usPerson: false,
    requiredFormType: "W8BEN",
    allowedFormTypes: ["W8BEN", "W8BENE"],
    forms: [W8BEN_LINK, W8BENE_LINK],
    onFile: true,
    filedFormType: "W8BEN",
    filedLabel: "W-8BEN",
    filedAt: "2026-08-10T00:00:00.000Z",
    satisfied: true,
    filedFormMismatch: false,
    maxBytes: 25 * 1024 * 1024,
    ...overrides,
  };
}

function stubFetch(opts: {
  summary: () => EditorWithdrawalSummaryDto;
  tax?: () => EditorTaxFormStatusDto;
  postWithdrawal?: { status: number; body: Record<string, unknown> };
  putAccount?: { status: number; body: Record<string, unknown> };
  putTax?: { status: number; body: Record<string, unknown> };
  presign?: { status: number; body: Record<string, unknown> };
  putStorage?: { status: number };
  confirmTax?: { status: number; body: Record<string, unknown> };
  orgCharge?: { orgs: unknown[] };
}) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const fetchMock = vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const href = String(url);
    // ⚠️ The storage PUT sends a File, not JSON — parsing it would throw.
    const body =
      init?.body && typeof init.body === "string"
        ? JSON.parse(init.body)
        : undefined;
    calls.push({ method, url: href, body });

    // ⚠️ ROUTED BY URL, NOT ONLY BY METHOD. The view now loads TWO endpoints,
    // and answering both with the withdrawal summary would hand the tax card a
    // shape it does not have.
    if (method === "GET") {
      if (href.includes("/api/editor/org-charge")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve(opts.orgCharge ?? { orgs: [] }),
        });
      }
      const payload = href.includes("/api/editor/tax-form")
        ? (opts.tax ?? taxStatus)()
        : opts.summary();
      return Promise.resolve({ ok: true, json: () => Promise.resolve(payload) });
    }

    if (href.includes("/api/editor/tax-form/upload-url")) {
      const r =
        opts.presign ?? {
          status: 200,
          body: {
            uploadId: "tf_1",
            uploadUrl: "https://storage.example/put?sig=x",
            formType: "W8BEN",
            contentType: "application/pdf",
            contentLength: 1234,
          },
        };
      return Promise.resolve({
        ok: r.status < 300,
        status: r.status,
        json: () => Promise.resolve(r.body),
      });
    }
    if (href.startsWith("https://storage.example")) {
      const r = opts.putStorage ?? { status: 200 };
      return Promise.resolve({ ok: r.status < 300, status: r.status });
    }
    if (href.includes("/api/editor/tax-form")) {
      const r =
        method === "PUT"
          ? (opts.putTax ?? { status: 200, body: taxStatus() })
          : (opts.confirmTax ?? { status: 201, body: { filed: true, ...taxStatus() } });
      return Promise.resolve({
        ok: r.status < 300,
        status: r.status,
        json: () => Promise.resolve(r.body),
      });
    }

    if (method === "POST") {
      const r =
        opts.postWithdrawal ?? {
          status: 201,
          body: {
            request: {
              id: "wr_1",
              amountCents: 1400,
              amountCredits: "14.00",
              status: "REQUESTED",
              paypalEmailMasked: "ed****@example.com",
              requestedAt: "2026-08-09T12:00:00.000Z",
            },
            ownerNotified: true,
          },
        };
      return Promise.resolve({
        ok: r.status < 300,
        status: r.status,
        json: () => Promise.resolve(r.body),
      });
    }
    const r =
      opts.putAccount ?? {
        status: 200,
        body: { configured: true, paypalEmailMasked: "ne****@example.com" },
      };
    return Promise.resolve({
      ok: r.status < 300,
      status: r.status,
      json: () => Promise.resolve(r.body),
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("the balance", () => {
  it("shows the amount in DOLLARS and in CREDITS, and names the rate", async () => {
    stubFetch({ summary: () => summary() });
    render(<EditorEarningsView />);
    expect(await screen.findByText("$14.00")).toBeTruthy();
    expect(screen.getByText(/14\.00 credits · 1 credit = \$1\.00/)).toBeTruthy();
  });

  it("NAMES THE SHORTFALL when the editor is under 10 credits", async () => {
    // "Below the minimum" makes the editor go and work out how much more they
    // need. The number is the whole content of the message.
    stubFetch({
      summary: () =>
        summary({
          availableCents: 700,
          availableCredits: "7.00",
          shortfallCents: 300,
          canRequest: false,
        }),
    });
    render(<EditorEarningsView />);
    expect(await screen.findByText("$7.00")).toBeTruthy();
    // The shortfall and the floor are both rendered.
    const card = screen.getByText(/more to go/i);
    expect(card.textContent).toContain("$10.00");
    expect(card.textContent).toContain("$3.00");
  });

  it("disables the request button below the minimum", async () => {
    stubFetch({
      summary: () =>
        summary({
          availableCents: 700,
          availableCredits: "7.00",
          shortfallCents: 300,
          canRequest: false,
        }),
    });
    render(<EditorEarningsView />);
    const button = await screen.findByRole("button", { name: /request \$7\.00/i });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it("disables the request button when no PayPal address is on file", async () => {
    stubFetch({
      summary: () =>
        summary({ hasDestination: false, paypalEmailMasked: null, canRequest: false }),
    });
    render(<EditorEarningsView />);
    const button = await screen.findByRole("button", { name: /request/i });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("⛔ the copy never implies money is sending", () => {
  it("says requesting does not send money", async () => {
    stubFetch({ summary: () => summary() });
    render(<EditorEarningsView />);
    expect(
      await screen.findByText(/Requesting does not send money/i),
    ).toBeTruthy();
    expect(screen.getByText(/pays your Wise \/ PayPal by hand/i)).toBeTruthy();
  });

  it("the confirmation says they have been ASKED to pay, and that it is not instant", async () => {
    stubFetch({ summary: () => summary() });
    render(<EditorEarningsView />);
    fireEvent.click(await screen.findByRole("button", { name: /request \$14\.00/i }));
    const banner = await screen.findByRole("alert");
    expect(banner.textContent).toMatch(/has been asked to pay you/i);
    expect(banner.textContent).toMatch(/not instant/i);
    // ⛔ And it must NOT claim the money is on its way.
    expect(banner.textContent).not.toMatch(/on its way|sending|sent to you/i);
  });

  it("an OPEN request explains the one-at-a-time rule instead of offering another", async () => {
    stubFetch({
      summary: () =>
        summary({
          openRequest: {
            id: "wr_1",
            amountCents: 1050,
            amountCredits: "10.50",
            // STORED vs SHOWN — the owner reads "Pending" (2026-08-14) while
            // the database still holds REQUESTED. The label is serialised by
            // the route, never re-derived in the component.
            status: "REQUESTED",
            statusLabel: "Pending",
            paypalEmailMasked: "ed****@example.com",
            requestedAt: "2026-08-09T12:00:00.000Z",
          },
        }),
    });
    render(<EditorEarningsView />);
    expect(await screen.findByText(/You have asked for \$10\.50/)).toBeTruthy();
    expect(screen.getByText(/one request open at a time/i)).toBeTruthy();
    // No second "Request" button while one is open.
    expect(screen.queryByRole("button", { name: /^request /i })).toBeNull();
  });
});

describe("the payout destination", () => {
  it("shows the address MASKED, even to its owner", async () => {
    stubFetch({ summary: () => summary() });
    render(<EditorEarningsView />);
    expect(await screen.findByText("ed****@example.com")).toBeTruthy();
    // The full address is never in the DOM because the server never sends it.
    expect(document.body.textContent).not.toContain("editor@example.com");
  });

  it("PUTs the new address and reports the mask back", async () => {
    const { calls } = stubFetch({ summary: () => summary() });
    render(<EditorEarningsView />);

    fireEvent.click(await screen.findByRole("button", { name: /change/i }));
    fireEvent.change(screen.getByLabelText(/Your PayPal email/i), {
      target: { value: "new@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    const put = calls.find((c) => c.method === "PUT");
    expect(put?.url).toContain("/api/editor/payout-account");
    expect(put?.body).toEqual({ payoutMethod: "PAYPAL", payoutEmail: "new@example.com" });
    expect(await screen.findByText(/ne\*\*\*\*@example\.com/)).toBeTruthy();
  });

  it("⛔ the PUT body carries ONLY the address — no userId a server could trust", async () => {
    // The route ignores a body userId anyway (asserted in its own test), but a
    // client that never sends one cannot be the thing that teaches somebody to
    // start reading it.
    const { calls } = stubFetch({ summary: () => summary({ hasDestination: false, paypalEmailMasked: null }) });
    render(<EditorEarningsView />);
    fireEvent.change(await screen.findByLabelText(/Your PayPal email/i), {
      target: { value: "me@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    const put = calls.find((c) => c.method === "PUT");
    expect(Object.keys(put?.body as object)).toEqual(["payoutMethod", "payoutEmail"]);
  });

  it("surfaces the SERVER's rejection instead of pretending it saved", async () => {
    // The browser's own `type="email"` check is not the gate — `parsePayPalEmail`
    // on the server is deliberately stricter (it refuses `a@b`, which the
    // browser accepts). So the case that matters is a value the browser lets
    // through and the server refuses.
    stubFetch({
      summary: () => summary(),
      putAccount: {
        status: 400,
        body: { error: "That does not look like an email address." },
      },
    });
    render(<EditorEarningsView />);
    fireEvent.click(await screen.findByRole("button", { name: /change/i }));
    fireEvent.change(screen.getByLabelText(/Your PayPal email/i), {
      target: { value: "someone@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
    expect(
      await screen.findByText(/does not look like an email address/i),
    ).toBeTruthy();
    // ⛔ And the form is still open — a rejected save must not look accepted.
    expect(screen.getByLabelText(/Your PayPal email/i)).toBeTruthy();
  });

  it("warns that a typo sends the money to somebody else", async () => {
    stubFetch({ summary: () => summary() });
    render(<EditorEarningsView />);
    expect(
      await screen.findByText(/a typo\s*means somebody else gets your money/i),
    ).toBeTruthy();
  });
});

describe("failure handling", () => {
  it("surfaces a refused withdrawal rather than a silent no-op", async () => {
    stubFetch({
      summary: () => summary(),
      postWithdrawal: {
        status: 409,
        body: { error: "You already have a withdrawal request waiting to be paid." },
      },
    });
    render(<EditorEarningsView />);
    fireEvent.click(await screen.findByRole("button", { name: /request \$14\.00/i }));
    expect(await screen.findByText(/already have a withdrawal request/i)).toBeTruthy();
  });
});


// ═══════════════════════════════════════════════════════════════════════════
/**
 * THE TAX CARD (owner 2026-08-09: "can I just send them a form through ripple
 * and they have to fill it out and reupload it into ripple and we're good").
 *
 * Two properties matter more than anything else on this card:
 *   1. THE BLANK FORM COMES FROM THE IRS, not from Ripple. A fabricated tax
 *      form would mean an editor signs something that is not the IRS's.
 *   2. THE UPLOADED DOCUMENT IS NEVER SHOWN BACK — no link, no key, no
 *      preview, not even to the person who uploaded it.
 */
describe("the tax form card", () => {
  it("explains WHY a Filipino editor is being asked for an IRS form", async () => {
    // Without this, the reasonable reading is "you want me to pay US tax".
    stubFetch({ summary: () => summary(), tax: () => taxStatus() });
    render(<EditorEarningsView />);
    const card = await screen.findByText(/certifies you are/i);
    expect(card.textContent).toMatch(/W-8BEN/);
    expect(card.textContent).toMatch(/not.*a US person/i);
    expect(card.textContent).toMatch(/never sent to the IRS/i);
    expect(card.textContent).toMatch(/before.*your first payment/i);
  });

  it("⛔ links the IRS's OWN pdf — Ripple hosts no form", async () => {
    stubFetch({ summary: () => summary(), tax: () => taxStatus() });
    render(<EditorEarningsView />);
    const link = (await screen.findByRole("link", {
      name: /Form W-8BEN \(PDF, from the IRS\)/i,
    })) as HTMLAnchorElement;
    expect(link.href).toBe("https://www.irs.gov/pub/irs-pdf/fw8ben.pdf");
    expect(new URL(link.href).hostname).toBe("www.irs.gov");
    // And it says so, so nobody thinks Ripple filled anything in.
    expect(
      screen.getByText(/Ripple does not host or fill\s*in tax forms/i),
    ).toBeTruthy();
  });

  it("offers W-8BEN-E beside it for an editor who invoices through a company", async () => {
    stubFetch({ summary: () => summary(), tax: () => taxStatus() });
    render(<EditorEarningsView />);
    const link = (await screen.findByRole("link", {
      name: /Form W-8BEN-E \(PDF, from the IRS\)/i,
    })) as HTMLAnchorElement;
    expect(link.href).toBe("https://www.irs.gov/pub/irs-pdf/fw8bene.pdf");
  });

  it("serves the W-9 instead when the editor says they ARE a US person", async () => {
    stubFetch({
      summary: () => summary({ usPerson: true, taxFormLabel: "W-9" }),
      tax: () =>
        taxStatus({
          usPerson: true,
          requiredFormType: "W9",
          allowedFormTypes: ["W9"],
          forms: [
            {
              formType: "W9",
              label: "W-9",
              blankFormUrl: "https://www.irs.gov/pub/irs-pdf/fw9.pdf",
              instructionsUrl: "https://www.irs.gov/pub/irs-pdf/iw9.pdf",
              aboutUrl: "https://www.irs.gov/forms-pubs/about-form-w-9",
              who: "A US person (US citizen, resident, or US-formed entity).",
            },
          ],
          filedFormType: "W9",
          filedLabel: "W-9",
        }),
    });
    render(<EditorEarningsView />);
    const link = (await screen.findByRole("link", {
      name: /Form W-9 \(PDF, from the IRS\)/i,
    })) as HTMLAnchorElement;
    expect(link.href).toBe("https://www.irs.gov/pub/irs-pdf/fw9.pdf");
    expect(screen.queryByRole("link", { name: /W-8BEN/i })).toBeNull();
  });

  it("asks THE ONE QUESTION when it has not been answered, and PUTs the answer", async () => {
    const { calls } = stubFetch({
      summary: () => summary({ usPerson: null, hasTaxForm: false, canRequest: false }),
      tax: () =>
        taxStatus({
          usPerson: null,
          requiredFormType: null,
          allowedFormTypes: [],
          forms: [],
          onFile: false,
          filedFormType: null,
          filedLabel: null,
          filedAt: null,
          satisfied: false,
        }),
    });
    render(<EditorEarningsView />);
    // One persistent segmented control in every state (owner 2026-08-14:
    // "Just have a selector: yes U.S. person or non-U.S. person") — the
    // options are radios, not the old pair of plain buttons.
    fireEvent.click(
      await screen.findByRole("radio", { name: /Non-US person/i }),
    );
    await waitFor(() =>
      expect(
        calls.some(
          (c) => c.method === "PUT" && c.url.includes("/api/editor/tax-form"),
        ),
      ).toBe(true),
    );
    const put = calls.find(
      (c) => c.method === "PUT" && c.url.includes("/api/editor/tax-form"),
    );
    expect(put?.body).toEqual({ usPerson: false });
  });

  it("does not offer a blank form before the question is answered", async () => {
    // Serving a W-8BEN to someone who has not said they are foreign is Ripple
    // taking a position on their status. It must follow their answer.
    stubFetch({
      summary: () => summary({ usPerson: null, hasTaxForm: false, canRequest: false }),
      tax: () =>
        taxStatus({
          usPerson: null,
          requiredFormType: null,
          allowedFormTypes: [],
          forms: [],
          onFile: false,
          satisfied: false,
        }),
    });
    render(<EditorEarningsView />);
    await screen.findByText(/Are you a US person\?/i);
    expect(screen.queryByRole("link", { name: /from the IRS/i })).toBeNull();
    expect(screen.queryByLabelText(/Upload your signed tax form/i)).toBeNull();
  });

  it("presign → storage PUT → confirm, and the confirm carries the opaque uploadId", async () => {
    const { calls } = stubFetch({
      summary: () => summary({ hasTaxForm: false, canRequest: false }),
      tax: () => taxStatus({ onFile: false, satisfied: false, filedAt: null }),
    });
    render(<EditorEarningsView />);

    const input = (await screen.findByLabelText(
      /Upload your signed tax form/i,
    )) as HTMLInputElement;
    const file = new File(["%PDF-1.4"], "signed.pdf", { type: "application/pdf" });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() =>
      expect(
        calls.some((c) => c.url.includes("/api/editor/tax-form/upload-url")),
      ).toBe(true),
    );
    const presign = calls.find((c) =>
      c.url.includes("/api/editor/tax-form/upload-url"),
    );
    // ⛔ NO FILENAME IN THE PRESIGN BODY. The filename would name the person in
    // the storage key, and the key is the secret.
    expect(Object.keys(presign?.body as object).sort()).toEqual([
      "contentType",
      "formType",
      "sizeBytes",
    ]);

    await waitFor(() =>
      expect(calls.some((c) => c.url.startsWith("https://storage.example"))).toBe(
        true,
      ),
    );
    const confirm = calls.find(
      (c) =>
        c.method === "POST" &&
        c.url.endsWith("/api/editor/tax-form") &&
        c.body !== undefined,
    );
    // ⛔ THE CONFIRM CARRIES AN OPAQUE ID, NEVER A STORAGE KEY.
    expect(confirm?.body).toEqual({ uploadId: "tf_1" });
    expect(JSON.stringify(confirm?.body)).not.toContain("editor-tax-forms");
  });

  it("surfaces a refused upload instead of claiming the form is on file", async () => {
    stubFetch({
      summary: () => summary({ hasTaxForm: false, canRequest: false }),
      tax: () => taxStatus({ onFile: false, satisfied: false, filedAt: null }),
      presign: {
        status: 400,
        body: { error: "Send the signed form as a PDF, or a clear photo of it." },
      },
    });
    render(<EditorEarningsView />);
    const input = (await screen.findByLabelText(
      /Upload your signed tax form/i,
    )) as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File(["x"], "a.txt", { type: "text/plain" })] },
    });
    expect(await screen.findByText(/Send the signed form as a PDF/i)).toBeTruthy();
  });

  it("⛔ NEVER shows the uploaded document back — no link, no key, no preview", async () => {
    stubFetch({ summary: () => summary(), tax: () => taxStatus() });
    render(<EditorEarningsView />);
    expect(await screen.findByText(/W-8BEN on file/i)).toBeTruthy();
    // The status card says a form is on file…
    expect(
      screen.getByText(/does not show it back to you/i),
    ).toBeTruthy();
    // …and NOTHING in the DOM points at storage.
    expect(document.body.innerHTML).not.toContain("editor-tax-forms");
    expect(document.body.innerHTML).not.toContain("amazonaws.com");
    const links = screen.getAllByRole("link") as HTMLAnchorElement[];
    // Every link on the page is an IRS one. A download of their own document
    // would be a link that is not.
    expect(links.length).toBeGreaterThan(0);
    for (const a of links) {
      expect(new URL(a.href).hostname).toBe("www.irs.gov");
    }
  });

  it("tells an editor with no form that withdrawals are BLOCKED, not merely pending", async () => {
    stubFetch({
      summary: () => summary({ hasTaxForm: false, canRequest: false, taxFormLabel: null }),
      tax: () => taxStatus({ onFile: false, satisfied: false, filedAt: null }),
    });
    render(<EditorEarningsView />);
    expect(
      await screen.findByText(/withdrawals stay\s*blocked until it is/i),
    ).toBeTruthy();
    const button = await screen.findByRole("button", { name: /request \$14\.00/i });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it("asks for the matching form after the residency answer changes, without unfiling the old one", async () => {
    stubFetch({
      summary: () => summary({ usPerson: true }),
      tax: () =>
        taxStatus({
          usPerson: true,
          requiredFormType: "W9",
          allowedFormTypes: ["W9"],
          forms: [
            {
              formType: "W9",
              label: "W-9",
              blankFormUrl: "https://www.irs.gov/pub/irs-pdf/fw9.pdf",
              instructionsUrl: "https://www.irs.gov/pub/irs-pdf/iw9.pdf",
              aboutUrl: "https://www.irs.gov/forms-pubs/about-form-w-9",
              who: "A US person (US citizen, resident, or US-formed entity).",
            },
          ],
          filedFormMismatch: true,
        }),
    });
    render(<EditorEarningsView />);
    expect(
      await screen.findByText(/upload the form that matches your new answer/i),
    ).toBeTruthy();
    // The old certificate is still recorded — payments were made under it.
    expect(screen.getByText(/W-8BEN on file/i)).toBeTruthy();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * THE DISCORD GATE ON SCREEN (owner 2026-08-14).
 *
 * The property under test is NOT "a blocked editor sees a message" — it is that
 * the screen says the RIGHT one. "Join the Discord" shown to somebody who has
 * already joined, because OUR bot token is missing, is a false accusation
 * attached to their pay, and a "Join" button they can click changes nothing.
 */
describe("the Discord gate", () => {
  const NOT_A_MEMBER = {
    allowed: false,
    reason: "not_in_guild",
    message: "Join the Ripple Discord with the account you connected, then request your withdrawal.",
    joinUrl: "https://discord.gg/KCC4QztBh",
    actionLabel: "Join the Discord",
    userActionable: true,
  };
  /**
   * `unreachable` — Discord is down, or our egress is. A genuine indeterminate
   * answer, which closes the money gate. Since 2026-08-29 `not_configured`
   * behaves identically here (see its case below), but both are kept: they
   * reach this screen through different server reasoning.
   */
  const CANNOT_CHECK = {
    allowed: false,
    reason: "unreachable",
    message: "We couldn't reach Discord to confirm your membership, so we can't open the withdrawal yet. Nothing you did.",
    joinUrl: "https://discord.gg/KCC4QztBh",
    actionLabel: "Join the Discord",
    userActionable: false,
  };
  /** No usable bot token ⇒ we cannot verify anyone, so nobody is paid. */
  const NOT_CONFIGURED = {
    allowed: false,
    reason: "not_configured",
    message: "Withdrawals are temporarily unavailable: the Discord check isn't set up on our side yet. Nothing you did.",
    joinUrl: "https://discord.gg/KCC4QztBh",
    actionLabel: "Join the Discord",
    userActionable: false,
  };

  it("is INVISIBLE when the editor is in the guild", async () => {
    stubFetch({ summary: () => summary() });
    render(<EditorEarningsView />);
    await screen.findByText("Available to withdraw");
    expect(
      screen.queryByTestId("editor-withdrawal-discord-gate"),
    ).not.toBeInTheDocument();
  });

  it("blocks the button and offers the JOIN link to a non-member", async () => {
    stubFetch({
      summary: () => summary({ canRequest: false, discord: NOT_A_MEMBER }),
    });
    render(<EditorEarningsView />);
    const gate = await screen.findByTestId("editor-withdrawal-discord-gate");
    expect(gate).toHaveTextContent("Join the Ripple Discord");
    // A real link they can act on…
    const cta = screen.getByRole("link", { name: "Join the Discord" });
    expect(cta).toHaveAttribute("href", "https://discord.gg/KCC4QztBh");
    // …and the request button is off.
    expect(screen.getByRole("button", { name: /Request \$/ })).toBeDisabled();
  });

  it("⚠️ SAYS 'WE COULD NOT CHECK' AND OFFERS NO BUTTON WHEN IT IS OUR FAULT", async () => {
    stubFetch({
      summary: () => summary({ canRequest: false, discord: CANNOT_CHECK }),
    });
    render(<EditorEarningsView />);
    const gate = await screen.findByTestId("editor-withdrawal-discord-gate");

    expect(gate).toHaveTextContent("couldn't reach Discord");
    expect(gate).toHaveTextContent("Nothing you did");
    // ⛔ NO ACCUSATION, and nothing to click — clicking "Join" would not help
    // somebody whose only problem is that we could not ask Discord.
    expect(gate).not.toHaveTextContent("Join the Ripple Discord with");
    expect(screen.queryByRole("link", { name: "Join the Discord" })).toBeNull();
    expect(gate).toHaveAttribute("data-user-actionable", "false");
  });

  /**
   * ⬅️ INVERTED 2026-08-29 BY THE OWNER, AND THE OLD ASSERTION WAS THE BUG.
   *
   * Until today this pinned "SAYS NOTHING when this deployment has no Discord
   * requirement": `not_configured` left `canRequest` TRUE and this card
   * suppressed the notice, so an editor withdrew with the owner's Discord rule
   * silently switched off. Production ran that way on placeholder config.
   *
   * A misconfiguration is not the absence of a requirement, so the money gate
   * now closes — and the notice has to come back with it, because the thing it
   * once contradicted (a live Request button) is now disabled. Nothing is the
   * wrong thing to say about a withdrawal that will not happen.
   *
   * ⛔ And it still must not accuse: no Join link, no "you did not join".
   */
  it("SHOWS the honest on-our-side notice, and disables the button, when Discord is unconfigured", async () => {
    stubFetch({
      summary: () => summary({ canRequest: false, discord: NOT_CONFIGURED }),
    });
    render(<EditorEarningsView />);
    const gate = await screen.findByTestId("editor-withdrawal-discord-gate");

    expect(gate).toHaveTextContent("isn't set up on our side yet");
    expect(gate).toHaveTextContent("Nothing you did");
    expect(gate).toHaveAttribute("data-discord-reason", "not_configured");
    // ⛔ OURS, NOT THEIRS: nothing to click, and no accusation.
    expect(gate).toHaveAttribute("data-user-actionable", "false");
    expect(screen.queryByRole("link", { name: "Join the Discord" })).toBeNull();
    expect(gate).not.toHaveTextContent("Join the Ripple Discord with");
    // The two surfaces agree: the button really is off.
    expect(screen.getByRole("button", { name: /Request \$/ })).toBeDisabled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * THE AMOUNT INPUT (owner 2026-08-14: *"also allow them to choose the amount
 * the editor can withdrawl"*).
 *
 * The screen used to be all-or-nothing: one button reading "Request $0.00".
 * The contract now is that the box DEFAULTS to everything (so the old
 * behaviour is still one click), the BUTTON LABEL FOLLOWS THE BOX, and what is
 * posted is the STRING the editor typed — never a number, never clamped here.
 */
describe("choosing the amount", () => {
  it("defaults to the whole available balance", async () => {
    stubFetch({ summary: () => summary() });
    render(<EditorEarningsView />);
    const input = (await screen.findByLabelText(
      "How much (credits)",
    )) as HTMLInputElement;
    expect(input.value).toBe("14.00");
    expect(screen.getByRole("button", { name: /Request \$14\.00/ })).toBeEnabled();
  });

  it("the BUTTON LABEL follows the box — they can never disagree", async () => {
    stubFetch({ summary: () => summary() });
    render(<EditorEarningsView />);
    const input = await screen.findByLabelText("How much (credits)");
    fireEvent.change(input, { target: { value: "10.50" } });
    // A button that says one number while the box says another is how somebody
    // asks for the wrong amount.
    expect(screen.getByRole("button", { name: /Request \$10\.50/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Request \$14\.00/ })).toBeNull();
  });

  it("POSTS THE TYPED STRING — not a number, and not clamped in the browser", async () => {
    const { calls } = stubFetch({
      summary: () => summary(),
      postWithdrawal: {
        status: 201,
        body: {
          request: {
            id: "wr_1",
            amountCents: 1050,
            amountCredits: "10.50",
            status: "REQUESTED",
            paypalEmailMasked: "ed****@example.com",
            requestedAt: "2026-08-14T12:00:00.000Z",
          },
          ownerNotified: true,
        },
      },
    });
    render(<EditorEarningsView />);
    const input = await screen.findByLabelText("How much (credits)");
    fireEvent.change(input, { target: { value: "10.50" } });
    fireEvent.click(screen.getByRole("button", { name: /Request \$10\.50/ }));

    await waitFor(() => {
      const post = calls.find((c) => c.method === "POST");
      expect(post?.body).toEqual({ amountCredits: "10.50" });
      // ⚠️ A STRING. `{ amountCredits: 10.5 }` would be a float on the wire,
      // which the server refuses on purpose.
      expect(typeof (post?.body as { amountCredits: unknown }).amountCredits).toBe(
        "string",
      );
    });
  });

  it("does NOT clamp an over-ceiling figure — the server's refusal is the message", async () => {
    // A browser that silently rewrote 999 to 14.00 would hide the reason the
    // editor actually needs to read.
    const { calls } = stubFetch({
      summary: () => summary(),
      postWithdrawal: {
        status: 400,
        body: {
          error: "You asked for 999.00 credits but only 14.00 is available right now.",
          refusal: "ABOVE_AVAILABLE",
          ...summary(),
        },
      },
    });
    render(<EditorEarningsView />);
    const input = await screen.findByLabelText("How much (credits)");
    fireEvent.change(input, { target: { value: "999" } });
    fireEvent.click(screen.getByRole("button", { name: /Request \$999/ }));

    await waitFor(() => {
      expect(calls.find((c) => c.method === "POST")?.body).toEqual({
        amountCredits: "999",
      });
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "only 14.00 is available",
    );
  });

  it("the input is DISABLED while the gate is shut", async () => {
    stubFetch({
      summary: () =>
        summary({
          canRequest: false,
          discord: {
            allowed: false,
            reason: "not_in_guild",
            message: "Join the Ripple Discord.",
            joinUrl: "https://discord.gg/KCC4QztBh",
            actionLabel: "Join the Discord",
            userActionable: true,
          },
        }),
    });
    render(<EditorEarningsView />);
    expect(await screen.findByLabelText("How much (credits)")).toBeDisabled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * AN OPEN REQUEST READS "Pending" (owner 2026-08-14).
 *
 * The word comes from the SERVER (`statusLabel`), never from a mapping in this
 * component — that is what stops this card and the admin queue calling one row
 * two different things. The stored value stays REQUESTED.
 */
describe("the pending request", () => {
  function pending(over: Record<string, unknown> = {}) {
    return summary({
      // ⚠️ 40 earned, 15 asked for, NOTHING settled — so the balance the server
      // reports is the FULL 40.00 (owner 2026-08-28: an open request must not
      // reduce it). It used to be 25.00 here, which was the rejected behaviour.
      availableCents: 4000,
      availableCredits: "40.00",
      recordedCents: 4000,
      committedCents: 1500,
      canRequest: false,
      openRequest: {
        id: "wr_1",
        amountCents: 1500,
        amountCredits: "15.00",
        status: "REQUESTED",
        statusLabel: "Pending",
        paypalEmailMasked: "ed****@example.com",
        requestedAt: "2026-08-14T12:00:00.000Z",
      },
      ...over,
    });
  }

  it("shows the SERVER's label, not a word of its own", async () => {
    stubFetch({ summary: () => pending() });
    render(<EditorEarningsView />);
    const panel = await screen.findByTestId("editor-withdrawal-open-request");
    expect(panel).toHaveTextContent("Pending");
    // ⛔ The STORED value is never shown to a human.
    expect(panel).not.toHaveTextContent("REQUESTED");
  });

  it("renders whatever label the server sends — it does not re-derive it", async () => {
    // Proof the component is not mapping REQUESTED -> "Pending" locally: change
    // only the label and the screen follows.
    stubFetch({
      summary: () =>
        pending({
          openRequest: {
            id: "wr_1",
            amountCents: 1500,
            amountCredits: "15.00",
            status: "REQUESTED",
            statusLabel: "Awaiting payment",
            paypalEmailMasked: "ed****@example.com",
            requestedAt: "2026-08-14T12:00:00.000Z",
          },
        }),
    });
    render(<EditorEarningsView />);
    expect(
      await screen.findByTestId("editor-withdrawal-open-request"),
    ).toHaveTextContent("Awaiting payment");
  });

  it("says the balance is UNTOUCHED and names what awaits approval", async () => {
    // ⚠️ REVERSED ON PURPOSE, owner 2026-08-28: *"it shoudlnt reduce the
    // blaance they have until I have approved the payout"*. This test used to
    // assert "$15.00 of your balance is held" beside a REDUCED "$25.00 is
    // available" — the arithmetic the owner rejected. The balance the fixture
    // reports is now the FULL one, and the open amount is described as waiting
    // for approval, not as deducted.
    stubFetch({ summary: () => pending() });
    render(<EditorEarningsView />);
    const panel = await screen.findByTestId("editor-withdrawal-open-request");
    expect(panel).toHaveTextContent("Your balance is still $40.00");
    expect(panel).toHaveTextContent("Nothing has been taken out");
    expect(panel).toHaveTextContent(
      "$15.00 of it is waiting for Ripple to approve and pay it",
    );
    // ⛔ The rejected word must not come back by accident.
    expect(panel).not.toHaveTextContent("of your balance is held");
  });

  it("⚠️ OFFERS NO SECOND REQUEST, and says WHY — not a dead button", async () => {
    stubFetch({ summary: () => pending() });
    render(<EditorEarningsView />);
    const panel = await screen.findByTestId("editor-withdrawal-open-request");

    expect(panel).toHaveTextContent("only have one request open at a time");
    // The form is REPLACED, not disabled beside it: a greyed-out button with no
    // explanation reads as a broken product.
    expect(screen.queryByLabelText("How much (credits)")).toBeNull();
    expect(screen.queryByRole("button", { name: /Request \$/ })).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * THE WITHDRAWAL HISTORY CARD — previously an editor saw only their one open
 * request. Two properties: every status renders (with the dot+label recipe,
 * never a filled pill — docs/design/ripple-v2-visual-spec.md), and a
 * CANCELLED row shows its reason.
 */
describe("the withdrawal history card", () => {
  const HISTORY = [
    {
      id: "wr_3",
      amountCents: 500,
      amountCredits: "5.00",
      status: "REQUESTED",
      statusLabel: "Pending",
      requestedAt: "2026-08-12T00:00:00.000Z",
      settledAt: null,
      cancelledAt: null,
      cancelReason: null,
    },
    {
      id: "wr_2",
      amountCents: 1500,
      amountCredits: "15.00",
      status: "SETTLED",
      statusLabel: "Paid",
      requestedAt: "2026-08-05T00:00:00.000Z",
      settledAt: "2026-08-06T00:00:00.000Z",
      cancelledAt: null,
      cancelReason: null,
    },
    {
      id: "wr_1",
      amountCents: 1000,
      amountCredits: "10.00",
      status: "CANCELLED",
      statusLabel: "Cancelled",
      requestedAt: "2026-08-01T00:00:00.000Z",
      settledAt: null,
      cancelledAt: "2026-08-02T00:00:00.000Z",
      cancelReason: "editor changed their mind",
    },
  ];

  it("says so when there is no history yet", async () => {
    stubFetch({ summary: () => summary({ history: [] }) });
    render(<EditorEarningsView />);
    expect(await screen.findByText("Withdrawal history")).toBeTruthy();
    expect(screen.getByText(/No withdrawal requests yet/i)).toBeTruthy();
  });

  it("renders EVERY status, each with its label", async () => {
    stubFetch({ summary: () => summary({ history: HISTORY }) });
    render(<EditorEarningsView />);
    const rows = await screen.findAllByTestId("editor-withdrawal-history-row");
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.getAttribute("data-status"))).toEqual([
      "REQUESTED",
      "SETTLED",
      "CANCELLED",
    ]);
    expect(rows[0]).toHaveTextContent("Pending");
    expect(rows[1]).toHaveTextContent("Paid");
    expect(rows[2]).toHaveTextContent("Cancelled");
  });

  it("a CANCELLED row shows its reason; the others show none", async () => {
    stubFetch({ summary: () => summary({ history: HISTORY }) });
    render(<EditorEarningsView />);
    const rows = await screen.findAllByTestId("editor-withdrawal-history-row");
    expect(rows[2]).toHaveTextContent("editor changed their mind");
    expect(rows[0]).not.toHaveTextContent("Reason:");
    expect(rows[1]).not.toHaveTextContent("Reason:");
  });

  it("⛔ NEVER a filled pill — status is the dot+label recipe", async () => {
    stubFetch({ summary: () => summary({ history: HISTORY }) });
    render(<EditorEarningsView />);
    const rows = await screen.findAllByTestId("editor-withdrawal-history-row");
    for (const row of rows) {
      const tag = row.querySelector(".rounded-sm");
      expect(tag, "each row needs a status tag").toBeTruthy();
      expect(tag?.className).not.toContain("rounded-full");
    }
  });

  it("shows the amount in dollars with tabular figures", async () => {
    stubFetch({ summary: () => summary({ history: HISTORY }) });
    render(<EditorEarningsView />);
    const rows = await screen.findAllByTestId("editor-withdrawal-history-row");
    expect(rows[0]).toHaveTextContent("$5.00");
    expect(rows[0].querySelector(".tabular-nums")).toBeTruthy();
  });
});
