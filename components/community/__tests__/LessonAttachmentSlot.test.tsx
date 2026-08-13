// @vitest-environment jsdom
/**
 * The lesson attachment slot's upload state.
 *
 * The cancel button is the part worth pinning: it is the ONLY way out of a
 * multi-GB upload, and the click is what ultimately reaches
 * `AbortMultipartUpload` — parts already pushed to an incomplete upload are
 * billed by S3 indefinitely, so a cancel button that renders but does not abort
 * is worse than no cancel button at all.
 *
 * The progress number is asserted as a real value on the progressbar rather
 * than just as text, because the bar is what a screen reader announces.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { LessonAttachmentSlot } from "@/components/community/LessonAttachmentSlot";

const base = {
  kind: "video" as const,
  label: "Video",
  noun: "video",
  accept: "video/*",
  onPick: () => {},
  onRemove: () => {},
};

describe("idle slot", () => {
  it("names an empty slot with the right casing for its noun", () => {
    const { rerender } = render(
      <LessonAttachmentSlot {...base} filled={false} upload={null} />,
    );
    expect(screen.getByText("No video")).toBeTruthy();

    rerender(
      <LessonAttachmentSlot
        {...base}
        kind="pdf"
        label="PDF"
        noun="PDF"
        filled={false}
        upload={null}
      />,
    );
    // "No pdf" would be the bug a derived lowercase label reintroduces.
    expect(screen.getByText("No PDF")).toBeTruthy();
  });

  it("offers Replace and a remove control once the slot is filled", () => {
    render(<LessonAttachmentSlot {...base} filled upload={null} />);
    expect(screen.getByText("Video ✓")).toBeTruthy();
    expect(screen.getByText("Replace")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove video" })).toBeTruthy();
  });

  it("shows no remove control when there is nothing to remove", () => {
    render(<LessonAttachmentSlot {...base} filled={false} upload={null} />);
    expect(screen.queryByRole("button", { name: "Remove video" })).toBeNull();
  });

  it("hands the picked file to the uploader", () => {
    const onPick = vi.fn();
    render(<LessonAttachmentSlot {...base} filled={false} upload={null} onPick={onPick} />);
    const input = screen.getByTestId("lesson-video-input") as HTMLInputElement;
    const file = new File(["x"], "module-3.mp4", { type: "video/mp4" });
    fireEvent.change(input, { target: { files: [file] } });
    expect(onPick).toHaveBeenCalledWith(file);
  });
});

describe("uploading slot", () => {
  const uploading = (pct: number) => ({ pct, controller: new AbortController() });

  it("reports real progress to assistive tech, not just as text", () => {
    render(<LessonAttachmentSlot {...base} filled={false} upload={uploading(37)} />);
    const bar = screen.getByRole("progressbar", { name: "Video upload progress" });
    expect(bar.getAttribute("aria-valuenow")).toBe("37");
    expect(bar.getAttribute("aria-valuemin")).toBe("0");
    expect(bar.getAttribute("aria-valuemax")).toBe("100");
    expect(screen.getByText("37%")).toBeTruthy();
  });

  it("keeps the slot's own name visible while uploading", () => {
    // Two slots can upload at once; without this they are two identical bars.
    render(
      <>
        <LessonAttachmentSlot {...base} filled={false} upload={uploading(37)} />
        <LessonAttachmentSlot
          {...base}
          kind="pdf"
          label="PDF"
          noun="PDF"
          filled={false}
          upload={uploading(3)}
        />
      </>,
    );
    expect(screen.getByText("Video")).toBeTruthy();
    expect(screen.getByText("PDF")).toBeTruthy();
  });

  it("ABORTS the upload when cancel is clicked — the click that stops the S3 bill", () => {
    const upload = uploading(42);
    const onAbort = vi.fn();
    upload.controller.signal.addEventListener("abort", onAbort);

    render(<LessonAttachmentSlot {...base} filled={false} upload={upload} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel video upload" }));

    expect(upload.controller.signal.aborted).toBe(true);
    expect(onAbort).toHaveBeenCalled();
  });

  it("hides the file picker while an upload is in flight", () => {
    render(<LessonAttachmentSlot {...base} filled upload={uploading(10)} />);
    expect(screen.queryByTestId("lesson-video-input")).toBeNull();
    expect(screen.queryByText("Replace")).toBeNull();
  });

  it("renders 0% and 100% without breaking the bar", () => {
    const { rerender } = render(
      <LessonAttachmentSlot {...base} filled={false} upload={uploading(0)} />,
    );
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("0");
    rerender(<LessonAttachmentSlot {...base} filled={false} upload={uploading(100)} />);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("100");
    expect(screen.getByText("100%")).toBeTruthy();
  });

  it("uses no banned animate-spin anywhere in the busy state", () => {
    const { container } = render(
      <LessonAttachmentSlot {...base} filled={false} upload={uploading(50)} />,
    );
    expect(container.querySelector(".animate-spin")).toBeNull();
  });
});
