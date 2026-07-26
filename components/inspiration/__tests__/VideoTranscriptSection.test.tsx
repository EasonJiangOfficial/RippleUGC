// @vitest-environment jsdom
/**
 * VideoTranscriptSection — the full-width script card hoisted out of
 * VideoInsightsPanel's narrow right column (see the component's own module
 * doc for the "cramped" backstory). Presentational only: no fetching, no
 * state. Pins the one rule that matters for a shared, always-mounted slot —
 * render NOTHING when there is genuinely nothing to show, rather than an
 * empty bordered "Script" box.
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { VideoTranscriptSection } from "@/components/inspiration/VideoTranscriptSection";

describe("VideoTranscriptSection — empty state", () => {
  it("renders nothing when transcript, actions, and children are all absent", () => {
    const { container } = render(<VideoTranscriptSection transcript={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("VideoTranscriptSection — transcript text", () => {
  it("renders the transcript in a bounded, independently-scrollable box", () => {
    render(
      <VideoTranscriptSection transcript="This is the hook. This is the rest of the script." />,
    );
    expect(screen.getByTestId("video-transcript-section")).toBeInTheDocument();
    const scrollBox = screen.getByTestId("video-transcript-scroll");
    expect(scrollBox.className).toMatch(/overflow-y-auto/);
    expect(scrollBox.className).toMatch(/max-h-/);
    // Display-only reflow — one sentence per line via normalizeScriptSentences.
    expect(screen.getByTestId("video-transcript-text").textContent).toBe(
      "This is the hook.\nThis is the rest of the script.",
    );
  });

  it("uses 'Script' as the default heading", () => {
    render(<VideoTranscriptSection transcript="Hello." />);
    expect(
      screen.getByTestId("video-transcript-section").textContent,
    ).toMatch(/Script/);
  });

  it("honors a custom title", () => {
    render(<VideoTranscriptSection transcript="Hello." title="Draft script" />);
    expect(
      screen.getByTestId("video-transcript-section").textContent,
    ).toMatch(/Draft script/);
  });
});

describe("VideoTranscriptSection — actions and children without a transcript", () => {
  it("renders when there is no transcript but actions are provided (AddToPlannerSlideout's 'Get script' button)", () => {
    render(
      <VideoTranscriptSection
        transcript={null}
        actions={<button type="button">Get script</button>}
      />,
    );
    expect(screen.getByTestId("video-transcript-section")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Get script" }),
    ).toBeInTheDocument();
    // No transcript text/scroll box when there is no transcript.
    expect(
      screen.queryByTestId("video-transcript-scroll"),
    ).not.toBeInTheDocument();
  });

  it("renders when there is no transcript but children are provided (e.g. a status line or error)", () => {
    render(
      <VideoTranscriptSection transcript={null}>
        <span>Transcribing…</span>
      </VideoTranscriptSection>,
    );
    expect(screen.getByText("Transcribing…")).toBeInTheDocument();
  });

  it("renders actions alongside the transcript when both are present", () => {
    render(
      <VideoTranscriptSection
        transcript="Hello."
        actions={<button type="button">Regenerate</button>}
      />,
    );
    expect(screen.getByTestId("video-transcript-text")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Regenerate" }),
    ).toBeInTheDocument();
  });
});
