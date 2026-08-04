import { UserCog } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { EditorManager } from "@/components/editor/EditorManager";

export default function HeadEditorAssignmentsPage() {
  return (
    <div className="space-y-8">
      <PageHeader
        icon={UserCog}
        title="Student assignments"
        description="Assign creators to editors on your team."
      />
      {/* EditorManager's own block heading is an <h2> — this page owns the only
          <h1>. Before unit 5.4 both rendered one, so /editor/assignments, and
          the brand and community team pages that also embed this component, all
          shipped two competing page titles. */}
      <EditorManager
        assignEndpoint="/api/editor/assignments"
        hideInvite
        hidePreferences
      />
    </div>
  );
}
