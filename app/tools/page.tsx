import { Suspense } from "react";
import { CreatorToolsHub } from "@/components/creator/CreatorToolsHub";
import { Spinner } from "@/components/ui/Spinner";

export default function ToolsPage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-[40vh] items-center justify-center">
          <Spinner size="lg" />
        </div>
      }
    >
      <CreatorToolsHub />
    </Suspense>
  );
}
