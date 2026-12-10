import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

// Whether a mentee holds an active plan (shown to their mentor as a "Plus member" badge). Buying and managing plans
// happens on mentorle.in.
export function useMenteeIsPlusMember(menteeId?: string | null) {
  return useQuery<boolean>({
    queryKey: ["plus", "mentee-is-member", menteeId],
    enabled: !!menteeId,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("mentee_is_plus_member", {
        p_mentee_id: menteeId!,
      });
      if (error) throw error;
      return !!data;
    },
  });
}
