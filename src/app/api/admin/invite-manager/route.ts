import { NextResponse, type NextRequest } from "next/server";
import { createClient as createSupabaseAdmin } from "@supabase/supabase-js";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { getSupabaseEnv } from "@/lib/supabase/env";

const inviteSchema = z.object({
  email: z.string().trim().email("Enter a valid email address."),
  displayName: z.string().trim().min(1, "Display name is required.").max(120),
  chamberPermissions: z
    .array(
      z.object({
        chamber_id: z.string().uuid(),
        permission: z.enum([
          "view_shift",
          "manage_shift",
          "manage_requirements",
          "manage_settings",
          "view_reports",
        ]),
      })
    )
    .min(1, "Select at least one chamber permission."),
});

export async function POST(request: NextRequest) {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Not authenticated." }, { status: 401 });
  }

  const { data: canManageSettings, error: permError } = await supabase.rpc(
    "has_any_chamber_permission",
    { p_permission: "manage_settings" }
  );

  if (permError || !canManageSettings) {
    return NextResponse.json(
      { error: "Requires manage_settings permission." },
      { status: 403 }
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = inviteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request." },
      { status: 400 }
    );
  }

  const { email, displayName, chamberPermissions } = parsed.data;
  const { url } = getSupabaseEnv();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";

  if (!serviceRoleKey) {
    return NextResponse.json(
      {
        error:
          "SUPABASE_SERVICE_ROLE_KEY is not configured on the server yet. Add it to your hosting env vars (or .env.local) to send invite emails directly from Settings, or invite the user in Supabase Dashboard -> Authentication -> Users and click 'Link existing only'.",
      },
      { status: 503 }
    );
  }

  const adminClient = createSupabaseAdmin(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const redirectTo = `${request.nextUrl.origin}/auth/callback?next=/set-password`;
  const { error: inviteError } = await adminClient.auth.admin.inviteUserByEmail(email, {
    redirectTo,
    data: { display_name: displayName },
  });

  let alreadyExisted = false;
  if (inviteError) {
    const msg = inviteError.message.toLowerCase();
    if (msg.includes("already") && (msg.includes("registered") || msg.includes("exists"))) {
      alreadyExisted = true;
    } else {
      return NextResponse.json({ error: inviteError.message }, { status: 400 });
    }
  }

  // Link the manager using the caller's authenticated client so the audit log
  // records the real manager_id who sent the invite.
  const { data: managerId, error: linkError } = await supabase.rpc("upsert_manager_by_email", {
    p_email: email,
    p_display_name: displayName,
    p_chamber_permissions: chamberPermissions,
  });

  if (linkError) {
    return NextResponse.json({ error: linkError.message }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    managerId,
    alreadyExisted,
    message: alreadyExisted
      ? `${displayName} (${email}) already had an Auth account, so they were linked with the selected permissions. They can use "Forgot password?" on /login if needed.`
      : `Invite email sent to ${email}. They'll click the link to choose their own password and join with the selected permissions.`,
  });
}
