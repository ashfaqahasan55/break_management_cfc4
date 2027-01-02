export type ShiftState = "draft" | "live" | "closed";

export type BuiltinShiftTypeKey = "6pm" | "8pm" | "10pm" | "infill";

export interface ShiftTypeConfig {
  key: string;
  label: string;
  start_time: string;
  break_count: number;
  break_minutes: number;
  break_time?: string;
  end_time?: string;
  default_arrived?: boolean;
  counts_in_balance: boolean;
  preferred_positions?: number[];
  allowed_second_positions?: number[];
}

export interface Chamber {
  id: string;
  name: string;
  created_at: string;
}

export interface Manager {
  id: string;
  auth_user_id: string;
  display_name: string;
  active: boolean;
  created_at: string;
}

export interface ManagerPermission {
  id: string;
  manager_id: string;
  permission: string;
  chamber_id: string;
  created_at: string;
}

export interface Employee {
  id: string;
  username: string;
  display_name: string | null;
  home_chamber_id: string;
  active: boolean;
  created_at: string;
}

export interface ShiftSettingsSnapshot {
  shift_types?: ShiftTypeConfig[];
  first_break_slots?: string[];
  second_break_slots?: string[];
  max_slot_diff?: number;
  friend_group_max_size?: number;
  late_grace_minutes?: number;
  snooze_minutes?: number;
  burden_weights?: Record<string, number>;
  retention?: {
    break_history_days: number;
    hourly_counts_days: number;
    action_log_days: number;
  };
  [key: string]: unknown;
}

export interface Shift {
  id: string;
  shift_date: string;
  state: ShiftState;
  settings: ShiftSettingsSnapshot;
  created_at: string;
}

export interface ShiftMember {
  id: string;
  shift_id: string;
  employee_id: string;
  chamber_id: string;
  station: string | null;
  new_station?: string | null;
  shift_type: string;
  arrived_at: string | null;
  gone_at: string | null;
  expected_end_at?: string | null;
  version: number;
  created_at: string;
}

export interface ShiftMemberWithEmployee extends ShiftMember {
  employee: Employee;
}

export interface Station {
  id: string;
  chamber_id: string;
  station_code: string;
  base_code: string;
  aisle: string;
  station_number: number;
  side: "left" | "right" | null;
  is_platform: boolean;
  status: string;
  note: string | null;
  scanner_type: string | null;
  layout_column?: "left" | "right" | null;
  layout_order?: number | null;
  updated_at: string;
  updated_by: string | null;
}

export interface ChamberFloorConfig {
  /** 'desc' = higher numbers at the top (default bird's-eye view), 'asc' = lower numbers at the top */
  order_direction: "desc" | "asc";
  /** If true, Odds are placed on the left and Evens on the right */
  swap_columns: boolean;
  /** Optional explicit aisle ordering left-to-right, e.g. ['02', '01'] */
  aisle_order?: string[];
  /** Optional per-aisle column swap overrides, e.g. { '02': true } */
  aisle_swap_columns?: Record<string, boolean>;
}

export type ScanOutcome = "success" | "duplicate" | "unknown" | "invalid";
