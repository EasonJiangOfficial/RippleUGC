export default function Loading() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <div className="relative flex items-center justify-center w-12 h-12">
        <div className="absolute inset-0 rounded-full border-2 border-black/10 dark:border-white/10 border-t-blue-600 dark:border-t-white animate-spin" />
      </div>
    </div>
  );
}
