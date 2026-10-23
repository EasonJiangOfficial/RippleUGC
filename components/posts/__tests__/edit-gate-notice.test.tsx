// @vitest-environment jsdom
/**
 * components/posts/__tests__/edit-gate-notice.test.tsx — THE HOLD IS VISIBLE.
 *
 * Owner, 2026-08-04: a post whose auto-edit gates are unmet must stop at its
 * scheduled time. The half that makes that survivable rather than terrifying is
 * that the creator can SEE why, on the post itself. A held post that renders as
 * a normal SCHEDULED row with a time in the past is functionally identical to a
 * post that vanished.
 *
 * This is the RENDERED half of that claim. The DECISION is proven in
 * `lib/posts/__tests__/edit-gates.test.ts`; here we prove the component says
 * whatever the decision says, and stays silent when there is nothing to say.
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";

import { EditGateNotice } from "@/components/posts/EditGateNotice";
import {
  EDIT_GATE,
  EDIT_GATE_EXPLANATION,
  EDIT_GATE_LABEL,
  EDIT_GATE_RESCHEDULE_EXPLANATION,
  EDIT_GATE_RESCHEDULE_LABEL,
  editGateSurface,
  type EditGateId,
} from "@/lib/posts/edit-gates";

const NOW = new Date("2026-08-10T09:00:00.000Z").getTime();
const VIDEO = "vid_cut";

/** Build the surface the SERVER would send, never a hand-written literal. */
function surfaceFor(
  post: Parameters<typeof editGateSurface>[0],
  requests: Parameters<typeof editGateSurface>[1],
) {
  return editGateSurface(post, requests, { now: NOW });
}

const OVERDUE = {
  status: "SCHEDULED",
  videoId: VIDEO,
  scheduledAt: new Date(NOW - 60 * 60 * 1000),
  reviewDecidedVideoId: null as string | null,
};

const notice = () => screen.queryByTestId("edit-gate-notice");

describe("silence is the default", () => {
  it("renders nothing for a post the gates do not govern", () => {
    // Every post in the product today. A box on every post is noise that trains
    // creators to stop reading this area.
    render(<EditGateNotice surface={surfaceFor(OVERDUE, [])} />);
    expect(notice()).toBeNull();
  });

  it("renders nothing when the prop is absent entirely", () => {
    // Callers render it unconditionally; an undefined prop must be safe.
    render(<EditGateNotice />);
    expect(notice()).toBeNull();
  });

  it("renders nothing for a governed post that is simply going to publish", () => {
    render(
      <EditGateNotice
        surface={surfaceFor(
          { ...OVERDUE, reviewDecidedVideoId: VIDEO, scheduledAt: new Date(NOW) },
          [{ autoEdit: true, status: "DELIVERED" }],
        )}
      />,
    );
    expect(notice()).toBeNull();
  });
});

describe("a held post says WHICH step is blocking it", () => {
  const CASES: Array<{
    gate: EditGateId;
    post: typeof OVERDUE;
    requests: Array<{ autoEdit: boolean; status: string }>;
  }> = [
    {
      gate: EDIT_GATE.EDIT_DELIVERED,
      post: OVERDUE,
      requests: [{ autoEdit: true, status: "CLAIMED" }],
    },
    {
      gate: EDIT_GATE.EDIT_ATTACHED,
      post: { ...OVERDUE, videoId: null as unknown as string },
      requests: [{ autoEdit: true, status: "DELIVERED" }],
    },
    {
      gate: EDIT_GATE.BRAND_APPROVAL,
      post: { ...OVERDUE, status: "PENDING_APPROVAL" },
      requests: [{ autoEdit: true, status: "DELIVERED" }],
    },
  ];

  for (const c of CASES) {
    it(`names ${c.gate} with the SHARED copy, not its own words`, () => {
      // The worker log, the notification and this box must all name the same
      // step. A creator reading two of them and seeing different stories
      // concludes the system is confused.
      render(<EditGateNotice surface={surfaceFor(c.post, c.requests)} />);
      const el = notice();
      expect(el).not.toBeNull();
      expect(el!.getAttribute("data-edit-gate")).toBe(c.gate);
      expect(screen.getByText(EDIT_GATE_LABEL[c.gate])).toBeTruthy();
      expect(screen.getByText(EDIT_GATE_EXPLANATION[c.gate])).toBeTruthy();
    });
  }

  it("covers EVERY gate — derived from the enum, so a fourth one cannot ship unrendered", () => {
    expect(CASES.map((c) => c.gate).sort()).toEqual(
      (Object.values(EDIT_GATE) as EditGateId[]).sort(),
    );
  });
});

describe("a cleared post asks for a new time", () => {
  it("renders the reschedule prompt instead of a gate", () => {
    // Owner: "once both gates clear the user should be asked to reschedule
    // post." This is that ask, on the post itself.
    render(
      <EditGateNotice
        surface={surfaceFor({ ...OVERDUE, reviewDecidedVideoId: VIDEO }, [
          { autoEdit: true, status: "DELIVERED" },
        ])}
      />,
    );
    const el = notice();
    expect(el).not.toBeNull();
    expect(el!.getAttribute("data-edit-gate")).toBe("NEEDS_RESCHEDULE");
    expect(screen.getByText(EDIT_GATE_RESCHEDULE_LABEL)).toBeTruthy();
    expect(screen.getByText(EDIT_GATE_RESCHEDULE_EXPLANATION)).toBeTruthy();
  });
});

describe("the design language", () => {
  it("uses semantic tokens and no raw hex", () => {
    // V2 rule: semantic tokens only, and never a hardcoded colour.
    render(
      <EditGateNotice
        surface={surfaceFor(OVERDUE, [{ autoEdit: true, status: "CLAIMED" }])}
      />,
    );
    const cls = notice()!.className;
    expect(cls).toContain("var(--color-warning)");
    expect(cls).not.toMatch(/#[0-9a-fA-F]{3,8}/);
  });

  it("is the WARNING tone, not the danger tone — nothing has gone wrong", () => {
    // A red box would read as a failure the creator has to fix. The system is
    // doing exactly what they asked for.
    render(
      <EditGateNotice
        surface={surfaceFor(OVERDUE, [{ autoEdit: true, status: "CLAIMED" }])}
      />,
    );
    expect(notice()!.className).not.toContain("--color-danger");
  });
});
