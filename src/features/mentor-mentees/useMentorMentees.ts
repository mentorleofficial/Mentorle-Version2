import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export interface MenteeRow {
  id: string;
  full_name: string;
  email: string;
  avatar_url?: string | null;
}

export interface MentorMenteeRow {
  key: string;
  mentee: MenteeRow;
}

export const mentorMenteesKey = (userId?: string) => ["mentor", "mentees", userId] as const;

// The mentor's mentees: everyone who has booked a session with them (cancelled bookings don't count).
export function useMentorMentees(userId?: string) {
  return useQuery({
    queryKey: mentorMenteesKey(userId),
    enabled: !!userId,
    staleTime: 60_000,
    queryFn: async (): Promise<MentorMenteeRow[]> => {
      const { data: bookings } = await supabase
        .from("sessions")
        .select("mentee_id")
        .eq("mentor_id", userId!)
        .neq("status", "cancelled");
      const menteeIds = Array.from(new Set((bookings ?? []).map((s) => s.mentee_id).filter(Boolean) as string[]));
      if (menteeIds.length === 0) return [];

      const { data: users } = await supabase
        .from("users")
        .select("id, full_name, email, avatar_url")
        .in("id", menteeIds)
        .eq("is_disabled", false);
      return ((users ?? []) as MenteeRow[]).map((mentee) => ({ key: mentee.id, mentee }));
    },
  });
}

export interface MenteeProfileForMentor {
  id: string;
  full_name: string;
  avatar_url: string | null;
  bio: string | null;
  headline: string | null;
  goals: string | null;
  interests: string[] | null;
  organization_unit: string | null;
  preferred_mentor_areas: string[] | null;
  academic_details: string | null;
  github_url: string | null;
  portfolio_url: string | null;
  preferred_time_windows: string[];
  preferred_session_types: string[];
  skills: string[];
  resume_url: string | null;
  linkedin_url: string | null;
  location: string | null;
  timezone: string | null;
  // extended set 2
  email: string | null;
  phone: string | null;
  current_status: string | null;
  education_level: string | null;
  education_details: { degree?: string; field_of_study?: string; school?: string; start_year?: number; end_year?: number } | null;
  work_experience: { company?: string; position?: string; start_date?: string; end_date?: string; description?: string }[] | null;
  languages: string[];
  preferred_industries: string[];
  preferred_mentor_qualities: string[];
  instagram_url: string | null;
}

export function useMenteeDetailsForMentor(menteeId: string | null) {
  return useQuery({
    queryKey: ["mentor", "mentee-details", menteeId],
    enabled: !!menteeId,
    staleTime: 60_000,
    queryFn: async (): Promise<MenteeProfileForMentor> => {
      const { data, error } = await supabase.rpc("get_mentee_profile_for_mentor", {
        _mentee_id: menteeId,
      });
      if (error) throw error;
      const rows = data as MenteeProfileForMentor[] | null;
      if (!rows || rows.length === 0)
        throw new Error("Profile not found or not authorized");
      return rows[0];
    },
  });
}
