import { useQuery } from "@tanstack/react-query";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";

// Books store (Admin → Books, Admin → Book orders; admin-only for now, mentor side in docs/FUTURE_MENTOR_RESOURCES.md). Tables from migration
// 20261128120000_resource_store (not in the generated types yet, hence the untyped client).
export const db = supabase as unknown as SupabaseClient;

export type FormatRow = {
  id: string;
  resource_id: string;
  format: "ebook" | "paperback";
  mrp: number;
  discount_percent: number;
  member_discount_percent: number;
  gst_percent: number;
  shipping_fee: number;
  file_name: string | null;
  is_active: boolean;
};

export type ResourceRow = {
  id: string;
  slug: string;
  title: string;
  blurb: string | null;
  description: string | null;
  category_slug: string | null;
  cover_path: string | null;
  mentor_id: string | null;
  author_name: string | null;
  mentor_share_percent: number;
  mou_reference: string | null;
  status: "draft" | "published" | "archived";
  featured: boolean;
  sort_order: number;
  resource_categories?: { label: string } | null;
  resource_formats: FormatRow[];
  mentor?: { full_name: string | null } | null;
};

export const STATUS_LABEL: Record<ResourceRow["status"], string> = { draft: "Draft", published: "Published", archived: "Archived" };
export const FORMAT_LABEL: Record<FormatRow["format"], string> = { ebook: "E-book", paperback: "Paperback" };

export const ORDER_STATUS: Record<string, { label: string; tone: "default" | "secondary" | "outline" | "destructive" }> = {
  pending_payment: { label: "Awaiting payment", tone: "outline" },
  failed: { label: "Payment failed", tone: "outline" },
  paid: { label: "Paid · to dispatch", tone: "default" },
  processing: { label: "Processing", tone: "default" },
  dispatched: { label: "Dispatched", tone: "secondary" },
  delivered: { label: "Delivered", tone: "secondary" },
  cancelled: { label: "Cancelled", tone: "destructive" },
  refunded: { label: "Refunded", tone: "destructive" },
};

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string;
export const coverUrl = (path: string | null) => (path ? `${supabaseUrl}/storage/v1/object/public/resource-covers/${path.split("/").map(encodeURIComponent).join("/")}` : null);

// Whole rupees without decimals, otherwise two places.
export const inr = (n: number) => {
  const value = Math.abs(Number(n));
  return `${Number(n) < 0 ? "−" : ""}₹${value.toLocaleString("en-IN", { minimumFractionDigits: value % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
};

// Mirrors the database's price_resource_format() for previews: the better discount, whole rupees, GST on top.
export function priceFor(f: Pick<FormatRow, "mrp" | "discount_percent" | "member_discount_percent" | "gst_percent" | "shipping_fee" | "format">, member = false) {
  const mrp = Number(f.mrp) || 0;
  const everyone = Number(f.discount_percent) || 0;
  const pro = Number(f.member_discount_percent) || 0;
  const discount = member && pro > everyone ? pro : everyone;
  const price = Math.round(mrp * (1 - discount / 100));
  const gst = Math.round(price * (Number(f.gst_percent) || 0)) / 100;
  const shipping = f.format === "paperback" ? Number(f.shipping_fee) || 0 : 0;
  return { mrp, discount, price, gst, shipping, total: price + gst + shipping };
}

export const slugify = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);

export type OrderEmail = "dispatched" | "delivered" | "cancelled" | "refunded";

// Tells the student about a change to their order (send-order-email checks that the caller is an admin).
export async function sendOrderEmail(orderId: string, type: OrderEmail) {
  const { error } = await supabase.functions.invoke("send-order-email", { body: { order_id: orderId, type } });
  if (error) throw error;
}

// Book categories (the tabs on mentorle.in/books), in the admin's order. Shared by the Books page and the editor.
export type Category = { slug: string; label: string; sort_order: number };
export const useCategories = () =>
  useQuery<Category[]>({
    queryKey: ["admin", "resource-categories"],
    queryFn: async () => {
      const { data, error } = await db.from("resource_categories").select("slug, label, sort_order").order("sort_order").order("label");
      if (error) throw error;
      return (data ?? []) as Category[];
    },
  });
