import { EditorQueueView } from "@/components/editor/EditorQueueView";
import { EditorEditRequests } from "@/components/editor/EditorEditRequests";

/**
 * Two boards, one page. `EditorEditRequests` is the creator-sent editing loop
 * (`EditRequest`); `EditorQueueView` is the existing org pool queue
 * (`EditTask`). The edit requests come FIRST because they are the ones a
 * creator is personally waiting on, and the component renders nothing at all
 * when there are none.
 */
export default function EditorQueuePage() {
  return (
    <div className="space-y-6">
      <EditorEditRequests />
      <EditorQueueView />
    </div>
  );
}
