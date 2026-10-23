// @vitest-environment jsdom
/**
 * AutoEditGateNotice — the composer-ready blocked-state panel.
 *
 * The three properties that make this safe for another lane to drop in:
 *
 *  1. THE COPY IS THE SERVER'S. `message` is rendered verbatim, so the gate's
 *     careful distinction between "you haven't joined" and "our bot is broken"
 *     survives the trip to the DOM instead of being re-invented in JSX.
 *  2. A MEMBER IS NEVER TOLD THEY ARE NOT A MEMBER. When `userActionable` is
 *     false — a misconfigured bot, a rate limit, an outage — the panel offers
 *     "Try again" and NOTHING that implies the creator failed to join.
 *  3. `not_linked` DOES NOT GO TO THE INVITE. The server ships `joinUrl` on
 *     every outcome, including this one, where its label is "Connect Discord".
 *     Following it naively would send a creator who needs to LINK to the invite
 *     for a server they may already be in — the one dead end this whole lane
 *     exists to remove.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
import {
  AutoEditGateNotice,
  AutoEditGateNoticeBody,
  gateActionHref,
} from "@/components/discord/AutoEditGateNotice";
import type { AutoEditGatePayload } from "@/components/discord/useAutoEditGate";

const INVITE = "https://discord.gg/example";

function gate(over: Partial<AutoEditGatePayload>): AutoEditGatePayload {
  return {
    allowed: false,
    reason: "not_in_guild",
    message: "Auto-editing is for members of the Ripple Discord.",
    joinUrl: INVITE,
    actionLabel: "Join the Discord",
    userActionable: true,
    ...over,
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

afterEach(() => cleanup());

describe("AutoEditGateNoticeBody — what it renders per outcome", () => {
  it("renders NOTHING when the gate is open", () => {
    const { container } = render(
      <AutoEditGateNoticeBody gate={gate({ allowed: true, reason: "member" })} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders the SERVER's sentence verbatim, not a local rewrite", () => {
    const message = "Discord is rate limiting us right now, so we can't confirm anything.";
    render(<AutoEditGateNoticeBody gate={gate({ reason: "rate_limited", message, userActionable: false })} />);
    expect(screen.getByText(message)).toBeTruthy();
  });

  it("sends a NOT-LINKED creator to the LINK route, never to the invite", () => {
    const g = gate({ reason: "not_linked", actionLabel: "Connect Discord" });
    expect(gateActionHref(g)).toBe("/api/oauth/discord/link");
    render(<AutoEditGateNoticeBody gate={g} />);
    const cta = screen.getByRole("link", { name: /connect discord/i });
    expect(cta.getAttribute("href")).toBe("/api/oauth/discord/link");
    // Same tab: the callback has to land back on /settings in this session.
    expect(cta.getAttribute("target")).toBeNull();
  });

  it("sends a NOT-IN-GUILD creator to the invite the SERVER supplied", () => {
    const g = gate({ reason: "not_in_guild" });
    expect(gateActionHref(g)).toBe(INVITE);
    render(<AutoEditGateNoticeBody gate={g} />);
    const cta = screen.getByRole("link", { name: /join the discord/i });
    expect(cta.getAttribute("href")).toBe(INVITE);
    expect(cta.getAttribute("rel")).toContain("noopener");
  });

  it("NEVER offers join/connect when the fault is OURS — only a retry", () => {
    // bot_misconfigured is a 403 from Discord. The backend distinguishes it
    // from a 404 precisely so we stop telling members they haven't joined.
    for (const reason of ["not_configured", "bot_misconfigured", "rate_limited", "unreachable"]) {
      cleanup();
      const onRetry = vi.fn();
      render(
        <AutoEditGateNoticeBody
          gate={gate({ reason, userActionable: false, message: `msg-${reason}` })}
          onRetry={onRetry}
        />,
      );
      expect(screen.queryByRole("link"), reason).toBeNull();
      const retry = screen.getByRole("button", { name: /try again/i });
      fireEvent.click(retry);
      expect(onRetry, reason).toHaveBeenCalledTimes(1);
      // The server's message is still what the creator reads.
      expect(screen.getByText(`msg-${reason}`)).toBeTruthy();
    }
  });

  it("surfaces the rate-limit backoff when the server sends one", () => {
    render(
      <AutoEditGateNoticeBody
        gate={gate({ reason: "rate_limited", userActionable: false, retryAfterSeconds: 12 })}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.getByText(/check again in about 12s/i)).toBeTruthy();
  });

  it("tags the outcome on the DOM so a host surface can style/branch on it", () => {
    render(<AutoEditGateNoticeBody gate={gate({ reason: "not_in_guild" })} />);
    expect(
      screen.getByTestId("auto-edit-gate-notice").getAttribute("data-reason"),
    ).toBe("not_in_guild");
  });
});

describe("AutoEditGateNotice — the one-tag version", () => {
  it("renders nothing at all for a member", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => gate({ allowed: true, reason: "member" }),
      }),
    );
    const { container } = render(<AutoEditGateNotice />);
    await waitFor(() => expect(container.querySelector("[data-testid]")).toBeNull());
  });

  it("renders the blocked panel once the gate answers", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => gate({}) }),
    );
    render(<AutoEditGateNotice />);
    await screen.findByText(/members of the Ripple Discord/i);
  });

  it("does not fetch at all when disabled", () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    render(<AutoEditGateNotice enabled={false} />);
    expect(f).not.toHaveBeenCalled();
  });

  it("falls back to a retry — and claims NOTHING about Discord — when OUR endpoint fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    render(<AutoEditGateNotice />);
    const panel = await screen.findByTestId("auto-edit-gate-notice");
    expect(panel.getAttribute("data-reason")).toBe("unavailable");
    expect(panel.textContent).not.toMatch(/join/i);
    expect(panel.textContent).toMatch(/couldn.t check your Discord connection/i);
  });

  it("treats a non-JSON body (an HTML error page) as a failure, not as a gate", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => {
          throw new Error("not json");
        },
      }),
    );
    render(<AutoEditGateNotice />);
    const panel = await screen.findByTestId("auto-edit-gate-notice");
    expect(panel.getAttribute("data-reason")).toBe("unavailable");
  });

  it("re-asks the server when the retry is pressed", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) })
      .mockResolvedValueOnce({ ok: true, json: async () => gate({}) });
    vi.stubGlobal("fetch", f);
    render(<AutoEditGateNotice />);
    const retry = await screen.findByRole("button", { name: /try again/i });
    fireEvent.click(retry);
    await screen.findByText(/members of the Ripple Discord/i);
    expect(f).toHaveBeenCalledTimes(2);
  });
});

describe("the integration point stays self-contained", () => {
  it("imports nothing from the composer or the auto-edit domain", () => {
    // The composer lane owns components/posts/composer/** and lib/editor/**.
    // This pair must be droppable into their tree without a merge conflict.
    const fs = require("fs");
    const path = require("path");
    for (const f of ["AutoEditGateNotice.tsx", "useAutoEditGate.ts"]) {
      const src = fs.readFileSync(
        path.join(process.cwd(), "components/discord", f),
        "utf8",
      );
      const code = src
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .split("\n")
        .map((l: string) => l.replace(/(^|[^:])\/\/.*$/, "$1"))
        .join("\n");
      const imports = [...code.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
      expect(imports.length, f).toBeGreaterThan(0);
      for (const i of imports) {
        expect(i, `${f} imports ${i}`).not.toMatch(/posts\/composer|lib\/editor/);
        // …and never the prisma-backed server module.
        expect(i, `${f} imports ${i}`).not.toMatch(/discord\/(membership|auto-edit-gate|rest|provisioning)/);
      }
    }
  });
});
