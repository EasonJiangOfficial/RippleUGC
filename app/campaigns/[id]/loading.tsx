import { RippleLoader } from "@/components/shadcn/ripple-loader";

export default function Loading() {
  return (
    <div className="relative flex min-h-[60vh] items-center justify-center">
      <RippleLoader variant="drop" className="absolute" />
    </div>
  );
}
