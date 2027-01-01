import { cookies } from "next/headers";
import { SetPasswordForm } from "@/components/SetPasswordForm";

export default async function SetPasswordPage() {
  const cookieStore = await cookies();
  const hasResetTokenCookie = cookieStore.get("bp_pw_reset_ok")?.value === "1";

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 px-4 py-10">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-7 shadow-sm">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 text-sm font-bold text-white">
            BP
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-900">Set your password</h1>
            <p className="text-xs text-slate-500">Warehouse Break Planner</p>
          </div>
        </div>
        <SetPasswordForm hasResetTokenCookie={hasResetTokenCookie} />
      </div>
    </main>
  );
}
