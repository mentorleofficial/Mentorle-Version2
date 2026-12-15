import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link2, Loader2, UserMinus } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DateField, TimeField } from "@/components/ui/ist-date-time";
import { useToast } from "@/hooks/use-toast";
import {
  MAX_GROUP_DATES,
  cancelDate,
  cancelRest,
  dateLabel,
  fetchGroupDates,
  fetchGroupMembers,
  groupKey,
  isoToIst,
  istToIso,
  moveDate,
  removeMember,
  saveDates,
} from "./api";
import GroupDatesPicker from "./GroupDatesPicker";
import { plannedToIso, useGroupDateCheck, type PlannedDate } from "./useGroupDateCheck";

type Props = {
  offering: { id: string; title: string; duration_minutes: number } | null;
  onOpenChange: (open: boolean) => void;
  onChanged?: () => void;
};


const errorText = (err: unknown) => (err instanceof Error ? err.message : (err as { message?: string })?.message) || "Something went wrong";
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join("") || "M";

export default function GroupScheduleDialog({ offering, onOpenChange, onChanged }: Props) {
  const open = !!offering;
  const id = offering?.id;
  const { toast } = useToast();
  const qc = useQueryClient();

  const datesQuery = useQuery({ queryKey: [...groupKey(id), "dates"], enabled: open, queryFn: () => fetchGroupDates(id!) });
  const membersQuery = useQuery({ queryKey: [...groupKey(id), "members"], enabled: open, queryFn: () => fetchGroupMembers(id!) });
  const dates = datesQuery.data ?? [];
  const members = membersQuery.data ?? [];
  const hasMembers = members.length > 0 || dates.some((d) => d.members > 0);
  const [editing, setEditing] = useState(false);

  // Picking the dates (before anyone joins)
  const [draft, setDraft] = useState<PlannedDate[]>([]);
  const check = useGroupDateCheck(draft, offering?.duration_minutes ?? 30, id);

  // Changes (after people join)
  const [moving, setMoving] = useState<{ id: string; date: string; time: string } | null>(null);
  const [cancelling, setCancelling] = useState<{ id: string | "rest"; reason: string } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setEditing(false);
      setDraft([]);
      setMoving(null);
      setCancelling(null);
      setRemoving(null);
    }
  }, [open]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: groupKey(id) });
    onChanged?.();
  };

  // Changing the dates starts from the saved ones.
  const startEditing = () => {
    setDraft(dates.filter((d) => d.status === "scheduled").map((d) => isoToIst(d.starts_at)));
    setEditing(true);
  };
  const save = useMutation({
    mutationFn: () => saveDates(id!, plannedToIso(draft)),
    onSuccess: () => {
      toast({ title: "Dates saved", description: "Invite mentees from the card; they'll see every date." });
      setDraft([]);
      setEditing(false);
      refresh();
    },
    onError: (err) => toast({ variant: "destructive", title: "Couldn't save the dates", description: errorText(err) }),
  });
  const move = useMutation({
    mutationFn: (m: { id: string; date: string; time: string }) => moveDate(id!, m.id, istToIso(m.date, m.time)),
    onSuccess: () => {
      toast({ title: "Date moved", description: "Every member's session moved, and they've been told." });
      setMoving(null);
      refresh();
    },
    onError: (err) => toast({ variant: "destructive", title: "Couldn't move the date", description: errorText(err) }),
  });
  const cancel = useMutation({
    mutationFn: (c: { id: string | "rest"; reason: string }) => (c.id === "rest" ? cancelRest(id!, c.reason) : cancelDate(id!, c.id, c.reason)),
    onSuccess: () => {
      toast({ title: "Cancelled", description: "Members have been told. Paid shares go to the admins' refund list." });
      setCancelling(null);
      refresh();
    },
    onError: (err) => toast({ variant: "destructive", title: "Couldn't cancel", description: errorText(err) }),
  });
  const remove = useMutation({
    mutationFn: (menteeId: string) => removeMember(id!, menteeId),
    onSuccess: () => {
      toast({ title: "Removed from the group", description: "Their upcoming sessions are cancelled and their invitation withdrawn." });
      setRemoving(null);
      refresh();
    },
    onError: (err) => toast({ variant: "destructive", title: "Couldn't remove them", description: errorText(err) }),
  });

  const now = Date.now();
  const upcoming = dates.filter((d) => d.status === "scheduled" && Date.parse(d.starts_at) > now);
  const link = dates.find((d) => d.meeting_url)?.meeting_url;
  const showBuilder = !hasMembers && (editing || dates.length === 0);
  const loading = datesQuery.isLoading || membersQuery.isLoading;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[calc(100vw-2rem)] sm:max-w-[640px] max-h-[90vh] flex flex-col">
        <DialogHeader className="shrink-0">
          <DialogTitle>Group dates: {offering?.title}</DialogTitle>
          <DialogDescription>
            {hasMembers
              ? "Move or cancel a date for the whole group, or remove a member. Past dates don't change."
              : `Tap the days on the calendar and set the time; every member joins all of them (${offering?.duration_minutes ?? ""} min each, at most ${MAX_GROUP_DATES} dates). You can change the dates until the first mentee joins.`}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 overflow-y-auto flex-1 pr-1 py-1">
          {loading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>
          ) : showBuilder ? (
            <GroupDatesPicker value={draft} onChange={setDraft} durationMinutes={offering?.duration_minutes ?? 30} check={check} />
          ) : (
            <>
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium">Dates</p>
                  {!hasMembers && (
                    <Button type="button" variant="outline" size="sm" onClick={startEditing}>Change dates</Button>
                  )}
                </div>
                <ul className="divide-y rounded-lg border">
                  {dates.map((d) => {
                    const past = Date.parse(d.starts_at) <= now;
                    const isMoving = moving?.id === d.schedule_id;
                    const isCancelling = cancelling?.id === d.schedule_id;
                    return (
                      <li key={d.schedule_id} className="px-3 py-2.5 text-sm">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span className="w-6 text-muted-foreground">{d.idx}</span>
                          <span className={`min-w-0 flex-1 font-medium ${d.status === "cancelled" ? "line-through text-muted-foreground" : ""}`}>{dateLabel(d.starts_at)}</span>
                          {d.status === "cancelled" ? (
                            <Badge variant="outline" className="text-muted-foreground">Cancelled</Badge>
                          ) : past ? (
                            <Badge variant="secondary">Done</Badge>
                          ) : (
                            <>
                              {hasMembers && <span className="text-xs text-muted-foreground">{d.members} {d.members === 1 ? "member" : "members"}</span>}
                              {hasMembers && (
                                <div className="flex gap-1">
                                  <Button type="button" variant="outline" size="sm" className="h-7" onClick={() => setMoving({ id: d.schedule_id, ...isoToIst(d.starts_at) })}>Move</Button>
                                  <Button type="button" variant="ghost" size="sm" className="h-7 text-destructive hover:text-destructive" onClick={() => setCancelling({ id: d.schedule_id, reason: "" })}>Cancel</Button>
                                </div>
                              )}
                            </>
                          )}
                        </div>
                        {isMoving && moving && (
                          <div className="mt-2 flex flex-wrap items-end gap-2 pl-9">
                            <DateField className="h-8 w-44" value={moving.date} onChange={(date) => setMoving({ ...moving, date })} aria-label="New date" />
                            <TimeField className="h-8 w-32" value={moving.time} date={moving.date} onChange={(time) => setMoving({ ...moving, time })} aria-label="New time" />
                            <Button type="button" size="sm" className="h-8" disabled={move.isPending} onClick={() => move.mutate(moving)}>
                              {move.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Move for everyone"}
                            </Button>
                            <Button type="button" variant="ghost" size="sm" className="h-8" onClick={() => setMoving(null)}>Keep</Button>
                          </div>
                        )}
                        {isCancelling && cancelling && (
                          <div className="mt-2 flex flex-wrap items-end gap-2 pl-9">
                            <Input className="h-8 flex-1 min-w-[12rem]" placeholder="Reason (members see it)" value={cancelling.reason} onChange={(e) => setCancelling({ ...cancelling, reason: e.target.value })} />
                            <Button type="button" variant="destructive" size="sm" className="h-8" disabled={cancel.isPending} onClick={() => cancel.mutate(cancelling)}>
                              {cancel.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Cancel this date"}
                            </Button>
                            <Button type="button" variant="ghost" size="sm" className="h-8" onClick={() => setCancelling(null)}>Keep</Button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
                {link && (
                  <p className="flex items-center gap-1.5 text-xs text-muted-foreground break-all">
                    <Link2 className="h-3.5 w-3.5 shrink-0" /> Shared link for every date: {link}
                  </p>
                )}
              </div>

              <div className="space-y-2">
                <p className="text-sm font-medium">Members ({members.length})</p>
                {members.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No one has joined yet. Invite mentees from the card; they join every upcoming date.</p>
                ) : (
                  <ul className="divide-y rounded-lg border">
                    {members.map((m) => (
                      <li key={m.mentee_id} className="flex items-center gap-3 px-3 py-2 text-sm">
                        <Avatar className="h-8 w-8">
                          <AvatarImage src={m.avatar_url ?? undefined} />
                          <AvatarFallback>{initials(m.name)}</AvatarFallback>
                        </Avatar>
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium">{m.name}</p>
                          <p className="text-xs text-muted-foreground">{m.upcoming} upcoming of {m.total}</p>
                        </div>
                        {removing === m.mentee_id ? (
                          <div className="flex gap-1">
                            <Button type="button" variant="destructive" size="sm" className="h-7" disabled={remove.isPending} onClick={() => remove.mutate(m.mentee_id)}>
                              {remove.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Remove"}
                            </Button>
                            <Button type="button" variant="ghost" size="sm" className="h-7" onClick={() => setRemoving(null)}>Keep</Button>
                          </div>
                        ) : (
                          m.upcoming > 0 && (
                            <Button type="button" variant="ghost" size="sm" className="h-7 text-muted-foreground" onClick={() => setRemoving(m.mentee_id)}>
                              <UserMinus className="h-3.5 w-3.5 mr-1.5" /> Remove
                            </Button>
                          )
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {hasMembers && upcoming.length > 0 && (
                cancelling?.id === "rest" ? (
                  <div className="flex flex-wrap items-end gap-2 rounded-lg border border-destructive/40 p-3">
                    <Input className="h-8 flex-1 min-w-[12rem]" placeholder="Reason (members see it)" value={cancelling.reason} onChange={(e) => setCancelling({ ...cancelling, reason: e.target.value })} />
                    <Button type="button" variant="destructive" size="sm" className="h-8" disabled={cancel.isPending} onClick={() => cancel.mutate(cancelling)}>
                      {cancel.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : `Cancel all ${upcoming.length} upcoming dates`}
                    </Button>
                    <Button type="button" variant="ghost" size="sm" className="h-8" onClick={() => setCancelling(null)}>Keep</Button>
                  </div>
                ) : (
                  <Button type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => setCancelling({ id: "rest", reason: "" })}>
                    End the group early (cancel the remaining dates)
                  </Button>
                )
              )}
            </>
          )}
        </div>

        <DialogFooter className="shrink-0 pt-4 border-t">
          {showBuilder ? (
            <>
              {dates.length > 0 && <Button type="button" variant="outline" onClick={() => { setEditing(false); setDraft([]); }}>Back</Button>}
              <Button type="button" disabled={save.isPending || !check.ok} onClick={() => save.mutate()}>
                {save.isPending ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> Saving…</> : draft.length ? `Save ${draft.length} ${draft.length === 1 ? "date" : "dates"}` : "Save dates"}
              </Button>
            </>
          ) : (
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
