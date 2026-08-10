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
    openRequest: null,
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
    expect(screen.getByText(/pays your PayPal by hand/i)).toBeTruthy();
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
            status: "REQUESTED",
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
    expect(put?.body).toEqual({ paypalEmail: "new@example.com" });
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
    expect(Object.keys(put?.body as object)).toEqual(["paypalEmail"]);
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
    fireEvent.click(
      await screen.findByRole("button", { name: /No — I am outside the US/i }),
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
