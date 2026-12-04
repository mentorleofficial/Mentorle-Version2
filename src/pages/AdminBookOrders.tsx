import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Copy, Download, ExternalLink, Loader2, Package } from "lucide-react";
import AppLayout from "@/components/AppLayout";
import RefreshButton from "@/components/RefreshButton";
import TablePagination from "@/components/TablePagination";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { db, FORMAT_LABEL, inr, ORDER_STATUS, sendOrderEmail, type OrderEmail } from "@/features/books/books";

// Admin → Book orders: every paid book order (and failed attempts on request), newest first. Opening an order shows
// the student, the address, the payment and the timeline, and moves it along: processing → dispatched (courier +
// tracking, the student is emailed the link) → delivered, or cancelled / refunded. CSV export of the current view.

type Order = {
  id: string; order_number: string; status: string; fulfilment: "digital" | "shipping"; subtotal: number; discount_amount: number; discount_label: string | null; gst_amount: number;
  shipping_fee: number; total: number; contact_name: string; contact_email: string; contact_phone: string | null; ship_name: string | null; ship_phone: string | null;
  ship_line1: string | null; ship_line2: string | null; ship_city: string | null; ship_state: string | null; ship_pincode: string | null; courier: string | null;
  tracking_number: string | null; tracking_url: string | null; admin_note: string | null; created_at: string; paid_at: string | null;
  payments: { cashfree_order_id: string | null; status: string } | null;
  order_items: { id: string; title: string; format: "ebook" | "paperback"; mrp: number; unit_price: number; mentor: { full_name: string | null } | null }[];
};
type Event = { id: string; type: string; detail: string | null; visible_to_customer: boolean; created_at: string };

const PER_PAGE = 20;
// Opens on every paid order (e-books are delivered at once, so they'd never show under "to dispatch").
const FILTERS = [
  { value: "all", label: "All paid orders" },
  { value: "open", label: "Paperbacks to dispatch" },
  { value: "dispatched", label: "Dispatched" },
  { value: "delivered", label: "Delivered" },
  { value: "closed", label: "Cancelled / refunded" },
  { value: "unpaid", label: "Unpaid attempts" },
];
const address = (o: Order) => [o.ship_name, o.ship_line1, o.ship_line2, [o.ship_city, o.ship_state].filter(Boolean).join(", ") + (o.ship_pincode ? ` ${o.ship_pincode}` : ""), o.ship_phone ? `Phone ${o.ship_phone}` : ""].filter(Boolean).join("\n");

const AdminBookOrders = () => {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const openId = params.get("order");

  const { data: orders = [], isFetching, refetch } = useQuery<Order[]>({
    queryKey: ["admin", "book-orders"],
    queryFn: async () => {
      const { data, error } = await db
        .from("orders")
        .select("*, payments(cashfree_order_id, status), order_items(id, title, format, mrp, unit_price, mentor:users!order_items_mentor_id_fkey(full_name))")
        .order("created_at", { ascending: false })
        .limit(1000);
      if (error) throw error;
      return (data ?? []) as Order[];
    },
  });

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return orders.filter((o) => {
      const byStatus =
        filter === "open" ? ["paid", "processing"].includes(o.status) && o.fulfilment === "shipping"
        : filter === "all" ? !["pending_payment", "failed"].includes(o.status)
        : filter === "closed" ? ["cancelled", "refunded"].includes(o.status)
        : filter === "unpaid" ? ["pending_payment", "failed"].includes(o.status)
        : o.status === filter;
      const text = [o.order_number, o.contact_name, o.contact_email, o.contact_phone, ...o.order_items.map((i) => i.title)].join(" ").toLowerCase();
      return byStatus && (!q || text.includes(q));
    });
  }, [orders, filter, query]);
  const totalPages = Math.max(1, Math.ceil(shown.length / PER_PAGE));
  const safePage = Math.min(page, totalPages - 1);
  const paged = shown.slice(safePage * PER_PAGE, (safePage + 1) * PER_PAGE);
  const open = orders.find((o) => o.id === openId) ?? null;
  const toHandle = orders.filter((o) => ["paid", "processing"].includes(o.status) && o.fulfilment === "shipping").length;

  const exportCsv = () => {
    const rows = [
      ["Order", "Date", "Status", "Student", "Email", "Phone", "Book", "Format", "MRP", "Discount", "GST", "Shipping", "Total", "Mentor", "Address", "Courier", "Tracking", "Cashfree order"],
      ...shown.map((o) => [
        o.order_number, format(new Date(o.created_at), "yyyy-MM-dd HH:mm"), ORDER_STATUS[o.status]?.label ?? o.status, o.contact_name, o.contact_email, o.contact_phone ?? "",
        o.order_items.map((i) => i.title).join("; "), o.order_items.map((i) => FORMAT_LABEL[i.format]).join("; "), o.subtotal, o.discount_amount, o.gst_amount, o.shipping_fee, o.total,
        o.order_items.map((i) => i.mentor?.full_name ?? "").join("; "),
        address(o).replace(/\n/g, ", "), o.courier ?? "", o.tracking_number ?? o.tracking_url ?? "", o.payments?.cashfree_order_id ?? "",
      ]),
    ];
    const csv = rows.map((r) => r.map((cell) => `"${String(cell ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    link.download = `book-orders-${format(new Date(), "yyyy-MM-dd")}.csv`;
    link.click();
  };

  return (
    <AppLayout>
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="flex items-center gap-2 font-serif text-2xl">
              <Package className="h-6 w-6" /> Book orders
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">Paperbacks to dispatch, e-books delivered, payments and refunds.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input className="w-56" placeholder="Search order, student, book" value={query} onChange={(e) => { setQuery(e.target.value); setPage(0); }} />
            <Select value={filter} onValueChange={(v) => { setFilter(v); setPage(0); }}>
              <SelectTrigger className="w-60">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {FILTERS.map((f) => (
                  <SelectItem key={f.value} value={f.value}>
                    {f.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button variant="outline" onClick={exportCsv} disabled={!shown.length}>
              <Download className="mr-1.5 h-4 w-4" /> CSV
            </Button>
            <RefreshButton onClick={() => refetch()} spinning={isFetching} />
          </div>
        </div>

        {toHandle > 0 && filter !== "open" && (
          <button type="button" onClick={() => { setFilter("open"); setPage(0); }} className="text-sm font-medium underline underline-offset-2 hover:text-primary">
            {toHandle === 1 ? "1 paperback to dispatch" : `${toHandle} paperbacks to dispatch`}
          </button>
        )}

        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Order</TableHead>
                  <TableHead>Student</TableHead>
                  <TableHead>Book</TableHead>
                  <TableHead>Format</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {paged.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={6} className="py-10 text-center text-sm text-muted-foreground">
                      {orders.length ? "No orders match." : "No book orders yet."}
                    </TableCell>
                  </TableRow>
                )}
                {paged.map((o) => (
                  <TableRow key={o.id} className="cursor-pointer" onClick={() => setParams({ order: o.id })}>
                    <TableCell>
                      <p className="font-medium">{o.order_number}</p>
                      <p className="text-xs text-muted-foreground">{format(new Date(o.paid_at ?? o.created_at), "d MMM yyyy, h:mm a")}</p>
                    </TableCell>
                    <TableCell>
                      <p>{o.contact_name}</p>
                      <p className="text-xs text-muted-foreground">{o.contact_email}</p>
                    </TableCell>
                    <TableCell className="text-sm">
                      {o.order_items.map((i) => (
                        <p key={i.id}>{i.title}</p>
                      ))}
                    </TableCell>
                    <TableCell>
                      {o.order_items.map((i) => (
                        <Badge key={i.id} variant={i.format === "paperback" ? "secondary" : "outline"} className="whitespace-nowrap">
                          {FORMAT_LABEL[i.format]}
                        </Badge>
                      ))}
                    </TableCell>
                    <TableCell className="text-right font-medium">{inr(Number(o.total))}</TableCell>
                    <TableCell>
                      <Badge variant={ORDER_STATUS[o.status]?.tone ?? "outline"}>{ORDER_STATUS[o.status]?.label ?? o.status}</Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
        <TablePagination page={safePage} totalPages={totalPages} onPageChange={setPage} />
      </div>

      <Sheet open={!!open} onOpenChange={(value) => !value && setParams({})}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          {open && <OrderDetail order={open} onChanged={() => void queryClient.invalidateQueries({ queryKey: ["admin", "book-orders"] })} notify={toast} />}
        </SheetContent>
      </Sheet>
    </AppLayout>
  );
};

function OrderDetail({ order, onChanged, notify }: { order: Order; onChanged: () => void; notify: ReturnType<typeof useToast>["toast"] }) {
  const [courier, setCourier] = useState(order.courier ?? "");
  const [trackingNumber, setTrackingNumber] = useState(order.tracking_number ?? "");
  const [trackingUrl, setTrackingUrl] = useState(order.tracking_url ?? "");
  const [note, setNote] = useState(order.admin_note ?? "");
  const [reason, setReason] = useState("");
  const [emailStudent, setEmailStudent] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    setCourier(order.courier ?? "");
    setTrackingNumber(order.tracking_number ?? "");
    setTrackingUrl(order.tracking_url ?? "");
    setNote(order.admin_note ?? "");
  }, [order]);

  const { data: events = [], refetch: refetchEvents } = useQuery<Event[]>({
    queryKey: ["admin", "order-events", order.id],
    queryFn: async () => {
      const { data, error } = await db.from("order_events").select("id, type, detail, visible_to_customer, created_at").eq("order_id", order.id).order("created_at");
      if (error) throw error;
      return (data ?? []) as Event[];
    },
  });

  const run = async (label: string, args: Record<string, string | null>, email?: OrderEmail) => {
    setBusy(label);
    try {
      const { error } = await db.rpc("admin_update_order", { _order_id: order.id, ...args });
      if (error) throw error;
      let emailed = false;
      if (email && emailStudent)
        emailed = await sendOrderEmail(order.id, email).then(
          () => true,
          (e) => (console.error("Order email failed:", e), false),
        );
      notify(email && emailStudent && !emailed ? { title: "Order updated, but the email didn't send", variant: "destructive" } : { title: emailed ? "Order updated, student emailed" : "Order updated" });
      setReason("");
      onChanged();
      void refetchEvents();
    } catch (e) {
      notify({ title: "Couldn't update the order", description: String((e as { message?: string })?.message ?? e), variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  const paid = !["pending_payment", "failed"].includes(order.status);
  const shipping = order.fulfilment === "shipping";
  const closed = ["cancelled", "refunded"].includes(order.status);
  const copyAddress = () => void navigator.clipboard?.writeText(address(order)).then(() => notify({ title: "Address copied" }));
  const Spin = ({ for: f }: { for: string }) => (busy === f ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null);

  return (
    <div className="space-y-6 pb-8">
      <SheetHeader>
        <SheetTitle className="flex flex-wrap items-center gap-2">
          {order.order_number} <Badge variant={ORDER_STATUS[order.status]?.tone ?? "outline"}>{ORDER_STATUS[order.status]?.label ?? order.status}</Badge>
        </SheetTitle>
        <SheetDescription>Placed {format(new Date(order.created_at), "d MMM yyyy, h:mm a")}{order.paid_at ? ` · paid ${format(new Date(order.paid_at), "d MMM, h:mm a")}` : ""}</SheetDescription>
      </SheetHeader>

      <section className="space-y-2">
        {order.order_items.map((i) => (
          <div key={i.id} className="rounded-md border p-3 text-sm">
            <p className="font-medium">{i.title}</p>
            <p className="text-muted-foreground">
              {FORMAT_LABEL[i.format]} · MRP {inr(Number(i.mrp))} · sold at {inr(Number(i.unit_price))}
            </p>
            {i.mentor && <p className="mt-1 text-muted-foreground">Mentor: {i.mentor.full_name}</p>}
          </div>
        ))}
        <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-sm">
          <dt className="text-muted-foreground">MRP</dt>
          <dd>{inr(Number(order.subtotal))}</dd>
          {Number(order.discount_amount) > 0 && (
            <>
              <dt className="text-muted-foreground">{order.discount_label === "member" ? "Pro discount" : "Discount"}</dt>
              <dd>−{inr(Number(order.discount_amount))}</dd>
            </>
          )}
          {Number(order.gst_amount) > 0 && (
            <>
              <dt className="text-muted-foreground">GST</dt>
              <dd>{inr(Number(order.gst_amount))}</dd>
            </>
          )}
          {shipping && (
            <>
              <dt className="text-muted-foreground">Shipping</dt>
              <dd>{Number(order.shipping_fee) > 0 ? inr(Number(order.shipping_fee)) : "Free"}</dd>
            </>
          )}
          <dt className="font-medium">Total</dt>
          <dd className="font-medium">{inr(Number(order.total))}</dd>
          <dt className="text-muted-foreground">Payment</dt>
          <dd className="text-right">{order.payments ? `${order.payments.status}${order.payments.cashfree_order_id ? ` · ${order.payments.cashfree_order_id}` : ""}` : "—"}</dd>
        </dl>
      </section>

      <section className="grid gap-4 text-sm sm:grid-cols-2">
        <div>
          <p className="text-muted-foreground">Student</p>
          <p className="mt-1 font-medium">{order.contact_name}</p>
          <a href={`mailto:${order.contact_email}`} className="underline underline-offset-2">
            {order.contact_email}
          </a>
          {order.contact_phone && <p>{order.contact_phone}</p>}
        </div>
        {shipping && (
          <div>
            <p className="flex items-center justify-between text-muted-foreground">
              Ship to
              <button type="button" onClick={copyAddress} className="inline-flex items-center gap-1 text-xs underline underline-offset-2">
                <Copy className="h-3 w-3" /> Copy
              </button>
            </p>
            <p className="mt-1 whitespace-pre-line">{address(order)}</p>
          </div>
        )}
      </section>

      {paid && !closed && shipping && (
        <section className="space-y-3 rounded-md border p-4">
          <h3 className="font-medium">Dispatch</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="courier">Courier</Label>
              <Input id="courier" value={courier} onChange={(e) => setCourier(e.target.value)} placeholder="Delhivery, Blue Dart…" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="awb">Tracking number</Label>
              <Input id="awb" value={trackingNumber} onChange={(e) => setTrackingNumber(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="track-url">Tracking link</Label>
            <Input id="track-url" value={trackingUrl} onChange={(e) => setTrackingUrl(e.target.value)} placeholder="https://…" />
          </div>
          <div className="flex flex-wrap gap-2">
            {order.status === "paid" && (
              <Button variant="outline" disabled={!!busy} onClick={() => void run("processing", { _status: "processing" })}>
                <Spin for="processing" /> Mark processing
              </Button>
            )}
            {order.status !== "dispatched" && order.status !== "delivered" && (
              <Button disabled={!!busy} onClick={() => void run("dispatch", { _status: "dispatched", _courier: courier, _tracking_number: trackingNumber, _tracking_url: trackingUrl }, "dispatched")}>
                <Spin for="dispatch" /> Mark dispatched
              </Button>
            )}
            {order.status === "dispatched" && (
              <>
                <Button variant="outline" disabled={!!busy} onClick={() => void run("tracking", { _courier: courier, _tracking_number: trackingNumber, _tracking_url: trackingUrl }, "dispatched")}>
                  <Spin for="tracking" /> Update tracking
                </Button>
                <Button disabled={!!busy} onClick={() => void run("delivered", { _status: "delivered" }, "delivered")}>
                  <Spin for="delivered" /> Mark delivered
                </Button>
              </>
            )}
            {order.tracking_url && (
              <Button variant="ghost" asChild>
                <a href={order.tracking_url} target="_blank" rel="noreferrer">
                  <ExternalLink className="mr-1.5 h-4 w-4" /> Open tracking
                </a>
              </Button>
            )}
          </div>
        </section>
      )}

      {paid && !closed && (
        <section className="space-y-3 rounded-md border p-4">
          <h3 className="font-medium">Cancel or refund</h3>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (shown to the student)" />
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={!!busy} onClick={() => void run("cancel", { _status: "cancelled", _note: reason || null }, "cancelled")}>
              <Spin for="cancel" /> Cancel order
            </Button>
            <Button variant="destructive" disabled={!!busy} onClick={() => void run("refund", { _status: "refunded", _note: reason || null }, "refunded")}>
              <Spin for="refund" /> Mark refunded
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">Make the refund itself in the Cashfree dashboard first; this records it and tells the student.</p>
        </section>
      )}

      {(paid || order.status !== "pending_payment") && (
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={emailStudent} onCheckedChange={setEmailStudent} /> Email the student about status changes
        </label>
      )}

      <section className="space-y-2">
        <Label htmlFor="note">Internal note</Label>
        <Textarea id="note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Only admins see this" />
        <Button variant="outline" size="sm" disabled={!!busy} onClick={() => void run("note", { _note: note })}>
          <Spin for="note" /> Save note
        </Button>
      </section>

      <section>
        <h3 className="font-medium">Timeline</h3>
        <ol className="mt-3 space-y-3 border-l pl-4">
          {events.map((e) => (
            <li key={e.id} className="relative text-sm">
              <span className={`absolute top-1.5 -left-[1.3rem] h-2 w-2 rounded-full ${e.visible_to_customer ? "bg-primary" : "bg-muted-foreground/50"}`} />
              <p>{e.detail ?? e.type}</p>
              <p className="text-xs text-muted-foreground">
                {format(new Date(e.created_at), "d MMM yyyy, h:mm a")}
                {!e.visible_to_customer && " · internal"}
              </p>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

export default AdminBookOrders;
