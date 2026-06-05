import { describe, it, expect } from "vitest";
import { isVideoFile, VIDEO_EXTENSIONS } from "../video-file";

describe("isVideoFile", () => {
  it("accepts files whose mimeType starts with video/", () => {
    expect(isVideoFile("clip", "video/mp4")).toBe(true);
    expect(isVideoFile("clip.unknown", "video/quicktime")).toBe(true);
    expect(isVideoFile("X", "VIDEO/MP4")).toBe(true); // case-insensitive mime
  });

  it("accepts videos Drive misreports as application/octet-stream by extension", () => {
    // This is the core Bug 1 case: Drive frequently tags valid videos as a
    // generic binary type. We must still detect them via the filename.
    expect(isVideoFile("editor-export.mov", "application/octet-stream")).toBe(true);
    expect(isVideoFile("render.mp4", "application/octet-stream")).toBe(true);
    expect(isVideoFile("clip.MKV", "application/octet-stream")).toBe(true); // case-insensitive ext
    expect(isVideoFile("a.webm", "")).toBe(true);
    expect(isVideoFile("a.m4v", null)).toBe(true);
    expect(isVideoFile("a.mts", undefined)).toBe(true);
  });

  it("rejects non-video files (no video mime, no video extension)", () => {
    expect(isVideoFile("notes.txt", "text/plain")).toBe(false);
    expect(isVideoFile("thumb.jpg", "image/jpeg")).toBe(false);
    expect(isVideoFile("subfolder", "application/vnd.google-apps.folder")).toBe(false);
    expect(isVideoFile("data", "application/octet-stream")).toBe(false); // no extension
    expect(isVideoFile("audio.mp3", "audio/mpeg")).toBe(false);
  });

  it("does not match a video extension that appears mid-name", () => {
    expect(isVideoFile("my.mp4.txt", "text/plain")).toBe(false);
    expect(VIDEO_EXTENSIONS.test("clip.mp4")).toBe(true);
    expect(VIDEO_EXTENSIONS.test("clip.mp4.zip")).toBe(false);
  });
});
