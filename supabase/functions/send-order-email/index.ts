// Book order emails (Brevo):
//   paid        → the student (confirmation; e-books: download from My orders), Mentorle's order inbox
//                 (store_settings.ops_emails, with the delivery address). Mentors get nothing for now (see
//                 docs/FUTURE_MENTOR_RESOURCES.md).
//   dispatched  → the student, with the courier and tracking link.
//   delivered / cancelled / refunded → the student.
// Called by the payment code as the system (service role) and by admins from the platform (their login).
// MAIL_SINK_URL (local only) sends to Mailpit instead of Brevo, so tests never email real people.
import { createClient } from "npm:@supabase/supabase-js@2.57.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const SENDER = { email: "noreply@mentorle.in", name: "Mentorle" };
const TYPES = ["paid", "dispatched", "delivered", "cancelled", "refunded"] as const;
type EmailType = (typeof TYPES)[number];

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const rupees = (n: number) => `₹${Number(n).toLocaleString("en-IN", { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
const formatName = (f: string) => (f === "ebook" ? "E-book" : f === "paperback" ? "Paperback" : f);

type Order = {
  id: string; order_number: string; status: string; fulfilment: string; subtotal: number; discount_amount: number; discount_label: string | null;
  gst_amount: number; shipping_fee: number; total: number; contact_name: string; contact_email: string; contact_phone: string | null;
  ship_name: string | null; ship_phone: string | null; ship_line1: string | null; ship_line2: string | null; ship_city: string | null; ship_state: string | null; ship_pincode: string | null;
  courier: string | null; tracking_number: string | null; tracking_url: string | null; payment_id: string | null; created_at: string;
  order_items: { title: string; format: string; quantity: number; mrp: number; unit_price: number }[];
};

async function send(to: { email: string; name?: string }, subject: string, html: string) {
  const sink = Deno.env.get("MAIL_SINK_URL");
  if (sink) {
    const res = await fetch(`${sink.replace(/\/$/, "")}/api/v1/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ From: { Email: SENDER.email, Name: SENDER.name }, To: [{ Email: to.email, Name: to.name ?? "" }], Subject: subject, HTML: html }),
    });
    if (!res.ok) throw new Error(`Mail sink ${res.status}: ${await res.text()}`);
    return;
  }
  const key = Deno.env.get("BREVO_API_KEY")?.trim();
  if (!key) throw new Error("BREVO_API_KEY not configured");
  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "Content-Type": "application/json", "api-key": key, accept: "application/json" },
    body: JSON.stringify({ sender: SENDER, to: [{ email: to.email, name: to.name || to.email }], subject, htmlContent: html }),
  });
  if (!res.ok) throw new Error(`Brevo ${res.status}: ${await res.text()}`);
}

// The site's look: ink text, Mentorle orange button, square corners.
const layout = (heading: string, intro: string, body: string, cta?: { label: string; url: string }, footer = "You're getting this because of an order on mentorle.in.") => `<!DOCTYPE html>
<html><head><meta charset="utf-8"/><title>${escapeHtml(heading)}</title></head>
<body style="margin:0;padding:0;background:#f3f3f3;font-family:Manrope,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#2b2b2b;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f3f3f3;padding:32px 16px;">
    <tr><td align="center">
      <table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #d5d5d5;">
        <tr><td style="padding:28px 28px 0;"><p style="margin:0 0 18px;font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:#686868;">Mentorle</p>
          <h1 style="margin:0 0 12px;font-size:22px;font-weight:600;color:#2b2b2b;">${escapeHtml(heading)}</h1>
          <p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:#2b2b2b;">${intro}</p></td></tr>
        <tr><td style="padding:0 28px;">${body}</td></tr>
        ${cta ? `<tr><td style="padding:8px 28px 28px;"><a href="${escapeHtml(cta.url)}" style="display:inline-block;background:#e8501b;color:#ffffff;text-decoration:none;padding:12px 22px;font-size:14px;">${escapeHtml(cta.label)}</a></td></tr>` : `<tr><td style="padding:0 0 20px;"></td></tr>`}
        <tr><td style="background:#f3f3f3;padding:14px 28px;font-size:12px;color:#686868;">${escapeHtml(footer)} Questions? Write to support@mentorle.in.</td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

const row = (label: string, value: string, strong = false) =>
  `<tr><td style="padding:6px 0;font-size:14px;color:#686868;">${escapeHtml(label)}</td><td style="padding:6px 0;font-size:14px;text-align:right;${strong ? "font-weight:600;color:#2b2b2b;" : "color:#2b2b2b;"}">${escapeHtml(value)}</td></tr>`;

function itemsTable(o: Order, { prices = true } = {}) {
  const items = o.order_items.map((i) => `<tr><td style="padding:10px 0;border-bottom:1px solid #eeeeee;font-size:15px;">${escapeHtml(i.title)}<br/><span style="font-size:13px;color:#686868;">${formatName(i.format)} · ${i.quantity} cop${i.quantity === 1 ? "y" : "ies"}</span></td>${prices ? `<td style="padding:10px 0;border-bottom:1px solid #eeeeee;text-align:right;font-size:15px;">${rupees(i.mrp * i.quantity)}</td>` : ""}</tr>`).join("");
  const totals = prices
    ? [
        Number(o.discount_amount) > 0 ? row(o.discount_label === "member" ? "Member discount" : "Discount", `−${rupees(o.discount_amount)}`) : "",
        Number(o.gst_amount) > 0 ? row("GST", rupees(o.gst_amount)) : "",
        o.fulfilment === "shipping" ? row("Shipping", Number(o.shipping_fee) > 0 ? rupees(o.shipping_fee) : "Free") : "",
        row("Total paid", rupees(o.total), true),
      ].join("")
    : "";
  return `<table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;">${items}</table>${totals ? `<table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px;">${totals}</table>` : ""}`;
}

const address = (o: Order) =>
  [o.ship_name, o.ship_line1, o.ship_line2, [o.ship_city, o.ship_state].filter(Boolean).join(", ") + (o.ship_pincode ? ` ${o.ship_pincode}` : ""), o.ship_phone && `Phone: ${o.ship_phone}`]
    .filter(Boolean)
    .map((line) => escapeHtml(String(line)))
    .join("<br/>");

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const auth = req.headers.get("Authorization") ?? "";
    const url = Deno.env.get("SUPABASE_URL")!;
    const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
    if (auth !== `Bearer ${service}`) {
      if (!auth.startsWith("Bearer ")) return json({ error: "Unauthorized" }, 401);
      const { data: userData } = await createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } }).auth.getUser();
      if (!userData?.user) return json({ error: "Unauthorized" }, 401);
      const { data: isAdmin } = await admin.rpc("has_role", { _user_id: userData.user.id, _role: "admin" });
      if (!isAdmin) return json({ error: "Only admins can send order emails" }, 403);
    }

    const { order_id, type } = (await req.json().catch(() => ({}))) as { order_id?: string; type?: EmailType };
    if (!order_id || !type || !TYPES.includes(type)) return json({ error: "order_id and a valid type are required" }, 400);
    const { data: o } = await admin
      .from("orders")
      .select("*, order_items(title, format, quantity, mrp, unit_price)")
      .eq("id", order_id)
      .maybeSingle<Order>();
    if (!o) return json({ error: "Order not found" }, 404);

    const site = (Deno.env.get("MENTEE_SITE_URL") ?? "https://mentorle.in").replace(/\/$/, "");
    const platform = (Deno.env.get("APP_URL") ?? "https://platform.mentorle.in").replace(/\/$/, "");
    const ordersUrl = `${site}/orders`;
    const first = o.order_items[0];
    const title = first?.title ?? "your order";
    const name = escapeHtml(o.contact_name.split(" ")[0] || "there");
    const sent: string[] = [];
    const deliver = async (to: { email: string; name?: string }, subject: string, html: string) => {
      await send(to, subject, html);
      sent.push(to.email);
    };

    if (type === "paid") {
      const digital = o.fulfilment === "digital";
      await deliver(
        { email: o.contact_email, name: o.contact_name },
        `Order confirmed: ${title} (${o.order_number})`,
        layout(
          "Thanks, your order is confirmed",
          digital
            ? `Hi ${name}, your payment went through. Your e-book is ready: download it any time from My orders on mentorle.in.`
            : `Hi ${name}, your payment went through. We'll pack and dispatch your book soon, and email you the tracking link as soon as it's on its way.`,
          `<p style="margin:0 0 8px;font-size:13px;color:#686868;">Order ${escapeHtml(o.order_number)}</p>${itemsTable(o)}${digital ? "" : `<p style="margin:0 0 6px;font-size:13px;color:#686868;">Delivering to</p><p style="margin:0 0 20px;font-size:14px;line-height:1.5;">${address(o)}</p>`}`,
          { label: digital ? "Download your e-book" : "View your order", url: ordersUrl },
        ),
      );
      const { data: settings } = await admin.from("store_settings").select("ops_emails").maybeSingle();
      for (const email of (settings?.ops_emails as string[] | null) ?? ["support@mentorle.in"]) {
        await deliver(
          { email, name: "Mentorle orders" },
          `New order ${o.order_number}: ${title} (${formatName(first?.format ?? "")}) · ${rupees(o.total)}`,
          layout(
            `New order ${o.order_number}`,
            digital ? "An e-book was bought. It's delivered automatically: nothing to dispatch." : "A paperback was bought. Dispatch it and add the tracking link in the admin panel.",
            `${itemsTable(o)}<p style="margin:0 0 6px;font-size:13px;color:#686868;">Student</p><p style="margin:0 0 16px;font-size:14px;line-height:1.5;">${escapeHtml(o.contact_name)}<br/>${escapeHtml(o.contact_email)}${o.contact_phone ? `<br/>${escapeHtml(o.contact_phone)}` : ""}</p>${digital ? "" : `<p style="margin:0 0 6px;font-size:13px;color:#686868;">Ship to</p><p style="margin:0 0 20px;font-size:14px;line-height:1.5;">${address(o)}</p>`}`,
            { label: "Open in the admin panel", url: `${platform}/admin/book-orders?order=${o.id}` },
            "Order alert for the Mentorle team.",
          ),
        );
      }
    } else {
      const copy: Record<Exclude<EmailType, "paid">, { subject: string; heading: string; intro: string; cta: string }> = {
        dispatched: {
          subject: `Your book is on its way (${o.order_number})`,
          heading: "Your book is on its way",
          intro: `Hi ${name}, ${escapeHtml(title)} has been dispatched${o.courier ? ` with ${escapeHtml(o.courier)}` : ""}.${o.tracking_number ? ` Tracking number: <strong>${escapeHtml(o.tracking_number)}</strong>.` : ""}`,
          cta: o.tracking_url ? "Track your parcel" : "View your order",
        },
        delivered: { subject: `Delivered: ${title} (${o.order_number})`, heading: "Your order was delivered", intro: `Hi ${name}, your order ${escapeHtml(o.order_number)} has been delivered. Happy reading!`, cta: "View your order" },
        cancelled: { subject: `Order cancelled (${o.order_number})`, heading: "Your order was cancelled", intro: `Hi ${name}, your order ${escapeHtml(o.order_number)} for ${escapeHtml(title)} was cancelled. If you were charged, we'll refund you.`, cta: "View your order" },
        refunded: { subject: `Refund issued (${o.order_number})`, heading: "We've refunded your order", intro: `Hi ${name}, we've refunded ${rupees(o.total)} for order ${escapeHtml(o.order_number)}. It can take 5–7 working days to reach your account.`, cta: "View your order" },
      };
      const c = copy[type];
      await deliver(
        { email: o.contact_email, name: o.contact_name },
        c.subject,
        layout(c.heading, c.intro, itemsTable(o, { prices: false }), { label: c.cta, url: type === "dispatched" && o.tracking_url ? o.tracking_url : ordersUrl }),
      );
    }

    await admin.from("order_events").insert({ order_id: o.id, type: "email_sent", detail: `${type} email to ${sent.join(", ")}`, visible_to_customer: false });
    return json({ sent });
  } catch (e) {
    console.error("send-order-email", e);
    return json({ error: e instanceof Error ? e.message : "Couldn't send the email" }, 500);
  }
});
