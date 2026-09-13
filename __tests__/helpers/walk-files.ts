import { readdirSync } from "node:fs";
import { join } from "node:path";

/** Test-only local scan; does not spawn an unguarded shell or follow symlinks. */
export function walkFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = join(directory, entry.name);
    return entry.isDirectory() ? walkFiles(file) : entry.isFile() ? [file] : [];
  });
}
