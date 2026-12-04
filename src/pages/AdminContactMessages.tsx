import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Inbox, Mail, Phone, Reply, Search } from "lucide-react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import AppLayout from "@/components/AppLayout";
import RefreshButton from "@/components/RefreshButton";
import TablePagination from "@/components/TablePagination";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";

// Admin → Messages: the contact form on mentorle.in/contact (submit_contact_message notifies admins; a copy goes to
// support@mentorle.in, reply-to the sender). Newest first; admins track each one as new → replied → closed and can
// keep an internal note. ?message=<id> (the link in the support email) opens straight to that message.

// The table isn't in the generated types yet.
const db = supabase as unknown as SupabaseClient;
const PER_PAGE = 20;

type ContactMessage = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  enquiry_type: string;
  subject: string;
  message: string;
  user_id: string | null;
  status: "new" | "replied" | "closed";
  admin_note: string | null;
  created_at: string;
};

const ENQUIRY: Record<string, string> = {
  students: "Students & Learners",
  mentors: "Mentors & Industry Professionals",
  universities: "Universities & Educational Institutions",
  partnerships: "Business & Strategic Partnerships",
  general: "General Enquiries",
};
const STATUSES = [
  { value: "new", label: "New" },
  { value: "replied", label: "Replied" },
  { value: "closed", label: "Closed" },
] as const;

const replyHref = (row: ContactMessage) => `mailto:${row.email}?subject=${encodeURIComponent(`Re: ${row.subject}`)}`;

const AdminContactMessages = () => {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const focusId = params.get("message");
  const [filter, setFilter] = useState<"all" | ContactMessage["status"]>("all");
  const [enquiry, setEnquiry] = useState("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [notes, setNotes] = useState<Record<string, string>>({});

  const { data: rows = [], isFetching, refetch } = useQuery<ContactMessage[]>({
    queryKey: ["admin", "contact-messages"],
    queryFn: async () => {
      const { data, error } = await db.from("contact_messages").select("*").order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as ContactMessage[];
    },
  });

  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["admin", "contact-messages"] });
  const update = async (row: ContactMessage, patch: Partial<Pick<ContactMessage, "status" | "admin_note">>, done: string) => {
    const { error } = await db.from("contact_messages").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", row.id);
    if (error) {
      console.error("Contact message update failed:", error.message);
      toast({ title: "Couldn't save. Please try again.", variant: "destructive" });
      return;
    }
    toast({ title: done });
    refresh();
  };
  const saveNote = (row: ContactMessage) => {
    const next = (notes[row.id] ?? row.admin_note ?? "").trim();
    if (next === (row.admin_note ?? "")) return;
    void update(row, { admin_note: next || null }, "Note saved");
  };

  const term = search.trim().toLowerCase();
  const shown = rows.filter(
    (row) =>
      (filter === "all" || row.status === filter) &&
      (enquiry === "all" || row.enquiry_type === enquiry) &&
      (!term || [row.name, row.email, row.subject, row.message].some((text) => text.toLowerCase().includes(term))),
  );
  // A linked message is shown on its own (with a way back to the full list).
  const focused = focusId ? rows.find((row) => row.id === focusId) : undefined;
  const list = focused ? [focused] : shown;
  const totalPages = Math.max(1, Math.ceil(list.length / PER_PAGE));
  const safePage = Math.min(page, totalPages - 1);
  const paged = list.slice(safePage * PER_PAGE, (safePage + 1) * PER_PAGE);
  const newCount = rows.filter((row) => row.status === "new").length;

  useEffect(() => setPage(0), [filter, enquiry, term]);

  return (
    <AppLayout>
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="flex items-center gap-2 font-serif text-2xl">
              <Inbox className="h-6 w-6" /> Messages
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">From the contact form on mentorle.in. Each one is also emailed to support@mentorle.in.</p>
          </div>
          <RefreshButton onClick={() => refetch()} spinning={isFetching} />
        </div>

        {focused ? (
          <Button variant="outline" size="sm" onClick={() => setParams({})}>
            Show all messages
          </Button>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, email, text" className="pl-9" aria-label="Search messages" />
            </div>
            <Select value={filter} onValueChange={(value) => setFilter(value as typeof filter)}>
              <SelectTrigger className="w-40" aria-label="Status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All ({rows.length})</SelectItem>
                {STATUSES.map((s) => (
                  <SelectItem key={s.value} value={s.value}>
                    {s.label} ({rows.filter((row) => row.status === s.value).length})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={enquiry} onValueChange={setEnquiry}>
              <SelectTrigger className="w-64" aria-label="Enquiry type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All enquiry types</SelectItem>
                {Object.entries(ENQUIRY).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {newCount > 0 && <p className="text-sm font-medium sm:ml-2">{newCount === 1 ? "1 new" : `${newCount} new`}</p>}
          </div>
        )}

        {paged.length === 0 ? (
          <Card>
            <CardContent className="py-10 text-center text-sm text-muted-foreground">
              {focusId && !focused ? "That message wasn't found." : rows.length ? "No messages match." : "No messages yet."}
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-4">
            {paged.map((row) => (
              <Card key={row.id} className={row.status === "new" ? "border-primary/40" : undefined}>
                <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
                  <div className="min-w-0">
                    <CardTitle className="flex flex-wrap items-center gap-2 text-lg">
                      {row.subject}
                      {row.status === "new" && <Badge>New</Badge>}
                    </CardTitle>
                    <CardDescription className="mt-1">
                      {ENQUIRY[row.enquiry_type] ?? row.enquiry_type} · {format(new Date(row.created_at), "d MMM yyyy, h:mm a")}
                    </CardDescription>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button variant="outline" size="sm" asChild>
                      <a href={replyHref(row)}>
                        <Reply className="mr-1.5 h-4 w-4" /> Reply by email
                      </a>
                    </Button>
                    <Select value={row.status} onValueChange={(value) => void update(row, { status: value as ContactMessage["status"] }, "Status updated")}>
                      <SelectTrigger className="w-32" aria-label={`Status of ${row.subject}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {STATUSES.map((s) => (
                          <SelectItem key={s.value} value={s.value}>
                            {s.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </CardHeader>
                <CardContent className="grid gap-4 text-sm md:grid-cols-[minmax(0,18rem)_1fr]">
                  <dl className="grid h-fit grid-cols-[5rem_1fr] gap-x-3 gap-y-1.5">
                    <dt className="text-muted-foreground">From</dt>
                    <dd className="font-medium">{row.name}</dd>
                    <dt className="text-muted-foreground">Email</dt>
                    <dd className="min-w-0 break-all">
                      <a href={`mailto:${row.email}`} className="inline-flex items-center gap-1.5 underline underline-offset-2">
                        <Mail className="h-3.5 w-3.5 shrink-0" /> {row.email}
                      </a>
                    </dd>
                    <dt className="text-muted-foreground">Phone</dt>
                    <dd>
                      {row.phone ? (
                        <a href={`tel:${row.phone.replace(/\s/g, "")}`} className="inline-flex items-center gap-1.5 underline underline-offset-2">
                          <Phone className="h-3.5 w-3.5" /> {row.phone}
                        </a>
                      ) : (
                        "—"
                      )}
                    </dd>
                    <dt className="text-muted-foreground">Account</dt>
                    <dd>{row.user_id ? "Signed in" : "Not signed in"}</dd>
                  </dl>
                  <div className="space-y-3">
                    <p className="whitespace-pre-line rounded-md bg-muted/40 p-3">{row.message}</p>
                    <Textarea
                      aria-label={`Internal note on ${row.subject}`}
                      placeholder="Internal note (only admins see it)"
                      value={notes[row.id] ?? row.admin_note ?? ""}
                      onChange={(e) => setNotes((all) => ({ ...all, [row.id]: e.target.value }))}
                      onBlur={() => saveNote(row)}
                      maxLength={2000}
                      rows={2}
                    />
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
        {!focused && <TablePagination page={safePage} totalPages={totalPages} onPageChange={setPage} />}
      </div>
    </AppLayout>
  );
};

export default AdminContactMessages;
