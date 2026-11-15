import { describe, expect, it } from "vitest";
import { buildMcpNewConnectionEmail } from "@/lib/email/mcp-new-connection";

describe("buildMcpNewConnectionEmail", () => {
  it("names the app and says it can change posts when write was granted", () => {
    const { subject, html } = buildMcpNewConnectionEmail("chatgpt", ["ripple:read", "ripple:write"]);
    expect(subject).toBe("ChatGPT was connected to your RippleUGC account");
    expect(html).toContain("schedule, change and cancel posts");
    expect(html).toContain("/settings#ai");
  });
  it.each([["grok", "Grok"], ["cursor", "Cursor"]])("names the %s client", (kind, name) => {
    expect(buildMcpNewConnectionEmail(kind, ["ripple:read"]).subject).toBe(`${name} was connected to your RippleUGC account`);
  });
  it("says read-only when write was not granted; an unknown kind reads generic", () => {
    const { subject, html } = buildMcpNewConnectionEmail("other", ["ripple:read"]);
    expect(subject).toBe("An AI app was connected to your RippleUGC account");
    expect(html).toContain("It cannot change anything.");
  });
});
