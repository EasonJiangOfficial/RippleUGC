// @vitest-environment jsdom
/**
 * EditorJobAlertCard — the editor dashboard's "work is waiting" alert.
 *
 * What this pins is the HONESTY of the surface, because every failure mode here
 * is a number the editor would act on:
 *   · it renders NOTHING for an editor whose scope reaches nothing — an
 *     unapproved applicant seeing "0 open jobs" is being told they are in a
 *     marketplace that refuses them;
 *   · it renders NOTHING while the count is unknown or the fetch failed —
 *     "unknown" is not "zero";
 *   · zero is a real, stated state, not a hidden card;
 *   · at the 6-job cap it still shows the true count but stops inviting a claim
 *     that would be refused.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import { EditorJobAlertCard } from "@/components/editor/EditorJobAlertCard";

const fetchMock = vi.fn();

function alert(over: Record<string, unknown> = {}) {
  return {
    inScope: true,
    openJobs: 3,
    capacity: { activeClaims: 0, maxActiveClaims: 6, atCapacity: false },
    emailOnNewJobs: true,
    ...over,
  };
}

function stubGet(payload: unknown) {
  fetchMock.mockImplementation((_url: unknown, init?: RequestInit) => {
    if (init?.method === "PATCH") {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve(payload) });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("what it shows", () => {
  it("names the real open-job count and links to the board", async () => {
    stubGet(alert({ openJobs: 3 }));
    render(<EditorJobAlertCard />);

    expect(
      await screen.findByText("3 open jobs in the marketplace"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open the marketplace" }),
    ).toHaveAttribute("href", "/editor/marketplace");
  });

  it("singularises one job", async () => {
    stubGet(alert({ openJobs: 1 }));
    render(<EditorJobAlertCard />);
    expect(
      await screen.findByText("1 open job in the marketplace"),
    ).toBeInTheDocument();
  });

  it("ZERO is stated plainly, and offers no board link to an empty board", async () => {
    stubGet(alert({ openJobs: 0 }));
    render(<EditorJobAlertCard />);

    expect(await screen.findByText("No open jobs right now")).toBeInTheDocument();
    expect(
      screen.getByText(/We'll email you when new jobs land/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("the zero state does not promise an email the editor opted out of", async () => {
    stubGet(alert({ openJobs: 0, emailOnNewJobs: false }));
    render(<EditorJobAlertCard />);

    expect(await screen.findByText("No open jobs right now")).toBeInTheDocument();
    expect(screen.queryByText(/We'll email you/)).not.toBeInTheDocument();
  });
});

describe("what it refuses to show", () => {
  it("⛔ renders nothing for an editor whose scope reaches nothing", async () => {
    stubGet(alert({ inScope: false, openJobs: 0 }));
    const { container } = render(<EditorJobAlertCard />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByTestId("editor-job-alert")).not.toBeInTheDocument();
    expect(container.textContent).toBe("");
  });

  it("⛔ renders nothing when the count could not be loaded — unknown is not zero", async () => {
    fetchMock.mockResolvedValue({ ok: false, json: () => Promise.resolve(null) });
    render(<EditorJobAlertCard />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByTestId("editor-job-alert")).not.toBeInTheDocument();
  });
});

describe("the 6-job cap", () => {
  it("still reports the count, but stops inviting a claim that would be refused", async () => {
    stubGet(
      alert({
        openJobs: 4,
        capacity: { activeClaims: 6, maxActiveClaims: 6, atCapacity: true },
      }),
    );
    render(<EditorJobAlertCard />);

    expect(
      await screen.findByText("4 open jobs in the marketplace"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/You're holding 6 of 6 active jobs/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});

describe("⛔ the email toggle is NOT here — it lives in Settings", () => {
  // Owner, 2026-08-29: *"this should be on by default and in the settings not
  // on the dashboard"*. This card once carried a second copy of the
  // `emailOnNewJobs` checkbox alongside the one in
  // components/settings/EditorNotificationsCard.tsx. Two controls for one
  // preference is a duplicate, not a convenience.
  //
  // The write path's coverage did NOT disappear with the control — PATCH, and
  // the revert-a-rejected-save case, are both asserted in
  // components/settings/__tests__/EditorNotificationsCard.test.tsx. This block
  // exists so the duplicate cannot quietly grow back on the dashboard.
  it("renders no checkbox at all", async () => {
    stubGet(alert({ emailOnNewJobs: true }));
    render(<EditorJobAlertCard />);

    await screen.findByTestId("editor-job-alert");
    expect(
      screen.queryByLabelText("Email me when a new job is posted"),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("never PATCHes the preference from the dashboard", async () => {
    stubGet(alert({ emailOnNewJobs: true }));
    render(<EditorJobAlertCard />);

    await screen.findByTestId("editor-job-alert");
    expect(
      fetchMock.mock.calls.some(
        (c: unknown[]) => (c[1] as RequestInit | undefined)?.method === "PATCH",
      ),
    ).toBe(false);
  });

  // The preference is still READ here: it decides whether the zero state
  // promises an email. Reporting what will happen is the card's job; only the
  // write moved.
  it("still reflects the preference in the zero-state copy", async () => {
    stubGet(alert({ openJobs: 0, emailOnNewJobs: true }));
    render(<EditorJobAlertCard />);

    expect(
      await screen.findByText(/We'll email you when new jobs land\./),
    ).toBeInTheDocument();
  });
});
