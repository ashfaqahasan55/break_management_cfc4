import { NextResponse } from "next/server";

/**
 * Clears the one-time cookie that allows /set-password after an invite or
 * password-recovery callback has been verified.
 */
export async function POST() {
  const response = NextResponse.json({ ok: true });
  response.cookies.set("bp_pw_reset_ok", "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/set-password",
    maxAge: 0,
  });
  return response;
}
