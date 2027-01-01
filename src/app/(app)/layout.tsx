import { redirect } from "next/navigation";
import { createClient, getCachedUser } from "@/lib/supabase/server";
import { getSupabaseEnv } from "@/lib/supabase/env";
import { AppShell } from "@/components/AppShell";

export default async function AuthenticatedAppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { isConfigured } = getSupabaseEnv();
  if (!isConfigured) {
    redirect("/login");
  }

  const [supabase, user] = await Promise.all([createClient(), getCachedUser()]);

  if (!user) {
    redirect("/login");
  }

  const [{ data: manager }, { data: canManageSettings }] = await Promise.all([
    supabase
      .from("managers")
      .select("display_name")
      .eq("auth_user_id", user.id)
      .maybeSingle(),
    supabase.rpc("has_any_chamber_permission", { p_permission: "manage_settings" }),
  ]);

  const managerName = manager?.display_name ?? user.email ?? "Manager";
  const managerEmail = user.email ?? "";

  return (
    <AppShell
      managerName={managerName}
      managerEmail={managerEmail}
      canManageSettings={Boolean(canManageSettings)}
    >
      {children}
    </AppShell>
  );
}
