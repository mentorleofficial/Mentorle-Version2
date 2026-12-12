import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CalendarDays, Link2, Loader2, UserMinus, X } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Toggle } from "@/components/ui/toggle";
import { useToast } from "@/hooks/use-toast";
import {
  MAX_GROUP_DATES,
  buildDates,
  cancelDate,
  cancelRest,
  dateLabel,
  fetchGroupDates,
  fetchGroupMembers,
  groupKey,
  isoToIst,
  istToIso,
  moveDate,
  previewDates,
  removeMember,
  saveDates,
  type PreviewDate,
} from "./api";

type Props = {
  offering: { id: string; title: string; duration_minutes: number } | null;
  onOpenChange: (open: boolean) => void;
  onChanged?: () => void;
};

const WEEKDAYS = [
  { day: 1, label: "Mon" },
  { day: 2, label: "Tue" },
  { day: 3, label: "Wed" },
  { day: 4, label: "Thu" },
  { day: 5, label: "Fri" },
  { day: 6, label: "Sat" },
  { day: 0, label: "Sun" },
];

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

  // Builder (before anyone joins)
  const [start, setStart] = useState("");
  const [time, setTime] = useState("17:00");
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [count, setCount] = useState("4");
  const [draft, setDraft] = useState<PreviewDate[] | null>(null);

  // Changes (after people join)
  const [moving, setMoving] = useState<{ id: string; date: string; time: string } | null>(null);
  const [cancelling, setCancelling] = useState<{ id: string | "rest"; reason: string } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setEditing(false);
      setDraft(null);
      setMoving(null);
      setCancelling(null);
      setRemoving(null);
    }
  }, [open]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: groupKey(id) });
    onChanged?.();
  };

  const generated = useMemo(() => buildDates(start, time, weekdays, Math.min(Number(count) || 0, MAX_GROUP_DATES)), [start, time, weekdays, count]);

  const preview = useMutation({
    mutationFn: () => previewDates(id!, generated),
    onSuccess: (rows) => setDraft(rows),
    onError: (err) => toast({ variant: "destructive", title: "Couldn't check the dates", description: errorText(err) }),
  });
  const save = useMutation({
    mutationFn: () => saveDates(id!, (draft ?? []).map((d) => d.starts_at)),
    onSuccess: () => {
      toast({ title: "Dates saved", description: "Invite mentees from the card; they'll see every date." });
      setDraft(null);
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
              : `Pick the days and time; every member joins all of them (${offering?.duration_minutes ?? ""} min each, at most ${MAX_GROUP_DATES} dates). You can change the dates until the first mentee joins.`}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 overflow-y-auto flex-1 pr-1 py-1">
          {loading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>
          ) : showBuilder ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="group-start">Starting from</Label>
                  <Input id="group-start" type="date" value={start} onChange={(e) => { setStart(e.target.value); setDraft(null); }} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="group-time">Time (IST)</Label>
                  <Input id="group-time" type="time" step={900} value={time} onChange={(e) => { setTime(e.target.value); setDraft(null); }} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="group-count">Number of dates</Label>
                  <Input id="group-count" type="number" min={1} max={MAX_GROUP_DATES} value={count} onChange={(e) => { setCount(e.target.value); setDraft(null); }} />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label>Days</Label>
                <div className="flex flex-wrap gap-1.5">
                  {WEEKDAYS.map((w) => (
                    <Toggle
                      key={w.day}
                      variant="outline"
                      size="sm"
                      pressed={weekdays.includes(w.day)}
                      onPressedChange={(on) => { setWeekdays((cur) => (on ? [...cur, w.day] : cur.filter((d) => d !== w.day))); setDraft(null); }}
                      aria-label={w.label}
                    >
                      {w.label}
                    </Toggle>
                  ))}
                </div>
              </div>

              {draft ? (
                <div className="space-y-2">
                  <p className="text-sm font-medium">Check the dates ({draft.length})</p>
                  <ul className="divide-y rounded-lg border">
                    {draft.map((d, i) => (
                      <li key={d.starts_at} className="flex items-center gap-3 px-3 py-2 text-sm">
                        <span className="w-6 text-muted-foreground">{i + 1}</span>
                        <div className="min-w-0 flex-1">
                          <p className="font-medium">{dateLabel(d.starts_at)}</p>
                          {(d.clash || d.in_past) && (
                            <p className="flex items-center gap-1 text-xs text-destructive">
                              <AlertTriangle className="h-3 w-3" /> {d.in_past ? "In the past" : `Clashes with ${d.clash}`}
                            </p>
                          )}
                        </div>
                        <Button type="button" variant="ghost" size="icon" className="h-7 w-7" aria-label="Skip this date" onClick={() => setDraft(draft.filter((x) => x !== d))}>
                          <X className="h-4 w-4" />
                        </Button>
                      </li>
                    ))}
                  </ul>
                  {draft.some((d) => d.clash || d.in_past) && (
                    <p className="text-xs text-destructive">Skip the dates marked in red (or change the days or time) before saving.</p>
                  )}
                </div>
              ) : (
                generated.length > 0 && (
                  <p className="text-xs text-muted-foreground">
                    {generated.length} dates, {dateLabel(generated[0])} to {dateLabel(generated[generated.length - 1])}.
                  </p>
                )
              )}
            </div>
          ) : (
            <>
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium">Dates</p>
                  {!hasMembers && (
                    <Button type="button" variant="outline" size="sm" onClick={() => setEditing(true)}>Change dates</Button>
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
                            <Input type="date" className="h-8 w-40" value={moving.date} onChange={(e) => setMoving({ ...moving, date: e.target.value })} aria-label="New date" />
                            <Input type="time" step={900} className="h-8 w-28" value={moving.time} onChange={(e) => setMoving({ ...moving, time: e.target.value })} aria-label="New time" />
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
              {dates.length > 0 && <Button type="button" variant="outline" onClick={() => { setEditing(false); setDraft(null); }}>Back</Button>}
              {draft ? (
                <Button type="button" disabled={save.isPending || draft.length === 0 || draft.some((d) => d.clash || d.in_past)} onClick={() => save.mutate()}>
                  {save.isPending ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> Saving…</> : `Save ${draft.length} dates`}
                </Button>
              ) : (
                <Button type="button" disabled={generated.length === 0 || preview.isPending} onClick={() => preview.mutate()}>
                  {preview.isPending ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> Checking…</> : <><CalendarDays className="h-4 w-4 mr-2" /> Check dates</>}
                </Button>
              )}
            </>
          ) : (
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
