// @vitest-environment jsdom
/**
 * EditorNotificationsCard — the Notifications section of app/editor/settings/page.tsx.
 *
 * Owner, verbatim: *"Also there should be a settings page for the editor
 * side. I already told you about the notification thing. Have notification
 * settings in there."*
 *
 * Reads and writes through the SAME /api/editor/job-alerts route
 * `EditorJobAlertCard` already uses (see that component's test for the
 * dashboard-side coverage of the identical preference) — this file pins the
 * settings-page rendering and persistence specifically.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

import { EditorNotificationsCard } from "@/components/settings/EditorNotificationsCard";

const fetchMock = vi.fn();

function prefs(over: Record<string, unknown> = {}) {
  return { inScope: true, emailOnNewJobs: true, ...over };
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

describe("rendering the toggle", () => {
  it("renders the Notifications card with the toggle reflecting the saved preference", async () => {
    stubGet(prefs({ emailOnNewJobs: true }));
    render(<EditorNotificationsCard />);

    expect(await screen.findByText("Notifications")).toBeInTheDocument();
    const box = (await screen.findByLabelText(
      "Email me when a new job is posted",
    )) as HTMLInputElement;
    expect(box.checked).toBe(true);
  });

  it("reflects an OFF preference too, not just the default", async () => {
    stubGet(prefs({ emailOnNewJobs: false }));
    render(<EditorNotificationsCard />);

    const box = (await screen.findByLabelText(
      "Email me when a new job is posted",
    )) as HTMLInputElement;
    expect(box.checked).toBe(false);
  });

  it("shows a load-failure message rather than a silently blank card", async () => {
    fetchMock.mockResolvedValue({ ok: false, json: () => Promise.resolve(null) });
    render(<EditorNotificationsCard />);

    expect(
      await screen.findByText(/Could not load your notification preferences/i),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Email me when a new job is posted")).not.toBeInTheDocument();
  });
});

describe("persisting a change", () => {
  it("toggling the checkbox PATCHes /api/editor/job-alerts with the new value", async () => {
    stubGet(prefs({ emailOnNewJobs: true }));
    render(<EditorNotificationsCard />);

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
    // Optimistic — the checkbox already reflects the pending write.
    expect(box.checked).toBe(false);
  });

  it("a rejected save puts the old value back rather than lying about what was persisted", async () => {
    fetchMock.mockImplementation((_url: unknown, init?: RequestInit) => {
      if (init?.method === "PATCH") return Promise.resolve({ ok: false });
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(prefs({ emailOnNewJobs: true })),
      });
    });
    render(<EditorNotificationsCard />);

    const box = (await screen.findByLabelText(
      "Email me when a new job is posted",
    )) as HTMLInputElement;
    fireEvent.click(box);

    await waitFor(() => expect(box.checked).toBe(true));
  });
});
