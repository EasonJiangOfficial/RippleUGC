/**
 * One-off: settle a stuck Sapient scan by id (re-fetch from the API + derive +
 * persist). Usage: tsx scripts/sapient-settle-stuck.ts <scanId> [<scanId> ...]
 * Needs SAPIENT_API_KEY + DATABASE_URL in env.
 */
import { settleScanById } from "@/lib/sapient/settle";

async function main(): Promise<void> {
  const ids = process.argv.slice(2);
  if (ids.length === 0) {
    console.error("pass one or more scanIds");
    process.exit(1);
  }
  for (const id of ids) {
    try {
      const status = await settleScanById(id);
      console.log(`${id} → ${status}`);
    } catch (e) {
      console.error(`${id} → ERROR`, e instanceof Error ? e.message : e);
    }
  }
}

void main().then(() => process.exit(0));
