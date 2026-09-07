/**
 * scripts/qa/stubs/__tests__/stubs.test.ts — THE LIARS TELL THE TRUTH FIRST.
 *
 * A stub nobody tested is a second system under test. Every service gets its
 * happy path asserted, and every KNOB gets asserted to actually change the
 * answer — because a knob that silently does nothing turns a whole failure-
 * branch round of the campaign into a round that proved nothing.
 *
 * The server is started on port 0 per file, so this joins the ordinary unit
 * suite (~1s) and never needs a running stub process.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import {
  createQaStubServer,
  parseA1Range,
  columnIndex,
  columnLetter,
  HANDOFF_SHEET_HEADER_ROW as STUB_HEADER,
} from "../server.mjs";
import { HANDOFF_SHEET_HEADER_ROW } from "@/lib/sheets/handoff-writer";

let base = "";
let server: ReturnType<typeof createQaStubServer>;

const SHEET = "qa-sheet-id";
const TAB = "Untitled";

beforeAll(async () => {
  server = createQaStubServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  base = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(async () => {
  await fetch(`${base}/qa/reset`, { method: "POST" });
});

async function knobs(patch: unknown) {
  const res = await fetch(`${base}/qa/knobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  expect(res.status).toBe(200);
}

/** The append the writer makes: one row, canonical width. */
function appendUrl() {
  return (
    `${base}/sheets/v4/spreadsheets/${encodeURIComponent(SHEET)}` +
    `/values/${encodeURIComponent(`${TAB}!A1`)}:append` +
    `?valueInputOption=RAW&insertDataOption=INSERT_ROWS`
  );
}

/** The unbounded read the sweeps make: `Untitled!A:AE`. */
function readUrl(range = `${TAB}!A:AE`) {
  return (
    `${base}/sheets/v4/spreadsheets/${encodeURIComponent(SHEET)}` +
    `/values/${encodeURIComponent(range)}` +
    `?majorDimension=ROWS&valueRenderOption=UNFORMATTED_VALUE`
  );
}

function rowFor(postId: string, platform = "TikTok"): string[] {
  const row = new Array(HANDOFF_SHEET_HEADER_ROW.length).fill("");
  const set = (name: string, value: string) => {
    row[(HANDOFF_SHEET_HEADER_ROW as readonly string[]).indexOf(name)] = value;
  };
  set("creator_name", "QA Creator");
  set("platform", platform);
  set("account_handle", "@qa_creator");
  set("video_url", "http://localhost:3100/v/qa");
  set("caption", "qa caption");
  set("post_date", "2026-09-10");
  set("post_time_et", "14:30");
  set("post_id", postId);
  set("handed_off", new Date().toISOString());
  return row;
}

async function append(row: string[]) {
  const res = await fetch(appendUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ values: [row] }),
  });
  return { status: res.status, body: await res.json() };
}

describe("A1 helpers", () => {
  it("round-trips the column letters the writer builds", () => {
    expect(columnLetter(0)).toBe("A");
    expect(columnLetter(30)).toBe("AE");
    expect(columnIndex("A")).toBe(0);
    expect(columnIndex("AE")).toBe(30);
  });

  it("parses every range shape the app actually sends", () => {
    expect(parseA1Range(`${TAB}!A1`)).toMatchObject({ tab: TAB, start: { col: 0, row: 1 } });
    expect(parseA1Range(`${TAB}!A:AE`)).toMatchObject({
      tab: TAB,
      start: { col: 0, row: null },
      end: { col: 30, row: null },
    });
    expect(parseA1Range(`${TAB}!O5`)).toMatchObject({ start: { col: 14, row: 5 } });
    expect(parseA1Range(`${TAB}!B5:F5`)).toMatchObject({
      start: { col: 1, row: 5 },
      end: { col: 5, row: 5 },
    });
    expect(parseA1Range(`'My Tab'!A1`).tab).toBe("My Tab");
  });
});

describe("sheets — happy path", () => {
  it("the stub's header is still the app's header", () => {
    // The stub carries a literal so it can boot with no build step. If the app
    // grows a column and this drifts, every boosted-rail finding is suspect.
    expect(STUB_HEADER).toEqual([...HANDOFF_SHEET_HEADER_ROW]);
  });

  it("appends a row and reports where Google put it", async () => {
    const { status, body } = await append(rowFor("post-1"));
    expect(status).toBe(200);
    // MOVED 2026-09-05: A2:AD2 — the header grew by `slot_utc` at AD.
    expect(body.updates.updatedRange).toBe(`${TAB}!A2:AD2`);
  });

  it("reads the header back at row 1 and the appended row at row 2", async () => {
    await append(rowFor("post-1"));
    const read = await (await fetch(readUrl())).json();
    expect(read.values[0]).toEqual([...HANDOFF_SHEET_HEADER_ROW]);
    expect(read.values[1][HANDOFF_SHEET_HEADER_ROW.indexOf("post_id")]).toBe("post-1");
  });

  it("an empty range omits `values` entirely, the way Google does", async () => {
    const read = await (await fetch(readUrl(`${TAB}!A50:AE60`))).json();
    expect(read.values).toBeUndefined();
  });

  it("values:update overwrites exactly one cell, addressed by A1", async () => {
    await append(rowFor("post-1"));
    const col = columnLetter(HANDOFF_SHEET_HEADER_ROW.indexOf("ripple_status"));
    const res = await fetch(
      `${base}/sheets/v4/spreadsheets/${encodeURIComponent(SHEET)}` +
        `/values/${encodeURIComponent(`${TAB}!${col}2`)}?valueInputOption=RAW`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ values: [["RETRACTED by QA"]] }),
      },
    );
    expect(res.status).toBe(200);
    const read = await (await fetch(readUrl())).json();
    expect(read.values[1][HANDOFF_SHEET_HEADER_ROW.indexOf("ripple_status")]).toBe(
      "RETRACTED by QA",
    );
  });

  it("records every call with method, path and a body summary", async () => {
    await append(rowFor("post-1"));
    const { recorded } = await (await fetch(`${base}/qa/recorded?service=sheets`)).json();
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ service: "sheets", method: "POST" });
    expect(recorded[0].path).toContain(":append");
    expect(recorded[0].body).toContain("post-1");
    expect(Date.parse(recorded[0].at)).not.toBeNaN();
  });
});

describe("sheets — the knobs", () => {
  it("appendStatus 500 rejects the append and writes nothing", async () => {
    await knobs({ sheets: { appendStatus: 500 } });
    const { status } = await append(rowFor("post-1"));
    expect(status).toBe(500);
    const read = await (await fetch(readUrl())).json();
    expect(read.values).toHaveLength(1); // header only
  });

  it("timeout-after-write COMMITS the row and then hangs past the caller", async () => {
    // The real ceiling is 8s; 250ms here proves the ordering, which is the
    // property that matters — the row exists while the caller reports failure.
    await knobs({ sheets: { appendTimeoutAfterWrite: true, timeoutMs: 250 } });
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 80);
    await expect(
      fetch(appendUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ values: [rowFor("post-lost")] }),
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    clearTimeout(timer);
    expect(Date.now() - started).toBeLessThan(250);

    await knobs({ sheets: { appendTimeoutAfterWrite: false } });
    const read = await (await fetch(readUrl())).json();
    expect(read.values[1][HANDOFF_SHEET_HEADER_ROW.indexOf("post_id")]).toBe("post-lost");
  });

  it("driftedHeader renames a column so the mismatch check can fire", async () => {
    await knobs({ sheets: { driftedHeader: { from: "post_link", to: "posted_link" } } });
    const read = await (await fetch(readUrl())).json();
    expect(read.values[0]).toContain("posted_link");
    expect(read.values[0]).not.toContain("post_link");
  });

  it("shortRows omits trailing blanks by default and pads when turned off", async () => {
    await append(rowFor("post-1"));
    const short = await (await fetch(readUrl())).json();
    // `handed_off` is the last cell we filled; everything past it is dropped.
    expect(short.values[1]).toHaveLength(
      HANDOFF_SHEET_HEADER_ROW.indexOf("handed_off") + 1,
    );

    await knobs({ sheets: { shortRows: false } });
    const padded = await (await fetch(readUrl())).json();
    expect(padded.values[1]).toHaveLength(HANDOFF_SHEET_HEADER_ROW.length);
  });

  it("getStatus and updateStatus fail the read and the retraction", async () => {
    await knobs({ sheets: { getStatus: 503 } });
    expect((await fetch(readUrl())).status).toBe(503);
    await knobs({ sheets: { getStatus: null, updateStatus: 403 } });
    const res = await fetch(
      `${base}/sheets/v4/spreadsheets/${SHEET}/values/${encodeURIComponent(`${TAB}!O2`)}?valueInputOption=RAW`,
      { method: "PUT", headers: { "Content-Type": "application/json" }, body: "{}" },
    );
    expect(res.status).toBe(403);
  });

  it("an unknown knob is refused rather than silently ignored", async () => {
    const res = await fetch(`${base}/qa/knobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sheets: { noSuchKnob: 1 } }),
    });
    expect(res.status).toBe(400);
  });
});

describe("staff simulator", () => {
  it("fills post_link the way a human would, per platform", async () => {
    await append(rowFor("post-1", "TikTok"));
    const res = await fetch(`${base}/qa/staff/fill`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ postId: "post-1" }),
    });
    const out = await res.json();
    expect(out.filled).toHaveLength(1);
    expect(out.filled[0].postLink).toMatch(/tiktok\.com\/@qa_creator\/video\/\d+/);
    const read = await (await fetch(readUrl())).json();
    expect(read.values[1][HANDOFF_SHEET_HEADER_ROW.indexOf("post_link")]).toBe(
      out.filled[0].postLink,
    );
  });

  it("writes garbage, shortened and wrong-platform variants on demand", async () => {
    await append(rowFor("g", "TikTok"));
    await append(rowFor("s", "TikTok"));
    await append(rowFor("w", "YouTube"));
    const fill = async (postId: string, variant: string) =>
      (
        await (
          await fetch(`${base}/qa/staff/fill`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ postId, variant }),
          })
        ).json()
      ).filled[0].postLink;

    expect(await fill("g", "garbage")).not.toMatch(/^https?:\/\//);
    expect(await fill("s", "shortened")).toMatch(/bit\.ly/);
    // A YouTube row answered with a TikTok link — the cell says "published"
    // but the id belongs to the wrong platform.
    expect(await fill("w", "wrongPlatform")).toMatch(/tiktok\.com/);
  });

  it("accepts an explicit link, and the row keeps it", async () => {
    await append(rowFor("post-1"));
    await fetch(`${base}/qa/staff/fill`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ postId: "post-1", postLink: "https://example.invalid/x" }),
    });
    const read = await (await fetch(readUrl())).json();
    expect(read.values[1][HANDOFF_SHEET_HEADER_ROW.indexOf("post_link")]).toBe(
      "https://example.invalid/x",
    );
  });
});

describe("google token endpoint", () => {
  it("hands out an access token", async () => {
    const res = await fetch(`${base}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token" }),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).access_token).toMatch(/^ya29\.qa-/);
  });

  it("tokenStatus 401 returns invalid_grant — the AUTH class, not TRANSIENT", async () => {
    await knobs({ oauth: { tokenStatus: 401 } });
    const res = await fetch(`${base}/oauth/token`, { method: "POST" });
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("invalid_grant");
  });
});

describe("pfm — happy path", () => {
  const create = (externalId: string, accounts: string[] = ["sa_qa_1"]) =>
    fetch(`${base}/pfm/v1/social-posts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ external_id: externalId, social_accounts: accounts }),
    }).then((r) => r.json());

  it("creates a post, then reports it published on the results endpoint", async () => {
    const created = await create("post-target-1");
    expect(created.id).toMatch(/^sp_qa/);
    const results = await (
      await fetch(`${base}/pfm/v1/social-post-results?post_id=${created.id}`)
    ).json();
    expect(results.data[0]).toMatchObject({
      post_id: created.id,
      social_account_id: "sa_qa_1",
      success: true,
    });
    expect(results.data[0].platform_data.id).toBeTruthy();
  });

  it("finds an existing post by external_id — the double-post guard's lookup", async () => {
    const created = await create("post-target-7");
    const found = await (
      await fetch(`${base}/pfm/v1/social-posts?external_id=post-target-7`)
    ).json();
    expect(found.data.map((d: { id: string }) => d.id)).toContain(created.id);
  });

  it("answers auth-url, social-accounts, disconnect and the feed", async () => {
    const auth = await (
      await fetch(`${base}/pfm/v1/social-accounts/auth-url`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform: "tiktok", external_id: "user-1" }),
      })
    ).json();
    expect(auth.url).toContain("/pfm/oauth/authorize");

    const accounts = await (
      await fetch(`${base}/pfm/v1/social-accounts?external_id=user-1&platform=tiktok&status=connected`)
    ).json();
    expect(accounts.data[0]).toMatchObject({ external_id: "user-1", status: "connected" });

    const id = accounts.data[0].id;
    expect(
      (await fetch(`${base}/pfm/v1/social-accounts/${id}/disconnect`, { method: "POST" }))
        .status,
    ).toBe(200);

    const feed = await (await fetch(`${base}/pfm/v1/social-account-feeds/${id}?expand=metrics&limit=50`)).json();
    expect(feed.meta).toMatchObject({ has_more: false });
  });
});

describe("pfm — the knobs", () => {
  const create = () =>
    fetch(`${base}/pfm/v1/social-posts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ external_id: "post-target-1", social_accounts: ["sa_qa_1"] }),
    });

  it("429 WITHOUT Retry-After", async () => {
    await knobs({ pfm: { publishStatus: 429 } });
    const res = await create();
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBeNull();
  });

  it("429 WITH Retry-After — the branch that honours the header", async () => {
    await knobs({ pfm: { publishStatus: 429, retryAfter: 3 } });
    const res = await create();
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("3");
  });

  it("500 — the AMBIGUOUS class the client must NOT auto-retry", async () => {
    await knobs({ pfm: { publishStatus: 500 } });
    expect((await create()).status).toBe(500);
  });

  it("timeout hangs past the caller's ceiling", async () => {
    await knobs({ pfm: { publishTimeout: true, timeoutMs: 250 } });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 60);
    await expect(
      fetch(`${base}/pfm/v1/social-posts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ external_id: "x", social_accounts: [] }),
        signal: controller.signal,
      }),
    ).rejects.toThrow();
  });

  it("duplicateIdOnRetry returns the FIRST id again instead of a second post", async () => {
    const first = await (await create()).json();
    const second = await (await create()).json();
    expect(second.id).not.toBe(first.id); // default: PFM really does double-post

    await knobs({ pfm: { duplicateIdOnRetry: true } });
    const third = await (await create()).json();
    expect(third.id).toBe(second.id);
  });

  it("publishThenFail: create succeeds, the status poll says FAILED", async () => {
    await knobs({ pfm: { publishThenFail: true } });
    const created = await (await create()).json();
    expect(created.id).toBeTruthy();
    const results = await (
      await fetch(`${base}/pfm/v1/social-post-results?post_id=${created.id}`)
    ).json();
    expect(results.data[0].success).toBe(false);
    expect(results.data[0].details.error.response.data.error.code).toBe("qa_forced_failure");
  });

  it("resultDelayPolls holds the result back for N polls", async () => {
    await knobs({ pfm: { resultDelayPolls: 2 } });
    const created = await (await create()).json();
    const poll = async () =>
      (await (await fetch(`${base}/pfm/v1/social-post-results?post_id=${created.id}`)).json())
        .data.length;
    expect(await poll()).toBe(0);
    expect(await poll()).toBe(0);
    expect(await poll()).toBe(1);
  });
});

describe("discord, resend, stripe, rapidapi, supabase, llms", () => {
  it("discord returns plausible ids and records the call", async () => {
    const msg = await (
      await fetch(`${base}/discord/api/v10/channels/123/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "qa" }),
      })
    ).json();
    expect(msg.id).toMatch(/^\d{19}$/);

    const me = await (await fetch(`${base}/discord/api/v10/users/@me`)).json();
    expect(me.bot).toBe(true);
    const roles = await (await fetch(`${base}/discord/api/v10/guilds/9/roles`)).json();
    expect(roles).toHaveLength(3);
    const created = await (
      await fetch(`${base}/discord/api/v10/guilds/9/channels`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "qa-room", type: 0 }),
      })
    ).json();
    expect(created.name).toBe("qa-room");

    const { recorded } = await (await fetch(`${base}/qa/recorded?service=discord`)).json();
    expect(recorded.length).toBe(4);
  });

  it("discord knob makes every call 429 with a retry_after body", async () => {
    await knobs({ discord: { status: 429 } });
    const res = await fetch(`${base}/discord/api/v10/users/@me`);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("1");
  });

  it("resend accepts a send and can be made to fail", async () => {
    const ok = await (
      await fetch(`${base}/resend/emails`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: "creator@qa.ripple.local" }),
      })
    ).json();
    expect(ok.id).toMatch(/^re_qa_/);
    await knobs({ resend: { status: 422 } });
    expect((await fetch(`${base}/resend/emails`, { method: "POST" })).status).toBe(422);
  });

  it("stripe answers the four lookups the webhook handlers make", async () => {
    const sub = await (await fetch(`${base}/stripe/v1/subscriptions/sub_qa_0001`)).json();
    expect(sub).toMatchObject({ object: "subscription", livemode: false, status: "active" });
    expect(sub.items.data[0].price.id).toBeTruthy();

    const sessions = await (
      await fetch(`${base}/stripe/v1/checkout/sessions?payment_intent=pi_qa_0001`)
    ).json();
    expect(sessions.data[0].payment_intent).toBe("pi_qa_0001");

    const inv = await (await fetch(`${base}/stripe/v1/invoices/in_qa_0001`)).json();
    expect(inv).toMatchObject({ object: "invoice", livemode: false });

    const cus = await (await fetch(`${base}/stripe/v1/customers/cus_qa_0001`)).json();
    expect(cus).toMatchObject({ object: "customer", livemode: false });

    await knobs({ stripe: { status: 500 } });
    expect((await fetch(`${base}/stripe/v1/subscriptions/sub_qa_0001`)).status).toBe(500);
  });

  it("rapidapi is 402 by DEFAULT — metered ingest cannot look healthy by accident", async () => {
    expect((await fetch(`${base}/rapidapi/anything`)).status).toBe(402);
    await knobs({ rapidapi: { status: 200 } });
    expect((await fetch(`${base}/rapidapi/anything`)).status).toBe(200);
  });

  it("supabase is denied by DEFAULT and still recorded", async () => {
    expect((await fetch(`${base}/supabase/storage/v1/object/x`)).status).toBe(403);
    const { recorded } = await (await fetch(`${base}/qa/recorded?service=supabase`)).json();
    expect(recorded).toHaveLength(1);
  });

  it("openai, groq and deepgram answer without crashing the caller", async () => {
    for (const svc of ["openai", "groq"]) {
      const body = await (
        await fetch(`${base}/${svc}/v1/chat/completions`, { method: "POST" })
      ).json();
      expect(body.choices[0].message.content).toBe("{}");
    }
    const dg = await (await fetch(`${base}/deepgram/v1/listen`, { method: "POST" })).json();
    expect(dg.results.channels[0].alternatives[0].transcript).toBe("qa stub transcript");
  });

  it("a host nobody stubbed 404s LOUDLY instead of answering", async () => {
    const res = await fetch(`${base}/unconfigured-provider/v1/transfers`);
    expect(res.status).toBe(404);
    expect((await res.json()).error).toContain("no service");
  });
});

describe("control plane", () => {
  it("reset clears recordings, knobs and the sheet", async () => {
    await knobs({ sheets: { appendStatus: 500 } });
    await fetch(`${base}/rapidapi/x`);
    await fetch(`${base}/qa/reset`, { method: "POST" });
    const after = await (await fetch(`${base}/qa/recorded`)).json();
    expect(after.count).toBe(0);
    const k = await (await fetch(`${base}/qa/knobs`)).json();
    expect(k.sheets.appendStatus).toBeNull();
    expect(k.rapidapi.status).toBe(402); // the default is a DENY, restored
  });

  it("/qa/sheet dumps the whole in-memory spreadsheet", async () => {
    await append(rowFor("post-1"));
    const dump = await (await fetch(`${base}/qa/sheet`)).json();
    expect(dump[SHEET][TAB][0]).toEqual([...HANDOFF_SHEET_HEADER_ROW]);
  });
});

describe("forged stripe webhooks", () => {
  // A signer nobody verified is a hunter chasing a 400 for an hour. The webhook
  // route's ONLY gate is `constructEvent`, so this asserts both directions of
  // it: the right secret verifies, and a wrong one is refused.
  it("signs an event the Stripe SDK verifies, and refuses a wrong secret", async () => {
    const Stripe = (await import("stripe")).default;
    const { buildSignedStripeEvent } = await import("../stripe-event.mjs");
    const secret = "whsec_qa_unit_test";
    const { payload, header, event } = buildSignedStripeEvent({
      type: "checkout.session.completed",
      secret,
      id: "evt_qa_unit",
    });
    const sdk = new Stripe("sk_test_qa_dummy", { apiVersion: "2026-02-25.clover" });

    const verified = sdk.webhooks.constructEvent(payload, header, secret);
    expect(verified.id).toBe(event.id);
    expect(verified.type).toBe("checkout.session.completed");
    // livemode false is load-bearing: `appStripeLivemode()` branches the whole
    // webhook, and escrow stamps LIVE vs SANDBOX from it.
    expect(verified.livemode).toBe(false);

    expect(() =>
      sdk.webhooks.constructEvent(payload, header, "whsec_wrong"),
    ).toThrow(/signature/i);
  });

  it("merges --data over the template, so any field can be steered", async () => {
    const { buildSignedStripeEvent } = await import("../stripe-event.mjs");
    const { event } = buildSignedStripeEvent({
      type: "checkout.session.completed",
      secret: "whsec_qa_unit_test",
      data: { metadata: { userId: "qa-user-creator-credits-billing", credits: "100" } },
    });
    const object = event.data.object as { metadata: Record<string, string>; payment_intent: string };
    expect(object.metadata.userId).toBe("qa-user-creator-credits-billing");
    // the template's own fields survive the merge
    expect(object.metadata.kind).toBe("credit_topup");
    expect(object.payment_intent).toBe("pi_qa_0001");
  });
});

describe("OpenAI structured response fixture", () => {
  it("returns configured translation content and resets to the default empty object", async () => {
    const content = JSON.stringify({ sourceLanguage: "en", translatedText: "Fixture translation" });
    await knobs({ openai: { responseContent: content } });
    const completion = () => fetch(`${base}/openai/v1/chat/completions`, { method: "POST" }).then((res) => res.json());
    expect((await completion()).choices[0].message.content).toBe(content);
    await fetch(`${base}/qa/reset`, { method: "POST" });
    expect((await completion()).choices[0].message.content).toBe("{}");
  });
});


describe('Wise profile-only local adapter', () => {
  const fixtureHeaders = { Authorization: 'Bearer qa-wise-profile-token' };
  it('refuses by default and rejects unknown credentials after arming', async () => {
    expect((await fetch(`${base}/wise/v2/profiles`, { headers: fixtureHeaders })).status).toBe(403);
    await knobs({ wise: { status: 200, profiles: [] } });
    expect((await fetch(`${base}/wise/v2/profiles`, { headers: { Authorization: 'Bearer unknown' } })).status).toBe(401);
  });
  it('returns explicit profile fixtures and resets to refusal', async () => {
    const profiles = [{ id: 201, type: 'BUSINESS', details: { name: 'Local profile A' } },
      { id: 202, type: 'BUSINESS', details: { name: 'Local profile B' } }];
    await knobs({ wise: { status: 200, profiles } });
    const result = await fetch(`${base}/wise/v2/profiles`, { headers: fixtureHeaders });
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual(profiles);
    await fetch(`${base}/qa/reset`, { method: 'POST' });
    expect((await fetch(`${base}/wise/v2/profiles`, { headers: fixtureHeaders })).status).toBe(403);
  });
  it('never simulates monetary writes even while profile reads are armed', async () => {
    await knobs({ wise: { status: 200, profiles: [] } });
    for (const endpoint of ['/v1/transfers', '/v3/profiles/201/transfers/1/payments', '/v2/profiles']) {
      const result = await fetch(`${base}/wise${endpoint}`, { method: 'POST', headers: fixtureHeaders });
      expect(result.status).toBe(403);
    }
  });
});
