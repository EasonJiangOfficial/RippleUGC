import { EditorOrgsView } from "@/components/editor/EditorOrgsView";

/**
 * /editor/orgs — browse orgs open to editor applications and apply directly.
 * The editor-initiated mirror of the org-initiated TeamInvite shareable
 * link. Access is the /editor route-group guard in app/editor/layout.tsx (an
 * EDITOR/HEAD_EDITOR team seat); see lib/editor/org-applications.ts for the
 * authorization seam the underlying routes reuse.
 */
export default function EditorOrgsPage() {
  return <EditorOrgsView />;
}
