/** New posting choices only. Saved targets and native Facebook remain intact. */
export function selectablePlatform(platform: string, rail?: string | null): boolean {
  return !(rail === "BOOSTED" && platform === "FACEBOOK");
}
