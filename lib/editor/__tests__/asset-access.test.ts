/**
 * lib/editor/asset-access.ts — WHO MAY MINT A DOWNLOAD LINK. PINNED.
 *
 * Owner, 2026-08-03: *"on the editor side when they take the job they should be
 * able to download all the assets."* — "when they take the job" is the whole
 * security requirement, and this file is where it is enforced.
 *
 * ═══ WHY THIS FILE IS AS LONG AS IT IS ═════════════════════════════════════
 * A presigned GET is a BEARER TOKEN: once minted it works for anyone holding
 * the string, from any IP, with no session, until it expires. There is no
 * second chance to deny — every other guard in the app runs on the REQUEST, and
 * this one runs on the DECISION TO ISSUE A CAPABILITY. So the allowed set is
 * enumerated exhaustively rather than sampled, and the deny cases are derived
 * from the status vocabulary rather than hand-listed, so a sixth status cannot
 * quietly become a sixth way in.
 */
import { describe, it, expect } from "vitest";
import {
  CLAIM_ACTIVE_STATUSES,
  EDIT_REQUEST_ASSET_URL_TTL_SECONDS,
  decideEditRequestAssetAccess,
} from "@/lib/editor/asset-access";
import { EDIT_REQUEST_STATUS } from "@/lib/editor/requests";

const CREATOR = "user-creator";
const HOLDER = "user-editor-holder";
const OTHER_EDITOR = "user-editor-other";
const ADMIN = "user-admin";

/** Every status the DB CHECK `EditRequest_status_known` permits. */
const ALL_STATUSES = Object.values(EDIT_REQUEST_STATUS);

function req(over: Partial<{
  creatorUserId: string;
  editorUserId: string | null;
  status: string;
}> = {}) {
  return {
    creatorUserId: CREATOR,
    editorUserId: HOLDER,
    status: EDIT_REQUEST_STATUS.CLAIMED,
    ...over,
  };
}

describe("the claim holder — allowed, but only while they hold it", () => {
  it("ALLOWS the editor named on a CLAIMED request", () => {
    expect(
      decideEditRequestAssetAccess({
        viewerUserId: HOLDER,
        request: req(),
        isStaff: false,
      }),
    ).toEqual({ allowed: true, as: "CLAIM_HOLDER" });
  });

  it("ALLOWS them after they have DELIVERED — a re-cut needs the source", () => {
    expect(
      decideEditRequestAssetAccess({
        viewerUserId: HOLDER,
        request: req({ status: EDIT_REQUEST_STATUS.DELIVERED }),
        isStaff: false,
      }),
    ).toEqual({ allowed: true, as: "CLAIM_HOLDER" });
  });

  it("DENIES the previous holder once the claim was RELEASED to the pool", () => {
    // Q14 timer 2: an abandoned job goes back to the pool. The row is AVAILABLE
    // again and `editorUserId` is cleared, so BOTH terms deny — but each is
    // asserted separately below, because a guard that only works when two
    // things happen together fails the day one of them changes.
    expect(
      decideEditRequestAssetAccess({
        viewerUserId: HOLDER,
        request: req({
          status: EDIT_REQUEST_STATUS.AVAILABLE,
          editorUserId: null,
        }),
        isStaff: false,
      }),
    ).toEqual({ allowed: false, status: 404, reason: "NOT_THE_CLAIM_HOLDER" });
  });

  it("⚠️ DENIES a holder whose request was CANCELLED — the status term alone catches this", () => {
    // THE CASE THAT ONLY THE STATUS TERM CATCHES, and the reason that term
    // exists at all. `EditRequest_claim_coherent` deliberately lets a CANCELLED
    // row RETAIN its `editorUserId` so a delivery-timeout records WHO
    // abandoned it. An `editorUserId === viewer` check on its own would
    // therefore keep serving the creator's raw footage to an editor whose claim
    // timed out days ago.
    expect(
      decideEditRequestAssetAccess({
        viewerUserId: HOLDER,
        request: req({
          status: EDIT_REQUEST_STATUS.CANCELLED,
          editorUserId: HOLDER,
        }),
        isStaff: false,
      }),
    ).toEqual({ allowed: false, status: 404, reason: "CLAIM_NOT_ACTIVE" });
  });

  it("DENIES the holder on EVERY status outside the active set — derived", () => {
    // Derived from the status vocabulary, not hand-listed: a fifth status added
    // to EDIT_REQUEST_STATUS is covered the day it lands, and will FAIL here
    // unless it is deliberately added to CLAIM_ACTIVE_STATUSES.
    const inactive = ALL_STATUSES.filter((s) => !CLAIM_ACTIVE_STATUSES.includes(s));
    expect(inactive.length).toBeGreaterThan(0);
    for (const status of inactive) {
      const verdict = decideEditRequestAssetAccess({
        viewerUserId: HOLDER,
        request: req({ status, editorUserId: HOLDER }),
        isStaff: false,
      });
      expect({ status, allowed: verdict.allowed }).toEqual({
        status,
        allowed: false,
      });
    }
  });

  it("the active set is exactly CLAIMED and DELIVERED", () => {
    expect([...CLAIM_ACTIVE_STATUSES].sort()).toEqual(["CLAIMED", "DELIVERED"]);
    // AVAILABLE has no holder; CANCELLED is the timed-out case.
    expect(CLAIM_ACTIVE_STATUSES).not.toContain(EDIT_REQUEST_STATUS.AVAILABLE);
    expect(CLAIM_ACTIVE_STATUSES).not.toContain(EDIT_REQUEST_STATUS.CANCELLED);
  });
});

describe("every other editor — denied, in every state", () => {
  it("DENIES an editor who never claimed it, on EVERY status", () => {
    // The population that must never get another editor's job files, and the
    // one a `requireEditor()`-shaped gate would have admitted wholesale.
    for (const status of ALL_STATUSES) {
      for (const editorUserId of [null, HOLDER]) {
        const verdict = decideEditRequestAssetAccess({
          viewerUserId: OTHER_EDITOR,
          request: req({ status, editorUserId }),
          isStaff: false,
        });
        expect({ status, editorUserId, allowed: verdict.allowed }).toEqual({
          status,
          editorUserId,
          allowed: false,
        });
      }
    }
  });

  it("DENIES an editor from another org even while the request sits AVAILABLE", () => {
    // Being able to SEE a pool row is not being able to take its files. An
    // out-of-org editor cannot be the holder in the first place (the claim CAS
    // is scope-bounded), so this falls out of the holder rule rather than
    // needing a scope re-check — which is what makes the guard STRICTER: it
    // also denies every IN-org editor who has not claimed it.
    expect(
      decideEditRequestAssetAccess({
        viewerUserId: OTHER_EDITOR,
        request: req({ status: EDIT_REQUEST_STATUS.AVAILABLE, editorUserId: null }),
        isStaff: false,
      }),
    ).toEqual({ allowed: false, status: 404, reason: "NOT_THE_CLAIM_HOLDER" });
  });

  it("DENIES an editor who claimed a DIFFERENT request", () => {
    // The realistic confusion: an editor with an active claim of their own
    // probing someone else's id.
    expect(
      decideEditRequestAssetAccess({
        viewerUserId: OTHER_EDITOR,
        request: req({ status: EDIT_REQUEST_STATUS.CLAIMED, editorUserId: HOLDER }),
        isStaff: false,
      }).allowed,
    ).toBe(false);
  });
});

describe("the creator and staff", () => {
  it("ALLOWS the owning creator — it is their own footage", () => {
    for (const status of ALL_STATUSES) {
      expect(
        decideEditRequestAssetAccess({
          viewerUserId: CREATOR,
          request: req({ status }),
          isStaff: false,
        }),
      ).toEqual({ allowed: true, as: "CREATOR" });
    }
  });

  it("ALLOWS staff", () => {
    expect(
      decideEditRequestAssetAccess({
        viewerUserId: ADMIN,
        request: req({ status: EDIT_REQUEST_STATUS.AVAILABLE, editorUserId: null }),
        isStaff: true,
      }),
    ).toEqual({ allowed: true, as: "STAFF" });
  });

  it("does NOT make everyone staff — the flag is the only thing that grants it", () => {
    // Mutation bait: if `isStaff` were ignored, the previous test would still
    // pass. This one only passes when the flag is actually read.
    expect(
      decideEditRequestAssetAccess({
        viewerUserId: ADMIN,
        request: req({ status: EDIT_REQUEST_STATUS.AVAILABLE, editorUserId: null }),
        isStaff: false,
      }).allowed,
    ).toBe(false);
  });

  it("reports the creator as CREATOR even when they somehow hold the claim", () => {
    expect(
      decideEditRequestAssetAccess({
        viewerUserId: CREATOR,
        request: req({ editorUserId: CREATOR }),
        isStaff: false,
      }),
    ).toEqual({ allowed: true, as: "CREATOR" });
  });
});

describe("the shapes that must not become a bypass", () => {
  it("DENIES when the request does not exist — and looks like every other denial", () => {
    const missing = decideEditRequestAssetAccess({
      viewerUserId: HOLDER,
      request: null,
      isStaff: false,
    });
    expect(missing).toEqual({ allowed: false, status: 404, reason: "NOT_FOUND" });
    // Identical STATUS to "not yours" — the pair is what stops the endpoint
    // being an id oracle. The `reason` differs and stays server-side.
    const notYours = decideEditRequestAssetAccess({
      viewerUserId: OTHER_EDITOR,
      request: req(),
      isStaff: false,
    });
    expect(missing.allowed).toBe(notYours.allowed);
    expect((missing as { status: number }).status).toBe(
      (notYours as { status: number }).status,
    );
  });

  it("an EMPTY viewer id never matches an empty editorUserId", () => {
    // `"" === ""` would be an authentication bypass rather than a match: a
    // malformed session plus a blank column would hand out a capability.
    expect(
      decideEditRequestAssetAccess({
        viewerUserId: "",
        request: req({ editorUserId: "" }),
        isStaff: false,
      }).allowed,
    ).toBe(false);
    expect(
      decideEditRequestAssetAccess({
        viewerUserId: "   ",
        request: req({ editorUserId: "   " }),
        isStaff: false,
      }).allowed,
    ).toBe(false);
    // …and it must not match a blank CREATOR column either.
    expect(
      decideEditRequestAssetAccess({
        viewerUserId: "",
        request: req({ creatorUserId: "", editorUserId: null }),
        isStaff: false,
      }).allowed,
    ).toBe(false);
  });

  it("a NULL editorUserId never matches anybody", () => {
    for (const viewer of [HOLDER, OTHER_EDITOR, ""]) {
      expect(
        decideEditRequestAssetAccess({
          viewerUserId: viewer,
          request: req({ editorUserId: null, status: EDIT_REQUEST_STATUS.CLAIMED }),
          isStaff: false,
        }).allowed,
      ).toBe(false);
    }
  });

  it("EVERY denial is a 404 — never a 403 that confirms the id exists", () => {
    const denials = [
      decideEditRequestAssetAccess({ viewerUserId: HOLDER, request: null, isStaff: false }),
      decideEditRequestAssetAccess({
        viewerUserId: OTHER_EDITOR,
        request: req(),
        isStaff: false,
      }),
      decideEditRequestAssetAccess({
        viewerUserId: HOLDER,
        request: req({ status: EDIT_REQUEST_STATUS.CANCELLED }),
        isStaff: false,
      }),
      decideEditRequestAssetAccess({ viewerUserId: "", request: req(), isStaff: false }),
    ];
    for (const d of denials) {
      expect(d.allowed).toBe(false);
      expect((d as { status: number }).status).toBe(404);
    }
  });
});

describe("the link lifetime", () => {
  it("is SHORT — five minutes, and far below the storage helper's own default", () => {
    // `createSignedDownloadUrl`'s default is 3600s, which is right for the
    // publish worker fetching its own object and wrong for handing a capability
    // to a human. An in-flight S3 download is not interrupted by expiry, so a
    // short TTL costs nothing and bounds how long a leaked link works.
    expect(EDIT_REQUEST_ASSET_URL_TTL_SECONDS).toBe(300);
    expect(EDIT_REQUEST_ASSET_URL_TTL_SECONDS).toBeLessThan(3600);
    expect(EDIT_REQUEST_ASSET_URL_TTL_SECONDS).toBeGreaterThan(0);
  });
});
