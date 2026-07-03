"use client";

/**
 * Brand leader — editor management page. Invite editor staff + assign brand
 * creators. Renders inside the /brand layout guard; the assignment API
 * (shared /api/brand/team/editor-assignments) enforces owner-only + org
 * scoping server-side (requireBrandOwner).
 */
import { EditorManager } from "@/components/editor/EditorManager";

export default function BrandEditorsPage() {
  return <EditorManager inviteEndpoint="/api/brand/team" />;
}
