/**
 * Unit tests for the read-only Drive folder-metadata helper (#712).
 *
 * Contract under test:
 *   - success → returns the parsed metadata and requests the right fields;
 *   - HTTP 404 → returns null (a DEFINITIVE "bad id", not an exception);
 *   - any OTHER failure (network, 5xx, 401) → THROWS, so the caller can fail
 *     open on "couldn't check" while still hard-rejecting a real bad id.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("axios", () => {
  const get = vi.fn();
  const isAxiosError = (e: unknown): boolean =>
    typeof e === "object" &&
    e !== null &&
    (e as { isAxiosError?: boolean }).isAxiosError === true;
  return { default: { get, isAxiosError }, isAxiosError };
});

import axios from "axios";
import { getDriveFileMetadata } from "@/lib/drive/folder-metadata";

const get = vi.mocked(axios.get);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getDriveFileMetadata", () => {
  it("returns parsed metadata and asks Drive for id,name,mimeType,trashed", async () => {
    get.mockResolvedValue({
      data: {
        id: "FOLDER_1",
        name: "Ready",
        mimeType: "application/vnd.google-apps.folder",
        trashed: false,
      },
    });

    const meta = await getDriveFileMetadata("tok", "FOLDER_1");

    expect(meta).toEqual({
      id: "FOLDER_1",
      name: "Ready",
      mimeType: "application/vnd.google-apps.folder",
      trashed: false,
    });
    const [url, config] = get.mock.calls[0];
    expect(url).toBe("https://www.googleapis.com/drive/v3/files/FOLDER_1");
    expect(config?.params.fields).toBe("id,name,mimeType,trashed");
    expect(config?.params.supportsAllDrives).toBe(true);
    expect(config?.headers?.Authorization).toBe("Bearer tok");
  });

  it("URL-encodes the file id (no raw interpolation of odd characters)", async () => {
    get.mockResolvedValue({ data: { id: "a b", name: "n", mimeType: "m", trashed: false } });
    await getDriveFileMetadata("tok", "a b");
    expect(get.mock.calls[0][0]).toBe(
      "https://www.googleapis.com/drive/v3/files/a%20b",
    );
  });

  it("returns null on a Drive 404 (id does not exist / inaccessible)", async () => {
    get.mockRejectedValue({ isAxiosError: true, response: { status: 404 } });
    await expect(getDriveFileMetadata("tok", "MISSING")).resolves.toBeNull();
  });

  it("THROWS on a 5xx so the caller fails open instead of hard-rejecting", async () => {
    get.mockRejectedValue({ isAxiosError: true, response: { status: 503 } });
    await expect(getDriveFileMetadata("tok", "X")).rejects.toBeDefined();
  });

  it("THROWS on a 401 (token expired) rather than treating it as a bad id", async () => {
    get.mockRejectedValue({ isAxiosError: true, response: { status: 401 } });
    await expect(getDriveFileMetadata("tok", "X")).rejects.toBeDefined();
  });

  it("THROWS on a non-HTTP network error (no response at all)", async () => {
    get.mockRejectedValue(new Error("ETIMEDOUT"));
    await expect(getDriveFileMetadata("tok", "X")).rejects.toThrow("ETIMEDOUT");
  });
});
