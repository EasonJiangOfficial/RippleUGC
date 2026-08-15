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
 * External-review finding, same day: "Admin resource creation can still
 * write into UGM." Root cause — resource creation lives ENTIRELY on this
 * page (there is no admin resources tab), reached from the admin's Editor
 * Course/Roadmap tabs by a REAL navigation to /community/resources. The
 * pathname-only signal from round 1 correctly reads "false" here — the fix
 * is the carry-through query param (ADMIN_PLATFORM_SCOPE_QUERY_PARAM),
 * appended to that one link ONLY when it originates on /admin (see
 * OrgResourcePicker), and read back by every fetch this page issues via
 * `adminPlatformScopeHeader()` — EXCEPT the raw presigned PUT to S3, whose
 * signature does not cover a custom header.
 */
describe("admin-platform-scope header survives the navigation off /admin (fix for the resource-creation hole)", () => {
  function headerOf(init?: RequestInit): string | null {
    return (init?.headers as Record<string, string> | undefined)?.[
      "x-admin-platform-scope"
    ] ?? null;
  }

  it("with the carry-through param: list, presign, and confirm all carry the header — the raw S3 PUT never does", async () => {
    window.history.pushState({}, "", "/community/resources?adminPlatformScope=1");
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

  it("folder creation carries the header too (a second write route, same fetch chokepoint)", async () => {
    window.history.pushState({}, "", "/community/resources?adminPlatformScope=1");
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

  it("WITHOUT the param — a real leader's own /community/resources visit — no call ever carries the header (byte-identical, nothing gained by an admin who is not really here)", async () => {
    window.history.pushState({}, "", "/community/resources");
    const calls: { url: string; header: string | null }[] = [];
    const fn = vi.fn(async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), header: headerOf(init) });
      return new Response(JSON.stringify(contents()), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fn);

    render(<OrgResourcesPage />);
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(calls.every((c) => c.header === null)).toBe(true);
  });
});
