import { Suspense } from "react";
import { getSupabaseEnv } from "@/lib/supabase/env";
import { LoginForm } from "@/components/LoginForm";

export default function LoginPage() {
  const { isConfigured } = getSupabaseEnv();

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 px-4 py-12">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-slate-900 text-base font-bold text-white">
            BP
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900">Warehouse Break Planner</h1>
            <p className="text-xs text-slate-500">Area Manager sign-in · Night shift</p>
          </div>
        </div>

        <Suspense fallback={<div className="h-48 animate-pulse rounded-lg bg-slate-100" />}>
          <LoginForm isConfigured={isConfigured} />
        </Suspense>

        <p className="mt-6 text-center text-xs text-slate-500">
          Fictional data only during testing (e.g. TEST001). Manager accounts are provisioned by an
          administrator — public sign-up is disabled.
        </p>
      </div>
    </div>
  );
}
