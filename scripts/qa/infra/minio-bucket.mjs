/**
 * Create the QA bucket in MinIO. Uses the app's own AWS SDK dependency rather
 * than `mc` (not installed, and one more thing to install on a fresh box).
 * Idempotent: an existing bucket is reported, not an error.
 */
import { S3Client, CreateBucketCommand, HeadBucketCommand } from "@aws-sdk/client-s3";

const bucket = process.env.S3_BUCKET_NAME;
const endpoint = process.env.S3_ENDPOINT;
if (!bucket || !endpoint) {
  console.error("minio-bucket: S3_BUCKET_NAME and S3_ENDPOINT must be set (. scripts/qa/infra/env.sh)");
  process.exit(1);
}
const s3 = new S3Client({
  region: process.env.AWS_REGION || "us-east-1",
  endpoint,
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
});
try {
  await s3.send(new HeadBucketCommand({ Bucket: bucket }));
  console.log(`bucket ${bucket} already exists at ${endpoint}`);
} catch {
  await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  console.log(`bucket ${bucket} created at ${endpoint}`);
}
