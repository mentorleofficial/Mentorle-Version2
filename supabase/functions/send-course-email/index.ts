// Booking emails for a course (a multi-session offering) or for joining a group (fixed dates): one to the mentee listing every session with its time
// and join link plus a calendar file, and one to the mentor. Sent once per course booking: it claims
// sessions.booking_email_sent_at on all of the course's sessions, so send-booking-email never sends them one by one.
//
// { sessionId }   any session of the course. Called by mentorle.in right after book_course() (the mentee's login),
//                 or by the payment code as the system (service role) after a paid course.
import { createClient } from "npm:@supabase/supabase-js@2.57.0";
import { calendarFile, dayLabel, escapeHtml, layout, menteeSiteUrl, sendEmail } from "../_shared/email.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

type Session = {
  id: string;
  mentor_id: string;
  mentee_id: string;
  scheduled_at: string;
  duration_minutes: number;
  title: string | null;
  meeting_url: string | null;
  mentee_notes: string | null;
  series_id: string | null;
  series_index: number | null;
  series_total: number | null;
  schedule_id: string | null;
  status: string;
};

const endOf = (s: Session) => new Date(Date.parse(s.scheduled_at) + s.duration_minutes * 60_000).toISOString();

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Not signed in" }, 401);
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const isSystem = authHeader === `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`;
    const body = (await req.json().catch(() => ({}))) as { sessionId?: unknown };
    if (typeof body.sessionId !== "string") return json({ error: "Missing sessionId" }, 400);

    const admin = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
    const COLUMNS = "id, mentor_id, mentee_id, scheduled_at, duration_minutes, title, meeting_url, mentee_notes, series_id, series_index, series_total, schedule_id, status";
    const { data: one } = await admin.from("sessions").select(COLUMNS).eq("id", body.sessionId).maybeSingle();
    const first = one as Session | null;
    if (!first?.series_id) return json({ ok: true, skipped: "not a course" });

    if (!isSystem) {
      const userClient = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
      const { data } = await userClient.auth.getUser();
      const uid = data?.user?.id;
      if (!uid) return json({ error: "Not signed in" }, 401);
      if (uid !== first.mentee_id && uid !== first.mentor_id) {
        const { data: roles } = await admin.from("user_roles").select("role").eq("user_id", uid);
        if (!(roles ?? []).some((r) => r.role === "admin")) return json({ ok: true, skipped: "not yours" });
      }
    }

    // Once per course: claim every session that hasn't had a booking email.
    const { data: claimed } = await admin
      .from("sessions")
      .update({ booking_email_sent_at: new Date().toISOString() })
      .eq("series_id", first.series_id)
      .is("booking_email_sent_at", null)
      .select("id");
    if (!claimed?.length) return json({ ok: true, skipped: "already sent" });
    const release = () => admin.from("sessions").update({ booking_email_sent_at: null }).in("id", claimed.map((r) => r.id));

    const [{ data: rows }, { data: users }] = await Promise.all([
      admin.from("sessions").select(COLUMNS).eq("series_id", first.series_id).order("series_index"),
      admin.from("users").select("id, email, full_name").in("id", [first.mentor_id, first.mentee_id]),
    ]);
    const sessions = ((rows ?? []) as Session[]).filter((s) => s.status === "booked");
    const mentor = (users ?? []).find((u) => u.id === first.mentor_id);
    const mentee = (users ?? []).find((u) => u.id === first.mentee_id);
    if (!sessions.length || !mentee?.email) {
      await release();
      return json({ ok: true, skipped: "nothing to send" });
    }

    const isGroup = Boolean(first.schedule_id);
    const word = isGroup ? "group" : "course";
    const title = String(first.title ?? (isGroup ? "Group" : "Course")).trim();
    const total = first.series_total ?? sessions.length;
    const mentorName = String(mentor?.full_name ?? "your mentor").trim();
    const menteeName = String(mentee.full_name ?? "your mentee").trim();
    const firstName = (name: string) => name.split(/\s+/)[0] || "there";
    const list = (withLinks: boolean) =>
      `<table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;">${sessions
        .map(
          (s) => `<tr><td style="padding:12px 0;border-bottom:1px solid #eeeeee;font-size:15px;">
          <strong style="font-weight:600;">Session ${s.series_index ?? ""} of ${total}</strong><br/>
          <span style="font-size:14px;color:#686868;">${escapeHtml(dayLabel(s.scheduled_at, endOf(s)))}</span>
          ${withLinks && s.meeting_url ? `<br/><a href="${escapeHtml(s.meeting_url)}" style="font-size:14px;color:#e8501b;">Join link</a>` : ""}
        </td></tr>`,
        )
        .join("")}</table>`;
    const ics = calendarFile(
      sessions.map((s) => ({
        uid: `${s.id}`,
        title: `${title} (Session ${s.series_index} of ${total}) with ${mentorName}`,
        startsAt: s.scheduled_at,
        endsAt: endOf(s),
        url: s.meeting_url,
        description: `Join: ${s.meeting_url ?? ""}`,
      })),
    );

    const menteeHtml = layout({
      heading: `You're booked: ${total} sessions`,
      intro: `Hi ${escapeHtml(firstName(menteeName))}, ${isGroup ? "you've joined the group" : "your course"} <strong>${escapeHtml(title)}</strong> with <strong>${escapeHtml(mentorName)}</strong>${isGroup ? "" : " is booked"}. Here are all ${total} sessions. We'll also email you a reminder before each one.`,
      body: `${list(true)}<p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:#686868;">The attached calendar file adds every session to Google Calendar, Outlook or Apple Calendar. If a time has to change, your mentor or the Mentorle team will move it and email you.</p>`,
      cta: { label: "View my sessions", url: `${menteeSiteUrl()}/sessions` },
      footer: `You're getting this because you ${isGroup ? "joined a group" : "booked a course"} on mentorle.in.`,
    });
    const notes = String(first.mentee_notes ?? "").trim();
    const mentorHtml = layout({
      heading: isGroup ? `New group member` : `New course booking: ${total} sessions`,
      intro: `Hi ${escapeHtml(firstName(mentorName))}, <strong>${escapeHtml(menteeName)}</strong> ${isGroup ? "joined your group" : "booked your course"} <strong>${escapeHtml(title)}</strong>. ${isGroup ? `They're booked into the ${total} upcoming dates.` : `All ${total} sessions are on your calendar.`}`,
      body: `${list(true)}${notes ? `<p style="margin:0 0 16px;font-size:14px;line-height:1.5;"><strong>Their note:</strong> ${escapeHtml(notes)}</p>` : ""}`,
      footer: `You're getting this because a mentee ${isGroup ? "joined one of your groups" : "booked one of your courses"} on Mentorle.`,
    });

    try {
      await sendEmail({ email: mentee.email, name: mentee.full_name }, `You're booked: ${title} (${total} sessions)`, menteeHtml, [
        { name: `${word}.ics`, content: ics, contentType: "text/calendar" },
      ]);
    } catch (error) {
      await release();
      throw error;
    }
    if (mentor?.email) {
      try {
        await sendEmail({ email: mentor.email, name: mentor.full_name }, isGroup ? `${menteeName} joined ${title}` : `New course booking: ${title} with ${menteeName}`, mentorHtml, [
          { name: `${word}.ics`, content: ics, contentType: "text/calendar" },
        ]);
      } catch (error) {
        console.error("send-course-email mentor", error); // the mentee's email went; don't resend it
      }
    }
    return json({ ok: true });
  } catch (error) {
    console.error("send-course-email", error);
    return json({ error: "Couldn't send the email" }, 500);
  }
});
