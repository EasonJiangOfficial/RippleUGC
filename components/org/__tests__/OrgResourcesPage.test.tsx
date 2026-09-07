// @vitest-environment jsdom
/**
 * OrgResourcesPage — the UI defects a Playwright pass reproduced.
 *
 * The headline one: the rename <input> was nested INSIDE the folder-row
 * <button onClick={navigate}>. Chromium natively activates an ancestor
 * <button> on Space, and React's stopPropagation cannot cancel that — so every
 * space key aborted the rename, discarded the typed text and navigated into the
 * folder. A leader literally could not name a folder "Brand kit".
 *
 * That is a STRUCTURAL bug, so the regression test is structural: the rename
 * input must not have a <button> ancestor. Asserting on a simulated Space
 * keypress would be testing jsdom's (absent) native activation behaviour, not
 * the fix.
 */
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import OrgResourcesPage from "@/components/org/OrgResourcesPage";

type Contents = {
  folderId: string | null;
  breadcrumbs: { id: string; name: string }[];
  folders: unknown[];
  resources: unknown[];
};

const folder = (over: Record<string, unknown> = {}) => ({
  id: "f1",
  name: "Brand kit",
  parentId: null,
  sortOrder: 0,
  createdAt: new Date(0).toISOString(),
  childFolderCount: 0,
  resourceCount: 2,
  ...over,
});

const resource = (over: Record<string, unknown> = {}) => ({
  id: "r1",
  kind: "PDF",
  title: "Q3 brand guidelines and tone of voice reference document",
  url: null,
  mimeType: "application/pdf",
  sizeBytes: 1024 * 1024,
  filename: "guidelines.pdf",
  folderId: null,
  sortOrder: 0,
  createdAt: new Date(0).toISOString(),
  downloadUrl: "https://s3.example/signed",
  ...over,
});

function contents(over: Partial<Contents> = {}): Contents {
  return {
    folderId: null,
    breadcrumbs: [],
    folders: [],
    resources: [],
    ...over,
  };
}

/** Route-aware fetch stub. `onCall` lets a test observe requests. */
function stubFetch(
  body: Contents,
  opts: {
    onCall?: (url: string, init?: RequestInit) => void;
    listStatus?: number;
  } = {},
) {
  const fn = vi.fn(async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    opts.onCall?.(u, init);
    if (u.startsWith("/api/org/resources") && (!init || !init.method || init.method === "GET")) {
      if (opts.listStatus && opts.listStatus >= 400) {
        return new Response(JSON.stringify({ error: "Boom" }), {
          status: opts.listStatus,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.pushState({}, "", "/");
});

describe("folder rename is not trapped inside a button (BLOCKER)", () => {
  it("renders the rename input with NO <button> ancestor", async () => {
    stubFetch(contents({ folders: [folder()] }));
    const user = userEvent.setup();
    render(<OrgResourcesPage />);

    await screen.findByText("Brand kit");
    await user.click(screen.getByTitle("Rename"));

    const input = await screen.findByDisplayValue("Brand kit");
    // The whole bug in one assertion: an <input> inside a <button> gets the
    // button activated by Space, which cannot be prevented from React.
    expect(input.closest("button")).toBeNull();
  });

  it("accepts a space in a folder name without losing the text", async () => {
    stubFetch(contents({ folders: [folder({ name: "Brand" })] }));
    const user = userEvent.setup();
    render(<OrgResourcesPage />);

    await screen.findByText("Brand");
    await user.click(screen.getByTitle("Rename"));

    const input = await screen.findByDisplayValue("Brand");
    await user.clear(input);
    await user.type(input, "Brand kit two");
    expect(input).toHaveValue("Brand kit two");
  });

  it("keeps a navigation affordance for the folder row", async () => {
    stubFetch(contents({ folders: [folder()] }));
    render(<OrgResourcesPage />);
    // The folder name remains clickable to drill in.
    const open = await screen.findByRole("button", { name: /Brand kit/ });
    expect(open).toBeTruthy();
  });
});

describe("row title truncation (HIGH)", () => {
  it("does not put `truncate` on a flex container, where ellipsis cannot apply", async () => {
    stubFetch(contents({ resources: [resource()] }));
    render(<OrgResourcesPage />);

    const link = await screen.findByRole("link", {
      name: /Q3 brand guidelines/,
    });
    const cls = link.className;
    // `text-overflow: ellipsis` is ignored on a flex container, so the title
    // was cut mid-word with no "…" while the <p> below it ellipsized fine.
    const isFlex = /(^|\s)flex(\s|$)/.test(cls);
    const truncatesItself = /(^|\s)truncate(\s|$)/.test(cls);
    expect(isFlex && truncatesItself).toBe(false);
  });

  it("still ellipsizes the title text somewhere in the row", async () => {
    stubFetch(contents({ resources: [resource()] }));
    render(<OrgResourcesPage />);
    const link = await screen.findByRole("link", {
      name: /Q3 brand guidelines/,
    });
    const truncating =
      link.querySelector(".truncate") ??
      (link.className.includes("truncate") ? link : null);
    expect(truncating).not.toBeNull();
  });
});

describe("unavailable resource (MEDIUM)", () => {
  it("labels a row whose signed URL failed instead of rendering dead text", async () => {
    stubFetch(
      contents({ resources: [resource({ downloadUrl: null, url: null })] }),
    );
    render(<OrgResourcesPage />);

    await screen.findByText(/Q3 brand guidelines/);
    expect(screen.getByText(/unavailable/i)).toBeTruthy();
  });

  it("does not label a healthy row as unavailable", async () => {
    stubFetch(contents({ resources: [resource()] }));
    render(<OrgResourcesPage />);
    await screen.findByRole("link", { name: /Q3 brand guidelines/ });
    expect(screen.queryByText(/unavailable/i)).toBeNull();
  });
});

describe("failed load (LOW)", () => {
  it("offers a retry instead of a blank page", async () => {
    const fetchMock = stubFetch(contents(), { listStatus: 500 });
    const user = userEvent.setup();
    render(<OrgResourcesPage />);

    const retry = await screen.findByRole("button", { name: /try again|retry/i });
    const before = fetchMock.mock.calls.length;
    await user.click(retry);
    await waitFor(() =>
      expect(fetchMock.mock.calls.length).toBeGreaterThan(before),
    );
  });
});

describe("empty state copy (LOW)", () => {
  it("does not claim a folder is empty at the root", async () => {
    stubFetch(contents());
    render(<OrgResourcesPage />);
    const panel = await screen.findByTestId("org-resources-empty");
    expect(within(panel).queryByText(/this folder is empty/i)).toBeNull();
  });

  it("does say the folder is empty inside a real folder", async () => {
    stubFetch(
      contents({
        folderId: "f1",
        breadcrumbs: [{ id: "f1", name: "Brand kit" }],
      }),
    );
    render(<OrgResourcesPage />);
    const panel = await screen.findByTestId("org-resources-empty");
    // Must be the FOLDER copy specifically — asserting /empty/i alone passed
    // vacuously against the root copy ("Your library is empty").
    expect(within(panel).getByText(/this folder is empty/i)).toBeTruthy();
    expect(within(panel).queryByText(/your library is empty/i)).toBeNull();
  });
});

describe("delete confirmations name the real blast radius (fix 2)", () => {
  it("re-confirms with the attachment counts the server reports, then retries with confirm=1", async () => {
    const calls: { url: string; method?: string }[] = [];
    const fn = vi.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      calls.push({ url: u, method: init?.method });
      if (init?.method === "DELETE" && !u.includes("confirm=1")) {
        return new Response(
          JSON.stringify({
            error: "Still attached",
            attached: { lessons: 3, steps: 1, total: 4 },
          }),
          { status: 409, headers: { "Content-Type": "application/json" } },
        );
      }
      if (init?.method === "DELETE") {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(
        JSON.stringify(contents({ resources: [resource()] })),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fn);

    const messages: string[] = [];
    vi.stubGlobal(
      "confirm",
      vi.fn((m?: string) => {
        messages.push(String(m));
        return true;
      }),
    );

    const user = userEvent.setup();
    render(<OrgResourcesPage />);
    await screen.findByText(/Q3 brand guidelines/);
    await user.click(screen.getByTitle("Delete"));

    await waitFor(() =>
      expect(calls.some((c) => c.url.includes("confirm=1"))).toBe(true),
    );
    // The second dialog must state the real numbers, not a vague warning.
    expect(messages.join("\n")).toMatch(/3 lesson/i);
    expect(messages.join("\n")).toMatch(/1 roadmap step/i);
  });

  it("aborts without any confirm=1 call when the leader declines", async () => {
    const calls: string[] = [];
    const fn = vi.fn(async (url: unknown, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${String(url)}`);
      if (init?.method === "DELETE") {
        return new Response(
          JSON.stringify({ attached: { lessons: 2, steps: 0, total: 2 } }),
          { status: 409, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify(contents({ resources: [resource()] })),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fn);
    // First dialog yes, second (the blast-radius one) no.
    let n = 0;
    vi.stubGlobal("confirm", vi.fn(() => ++n === 1));

    const user = userEvent.setup();
    render(<OrgResourcesPage />);
    await screen.findByText(/Q3 brand guidelines/);
    await user.click(screen.getByTitle("Delete"));

    await waitFor(() => expect(n).toBe(2));
    expect(calls.some((c) => c.includes("confirm=1"))).toBe(false);
  });
});

describe("upload uses presigned direct-to-S3 PUT (fix 1)", () => {
  it("presigns, PUTs the bytes to S3, then records the row", async () => {
    const seen: string[] = [];
    const fn = vi.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      seen.push(`${init?.method ?? "GET"} ${u}`);
      if (u.includes("/upload-url")) {
        return new Response(
          JSON.stringify({
            uploadUrl: "https://s3.example/put?sig=1",
            storagePath: "org-resources/org-A/abc/deck.pdf",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (u.startsWith("https://s3.example/put")) {
        return new Response(null, { status: 200 });
      }
      if (init?.method === "POST") {
        return new Response(JSON.stringify({ resource: resource() }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify(contents()), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fn);

    render(<OrgResourcesPage />);
    await screen.findByText(/Upload/);

    const input = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    const file = new File(["x".repeat(64)], "deck.pdf", {
      type: "application/pdf",
    });
    await userEvent.setup().upload(input, file);

    await waitFor(() =>
      expect(seen.some((s) => s.includes("/upload-url"))).toBe(true),
    );
    await waitFor(() =>
      expect(seen.some((s) => s.startsWith("PUT https://s3.example/put"))).toBe(
        true,
      ),
    );
    // The bytes must NOT be proxied through the Next route any more.
    expect(seen.filter((s) => s === "POST /api/org/resources").length).toBe(1);
  });
});

/**
 * External-review findings on the admin resource-creation write hole.
 *
 * Round 2 tried to carry admin intent across a navigation to
 * /community/resources with a query param — a THIRD review found that (a)
 * the param does not survive a SECOND in-page action (open a folder, create
 * inside it, refresh, ...) and (b) /community/resources is unreachable for
 * an admin with no org at all (app/community/layout.tsx's guard). Both are
 * fixed by giving resources its own admin tab
 * (app/admin/components/AdminEditorResourcesTab.tsx — this SAME component,
 * mounted at `/admin`) instead of navigating anywhere. These tests render
 * this page AS that tab would (pathname `/admin`) and prove the header
 * survives however many in-page actions happen, because there is nothing
 * carried to lose: `adminPlatformScopeHeader()` re-reads the URL fresh on
 * every call, and the URL never changes.
 */
describe("mounted as the admin's Editor Resources tab (pathname /admin — the fix for the resource-creation hole)", () => {
  function headerOf(init?: RequestInit): string | null {
    return (init?.headers as Record<string, string> | undefined)?.[
      "x-admin-platform-scope"
    ] ?? null;
  }

  it("upload (presign + confirm) carries the header — the raw S3 PUT never does", async () => {
    window.history.pushState({}, "", "/admin?tab=editor-resources");
    const calls: { url: string; method?: string; header: string | null }[] = [];
    const fn = vi.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      calls.push({ url: u, method: init?.method, header: headerOf(init) });
      if (u.includes("/upload-url")) {
        return new Response(
          JSON.stringify({
            uploadUrl: "https://s3.example/put?sig=1",
            storagePath: "org-resources/platform-org/abc/deck.pdf",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (u.startsWith("https://s3.example/put")) {
        return new Response(null, { status: 200 });
      }
      if (init?.method === "POST" && u === "/api/org/resources") {
        return new Response(JSON.stringify({ resource: resource() }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify(contents()), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fn);

    render(<OrgResourcesPage />);
    await screen.findByText(/Upload/);
    const input = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    const file = new File(["x".repeat(64)], "deck.pdf", {
      type: "application/pdf",
    });
    await userEvent.setup().upload(input, file);

    await waitFor(() =>
      expect(calls.some((c) => c.url === "/api/org/resources" && c.method === "POST")).toBe(
        true,
      ),
    );

    const listCall = calls.find(
      (c) => c.url.startsWith("/api/org/resources") && (!c.method || c.method === "GET"),
    );
    const signCall = calls.find((c) => c.url.includes("/upload-url"));
    const confirmCall = calls.find(
      (c) => c.url === "/api/org/resources" && c.method === "POST",
    );
    const s3Call = calls.find((c) => c.url.startsWith("https://s3.example/put"));

    expect(listCall?.header).toBe("1");
    expect(signCall?.header).toBe("1");
    expect(confirmCall?.header).toBe("1");
    // THE invariant that would 403 the upload if it regressed the other way.
    expect(s3Call?.header).toBeNull();
  });

  /**
   * THE TWO-STEP ASSERTION that would have caught round 2: arrive, take a
   * SECOND independent action (open a folder), THEN create a resource
   * inside it. A query-param-based signal dies exactly here — a
   * pathname-based one, mounted as a real admin tab, cannot.
   */
  it("SECOND action still targets the platform org: open a folder, then create a link resource inside it", async () => {
    window.history.pushState({}, "", "/admin?tab=editor-resources");
    const calls: { url: string; method?: string; header: string | null }[] = [];
    const fn = vi.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      calls.push({ url: u, method: init?.method, header: headerOf(init) });
      if (init?.method === "POST" && u === "/api/org/resources") {
        return new Response(JSON.stringify({ resource: resource() }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (u.includes("folderId=f1")) {
        return new Response(
          JSON.stringify(
            contents({
              folderId: "f1",
              breadcrumbs: [{ id: "f1", name: "Ripple Assets" }],
            }),
          ),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify(contents({ folders: [folder()] })), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fn);

    const user = userEvent.setup();
    render(<OrgResourcesPage />);

    // Step 1: arrive, list loads (already proven above) — now take a SECOND
    // action: open the folder.
    const openFolder = await screen.findByRole("button", { name: /Brand kit/ });
    await user.click(openFolder);
    await waitFor(() =>
      expect(calls.some((c) => c.url.includes("folderId=f1"))).toBe(true),
    );
    expect(calls.find((c) => c.url.includes("folderId=f1"))?.header).toBe("1");

    // Step 2: THIRD action — create a link resource while inside that folder.
    await user.click(screen.getByRole("button", { name: /Add link/ }));
    await user.type(screen.getByPlaceholderText("Title"), "Brand kit PDF");
    await user.type(screen.getByPlaceholderText("https://…"), "https://example.com/kit.pdf");
    await user.click(screen.getAllByRole("button", { name: /^Add link$/ })[1]);

    await waitFor(() =>
      expect(calls.some((c) => c.url === "/api/org/resources" && c.method === "POST")).toBe(
        true,
      ),
    );
    const createCall = calls.find(
      (c) => c.url === "/api/org/resources" && c.method === "POST",
    );
    expect(createCall?.header).toBe("1");
  });

  it("folder creation carries the header too (a second write route, same fetch chokepoint)", async () => {
    window.history.pushState({}, "", "/admin?tab=editor-resources");
    const calls: { url: string; method?: string; header: string | null }[] = [];
    const fn = vi.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      calls.push({ url: u, method: init?.method, header: headerOf(init) });
      if (init?.method === "POST" && u === "/api/org/resources/folders") {
        return new Response(JSON.stringify({ folder: folder() }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify(contents()), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fn);

    const user = userEvent.setup();
    render(<OrgResourcesPage />);
    // The empty state repeats the toolbar's "New folder" CTA — either one
    // opens the same form, so the first match is fine.
    const newFolderButtons = await screen.findAllByRole("button", {
      name: /New folder/,
    });
    await user.click(newFolderButtons[0]);
    await user.type(screen.getByPlaceholderText("Folder name"), "Ripple Assets");
    await user.click(screen.getByRole("button", { name: /^Create$/ }));

    await waitFor(() =>
      expect(calls.some((c) => c.url === "/api/org/resources/folders")).toBe(true),
    );
    expect(calls.find((c) => c.url === "/api/org/resources/folders")?.header).toBe("1");
  });

  it("a real leader's own /community/resources visit never carries the header, no matter how many actions they take", async () => {
    window.history.pushState({}, "", "/community/resources");
    const calls: { url: string; header: string | null }[] = [];
    const fn = vi.fn(async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), header: headerOf(init) });
      if (init?.method === "POST" && String(url) === "/api/org/resources/folders") {
        return new Response(JSON.stringify({ folder: folder() }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify(contents()), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fn);

    const user = userEvent.setup();
    render(<OrgResourcesPage />);
    const newFolderButtons = await screen.findAllByRole("button", {
      name: /New folder/,
    });
    await user.click(newFolderButtons[0]);
    await user.type(screen.getByPlaceholderText("Folder name"), "My Org's Folder");
    await user.click(screen.getByRole("button", { name: /^Create$/ }));

    await waitFor(() =>
      expect(calls.some((c) => c.url === "/api/org/resources/folders")).toBe(true),
    );
    expect(calls.every((c) => c.header === null)).toBe(true);
  });
});

/**
 * The org hid Resources for this seat's role (role-visibility audit,
 * 2026-08-28). `lib/org/nav-feature-guard.ts` answers 404
 * `{ error: "resources_hidden" }`. The confined EDITOR/VA reader used to get
 * that literal string in a red error box, beside a "Try again" button that
 * could never work — there was nothing to retry, the answer was the org's own
 * setting. Same shape as the `roadmap_disabled` state in
 * app/community/roadmap/page.tsx.
 */
describe("Resources hidden for this role", () => {
  function stubHidden() {
    const fn = vi.fn(async (url: unknown) => {
      if (String(url).startsWith("/api/org/resources")) {
        return new Response(JSON.stringify({ error: "resources_hidden" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fn);
    return fn;
  }

  it("explains the setting instead of printing the raw error code", async () => {
    stubHidden();
    render(<OrgResourcesPage readOnly />);

    expect(await screen.findByText(/turned Resources off/i)).toBeTruthy();
    expect(screen.queryByText(/resources_hidden/)).toBeNull();
  });

  it("offers NO retry — there is nothing to retry", async () => {
    stubHidden();
    render(<OrgResourcesPage readOnly />);

    await screen.findByText(/turned Resources off/i);
    expect(
      screen.queryByRole("button", { name: /try again|retry/i }),
    ).toBeNull();
  });

  it("CONTRAST: an ordinary failure is still an error, with a retry", async () => {
    stubFetch(contents(), { listStatus: 500 });
    render(<OrgResourcesPage readOnly />);

    expect(
      await screen.findByRole("button", { name: /try again|retry/i }),
    ).toBeTruthy();
    expect(screen.queryByText(/turned Resources off/i)).toBeNull();
  });
});

/**
 * ═══ A RAW CODE IS NEVER THE COPY, AND A REFUSAL IS NEVER RETRYABLE ════════
 *
 * The owner opened /editor/resources as `editor@ripple.local` and read:
 *
 *     Forbidden                                        [ Try again ]
 *
 * Two separate defects in one box. The 403 was lib/community/auth.ts handing
 * a pool editor's platform seat a blanket refusal (fixed there — the seat now
 * READS and only writes are refused). This describe pins the OTHER half: the
 * page printed the server's raw `error` string, so an HTTP reason phrase became
 * user copy, and it offered a retry for a refusal that will answer identically
 * forever.
 *
 * `resources_hidden` had already been special-cased one code at a time; the
 * next code walked through the same hole. So this asserts the CLASS behaviour,
 * not another single code.
 *
 * Every case here FAILS against the pre-fix component: it rendered `{error}`
 * straight from `code || "Request failed"` with an unconditional button.
 */
describe("a refusal never leaks a code and never offers a dead retry", () => {
  function stubRefusal(status: number, body: unknown) {
    const fn = vi.fn(async (url: unknown) => {
      if (String(url).startsWith("/api/org/resources")) {
        return new Response(JSON.stringify(body), {
          status,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fn);
    return fn;
  }

  it("turns a bare 403 `Forbidden` into a sentence a person can act on", async () => {
    stubRefusal(403, { error: "Forbidden" });
    render(<OrgResourcesPage readOnly />);

    expect(await screen.findByText(/do not have access/i)).toBeTruthy();
    expect(screen.queryByText(/^Forbidden$/)).toBeNull();
  });

  it("offers NO retry on a 403 — repeating it cannot change the answer", async () => {
    stubRefusal(403, { error: "Forbidden" });
    render(<OrgResourcesPage readOnly />);

    await screen.findByText(/do not have access/i);
    expect(
      screen.queryByRole("button", { name: /try again|retry/i }),
    ).toBeNull();
  });

  it("does the same for 401 and 404, not just the one code that was reported", async () => {
    for (const [status, code, expected] of [
      [401, "Unauthorized", /session has expired/i],
      [404, "NotFound", /no longer here/i],
    ] as const) {
      stubRefusal(status, { error: code });
      const view = render(<OrgResourcesPage readOnly />);
      expect(await screen.findByText(expected)).toBeTruthy();
      expect(screen.queryByText(new RegExp(`^${code}$`))).toBeNull();
      expect(
        screen.queryByRole("button", { name: /try again|retry/i }),
      ).toBeNull();
      view.unmount();
    }
  });

  it("KEEPS the server's own message when it is a real sentence", async () => {
    // app/api/org/resources/write-guard.ts already answers in plain English —
    // the class fallback must not overwrite a better, route-specific reason.
    stubRefusal(403, {
      error:
        "Resources are managed by your org. You can view and download them, but not change them.",
    });
    render(<OrgResourcesPage readOnly />);

    expect(await screen.findByText(/managed by your org/i)).toBeTruthy();
  });

  it("CONTRAST: a 500 is our fault and IS retryable", async () => {
    stubRefusal(500, { error: "Boom" });
    render(<OrgResourcesPage readOnly />);

    expect(
      await screen.findByRole("button", { name: /try again|retry/i }),
    ).toBeTruthy();
    // ...and still not the raw token.
    expect(screen.queryByText(/^Boom$/)).toBeNull();
  });
});
