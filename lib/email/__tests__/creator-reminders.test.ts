import { describe, it, expect } from "vitest";
import {
  buildCreatorReminderTeamEmail,
  creatorReminderEmailMessageKey,
  creatorReminderHref,
} from "@/lib/email/creator-reminders";

describe("creatorReminderEmailMessageKey", () => {
  it("is stable per reminder + date + recipient (case-insensitive email)", () => {
    expect(creatorReminderEmailMessageKey("r1", "2026-08-16", "Sam@X.com")).toBe(
      "creator-reminder:r1:2026-08-16:sam@x.com",
    );
    expect(creatorReminderEmailMessageKey("r1", "2026-08-16", "sam@x.com")).toBe(
      "creator-reminder:r1:2026-08-16:sam@x.com",
    );
  });

  it("changes when the date is snoozed so the new day can email again", () => {
    const a = creatorReminderEmailMessageKey("r1", "2026-08-16", "sam@x.com");
    const b = creatorReminderEmailMessageKey("r1", "2026-08-20", "sam@x.com");
    expect(a).not.toBe(b);
  });
});

describe("creatorReminderHref", () => {
  it("points brand and community at their own creator card", () => {
    expect(creatorReminderHref("BRAND", "c1")).toMatch(/\/brand\/creators\/c1$/);
    expect(creatorReminderHref("COMMUNITY", "c1")).toMatch(/\/community\/creators\/c1$/);
  });
});

describe("buildCreatorReminderTeamEmail", () => {
  it("escapes the free-text body and names the creator", () => {
    const { subject, html } = buildCreatorReminderTeamEmail({
      recipientName: "Sam",
      creatorName: "Mia <script>",
      body: "ask about <brand> deal",
      dueOn: "2026-08-16",
      orgName: "Acme",
      orgKind: "BRAND",
      creatorId: "c1",
    });
    expect(subject).toContain("Mia");
    expect(html).toContain("ask about &lt;brand&gt; deal");
    expect(html).not.toContain("<script>");
    expect(html).toContain("/brand/creators/c1");
  });

  it("uses the community creator path on the community side", () => {
    const { html } = buildCreatorReminderTeamEmail({
      recipientName: "Lee",
      creatorName: "Mo",
      body: "check in",
      dueOn: "2026-08-16",
      orgName: "Cohort",
      orgKind: "COMMUNITY",
      creatorId: "c2",
    });
    expect(html).toContain("/community/creators/c2");
  });
});
