import { notFound } from "next/navigation";

import { CoachStudentControlsStates } from "../coach-student-controls/CoachStudentControlsStates";

/**
 * The coach's deal editor, folded into the coach-student-controls harness
 * (every state lives there: `/review/harness/coach-student-controls`). This
 * route opens the editor for "Spring Push"; `?conflict=1` answers the save
 * with the 409. Gated out of production. Fixture only. No query.
 */
export default async function CreatorDealEditorHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ conflict?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const sp = await searchParams;
  const state = sp.conflict === "1" ? "conflict" : "editor";
  return <CoachStudentControlsStates key={state} state={state} />;
}
