import { createClient } from "@/lib/supabase/server";
import { StaffProfilesClient } from "@/components/StaffProfilesClient";
import type { Chamber, Employee } from "@/lib/types";

export default async function StaffPage() {
  const supabase = await createClient();

  const [{ data: chambers }, { data: employees }] = await Promise.all([
    supabase.from("chambers").select("*").order("name"),
    supabase.from("employees").select("*").order("username"),
  ]);

  return (
    <StaffProfilesClient
      initialChambers={(chambers ?? []) as Chamber[]}
      initialEmployees={(employees ?? []) as Employee[]}
    />
  );
}
