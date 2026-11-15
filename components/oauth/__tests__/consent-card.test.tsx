// @vitest-environment jsdom
/**
 * ConsentCard (docs/plans/mcp-connector-spec.md §6.3, SR-12, SR-15): every
 * heading, every refusal (no Allow), the write toggle defaulting on, the
 * decision POST body and the redirect.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

const { signOut } = vi.hoisted(() => ({ signOut: vi.fn() }));
vi.mock("next-auth/react", () => ({ signOut }));

import { ConsentCard, type ConsentCardProps } from "@/components/oauth/ConsentCard";

function props(overrides: Partial<ConsentCardProps> = {}): ConsentCardProps {
  return {
    clientKind: "claude",
    host: "claude.ai",
    scopes: ["read", "write"],
    userName: "Maya Chen",
    userEmail: "maya@example.com",
    isCommunityLeader: false,
    rid: "abc_DEF-123",
    refusal: null,
    ...overrides,
  };
}

const assign = vi.fn();
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  assign.mockReset();
  signOut.mockReset();
  fetchMock = vi.fn(async () =>
    new Response(JSON.stringify({ redirectTo: "https://claude.ai/api/mcp/auth_callback?code=c&state=s" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...window.location, assign },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ConsentCard headings", () => {
  it.each([
    ["claude", "Claude wants to use your Ripple account"],
    ["chatgpt", "ChatGPT wants to use your Ripple account"],
    ["grok", "Grok wants to use your Ripple account"],
    ["cursor", "Cursor wants to use your Ripple account"],
    ["claude-code", "A program on this computer wants to use your Ripple account"],
    ["local", "A program on this computer wants to use your Ripple account"],
  ] as const)("%s → %s", (clientKind, heading) => {
    render(<ConsentCard {...props({ clientKind })} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(heading);
  });

  it("shows the host chip, the account line and the SR-12 sentence, with no vendor logos", () => {
    const { container } = render(<ConsentCard {...props({ host: "chatgpt.com", clientKind: "chatgpt" })} />);
    expect(screen.getByTestId("consent-host").textContent).toBe("chatgpt.com");
    expect(screen.getByText("Signed in as Maya Chen · maya@example.com")).toBeTruthy();
    expect(screen.getByText("Approve only if you just started connecting from your AI app.")).toBeTruthy();
    expect(screen.getByText("You can revoke this anytime in Settings → AI connections.")).toBeTruthy();
    const imgs = [...container.querySelectorAll("img")].map((i) => i.getAttribute("src"));
    expect(imgs).toEqual(["/logo-black.webp", "/logo-white.webp"]);
    expect(container.querySelectorAll("svg[data-brand], [aria-label*='OpenAI'], [aria-label*='Claude logo']").length).toBe(0);
  });

  it("adds the community-leader line only for a leader", () => {
    const line = "…and your students' posts and views, without money or emails.";
    render(<ConsentCard {...props()} />);
    expect(screen.queryByText(line)).toBeNull();
    cleanup();
    render(<ConsentCard {...props({ isCommunityLeader: true })} />);
    expect(screen.getByText(line)).toBeTruthy();
  });

  it("Switch account signs out back to the same /connect/ai?req=", () => {
    render(<ConsentCard {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Not you? Switch account" }));
    expect(signOut).toHaveBeenCalledWith({ callbackUrl: "/connect/ai?req=abc_DEF-123" });
  });
});

describe("ConsentCard write toggle", () => {
  it("defaults on, with its label", () => {
    render(<ConsentCard {...props()} />);
    const toggle = screen.getByRole("switch", { name: /Schedule, reschedule, edit and cancel posts/ });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(
      screen.getByText("Schedule, reschedule, edit and cancel posts. Claude or ChatGPT asks you before each change."),
    ).toBeTruthy();
  });

  it("is absent when write was not requested", () => {
    render(<ConsentCard {...props({ scopes: ["read"] })} />);
    expect(screen.queryByRole("switch")).toBeNull();
  });
});

describe("ConsentCard refusals", () => {
  it.each([
    ["expired", "This link expired. Start again from your AI app."],
    ["mode_off", "AI connections are not available right now."],
    ["plan", "AI connections need an active plan."],
    ["brand_only", "Not available for brand accounts yet."],
    ["staff", "Editor and VA seats can't connect AI apps."],
    ["impersonating", "End Log in as / View as first, then start again."],
  ] as const)("%s shows its line and no Allow button", (refusal, text) => {
    render(<ConsentCard {...props({ refusal })} />);
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("plan links to /pricing/decide", () => {
    render(<ConsentCard {...props({ refusal: "plan" })} />);
    expect(screen.getByRole("link", { name: "See plans" }).getAttribute("href")).toBe("/pricing/decide");
  });
});

describe("ConsentCard decision POST", () => {
  function lastBody() {
    const [url, init] = fetchMock.mock.calls.at(-1)!;
    expect(url).toBe("/api/mcp-oauth/decision");
    expect(init.method).toBe("POST");
    return JSON.parse(init.body as string);
  }

  it("Allow posts {rid, approve:true, write:true}, shows the connecting line and assigns redirectTo", async () => {
    render(<ConsentCard {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://claude.ai/api/mcp/auth_callback?code=c&state=s"));
    expect(lastBody()).toEqual({ rid: "abc_DEF-123", approve: true, write: true });
    expect(screen.getByText("Connecting… you can close this tab if it does not move.")).toBeTruthy();
  });

  it("Allow with the toggle off posts write:false", async () => {
    render(<ConsentCard {...props()} />);
    fireEvent.click(screen.getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(lastBody()).toEqual({ rid: "abc_DEF-123", approve: true, write: false });
  });

  it("Cancel posts approve:false and follows the access_denied redirect", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ redirectTo: "https://claude.ai/api/mcp/auth_callback?error=access_denied&state=s" }), {
        status: 200,
      }),
    );
    render(<ConsentCard {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith("https://claude.ai/api/mcp/auth_callback?error=access_denied&state=s"),
    );
    expect(lastBody()).toEqual({ rid: "abc_DEF-123", approve: false, write: false });
    expect(screen.queryByText("Connecting… you can close this tab if it does not move.")).toBeNull();
  });

  it("a failed decision does not navigate and re-enables the buttons", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }));
    render(<ConsentCard {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    await screen.findByRole("alert");
    expect(assign).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Allow" }) as HTMLButtonElement).disabled).toBe(false);
  });
});
