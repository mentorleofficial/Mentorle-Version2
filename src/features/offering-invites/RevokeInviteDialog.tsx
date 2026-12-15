import { useQuery } from "@tanstack/react-query";
import { CalendarDays, Loader2 } from "lucide-react";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { supabase } from "@/integrations/supabase/client";
import { dateLabel } from "@/features/group-series/api";
import type { OfferingInvite } from "./api";

const db = supabase as unknown as SupabaseClient;

// Asks before revoking an invite. When the mentee has already booked, it lists their upcoming sessions on this
// offering: revoking only stops new bookings, so those sessions stay unless the mentor cancels them.
type Props = {
  invite: OfferingInvite | null;
  offeringId: string;
  pending: boolean;
  onConfirm: (invite: OfferingInvite) => void;
  onOpenChange: (open: boolean) => void;
};

export default function RevokeInviteDialog({ invite, offeringId, pending, onConfirm, onOpenChange }: Props) {
  const booked = invite?.status === "booked";
  const sessions = useQuery({
    queryKey: ["offering-invites", "booked-sessions", offeringId, invite?.mentee_id],
    enabled: booked,
    queryFn: async () => {
      const { data, error } = await db
        .from("sessions")
        .select("id, scheduled_at")
        .eq("offering_id", offeringId)
        .eq("mentee_id", invite!.mentee_id)
        .eq("status", "booked")
        .gt("scheduled_at", new Date().toISOString())
        .order("scheduled_at");
      if (error) throw error;
      return (data ?? []) as { id: string; scheduled_at: string }[];
    },
  });
  const name = invite?.full_name || "this mentee";
  const upcoming = sessions.data ?? [];

  return (
    <AlertDialog open={!!invite} onOpenChange={onOpenChange}>
      <AlertDialogContent className="max-w-[calc(100vw-2rem)] sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>Revoke {name}'s invite?</AlertDialogTitle>
          <AlertDialogDescription>
            They won't be able to see or book this offering any more.
          </AlertDialogDescription>
        </AlertDialogHeader>

        {booked && (
          <div className="rounded-md border border-amber-500/35 bg-amber-500/10 px-3 py-2.5 text-sm">
            {sessions.isLoading ? (
              <p className="flex items-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Checking their bookings…</p>
            ) : upcoming.length === 0 ? (
              <p className="text-muted-foreground">They booked this offering before, but have no upcoming sessions on it.</p>
            ) : (
              <>
                <p className="font-medium text-amber-800 dark:text-amber-300">
                  {name} has already booked {upcoming.length === 1 ? "a session" : `${upcoming.length} sessions`}:
                </p>
                <ul className="mt-1.5 space-y-1">
                  {upcoming.slice(0, 5).map((s) => (
                    <li key={s.id} className="flex items-center gap-1.5 text-foreground">
                      <CalendarDays className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> {dateLabel(s.scheduled_at)}
                    </li>
                  ))}
                  {upcoming.length > 5 && <li className="text-muted-foreground">and {upcoming.length - 5} more</li>}
                </ul>
                <p className="mt-2 text-muted-foreground">
                  Revoking doesn't cancel {upcoming.length === 1 ? "it" : "them"}. To call {upcoming.length === 1 ? "it" : "them"} off, cancel from Sessions.
                </p>
              </>
            )}
          </div>
        )}

        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Keep invite</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            disabled={pending}
            onClick={(e) => {
              e.preventDefault();
              if (invite) onConfirm(invite);
            }}
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Revoke invite"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
