import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { fetchTiers, setMentorTier } from "@/lib/tierPricing";

// Admin → Users → a mentor: their tier, which sets the price of their paid 1:1 sessions and their payout
// (Settings → Payments → Session pricing). Changing it reprices their offerings for new bookings; existing bookings
// keep their saved price and payout.
export default function MentorTierSelect({ mentorId, tier }: { mentorId: string; tier: string | null | undefined }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [value, setValue] = useState(tier ?? "starter");
  const [saving, setSaving] = useState(false);
  const { data: tiers = [] } = useQuery({ queryKey: ["mentor-tiers"], queryFn: fetchTiers, staleTime: 5 * 60_000 });

  const change = async (next: string) => {
    const previous = value;
    setValue(next);
    setSaving(true);
    try {
      await setMentorTier(mentorId, next);
      qc.invalidateQueries({ queryKey: ["admin"] });
      toast({ title: "Tier updated", description: "Their paid offerings now use this tier's prices for new bookings." });
    } catch (err) {
      setValue(previous);
      toast({ variant: "destructive", title: "Couldn't change the tier", description: (err as Error).message });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex items-center gap-2">
      <Select value={value} onValueChange={change} disabled={saving || tiers.length === 0}>
        <SelectTrigger className="h-8 w-40" aria-label="Mentor tier">
          <SelectValue placeholder="Tier" />
        </SelectTrigger>
        <SelectContent>
          {tiers.map((t) => (
            <SelectItem key={t.key} value={t.key}>
              {t.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {saving && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
    </div>
  );
}
