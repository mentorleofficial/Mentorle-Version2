// A group (an offering with fixed dates, migration 20261212120000_group_series): its dates, members and the
// mentor's changes. Everything is checked again in the database.
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";

// The group functions were added after the generated types.
const db = supabase as unknown as SupabaseClient;

export const MAX_GROUP_DATES = 10;
export const TZ = "Asia/Kolkata";

export type GroupDate = {
  schedule_id: string;
  idx: number;
  starts_at: string;
  duration_minutes: number;
  status: "scheduled" | "cancelled";
  members: number;
  meeting_url: string | null;
};

export type PreviewDate = { starts_at: string; clash: string | null; in_past: boolean };

export type GroupMember = {
  mentee_id: string;
  name: string;
  avatar_url: string | null;
  upcoming: number;
  total: number;
};

export const groupKey = (offeringId?: string) => ["mentor", "group", offeringId] as const;

export async function fetchGroupDates(offeringId: string): Promise<GroupDate[]> {
  const { data, error } = await db.rpc("group_schedule", { _offering_id: offeringId });
  if (error) throw error;
  return (data ?? []) as GroupDate[];
}

export async function fetchGroupMembers(offeringId: string): Promise<GroupMember[]> {
  const { data, error } = await db
    .from("sessions")
    .select("mentee_id, status, scheduled_at, mentee:users!sessions_mentee_id_fkey(full_name, avatar_url)")
    .eq("offering_id", offeringId)
    .not("schedule_id", "is", null);
  if (error) throw error;
  const now = Date.now();
  const byMentee = new Map<string, GroupMember>();
  for (const row of (data ?? []) as unknown as { mentee_id: string; status: string; scheduled_at: string; mentee: { full_name: string | null; avatar_url: string | null } | null }[]) {
    const m = byMentee.get(row.mentee_id) ?? {
      mentee_id: row.mentee_id,
      name: row.mentee?.full_name || "Mentee",
      avatar_url: row.mentee?.avatar_url ?? null,
      upcoming: 0,
      total: 0,
    };
    if (row.status !== "cancelled") m.total += 1;
    if (row.status === "booked" && Date.parse(row.scheduled_at) > now) m.upcoming += 1;
    byMentee.set(row.mentee_id, m);
  }
  return [...byMentee.values()].filter((m) => m.total > 0).sort((a, b) => a.name.localeCompare(b.name));
}

export async function previewDates(offeringId: string, dates: string[]): Promise<PreviewDate[]> {
  const { data, error } = await db.rpc("preview_group_schedule", { _offering_id: offeringId, _dates: dates });
  if (error) throw error;
  return (data ?? []) as PreviewDate[];
}

// The same check before the group is saved (the Add offering window): against the mentor's own calendar.
export async function previewNewDates(durationMinutes: number, dates: string[]): Promise<PreviewDate[]> {
  const { data, error } = await db.rpc("preview_group_dates", { _duration_minutes: durationMinutes, _dates: dates });
  if (error) throw error;
  return (data ?? []) as PreviewDate[];
}

export async function saveDates(offeringId: string, dates: string[]) {
  const { error } = await db.rpc("set_group_schedule", { _offering_id: offeringId, _dates: dates });
  if (error) throw error;
}

// The group's members get an email for each moved or cancelled date (best effort; the bell already told them).
const emailGroup = (offeringId: string) => db.functions.invoke("send-group-email", { body: { offeringId } }).catch(() => {});

export async function moveDate(offeringId: string, scheduleId: string, startsAt: string) {
  const { error } = await db.rpc("move_group_date", { _schedule_id: scheduleId, _starts_at: startsAt });
  if (error) throw error;
  void emailGroup(offeringId);
}

export async function cancelDate(offeringId: string, scheduleId: string, reason: string) {
  const { error } = await db.rpc("cancel_group_date", { _schedule_id: scheduleId, _reason: reason });
  if (error) throw error;
  void emailGroup(offeringId);
}

export async function cancelRest(offeringId: string, reason: string) {
  const { error } = await db.rpc("cancel_group_rest", { _offering_id: offeringId, _reason: reason });
  if (error) throw error;
  void emailGroup(offeringId);
}

export async function removeMember(offeringId: string, menteeId: string) {
  const { error } = await db.rpc("remove_group_member", { _offering_id: offeringId, _mentee_id: menteeId, _reason: "" });
  if (error) throw error;
}

// "2026-12-21" + "17:00" (India time) → ISO.
export const istToIso = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`).toISOString();

// ISO → "2026-12-21" and "17:00" in India time (for inputs).
export function isoToIst(iso: string) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

export const dateLabel = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { timeZone: TZ, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) + " IST";

// Every matching weekday from the start date until there are `count` dates. Weekdays: 0 = Sunday.
export function buildDates(start: string, time: string, weekdays: number[], count: number): string[] {
  if (!start || !time || !weekdays.length || count < 1) return [];
  const out: string[] = [];
  const day = new Date(`${start}T00:00:00Z`);
  for (let guard = 0; out.length < count && guard < 400; guard++) {
    if (weekdays.includes(day.getUTCDay())) out.push(istToIso(day.toISOString().slice(0, 10), time));
    day.setUTCDate(day.getUTCDate() + 1);
  }
  return out;
}
