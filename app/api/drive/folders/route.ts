/**
 * GET /api/drive/folders?campaignId=xxx
 * Lists folders in the user's Google Drive using the stored access token
 * from the DriveWatchFolder for the given campaign.
 */
import { NextRequest, NextResponse } from "next/server";
import axios from "axios";
import { requireSoftwareFeatureUser } from "@/lib/plan";
import { prisma } from "@/lib/prisma";
import {
  getValidDriveAccessToken,
  DriveNotConnectedError,
} from "@/lib/drive/access-token";

const DRIVE_FILES_URL = "https://www.googleapis.com/drive/v3/files";

interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
}

interface DriveFilesResponse {
  files: DriveFile[];
  nextPageToken?: string;
}

export async function GET(req: NextRequest) {
  // Drive folder listing is part of the Pro-only Drive batch/auto-import suite.
  const { userId, error } = await requireSoftwareFeatureUser();
  if (error) return error;

  const campaignId = req.nextUrl.searchParams.get("campaignId");
  if (!campaignId) {
    return NextResponse.json(
      { error: "campaignId is required" },
      { status: 400 },
    );
  }

  // Load the watch folder to get the stored Drive access token
  const watchFolderId = new URL(req.url).searchParams.get("watchFolderId");
  const folders = await prisma.driveWatchFolder.findMany({
    where: { campaignId, userId: userId!, campaign: { userId: userId! }, ...(watchFolderId ? { id: watchFolderId } : {}) }, take: 2,
  });
  if (folders.length > 1) return NextResponse.json({ error: "Choose a Drive folder" }, { status: 409 });
  if (watchFolderId && !folders.length) return NextResponse.json({ error: "Drive folder not found" }, { status: 404 });
  const watchFolder = folders[0];

  if (!watchFolder?.driveAccessToken) {
    return NextResponse.json(
      { error: "Google Drive not connected for this UGC deal. Please connect first." },
      { status: 400 },
    );
  }

  // Resolve a valid access token via the shared single-flight helper (handles
  // freshness + refresh + persistence; coordinates with the worker so a
  // concurrent poll/cron refresh doesn't double-hit Google).
  let accessToken: string;
  try {
    accessToken = await getValidDriveAccessToken(watchFolder.id);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Unknown error";
    const reconnect = err instanceof DriveNotConnectedError;
    console.error("[drive/folders] Token resolve failed:", detail);
    return NextResponse.json(
      {
        error: reconnect
          ? "Google Drive not connected for this UGC deal. Please connect first."
          : "Google Drive token expired and refresh failed. Please reconnect.",
      },
      { status: reconnect ? 400 : 401 },
    );
  }

  try {
    const res = await axios.get<DriveFilesResponse>(DRIVE_FILES_URL, {
      params: {
        q: "mimeType='application/vnd.google-apps.folder' and trashed=false",
        fields: "files(id,name,mimeType),nextPageToken",
        pageSize: 100,
        orderBy: "name",
        includeItemsFromAllDrives: true,
        supportsAllDrives: true,
        corpora: "allDrives",
      },
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    const folders = res.data.files.map((f) => ({
      id: f.id,
      name: f.name,
    }));

    return NextResponse.json({ folders });
  } catch (err: unknown) {
    const status =
      axios.isAxiosError(err) ? err.response?.status : undefined;

    if (status === 401) {
      return NextResponse.json(
        { error: "Google Drive token expired. Please reconnect." },
        { status: 401 },
      );
    }

    const detail = axios.isAxiosError(err)
      ? JSON.stringify(err.response?.data ?? err.message)
      : err instanceof Error ? err.message : "Unknown error";
    console.error("[drive/folders] Error listing folders:", detail);
    return NextResponse.json(
      { error: "Failed to list Drive folders" },
      { status: 500 },
    );
  }
}
