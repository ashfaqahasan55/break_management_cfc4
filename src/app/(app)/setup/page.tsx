import { createClient, getCachedUser } from "@/lib/supabase/server";
import { getDefaultShiftDate } from "@/lib/london-time";
import { ShiftSetupClient } from "@/components/ShiftSetupClient";
import type { Chamber, Employee } from "@/lib/types";

export default async function ShiftSetupPage() {
  const supabase = await createClient();
  const initialShiftDate = getDefaultShiftDate();

  const [
    user,
    { data: chambers, error: chambersError },
    { data: employees, error: employeesError },
  ] = await Promise.all([
    getCachedUser(),
    supabase.from("chambers").select("*").order("name"),
    supabase.from("employees").select("*").order("username"),
  ]);

  const initialError = chambersError?.message ?? employeesError?.message ?? null;

  return (
    <ShiftSetupClient
      initialChambers={(chambers ?? []) as Chamber[]}
      initialShiftDate={initialShiftDate}
      initialEmployees={(employees ?? []) as Employee[]}
      currentUserId={user?.id ?? null}
      initialError={initialError}
    />
  );
}
