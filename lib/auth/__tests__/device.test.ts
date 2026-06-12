/**
 * Tests for lib/auth/device.ts — trusted-device recognition.
 *
 * Recognition is DEVICE-ONLY (per the owner's "only new devices need to do
 * it, not a new login every time" spec): a TrustedDevice row recognizes the
 * device from ANY IP. The IP delta is surfaced via knownDeviceNewIp for
 * audit only. Mocks prisma.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  trustedDevice: {
    findUnique: vi.fn(),
    upsert: vi.fn(),
    updateMany: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  isDeviceRecognized,
  trustDevice,
  touchDevice,
  hashDeviceId,
} from "@/lib/auth/device";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("hashDeviceId", () => {
  it("is a deterministic sha256 hex, never the raw id", () => {
    const h = hashDeviceId("raw-device-id");
    expect(h).toBe(hashDeviceId("raw-device-id"));
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toContain("raw-device-id");
  });
});

describe("isDeviceRecognized", () => {
  it("is unrecognized when there is no device cookie (rawDeviceId null)", async () => {
    const r = await isDeviceRecognized("u1", null, "1.2.3.4");
    expect(r.recognized).toBe(false);
    expect(r.knownDeviceNewIp).toBe(false);
    expect(mockPrisma.trustedDevice.findUnique).not.toHaveBeenCalled();
  });

  it("is unrecognized when no TrustedDevice row exists", async () => {
    mockPrisma.trustedDevice.findUnique.mockResolvedValue(null);
    const r = await isDeviceRecognized("u1", "dev", "1.2.3.4");
    expect(r.recognized).toBe(false);
    expect(r.knownDeviceNewIp).toBe(false);
  });

  it("is RECOGNIZED when the row exists and the IP matches", async () => {
    mockPrisma.trustedDevice.findUnique.mockResolvedValue({ lastIp: "1.2.3.4" });
    const r = await isDeviceRecognized("u1", "dev", "1.2.3.4");
    expect(r.recognized).toBe(true);
    expect(r.knownDeviceNewIp).toBe(false);
  });

  it("is STILL recognized when the device is known but the IP differs (owner: no code on a new network)", async () => {
    mockPrisma.trustedDevice.findUnique.mockResolvedValue({ lastIp: "1.2.3.4" });
    const r = await isDeviceRecognized("u1", "dev", "9.9.9.9");
    expect(r.recognized).toBe(true);
    // The IP delta is still surfaced for audit/notification use.
    expect(r.knownDeviceNewIp).toBe(true);
  });

  it("is recognized when the stored IP is null (legacy row) — device match is enough", async () => {
    mockPrisma.trustedDevice.findUnique.mockResolvedValue({ lastIp: null });
    const r = await isDeviceRecognized("u1", "dev", "1.2.3.4");
    expect(r.recognized).toBe(true);
    expect(r.knownDeviceNewIp).toBe(true);
  });

  it("looks the device up by the HASHED id, not the raw id", async () => {
    mockPrisma.trustedDevice.findUnique.mockResolvedValue({ lastIp: "1.2.3.4" });
    await isDeviceRecognized("u1", "raw", "1.2.3.4");
    expect(mockPrisma.trustedDevice.findUnique).toHaveBeenCalledWith({
      where: { userId_deviceId: { userId: "u1", deviceId: hashDeviceId("raw") } },
      select: { lastIp: true },
    });
  });

  it("fails closed (unrecognized) on a DB error", async () => {
    mockPrisma.trustedDevice.findUnique.mockRejectedValue(new Error("db down"));
    const r = await isDeviceRecognized("u1", "dev", "1.2.3.4");
    expect(r.recognized).toBe(false);
  });
});

describe("trustDevice", () => {
  it("upserts the hashed device with the current IP + timestamp", async () => {
    mockPrisma.trustedDevice.upsert.mockResolvedValue({});
    await trustDevice("u1", "raw", "1.2.3.4");
    const arg = mockPrisma.trustedDevice.upsert.mock.calls[0][0];
    expect(arg.where).toEqual({
      userId_deviceId: { userId: "u1", deviceId: hashDeviceId("raw") },
    });
    expect(arg.update.lastIp).toBe("1.2.3.4");
    expect(arg.create.lastIp).toBe("1.2.3.4");
    expect(arg.create.deviceId).toBe(hashDeviceId("raw"));
  });
});

describe("touchDevice", () => {
  it("updates lastSeenAt/lastIp via updateMany and swallows errors", async () => {
    mockPrisma.trustedDevice.updateMany.mockRejectedValue(new Error("blip"));
    // Must not throw.
    await expect(touchDevice("u1", "raw", "1.2.3.4")).resolves.toBeUndefined();
  });
});
