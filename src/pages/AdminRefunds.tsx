import { useState } from "react";
import { format } from "date-fns";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import AppLayout from "@/components/AppLayout";
import RefreshButton from "@/components/RefreshButton";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";

// Refunds to approve (migration 20261211120000_courses_and_refunds). Money never goes back automatically: a cancelled
// paid session (or its share of a course), a paid registration for a cancelled event, or a payment whose booking
// couldn't be made lands here, and an admin refunds it through Cashfree, records a refund made elsewhere, or declines.

// Added after the generated types.
const db = supabase as unknown as SupabaseClient;

type Filter = "pending" | "done";
type Refund = {
  id: string;
  status: "pending" | "processing" | "refunded" | "declined";
  amount: number;
  reason: string;
  created_at: string;
  decided_at: string | null;
  admin_note: string | null;
  manual: boolean;
  cashfree_refund_id: string | null;
  payment_kind: string;
  payment_amount: number;
  cashfree_order_id: string | null;
  paid_at: string;
  mentee_name: string | null;
  mentee_email: string | null;
  decided_by_name: string | null;
};
type Action = "cashfree" | "manual" | "decline";

const inr = (n: number) => `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const kindLabel: Record<string, string> = { session: "Session", course: "Course", event: "Event" };
const statusBadge = (r: Refund) => {
  if (r.status === "refunded") return <Badge className="bg-emerald-500/15 hover:bg-emerald-500/15 text-emerald-600 border border-emerald-500/35">{r.manual ? "Refunded (recorded)" : "Refunded"}</Badge>;
  if (r.status === "declined") return <Badge variant="outline" className="text-muted-foreground">Declined</Badge>;
  if (r.status === "processing") return <Badge variant="secondary">Processing</Badge>;
  return <Badge className="bg-amber-500/15 hover:bg-amber-500/15 text-amber-700 border border-amber-500/35">To approve</Badge>;
};

const AdminRefunds = () => {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [filter, setFilter] = useState<Filter>("pending");
  const [target, setTarget] = useState<{ refund: Refund; action: Action } | null>(null);
  const [note, setNote] = useState("");

  const { data: rows = [], isLoading, isFetching, refetch } = useQuery({
    queryKey: ["admin", "refunds", filter],
    queryFn: async () => {
      const { data, error } = await db.rpc("list_refund_requests", { _status: filter });
      if (error) throw error;
      return ((data ?? []) as Refund[]).map((r) => ({ ...r, amount: Number(r.amount), payment_amount: Number(r.payment_amount) }));
    },
  });

  const act = useMutation({
    mutationFn: async ({ refund, action }: { refund: Refund; action: Action }) => {
      if (action === "decline") {
        const { error } = await db.rpc("decline_refund_request", { _id: refund.id, _note: note });
        if (error) throw error;
        return;
      }
      const { data, error } = await supabase.functions.invoke("approve-refund", {
        body: { requestId: refund.id, manual: action === "manual", note: note.trim() || undefined },
      });
      if (error) {
        // The function's own message (Cashfree's reason, already handled…) is in the response body.
        const context = (error as { context?: Response }).context;
        const message = context ? ((await context.json().catch(() => null)) as { error?: string } | null)?.error : null;
        throw new Error(message || error.message);
      }
      return data;
    },
    onSuccess: (_data, { action }) => {
      toast({
        title: action === "decline" ? "Refund declined" : action === "manual" ? "Refund recorded" : "Refund sent through Cashfree",
        description: action === "decline" ? "The student has been told why." : "The student has been told it's on its way.",
      });
      setTarget(null);
      qc.invalidateQueries({ queryKey: ["admin", "refunds"] });
      qc.invalidateQueries({ queryKey: ["admin", "refunds-pending-count"] });
    },
    onError: (err: Error) => {
      toast({ variant: "destructive", title: "Couldn't do that", description: err.message });
      qc.invalidateQueries({ queryKey: ["admin", "refunds"] });
    },
  });

  const open = (refund: Refund, action: Action) => {
    setNote("");
    setTarget({ refund, action });
  };
  const needsNote = target?.action === "decline" || target?.action === "manual";
  const pendingTotal = filter === "pending" ? rows.reduce((sum, r) => sum + r.amount, 0) : 0;

  return (
    <AppLayout>
      <div className="space-y-6 max-w-7xl">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <h1 className="text-2xl font-bold">Refunds to approve</h1>
            <p className="text-muted-foreground text-sm mt-1 max-w-3xl">
              Cancelled paid sessions (a course's sessions each have their share), paid registrations for cancelled events and payments whose booking
              couldn't be made. Nothing is refunded until you approve it here.
            </p>
          </div>
          <RefreshButton onClick={() => refetch()} spinning={isFetching} />
        </div>

        <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}>
          <TabsList>
            <TabsTrigger value="pending">To approve</TabsTrigger>
            <TabsTrigger value="done">Handled</TabsTrigger>
          </TabsList>
        </Tabs>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">{filter === "pending" ? "Waiting for a decision" : "Refunded and declined"}</CardTitle>
            {filter === "pending" && rows.length > 0 && (
              <CardDescription>{rows.length} to approve, {inr(pendingTotal)} in all.</CardDescription>
            )}
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <p className="flex items-center gap-2 py-8 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
            ) : rows.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">{filter === "pending" ? "Nothing to approve." : "No refunds handled yet."}</p>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Student</TableHead>
                      <TableHead>What</TableHead>
                      <TableHead className="text-right">Refund</TableHead>
                      <TableHead>Payment</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">{filter === "pending" ? "Decide" : "Handled"}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((r) => (
                      <TableRow key={r.id}>
                        <TableCell>
                          <p className="font-medium">{r.mentee_name || "—"}</p>
                          <p className="text-xs text-muted-foreground">{r.mentee_email}</p>
                        </TableCell>
                        <TableCell className="max-w-[22rem]">
                          <p className="text-sm">{r.reason}</p>
                          <p className="text-xs text-muted-foreground">Added {format(new Date(r.created_at), "d MMM yyyy, h:mm a")}</p>
                        </TableCell>
                        <TableCell className="text-right font-semibold whitespace-nowrap">{inr(r.amount)}</TableCell>
                        <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                          <p>{kindLabel[r.payment_kind] ?? r.payment_kind} · paid {inr(r.payment_amount)}</p>
                          <p>{format(new Date(r.paid_at), "d MMM yyyy")} · {r.cashfree_order_id ?? "no order id"}</p>
                        </TableCell>
                        <TableCell>{statusBadge(r)}</TableCell>
                        <TableCell className="text-right">
                          {r.status === "pending" ? (
                            <div className="flex flex-wrap justify-end gap-1.5">
                              <Button size="sm" onClick={() => open(r, "cashfree")} disabled={!r.cashfree_order_id}>Refund</Button>
                              <Button size="sm" variant="outline" onClick={() => open(r, "manual")}>Record refund</Button>
                              <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive hover:bg-destructive/10" onClick={() => open(r, "decline")}>
                                Decline
                              </Button>
                            </div>
                          ) : (
                            <div className="text-xs text-muted-foreground">
                              <p>{r.decided_by_name ?? "—"}{r.decided_at ? ` · ${format(new Date(r.decided_at), "d MMM yyyy")}` : ""}</p>
                              {r.cashfree_refund_id && <p>{r.cashfree_refund_id}</p>}
                              {r.admin_note && <p className="max-w-[16rem] ml-auto">{r.admin_note}</p>}
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>

        <Dialog open={!!target} onOpenChange={(o) => !o && !act.isPending && setTarget(null)}>
          <DialogContent className="max-w-[calc(100vw-2rem)] sm:max-w-[480px]">
            <DialogHeader>
              <DialogTitle>
                {target?.action === "decline" ? "Decline this refund?" : target?.action === "manual" ? "Record a refund made elsewhere" : `Refund ${inr(target?.refund.amount ?? 0)}?`}
              </DialogTitle>
              <DialogDescription>
                {target?.action === "cashfree" &&
                  `Cashfree sends ${inr(target.refund.amount)} back to ${target.refund.mentee_name ?? "the student"}'s original payment method. This can't be undone.`}
                {target?.action === "manual" && "Use this when the money went back outside Cashfree (a bank transfer, or a refund from the Cashfree dashboard). Nothing is sent from here."}
                {target?.action === "decline" && "No money goes back. The student sees your reason in their notifications."}
              </DialogDescription>
            </DialogHeader>
            <p className="text-sm rounded-md border bg-muted/40 px-3 py-2">{target?.refund.reason}</p>
            {needsNote && (
              <div className="space-y-1.5">
                <Label htmlFor="refund-note">{target?.action === "decline" ? "Reason for the student" : "How it was refunded"}</Label>
                <Textarea
                  id="refund-note"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  maxLength={500}
                  rows={3}
                  placeholder={target?.action === "decline" ? "e.g. The session took place; the mentor marked it complete." : "e.g. Bank transfer, UTR 1234…"}
                />
              </div>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={() => setTarget(null)} disabled={act.isPending}>Cancel</Button>
              <Button
                variant={target?.action === "decline" ? "destructive" : "default"}
                disabled={act.isPending || (needsNote && note.trim().length < 3)}
                onClick={() => target && act.mutate(target)}
              >
                {act.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                {target?.action === "decline" ? "Decline" : target?.action === "manual" ? "Record refund" : "Refund now"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </AppLayout>
  );
};

export default AdminRefunds;
