import { describe, it, expect } from "vitest";
import {
  isSessionInvalidatedMessage,
  postNeedsAccountReconnect,
  reconnectPlatformsFromLogs,
} from "@/lib/posts/session-invalidated";

describe("session-invalidated", () => {
  const tokenErr =
    "Recovered stuck INSTAGRAM @user — PFM reports failure: Error validating access token: The session has been invalidated";

  it("detects invalidated session messages", () => {
    expect(isSessionInvalidatedMessage(tokenErr)).toBe(true);
    expect(isSessionInvalidatedMessage("Published OK")).toBe(false);
  });

  it("postNeedsAccountReconnect true on ERROR token logs", () => {
    expect(postNeedsAccountReconnect([{ level: "ERROR", message: tokenErr }])).toBe(true);
    expect(postNeedsAccountReconnect([{ level: "WARN", message: tokenErr }])).toBe(false);
  });

  it("extracts platform from recovery log", () => {
    expect(reconnectPlatformsFromLogs([{ level: "ERROR", message: tokenErr }])).toEqual([
      "instagram",
    ]);
  });
});
