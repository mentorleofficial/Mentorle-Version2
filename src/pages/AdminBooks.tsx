import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, Plus, Star } from "lucide-react";
import AppLayout from "@/components/AppLayout";
import RefreshButton from "@/components/RefreshButton";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { coverUrl, db, inr, priceFor, STATUS_LABEL, useCategories, type ResourceRow } from "@/features/books/books";
import { CategoryManager } from "@/features/books/CategoryManager";

// Admin → Books: everything listed on mentorle.in/books (drafts and archived too), with prices, status and sales.
// Each book opens in the editor (/admin/books/:id); its category can also be changed right in the table. Below:
// the categories (the tabs on mentorle.in/books) and the inboxes that get order alerts.
const NO_CATEGORY = "none";
const AdminBooks = () => {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const { data: books = [], isFetching, refetch } = useQuery<ResourceRow[]>({
    queryKey: ["admin", "books"],
    queryFn: async () => {
      const { data, error } = await db
        .from("resources")
        .select("*, resource_categories(label), resource_formats(*), mentor:users!resources_mentor_id_fkey(full_name)")
        .order("sort_order")
        .order("title");
      if (error) throw error;
      return (data ?? []) as ResourceRow[];
    },
  });

  const { data: categories = [] } = useCategories();
  const bookCounts = books.reduce<Record<string, number>>((counts, book) => {
    if (book.category_slug) counts[book.category_slug] = (counts[book.category_slug] ?? 0) + 1;
    return counts;
  }, {});
  const assignCategory = async (book: ResourceRow, value: string) => {
    const slug = value === NO_CATEGORY ? null : value;
    if (slug === book.category_slug) return;
    const { error } = await db.from("resources").update({ category_slug: slug }).eq("id", book.id);
    if (error) toast({ title: "Couldn't change the category", variant: "destructive" });
    else {
      toast({ title: "Category updated" });
      void queryClient.invalidateQueries({ queryKey: ["admin", "books"] });
    }
  };

  const { data: sales = {} } = useQuery<Record<string, number>>({
    queryKey: ["admin", "books", "sales"],
    queryFn: async () => {
      const { data, error } = await db.from("order_items").select("resource_id, quantity, orders!inner(status)").in("orders.status", ["paid", "processing", "dispatched", "delivered"]);
      if (error) throw error;
      const counts: Record<string, number> = {};
      for (const row of (data ?? []) as { resource_id: string | null; quantity: number }[]) if (row.resource_id) counts[row.resource_id] = (counts[row.resource_id] ?? 0) + row.quantity;
      return counts;
    },
  });

  const { data: settings } = useQuery<{ ops_emails: string[] }>({
    queryKey: ["admin", "store-settings"],
    queryFn: async () => {
      const { data, error } = await db.from("store_settings").select("ops_emails").maybeSingle();
      if (error) throw error;
      return (data as { ops_emails: string[] }) ?? { ops_emails: [] };
    },
  });
  const [emails, setEmails] = useState("");
  useEffect(() => setEmails((settings?.ops_emails ?? []).join(", ")), [settings]);

  const saveEmails = async () => {
    const list = emails.split(/[,\s]+/).map((e) => e.trim()).filter(Boolean);
    if (!list.length || list.some((e) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e))) {
      toast({ title: "Enter valid emails, separated by commas", variant: "destructive" });
      return;
    }
    const { error } = await db.from("store_settings").update({ ops_emails: list, updated_at: new Date().toISOString() }).eq("id", true);
    if (error) toast({ title: "Couldn't save", variant: "destructive" });
    else {
      toast({ title: "Saved" });
      void queryClient.invalidateQueries({ queryKey: ["admin", "store-settings"] });
    }
  };

  return (
    <AppLayout>
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="flex items-center gap-2 font-serif text-2xl">
              <BookOpen className="h-6 w-6" /> Books
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">Books sold on mentorle.in/books. Prices, discounts, GST and shipping are set per book.</p>
          </div>
          <div className="flex items-center gap-2">
            <RefreshButton onClick={() => refetch()} spinning={isFetching} />
            <Button asChild>
              <Link to="/admin/books/new">
                <Plus className="mr-1.5 h-4 w-4" /> Add book
              </Link>
            </Button>
          </div>
        </div>

        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-16" />
                  <TableHead>Book</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead>Formats · student price</TableHead>
                  <TableHead>Sold</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {books.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={6} className="py-10 text-center text-sm text-muted-foreground">
                      No books yet. Add the first one.
                    </TableCell>
                  </TableRow>
                )}
                {books.map((book) => (
                  <TableRow key={book.id} className="cursor-pointer" onClick={() => navigate(`/admin/books/${book.id}`)}>
                    <TableCell>
                      {coverUrl(book.cover_path) ? <img src={coverUrl(book.cover_path)!} alt="" className="h-14 w-auto shadow-sm" /> : <div className="h-14 w-10 bg-muted" />}
                    </TableCell>
                    <TableCell>
                      <Link to={`/admin/books/${book.id}`} className="font-medium hover:underline" onClick={(e) => e.stopPropagation()}>
                        {book.title}
                      </Link>
                      {book.featured && <Star className="ml-1.5 inline h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-label="Featured" />}
                      <p className="text-xs text-muted-foreground">
                        {book.mentor?.full_name ?? book.author_name ?? "No author"}
                      </p>
                    </TableCell>
                    {/* Clicks here (including the dropdown, which React bubbles through its portal) don't open the book. */}
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <Select value={book.category_slug ?? NO_CATEGORY} onValueChange={(value) => void assignCategory(book, value)}>
                        <SelectTrigger className="h-8 w-40 text-xs" aria-label={`Category of ${book.title}`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NO_CATEGORY}>No category</SelectItem>
                          {categories.map((c) => (
                            <SelectItem key={c.slug} value={c.slug}>
                              {c.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell className="text-sm">
                      {book.resource_formats.filter((f) => f.is_active).length === 0 && <span className="text-muted-foreground">None on sale</span>}
                      {book.resource_formats
                        .filter((f) => f.is_active)
                        .map((f) => {
                          const p = priceFor(f);
                          return (
                            <p key={f.id}>
                              {f.format === "ebook" ? "E-book" : "Paperback"}: {inr(p.price)}
                              {p.price !== Number(f.mrp) && <span className="ml-1 text-xs text-muted-foreground line-through">{inr(Number(f.mrp))}</span>}
                              {Number(f.member_discount_percent) > Number(f.discount_percent) && <span className="ml-1.5 text-xs text-muted-foreground">Pro {inr(priceFor(f, true).price)}</span>}
                              {f.format === "ebook" && !f.file_name && <span className="ml-1.5 text-xs font-medium text-destructive">No file: not on sale</span>}
                            </p>
                          );
                        })}
                    </TableCell>
                    <TableCell className="text-sm">{sales[book.id] ?? 0}</TableCell>
                    <TableCell>
                      <Badge variant={book.status === "published" ? "default" : "secondary"}>{STATUS_LABEL[book.status]}</Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <CategoryManager bookCounts={bookCounts} />

        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Order alerts</CardTitle>
            <CardDescription>Every paid book order is emailed here (with the delivery address). The student gets their own email.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex-1 space-y-1.5">
              <Label htmlFor="ops-emails">Email addresses</Label>
              <Input id="ops-emails" value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="support@mentorle.in" />
            </div>
            <Button variant="outline" onClick={() => void saveEmails()}>
              Save
            </Button>
          </CardContent>
        </Card>
      </div>
    </AppLayout>
  );
};

export default AdminBooks;
