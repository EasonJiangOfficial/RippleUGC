/**
 * Prove the QA storage rail END TO END THROUGH THE APP'S OWN CODE.
 *
 * Not "MinIO answers" — `lib/storage.ts` is what the app calls, and it is the
 * only place that decides whether S3_ENDPOINT/S3_FORCE_PATH_STYLE actually
 * take effect (lib/__tests__/storage-endpoint-override.test.ts asserts the
 * option is INERT when unset, which is exactly why proving it ACTIVE here is
 * worth a script). Refuses to run against anything but the QA bucket.
 *
 *   . scripts/qa/infra/env.sh && npx tsx scripts/qa/infra/storage-proof.mts
 */
import { buildS3ClientConfig, uploadBuffer, createSignedDownloadUrl, deleteStorageObject } from "@/lib/storage";

if (process.env.S3_BUCKET_NAME !== "ripple-qa") {
  throw new Error(`storage-proof: refusing to run against bucket "${process.env.S3_BUCKET_NAME}" — QA is ripple-qa`);
}

const cfg = buildS3ClientConfig();
console.log(`client config: endpoint=${cfg.endpoint} forcePathStyle=${cfg.forcePathStyle} region=${cfg.region}`);
if (!cfg.endpoint || cfg.forcePathStyle !== true) {
  throw new Error("storage-proof: the endpoint override is NOT active — this would have signed against real AWS");
}

const key = `qa-proof/${Date.now()}.txt`;
const body = Buffer.from(`ripple qa storage proof ${new Date().toISOString()}\n`);
await uploadBuffer(key, body, "text/plain");
console.log(`uploaded ${key} (${body.length} bytes) via lib/storage.uploadBuffer`);

const url = await createSignedDownloadUrl(key, 60);
const host = new URL(url).host;
console.log(`presigned GET host: ${host}`);
if (!/^(localhost|127\.0\.0\.1):9000$/.test(host)) {
  throw new Error(`storage-proof: presigned URL points at ${host}, NOT the QA MinIO`);
}

const res = await fetch(url);
const text = await res.text();
console.log(`presigned GET -> ${res.status}, body matches: ${text === body.toString()}`);
if (res.status !== 200 || text !== body.toString()) throw new Error("storage-proof: presigned GET did not return the object");

await deleteStorageObject(key);
console.log("deleted the proof object — storage rail PROVEN against MinIO");
