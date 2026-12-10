import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { mentorProfileUrl } from "@/lib/menteeSite";

export type ApprovalState = {
  show: boolean;
  profileUrl: string;
  expertise: string[];
  fullName: string;
  acknowledge: () => Promise<void>;
};

export function useApprovalCelebration(): ApprovalState {
  const { user, profile, role } = useAuth();
  const queryClient = useQueryClient();
  const [show, setShow] = useState(false);
  const [expertise, setExpertise] = useState<string[]>([]);
  const [slug, setSlug] = useState<string | null>(null);

  // Cached across pages: it only matters until the mentor dismisses the celebration once.
  const queryKey = ["mentor-approval", user?.id];
  const { data } = useQuery({
    queryKey,
    enabled: !!user && role === "mentor",
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data } = await supabase
        .from("mentor_profiles")
        .select("is_active, approval_acknowledged_at, expertise, slug")
        .eq("user_id", user!.id)
        .maybeSingle();
      return data as { is_active: boolean; approval_acknowledged_at: string | null; expertise: string[] | null; slug: string | null } | null;
    },
  });

  useEffect(() => {
    setSlug(data?.slug ?? null);
    if (data?.is_active && !data.approval_acknowledged_at) {
      setExpertise(data.expertise ?? []);
      setShow(true);
    }
  }, [data]);

  const acknowledge = async () => {
    if (!user) return;
    setShow(false);
    queryClient.setQueryData(queryKey, (current: typeof data) => current && { ...current, approval_acknowledged_at: new Date().toISOString() });
    await supabase
      .from("mentor_profiles")
      .update({ approval_acknowledged_at: new Date().toISOString() })
      .eq("user_id", user.id);
  };

  return {
    show,
    profileUrl: user ? mentorProfileUrl(slug || user.id) : "",
    expertise,
    fullName: profile?.full_name ?? "",
    acknowledge,
  };
}
