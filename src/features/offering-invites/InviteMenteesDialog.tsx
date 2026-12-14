import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, MapPin, School, Search, UserPlus, X } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import {
  MAX_INVITES_PER_SEND,
  MIN_SEARCH,
  initials,
  inviteMentees,
  joinedLabel,
  listInvites,
  revokeInvite,
  searchMentees,
  type InviteStatus,
  type MenteeMatch,
} from "./api";

type Props = {
  offering: { id: string; title: string; status: string } | null;
  onOpenChange: (open: boolean) => void;
};

const statusBadge = (status: InviteStatus | null) => {
  if (status === "booked") return <Badge className="bg-emerald-500/15 hover:bg-emerald-500/15 text-emerald-600 border border-emerald-500/35">Booked</Badge>;
  if (status === "invited") return <Badge variant="secondary">Invited</Badge>;
  if (status === "revoked") return <Badge variant="outline" className="text-muted-foreground">Revoked</Badge>;
  return null;
};

function useDebounced<T>(value: T, delay = 300) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(id);
  }, [value, delay]);
  return debounced;
}

// The details that tell two mentees with the same name apart: partly hidden email, college, location, headline
// and when they joined. Never the full email or phone number.
function MenteeIdentity({ name, avatar, emailHint, college, location, extra }: {
  name: string | null; avatar: string | null; emailHint: string | null; college: string | null; location: string | null; extra?: string | null;
}) {
  return (
    <div className="flex min-w-0 flex-1 items-start gap-3">
      <Avatar className="h-9 w-9 shrink-0">
        {avatar && <AvatarImage src={avatar} alt="" />}
        <AvatarFallback className="text-xs">{initials(name)}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{name || "Unnamed mentee"}</p>
        {emailHint && <p className="truncate text-xs text-muted-foreground">{emailHint}</p>}
        {(college || location) && (
          <p className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            {college && <span className="inline-flex min-w-0 items-center gap-1"><School className="h-3 w-3 shrink-0" /><span className="truncate">{college}</span></span>}
            {location && <span className="inline-flex min-w-0 items-center gap-1"><MapPin className="h-3 w-3 shrink-0" /><span className="truncate">{location}</span></span>}
          </p>
        )}
        {extra && <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">{extra}</p>}
      </div>
    </div>
  );
}

export default function InviteMenteesDialog({ offering, onOpenChange }: Props) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const open = !!offering;
  const offeringId = offering?.id ?? "";
  const [tab, setTab] = useState("find");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Map<string, MenteeMatch>>(new Map());
  const debounced = useDebounced(query);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setSelected(new Map());
      setTab("find");
    }
  }, [open]);

  const search = useQuery({
    queryKey: ["offering-invites", "search", offeringId, debounced.trim()],
    enabled: open && debounced.trim().length >= MIN_SEARCH,
    queryFn: () => searchMentees(offeringId, debounced),
    staleTime: 30_000,
  });

  const invites = useQuery({
    queryKey: ["offering-invites", "list", offeringId],
    enabled: open,
    queryFn: () => listInvites(offeringId),
  });
  const liveCount = (invites.data ?? []).filter((i) => i.status !== "revoked").length;

  const refresh = () => qc.invalidateQueries({ queryKey: ["offering-invites"] });

  const invite = useMutation({
    mutationFn: () => inviteMentees(offeringId, [...selected.keys()]),
    onSuccess: ({ invited, emailed }) => {
      setSelected(new Map());
      refresh();
      toast({
        title: invited === 1 ? "1 mentee invited" : `${invited} mentees invited`,
        description: invited === 0
          ? "They were already invited."
          : emailed
            ? "They've been notified and emailed. They can book from the invitation."
            : "They've been notified, but the email couldn't be sent.",
      });
      if (invited > 0) setTab("invited");
    },
    onError: (err: Error) => toast({ variant: "destructive", title: "Couldn't send the invites", description: err.message }),
  });

  const revoke = useMutation({
    mutationFn: revokeInvite,
    onSuccess: () => {
      refresh();
      toast({ title: "Invite revoked", description: "They can no longer book this offering. Sessions already booked stay." });
    },
    onError: (err: Error) => toast({ variant: "destructive", title: "Couldn't revoke the invite", description: err.message }),
  });

  const toggle = (m: MenteeMatch) => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(m.id)) next.delete(m.id);
      else if (next.size < MAX_INVITES_PER_SEND) next.set(m.id, m);
      return next;
    });
  };

  const notActive = offering?.status !== "active";
  const results = search.data ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[calc(100vw-2rem)] sm:max-w-[600px] max-h-[90vh] flex flex-col">
        <DialogHeader className="shrink-0">
          <DialogTitle>Invite mentees</DialogTitle>
          <DialogDescription>
            Only mentees you invite can see and book <span className="font-medium text-foreground">{offering?.title}</span>. They get a notification and an email.
          </DialogDescription>
        </DialogHeader>

        <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col">
          <TabsList className="grid w-full shrink-0 grid-cols-2">
            <TabsTrigger value="find">Find mentees</TabsTrigger>
            <TabsTrigger value="invited">Invited{liveCount ? ` (${liveCount})` : ""}</TabsTrigger>
          </TabsList>

          <TabsContent value="find" className="mt-3 flex min-h-0 flex-1 flex-col gap-3 data-[state=inactive]:hidden">
            {notActive && (
              <p className="rounded-md border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
                Set this offering as active before inviting mentees.
              </p>
            )}
            <div className="relative shrink-0">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by name or the start of their email"
                className="pl-9"
                aria-label="Search mentees"
              />
            </div>

            {selected.size > 0 && (
              <div className="flex shrink-0 flex-wrap gap-1.5">
                {[...selected.values()].map((m) => (
                  <Badge key={m.id} variant="secondary" className="gap-1 pr-1">
                    {m.full_name || "Unnamed"}
                    <button type="button" onClick={() => toggle(m)} className="rounded-full p-0.5 hover:bg-muted-foreground/20" aria-label={`Remove ${m.full_name ?? "mentee"}`}>
                      <X className="h-3 w-3" />
                    </button>
                  </Badge>
                ))}
              </div>
            )}

            <div className="min-h-[12rem] flex-1 overflow-y-auto rounded-md border">
              {debounced.trim().length < MIN_SEARCH ? (
                <p className="p-6 text-center text-sm text-muted-foreground">Type at least {MIN_SEARCH} letters to find mentees on Mentorle.</p>
              ) : search.isLoading ? (
                <p className="flex items-center justify-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Searching…</p>
              ) : search.isError ? (
                <p className="p-6 text-center text-sm text-destructive">Couldn't search right now. Try again.</p>
              ) : results.length === 0 ? (
                <p className="p-6 text-center text-sm text-muted-foreground">No mentees match "{debounced.trim()}".</p>
              ) : (
                <ul className="divide-y">
                  {results.map((m) => {
                    const already = m.invite_status === "invited" || m.invite_status === "booked";
                    const checked = selected.has(m.id);
                    return (
                      <li key={m.id}>
                        <label className={`flex items-start gap-3 px-3 py-2.5 ${already ? "opacity-70" : "cursor-pointer hover:bg-muted/50"}`}>
                          <Checkbox
                            className="mt-2.5"
                            checked={already || checked}
                            disabled={already || (!checked && selected.size >= MAX_INVITES_PER_SEND)}
                            onCheckedChange={() => toggle(m)}
                            aria-label={`Select ${m.full_name ?? "mentee"}`}
                          />
                          <MenteeIdentity
                            name={m.full_name}
                            avatar={m.avatar_url}
                            emailHint={m.email_hint}
                            college={m.college}
                            location={m.location}
                            extra={[m.headline, joinedLabel(m.joined_at)].filter(Boolean).join(" · ")}
                          />
                          <div className="shrink-0 pt-1">{statusBadge(m.invite_status)}</div>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </TabsContent>

          <TabsContent value="invited" className="mt-3 min-h-[12rem] flex-1 overflow-y-auto rounded-md border data-[state=inactive]:hidden">
            {invites.isLoading ? (
              <p className="flex items-center justify-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
            ) : (invites.data ?? []).length === 0 ? (
              <p className="p-6 text-center text-sm text-muted-foreground">No one is invited yet.</p>
            ) : (
              <ul className="divide-y">
                {(invites.data ?? []).map((i) => (
                  <li key={i.id} className="flex items-start gap-3 px-3 py-2.5">
                    <MenteeIdentity
                      name={i.full_name}
                      avatar={i.avatar_url}
                      emailHint={i.email_hint}
                      college={i.college}
                      location={i.location}
                      extra={`Invited ${new Date(i.invited_at).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}`}
                    />
                    <div className="flex shrink-0 items-center gap-2 pt-1">
                      {statusBadge(i.status)}
                      {i.status !== "revoked" && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 px-2 text-xs text-destructive hover:text-destructive hover:bg-destructive/10"
                          disabled={revoke.isPending}
                          onClick={() => {
                            if (confirm(`Revoke ${i.full_name ?? "this mentee"}'s invite? They won't be able to book this offering.`)) revoke.mutate(i.id);
                          }}
                        >
                          Revoke
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </TabsContent>
        </Tabs>

        <DialogFooter className="shrink-0 pt-4 border-t">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
          {tab === "find" && (
            <Button type="button" disabled={!selected.size || notActive || invite.isPending} onClick={() => invite.mutate()}>
              {invite.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <UserPlus className="h-4 w-4 mr-2" />}
              {selected.size > 1 ? `Invite ${selected.size} mentees` : "Invite"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
