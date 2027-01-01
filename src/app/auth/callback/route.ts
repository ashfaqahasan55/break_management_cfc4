import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { getSupabaseEnv } from "@/lib/supabase/env";

/**
 * Handles Supabase Auth email links for:
 *  - PKCE flow (`?code=...&next=/set-password`)
 *  - OTP / token hash flow (`?token_hash=...&type=invite|recovery&next=/set-password`)
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type");
  const nextParam = searchParams.get("next");

  const defaultNext = type === "invite" || type === "recovery" ? "/set-password" : "/live";
  const safeNext = nextParam && nextParam.startsWith("/") && !nextParam.startsWith("//")
    ? nextParam
    : defaultNext;

  const { url, anonKey, isConfigured } = getSupabaseEnv();
  if (!isConfigured) {
    return NextResponse.redirect(`${origin}/login`);
  }

  let response = NextResponse.redirect(`${origin}${safeNext}`);

  const markResetAllowed = () => {
    if (safeNext.startsWith("/set-password")) {
      response.cookies.set("bp_pw_reset_ok", "1", {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/set-password",
        maxAge: 60 * 15, // 15 minutes to complete password setup
      });
    }
  };

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet: { name: string; value: string; options?: Record<string, unknown> }[]) {
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options)
        );
      },
    },
  });

  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      markResetAllowed();
      return response;
    }
  } else if (tokenHash && type) {
    const allowedTypes = ["invite", "recovery", "email", "signup", "magiclink"] as const;
    type OtpType = (typeof allowedTypes)[number];
    if ((allowedTypes as readonly string[]).includes(type)) {
      const { error } = await supabase.auth.verifyOtp({
        type: type as OtpType,
        token_hash: tokenHash,
      });
      if (!error) {
        markResetAllowed();
        return response;
      }
    }
  } else {
    // No query tokens — Supabase may have sent tokens in the URL hash fragment
    // (#access_token=...). Forward to /set-password so the client can read them.
    return NextResponse.redirect(`${origin}/set-password`);
  }

  const errorUrl = new URL("/login", origin);
  errorUrl.searchParams.set("error", "link_expired");
  return NextResponse.redirect(errorUrl);
}
