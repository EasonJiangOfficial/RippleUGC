// @vitest-environment jsdom
/**
 * Drive uploader setup instructions (components/posts/DriveUploaderInstructions
 * .tsx) — rendered in the Google Drive Auto-Post setup card AND the
 * "How it works" modal on app/posts/create.
 *
 * Owner-mandated copy: the file name IS the caption (both the no-planned-row
 * default and the planned-row match), plus the Google "not verified" consent
 * note. No em/en dashes (user-facing copy rule).
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  DriveUploaderInstructions,
  DRIVE_FILENAME_RULE_HEADING,
  DRIVE_FILENAME_RULE_LEAD,
  DRIVE_FILENAME_RULE_EXAMPLE_FILE,
  DRIVE_FILENAME_RULE_EXAMPLE_CAPTION,
  DRIVE_FILENAME_RULE_BAD_FILE,
  DRIVE_FILENAME_RULE_DEFAULT,
  DRIVE_FILENAME_RULE_MATCH,
  DRIVE_CONSENT_NOTE_COPY,
} from "@/components/posts/DriveUploaderInstructions";

describe("DriveUploaderInstructions", () => {
  it("leads with the filename-is-the-caption rule and a worked example", () => {
    render(<DriveUploaderInstructions />);
    expect(screen.getByText(DRIVE_FILENAME_RULE_HEADING)).toBeInTheDocument();
    expect(screen.getByText(DRIVE_FILENAME_RULE_LEAD)).toBeInTheDocument();
    expect(screen.getByText(DRIVE_FILENAME_RULE_EXAMPLE_FILE)).toBeInTheDocument();
    expect(
      screen.getByText(`"${DRIVE_FILENAME_RULE_EXAMPLE_CAPTION}"`),
    ).toBeInTheDocument();
    expect(screen.getByText(DRIVE_FILENAME_RULE_BAD_FILE)).toBeInTheDocument();
  });

  it("covers BOTH the no-planned-row default and the planned-row match", () => {
    render(<DriveUploaderInstructions />);
    expect(screen.getByText(DRIVE_FILENAME_RULE_DEFAULT)).toBeInTheDocument();
    expect(screen.getByText(DRIVE_FILENAME_RULE_MATCH)).toBeInTheDocument();
  });

  it("renders the Google consent popup note (Advanced, then Continue)", () => {
    render(<DriveUploaderInstructions />);
    expect(screen.getByText(DRIVE_CONSENT_NOTE_COPY)).toBeInTheDocument();
    expect(DRIVE_CONSENT_NOTE_COPY).toBe(
      "If Google shows a screen saying the app is not verified or approved, click Advanced, then Continue to proceed. This is expected.",
    );
  });

  it("copy contains no em or en dashes (user-facing copy rule)", () => {
    expect(DRIVE_FILENAME_RULE_HEADING).not.toMatch(/[–—]/);
    expect(DRIVE_FILENAME_RULE_LEAD).not.toMatch(/[–—]/);
    expect(DRIVE_FILENAME_RULE_DEFAULT).not.toMatch(/[–—]/);
    expect(DRIVE_FILENAME_RULE_MATCH).not.toMatch(/[–—]/);
    expect(DRIVE_CONSENT_NOTE_COPY).not.toMatch(/[–—]/);
  });
});
