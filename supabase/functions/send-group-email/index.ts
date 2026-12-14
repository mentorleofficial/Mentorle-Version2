// Emails a group's members after the mentor moves or cancels a date (move_group_date / cancel_group_date mark
// offering_schedule.email_pending). One email per member, sent in small batches so large groups don't time out;
// the bell notification is already there from the database.
//
// { offeringId }   called by the platform right after a change, as the mentor or an admin. Sends every pending
//                  date of that group once (it claims email_pending before sending).
import { createClient } from "npm:@supabase/supabase-js@2.57.0";
import { calendarFile, dayLabel, escapeHtml, layout, menteeSiteUrl, sendEmail } from "../_shared/email.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const BATCH = 8;

type DateRow = { id: string; idx: number; starts_at: string; previous_starts_at: string | null; updated_at: string; status: string; meeting_url: string; email_pending: "moved" | "cancelled" };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Not signed in" }, 401);
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const body = (await req.json().catch(() => ({}))) as { offeringId?: unknown };
    if (typeof body.offeringId !== "string") return json({ error: "Missing offeringId" }, 400);

    const userClient = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
    const { data: auth } = await userClient.auth.getUser();
    const uid = auth?.user?.id;
    if (!uid) return json({ error: "Not signed in" }, 401);

    const admin = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: offering } = await admin
      .from("mentorship_offerings")
      .select("id, title, mentor_id, duration_minutes, schedule_mode")
      .eq("id", body.offeringId)
      .maybeSingle();
    if (!offering || offering.schedule_mode !== "fixed") return json({ error: "Group not found" }, 404);
    if (offering.mentor_id !== uid) {
      const { data: roles } = await admin.from("user_roles").select("role").eq("user_id", uid);
      if (!(roles ?? []).some((r) => r.role === "admin")) return json({ error: "Group not found" }, 404);
    }

    // Claim the pending dates so a second call doesn't send them again.
    const { data: pending } = await admin.from("offering_schedule").select("id, email_pending").eq("offering_id", offering.id).not("email_pending", "is", null);
    const claimed: DateRow[] = [];
    for (const p of pending ?? []) {
      const { data } = await admin
        .from("offering_schedule")
        .update({ email_pending: null })
        .eq("id", p.id)
        .eq("email_pending", p.email_pending)
        .select("id, idx, starts_at, previous_starts_at, updated_at, status, meeting_url")
        .maybeSingle();
      if (data) claimed.push({ ...(data as Omit<DateRow, "email_pending">), email_pending: p.email_pending });
    }
    if (!claimed.length) return json({ ok: true, sent: 0 });

    const title = String(offering.title ?? "Group").trim() || "Group";
    const { data: mentor } = await admin.from("users").select("full_name").eq("id", offering.mentor_id).maybeSingle();
    const mentorName = String(mentor?.full_name ?? "your mentor").trim();
    const endOf = (iso: string) => new Date(Date.parse(iso) + offering.duration_minutes * 60_000).toISOString();
    let sent = 0;

    for (const date of claimed) {
      const moved = date.email_pending === "moved";
      // Moved: members still booked on it. Cancelled: members whose session for it was just cancelled.
      // (cancel_group_date cancels them in the same transaction, so cancelled_at equals the date's updated_at;
      // members removed from the group earlier aren't written to again.)
      let query = admin.from("sessions").select("id, mentee_id, series_index, series_total").eq("schedule_id", date.id);
      query = moved ? query.eq("status", "booked") : query.eq("status", "cancelled").eq("cancelled_at", date.updated_at);
      const { data: rows } = await query;
      const sessions = rows ?? [];
      if (!sessions.length) continue;
      const { data: people } = await admin.from("users").select("id, email, full_name").in("id", sessions.map((s) => s.mentee_id));
      const byId = new Map((people ?? []).map((u) => [u.id, u]));
      const when = dayLabel(date.starts_at, endOf(date.starts_at));
      const before = date.previous_starts_at ? dayLabel(date.previous_starts_at, endOf(date.previous_starts_at)) : null;

      for (let i = 0; i < sessions.length; i += BATCH) {
        await Promise.all(
          sessions.slice(i, i + BATCH).map(async (s) => {
            const person = byId.get(s.mentee_id);
            if (!person?.email) return;
            const first = String(person.full_name ?? "").trim().split(/\s+/)[0] || "there";
            const label = s.series_total ? `Session ${s.series_index} of ${s.series_total}` : "A session";
            const html = moved
              ? layout({
                  heading: "A group session has moved",
                  intro: `Hi ${escapeHtml(first)}, ${escapeHtml(mentorName)} moved ${escapeHtml(label.toLowerCase())} of <strong>${escapeHtml(title)}</strong>.`,
                  body: `<p style="margin:0 0 8px;font-size:15px;"><strong style="font-weight:600;">New time:</strong> ${escapeHtml(when)}</p>${
                    before ? `<p style="margin:0 0 16px;font-size:14px;color:#686868;">Was: ${escapeHtml(before)}</p>` : ""
                  }<p style="margin:0 0 16px;font-size:14px;"><a href="${escapeHtml(date.meeting_url)}" style="color:#e8501b;">Join link</a> (unchanged)</p><p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:#686868;">The attached calendar file updates the session in your calendar.</p>`,
                  cta: { label: "View my sessions", url: `${menteeSiteUrl()}/sessions` },
                  footer: "You're getting this because you're in a group on mentorle.in.",
                })
              : layout({
                  heading: "A group session is cancelled",
                  intro: `Hi ${escapeHtml(first)}, ${escapeHtml(mentorName)} cancelled ${escapeHtml(label.toLowerCase())} of <strong>${escapeHtml(title)}</strong> (${escapeHtml(when)}). Your other sessions in the group stay as they are.`,
                  body: `<p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:#686868;">If you paid for the group, your share for this session will be refunded to your original payment method once the Mentorle team approves it.</p>`,
                  cta: { label: "View my sessions", url: `${menteeSiteUrl()}/sessions` },
                  footer: "You're getting this because you're in a group on mentorle.in.",
                });
            const attachments = moved
              ? [{ name: "group.ics", contentType: "text/calendar", content: calendarFile([{ uid: s.id, title: `${title} (${label}) with ${mentorName}`, startsAt: date.starts_at, endsAt: endOf(date.starts_at), url: date.meeting_url, description: `Join: ${date.meeting_url}` }]) }]
              : [];
            try {
              await sendEmail({ email: person.email, name: person.full_name }, moved ? `Session moved: ${title} — ${when}` : `Session cancelled: ${title} — ${when}`, html, attachments);
              sent += 1;
            } catch (error) {
              console.error("send-group-email member", error); // the bell notification still told them
            }
          }),
        );
      }
    }
    return json({ ok: true, sent });
  } catch (error) {
    console.error("send-group-email", error);
    return json({ error: "Couldn't send the emails" }, 500);
  }
});
