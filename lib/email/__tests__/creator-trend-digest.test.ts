/**
 * Tests for the creator-trend digest email template: subject math, the
 * wins / needs-attention split, the per-section row cap, the org-type CTA
 * link, and HTML escaping of creator-controlled names.
 */
import { describe, it, expect } from "vitest";
import {
  buildCreatorTrendDigestEmail,
  type DigestAlertRow,
} from "@/lib/email/creator-trend-digest";

function row(over: Partial<DigestAlertRow> = {}): DigestAlertRow {
  return {
    creatorName: "Alice",
    title: "Views surging week-over-week",
    alertType: "MOMENTUM_SURGE",
    ...over,
  };
}

describe("buildCreatorTrendDigestEmail", () => {
  it("splits wins from needs-attention and counts both in the subject", () => {
    const { subject, html } = buildCreatorTrendDigestEmail({
      orgName: "Acme",
      orgType: "BRAND",
      fired: [
        row(),
        row({
          creatorName: "Bob",
          title: "Going dormant",
          alertType: "GOING_DORMANT",
        }),
      ],
    });
    expect(subject).toBe("2 creator alerts: 1 needs attention, 1 win");
    // Section labels present, needs-attention rendered before wins.
    expect(html.indexOf("Needs attention")).toBeGreaterThan(-1);
    expect(html.indexOf("Needs attention")).toBeLessThan(html.indexOf("Wins"));
    expect(html).toContain("Alice");
    expect(html).toContain("Going dormant");
  });

  it("singular subject for one alert", () => {
    const { subject } = buildCreatorTrendDigestEmail({
      orgName: "Acme",
      orgType: "BRAND",
      fired: [row()],
    });
    expect(subject).toBe("1 creator alert: 1 win");
  });

  it("caps each section at 6 rows with an overflow note", () => {
    const fired = Array.from({ length: 9 }, (_, i) =>
      row({ creatorName: `Creator ${i}` }),
    );
    const { html } = buildCreatorTrendDigestEmail({
      orgName: "Acme",
      orgType: "BRAND",
      fired,
    });
    expect(html).toContain("Creator 5");
    expect(html).not.toContain("Creator 6");
    expect(html).toContain("and 3 more");
  });

  it("links the brand vs community alerts page by orgType", () => {
    const brand = buildCreatorTrendDigestEmail({
      orgName: "Acme",
      orgType: "BRAND",
      fired: [row()],
    });
    expect(brand.html).toContain("/brand/alerts");

    const community = buildCreatorTrendDigestEmail({
      orgName: "Circle",
      orgType: "COMMUNITY",
      fired: [row()],
    });
    expect(community.html).toContain("/community/alerts");
    expect(community.html).not.toContain("/brand/alerts");
  });

  it("escapes creator-controlled strings", () => {
    const { html } = buildCreatorTrendDigestEmail({
      orgName: "<img src=x>",
      orgType: "BRAND",
      fired: [row({ creatorName: "<script>alert(1)</script>" })],
    });
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<img src=x>");
  });
});
