export interface ChamberTheme {
  isChill: boolean;
  isAmbient: boolean;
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
}

const CHILL_THEME: ChamberTheme = {
  isChill: true,
  isAmbient: false,
  activeButton:
    "border-sky-700 bg-sky-600 text-white shadow-sm shadow-sky-600/20 hover:bg-sky-700",
  inactiveButton:
    "border-sky-200 bg-white text-sky-900 hover:border-sky-300 hover:bg-sky-50/70",
  accentPanel: "border-sky-200 bg-gradient-to-r from-sky-50 to-white",
  badge: "bg-sky-100 text-sky-800 border border-sky-200",
  stationText: "text-sky-700",
  scannerBorder: "border-sky-600 focus:ring-sky-500/20",
};

const AMBIENT_THEME: ChamberTheme = {
  isChill: false,
  isAmbient: true,
  activeButton:
    "border-orange-600 bg-orange-500 text-white shadow-sm shadow-orange-500/20 hover:bg-orange-600",
  inactiveButton:
    "border-orange-200 bg-white text-orange-900 hover:border-orange-300 hover:bg-orange-50/70",
  accentPanel: "border-orange-200 bg-gradient-to-r from-orange-50 to-white",
  badge: "bg-orange-100 text-orange-800 border border-orange-200",
  stationText: "text-orange-700",
  scannerBorder: "border-orange-500 focus:ring-orange-500/20",
};

const DEFAULT_THEME: ChamberTheme = {
  isChill: false,
  isAmbient: false,
  activeButton: "border-slate-900 bg-slate-900 text-white shadow-sm",
  inactiveButton: "border-slate-200 bg-white text-slate-800 hover:bg-slate-50",
  accentPanel: "border-slate-200 bg-white",
  badge: "bg-slate-100 text-slate-700 border border-slate-200",
  stationText: "text-slate-700",
  scannerBorder: "border-slate-900 focus:ring-slate-900/15",
};

export function getChamberTheme(chamberName: string | null | undefined): ChamberTheme {
  const lower = chamberName?.trim().toLowerCase() ?? "";
  if (lower.includes("chill") || lower.startsWith("cz")) return CHILL_THEME;
  if (lower.includes("ambient") || lower.startsWith("az")) return AMBIENT_THEME;
  return DEFAULT_THEME;
}
