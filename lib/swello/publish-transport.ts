/** Null is the pre-cutover routing contract. Unknown non-null values fail closed. */
export function isLegacyPublishTransport(post: { publishTransport: string | null }): boolean {
  return post.publishTransport === null;
}

export function assertLegacyPublishTransport(post: { publishTransport: string | null }): void {
  if (!isLegacyPublishTransport(post)) throw new Error("Post belongs to a non-legacy publishing transport.");
}
