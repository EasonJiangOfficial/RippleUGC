// @vitest-environment jsdom
/**
 * Render + behavior coverage for the inquiry UI: the public InquiryForm and the
 * creator InboxClient. Network is stubbed.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { InquiryForm } from "@/components/marketplace/InquiryForm";
import { InboxClient } from "@/components/marketplace/InboxClient";
import type { CreatorInquiryDTO } from "@/lib/marketplace/types";

afterEach(cleanup);

describe("InquiryForm", () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  function fill() {
    fireEvent.change(screen.getByLabelText("Your name"), { target: { value: "Brand X" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "hi@brand.com" } });
    fireEvent.change(screen.getByLabelText(/Message/), {
      target: { value: "We'd love to work with you on a campaign." },
    });
  }

  it("posts the inquiry (with honeypot field) and shows the thank-you on success", async () => {
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) =>
      Promise.resolve({ ok: true, status: 201, json: () => Promise.resolve({ ok: true }) } as Response),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<InquiryForm slug="jane" creatorName="Jane Doe" />);
    fill();
    fireEvent.click(screen.getByRole("button", { name: /Contact Jane/ }));

    await waitFor(() => expect(screen.getByText("Message sent")).toBeTruthy());
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/marketplace/creators/jane/inquiries");
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.fromName).toBe("Brand X");
    expect(body.fromEmail).toBe("hi@brand.com");
    expect(body).toHaveProperty("website", ""); // honeypot empty for humans
  });

  it("surfaces a 429 rate-limit response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve({ ok: false, status: 429, json: () => Promise.resolve({}) } as Response)),
    );
    render(<InquiryForm slug="jane" creatorName="Jane Doe" />);
    fill();
    fireEvent.click(screen.getByRole("button", { name: /Contact Jane/ }));
    await waitFor(() => expect(screen.getByText(/lot of messages/)).toBeTruthy());
  });

  it("keeps the honeypot field out of the accessible form", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<InquiryForm slug="jane" creatorName="Jane Doe" />);
    // The honeypot wrapper is aria-hidden, so the field isn't an accessible input.
    const honeypot = document.querySelector('input[tabindex="-1"]');
    expect(honeypot).toBeTruthy();
    expect(honeypot?.closest("[aria-hidden='true']")).toBeTruthy();
  });
});

describe("InboxClient", () => {
  const inquiries: CreatorInquiryDTO[] = [
    {
      id: "i1",
      fromName: "Acme",
      fromEmail: "buyer@acme.com",
      fromBrand: "Acme Co.",
      message: "Want to collaborate on a launch.",
      status: "NEW",
      createdAt: "2026-02-01T00:00:00.000Z",
    },
  ];

  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({ ok: true, json: () => Promise.resolve({ inquiries }) } as Response),
      ),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("loads and renders inquiries with a mailto reply", async () => {
    render(<InboxClient />);
    await waitFor(() => expect(screen.getByText("Acme")).toBeTruthy());
    expect(screen.getByText("Want to collaborate on a launch.")).toBeTruthy();
    const mail = screen.getByText("buyer@acme.com") as HTMLAnchorElement;
    expect(mail.getAttribute("href")).toBe("mailto:buyer@acme.com");
    expect(screen.getByText("New")).toBeTruthy();
  });

  it("switches tabs and refetches with the status param", async () => {
    render(<InboxClient />);
    await waitFor(() => expect(screen.getByText("Acme")).toBeTruthy());
    // "Spam" matches both the tab and the per-card action; the tab renders first.
    fireEvent.click(screen.getAllByRole("button", { name: "Spam" })[0]);
    await waitFor(() => {
      const calls = (fetch as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
      expect(calls.some((u) => String(u).includes("status=SPAM"))).toBe(true);
    });
  });

  it("archives an inquiry (PATCH + optimistic removal)", async () => {
    const fetchMock = fetch as ReturnType<typeof vi.fn>;
    render(<InboxClient />);
    await waitFor(() => expect(screen.getByText("Acme")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    await waitFor(() => {
      const patch = fetchMock.mock.calls.find((c) => (c[1] as RequestInit)?.method === "PATCH");
      expect(patch).toBeTruthy();
      expect(String(patch![0])).toBe("/api/creator/inquiries/i1");
      expect(JSON.parse((patch![1] as RequestInit).body as string).status).toBe("ARCHIVED");
    });
    expect(screen.queryByText("Acme")).toBeNull(); // optimistically removed
  });

  it("shows the empty state when there are no inquiries", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ inquiries: [] }) } as Response)),
    );
    render(<InboxClient />);
    await waitFor(() => expect(screen.getByText(/No inquiries yet/)).toBeTruthy());
  });
});
