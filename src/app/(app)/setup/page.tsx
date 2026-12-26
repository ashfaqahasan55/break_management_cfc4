import { createClient } from "@/lib/supabase/server";
import { getDefaultShiftDate } from "@/lib/london-time";
import { ShiftSetupClient } from "@/components/ShiftSetupClient";
import type { Chamber, Employee } from "@/lib/types";

export default async function ShiftSetupPage() {
  const supabase = await createClient();
  const initialShiftDate = getDefaultShiftDate();

  const [
    {
      data: { session },
    },
    { data: chambers, error: chambersError },
    { data: employees, error: employeesError },
  ] = await Promise.all([
    supabase.auth.getSession(),
    supabase.from("chambers").select("*").order("name"),
    supabase.from("employees").select("*").order("username"),
  ]);

  const user = session?.user ?? null;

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
