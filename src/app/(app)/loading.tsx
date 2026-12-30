export default function AppLoading() {
  return (
    <div className="space-y-5 animate-pulse" aria-busy="true" aria-label="Loading page">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-2">
          <div className="h-7 w-44 rounded-lg bg-slate-200/80" />
          <div className="h-4 w-72 max-w-full rounded bg-slate-200/70" />
        </div>
        <div className="flex gap-2">
          <div className="h-9 w-28 rounded-lg bg-slate-200/80" />
          <div className="h-9 w-28 rounded-lg bg-slate-200/80" />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="h-[70px] rounded-xl border border-slate-200/70 bg-white p-3">
            <div className="h-3 w-14 rounded bg-slate-200/80" />
            <div className="mt-2 h-6 w-10 rounded bg-slate-200/70" />
          </div>
        ))}
      </div>

      <div className="h-96 rounded-2xl border border-slate-200/70 bg-white p-4">
        <div className="h-10 w-full rounded-lg bg-slate-100" />
        <div className="mt-4 space-y-2.5">
          {Array.from({ length: 7 }).map((_, i) => (
            <div key={i} className="h-9 w-full rounded-lg bg-slate-100/80" />
          ))}
        </div>
      </div>
    </div>
  );
}
