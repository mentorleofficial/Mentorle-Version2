import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, FileText, Loader2, Upload, Wand2 } from "lucide-react";
import AppLayout from "@/components/AppLayout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { coverUrl, db, FORMAT_LABEL, inr, priceFor, slugify, useCategories, type FormatRow, type ResourceRow } from "@/features/books/books";

// Admin → Books → one book. Details and cover, the formats it's sold in (each with MRP, discount for everyone,
// discount for Pro members, GST, and shipping or free shipping for paperbacks; the e-book file) and whether it's
// listed. A live preview shows what students pay. (resources.mentor_share_percent / mou_reference are kept for the
// later "mentors upload resources" feature and aren't edited here.)

type FormatDraft = { id?: string; enabled: boolean; mrp: string; discount: string; memberDiscount: string; gst: string; shipping: string; freeShipping: boolean; fileName: string | null };
const emptyFormat = (format: FormatRow["format"]): FormatDraft => ({ enabled: format === "ebook", mrp: "", discount: "0", memberDiscount: "0", gst: "0", shipping: format === "paperback" ? "60" : "0", freeShipping: false, fileName: null });
const NO_MENTOR = "none";
const NEW_CATEGORY = "__new";

// A short message under a field that needs fixing (shown after the first Save, and updated as the admin types).
const FieldError = ({ message }: { message?: string }) => (message ? <p className="text-xs text-destructive">{message}</p> : null);
const invalidClass = (message?: string) => (message ? "border-destructive focus-visible:ring-destructive" : "");

const AdminBookEditor = () => {
  const { id = "new" } = useParams();
  const isNew = id === "new";
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const { data: book, isLoading } = useQuery<ResourceRow | null>({
    queryKey: ["admin", "book", id],
    enabled: !isNew,
    queryFn: async () => {
      const { data, error } = await db.from("resources").select("*, resource_formats(*)").eq("id", id).maybeSingle();
      if (error) throw error;
      return data as ResourceRow | null;
    },
  });
  const { data: categories = [] } = useCategories();
  const { data: mentors = [] } = useQuery<{ id: string; full_name: string | null; email: string | null }[]>({
    queryKey: ["admin", "mentor-accounts"],
    queryFn: async () => {
      const { data: roles, error } = await db.from("user_roles").select("user_id").eq("role", "mentor");
      if (error) throw error;
      const ids = (roles ?? []).map((r: { user_id: string }) => r.user_id);
      if (!ids.length) return [];
      const { data: users } = await db.from("users").select("id, full_name, email").in("id", ids).order("full_name");
      return (users ?? []) as { id: string; full_name: string | null; email: string | null }[];
    },
  });

  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [blurb, setBlurb] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("");
  const [newCategory, setNewCategory] = useState("");
  const [mentorId, setMentorId] = useState(NO_MENTOR);
  const [authorName, setAuthorName] = useState("");
  const [status, setStatus] = useState<ResourceRow["status"]>("draft");
  const [featured, setFeatured] = useState(false);
  const [sortOrder, setSortOrder] = useState("0");
  const [coverPath, setCoverPath] = useState<string | null>(null);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [formats, setFormats] = useState<Record<FormatRow["format"], FormatDraft>>({ ebook: emptyFormat("ebook"), paperback: emptyFormat("paperback") });
  const [ebookFile, setEbookFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);

  useEffect(() => {
    if (!book) return;
    setTitle(book.title);
    setSlug(book.slug);
    setSlugTouched(true);
    setBlurb(book.blurb ?? "");
    setDescription(book.description ?? "");
    setCategory(book.category_slug ?? "");
    setMentorId(book.mentor_id ?? NO_MENTOR);
    setAuthorName(book.author_name ?? "");
    setStatus(book.status);
    setFeatured(book.featured);
    setSortOrder(String(book.sort_order));
    setCoverPath(book.cover_path);
    const next = { ebook: emptyFormat("ebook"), paperback: emptyFormat("paperback") };
    next.ebook.enabled = false;
    for (const f of book.resource_formats) {
      next[f.format] = {
        id: f.id,
        enabled: f.is_active,
        mrp: String(Number(f.mrp)),
        discount: String(Number(f.discount_percent)),
        memberDiscount: String(Number(f.member_discount_percent)),
        gst: String(Number(f.gst_percent)),
        shipping: String(Number(f.shipping_fee)),
        freeShipping: f.format === "paperback" && Number(f.shipping_fee) === 0,
        fileName: f.file_name,
      };
    }
    setFormats(next);
  }, [book]);

  useEffect(() => {
    if (!slugTouched) setSlug(slugify(title));
  }, [title, slugTouched]);

  const coverPreview = useMemo(() => (coverFile ? URL.createObjectURL(coverFile) : coverUrl(coverPath)), [coverFile, coverPath]);
  const setFormat = (format: FormatRow["format"], patch: Partial<FormatDraft>) => setFormats((all) => ({ ...all, [format]: { ...all[format], ...patch } }));

  const numberIn = (value: string, min: number, max: number) => {
    const n = Number(value);
    return value.trim() !== "" && Number.isFinite(n) && n >= min && n <= max;
  };

  const validate = () => {
    const e: Record<string, string> = {};
    if (title.trim().length < 2) e.title = "Add a title";
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) e.slug = "Use lowercase letters, numbers and dashes";
    const enabled = (Object.keys(formats) as FormatRow["format"][]).filter((f) => formats[f].enabled);
    if (!enabled.length) e.formats = "Turn on at least one format";
    for (const f of enabled) {
      const d = formats[f];
      if (!numberIn(d.mrp, 1, 1_000_000)) e[`${f}-mrp`] = "Enter the MRP";
      if (!numberIn(d.discount, 0, 100)) e[`${f}-discount`] = "0 to 100";
      if (!numberIn(d.memberDiscount, 0, 100)) e[`${f}-pro`] = "0 to 100";
      if (!numberIn(d.gst, 0, 100)) e[`${f}-gst`] = "0 to 100";
      if (f === "paperback" && !d.freeShipping && !numberIn(d.shipping, 0, 100_000)) e.shipping = "Enter a fee, or choose free shipping";
    }
    if (category === NEW_CATEGORY && newCategory.trim().length < 2) e["new-category"] = "Name the new category";
    if (mentorId === NO_MENTOR && authorName.trim().length < 2) e.author = "Choose a mentor above, or enter the author's name";
    if (status === "published" && !coverPath && !coverFile) e.cover = "Add a cover to publish";
    if (status === "published" && formats.ebook.enabled && !formats.ebook.fileName && !ebookFile) e["ebook-file"] = "Upload the e-book file to publish";
    return e;
  };
  const errors = showErrors ? validate() : {};

  const save = async () => {
    const found = validate();
    const first = Object.keys(found)[0];
    if (first) {
      setShowErrors(true);
      toast({ title: "Please fix the highlighted fields", variant: "destructive" });
      const field = document.getElementById(first);
      field?.scrollIntoView({ behavior: "smooth", block: "center" });
      if (field instanceof HTMLInputElement) field.focus({ preventScroll: true });
      return;
    }

    setSaving(true);
    try {
      let categorySlug: string | null = category || null;
      if (category === NEW_CATEGORY) {
        categorySlug = slugify(newCategory);
        const { error } = await db.from("resource_categories").upsert({ slug: categorySlug, label: newCategory.trim(), sort_order: categories.length + 1 }, { onConflict: "slug" });
        if (error) throw error;
      }
      let path = coverPath;
      if (coverFile) {
        const ext = coverFile.type === "image/png" ? "png" : coverFile.type === "image/jpeg" ? "jpg" : "webp";
        path = `${slug}-${Date.now()}.${ext}`;
        const { error } = await db.storage.from("resource-covers").upload(path, coverFile, { contentType: coverFile.type, upsert: true });
        if (error) throw error;
      }
      const row = {
        slug,
        kind: "book",
        title: title.trim(),
        blurb: blurb.trim() || null,
        description: description.trim() || null,
        category_slug: categorySlug,
        cover_path: path,
        mentor_id: mentorId === NO_MENTOR ? null : mentorId,
        author_name: authorName.trim() || null,
        status,
        featured,
        sort_order: Number(sortOrder) || 0,
      };
      const saved = isNew
        ? await db.from("resources").insert(row).select("id").single()
        : await db.from("resources").update(row).eq("id", id).select("id").single();
      if (saved.error) throw saved.error;
      const resourceId = (saved.data as { id: string }).id;

      for (const f of Object.keys(formats) as FormatRow["format"][]) {
        const d = formats[f];
        if (!d.id && !d.enabled) continue;
        const values = {
          resource_id: resourceId,
          format: f,
          mrp: Number(d.mrp) || 1,
          discount_percent: Number(d.discount) || 0,
          member_discount_percent: Number(d.memberDiscount) || 0,
          gst_percent: Number(d.gst) || 0,
          shipping_fee: f === "paperback" && !d.freeShipping ? Number(d.shipping) || 0 : 0,
          is_active: d.enabled,
        };
        const result = d.id ? await db.from("resource_formats").update(values).eq("id", d.id).select("id").single() : await db.from("resource_formats").insert(values).select("id").single();
        if (result.error) throw result.error;
        const formatId = (result.data as { id: string }).id;
        if (f === "ebook" && ebookFile) {
          const name = ebookFile.name.replace(/[^\w.\- ]+/g, "").replace(/\s+/g, "-").slice(-120) || "ebook.pdf";
          const { error } = await db.storage.from("resource-files").upload(`${formatId}/${name}`, ebookFile, { contentType: ebookFile.type || "application/pdf", upsert: true });
          if (error) throw error;
          const { error: nameError } = await db.from("resource_formats").update({ file_name: name }).eq("id", formatId);
          if (nameError) throw nameError;
        }
      }

      toast({ title: isNew ? "Book added" : "Changes saved" });
      await queryClient.invalidateQueries({ queryKey: ["admin", "books"] });
      if (category === NEW_CATEGORY) await queryClient.invalidateQueries({ queryKey: ["admin", "resource-categories"] });
      await queryClient.invalidateQueries({ queryKey: ["admin", "book", resourceId] });
      setCoverFile(null);
      setEbookFile(null);
      navigate(`/admin/books/${resourceId}`, { replace: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String((error as { message?: string })?.message ?? error);
      console.error("Book save failed:", message);
      toast({ title: /duplicate key.*slug/i.test(message) ? "This web address is already taken" : "Couldn't save. Please try again.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  if (!isNew && isLoading)
    return (
      <AppLayout>
        <div className="flex items-center gap-2 py-16 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading the book…
        </div>
      </AppLayout>
    );


  return (
    <AppLayout>
      <div className="mx-auto w-full max-w-4xl space-y-6 2xl:max-w-7xl">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <Link to="/admin/books" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
              <ArrowLeft className="h-4 w-4" /> Books
            </Link>
            <h1 className="mt-1 font-serif text-2xl">{isNew ? "Add a book" : title || "Book"}</h1>
          </div>
          <div className="flex items-center gap-2">
            {!isNew && status === "published" && (
              <Button variant="outline" asChild>
                <a href={`${import.meta.env.VITE_MENTEE_SITE_URL ?? "https://mentorle.in"}/books/${slug}`} target="_blank" rel="noreferrer">
                  View on mentorle.in
                </a>
              </Button>
            )}
            <Button onClick={() => void save()} disabled={saving}>
              {saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />} {isNew ? "Add book" : "Save changes"}
            </Button>
          </div>
        </div>

        {/* One column; on very wide screens the details and prices on the left, the listing beside them. */}
        <div className="grid gap-6 2xl:grid-cols-[minmax(0,1fr)_24rem] 2xl:items-start">
        <div className="min-w-0 space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Details</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_11rem]">
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="title">Title</Label>
                <Input id="title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} aria-invalid={!!errors.title} className={invalidClass(errors.title)} />
                <FieldError message={errors.title} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="slug">Web address</Label>
                <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                  <span className="shrink-0">mentorle.in/books/</span>
                  <Input id="slug" aria-invalid={!!errors.slug} className={`min-w-[10rem] flex-1 ${invalidClass(errors.slug)}`} value={slug} onChange={(e) => { setSlugTouched(true); setSlug(slugify(e.target.value)); }} />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!title.trim()}
                    onClick={() => {
                      setSlug(slugify(title));
                      // A new book's address then follows the title again; an existing one is set once.
                      setSlugTouched(!isNew);
                    }}
                  >
                    <Wand2 className="mr-1.5 h-4 w-4" /> Generate from title
                  </Button>
                </div>
                <FieldError message={errors.slug} />
                {book?.status === "published" && slug !== book.slug && (
                  <p className="text-xs text-amber-700">This book is live: changing its address breaks links already shared (mentorle.in/books/{book.slug}).</p>
                )}
              </div>
              <div className="grid gap-4 sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>Category</Label>
                  <Select value={category} onValueChange={setCategory}>
                    <SelectTrigger>
                      <SelectValue placeholder="Choose" />
                    </SelectTrigger>
                    <SelectContent>
                      {categories.map((c) => (
                        <SelectItem key={c.slug} value={c.slug}>
                          {c.label}
                        </SelectItem>
                      ))}
                      <SelectItem value={NEW_CATEGORY}>+ New category</SelectItem>
                    </SelectContent>
                  </Select>
                  {category === NEW_CATEGORY && (
                    <>
                      <Input id="new-category" placeholder="Category name" value={newCategory} onChange={(e) => setNewCategory(e.target.value)} maxLength={60} aria-invalid={!!errors["new-category"]} className={invalidClass(errors["new-category"])} />
                      <FieldError message={errors["new-category"]} />
                    </>
                  )}
                </div>
                <div className="space-y-1.5">
                  <Label>Mentor (author)</Label>
                  <Select value={mentorId} onValueChange={setMentorId}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_MENTOR}>No mentor account</SelectItem>
                      {mentors.map((m) => (
                        <SelectItem key={m.id} value={m.id}>
                          {m.full_name ?? m.email}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="author">Author name {mentorId !== NO_MENTOR && <span className="font-normal text-muted-foreground">(optional: the mentor's name is used)</span>}</Label>
                <Input id="author" value={authorName} onChange={(e) => setAuthorName(e.target.value)} maxLength={120} aria-invalid={!!errors.author} className={invalidClass(errors.author)} />
                <FieldError message={errors.author} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="blurb">Short line for the card</Label>
                <Input id="blurb" value={blurb} onChange={(e) => setBlurb(e.target.value)} maxLength={200} placeholder="Prepare for Android developer interviews." />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="description">Description</Label>
                <Textarea id="description" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={5000} rows={4} />
              </div>
            </div>
            <div className="w-full max-w-[11rem] space-y-2">
              <Label>Cover</Label>
              <div id="cover" className={`flex aspect-[3/4] items-center justify-center border bg-muted/40 p-3 ${errors.cover ? "border-destructive" : ""}`}>
                {coverPreview ? <img src={coverPreview} alt="" className="max-h-full w-auto shadow-md" /> : <span className="text-xs text-muted-foreground">No cover</span>}
              </div>
              <Label className="flex cursor-pointer items-center justify-center gap-1.5 rounded-md border px-3 py-2 text-sm font-normal hover:bg-muted">
                <Upload className="h-4 w-4" /> {coverPreview ? "Replace" : "Upload"}
                <input type="file" accept="image/webp,image/png,image/jpeg" className="sr-only" onChange={(e) => setCoverFile(e.target.files?.[0] ?? null)} />
              </Label>
              <FieldError message={errors.cover} />
              <p className="text-xs text-muted-foreground">WebP, PNG or JPG, portrait, under 5 MB.</p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Formats & prices</CardTitle>
            <CardDescription>"Discount" is for everyone; "Pro discount" is for students with an active Mentorle plan. A student gets the bigger of the two, not both. GST is added on top of the discounted price; leave it at 0 for none.</CardDescription>
          </CardHeader>
          <CardContent id="formats" className="space-y-4">
            <FieldError message={errors.formats} />
            {(["ebook", "paperback"] as const).map((f) => {
              const d = formats[f];
              const preview = priceFor({ format: f, mrp: Number(d.mrp), discount_percent: Number(d.discount), member_discount_percent: Number(d.memberDiscount), gst_percent: Number(d.gst), shipping_fee: d.freeShipping ? 0 : Number(d.shipping) });
              const pro = priceFor({ format: f, mrp: Number(d.mrp), discount_percent: Number(d.discount), member_discount_percent: Number(d.memberDiscount), gst_percent: Number(d.gst), shipping_fee: d.freeShipping ? 0 : Number(d.shipping) }, true);
              return (
                <div key={f} className={`rounded-md border p-4 ${d.enabled ? "" : "bg-muted/30"}`}>
                  <div className="flex items-center justify-between gap-3">
                    <Label htmlFor={`${f}-on`} className="text-base">
                      {FORMAT_LABEL[f]}
                    </Label>
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      {d.enabled ? "On sale" : "Not sold"}
                      <Switch id={`${f}-on`} checked={d.enabled} onCheckedChange={(enabled) => setFormat(f, { enabled })} />
                    </div>
                  </div>
                  {d.enabled && (
                    <>
                      <div className="mt-4 grid grid-cols-2 items-start gap-4 xl:grid-cols-4">
                        <div className="space-y-1.5">
                          <Label htmlFor={`${f}-mrp`}>MRP (₹)</Label>
                          <Input id={`${f}-mrp`} inputMode="decimal" value={d.mrp} onChange={(e) => setFormat(f, { mrp: e.target.value })} aria-invalid={!!errors[`${f}-mrp`]} className={invalidClass(errors[`${f}-mrp`])} />
                          <FieldError message={errors[`${f}-mrp`]} />
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor={`${f}-discount`}>Discount (%)</Label>
                          <Input id={`${f}-discount`} inputMode="decimal" value={d.discount} onChange={(e) => setFormat(f, { discount: e.target.value })} aria-invalid={!!errors[`${f}-discount`]} className={invalidClass(errors[`${f}-discount`])} />
                          <FieldError message={errors[`${f}-discount`]} />
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor={`${f}-pro`}>Pro discount (%)</Label>
                          <Input id={`${f}-pro`} inputMode="decimal" value={d.memberDiscount} onChange={(e) => setFormat(f, { memberDiscount: e.target.value })} aria-invalid={!!errors[`${f}-pro`]} className={invalidClass(errors[`${f}-pro`])} />
                          <FieldError message={errors[`${f}-pro`]} />
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor={`${f}-gst`}>GST (%)</Label>
                          <Input id={`${f}-gst`} inputMode="decimal" value={d.gst} onChange={(e) => setFormat(f, { gst: e.target.value })} aria-invalid={!!errors[`${f}-gst`]} className={invalidClass(errors[`${f}-gst`])} />
                          <FieldError message={errors[`${f}-gst`]} />
                        </div>
                      </div>
                      {f === "paperback" ? (
                        <div className="mt-4 flex flex-wrap items-start gap-4">
                          <div className="w-40 space-y-1.5">
                            <Label htmlFor="shipping">Shipping fee (₹)</Label>
                            <Input id="shipping" inputMode="decimal" value={d.freeShipping ? "0" : d.shipping} disabled={d.freeShipping} onChange={(e) => setFormat(f, { shipping: e.target.value })} aria-invalid={!!errors.shipping} className={invalidClass(errors.shipping)} />
                            <FieldError message={errors.shipping} />
                          </div>
                          <label className="flex items-center gap-2 pt-8 text-sm">
                            <Switch checked={d.freeShipping} onCheckedChange={(freeShipping) => setFormat(f, { freeShipping })} /> Free shipping
                          </label>
                        </div>
                      ) : (
                        <div id="ebook-file" className="mt-4 flex flex-wrap items-center gap-3 text-sm">
                          <span className="flex min-w-[12rem] flex-1 items-start gap-2">
                            <FileText className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                            <span className={ebookFile || d.fileName ? "" : "text-destructive"}>
                              {ebookFile ? `${ebookFile.name} (uploads when you save)` : d.fileName ?? "No e-book file yet. Upload it before publishing: the e-book isn't sold without it."}
                            </span>
                          </span>
                          <Label className={`flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-3 py-1.5 font-normal hover:bg-muted ${errors["ebook-file"] ? "border-destructive text-destructive" : ""}`}>
                            <Upload className="h-4 w-4" /> {d.fileName ? "Replace file" : "Upload PDF or EPUB"}
                            <input type="file" accept="application/pdf,application/epub+zip,.pdf,.epub" className="sr-only" onChange={(e) => setEbookFile(e.target.files?.[0] ?? null)} />
                          </Label>
                        </div>
                      )}
                      {Number(d.mrp) > 0 && (
                        <p className="mt-4 rounded-md bg-muted/50 px-3 py-2 text-sm">
                          Students pay <strong>{inr(preview.total)}</strong>
                          {preview.gst > 0 && ` (incl. ${inr(preview.gst)} GST)`}
                          {f === "paperback" && (preview.shipping > 0 ? ` with ${inr(preview.shipping)} shipping` : " with free shipping")}
                          {pro.total < preview.total && (
                            <>
                              {" "}
                              · Pro members pay <strong>{inr(pro.total)}</strong>
                            </>
                          )}
                        </p>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </CardContent>
        </Card>
        </div>

        <div className="space-y-6 2xl:sticky 2xl:top-6">

        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Listing</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Status</Label>
              <Select value={status} onValueChange={(v) => setStatus(v as ResourceRow["status"])}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="draft">Draft (hidden)</SelectItem>
                  <SelectItem value="published">Published</SelectItem>
                  <SelectItem value="archived">Archived (hidden)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="order">Position</Label>
              <Input id="order" inputMode="numeric" value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} />
            </div>
            <label className="flex items-center gap-2 self-end pb-2 text-sm sm:col-span-2 lg:col-span-1 2xl:col-span-2">
              <Switch checked={featured} onCheckedChange={setFeatured} /> Featured on the homepage
            </label>
          </CardContent>
        </Card>
        </div>
        </div>

        <div className="flex justify-end pb-6">
          <Button onClick={() => void save()} disabled={saving}>
            {saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />} {isNew ? "Add book" : "Save changes"}
          </Button>
        </div>
      </div>
    </AppLayout>
  );
};

export default AdminBookEditor;
