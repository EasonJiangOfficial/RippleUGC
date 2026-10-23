import { notFound } from "next/navigation";
import { NoteTranslationHarness } from "./NoteTranslationHarness";
export default function Page() {
  if (process.env.NODE_ENV === "production") notFound();
  return <NoteTranslationHarness />;
}
