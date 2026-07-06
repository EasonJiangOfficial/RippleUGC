import { EditorManager } from "@/components/editor/EditorManager";

export default function HeadEditorAssignmentsPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-themed">Student assignments</h1>
        <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
          Assign creators to editors on your team.
        </p>
      </div>
      <EditorManager
        assignEndpoint="/api/editor/assignments"
        hideInvite
        hidePreferences
      />
    </div>
  );
}
