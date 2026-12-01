import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Loader2, Plus, Trash2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { db, slugify, useCategories, type Category } from "@/features/books/books";

// Admin → Books → Categories: the category tabs on mentorle.in/books, in this order. Rename (the web address part,
// ?category=…, stays the same so shared links keep working), reorder, add, delete. Deleting a category leaves its
// books without one. A book's category is chosen in the Books table or in the book's editor.

const NONE: Category[] = [];

export function CategoryManager({ bookCounts }: { bookCounts: Record<string, number> }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  // `data ?? NONE`, not `= []`: a new array each render would re-run the effect below forever while loading.
  const { data } = useCategories();
  const categories = data ?? NONE;
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [newLabel, setNewLabel] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => setLabels(Object.fromEntries(categories.map((c) => [c.slug, c.label]))), [categories]);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin", "resource-categories"] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "books"] });
  };
  const fail = (title: string) => toast({ title, variant: "destructive" });
  const failed = (error: { message: string }) => {
    console.error("Category save failed:", error.message);
    fail("Couldn't save. Please try again.");
  };

  const rename = async (category: Category) => {
    const label = (labels[category.slug] ?? "").trim();
    if (label === category.label) return;
    if (label.length < 2) {
      setLabels((all) => ({ ...all, [category.slug]: category.label }));
      return fail("Name needs at least 2 characters");
    }
    const { error } = await db.from("resource_categories").update({ label }).eq("slug", category.slug);
    if (error) return failed(error);
    toast({ title: "Category renamed" });
    refresh();
  };

  // Swap with the neighbour, then renumber everything 1…n so the order is always clean.
  const move = async (index: number, by: -1 | 1) => {
    const order = [...categories];
    const target = index + by;
    if (target < 0 || target >= order.length) return;
    [order[index], order[target]] = [order[target], order[index]];
    setBusy(true);
    const results = await Promise.all(order.map((c, i) => db.from("resource_categories").update({ sort_order: i + 1 }).eq("slug", c.slug)));
    setBusy(false);
    const error = results.find((r) => r.error)?.error;
    if (error) return failed(error);
    refresh();
  };

  const add = async () => {
    const label = newLabel.trim();
    const slug = slugify(label);
    if (label.length < 2 || !slug) return fail("Name needs at least 2 characters");
    if (categories.some((c) => c.slug === slug)) return fail("That category already exists");
    setBusy(true);
    const { error } = await db.from("resource_categories").insert({ slug, label, sort_order: categories.length + 1 });
    setBusy(false);
    if (error) return failed(error);
    setNewLabel("");
    toast({ title: "Category added" });
    refresh();
  };

  const remove = async (category: Category) => {
    const count = bookCounts[category.slug] ?? 0;
    const warning = count ? `${count} book${count === 1 ? "" : "s"} will be left without a category.` : "No books use it.";
    if (!window.confirm(`Delete "${category.label}"? ${warning}`)) return;
    const { error } = await db.from("resource_categories").delete().eq("slug", category.slug);
    if (error) return failed(error);
    toast({ title: "Category deleted" });
    refresh();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Categories</CardTitle>
        <CardDescription>The category tabs on mentorle.in/books, in this order (only categories with a published book show). Choose a book's category in the table above or in its editor.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {categories.length === 0 && <p className="text-sm text-muted-foreground">No categories yet.</p>}
        <ul className="divide-y rounded-md border">
          {categories.map((category, index) => (
            <li key={category.slug} className="flex flex-wrap items-center gap-2 p-2.5">
              <Input
                aria-label={`Name of ${category.label}`}
                value={labels[category.slug] ?? category.label}
                onChange={(e) => setLabels((all) => ({ ...all, [category.slug]: e.target.value }))}
                onBlur={() => void rename(category)}
                onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                maxLength={60}
                className="h-9 min-w-[10rem] flex-1"
              />
              <span className="w-20 text-xs text-muted-foreground">
                {bookCounts[category.slug] ?? 0} book{(bookCounts[category.slug] ?? 0) === 1 ? "" : "s"}
              </span>
              <div className="flex items-center gap-1">
                <Button type="button" variant="ghost" size="icon" className="h-8 w-8" disabled={busy || index === 0} onClick={() => void move(index, -1)} aria-label={`Move ${category.label} up`}>
                  <ArrowUp className="h-4 w-4" />
                </Button>
                <Button type="button" variant="ghost" size="icon" className="h-8 w-8" disabled={busy || index === categories.length - 1} onClick={() => void move(index, 1)} aria-label={`Move ${category.label} down`}>
                  <ArrowDown className="h-4 w-4" />
                </Button>
                <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-destructive hover:text-destructive" onClick={() => void remove(category)} aria-label={`Delete ${category.label}`}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input aria-label="New category name" placeholder="New category, e.g. System design" value={newLabel} onChange={(e) => setNewLabel(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void add()} maxLength={60} />
          <Button type="button" variant="outline" onClick={() => void add()} disabled={busy || !newLabel.trim()}>
            {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Plus className="mr-1.5 h-4 w-4" />} Add category
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
