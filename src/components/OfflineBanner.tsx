"use client";

import { useEffect, useState } from "react";
import { WifiOff } from "lucide-react";

export function OfflineBanner() {
  const [isOffline, setIsOffline] = useState(false);

  useEffect(() => {
    setIsOffline(!navigator.onLine);
    const onOffline = () => setIsOffline(true);
    const onOnline = () => setIsOffline(false);
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  if (!isOffline) return null;

  return (
    <div
      role="alert"
      className="no-print flex items-center justify-center gap-2 bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm"
    >
      <WifiOff className="h-4 w-4 shrink-0" />
      <span>You are offline. Changes will not be saved until connection returns.</span>
    </div>
  );
}
