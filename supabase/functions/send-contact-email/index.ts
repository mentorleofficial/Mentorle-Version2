// Copies a new contact message (mentorle.in /contact) to Mentorle's support inbox, with Reply-To set to the sender
// so the team can answer straight from their email. Called by the site right after submit_contact_message() with
// { message_id }. Public on purpose (the sender isn't signed in), and safe that way: it only ever writes to our own
// inbox, sends each message once (emailed_at), and only for messages created in the last hour.
// SUPPORT_EMAIL overrides the inbox (default support@mentorle.in). MAIL_SINK_URL (local only) sends to Mailpit.
import { createClient } from "npm:@supabase/supabase-js@2.57.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const SENDER = { email: "noreply@mentorle.in", name: "Mentorle" };
const ENQUIRY: Record<string, string> = {
  students: "Students & Learners",
  mentors: "Mentors & Industry Professionals",
  universities: "Universities & Educational Institutions",
  partnerships: "Business & Strategic Partnerships",
  general: "General Enquiries",
};

type Message = { id: string; name: string; email: string; phone: string | null; enquiry_type: string; subject: string; message: string; user_id: string | null; emailed_at: string | null; created_at: string };

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

async function send(to: string, replyTo: { email: string; name: string }, subject: string, html: string) {
  const sink = Deno.env.get("MAIL_SINK_URL");
  if (sink) {
    const res = await fetch(`${sink.replace(/\/$/, "")}/api/v1/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ From: { Email: SENDER.email, Name: SENDER.name }, To: [{ Email: to }], ReplyTo: [{ Email: replyTo.email, Name: replyTo.name }], Subject: subject, HTML: html }),
    });
    if (!res.ok) throw new Error(`Mail sink ${res.status}: ${await res.text()}`);
    return;
  }
  const key = Deno.env.get("BREVO_API_KEY")?.trim();
  if (!key) throw new Error("BREVO_API_KEY not configured");
  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "Content-Type": "application/json", "api-key": key, accept: "application/json" },
    body: JSON.stringify({ sender: SENDER, to: [{ email: to }], replyTo: replyTo, subject, htmlContent: html }),
  });
  if (!res.ok) throw new Error(`Brevo ${res.status}: ${await res.text()}`);
}

const row = (label: string, value: string) =>
  `<tr><td style="padding:6px 0;font-size:13px;color:#686868;width:120px;vertical-align:top;">${escapeHtml(label)}</td><td style="padding:6px 0;font-size:14px;color:#2b2b2b;">${value}</td></tr>`;

// The site's look (as the order emails): ink text, Mentorle orange button, square corners.
const layout = (m: Message, adminUrl: string) => `<!DOCTYPE html>
<html><head><meta charset="utf-8"/><title>${escapeHtml(m.subject)}</title></head>
<body style="margin:0;padding:0;background:#f3f3f3;font-family:Manrope,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#2b2b2b;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f3f3f3;padding:32px 16px;">
    <tr><td align="center">
      <table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #d5d5d5;">
        <tr><td style="padding:28px 28px 0;"><p style="margin:0 0 18px;font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:#686868;">Mentorle · Contact form</p>
          <h1 style="margin:0 0 16px;font-size:22px;font-weight:600;color:#2b2b2b;">${escapeHtml(m.subject)}</h1>
          <table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px;border-top:1px solid #eeeeee;border-bottom:1px solid #eeeeee;">
            ${row("From", `${escapeHtml(m.name)} &lt;<a href="mailto:${escapeHtml(m.email)}" style="color:#2b2b2b;">${escapeHtml(m.email)}</a>&gt;`)}
            ${m.phone ? row("Phone", escapeHtml(m.phone)) : ""}
            ${row("Enquiry", escapeHtml(ENQUIRY[m.enquiry_type] ?? m.enquiry_type))}
            ${row("Account", m.user_id ? "Signed in on mentorle.in" : "Not signed in")}
          </table>
          <p style="margin:0 0 22px;font-size:15px;line-height:1.6;color:#2b2b2b;white-space:pre-line;">${escapeHtml(m.message)}</p></td></tr>
        <tr><td style="padding:0 28px 28px;"><a href="${escapeHtml(adminUrl)}" style="display:inline-block;background:#e8501b;color:#ffffff;text-decoration:none;padding:12px 22px;font-size:14px;">Open in the admin panel</a></td></tr>
        <tr><td style="background:#f3f3f3;padding:14px 28px;font-size:12px;color:#686868;">Reply to this email to answer ${escapeHtml(m.name.split(" ")[0] || "them")} directly. Then mark it replied in Admin → Messages.</td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
    const { message_id } = (await req.json().catch(() => ({}))) as { message_id?: string };
    if (!message_id || !/^[0-9a-f-]{36}$/i.test(message_id)) return json({ error: "message_id is required" }, 400);

    const { data: m } = await admin.from("contact_messages").select("*").eq("id", message_id).maybeSingle<Message>();
    if (!m) return json({ error: "Message not found" }, 404);
    if (m.emailed_at) return json({ sent: false, reason: "already_sent" });
    if (Date.now() - new Date(m.created_at).getTime() > 60 * 60 * 1000) return json({ sent: false, reason: "too_old" });

    // Claim it first, so two calls at once can't both send.
    const { data: claimed } = await admin.from("contact_messages").update({ emailed_at: new Date().toISOString() }).eq("id", m.id).is("emailed_at", null).select("id");
    if (!claimed?.length) return json({ sent: false, reason: "already_sent" });

    const inbox = Deno.env.get("SUPPORT_EMAIL")?.trim() || "support@mentorle.in";
    const platform = (Deno.env.get("APP_URL") ?? "https://platform.mentorle.in").replace(/\/$/, "");
    try {
      await send(inbox, { email: m.email, name: m.name }, `[Contact] ${m.subject}`, layout(m, `${platform}/admin/messages?message=${m.id}`));
    } catch (error) {
      // Let a retry send it; the message itself is saved and admins were notified in the panel either way.
      await admin.from("contact_messages").update({ emailed_at: null }).eq("id", m.id);
      throw error;
    }
    return json({ sent: true, to: inbox });
  } catch (error) {
    console.error("send-contact-email failed:", error);
    return json({ error: "Couldn't send the email" }, 500);
  }
});
