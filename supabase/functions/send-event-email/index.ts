// "You're registered" email for an event, sent once per registration (event_participants.confirmation_sent_at).
// Lists every day of the event (event_days()) with that day's join link, and attaches a calendar file with one
// entry per day, so a multi-day event is clear from the first email.
//
// { eventId }            called by mentorle.in right after a free registration, with the attendee's login.
// { eventId, userId }    called by the payment code as the system (service role) after a paid registration.
import { createClient } from "npm:@supabase/supabase-js@2.57.0";
import { calendarFile, dayLabel, escapeHtml, layout, menteeSiteUrl, sendEmail } from "../_shared/email.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

type Day = { id: string; title: string | null; starts_at: string; ends_at: string };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Not signed in" }, 401);
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const isSystem = authHeader === `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`;
    const body = (await req.json().catch(() => ({}))) as { eventId?: unknown; userId?: unknown };
    if (typeof body.eventId !== "string") return json({ error: "Missing eventId" }, 400);

    let userId: string | null = null;
    if (isSystem) {
      userId = typeof body.userId === "string" ? body.userId : null;
    } else {
      const userClient = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
      const { data } = await userClient.auth.getUser();
      userId = data?.user?.id ?? null;
    }
    if (!userId) return json({ error: "Not signed in" }, 401);

    const admin = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });

    // Once per registration: claim it first (only the caller's own registration can be claimed).
    const { data: claimed } = await admin
      .from("event_participants")
      .update({ confirmation_sent_at: new Date().toISOString() })
      .eq("event_id", body.eventId)
      .eq("user_id", userId)
      .is("confirmation_sent_at", null)
      .select("id")
      .maybeSingle();
    if (!claimed) return json({ ok: true, skipped: "not registered or already sent" });
    const release = () => admin.from("event_participants").update({ confirmation_sent_at: null }).eq("id", claimed.id);

    const [{ data: event }, { data: links }, { data: user }] = await Promise.all([
      admin.from("events_programs").select("id, slug, title, location, status, days:event_days").eq("id", body.eventId).maybeSingle(),
      admin.from("event_meeting_links").select("meeting_link, session_links").eq("event_id", body.eventId).maybeSingle(),
      admin.from("users").select("email, full_name").eq("id", userId).maybeSingle(),
    ]);
    if (!event || !user?.email || event.status === "cancelled") {
      await release();
      return json({ ok: true, skipped: "event or email missing" });
    }

    const days = ((event.days ?? []) as Day[]).filter((d) => d.starts_at && d.ends_at);
    const sessionLinks = (links?.session_links ?? {}) as Record<string, string>;
    const linkFor = (day: Day) => sessionLinks[day.id] || links?.meeting_link || null;
    const multi = days.length > 1;
    const eventUrl = `${menteeSiteUrl()}/events/${event.slug}`;
    const title = String(event.title ?? "Mentorle event").trim();
    const firstName = String(user.full_name ?? "").trim().split(/\s+/)[0] || "there";

    const rows = days
      .map((day, i) => {
        const link = linkFor(day);
        const name = multi ? `Day ${i + 1}${day.title ? ` · ${day.title}` : ""}` : day.title || title;
        return `<tr><td style="padding:12px 0;border-bottom:1px solid #eeeeee;font-size:15px;">
          <strong style="font-weight:600;">${escapeHtml(name)}</strong><br/>
          <span style="font-size:14px;color:#686868;">${escapeHtml(dayLabel(day.starts_at, day.ends_at))}</span>
          ${link ? `<br/><a href="${escapeHtml(link)}" style="font-size:14px;color:#e8501b;">Join link</a>` : ""}
        </td></tr>`;
      })
      .join("");
    const intro = multi
      ? `Hi ${escapeHtml(firstName)}, you're registered for <strong>${escapeHtml(title)}</strong>. This is a <strong>${days.length}-day event</strong>: you're registered for every day, so join each session below. We'll also email you a reminder 30 minutes before each one.`
      : `Hi ${escapeHtml(firstName)}, you're registered for <strong>${escapeHtml(title)}</strong>. We'll email you a reminder 30 minutes before it starts.`;
    const noLinks = days.some((d) => !linkFor(d));
    const html = layout({
      heading: multi ? `You're registered: ${days.length} days, ${days.length} sessions` : "You're registered",
      intro,
      body: `<table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;">${rows}</table>
        <p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:#686868;">${
          noLinks ? "Join links that aren't shown yet will appear on the event page once the host adds them. " : ""
        }The attached calendar file adds ${multi ? "every day" : "the event"} to Google Calendar, Outlook or Apple Calendar.</p>`,
      cta: { label: "View event", url: eventUrl },
      footer: "You're getting this because you registered for an event on mentorle.in.",
    });
    const ics = calendarFile(
      days.map((day, i) => ({
        uid: `${event.id}-${day.id}`,
        title: multi ? `${title} (Day ${i + 1} of ${days.length})${day.title ? `: ${day.title}` : ""}` : title,
        startsAt: day.starts_at,
        endsAt: day.ends_at,
        url: linkFor(day) ?? eventUrl,
        description: `Event page: ${eventUrl}`,
      })),
    );

    try {
      await sendEmail({ email: user.email, name: user.full_name }, multi ? `You're registered for ${title} (${days.length} days)` : `You're registered for ${title}`, html, [
        { name: "event.ics", content: ics, contentType: "text/calendar" },
      ]);
    } catch (error) {
      await release();
      throw error;
    }
    return json({ ok: true });
  } catch (error) {
    console.error("send-event-email", error);
    return json({ error: "Couldn't send the email" }, 500);
  }
});
