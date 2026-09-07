/**
 * lib/sheets/__tests__/handoff-posting-parameters.test.ts
 *
 * EVERY posting parameter the composer collects has to reach the human who
 * posts a boosted UGC Deal. Before 2026-09-01 nine of sixteen columns carried
 * Ripple data and the YouTube title, the COPPA answer, both TikTok disclosures,
 * the TikTok privacy/interaction settings, the Instagram trial-reel type, the
 * first comment and the cover were all collected, written to `PostTarget`, sent
 * on the API rail — and never shown to the partner.
 *
 * ⚠️ NO LIVE GOOGLE CALL IS MADE ANYWHERE IN THIS FILE. `fetch` is stubbed and
 * the append body is read back out of it.
 *
 * The three tests that matter most are the COMPLIANCE ones: a partner who posts
 * without the creator's COPPA and commercial-content answers files a false
 * disclosure on the creator's account. Those cannot be blank when the creator
 * answered, and they must not be buried at the far right of the sheet.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const db = vi.hoisted(() => ({
  scheduledPost: { findUnique: vi.fn(), updateMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import {
  writeScheduledPostToHandoffSheet,
  HANDOFF_SHEET_HEADER_ROW,
  HANDOFF_CONTENT_COLUMNS,
  RIPPLE_NEVER_WRITE_COLUMNS,
  columnLetter,
} from "../handoff-writer";
import { HANDOFF_SHEET_ENV_VARS } from "../handoff-config";
import { verifyHandoffCoverToken } from "../handoff-cover-link";

const FULL_ENV = {
  GOOGLE_CLIENT_ID: "client-id",
  GOOGLE_CLIENT_SECRET: "client-secret",
  HANDOFF_SHEET_REFRESH_TOKEN: "refresh-token",
  HANDOFF_SHEET_ID: "sheet-id",
} as const;

const NOW = new Date("2026-09-01T12:00:00.000Z");
const ORIGINAL_ENV = { ...process.env };

let fetchMock: ReturnType<typeof vi.fn>;

function stubHappyGoogle(): void {
  fetchMock
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ access_token: "ya29.token", expires_in: 3599 }),
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ values: [[...HANDOFF_SHEET_HEADER_ROW]] }),
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ updates: { updatedRange: "Scheduled!A7:AC7" } }),
    });
}

const TIKTOK_TARGET = {
  connectedAccount: { platform: "TIKTOK", username: "tt_handle" },
  tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
  tiktokAllowComment: true,
  tiktokAllowDuet: false,
  tiktokAllowStitch: true,
  tiktokIsBrandOrganic: true,
  tiktokIsBrandedContent: false,
  youtubeTitle: null,
  youtubePrivacy: null,
  youtubeCategoryId: null,
  youtubeMadeForKids: null,
  igTrialReelType: null,
};

const YOUTUBE_TARGET = {
  connectedAccount: { platform: "YOUTUBE", username: "yt_handle" },
  tiktokPrivacyLevel: null,
  tiktokAllowComment: false,
  tiktokAllowDuet: false,
  tiktokAllowStitch: false,
  tiktokIsBrandOrganic: false,
  tiktokIsBrandedContent: false,
  youtubeTitle: "How I film a UGC Deal in one take",
  youtubePrivacy: "public",
  youtubeCategoryId: "22",
  youtubeMadeForKids: false,
  igTrialReelType: null,
};

const INSTAGRAM_TARGET = {
  connectedAccount: { platform: "INSTAGRAM", username: "ig_handle" },
  tiktokPrivacyLevel: null,
  tiktokAllowComment: false,
  tiktokAllowDuet: false,
  tiktokAllowStitch: false,
  tiktokIsBrandOrganic: false,
  tiktokIsBrandedContent: false,
  youtubeTitle: null,
  youtubePrivacy: null,
  youtubeCategoryId: null,
  youtubeMadeForKids: null,
  igTrialReelType: "performance",
};

function post(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    publishTransport: null,
    publishHandoff: "SHEET_PENDING",
    description: "a caption",
    hashtags: "#a #b",
    firstComment: "Link in bio 👇",
    scheduledAt: new Date("2026-09-02T09:00:00.000Z"),
    user: { name: "Ozzy" },
    video: {
      id: "video-1",
      filename: "cut.mp4",
      storagePath: "u1/cut.mp4",
      coverImagePath: null,
      coverFrameMs: 3420,
    },
    targets: [TIKTOK_TARGET, YOUTUBE_TARGET, INSTAGRAM_TARGET],
    ...overrides,
  };
}

/** The appended row, by column NAME — never by a literal index. */
async function appendedRow(): Promise<Record<string, string>> {
  const call = fetchMock.mock.calls.find(([url]) =>
    String(url).includes(":append"),
  );
  if (!call) throw new Error("no values:append request was made");
  const body = JSON.parse(String((call[1] as RequestInit).body)) as {
    values: string[][];
  };
  const row = body.values[0];
  return Object.fromEntries(
    HANDOFF_SHEET_HEADER_ROW.map((name, i) => [name, row[i] ?? ""]),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const name of HANDOFF_SHEET_ENV_VARS) delete process.env[name];
  Object.assign(process.env, FULL_ENV);
  process.env.NEXTAUTH_SECRET = "test-secret";
  process.env.NEXT_PUBLIC_APP_URL = "https://www.rippleugc.com";
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  db.scheduledPost.findUnique.mockResolvedValue(post());
  db.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
});

afterEach(() => {
  vi.unstubAllGlobals();
  process.env = { ...ORIGINAL_ENV };
});

// ─────────────────────────────────────────────────────────────────────────────

describe("columnLetter — A1 labels past Z", () => {
  it("is bijective base-26 at every boundary that catches an off-by-one", () => {
    expect(columnLetter(0)).toBe("A");
    expect(columnLetter(25)).toBe("Z");
    // 26 is where the naive `index % 26` pair produces "@A" or a wrong "AA".
    expect(columnLetter(26)).toBe("AA");
    expect(columnLetter(27)).toBe("AB");
    expect(columnLetter(51)).toBe("AZ");
    expect(columnLetter(52)).toBe("BA");
    expect(columnLetter(701)).toBe("ZZ");
    expect(columnLetter(702)).toBe("AAA");
  });

  it("round-trips every index the header can reach, plus a two-column margin", () => {
    // The margin is what `handoffSheetWritebackRange` reads past the header
    // for a duplicate leftover creator_email.
    for (let i = 0; i < HANDOFF_SHEET_HEADER_ROW.length + 2; i++) {
      const label = columnLetter(i);
      const back = [...label].reduce(
        (acc, ch) => acc * 26 + (ch.charCodeAt(0) - 64),
        0,
      );
      expect(back - 1).toBe(i);
    }
  });

  it("still refuses a negative index — an A1 range built from one is silent corruption", () => {
    expect(() => columnLetter(-1)).toThrow(/non-negative/);
    expect(() => columnLetter(1.5)).toThrow(/integer/);
  });
});

describe("the compliance answers reach the partner, and are not buried", () => {
  it("puts the three compliance columns FIRST in the appended block (Q, R, S)", () => {
    const names = ["yt_made_for_kids", "tt_your_brand", "tt_branded_content"] as const;
    expect(
      names.map((n) => columnLetter(HANDOFF_SHEET_HEADER_ROW.indexOf(n))),
    ).toEqual(["Q", "R", "S"]);
    // And ahead of every other new column, so a human scrolling right meets
    // the disclosures before anything cosmetic.
    for (const n of names) {
      expect(HANDOFF_SHEET_HEADER_ROW.indexOf(n)).toBeLessThan(
        HANDOFF_SHEET_HEADER_ROW.indexOf("cover_url"),
      );
    }
  });

  it("writes a NON-EMPTY answer for every compliance field the creator answered", async () => {
    stubHappyGoogle();
    await writeScheduledPostToHandoffSheet("post-1", NOW);
    const row = await appendedRow();

    expect(row.yt_made_for_kids).toBe("NO");
    expect(row.tt_your_brand).toBe("YES");
    expect(row.tt_branded_content).toBe("NO");
    for (const name of ["yt_made_for_kids", "tt_your_brand", "tt_branded_content"]) {
      expect(row[name]).not.toBe("");
    }
  });

  it("leaves a compliance cell BLANK when the platform is not targeted at all — blank is not 'NO'", async () => {
    db.scheduledPost.findUnique.mockResolvedValue(
      post({ targets: [INSTAGRAM_TARGET] }),
    );
    stubHappyGoogle();
    await writeScheduledPostToHandoffSheet("post-1", NOW);
    const row = await appendedRow();

    expect(row.yt_made_for_kids).toBe("");
    expect(row.tt_your_brand).toBe("");
    expect(row.tt_branded_content).toBe("");
    expect(row.ig_trial_reel).toBe("performance");
  });

  it("keeps a nullable COPPA answer blank rather than reading null as a denial", async () => {
    db.scheduledPost.findUnique.mockResolvedValue(
      post({ targets: [{ ...YOUTUBE_TARGET, youtubeMadeForKids: null }] }),
    );
    stubHappyGoogle();
    await writeScheduledPostToHandoffSheet("post-1", NOW);
    expect((await appendedRow()).yt_made_for_kids).toBe("");
  });
});

describe("every dropped posting parameter is in the row", () => {
  it("carries all thirteen new cells with the creator's own answers", async () => {
    stubHappyGoogle();
    await writeScheduledPostToHandoffSheet("post-1", NOW);
    const row = await appendedRow();

    expect(row.yt_title).toBe("How I film a UGC Deal in one take");
    expect(row.yt_privacy).toBe("public");
    expect(row.yt_category_id).toBe("22");
    expect(row.ig_trial_reel).toBe("performance");
    expect(row.tt_privacy).toBe("PUBLIC_TO_EVERYONE");
    expect(row.tt_allow_comment).toBe("YES");
    expect(row.tt_allow_duet).toBe("NO");
    expect(row.tt_allow_stitch).toBe("YES");
    expect(row.first_comment).toBe("Link in bio 👇");
    expect(row.cover_url).toMatch(
      /^https:\/\/www\.rippleugc\.com\/api\/posts\/handoff-cover\//,
    );
  });

  it("attributes each answer to its handle when one platform has two accounts", async () => {
    db.scheduledPost.findUnique.mockResolvedValue(
      post({
        targets: [
          { ...TIKTOK_TARGET, connectedAccount: { platform: "TIKTOK", username: "b_acct" }, tiktokIsBrandedContent: true },
          { ...TIKTOK_TARGET, connectedAccount: { platform: "TIKTOK", username: "a_acct" }, tiktokIsBrandedContent: false },
        ],
      }),
    );
    stubHappyGoogle();
    await writeScheduledPostToHandoffSheet("post-1", NOW);
    // Sorted by handle, so the cell is deterministic and a re-sync rewrites
    // identical bytes. Two different answers never collapse into "YES, NO".
    expect((await appendedRow()).tt_branded_content).toBe(
      "@a_acct: NO | @b_acct: YES",
    );
  });

  it("still writes NOTHING into a staff-owned column", async () => {
    stubHappyGoogle();
    await writeScheduledPostToHandoffSheet("post-1", NOW);
    const row = await appendedRow();
    for (const name of RIPPLE_NEVER_WRITE_COLUMNS) {
      expect(row[name]).toBe("");
    }
    expect(row.ripple_status).toBe("");
  });
});

describe("the cover cell", () => {
  it("mints a token link on OUR domain, never a signed S3 URL", async () => {
    stubHappyGoogle();
    await writeScheduledPostToHandoffSheet("post-1", NOW);
    const url = (await appendedRow()).cover_url;

    expect(url).not.toMatch(/X-Amz-|Signature=|amazonaws\.com/);
    const token = url.split("/handoff-cover/")[1];
    expect(verifyHandoffCoverToken(token)).toEqual({
      postId: "post-1",
      videoId: "video-1",
    });
  });

  it("links an UPLOADED cover image the same way as a picked frame", async () => {
    db.scheduledPost.findUnique.mockResolvedValue(
      post({
        video: {
          id: "video-1",
          filename: "cut.mp4",
          storagePath: "u1/cut.mp4",
          coverImagePath: "covers/u1/video-1.jpg",
          coverFrameMs: null,
        },
      }),
    );
    stubHappyGoogle();
    await writeScheduledPostToHandoffSheet("post-1", NOW);
    expect((await appendedRow()).cover_url).toContain("/api/posts/handoff-cover/");
  });

  it("leaves the cell EMPTY when the post has no cover — never a link that 404s", async () => {
    db.scheduledPost.findUnique.mockResolvedValue(
      post({
        video: {
          id: "video-1",
          filename: "cut.mp4",
          storagePath: "u1/cut.mp4",
          coverImagePath: null,
          coverFrameMs: null,
        },
      }),
    );
    stubHappyGoogle();
    await writeScheduledPostToHandoffSheet("post-1", NOW);
    expect((await appendedRow()).cover_url).toBe("");
  });

  it("leaves the cell EMPTY when the post has no video at all", async () => {
    db.scheduledPost.findUnique.mockResolvedValue(post({ video: null }));
    stubHappyGoogle();
    await writeScheduledPostToHandoffSheet("post-1", NOW);
    const row = await appendedRow();
    expect(row.cover_url).toBe("");
    expect(row.video_url).toBe("");
  });
});

describe("HANDOFF_CONTENT_COLUMNS — what a post-handoff edit re-syncs", () => {
  it("re-syncs every posting parameter, compliance included", () => {
    for (const name of [
      "yt_made_for_kids",
      "tt_your_brand",
      "tt_branded_content",
      "cover_url",
      "first_comment",
      "yt_title",
      "yt_privacy",
      "yt_category_id",
      "ig_trial_reel",
      "tt_privacy",
      "tt_allow_comment",
      "tt_allow_duet",
      "tt_allow_stitch",
    ]) {
      expect(HANDOFF_CONTENT_COLUMNS).toContain(name);
    }
  });

  it("still re-syncs the original five", () => {
    for (const name of ["platform", "account_handle", "video_url", "caption", "hashtags"]) {
      expect(HANDOFF_CONTENT_COLUMNS).toContain(name);
    }
  });

  it("never re-syncs the WHEN cells, the identity, the append stamp, or a staff column", () => {
    // Each exclusion is a decision, documented beside the constant. `post_date`
    // and `post_time_et` are repaired by superseding the row, not by silently
    // retiming one a partner may already be working from.
    for (const name of [
      "post_date",
      "post_time_et",
      "post_id",
      "handed_off",
      "creator_name",
      ...RIPPLE_NEVER_WRITE_COLUMNS,
      "ripple_status",
    ]) {
      expect(HANDOFF_CONTENT_COLUMNS).not.toContain(name);
    }
  });

  it("names only real columns, so a rename cannot leave a dead entry behind", () => {
    for (const name of HANDOFF_CONTENT_COLUMNS) {
      expect(HANDOFF_SHEET_HEADER_ROW).toContain(name);
    }
  });
});
