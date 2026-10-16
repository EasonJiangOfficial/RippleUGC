/**
 * A named editor's delivered cut is a Video row the EDITOR owns. Once the
 * creator accepts it (`videoId === editedVideoId`) it is this post's video,
 * the same exception the accept PATCH makes. Only the delivery routes write
 * `editedVideoId` (the post PATCH accepts null only), so this widens nothing a
 * creator can aim.
 *
 * The creator owns the video, or it is the post's accepted editor cut. */
export function isPostVideoOwner(
  video: { id: string; userId: string },
  post: { editedVideoId: string | null },
  userId: string,
): boolean {
  return video.userId === userId || (post.editedVideoId !== null && video.id === post.editedVideoId);
}
