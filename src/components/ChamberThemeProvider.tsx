"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { getChamberTheme, type ChamberTheme } from "@/lib/chamber-theme";

interface ChamberThemeContextValue {
  chamberName: string | null;
  theme: ChamberTheme;
  setActiveChamber: (ownerId: string, name: string | null) => void;
  clearActiveChamber: (ownerId: string) => void;
}

const ChamberThemeContext = createContext<ChamberThemeContextValue | null>(null);

export function ChamberThemeProvider({ children }: { children: React.ReactNode }) {
  const [chamberName, setChamberName] = useState<string | null>(null);
  const ownerRef = useRef<string | null>(null);

  const setActiveChamber = useCallback((ownerId: string, name: string | null) => {
    ownerRef.current = ownerId;
    setChamberName(name?.trim() || null);
  }, []);

  const clearActiveChamber = useCallback((ownerId: string) => {
    if (ownerRef.current === ownerId) {
      ownerRef.current = null;
      setChamberName(null);
    }
  }, []);

  const theme = useMemo(() => getChamberTheme(chamberName), [chamberName]);

  const value = useMemo(
    () => ({ chamberName, theme, setActiveChamber, clearActiveChamber }),
    [chamberName, theme, setActiveChamber, clearActiveChamber]
  );

  return (
    <ChamberThemeContext.Provider value={value}>{children}</ChamberThemeContext.Provider>
  );
}

export function useActiveChamber() {
  const ctx = useContext(ChamberThemeContext);
  if (!ctx) {
    return {
      chamberName: null as string | null,
      theme: getChamberTheme(null),
    };
  }
  return { chamberName: ctx.chamberName, theme: ctx.theme };
}

let nextOwnerId = 0;

/**
 * Syncs the current page's selected chamber into the app shell theme so the
 * header, indicator badge, and page backdrop unmistakably reflect Chill vs Ambient.
 */
export function useSyncChamberTheme(chamberName: string | null | undefined) {
  const ctx = useContext(ChamberThemeContext);
  const ownerIdRef = useRef<string | null>(null);
  if (ownerIdRef.current === null) {
    ownerIdRef.current = `chamber-sync-${++nextOwnerId}`;
  }

  useEffect(() => {
    if (!ctx || !ownerIdRef.current) return;
    ctx.setActiveChamber(ownerIdRef.current, chamberName ?? null);
  }, [ctx, chamberName]);

  useEffect(() => {
    if (!ctx || !ownerIdRef.current) return;
    const ownerId = ownerIdRef.current;
    return () => {
      ctx.clearActiveChamber(ownerId);
    };
  }, [ctx]);
}
