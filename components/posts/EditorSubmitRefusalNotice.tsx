"use client";
import { PlanRefusalNotice } from "@/components/plan/PlanRefusalNotice";
import { Button } from "@/components/ui/Button";
import type { EditorSubmitRefusal } from "@/lib/editor/submit-refusal";

export function EditorSubmitRefusalNotice({ refusal, onBuyCredits }: {
  refusal: EditorSubmitRefusal; onBuyCredits: () => void;
}) {
  return <PlanRefusalNotice testId="editor-submit-refusal" label="Editing request not confirmed"
    title={refusal.message} action={refusal.action}
    detail={refusal.discarded
      ? "Your notes are kept here. The refused upload was discarded; add your files again after resolving this issue."
      : "Your files and notes are kept here. Retrying checks the same request without creating another charge."}>
    {refusal.buyCredits ? <Button variant="secondary" onClick={onBuyCredits}>Buy credits</Button> : null}
  </PlanRefusalNotice>;
}
