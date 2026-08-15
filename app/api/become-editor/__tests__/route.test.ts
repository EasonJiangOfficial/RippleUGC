/**
 * `POST /api/become-editor` — THE APPLICATION BOUNDARY.
 *
 * Owner, 2026-08-15, verbatim: *"for the application there should be questions
 * right now I just click the button and it just sends it, it also doesnt collect
 * my email or anything"*.
 *
 * ═══ WHAT THESE TESTS ARE FOR ══════════════════════════════════════════════
 * The FORM validates for comfort. This route validates for real. Every
 * assertion below is written against a request the browser would never send —
 * a curl, a replayed body, a client three versions out of date — because that
 * is the only population a server-side check exists for. A test that only
 * posts what the form posts proves the form, not the route.
 *
 * The provisioning module is mocked: whether `registerSelfServeEditor` writes
 * correctly is proven against the fake Prisma in
 * `lib/editor/__tests__/self-serve-signup-and-approval.test.ts` (including that
 * `approvedAt` stays NULL). What matters HERE is that a bad request never
 * REACHES it — so the strongest assertion in this file is
 * `expect(registerSelfServeEditor).not.toHaveBeenCalled()`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const sessionMock = vi.hoisted(() => ({ requireSession: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireSession: (...a: unknown[]) => sessionMock.requireSession(...a),
}));

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    editorProfile: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const provisioningMock = vi.hoisted(() => ({ registerSelfServeEditor: vi.fn() }));
vi.mock("@/lib/editor/provisioning", () => ({
  registerSelfServeEditor: (...a: unknown[]) =>
    provisioningMock.registerSelfServeEditor(...a),
}));

import { NextResponse } from "next/server";
import { GET, POST } from "../route";
import { EDITOR_MAX_ACTIVE_CLAIMS } from "@/lib/editor/capacity";
import type { EditorApplicationAnswers } from "@/lib/editor/application";

const VALID: EditorApplicationAnswers = {
  portfolioUrls: ["https://example.com/reel"],
  yearsEditing: "THREE_TO_FIVE",
  software: ["CAPCUT", "PREMIERE_PRO"],
  weeklyVideoCapacity: 5,
  turnaround: "ONE_TO_TWO_DAYS",
  discordHandle: "applicant",
};

function post(body: unknown): Request {
  return new Request("http://localhost/api/become-editor", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

/** A valid body with ONE field replaced (or removed, with `undefined`). */
function withField(key: string, value: unknown): Record<string, unknown> {
  const body: Record<string, unknown> = { ...VALID };
  if (value === undefined) delete body[key];
  else body[key] = value;
  return body;
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionMock.requireSession.mockResolvedValue({ userId: "u_1", error: null });
  provisioningMock.registerSelfServeEditor.mockResolvedValue({
    ok: true,
    editorProfileId: "ep_1",
    state: "pending",
    created: true,
    answersUpdated: true,
  });
  prismaMock.editorProfile.findUnique.mockResolvedValue(null);
  prismaMock.user.findUnique.mockResolvedValue({ email: "applicant@example.com" });
});

describe("the session is the gate, before anything else", () => {
  it("an unauthenticated POST is refused and writes nothing", async () => {
    sessionMock.requireSession.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await POST(post(VALID));

    expect(res.status).toBe(401);
    // ⚠️ The point of the assertion. A 401 that still recorded the application
    // would let anybody create an EditorProfile for a userId they guessed.
    expect(provisioningMock.registerSelfServeEditor).not.toHaveBeenCalled();
  });

  it("an unauthenticated GET leaks no application state", async () => {
    sessionMock.requireSession.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await GET(new Request("http://localhost/api/become-editor"));
    expect(res.status).toBe(401);
    expect(prismaMock.editorProfile.findUnique).not.toHaveBeenCalled();
  });
});

describe("every REQUIRED answer is required on the SERVER", () => {
  // Each of these is a field the form marks required. The form's `required`
  // attribute is a suggestion to a browser; this is the enforcement.
  for (const field of [
    "portfolioUrls",
    "yearsEditing",
    "software",
    "weeklyVideoCapacity",
    "turnaround",
    "discordHandle",
  ]) {
    it(`400s when \`${field}\` is missing, and records nothing`, async () => {
      const res = await POST(post(withField(field, undefined)));

      expect(res.status).toBe(400);
      expect(provisioningMock.registerSelfServeEditor).not.toHaveBeenCalled();
    });
  }

  it("400s on an EMPTY portfolio list — the deferred field is the required one", async () => {
    const res = await POST(post(withField("portfolioUrls", [])));
    expect(res.status).toBe(400);
    expect(provisioningMock.registerSelfServeEditor).not.toHaveBeenCalled();
  });

  it("400s on an empty software selection", async () => {
    const res = await POST(post(withField("software", [])));
    expect(res.status).toBe(400);
  });

  it('400s when "Other" is ticked with no software named', async () => {
    const res = await POST(post(withField("software", ["OTHER"])));
    expect(res.status).toBe(400);
    expect(provisioningMock.registerSelfServeEditor).not.toHaveBeenCalled();
  });

  it("400s on free text attached to an unticked Other box", async () => {
    const res = await POST(
      post({ ...VALID, software: ["CAPCUT"], softwareOther: "Kdenlive" }),
    );
    expect(res.status).toBe(400);
  });
});

describe("⛔ the URL scheme check — these strings are rendered to an ADMIN", () => {
  // `z.string().url()` would accept every one of these: `new URL()` parses them
  // happily. The admin panel turns them into an anchor it expects a person to
  // click, so the scheme allowlist is the whole defence.
  for (const hostile of [
    "javascript:alert(document.cookie)",
    "JavaScript:alert(1)",
    "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
  ]) {
    it(`refuses ${hostile.slice(0, 24)}… and never stores it`, async () => {
      const res = await POST(post(withField("portfolioUrls", [hostile])));

      expect(res.status).toBe(400);
      expect(provisioningMock.registerSelfServeEditor).not.toHaveBeenCalled();
    });
  }

  it("refuses a hostile link hidden BEHIND a good one", async () => {
    // The list is validated per element, not "does it contain one good URL".
    const res = await POST(
      post(
        withField("portfolioUrls", [
          "https://example.com/reel",
          "javascript:alert(1)",
        ]),
      ),
    );
    expect(res.status).toBe(400);
    expect(provisioningMock.registerSelfServeEditor).not.toHaveBeenCalled();
  });

  it("accepts plain http as well as https — editors host work anywhere", async () => {
    const res = await POST(post(withField("portfolioUrls", ["http://reel.example"])));
    expect(res.status).toBe(200);
  });
});

describe("numbers and free text are bounded", () => {
  it("400s on a capacity above the ladder", async () => {
    const res = await POST(post(withField("weeklyVideoCapacity", 9999)));
    expect(res.status).toBe(400);
  });

  it("400s on a capacity below 1, and on a non-integer", async () => {
    expect((await POST(post(withField("weeklyVideoCapacity", 0)))).status).toBe(400);
    expect((await POST(post(withField("weeklyVideoCapacity", 2.5)))).status).toBe(400);
    // A string that LOOKS like a number is still not a number.
    expect((await POST(post(withField("weeklyVideoCapacity", "5")))).status).toBe(400);
  });

  it("400s on an unknown enum value", async () => {
    expect((await POST(post(withField("turnaround", "WHENEVER")))).status).toBe(400);
    expect((await POST(post(withField("yearsEditing", "20_YEARS")))).status).toBe(400);
    expect((await POST(post(withField("software", ["MSPAINT"])))).status).toBe(400);
  });

  it("400s on an over-long free-text box — a textarea is an upload channel", async () => {
    expect((await POST(post({ ...VALID, notes: "x".repeat(1001) }))).status).toBe(400);
    expect((await POST(post({ ...VALID, niches: "x".repeat(201) }))).status).toBe(400);
    expect((await POST(post({ ...VALID, timezone: "x".repeat(65) }))).status).toBe(400);
    expect(
      (await POST(post({ ...VALID, discordHandle: "x".repeat(65) }))).status,
    ).toBe(400);
  });

  it("400s on more than five portfolio links", async () => {
    const res = await POST(
      post(
        withField(
          "portfolioUrls",
          Array.from({ length: 6 }, (_, i) => `https://example.com/${i}`),
        ),
      ),
    );
    expect(res.status).toBe(400);
  });

  it("400s on a malformed body rather than recording an empty application", async () => {
    expect((await POST(post("not json at all"))).status).toBe(400);
    expect((await POST(post(null))).status).toBe(400);
    // ⚠️ THE REGRESSION THIS FEATURE EXISTS TO PREVENT: the old route took NO
    // body at all and recorded an application from `{}`.
    expect((await POST(post({}))).status).toBe(400);
    expect(provisioningMock.registerSelfServeEditor).not.toHaveBeenCalled();
  });
});

describe("⛔ unknown keys never reach the Json column", () => {
  it("refuses a body carrying a field the schema does not define", async () => {
    const res = await POST(
      post({ ...VALID, approvedAt: "2020-01-01T00:00:00.000Z" }),
    );

    expect(res.status).toBe(400);
    // Mass assignment is the risk: the parsed object is written STRAIGHT into
    // `applicationAnswers`, so anything zod lets through is persisted and later
    // rendered to an admin. `.strict()` is what stops it — a `.passthrough()`
    // here would turn the application form into an arbitrary write.
    expect(provisioningMock.registerSelfServeEditor).not.toHaveBeenCalled();
  });

  it("what DOES reach provisioning contains only the declared answer keys", async () => {
    await POST(post({ ...VALID, niches: "fitness" }));

    expect(provisioningMock.registerSelfServeEditor).toHaveBeenCalledTimes(1);
    const arg = provisioningMock.registerSelfServeEditor.mock.calls[0][0] as {
      userId: string;
      answers: Record<string, unknown>;
    };
    // The userId comes from the SESSION, never from the body.
    expect(arg.userId).toBe("u_1");
    expect(Object.keys(arg.answers).sort()).toEqual(
      [
        "discordHandle",
        "niches",
        "portfolioUrls",
        "software",
        "turnaround",
        "weeklyVideoCapacity",
        "yearsEditing",
      ].sort(),
    );
  });

  it("a body claiming another user's id still applies as the SESSION user", async () => {
    await POST(post({ ...VALID, userId: "u_someone_else" }));
    // `.strict()` refuses it outright rather than quietly ignoring it, which is
    // the loudest possible answer to an attempted impersonation.
    expect(provisioningMock.registerSelfServeEditor).not.toHaveBeenCalled();
  });
});

describe("a second submit never duplicates, and never silently bins answers", () => {
  it("a pending re-apply is a 200 that stored the new answers", async () => {
    provisioningMock.registerSelfServeEditor.mockResolvedValue({
      ok: true,
      editorProfileId: "ep_1",
      state: "pending",
      created: false,
      answersUpdated: true,
    });

    const res = await POST(post(VALID));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, state: "pending", created: false });
  });

  it("⛔ an APPROVED re-apply is a 409 that SAYS the answers were not kept", async () => {
    provisioningMock.registerSelfServeEditor.mockResolvedValue({
      ok: true,
      editorProfileId: "ep_1",
      state: "approved",
      created: false,
      answersUpdated: false,
    });

    const res = await POST(post(VALID));
    const body = await res.json();

    expect(res.status).toBe(409);
    // A 200 here would be the worst outcome available: the person is told it
    // went through, and what they typed was discarded.
    expect(body.state).toBe("approved");
    expect(String(body.error)).toMatch(/already an approved/i);
  });

  it("⛔ a REVOKED re-apply is a 409, not a silent no-op and not a way back in", async () => {
    provisioningMock.registerSelfServeEditor.mockResolvedValue({
      ok: true,
      editorProfileId: "ep_1",
      state: "revoked",
      created: false,
      answersUpdated: false,
    });

    const res = await POST(post(VALID));
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.state).toBe("revoked");
    expect(String(body.error)).toMatch(/switched off/i);
  });

  it("passes a 404 from provisioning through untouched", async () => {
    provisioningMock.registerSelfServeEditor.mockResolvedValue({
      ok: false,
      status: 404,
      reason: "USER_NOT_FOUND",
      message: "No such user.",
    });

    const res = await POST(post(VALID));
    expect(res.status).toBe(404);
  });
});

describe("GET gives the form the two facts it has to state honestly", () => {
  it("returns the ACCOUNT email — which is why there is no email field", async () => {
    const res = await GET(new Request("http://localhost/api/become-editor"));
    const body = await res.json();

    expect(body.accountEmail).toBe("applicant@example.com");
    expect(body.state).toBe("none");
  });

  it("returns the real concurrency cap, not a copy of the literal", async () => {
    const res = await GET(new Request("http://localhost/api/become-editor"));
    const body = await res.json();

    // The form prints this number. `lib/editor/capacity.ts` pulls in Prisma so
    // a client component cannot import it — sending it over the wire is what
    // keeps ONE definition of 6 in the codebase.
    expect(body.maxActiveClaims).toBe(EDITOR_MAX_ACTIVE_CLAIMS);
  });

  it("returns the answers on file so a pending applicant EDITS rather than retypes", async () => {
    prismaMock.editorProfile.findUnique.mockResolvedValue({
      approvedAt: null,
      active: true,
      createdAt: new Date("2026-08-15T00:00:00.000Z"),
      applicationAnswers: VALID,
    });

    const res = await GET(new Request("http://localhost/api/become-editor"));
    const body = await res.json();

    expect(body.state).toBe("pending");
    expect(body.answers).toEqual(VALID);
  });

  it("reports revoked and approved apart — different columns, different states", async () => {
    prismaMock.editorProfile.findUnique.mockResolvedValue({
      approvedAt: new Date(),
      active: false,
      createdAt: new Date(),
      applicationAnswers: VALID,
    });
    expect((await (await GET(new Request("http://localhost/x"))).json()).state).toBe(
      "revoked",
    );

    prismaMock.editorProfile.findUnique.mockResolvedValue({
      approvedAt: new Date(),
      active: true,
      createdAt: new Date(),
      applicationAnswers: VALID,
    });
    expect((await (await GET(new Request("http://localhost/x"))).json()).state).toBe(
      "approved",
    );
  });
});
