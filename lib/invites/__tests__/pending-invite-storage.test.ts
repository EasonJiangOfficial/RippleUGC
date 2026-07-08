// @vitest-environment jsdom
/**
 * pending-invite-storage — TTL + single-invite-at-a-time semantics that stop a
 * stale invite on a shared machine from auto-joining the next creator to the
 * wrong org.
 */
import { describe, it, expect, beforeEach } from "vitest";
import {
  stashPendingInviteToken,
  stashPendingInviteCode,
  readPendingInvite,
  clearPendingInvite,
  setResolvingPendingInvite,
  isResolvingPendingInvite,
  PENDING_INVITE_TOKEN_KEY,
  PENDING_INVITE_CODE_KEY,
  PENDING_INVITE_AT_KEY,
  PENDING_INVITE_TTL_MS,
} from "@/lib/invites/pending-invite-storage";

beforeEach(() => {
  window.localStorage.clear();
});

describe("pending-invite-storage", () => {
  it("stashes and reads back a token", () => {
    stashPendingInviteToken("tok_1");
    expect(readPendingInvite()).toEqual({ token: "tok_1", code: null });
  });

  it("keeps only ONE pending invite — stashing a code clears the token", () => {
    stashPendingInviteToken("tok_1");
    stashPendingInviteCode("CODE_1");
    expect(window.localStorage.getItem(PENDING_INVITE_TOKEN_KEY)).toBeNull();
    expect(readPendingInvite()).toEqual({ token: null, code: "CODE_1" });
  });

  it("stashing a token clears a previously-stashed code", () => {
    stashPendingInviteCode("CODE_1");
    stashPendingInviteToken("tok_1");
    expect(window.localStorage.getItem(PENDING_INVITE_CODE_KEY)).toBeNull();
    expect(readPendingInvite()).toEqual({ token: "tok_1", code: null });
  });

  it("treats an invite older than the TTL as absent AND clears it", () => {
    stashPendingInviteToken("tok_stale");
    // Rewind the stored timestamp past the TTL.
    window.localStorage.setItem(
      PENDING_INVITE_AT_KEY,
      String(Date.now() - PENDING_INVITE_TTL_MS - 1),
    );
    expect(readPendingInvite()).toEqual({ token: null, code: null });
    expect(window.localStorage.getItem(PENDING_INVITE_TOKEN_KEY)).toBeNull();
    expect(window.localStorage.getItem(PENDING_INVITE_AT_KEY)).toBeNull();
  });

  it("treats a value with a missing/corrupt timestamp as absent", () => {
    window.localStorage.setItem(PENDING_INVITE_TOKEN_KEY, "tok_orphan");
    // no PENDING_INVITE_AT_KEY written
    expect(readPendingInvite()).toEqual({ token: null, code: null });
    expect(window.localStorage.getItem(PENDING_INVITE_TOKEN_KEY)).toBeNull();
  });

  it("clearPendingInvite wipes all three keys", () => {
    stashPendingInviteCode("CODE_1");
    clearPendingInvite();
    expect(window.localStorage.getItem(PENDING_INVITE_CODE_KEY)).toBeNull();
    expect(window.localStorage.getItem(PENDING_INVITE_AT_KEY)).toBeNull();
    expect(readPendingInvite()).toEqual({ token: null, code: null });
  });

  it("returns absent when nothing is stashed", () => {
    expect(readPendingInvite()).toEqual({ token: null, code: null });
  });

  it("tracks the resolving flag (AppLayout reads it to suppress the onboarding bounce)", () => {
    expect(isResolvingPendingInvite()).toBe(false);
    setResolvingPendingInvite(true);
    expect(isResolvingPendingInvite()).toBe(true);
    setResolvingPendingInvite(false);
    expect(isResolvingPendingInvite()).toBe(false);
  });
});
