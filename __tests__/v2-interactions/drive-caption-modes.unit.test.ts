/**
 * Drive caption modes: file name vs one caption for every video.
 *
 * PATCH /api/campaigns/[id]/drive-watch is the save. resolveDriveIngestCaption
 * is what the watcher writes on every new file. This file runs both: a
 * refused empty custom writes nothing, and the saved folder setting is
 * what ingest uses for every filename.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const {
  requireProUserMock,
  prismaMock,
} = vi.hoisted(() => ({
  requireProUserMock: vi.fn(),
  prismaMock: {
    campaign: { findFirst: vi.fn() },
    driveWatchFolder: {
      findMany: vi.fn(),
      update: vi.fn(),
    },
  },
}));

vi.mock("@/lib/plan", () => ({
  requireSoftwareFeatureUser: requireProUserMock,
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { PATCH } from "@/app/api/campaigns/[id]/drive-watch/route";
import {
  DRIVE_CAPTION_CUSTOM_EMPTY_ERROR,
  DRIVE_CAPTION_MODE_CUSTOM,
  DRIVE_CAPTION_MODE_FILENAME,
  resolveDriveIngestCaption,
} from "@/lib/drive/auto-caption";

const USER_ID = "user-1";
const CAMPAIGN_ID = "camp-1";
const params = Promise.resolve({ id: CAMPAIGN_ID });

function folderRow(over: Record<string, unknown> = {}) {
  return {
    id: "wf-1",
    campaignId: CAMPAIGN_ID,
    folderId: "abc123_-",
    folderName: "My Folder",
    rawFolderId: null,
    rawFolderName: null,
    readyFolderId: null,
    readyFolderName: null,
    lastCheckedAt: new Date(),
    isActive: true,
    scheduleInterval: null,
    scheduleStartTime: null,
    customTimes: null,
    timezone: null,
    autoApprove: true,
    premiumRail: null,
    swelloUseAccountDefaults: null,
    igFacebookCrosspost: null,
    tiktokSoundUrl: null,
    postToAccountIds: ["acct-1"],
    driveTokenExpiry: null,
    youtubePrivacy: null,
    youtubeCategoryId: null,
    youtubeMadeForKids: null,
    tiktokPrivacyLevel: null,
    tiktokAllowComment: true,
    tiktokAllowDuet: false,
    tiktokAllowStitch: false,
    tiktokIsBrandOrganic: false,
    tiktokIsBrandedContent: false,
    igTrialReelType: null,
    captionMode: DRIVE_CAPTION_MODE_FILENAME,
    customCaption: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  };
}

function patchReq(body: unknown): NextRequest {
  return new NextRequest(
    `http://localhost/api/campaigns/${CAMPAIGN_ID}/drive-watch`,
    {
      method: "PATCH",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireProUserMock.mockResolvedValue({ userId: USER_ID, error: null });
  prismaMock.campaign.findFirst.mockResolvedValue({
    id: CAMPAIGN_ID,
    userId: USER_ID,
    brandId: null,
    archivedAt: null,
  });
  prismaMock.driveWatchFolder.findMany.mockResolvedValue([folderRow()]);
});

describe("PATCH refuses an empty 'one caption for all' before any write", () => {
  it("custom + blank caption is 400 and does not update the folder", async () => {
    const res = await PATCH(
      patchReq({ captionMode: DRIVE_CAPTION_MODE_CUSTOM, customCaption: "   " }),
      { params },
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(DRIVE_CAPTION_CUSTOM_EMPTY_ERROR);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it.each([null, false])("filename mode saves without changing stored consent (%s)", async marker => {
    prismaMock.driveWatchFolder.findMany.mockResolvedValue([folderRow({ swelloUseAccountDefaults: marker })]);
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      folderRow({ captionMode: DRIVE_CAPTION_MODE_FILENAME, customCaption: null, swelloUseAccountDefaults: marker }),
    );
    const res = await PATCH(
      patchReq({ captionMode: DRIVE_CAPTION_MODE_FILENAME, customCaption: null }),
      { params },
    );
    expect(res.status).toBe(200);
    const saved = await res.json();
    expect(saved.swelloUseAccountDefaults).toBe(marker);
    expect(saved.igFacebookCrosspost).toBeNull();
    expect(saved.tiktokSoundUrl).toBeNull();
    expect(prismaMock.driveWatchFolder.update).toHaveBeenCalledWith({
      where: { id: "wf-1", campaignId: CAMPAIGN_ID, swelloUseAccountDefaults: marker, igFacebookCrosspost: null, tiktokSoundUrl: null, swelloTrialReel: null },
      data: {
        captionMode: DRIVE_CAPTION_MODE_FILENAME,
        customCaption: null,
      },
    });
  });
});

describe("saved folder mode is what ingest writes on every file", () => {
  it("custom mode: two different files get the same saved caption", async () => {
    const saved = { captionMode: "custom", customCaption: "  Link in bio  " };
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      folderRow({ captionMode: "custom", customCaption: "Link in bio" }),
    );

    const res = await PATCH(patchReq(saved), { params });
    expect(res.status).toBe(200);
    const written = prismaMock.driveWatchFolder.update.mock.calls[0][0].data as {
      captionMode: string;
      customCaption: string;
    };
    expect(written.captionMode).toBe(DRIVE_CAPTION_MODE_CUSTOM);
    expect(written.customCaption).toBe("Link in bio");

    const a = resolveDriveIngestCaption({
      mode: written.captionMode,
      customCaption: written.customCaption,
      fileName: "take-1.mp4",
    });
    const b = resolveDriveIngestCaption({
      mode: written.captionMode,
      customCaption: written.customCaption,
      fileName: "take-2.mov",
    });
    expect(a).toBe("Link in bio");
    expect(b).toBe("Link in bio");
    expect(a).toBe(b);
  });

  it("filename mode: each file keeps its own name, custom text is ignored", async () => {
    prismaMock.driveWatchFolder.update.mockResolvedValue(
      folderRow({ captionMode: "filename", customCaption: null }),
    );
    const res = await PATCH(
      patchReq({
        captionMode: DRIVE_CAPTION_MODE_FILENAME,
        customCaption: "ignored leftover",
      }),
      { params },
    );
    expect(res.status).toBe(200);
    const written = prismaMock.driveWatchFolder.update.mock.calls[0][0].data as {
      captionMode: string;
      customCaption: string | null;
    };

    expect(
      resolveDriveIngestCaption({
        mode: written.captionMode,
        customCaption: written.customCaption,
        fileName: "summer haul.mp4",
      }),
    ).toBe("summer haul");
    expect(
      resolveDriveIngestCaption({
        mode: written.captionMode,
        customCaption: written.customCaption,
        fileName: "night routine.mov",
      }),
    ).toBe("night routine");
  });

  it("empty custom at ingest falls back to the file name — never a blank post", async () => {
    expect(
      resolveDriveIngestCaption({
        mode: DRIVE_CAPTION_MODE_CUSTOM,
        customCaption: "   ",
        fileName: "my new coffee routine.mp4",
      }),
    ).toBe("my new coffee routine");
  });

  it("a stranger's campaign cannot change the caption setting", async () => {
    prismaMock.campaign.findFirst.mockResolvedValue(null);
    const res = await PATCH(
      patchReq({ captionMode: DRIVE_CAPTION_MODE_CUSTOM, customCaption: "x" }),
      { params },
    );
    expect(res.status).toBe(404);
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });

  it("plan gate runs before any caption write", async () => {
    requireProUserMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Pro only" }, { status: 403 }),
    });
    const res = await PATCH(
      patchReq({ captionMode: DRIVE_CAPTION_MODE_CUSTOM, customCaption: "x" }),
      { params },
    );
    expect(res.status).toBe(403);
    expect(prismaMock.campaign.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.driveWatchFolder.update).not.toHaveBeenCalled();
  });
});
