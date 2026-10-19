/** New posting choices only. Saved targets and native Facebook remain intact.
 * Snapchat posts only through Boosted posting (Swello), so it is offered on the
 * Boosted rail and never on the normal one (or where no rail is known). */
export function selectablePlatform(platform: string, rail?: string | null): boolean {
  if (platform.toUpperCase() === "SNAPCHAT") return rail === "BOOSTED";
  return !(rail === "BOOSTED" && platform === "FACEBOOK");
}
