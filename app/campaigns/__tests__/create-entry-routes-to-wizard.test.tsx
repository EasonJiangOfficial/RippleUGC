// @vitest-environment jsdom
/**
 * Entry-point wiring for owner feature #70 on the campaigns surface (now
 * CampaignsPageContent — the campaigns page body moved into a shared client
 * component rendered by the Auto Poster's Campaigns tab; app/campaigns/page.tsx
 * is a thin redirect to /posts/create?tab=campaigns, covered by
 * app/campaigns/__tests__/campaigns-route-redirects.test.ts):
 *
 *  1. "Create your own" no longer renders the old one-shot name+color form — it
 *     routes into the guided wizard at /campaigns/new (the STANDARD create flow).
 *  2. The old inline POST /api/campaigns path is gone from this page entirely.
 *  3. Joining an OPEN campaign now ROUTES INTO THE JOIN WIZARD
 *     (/campaigns/join?master=<id>) instead of the old one-click POST + toast.
 *     The Join tab still lists open campaigns, but clicking Join navigates —
 *     it does NOT POST the join from this page (the wizard does the join at its
 *     own entry). This asserts the NEW contract; it is not a weakened guard.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("recharts", () => {
  const Null = () => null;
  return {
    AreaChart: Null,
    Area: Null,
    XAxis: Null,
    YAxis: Null,
    CartesianGrid: Null,
    Tooltip: Null,
    Legend: Null,
    ResponsiveContainer: ({ children }: { children?: React.ReactNode }) =>
      children ?? null,
  };
});

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial,
            animate,
            exit,
            transition,
            whileTap,
            whileHover,
            variants,
            layout,
            ...rest
          } = props;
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

const pushSpy = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushSpy, replace: vi.fn() }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));

import { CampaignsPageContent } from "@/components/campaigns/CampaignsPageContent";

const JOINABLE = {
  id: "open1",
  name: "Acme Open",
  description: null,
  color: "#111111",
  logoUrl: null,
  brandLabel: "Acme Brand",
  niche: null,
  paymentPerVideo: 10,
  basePayMinViews: 0,
  cpmRate: null,
  cpmViewUnit: 1000,
  cpmCapViews: null,
  viewBonuses: [],
};

let calls: { url: string; method: string }[];

function installFetch() {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ url, method });
      const ok = (body: unknown, status = 200) =>
        ({ ok: true, status, json: async () => body }) as Response;
      if (url.startsWith("/api/campaigns/joinable/") && method === "POST") {
        return ok({ message: "Joined", campaignId: "camp-open1" });
      }
      if (url === "/api/campaigns/joinable") return ok({ campaigns: [JOINABLE] });
      if (url === "/api/campaigns/limit") return ok({ limit: null });
      if (url.includes("archived=1")) return ok([]);
      if (url === "/api/campaigns") return ok([]);
      if (url === "/api/posts") return ok([]);
      if (url === "/api/posts/graph-data") return ok([]);
      return ok([]);
    }) as unknown as typeof fetch,
  );
}

async function openNewCampaignModal(user: ReturnType<typeof userEvent.setup>) {
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /new campaign/i })).toBeEnabled(),
  );
  await user.click(screen.getByRole("button", { name: /new campaign/i }));
}

describe("Campaigns page · create-your-own routes into the wizard", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    pushSpy.mockReset();
    installFetch();
  });

  it("routes 'Create your own' into /campaigns/new and no longer renders the one-shot form or POSTs a campaign", async () => {
    const user = userEvent.setup();
    render(<CampaignsPageContent />);
    await openNewCampaignModal(user);

    // Switch to the Create tab. Redesign unit 3.4 replaced the modal's local
    // tab strip with the shared `ui/Tabs` primitive, so the switch now carries
    // `role="tab"` (it always should have) instead of the implicit button role.
    // The assertion is the same one, re-pointed at the accessible role the
    // control actually has.
    await user.click(screen.getByRole("tab", { name: /create your own/i }));

    // The old inline form is gone — no campaign-name input remains.
    expect(screen.queryByLabelText(/campaign name/i)).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/campaign name/i)).not.toBeInTheDocument();

    // The CTA routes to the wizard route.
    await user.click(screen.getByRole("button", { name: /start setup/i }));
    expect(pushSpy).toHaveBeenCalledWith("/campaigns/new");

    // The page itself never POSTs to the create endpoint anymore.
    expect(
      calls.filter((c) => c.url === "/api/campaigns" && c.method === "POST"),
    ).toHaveLength(0);
  });

  it("clicking Join on an OPEN campaign routes into the join wizard and does NOT POST the join from this page", async () => {
    const user = userEvent.setup();
    render(<CampaignsPageContent />);
    await openNewCampaignModal(user);

    // Join tab is the default; the open campaign is listed.
    const joinable = await screen.findByText("Acme Open");
    expect(joinable).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^join$/i }));

    // NEW contract: Join navigates into the guided join wizard, seeded by the
    // master's id — the wizard performs the actual join at its own entry.
    await waitFor(() =>
      expect(pushSpy).toHaveBeenCalledWith("/campaigns/join?master=open1"),
    );

    // The campaigns page itself must NEVER hit the join endpoint anymore — a
    // one-click POST here is exactly the behavior we replaced.
    expect(
      calls.filter(
        (c) =>
          c.url.startsWith("/api/campaigns/joinable/") && c.method === "POST",
      ),
    ).toHaveLength(0);

    // And it must not route into the CREATE wizard.
    expect(pushSpy).not.toHaveBeenCalledWith("/campaigns/new");
  });
});
