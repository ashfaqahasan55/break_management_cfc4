"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertCircle, CheckCircle2, KeyRound, Loader2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";

export function SetPasswordForm({
  hasResetTokenCookie = false,
}: {
  hasResetTokenCookie?: boolean;
}) {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);

  const [checking, setChecking] = useState(true);
  const [hasSession, setHasSession] = useState(false);
  const [userEmail, setUserEmail] = useState<string | null>(null);

  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;

    async function init() {
      let verifiedFreshHash = false;

      // Handle implicit/hash invite or recovery links (#access_token=...&refresh_token=...)
      if (typeof window !== "undefined" && window.location.hash) {
        const hashParams = new URLSearchParams(window.location.hash.slice(1));
        const accessToken = hashParams.get("access_token");
        const refreshToken = hashParams.get("refresh_token");
        const hashType = hashParams.get("type");
        const isResetType = !hashType || hashType === "invite" || hashType === "recovery";

        // Clear tokens from address bar immediately after reading.
        window.history.replaceState(null, "", window.location.pathname + window.location.search);

        if (accessToken && refreshToken && isResetType) {
          const { error: sessionError } = await supabase.auth.setSession({
            access_token: accessToken,
            refresh_token: refreshToken,
          });
          if (sessionError) {
            if (active) setError(sessionError.message);
          } else {
            verifiedFreshHash = true;
          }
        }
      }

      // Only allow password setup from a freshly verified invite/recovery link —
      // never just because an old browser session cookie is still signed in.
      if (!hasResetTokenCookie && !verifiedFreshHash) {
        if (!active) return;
        setHasSession(false);
        setChecking(false);
        return;
      }

      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!active) return;
      setHasSession(Boolean(user));
      setUserEmail(user?.email ?? null);
      setChecking(false);
    }

    init();
    return () => {
      active = false;
    };
  }, [supabase, hasResetTokenCookie]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (password.length < 8) {
      setError("Password must be at least 8 characters long.");
      return;
    }

    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setSubmitting(true);
    try {
      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (updateError) {
        setError(updateError.message);
        setSubmitting(false);
        return;
      }

      // Immediately consume the one-time reset allowance and revoke any other sessions.
      await Promise.all([
        fetch("/api/auth/clear-reset-cookie", { method: "POST" }).catch(() => {}),
        supabase.auth.signOut({ scope: "others" }).catch(() => {}),
      ]);

      setDone(true);
      setTimeout(() => {
        router.replace("/live");
      }, 900);
    } catch {
      setError("Unable to save password right now. Please try again.");
      setSubmitting(false);
    }
  }

  if (checking) {
    return (
      <div className="flex items-center justify-center gap-2 py-8 text-sm text-slate-600">
        <Loader2 className="h-4 w-4 animate-spin" />
        <span>Verifying invite link…</span>
      </div>
    );
  }

  if (!hasSession) {
    return (
      <div className="space-y-4">
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-sm text-amber-900"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <div className="font-semibold">This link has expired or has already been used</div>
            <p className="mt-1 text-xs leading-relaxed text-amber-800">
              Ask your manager to resend the invite email, or use &ldquo;Forgot password?&rdquo; on
              the sign-in page to request a fresh link.
            </p>
          </div>
        </div>
        <Link
          href="/login"
          className="inline-flex w-full min-h-[46px] items-center justify-center rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white transition hover:bg-slate-800"
        >
          Go to sign in
        </Link>
      </div>
    );
  }

  if (done) {
    return (
      <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
        <div>
          <div className="font-semibold">Password saved</div>
          <p className="mt-1 text-xs text-emerald-800">Taking you to the Live Board…</p>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {userEmail && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
          Setting password for <strong className="text-slate-900">{userEmail}</strong>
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

      <div>
        <label htmlFor="new-password" className="mb-1.5 block text-sm font-medium text-slate-700">
          New password
        </label>
        <input
          id="new-password"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="At least 8 characters"
          className="w-full min-h-[46px] rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
        />
      </div>

      <div>
        <label htmlFor="confirm-password" className="mb-1.5 block text-sm font-medium text-slate-700">
          Confirm password
        </label>
        <input
          id="confirm-password"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          placeholder="Re-enter your password"
          className="w-full min-h-[46px] rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
        />
      </div>

      <button
        type="submit"
        disabled={submitting}
        className="inline-flex w-full min-h-[48px] items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
        <span>{submitting ? "Saving…" : "Save password & continue"}</span>
      </button>
    </form>
  );
}
