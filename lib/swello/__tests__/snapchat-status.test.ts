import { expect, it } from "vitest";
import { matchesSwelloCandidate, safeSwelloPostUrl } from "../status-sync";
import { renderSwelloPublicationEmail, SNAPCHAT_LIVE_CAVEAT } from "../publication-email";
import { swelloOffAccountsCopy } from "../remote-edit";

// D9: no Spotlight URL has ever been observed, so the rule is host-only.
it.each([
  ["https://www.snapchat.com/spotlight/W7_EDlXWTBiXAEEniNoMPwAAYYmpra2FmZHNlAZnzmhXgAZnzmhXSAAAAAQ?share_id=x#y", "https://www.snapchat.com/spotlight/W7_EDlXWTBiXAEEniNoMPwAAYYmpra2FmZHNlAZnzmhXgAZnzmhXSAAAAAQ"],
  ["https://snapchat.com/@kenthustles/spotlight/abc", "https://snapchat.com/@kenthustles/spotlight/abc"],
  ["http://www.snapchat.com/spotlight/abc", null],
  ["https://story.snapchat.com/spotlight/abc", null],
  ["https://snapchat.com.evil.invalid/spotlight/abc", null],
  ["https://user:pw@snapchat.com/spotlight/abc", null],
  ["https://www.snapchat.com:8443/spotlight/abc", null],
  ["https://www.snapchat.com/", null],
  ["https://www.tiktok.com/@a/video/1", null],
])("keeps %s only as a public Snapchat link", (url, expected) => {
  expect(safeSwelloPostUrl(url, "snapchat")).toBe(expected);
  // ...and never for any other platform.
  expect(safeSwelloPostUrl(url, "instagram")).toBeNull();
});

it("the publication email adds the Snapchat caveat to Snapchat rows only", () => {
  const row = { username: "kenthustles", status: "PUBLISHED", assignedAt: null, publishedAt: new Date("2026-10-20T15:00:00Z"), url: null, facebookCrosspost: false };
  const snap = renderSwelloPublicationEmail("SNAPCHAT", [{ ...row, platform: "SNAPCHAT" }]);
  expect(snap).toContain(SNAPCHAT_LIVE_CAVEAT);
  expect(SNAPCHAT_LIVE_CAVEAT).toBe("Snapchat may limit reach on some videos, so it may not show on the page.");
  expect(renderSwelloPublicationEmail("INSTAGRAM", [{ ...row, platform: "INSTAGRAM" }, { ...row, platform: "TIKTOK" }])).not.toContain("Snapchat");
});

// The 6 queued Snapchat rows live at Swello on 2026-10-19 (Kent's, scheduled
// outside Ripple): they name no Ripple operation, so status sync skips them.
const LIVE_SNAPCHAT_ROWS = [61, 62, 63, 64, 65, 66].map((n, i) => ({ object: "post", id: `snapchat_${n}`, platform: "snapchat", account: "kenthustles", account_id: 747, content_id: 19687 + i, url: null, caption: "c", posted_at: "2026-10-17", posted_at_source: "scheduled", status: "queued", failure_reason: null, late: true, scheduled_for: "2026-10-17T16:12:00Z" }));
it("the live queued Snapchat rows match no Ripple candidate", () => {
  const ours = { remotePostId: "snapchat_900", remoteContentId: 50_000, remoteAccountId: 747, clientReference: "ripple-x", accountMapping: { platform: "SNAPCHAT" } };
  for (const row of LIVE_SNAPCHAT_ROWS) expect(matchesSwelloCandidate(ours, row as never)).toBe(false);
  // Same id, different content: still not ours.
  expect(matchesSwelloCandidate({ ...ours, remotePostId: "snapchat_61" }, LIVE_SNAPCHAT_ROWS[0] as never)).toBe(false);
  expect(matchesSwelloCandidate({ ...ours, remotePostId: "snapchat_61", remoteContentId: 19687 }, { ...LIVE_SNAPCHAT_ROWS[0], client_reference: null } as never)).toBe(true);
});

it("an edit names a Snapchat account in words", () => {
  expect(swelloOffAccountsCopy([{ platform: "snapchat", username: "kenthustles" }])).toBe("@kenthustles on Snapchat stays off this post");
});
