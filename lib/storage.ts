/**
 * AWS S3 Storage helpers.
 *
 * All video and file storage uses S3. Supabase is used only for the database.
 * S3 URLs are directly accessible by Instagram/TikTok bots — no proxy needed.
 *
 * Required env vars:
 *  - AWS_REGION (e.g. "us-east-1")
 *  - AWS_ACCESS_KEY_ID
 *  - AWS_SECRET_ACCESS_KEY
 *  - S3_BUCKET_NAME (e.g. "ripple-videos")
 */
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

function getS3Client(): S3Client {
  return new S3Client({
    region: process.env.AWS_REGION ?? "us-east-1",
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
    },
  });
}

function getBucket(): string {
  const bucket = process.env.S3_BUCKET_NAME;
  if (!bucket) throw new Error("S3_BUCKET_NAME env var is not configured");
  return bucket;
}

/**
 * Generate a presigned PUT URL so the browser can upload directly to S3.
 * The URL expires in 15 minutes (900 seconds).
 */
export async function createSignedUploadUrl(path: string, contentType?: string): Promise<string> {
  const client = getS3Client();
  const command = new PutObjectCommand({
    Bucket: getBucket(),
    Key: path,
    ...(contentType ? { ContentType: contentType } : {}),
  });
  return getSignedUrl(client, command, { expiresIn: 900 });
}

/**
 * Generate a presigned GET URL so the worker can fetch the video.
 * Expires in 1 hour (3600 seconds).
 */
export async function createSignedDownloadUrl(
  path: string,
  expiresIn: number = 3600,
): Promise<string> {
  const client = getS3Client();
  const command = new GetObjectCommand({
    Bucket: getBucket(),
    Key: path,
  });
  return getSignedUrl(client, command, { expiresIn });
}

/**
 * Delete a file from S3.
 */
export async function deleteStorageObject(path: string): Promise<void> {
  const client = getS3Client();
  await client.send(
    new DeleteObjectCommand({ Bucket: getBucket(), Key: path })
  );
}

/**
 * Upload a buffer directly to S3 (server-side upload).
 * Used for Google Drive imports where the server downloads and re-uploads.
 */
export async function uploadBuffer(
  path: string,
  buffer: Buffer,
  contentType: string
): Promise<void> {
  const client = getS3Client();
  await client.send(
    new PutObjectCommand({
      Bucket: getBucket(),
      Key: path,
      Body: buffer,
      ContentType: contentType,
    })
  );
}

/**
 * Get a public URL for a file in S3.
 * The bucket must have public read enabled, or use CloudFront.
 * Used for in-app display AND Instagram/TikTok publishing
 * (S3 doesn't block Meta/TikTok bots like Supabase does).
 */
export function getPublicUrl(path: string): string {
  const bucket = getBucket();
  const region = process.env.AWS_REGION ?? "us-east-1";
  return `https://${bucket}.s3.${region}.amazonaws.com/${path}`;
}

/**
 * Download a file from S3 as a Buffer.
 * Used for streaming video content to the client.
 */
export async function downloadFile(path: string): Promise<Blob> {
  const client = getS3Client();
  const response = await client.send(
    new GetObjectCommand({ Bucket: getBucket(), Key: path })
  );

  if (!response.Body) {
    throw new Error(`Failed to download from S3: empty body for ${path}`);
  }

  const bytes = await response.Body.transformToByteArray();
  return new Blob([Buffer.from(bytes)]);
}
