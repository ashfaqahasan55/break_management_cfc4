import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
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

  const supabase = await createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();

  const user = session?.user;
  if (!user) {
    redirect("/login");
  }

  const { data: manager } = await supabase
    .from("managers")
    .select("display_name")
    .eq("auth_user_id", user.id)
    .maybeSingle();

  const managerName = manager?.display_name ?? user.email ?? "Manager";

  return <AppShell managerName={managerName}>{children}</AppShell>;
}
