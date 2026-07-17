// @vitest-environment jsdom
/**
 * End-to-end driver behaviour for the JOIN wizard (app/campaigns/join/page.tsx)
 * under COMMIT-AT-FINISH (Resolution B).
 *
 * The owner contract this pins:
 *   - ENTRY previews the master READ-ONLY (GET /api/campaigns/joinable/[master])
 *     and performs ZERO writes: no POST /join, no create, until FINISH. Abandoning
 *     at any step leaves zero residue (nothing exists yet).
 *   - Every editable step "saves" into CLIENT-HELD state only — NO network call
 *     mid-wizard. The ONE commit is the finish POST /api/campaigns/joinable/
 *     [master]/join, whose body carries the joiner's accumulated edits.
 *   - CASE A (brand replica): step 1 (name & color) SKIPPED; steps 2-4 (hashtags
 *     / limit / pay) render READ-ONLY, prefilled; the finish POST carries NO
 *     brand-controlled fields (belt) — even a tampered seed name never reaches it.
 *   - CASE B (standalone): step 1 renders + is editable; every later step is
 *     editable + prefilled; the finish POST body carries the exact edits.
 *   - entry failures BEFORE the wizard opens: preview 403 → creator-required
 *     screen; preview 404 → inline error. FINISH plan-cap → capped screen.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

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

import JoinCampaignWizardPage from "@/app/campaigns/join/page";

interface Resp {
  ok: boolean;
  status: number;
  body: Record<string, unknown> | null;
}
let calls: { url: string; method: string; body?: Record<string, unknown> }[];

/** Brand master preview (CASE A) — brandId set → steps 2-4 read-only. */
function brandPreview(): Resp {
  return {
    ok: true,
    status: 200,
    body: {
      id: "master-a",
      name: "Acme Open",
      color: "#111111",
      brandId: "brand-7", // CASE A
      description: "desc",
      defaultHashtags: "#brand #fixed",
      dailyVideos: 4,
      paymentPerVideo: 25,
      basePayMinViews: 1000,
      viewBonuses: null,
      viewBonusMode: "REPLACE",
      cpmRate: null,
      cpmViewUnit: 1000,
      cpmCapViews: null,
      cpmMinViews: null,
    },
  };
}

/** Standalone master preview (CASE B) — brandId null → everything editable. */
function standalonePreview(): Resp {
  return {
    ok: true,
    status: 200,
    body: {
      id: "master-b",
      name: "Solo Run",
      color: "#2563eb",
      brandId: null, // CASE B
      description: "desc",
      defaultHashtags: "#seed",
      dailyVideos: 2,
      paymentPerVideo: 10,
      basePayMinViews: 0,
      viewBonuses: null,
      viewBonusMode: "REPLACE",
      cpmRate: null,
      cpmViewUnit: 1000,
      cpmCapViews: null,
      cpmMinViews: null,
    },
  };
}

const FINISH_OK = (id: string): Resp => ({
  ok: true,
  status: 201,
  body: { message: "Joined", campaignId: id },
});

/**
 * Wire the fetch stub: GET /api/campaigns/joinable/<master> → preview; POST
 * .../join → finish. Records every call so the test can assert what (if
 * anything) was written and when.
 */
function installFetch(preview: Resp, finish: Resp) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      const mk = (r: Resp) =>
        ({ ok: r.ok, status: r.status, json: async () => r.body }) as Response;
      if (url.includes("/join") && method === "POST") return mk(finish);
      if (method === "GET" && url.includes("/api/campaigns/joinable/")) {
        return mk(preview);
      }
      return mk({ ok: true, status: 200, body: {} });
    }) as unknown as typeof fetch,
  );
}

function setMaster(id: string) {
  window.history.replaceState({}, "", `/campaigns/join?master=${id}`);
}

const postCalls = () => calls.filter((c) => c.method === "POST");
const previewGets = () =>
  calls.filter(
    (c) => c.method === "GET" && c.url.includes("/api/campaigns/joinable/"),
  );

beforeEach(() => {
  vi.restoreAllMocks();
  pushSpy.mockReset();
});

describe("JoinCampaignWizard · entry is a read-only preview (ZERO writes)", () => {
  it("opens on the preview, issues exactly ONE preview GET and ZERO writes before finish", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), FINISH_OK("replica-1"));
    render(<JoinCampaignWizardPage />);

    await screen.findByRole("heading", { name: /default hashtags/i });
    expect(previewGets()).toHaveLength(1);
    // The preview was a GET, not a POST — nothing was written at entry.
    expect(postCalls()).toHaveLength(0);
    // The preview hit the master id (the finish-commit target), not a replica.
    expect(previewGets()[0].url).toContain("master-a");
  });

  it("(b) ABANDON — walking to review then exiting writes NOTHING (no POST /join at any step)", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), FINISH_OK("replica-1"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    await screen.findByRole("heading", { name: /default hashtags/i });
    expect(postCalls()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: /continue/i })); // → limit
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(postCalls()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: /continue/i })); // → pay
    await screen.findByRole("heading", { name: /pay structure/i });
    expect(postCalls()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: /continue/i })); // → connect-later
    await screen.findByRole("heading", { name: /connect accounts/i });
    expect(postCalls()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: /continue/i })); // → review
    await screen.findByRole("heading", { name: /review & finish/i });

    // Reached the LAST step without a single write. Now ABANDON via Cancel
    // (the shell's exit button is labelled "Back to campaigns").
    expect(postCalls()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: /back to campaigns/i }));
    expect(pushSpy).toHaveBeenCalledWith("/campaigns");
    // Still zero writes — abandoning left zero residue.
    expect(postCalls()).toHaveLength(0);
  });
});

describe("JoinCampaignWizard · CASE A brand replica (read-only 2-4, commit at finish)", () => {
  it("prefills + locks hashtags/limit/pay, skips step 1, and the finish POST carries NO brand fields", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), FINISH_OK("replica-1"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    // Step 2 — hashtags: prefilled AND disabled; step 1 (name) NEVER renders.
    await screen.findByRole("heading", { name: /default hashtags/i });
    expect(
      screen.queryByRole("heading", { name: /name & color/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/campaign name/i)).not.toBeInTheDocument();
    const tags = screen.getByLabelText(/hashtags/i) as HTMLInputElement;
    expect(tags.value).toBe("#brand #fixed");
    expect(tags).toBeDisabled();
    expect(screen.getByText("Set by the brand")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Step 3 — daily limit prefilled to 4, steppers disabled.
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(screen.getByText("4 videos per day")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /increase daily videos/i }),
    ).toBeDisabled();

    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Step 4 — pay base rate prefilled to 25 and disabled.
    await screen.findByRole("heading", { name: /pay structure/i });
    const basePay = screen.getByLabelText(/base pay per video/i) as HTMLInputElement;
    expect(basePay.value).toBe("25");
    expect(basePay).toBeDisabled();

    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Step 5 — connect-later (informational, no OAuth) → Step 6 review.
    await screen.findByRole("heading", { name: /connect accounts/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));

    await screen.findByRole("heading", { name: /review & finish/i });
    expect(screen.getByText("$25/video · min 1K views")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /go to campaign/i }));
    await waitFor(() =>
      expect(pushSpy).toHaveBeenCalledWith("/campaigns/replica-1"),
    );

    // THE money/authz rail: exactly ONE commit POST, and its body carried NO
    // brand-controlled field (the read-only steps never wrote to client state).
    const posts = postCalls();
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toContain("master-a");
    const sent = posts[0].body ?? {};
    for (const k of [
      "name",
      "color",
      "paymentPerVideo",
      "basePayMinViews",
      "defaultHashtags",
      "dailyVideos",
    ]) {
      expect(k in sent).toBe(false);
    }
  });

  it("notes stay editable on a brand replica — the finish POST carries ONLY notes", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), FINISH_OK("replica-1"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /daily video limit/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /pay structure/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /connect accounts/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));

    await screen.findByRole("heading", { name: /review & finish/i });
    await user.type(
      screen.getByLabelText(/personal notes/i),
      "remember to post mornings",
    );
    await user.click(screen.getByRole("button", { name: /go to campaign/i }));

    await waitFor(() =>
      expect(pushSpy).toHaveBeenCalledWith("/campaigns/replica-1"),
    );
    const posts = postCalls();
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toEqual({ notes: "remember to post mornings" });
  });

  it("NEGATIVE — a tampered seed name never reaches the finish POST (step 1 gated on brandId)", async () => {
    setMaster("master-a");
    const tampered = brandPreview();
    tampered.body!.name = "<script>alert(document.cookie)</script>";
    installFetch(tampered, FINISH_OK("replica-1"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    await screen.findByRole("heading", { name: /default hashtags/i });
    expect(
      screen.queryByRole("heading", { name: /name & color/i }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /daily video limit/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /pay structure/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /connect accounts/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /review & finish/i });
    await user.type(screen.getByLabelText(/personal notes/i), "note");
    await user.click(screen.getByRole("button", { name: /go to campaign/i }));

    await waitFor(() =>
      expect(pushSpy).toHaveBeenCalledWith("/campaigns/replica-1"),
    );
    const posts = postCalls();
    expect(posts).toHaveLength(1);
    expect("name" in (posts[0].body ?? {})).toBe(false);
    expect(posts[0].body).toEqual({ notes: "note" });
  });
});

describe("JoinCampaignWizard · CASE B standalone replica (all editable, commit at finish)", () => {
  it("prefills every step incl step 1, and the finish POST carries the exact edits", async () => {
    setMaster("master-b");
    installFetch(standalonePreview(), FINISH_OK("replica-2"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    // Step 1 — name & color prefilled, editable.
    await screen.findByRole("heading", { name: /name & color/i });
    const nameInput = screen.getByLabelText(/campaign name/i) as HTMLInputElement;
    expect(nameInput.value).toBe("Solo Run");
    await user.clear(nameInput);
    await user.type(nameInput, "My Own Run");
    await user.click(screen.getByRole("button", { name: /use color #10b981/i }));
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Step 2 — hashtags prefilled + editable.
    await screen.findByRole("heading", { name: /default hashtags/i });
    const tags = screen.getByLabelText(/hashtags/i) as HTMLInputElement;
    expect(tags.value).toBe("#seed");
    expect(tags).not.toBeDisabled();
    expect(screen.queryByText("Set by the brand")).not.toBeInTheDocument();
    await user.clear(tags);
    await user.type(tags, "#seed #more");
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Step 3 — daily limit prefilled to 2, editable → 3.
    await screen.findByRole("heading", { name: /daily video limit/i });
    expect(screen.getByText("2 videos per day")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /increase daily videos/i }));
    expect(screen.getByText("3 videos per day")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Step 4 — pay prefilled to 10, editable → 20.
    await screen.findByRole("heading", { name: /pay structure/i });
    const basePay = screen.getByLabelText(/base pay per video/i) as HTMLInputElement;
    expect(basePay.value).toBe("10");
    expect(basePay).not.toBeDisabled();
    await user.clear(basePay);
    await user.type(basePay, "20");
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // Step 5 connect-later → Step 6 review reflects the edits.
    await screen.findByRole("heading", { name: /connect accounts/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /review & finish/i });
    expect(screen.getByText("My Own Run")).toBeInTheDocument();
    expect(screen.getByText("#more")).toBeInTheDocument();
    expect(screen.getByText("3 videos / day")).toBeInTheDocument();
    expect(screen.getByText("$20/video")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /go to campaign/i }));
    await waitFor(() =>
      expect(pushSpy).toHaveBeenCalledWith("/campaigns/replica-2"),
    );

    // Exactly ONE commit POST; its body carries the exact edits.
    const posts = postCalls();
    expect(posts).toHaveLength(1);
    const sent = posts[0].body ?? {};
    expect(sent.name).toBe("My Own Run");
    expect(sent.color).toBe("#10b981");
    expect(sent.defaultHashtags).toBe("#seed #more");
    expect(sent.dailyVideos).toBe(3);
    expect(sent.paymentPerVideo).toBe(20);
  });

  it("NEGATIVE — clearing the name blocks Continue on step 1 and never opens step 2 or writes", async () => {
    setMaster("master-b");
    installFetch(standalonePreview(), FINISH_OK("replica-2"));
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    await screen.findByRole("heading", { name: /name & color/i });
    await user.clear(screen.getByLabelText(/campaign name/i));
    expect(screen.getByRole("button", { name: /continue/i })).toBeDisabled();
    expect(
      screen.queryByRole("heading", { name: /default hashtags/i }),
    ).not.toBeInTheDocument();
    expect(postCalls()).toHaveLength(0);
  });
});

describe("JoinCampaignWizard · entry + finish failures", () => {
  it("preview 403 → creator-required screen, no wizard, and NO commit POST", async () => {
    setMaster("master-a");
    installFetch(
      { ok: false, status: 403, body: { error: "Only creator accounts can join a brand campaign." } },
      FINISH_OK("x"),
    );
    render(<JoinCampaignWizardPage />);

    await screen.findByText(/creator account required/i);
    expect(
      screen.queryByRole("heading", { name: /default hashtags/i }),
    ).not.toBeInTheDocument();
    expect(postCalls()).toHaveLength(0);
  });

  it("preview 404 → inline error, wizard does NOT open, NO commit POST", async () => {
    setMaster("master-a");
    installFetch(
      { ok: false, status: 404, body: { error: "This campaign is not open for joining." } },
      FINISH_OK("x"),
    );
    render(<JoinCampaignWizardPage />);

    await screen.findByText(/couldn't join/i);
    expect(
      screen.queryByRole("heading", { name: /default hashtags/i }),
    ).not.toBeInTheDocument();
    expect(postCalls()).toHaveLength(0);
  });

  it("FINISH plan-cap (403 upgradeRequired) → capped screen after the commit attempt", async () => {
    setMaster("master-a");
    installFetch(brandPreview(), {
      ok: false,
      status: 403,
      body: { error: "Campaign limit reached.", upgradeRequired: true },
    });
    const user = userEvent.setup();
    render(<JoinCampaignWizardPage />);

    // Walk to review, then finish → the commit returns capped.
    await screen.findByRole("heading", { name: /default hashtags/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /daily video limit/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /pay structure/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /connect accounts/i });
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await screen.findByRole("heading", { name: /review & finish/i });
    await user.click(screen.getByRole("button", { name: /go to campaign/i }));

    await screen.findByText(/campaign limit reached/i);
    expect(
      screen.getByRole("button", { name: /upgrade plan/i }),
    ).toBeInTheDocument();
    // The commit was attempted exactly once; no redirect happened.
    expect(postCalls()).toHaveLength(1);
    expect(pushSpy).not.toHaveBeenCalledWith(expect.stringContaining("/campaigns/"));
  });
});
