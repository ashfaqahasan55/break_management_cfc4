import { Suspense } from "react";
import { createClient } from "@/lib/supabase/server";
import { StaffProfilesClient } from "@/components/StaffProfilesClient";
import { StaffSkeleton } from "@/components/PageSkeletons";
import type { Chamber, Employee } from "@/lib/types";

async function StaffContent() {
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

export default function StaffPage() {
  return (
    <Suspense fallback={<StaffSkeleton />}>
      <StaffContent />
    </Suspense>
  );
}
