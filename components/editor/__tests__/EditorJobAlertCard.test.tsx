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

describe("the email opt-out", () => {
  it("reflects the saved preference and PATCHes a change", async () => {
    stubGet(alert({ emailOnNewJobs: true }));
    render(<EditorJobAlertCard />);

    const box = (await screen.findByLabelText(
      "Email me when a new job is posted",
    )) as HTMLInputElement;
    expect(box.checked).toBe(true);

    fireEvent.click(box);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/editor/job-alerts",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ emailOnNewJobs: false }),
        }),
      ),
    );
    expect(box.checked).toBe(false);
  });

  it("a rejected save puts the old value back rather than lying", async () => {
    fetchMock.mockImplementation((_url: unknown, init?: RequestInit) => {
      if (init?.method === "PATCH") return Promise.resolve({ ok: false });
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(alert({ emailOnNewJobs: true })),
      });
    });
    render(<EditorJobAlertCard />);

    const box = (await screen.findByLabelText(
      "Email me when a new job is posted",
    )) as HTMLInputElement;
    fireEvent.click(box);

    await waitFor(() => expect(box.checked).toBe(true));
  });
});
