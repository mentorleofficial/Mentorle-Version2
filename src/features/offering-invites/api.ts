import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";

// Invite-only offerings (migration 20261210130000_offering_invites). Mentors (and admins) find mentees, invite
// them and revoke invites through database functions that check they manage the offering. Mentees only ever see
// a partly hidden email (ra****@gmail.com) plus their college, location and headline, so two people with the
// same name can be told apart without exposing contact details.

// Functions added after the generated types go through an untyped client.
const db = supabase as unknown as SupabaseClient;

export type OfferingVisibility = "public" | "invite_only";
export type InviteStatus = "invited" | "booked" | "revoked";

export type MenteeMatch = {
  id: string;
  full_name: string | null;
  avatar_url: string | null;
  email_hint: string | null;
  college: string | null;
  location: string | null;
  headline: string | null;
  joined_at: string;
  invite_status: InviteStatus | null;
};

export type OfferingInvite = {
  id: string;
  mentee_id: string;
  full_name: string | null;
  avatar_url: string | null;
  email_hint: string | null;
  college: string | null;
  location: string | null;
  status: InviteStatus;
  invited_at: string;
  booked_at: string | null;
};

export const MIN_SEARCH = 2;
export const MAX_INVITES_PER_SEND = 50;

export async function searchMentees(offeringId: string, query: string): Promise<MenteeMatch[]> {
  if (query.trim().length < MIN_SEARCH) return [];
  const { data, error } = await db.rpc("search_mentees_for_invite", { _offering_id: offeringId, _query: query.trim() });
  if (error) throw error;
  return (data ?? []) as MenteeMatch[];
}

// The same search before the offering exists (the Add offering window); nobody has an invite status yet.
export async function searchMenteesForMentor(query: string): Promise<MenteeMatch[]> {
  if (query.trim().length < MIN_SEARCH) return [];
  const { data, error } = await db.rpc("search_mentees_for_mentor", { _query: query.trim() });
  if (error) throw error;
  return (data ?? []) as MenteeMatch[];
}

export async function listInvites(offeringId: string): Promise<OfferingInvite[]> {
  const { data, error } = await db.rpc("list_offering_invites", { _offering_id: offeringId });
  if (error) throw error;
  return (data ?? []) as OfferingInvite[];
}

// Invites the mentees (each gets a notification from the database), then emails the new invites. The email is
// best effort: the invite and notification already exist if it fails.
export async function inviteMentees(offeringId: string, menteeIds: string[]): Promise<{ invited: number; emailed: boolean }> {
  const { data, error } = await db.rpc("invite_to_offering", { _offering_id: offeringId, _mentee_ids: menteeIds });
  if (error) throw error;
  const inviteIds = ((data ?? []) as { invite_id: string }[]).map((row) => row.invite_id);
  if (!inviteIds.length) return { invited: 0, emailed: true };
  const { error: emailError } = await supabase.functions.invoke("send-invite-email", { body: { inviteIds } });
  if (emailError) console.error("send-invite-email", emailError);
  return { invited: inviteIds.length, emailed: !emailError };
}

export async function revokeInvite(inviteId: string) {
  const { error } = await db.rpc("revoke_offering_invite", { _invite_id: inviteId });
  if (error) throw error;
}

export const joinedLabel = (iso: string) =>
  `Joined ${new Date(iso).toLocaleDateString("en-IN", { month: "short", year: "numeric" })}`;

export const initials = (name: string | null) =>
  (name ?? "?")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("") || "?";
