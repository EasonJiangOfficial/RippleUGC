/**
 * `/posts/[id]?attach=video` (the MCP get_upload_link tool): decide whether
 * this render should open the replace-video picker, and the query left after
 * the param is removed. Keyed by post id so a client-side move to another
 * post's link is handled, and a re-render of the same post never reopens it.
 */
export function takeAttachParam(
  search: string,
  loadedPostId: string | undefined,
  routeId: string,
  handledFor: string | null,
): { handle: false } | { handle: true; rest: string } {
  // The loaded post can still be the previous one while the new one loads.
  if (!loadedPostId || loadedPostId !== routeId || handledFor === routeId) return { handle: false };
  const params = new URLSearchParams(search);
  if (params.get("attach") !== "video") return { handle: false };
  params.delete("attach");
  return { handle: true, rest: params.toString() };
}
