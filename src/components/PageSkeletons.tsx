export function LiveBoardSkeleton() {
  return (
    <div className="space-y-4 animate-pulse" aria-busy="true" aria-label="Loading Live Board">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-2">
          <div className="h-7 w-40 rounded-lg bg-slate-200/80" />
          <div className="h-4 w-64 max-w-full rounded bg-slate-200/70" />
        </div>
        <div className="flex gap-2">
          <div className="h-9 w-24 rounded-lg bg-slate-200/80" />
          <div className="h-9 w-24 rounded-lg bg-slate-200/80" />
          <div className="h-9 w-32 rounded-lg bg-slate-200/80" />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="h-[72px] rounded-xl border border-slate-200/70 bg-white p-3">
            <div className="h-3 w-14 rounded bg-slate-200/80" />
            <div className="mt-2 h-6 w-10 rounded bg-slate-200/70" />
          </div>
        ))}
      </div>

      <div className="h-12 rounded-xl border border-slate-200/70 bg-white p-2.5">
        <div className="h-full w-full rounded-lg bg-slate-100" />
      </div>

      <div className="h-96 rounded-2xl border border-slate-200/70 bg-white p-4">
        <div className="h-10 w-full rounded-lg bg-slate-100" />
        <div className="mt-3 space-y-2">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-9 w-full rounded-lg bg-slate-100/80" />
          ))}
        </div>
      </div>
    </div>
  );
}

export function ToiletSkeleton() {
  return (
    <div className="space-y-4 animate-pulse" aria-busy="true" aria-label="Loading Toilet Monitor">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-2">
          <div className="h-7 w-36 rounded-lg bg-slate-200/80" />
          <div className="h-4 w-60 max-w-full rounded bg-slate-200/70" />
        </div>
        <div className="flex gap-2">
          <div className="h-9 w-24 rounded-lg bg-slate-200/80" />
          <div className="h-9 w-24 rounded-lg bg-slate-200/80" />
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-24 rounded-2xl border border-slate-200/70 bg-white p-4">
            <div className="h-3.5 w-20 rounded bg-slate-200/80" />
            <div className="mt-3 h-7 w-12 rounded bg-slate-200/70" />
          </div>
        ))}
      </div>

      <div className="h-80 rounded-2xl border border-slate-200/70 bg-white p-4">
        <div className="space-y-2.5">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-11 w-full rounded-lg bg-slate-100/80" />
          ))}
        </div>
      </div>
    </div>
  );
}

export function SetupSkeleton() {
  return (
    <div className="space-y-5 animate-pulse" aria-busy="true" aria-label="Loading Shift Setup">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-2">
          <div className="h-7 w-40 rounded-lg bg-slate-200/80" />
          <div className="h-4 w-72 max-w-full rounded bg-slate-200/70" />
        </div>
        <div className="flex gap-2">
          <div className="h-9 w-28 rounded-lg bg-slate-200/80" />
          <div className="h-9 w-28 rounded-lg bg-slate-200/80" />
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="h-72 rounded-2xl border border-slate-200/70 bg-white p-4 lg:col-span-1">
          <div className="h-5 w-32 rounded bg-slate-200/80" />
          <div className="mt-4 h-44 w-full rounded-xl bg-slate-100" />
          <div className="mt-3 h-10 w-full rounded-lg bg-slate-200/70" />
        </div>
        <div className="h-96 rounded-2xl border border-slate-200/70 bg-white p-4 lg:col-span-2">
          <div className="h-10 w-full rounded-lg bg-slate-100" />
          <div className="mt-3 space-y-2">
            {Array.from({ length: 7 }).map((_, i) => (
              <div key={i} className="h-9 w-full rounded-lg bg-slate-100/80" />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function PlannerSkeleton() {
  return (
    <div className="space-y-5 animate-pulse" aria-busy="true" aria-label="Loading Break Planner">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-2">
          <div className="h-7 w-44 rounded-lg bg-slate-200/80" />
          <div className="h-4 w-64 max-w-full rounded bg-slate-200/70" />
        </div>
        <div className="flex gap-2">
          <div className="h-9 w-24 rounded-lg bg-slate-200/80" />
          <div className="h-9 w-24 rounded-lg bg-slate-200/80" />
        </div>
      </div>

      <div className="h-11 w-72 max-w-full rounded-xl border border-slate-200/70 bg-white p-1.5" />

      <div className="h-96 rounded-2xl border border-slate-200/70 bg-white p-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-72 rounded-xl bg-slate-100/80 p-3">
              <div className="h-5 w-16 rounded bg-slate-200/80" />
              <div className="mt-3 space-y-2">
                {Array.from({ length: 5 }).map((_, j) => (
                  <div key={j} className="h-8 w-full rounded-lg bg-white" />
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function StaffSkeleton() {
  return (
    <div className="space-y-5 animate-pulse" aria-busy="true" aria-label="Loading Staff">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-2">
          <div className="h-7 w-32 rounded-lg bg-slate-200/80" />
          <div className="h-4 w-64 max-w-full rounded bg-slate-200/70" />
        </div>
        <div className="h-9 w-36 rounded-lg bg-slate-200/80" />
      </div>

      <div className="h-12 rounded-xl border border-slate-200/70 bg-white p-2.5">
        <div className="h-full w-80 max-w-full rounded-lg bg-slate-100" />
      </div>

      <div className="h-96 rounded-2xl border border-slate-200/70 bg-white p-4">
        <div className="h-10 w-full rounded-lg bg-slate-100" />
        <div className="mt-3 space-y-2">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-10 w-full rounded-lg bg-slate-100/80" />
          ))}
        </div>
      </div>
    </div>
  );
}

export function ReportsSkeleton() {
  return (
    <div className="space-y-5 animate-pulse" aria-busy="true" aria-label="Loading Reports">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-2">
          <div className="h-7 w-36 rounded-lg bg-slate-200/80" />
          <div className="h-4 w-64 max-w-full rounded bg-slate-200/70" />
        </div>
        <div className="flex gap-2">
          <div className="h-9 w-28 rounded-lg bg-slate-200/80" />
          <div className="h-9 w-28 rounded-lg bg-slate-200/80" />
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-24 rounded-2xl border border-slate-200/70 bg-white p-4">
            <div className="h-3.5 w-20 rounded bg-slate-200/80" />
            <div className="mt-3 h-7 w-14 rounded bg-slate-200/70" />
          </div>
        ))}
      </div>

      <div className="h-96 rounded-2xl border border-slate-200/70 bg-white p-4">
        <div className="h-10 w-full rounded-lg bg-slate-100" />
        <div className="mt-3 space-y-2">
          {Array.from({ length: 7 }).map((_, i) => (
            <div key={i} className="h-9 w-full rounded-lg bg-slate-100/80" />
          ))}
        </div>
      </div>
    </div>
  );
}

export function SettingsSkeleton() {
  return (
    <div
      className="space-y-6 max-w-4xl animate-pulse"
      aria-busy="true"
      aria-label="Loading Settings"
    >
      <div className="flex items-center gap-3">
        <div className="h-9 w-9 rounded-xl bg-slate-200/80" />
        <div className="space-y-2">
          <div className="h-7 w-32 rounded-lg bg-slate-200/80" />
          <div className="h-4 w-72 max-w-full rounded bg-slate-200/70" />
        </div>
      </div>

      <div className="h-12 w-96 max-w-full rounded-xl border border-slate-200/70 bg-white p-1.5" />

      <div className="space-y-4">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-40 rounded-2xl border border-slate-200/70 bg-white p-5">
            <div className="h-5 w-44 rounded bg-slate-200/80" />
            <div className="mt-3 h-4 w-80 max-w-full rounded bg-slate-100" />
            <div className="mt-4 h-10 w-full rounded-lg bg-slate-100/80" />
          </div>
        ))}
      </div>
    </div>
  );
}
