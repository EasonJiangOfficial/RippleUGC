// @vitest-environment jsdom
/**
 * Component tests for AlertsDigestToggle — the brand/community-WIDE bulk
 * "Daily Discord digest" control on the Alerts page's Discord section.
 *
 * Covers: loading -> ON/OFF/mixed rendering from GET counts, the PATCH
 * payload sent on toggle (org-kind-agnostic — same endpoint regardless of
 * variant, since the component itself takes no variant prop), and the
 * optimistic-revert-on-failure contract (mirrors CreatorDigestToggleCard's
 * pattern).
 *
 * framer-motion is mocked with a CACHED per-tag proxy (GlassCard uses
 * motion.div) — an uncached proxy remounts the subtree every render, a
 * known flake source in this suite (see AlertsPageClient.test.tsx).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const { toastMock } = vi.hoisted(() => ({
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, ...rest } =
            props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

import { AlertsDigestToggle } from "@/components/alerts/AlertsDigestToggle";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

function mockGet(enabledCount: number, totalCount: number) {
  fetchMock.mockResolvedValueOnce({
    ok: true,
    json: () => Promise.resolve({ enabledCount, totalCount }),
  });
}

describe("AlertsDigestToggle · state rendering", () => {
  it("renders ON when every creator has the digest enabled", async () => {
    mockGet(10, 10);
    render(<AlertsDigestToggle variant="brand" />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
    expect(screen.queryByTestId("alerts-digest-mixed")).toBeNull();
  });

  it("renders OFF when no creator has the digest enabled", async () => {
    mockGet(0, 10);
    render(<AlertsDigestToggle variant="brand" />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    expect(screen.queryByTestId("alerts-digest-mixed")).toBeNull();
  });

  it("renders OFF (never lying as fully-on) plus an 'X of Y' caption when mixed", async () => {
    mockGet(4, 10);
    render(<AlertsDigestToggle variant="brand" />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    expect(await screen.findByTestId("alerts-digest-mixed")).toHaveTextContent(
      "On for 4 of 10 creators",
    );
  });

  it("renders OFF with no mixed caption when the org has zero creators", async () => {
    mockGet(0, 0);
    render(<AlertsDigestToggle variant="brand" />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    expect(screen.queryByTestId("alerts-digest-mixed")).toBeNull();
  });
});

describe("AlertsDigestToggle · toggling", () => {
  it("clicking while mixed bulk-sets ALL to true (moves toward fully-on first) and PATCHes the right payload", async () => {
    mockGet(4, 10);
    fetchMock.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ ok: true }) });
    render(<AlertsDigestToggle variant="brand" />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));

    fireEvent.click(sw);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/brand/alerts/digest",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ discordDigestEnabled: true }),
        }),
      ),
    );
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
    expect(toastMock.success).toHaveBeenCalledWith(
      "Daily digest on for all creators",
    );
  });

  it("clicking while fully-on bulk-sets ALL to false", async () => {
    mockGet(10, 10);
    fetchMock.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ ok: true }) });
    render(<AlertsDigestToggle variant="brand" />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));

    fireEvent.click(sw);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/brand/alerts/digest",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ discordDigestEnabled: false }),
        }),
      ),
    );
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
  });

  it("reverts optimistic state and toasts an error when the PATCH fails", async () => {
    mockGet(10, 10);
    fetchMock.mockResolvedValueOnce({ ok: false, json: () => Promise.resolve({}) });
    render(<AlertsDigestToggle variant="brand" />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));

    fireEvent.click(sw);

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(
      "Could not update the digest setting",
    ));
    // Reverted back to ON — the switch never lies about state.
    expect(sw.getAttribute("aria-checked")).toBe("true");
  });
});

describe("AlertsDigestToggle · per-creator list integration", () => {
  /**
   * URL-routed fetch mock covering the bulk counts endpoint, the per-creator
   * list endpoint (AlertsDigestCreatorList's GET, fetched only once expanded)
   * and the per-creator PATCH — all live under the same AlertsDigestToggle
   * mount here, exactly like the real Alerts page composes them.
   */
  function installFetch(initial: { enabledCount: number; totalCount: number }) {
    let counts = { ...initial };
    const creators = [
      { id: "c1", name: "Casey", email: "casey@example.com", image: null, discordDigestEnabled: false, discord: { connected: true, channelMapped: true } },
      { id: "c2", name: "Robin", email: "robin@example.com", image: null, discordDigestEnabled: true, discord: { connected: true, channelMapped: true } },
      { id: "c3", name: "Jamie", email: "jamie@example.com", image: null, discordDigestEnabled: false, discord: { connected: true, channelMapped: true } },
    ];
    const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url === "/api/brand/alerts/digest") {
        return { ok: true, json: () => Promise.resolve(counts) };
      }
      if (method === "GET" && url === "/api/brand/alerts/digest/creators") {
        return { ok: true, json: () => Promise.resolve({ creators }) };
      }
      if (method === "PATCH" && url === "/api/brand/alerts/digest") {
        const body = JSON.parse(String(init?.body)) as { discordDigestEnabled: boolean };
        counts = {
          enabledCount: body.discordDigestEnabled ? counts.totalCount : 0,
          totalCount: counts.totalCount,
        };
        return { ok: true, json: () => Promise.resolve({ ok: true, updatedCount: counts.totalCount }) };
      }
      if (method === "PATCH" && url === "/api/brand/creators/c1/digest") {
        const body = JSON.parse(String(init?.body)) as { discordDigestEnabled: boolean };
        creators[0] = { ...creators[0], discordDigestEnabled: body.discordDigestEnabled };
        counts = {
          ...counts,
          enabledCount: counts.enabledCount + (body.discordDigestEnabled ? 1 : -1),
        };
        return { ok: true, json: () => Promise.resolve({ ok: true }) };
      }
      return { ok: false, json: () => Promise.resolve({ error: "unexpected" }) };
    });
    fetchMock.mockImplementation(mock as unknown as typeof fetch);
    return mock;
  }

  it("updates the mixed caption after toggling a single creator in the expanded list", async () => {
    // c1 off, c2 on, c3 off — still mixed after flipping c1, so the caption
    // (rather than disappearing into fully-on) is the thing under test.
    installFetch({ enabledCount: 1, totalCount: 3 });
    render(<AlertsDigestToggle variant="brand" />);

    expect(
      await screen.findByTestId("alerts-digest-mixed"),
    ).toHaveTextContent("On for 1 of 3 creators");

    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    const c1Toggle = await screen.findByTestId(
      "alerts-digest-creator-toggle-c1",
    );
    fireEvent.click(c1Toggle); // c1: off -> on

    await waitFor(() =>
      expect(screen.getByTestId("alerts-digest-mixed")).toHaveTextContent(
        "On for 2 of 3 creators",
      ),
    );
  });

  it("mirrors a bulk change onto the expanded per-creator list without a second GET to the list endpoint", async () => {
    const mock = installFetch({ enabledCount: 1, totalCount: 2 });
    render(<AlertsDigestToggle variant="brand" />);
    await screen.findByTestId("alerts-digest-toggle");

    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    await screen.findByTestId("alerts-digest-creator-toggle-c1");
    const listGetCallsBefore = mock.mock.calls.filter(
      ([input]) => String(input) === "/api/brand/alerts/digest/creators",
    ).length;
    expect(listGetCallsBefore).toBe(1);

    // Bulk-set everyone ON.
    fireEvent.click(screen.getByTestId("alerts-digest-toggle"));

    await waitFor(() =>
      expect(
        screen.getByTestId("alerts-digest-creator-toggle-c1"),
      ).toHaveAttribute("aria-checked", "true"),
    );
    const listGetCallsAfter = mock.mock.calls.filter(
      ([input]) => String(input) === "/api/brand/alerts/digest/creators",
    ).length;
    // The per-creator row updated WITHOUT the list re-fetching from the
    // network — purely local sync via the bulkChange prop.
    expect(listGetCallsAfter).toBe(1);
  });
});

describe("AlertsDigestToggle · community variant", () => {
  it("GETs + PATCHes the COMMUNITY bulk endpoint when variant='community'", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ enabledCount: 0, totalCount: 4 }),
    });
    fetchMock.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ ok: true }) });
    render(<AlertsDigestToggle variant="community" />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    // The mount GET hit the community endpoint.
    expect(fetchMock).toHaveBeenCalledWith("/api/community/alerts/digest");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));

    fireEvent.click(sw);
    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/community/alerts/digest",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ discordDigestEnabled: true }),
        }),
      ),
    );
    // Never the brand endpoint.
    for (const call of fetchMock.mock.calls) {
      expect(call[0]).not.toBe("/api/brand/alerts/digest");
    }
  });
});

describe("AlertsDigestToggle · bulk/row serialization (F4)", () => {
  const readyRow = (id: string, enabled: boolean) => ({
    id,
    name: `Creator ${id}`,
    email: `${id}@example.com`,
    image: null,
    discordDigestEnabled: enabled,
    discord: { connected: true, channelMapped: true },
  });

  it("disables the bulk switch while a per-creator row PATCH is in flight", async () => {
    let resolveRow: (v: unknown) => void = () => {};
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url === "/api/brand/alerts/digest")
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ enabledCount: 1, totalCount: 2 }) });
      if (method === "GET" && url === "/api/brand/alerts/digest/creators")
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ creators: [readyRow("c1", false), readyRow("c2", true)] }) });
      if (method === "PATCH" && url === "/api/brand/creators/c1/digest")
        return new Promise((r) => { resolveRow = r; });
      return Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
    });

    render(<AlertsDigestToggle variant="brand" />);
    const bulk = await screen.findByTestId("alerts-digest-toggle");
    expect(bulk).not.toBeDisabled();

    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    const rowToggle = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    fireEvent.click(rowToggle); // c1 off -> on, PATCH pending

    await waitFor(() => expect(bulk).toBeDisabled());

    resolveRow({ ok: true, json: () => Promise.resolve({ ok: true }) });
    await waitFor(() => expect(bulk).not.toBeDisabled());
  });

  it("disables per-creator row toggles while a bulk set is in flight", async () => {
    let resolveBulk: (v: unknown) => void = () => {};
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url === "/api/brand/alerts/digest")
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ enabledCount: 1, totalCount: 2 }) });
      if (method === "GET" && url === "/api/brand/alerts/digest/creators")
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ creators: [readyRow("c1", false), readyRow("c2", true)] }) });
      if (method === "PATCH" && url === "/api/brand/alerts/digest")
        return new Promise((r) => { resolveBulk = r; });
      return Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
    });

    render(<AlertsDigestToggle variant="brand" />);
    const bulk = await screen.findByTestId("alerts-digest-toggle");
    fireEvent.click(screen.getByTestId("alerts-digest-manage-toggle"));
    const rowToggle = await screen.findByTestId("alerts-digest-creator-toggle-c1");
    expect(rowToggle).not.toBeDisabled();

    fireEvent.click(bulk); // bulk PATCH pending

    await waitFor(() => expect(rowToggle).toBeDisabled());

    resolveBulk({ ok: true, json: () => Promise.resolve({ ok: true, updatedCount: 2 }) });
    await waitFor(() => expect(rowToggle).not.toBeDisabled());
  });
});
