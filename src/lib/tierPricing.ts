import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";

// Mentor tiers and fixed 1:1 session pricing (migration 20261204120000_mentor_tier_pricing). Mentors don't set
// prices: a paid offering's price comes from the admin grid (tier × length), and the database fills it in.

// Tables added after the generated types (mentor_tiers, tier_session_prices) go through an untyped client.
const db = supabase as unknown as SupabaseClient;

export const SESSION_LENGTHS = [15, 30, 45, 60, 90] as const;
export type SessionLength = (typeof SESSION_LENGTHS)[number];

export type MentorTier = { key: string; name: string; description: string; sort_order: number };
export type TierPrice = { tier: string; duration_minutes: number; price: number; mentor_payout: number };
export type MyPayout = { tier: string; tier_name: string; duration_minutes: number; mentor_payout: number };

// Formula defaults (Master Blueprint §2A); admins can change both in Settings → Payments.
export const DEFAULT_PLATFORM_SHARE = 30;
export const DEFAULT_PG_FEE = 2.36;

// Mentor payout for a length from an hourly payout: M = hourly × minutes ÷ 60.
export const payoutFromHourly = (hourly: number, minutes: number) => Math.round((hourly * minutes) / 60);

// Mentee price from a payout: S = (M + gateway fee) ÷ (1 − platform share), with the gateway fee a % of S, so
// S = M ÷ (1 − share − fee). Rounded up to the next price ending in 99 (₹185 → ₹199, ₹878 → ₹899).
export function suggestPrice(payout: number, platformSharePercent = DEFAULT_PLATFORM_SHARE, pgFeePercent = DEFAULT_PG_FEE) {
  const divisor = 1 - platformSharePercent / 100 - pgFeePercent / 100;
  if (payout <= 0 || divisor <= 0) return 0;
  const raw = payout / divisor;
  return Math.ceil((raw + 1) / 100) * 100 - 1;
}

// What Mentorle keeps from a booking at full price: price − payout − gateway fee.
export function platformMargin(price: number, payout: number, pgFeePercent = DEFAULT_PG_FEE) {
  const fee = (price * pgFeePercent) / 100;
  const net = price - payout - fee;
  return { fee, net, percent: price > 0 ? (net / price) * 100 : 0 };
}

export const formatRupees = (amount: number) => `₹${Math.round(amount).toLocaleString("en-IN")}`;

export async function fetchTiers(): Promise<MentorTier[]> {
  const { data, error } = await db.from("mentor_tiers").select("key, name, description, sort_order").order("sort_order");
  if (error) throw error;
  return (data ?? []) as MentorTier[];
}

// Admin only (RLS).
export async function fetchTierPrices(): Promise<TierPrice[]> {
  const { data, error } = await db.from("tier_session_prices").select("tier, duration_minutes, price, mentor_payout");
  if (error) throw error;
  return ((data ?? []) as TierPrice[]).map((row) => ({ ...row, price: Number(row.price), mentor_payout: Number(row.mentor_payout) }));
}

// One call so offerings are repriced once.
export async function saveSessionPricing(prices: TierPrice[], tiers?: Pick<MentorTier, "key" | "name">[]) {
  const { error } = await db.rpc("save_session_pricing", { _prices: prices, _tiers: tiers ?? null });
  if (error) throw error;
}

// Admin only (the database refuses anyone else).
export async function setMentorTier(mentorId: string, tier: string) {
  const { error } = await db.from("mentor_profiles").update({ tier }).eq("user_id", mentorId);
  if (error) throw error;
}

// The signed-in mentor's tier and payout per length.
export async function fetchMyPayouts(): Promise<MyPayout[]> {
  const { data, error } = await db.rpc("my_session_payouts");
  if (error) throw error;
  return ((data ?? []) as MyPayout[]).map((row) => ({ ...row, mentor_payout: Number(row.mentor_payout) }));
}

// Paid group events: the mentor sets the price, Mentorle keeps commission_percent of it and the mentor earns the
// rest, also when a plan member registers free. Mentors and admins only.
export type EventPayoutTerms = { commission_percent: number };
export async function fetchEventPayoutTerms(): Promise<EventPayoutTerms | null> {
  const { data, error } = await db.rpc("event_payout_terms");
  if (error) throw error;
  const row = (data as EventPayoutTerms[] | null)?.[0];
  return row ? { commission_percent: Number(row.commission_percent) } : null;
}
