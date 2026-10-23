/**
 * One-click unsubscribe from the daily target emails: the signed, expiring
 * token (lib/email/unsubscribe.ts) and the GET-confirms / POST-acts route
 * (RFC 8058).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const prismaMock = vi.hoisted(() => ({ user: { updateMany: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { GET, POST } from "@/app/api/email/unsubscribe/route";
import {
  UNSUBSCRIBE_TTL_MS,
  createUnsubscribeToken,
  dailyTargetUnsubscribe,
  verifyUnsubscribeToken,
} from "@/lib/email/unsubscribe";

const KEY = "a".repeat(64);
const req = (method: "GET" | "POST", token: string) =>
  new NextRequest(`http://localhost/api/email/unsubscribe?t=${encodeURIComponent(token)}`, {
    method,
    ...(method === "POST"
      ? { headers: { "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" }
      : {}),
  });

beforeEach(() => {
  vi.clearAllMocks();
  process.env.ENCRYPTION_KEY = KEY;
  prismaMock.user.updateMany.mockResolvedValue({ count: 1 });
});

describe("unsubscribe token", () => {
  it("round-trips the user it names", () => {
    expect(verifyUnsubscribeToken(createUnsubscribeToken("u1"))).toEqual({ userId: "u1" });
  });

  it("still works from a months-old email (the mail client's one-click POST uses it too)", () => {
    const minted = Date.now() - 180 * 24 * 60 * 60 * 1000;
    expect(verifyUnsubscribeToken(createUnsubscribeToken("u1", minted))).toEqual({ userId: "u1" });
  });

  it("refuses an expired token", () => {
    const minted = Date.now() - UNSUBSCRIBE_TTL_MS - 1000;
    expect(verifyUnsubscribeToken(createUnsubscribeToken("u1", minted))).toBeNull();
  });

  it("refuses a tampered token (another user's id under the old signature)", () => {
    const token = createUnsubscribeToken("u1")!;
    const [, sig] = token.split(".");
    const forgedBody = Buffer.from(JSON.stringify({ p: "daily-target", u: "u2", e: Date.now() + 1e9 })).toString("base64url");
    expect(verifyUnsubscribeToken(`${forgedBody}.${sig}`)).toBeNull();
    expect(verifyUnsubscribeToken(`${token}x`)).toBeNull();
    expect(verifyUnsubscribeToken("garbage")).toBeNull();
    expect(verifyUnsubscribeToken(null)).toBeNull();
  });

  it("refuses a token signed under another key", () => {
    const token = createUnsubscribeToken("u1")!;
    process.env.ENCRYPTION_KEY = "b".repeat(64);
    expect(verifyUnsubscribeToken(token)).toBeNull();
  });

  it("yields no link (never a throw) when the key is missing", () => {
    delete process.env.ENCRYPTION_KEY;
    expect(dailyTargetUnsubscribe("u1")).toBeNull();
  });

  it("builds the absolute one-click URL and both RFC 8058 headers", () => {
    const link = dailyTargetUnsubscribe("u1")!;
    expect(link.url).toMatch(/^https?:\/\/[^/]+\/api\/email\/unsubscribe\?t=/);
    expect(link.headers).toEqual({
      "List-Unsubscribe": `<${link.url}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
  });
});

describe("/api/email/unsubscribe", () => {
  it("GET shows a confirm button and changes nothing", async () => {
    const res = await GET(req("GET", createUnsubscribeToken("u1")!));
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<form method="post"');
    // One question and one button: nothing the title already says.
    expect(html).toContain("Turn off daily video target reminders?");
    expect(html).toContain(">Turn off</button>");
    expect(html).not.toContain("<p");
    expect(prismaMock.user.updateMany).not.toHaveBeenCalled();
  });

  it("POST turns the daily target emails off for the token's user only", async () => {
    const res = await POST(req("POST", createUnsubscribeToken("u1")!));
    expect(res.status).toBe(200);
    expect(prismaMock.user.updateMany).toHaveBeenCalledWith({ where: { id: "u1" }, data: { emailOnDailyTarget: false } });
    const html = await res.text();
    expect(html).toContain("Daily video target reminders are off</h1>");
    expect(html).not.toContain("<p"); // no sentence repeating the button
  });

  it("the email footer says the link opens a page (the turn-off is a second click)", async () => {
    const { emailUnsubscribeBlock } = await import("@/lib/email/brand");
    expect(emailUnsubscribeBlock("https://app.test/api/email/unsubscribe?t=x")).toContain("Opens a page to turn these reminders off.");
  });

  it("an expired or tampered link writes nothing", async () => {
    const expired = createUnsubscribeToken("u1", Date.now() - UNSUBSCRIBE_TTL_MS - 1000)!;
    expect((await POST(req("POST", expired))).status).toBe(400);
    expect((await POST(req("POST", "abc.def"))).status).toBe(400);
    expect((await GET(req("GET", "abc.def"))).status).toBe(400);
    expect(prismaMock.user.updateMany).not.toHaveBeenCalled();
  });
});
