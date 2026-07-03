"use client";

/**
 * Community leader — editor management page. Invite editor staff + assign
 * community creators. Renders inside the /community layout guard; the
 * assignment API (shared /api/brand/team/editor-assignments) enforces
 * owner-only + org scoping server-side (requireBrandOwner resolves the
 * community org).
 */
import { EditorManager } from "@/components/editor/EditorManager";

export default function CommunityEditorsPage() {
  return <EditorManager inviteEndpoint="/api/community/team" />;
}
