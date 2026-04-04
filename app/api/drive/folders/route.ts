/**
 * GET /api/drive/folders?campaignId=xxx
 * Lists folders in the user's Google Drive using the stored access token
 * from the DriveWatchFolder for the given campaign.
 */
import { NextRequest, NextResponse } from "next/server";
import axios from "axios";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { decrypt, encrypt } from "@/lib/encrypt";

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

/** Refresh an expired Google access token using the stored refresh token. */
async function refreshAccessToken(
  encryptedRefreshToken: string,
  watchFolderId: string,
): Promise<string> {
  const refreshToken = decrypt(encryptedRefreshToken);
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID!,
      client_secret: process.env.GOOGLE_CLIENT_SECRET!,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(`Token refresh failed: ${data.error_description ?? data.error}`);
  }
  const { access_token, expires_in } = data as { access_token: string; expires_in: number };

  // Persist the refreshed token
  await prisma.driveWatchFolder.update({
    where: { id: watchFolderId },
    data: {
      driveAccessToken: encrypt(access_token),
      driveTokenExpiry: new Date(Date.now() + expires_in * 1000),
    },
  });

  return access_token;
}

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const campaignId = req.nextUrl.searchParams.get("campaignId");
  if (!campaignId) {
    return NextResponse.json(
      { error: "campaignId is required" },
      { status: 400 },
    );
  }

  // Load the watch folder to get the stored Drive access token
  const watchFolder = await prisma.driveWatchFolder.findFirst({
    where: { campaignId, userId: userId! },
  });

  if (!watchFolder?.driveAccessToken) {
    return NextResponse.json(
      { error: "Google Drive not connected for this campaign. Please connect first." },
      { status: 400 },
    );
  }

  // Check if token is expired and refresh if needed
  let accessToken: string;
  const isExpired = !watchFolder.driveTokenExpiry || new Date() >= watchFolder.driveTokenExpiry;

  if (isExpired && watchFolder.driveRefreshToken) {
    try {
      accessToken = await refreshAccessToken(watchFolder.driveRefreshToken, watchFolder.id);
    } catch (err) {
      const detail = err instanceof Error ? err.message : "Unknown error";
      console.error("[drive/folders] Token refresh failed:", detail);
      return NextResponse.json(
        { error: "Google Drive token expired and refresh failed. Please reconnect." },
        { status: 401 },
      );
    }
  } else {
    accessToken = decrypt(watchFolder.driveAccessToken);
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
