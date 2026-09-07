// @vitest-environment jsdom
/**
 * Component test for the auto-detected brands block on the portfolio form's
 * Brands step (components/portfolio/DetectedBrands.tsx).
 *
 * Pinned behaviour:
 *  - Detected brands render as add chips; brands the form already lists are
 *    filtered out (case-insensitive).
 *  - A brand WITH a Ripple logo → adding POSTs the logo-copy endpoint and the
 *    entry arrives with the returned `customLogo` AssetRef.
 *  - A brand WITHOUT a logo → "(logo needed)" marker, no copy call, the entry
 *    arrives logo-less with `missingLogo: true` (the Brands-step row then
 *    prompts the upload via the regular AssetUploader).
 *  - Copy failure degrades to the missing-logo path with an inline error.
 *  - Signed-out / fetch failure → renders nothing (form unchanged).
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { DetectedBrands } from "@/components/portfolio/DetectedBrands";

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

function jsonResponse(body: unknown, status = 200) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });
}

beforeEach(() => {
  fetchMock.mockReset();
});

describe("DetectedBrands", () => {
  it("renders nothing when the detection call fails (signed out)", async () => {
    fetchMock.mockReturnValue(jsonResponse({ error: "Unauthorized" }, 401));
    const { container } = render(
      <DetectedBrands existingNames={[]} onAdd={vi.fn()} />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("lists detected brands and filters ones already on the form", async () => {
    fetchMock.mockReturnValue(
      jsonResponse({
        brands: [
          { brandUserId: "b1", name: "Acme", hasLogo: true },
          { brandUserId: "b2", name: "Beta", hasLogo: false },
        ],
      }),
    );
    render(<DetectedBrands existingNames={["acme"]} onAdd={vi.fn()} />);
    await screen.findByText("Beta");
    expect(screen.queryByText("Acme")).toBeNull();
    // Missing-logo marker so the creator knows an upload will be needed.
    expect(screen.getByText("(logo needed)")).toBeInTheDocument();
  });

  it("adds a logo-backed brand via the copy endpoint with the returned AssetRef", async () => {
    const onAdd = vi.fn();
    fetchMock.mockImplementation((url: string) => {
      if (String(url).includes("/connected/brands")) {
        return jsonResponse({
          brands: [{ brandUserId: "b1", name: "Acme", hasLogo: true }],
        });
      }
      return jsonResponse({
        assetRef: {
          storagePath: "portfolio-assets/copy123zzzzzzzzzzzzzzzzz.png",
          mimeType: "image/png",
          sizeBytes: 123,
        },
        name: "Acme",
      });
    });
    render(<DetectedBrands existingNames={[]} onAdd={onAdd} />);
    fireEvent.click(await screen.findByRole("button", { name: /Acme/ }));
    await waitFor(() =>
      expect(onAdd).toHaveBeenCalledWith(
        {
          name: "Acme",
          customLogo: {
            storagePath: "portfolio-assets/copy123zzzzzzzzzzzzzzzzz.png",
            mimeType: "image/png",
            sizeBytes: 123,
          },
        },
        { missingLogo: false },
      ),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/portfolio/connected/brand-logo",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("adds a logo-less brand immediately and flags the missing logo", async () => {
    const onAdd = vi.fn();
    fetchMock.mockReturnValue(
      jsonResponse({
        brands: [{ brandUserId: "b2", name: "Beta", hasLogo: false }],
      }),
    );
    render(<DetectedBrands existingNames={[]} onAdd={onAdd} />);
    fireEvent.click(await screen.findByRole("button", { name: /Beta/ }));
    await waitFor(() =>
      expect(onAdd).toHaveBeenCalledWith(
        { name: "Beta" },
        { missingLogo: true },
      ),
    );
    // No copy call for logo-less brands — only the initial detection fetch.
    expect(
      fetchMock.mock.calls.filter(([u]) =>
        String(u).includes("brand-logo"),
      ),
    ).toHaveLength(0);
  });

  it("degrades a failed logo copy to the missing-logo path with an inline error", async () => {
    const onAdd = vi.fn();
    fetchMock.mockImplementation((url: string) => {
      if (String(url).includes("/connected/brands")) {
        return jsonResponse({
          brands: [{ brandUserId: "b1", name: "Acme", hasLogo: true }],
        });
      }
      return jsonResponse({ error: "boom" }, 500);
    });
    render(<DetectedBrands existingNames={[]} onAdd={onAdd} />);
    fireEvent.click(await screen.findByRole("button", { name: /Acme/ }));
    await waitFor(() =>
      expect(onAdd).toHaveBeenCalledWith(
        { name: "Acme" },
        { missingLogo: true },
      ),
    );
    expect(
      await screen.findByText(/Couldn't grab the Acme logo/),
    ).toBeInTheDocument();
  });
});
