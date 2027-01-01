export interface ChamberTheme {
  isChill: boolean;
  isAmbient: boolean;
  /** Short key for styling hooks */
  key: "chill" | "ambient" | "default";
  /** Solid active button/tab class */
  activeButton: string;
  /** Inactive button class with subtle hover border */
  inactiveButton: string;
  /** Subtle top/left accent card tint */
  accentPanel: string;
  /** Small badge pill */
  badge: string;
  /** Station code pill text color */
  stationText: string;
  /** Bold border for scanner input */
  scannerBorder: string;
  /** App background tint so the whole screen signals the active chamber */
  pageBg: string;
  /** Header surface & border classes */
  headerSurface: string;
  /** Crisp top accent bar strip at the very top of the header */
  headerStrip: string;
  /** Active nav underline color */
  navIndicator: string;
  /** Active nav link pill classes */
  navActive: string;
  /** Active nav icon color */
  navActiveIcon: string;
  /** Inactive nav link classes */
  navInactive: string;
}

const CHILL_THEME: ChamberTheme = {
  isChill: true,
  isAmbient: false,
  key: "chill",
  activeButton:
    "border-sky-700 bg-sky-600 text-white shadow-sm shadow-sky-600/20 hover:bg-sky-700",
  inactiveButton:
    "border-sky-200 bg-white text-sky-900 hover:border-sky-300 hover:bg-sky-50/70",
  accentPanel: "border-sky-200 bg-gradient-to-r from-sky-50 to-white",
  badge: "bg-sky-100 text-sky-900 border border-sky-300/80",
  stationText: "text-sky-700",
  scannerBorder: "border-sky-600 focus:ring-sky-500/20",
  pageBg: "bg-gradient-to-b from-sky-50/90 via-sky-50/40 to-slate-50",
  headerSurface: "border-sky-200/90 bg-sky-50/90 backdrop-blur-sm",
  headerStrip: "bg-sky-600",
  navIndicator: "bg-sky-600",
  navActive: "bg-sky-600/12 text-sky-950 ring-1 ring-inset ring-sky-600/20",
  navActiveIcon: "text-sky-700",
  navInactive: "text-slate-700 hover:bg-sky-600/[0.07] hover:text-sky-950",
};

const AMBIENT_THEME: ChamberTheme = {
  isChill: false,
  isAmbient: true,
  key: "ambient",
  activeButton:
    "border-orange-600 bg-orange-500 text-white shadow-sm shadow-orange-500/20 hover:bg-orange-600",
  inactiveButton:
    "border-orange-200 bg-white text-orange-900 hover:border-orange-300 hover:bg-orange-50/70",
  accentPanel: "border-orange-200 bg-gradient-to-r from-orange-50 to-white",
  badge: "bg-orange-100 text-orange-900 border border-orange-300/80",
  stationText: "text-orange-700",
  scannerBorder: "border-orange-500 focus:ring-orange-500/20",
  pageBg: "bg-gradient-to-b from-orange-50/85 via-orange-50/35 to-slate-50",
  headerSurface: "border-orange-200/90 bg-orange-50/90 backdrop-blur-sm",
  headerStrip: "bg-orange-500",
  navIndicator: "bg-orange-500",
  navActive: "bg-orange-500/12 text-orange-950 ring-1 ring-inset ring-orange-500/25",
  navActiveIcon: "text-orange-700",
  navInactive: "text-slate-700 hover:bg-orange-500/[0.07] hover:text-orange-950",
};

const DEFAULT_THEME: ChamberTheme = {
  isChill: false,
  isAmbient: false,
  key: "default",
  activeButton: "border-slate-900 bg-slate-900 text-white shadow-sm",
  inactiveButton: "border-slate-200 bg-white text-slate-800 hover:bg-slate-50",
  accentPanel: "border-slate-200 bg-white",
  badge: "bg-slate-100 text-slate-700 border border-slate-200",
  stationText: "text-slate-700",
  scannerBorder: "border-slate-900 focus:ring-slate-900/15",
  pageBg: "bg-slate-50",
  headerSurface: "border-slate-200/90 bg-white/95 backdrop-blur-sm",
  headerStrip: "bg-transparent",
  navIndicator: "bg-slate-900",
  navActive: "bg-slate-900/[0.07] text-slate-900 ring-1 ring-inset ring-slate-900/10",
  navActiveIcon: "text-slate-900",
  navInactive: "text-slate-600 hover:bg-slate-900/[0.04] hover:text-slate-900",
};

export function getChamberTheme(chamberName: string | null | undefined): ChamberTheme {
  const lower = chamberName?.trim().toLowerCase() ?? "";
  if (lower.includes("chill") || lower.startsWith("cz")) return CHILL_THEME;
  if (lower.includes("ambient") || lower.startsWith("az")) return AMBIENT_THEME;
  return DEFAULT_THEME;
}
