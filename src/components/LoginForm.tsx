"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertCircle, CheckCircle2, Loader2, LogIn, Mail } from "lucide-react";
import { createClient } from "@/lib/supabase/client";

export function LoginForm({ isConfigured }: { isConfigured: boolean }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextPath = searchParams.get("next") || "/setup";
  const linkExpired = searchParams.get("error") === "link_expired";

  const [mode, setMode] = useState<"signin" | "forgot">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(
    linkExpired ? "Your invite or reset link has expired. Request a new one below." : null
  );
  const [resetSent, setResetSent] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!isConfigured) {
      setError("Supabase credentials are not configured yet. Add .env.local first.");
      return;
    }

    setError(null);
    setSubmitting(true);

    try {
      const supabase = createClient();

      if (mode === "forgot") {
        const redirectTo = `${window.location.origin}/auth/callback?next=/set-password`;
        const { error: resetError } = await supabase.auth.resetPasswordForEmail(email.trim(), {
          redirectTo,
        });
        if (resetError) {
          setError(resetError.message);
        } else {
          setResetSent(true);
        }
        setSubmitting(false);
        return;
      }

      const { error: authError } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (authError) {
        setError(authError.message);
        setSubmitting(false);
        return;
      }

      router.replace(nextPath.startsWith("/") ? nextPath : "/setup");
    } catch {
      setError("Unable to reach authentication server. Check your connection.");
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {!isConfigured && (
        <div
          role="alert"
          className="rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-sm text-amber-900"
        >
          <div className="font-semibold">Supabase not configured yet</div>
          <p className="mt-1 text-xs leading-relaxed text-amber-800">
            Copy <code className="rounded bg-amber-100 px-1 py-0.5">.env.example</code> to{" "}
            <code className="rounded bg-amber-100 px-1 py-0.5">.env.local</code>, add your project
            URL and anon key, then run the SQL migrations in{" "}
            <code className="rounded bg-amber-100 px-1 py-0.5">supabase/migrations/</code>.
          </p>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {mode === "forgot" && resetSent && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            If an account exists for <strong>{email.trim()}</strong>, we&apos;ve sent a password
            reset link. Check your inbox and spam folder.
          </span>
        </div>
      )}

      <div>
        <label htmlFor="email" className="mb-1.5 block text-sm font-medium text-slate-700">
          Manager email
        </label>
        <input
          id="email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="manager@example.com"
          className="w-full min-h-[46px] rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
        />
      </div>

      {mode === "signin" && (
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <label htmlFor="password" className="block text-sm font-medium text-slate-700">
              Password
            </label>
            <button
              type="button"
              onClick={() => {
                setMode("forgot");
                setError(null);
                setResetSent(false);
              }}
              className="text-xs font-medium text-slate-600 hover:text-slate-900 hover:underline"
            >
              Forgot password?
            </button>
          </div>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
            className="w-full min-h-[46px] rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
          />
        </div>
      )}

      <button
        type="submit"
        disabled={submitting || !isConfigured}
        className="inline-flex w-full min-h-[48px] items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {submitting ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : mode === "forgot" ? (
          <Mail className="h-4 w-4" />
        ) : (
          <LogIn className="h-4 w-4" />
        )}
        <span>
          {submitting
            ? mode === "forgot"
              ? "Sending link…"
              : "Signing in…"
            : mode === "forgot"
              ? "Send reset link"
              : "Sign in"}
        </span>
      </button>

      {mode === "forgot" && (
        <button
          type="button"
          onClick={() => {
            setMode("signin");
            setError(null);
            setResetSent(false);
          }}
          className="w-full text-center text-xs font-medium text-slate-600 hover:text-slate-900 hover:underline"
        >
          Back to sign in
        </button>
      )}
    </form>
  );
}
