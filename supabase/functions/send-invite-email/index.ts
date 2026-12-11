// "You're invited" email for an invite-only offering, sent once per invite (offering_invites.email_sent_at).
// The in-app notification is written by invite_to_offering(); this adds the email.
//
// { inviteIds }   called by the platform right after invite_to_offering(), with the mentor's (or an admin's)
//                 login, using the invite ids that function returned. Invites on offerings the caller doesn't
//                 manage are skipped.
import { createClient } from "npm:@supabase/supabase-js@2.57.0";
import { escapeHtml, layout, menteeSiteUrl, sendEmail } from "../_shared/email.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const MAX_INVITES = 50; // invite_to_offering() takes at most 50 mentees per call
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Invite = {
  id: string;
  mentee_id: string;
  offering: { id: string; mentor_id: string; title: string | null; duration_minutes: number | null; price: number | null; is_free: boolean | null; status: string; visibility: string } | null;
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Not signed in" }, 401);
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const isSystem = authHeader === `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`;
    const body = (await req.json().catch(() => ({}))) as { inviteIds?: unknown };
    const inviteIds = Array.isArray(body.inviteIds) ? body.inviteIds.filter((id): id is string => typeof id === "string" && UUID.test(id)) : [];
    if (!inviteIds.length) return json({ error: "Missing inviteIds" }, 400);
    if (inviteIds.length > MAX_INVITES) return json({ error: `At most ${MAX_INVITES} invites at a time` }, 400);

    const admin = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });

    let callerId: string | null = null;
    let callerIsAdmin = isSystem;
    if (!isSystem) {
      const userClient = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
      const { data } = await userClient.auth.getUser();
      callerId = data?.user?.id ?? null;
      if (!callerId) return json({ error: "Not signed in" }, 401);
      const { data: roles } = await admin.from("user_roles").select("role").eq("user_id", callerId);
      callerIsAdmin = (roles ?? []).some((r) => r.role === "admin");
    }

    const { data: rows, error } = await admin
      .from("offering_invites")
      .select("id, mentee_id, offering:mentorship_offerings(id, mentor_id, title, duration_minutes, price, is_free, status, visibility)")
      .in("id", inviteIds)
      .eq("status", "invited")
      .is("email_sent_at", null);
    if (error) throw error;
    const invites = ((rows ?? []) as unknown as Invite[]).filter(
      (i) => i.offering && i.offering.status === "active" && i.offering.visibility === "invite_only" && (callerIsAdmin || i.offering.mentor_id === callerId),
    );
    if (!invites.length) return json({ ok: true, sent: 0 });

    const userIds = [...new Set(invites.flatMap((i) => [i.mentee_id, i.offering!.mentor_id]))];
    const { data: users } = await admin.from("users").select("id, email, full_name").in("id", userIds);
    const byId = new Map((users ?? []).map((u) => [u.id as string, u as { id: string; email: string | null; full_name: string | null }]));
    const invitesUrl = `${menteeSiteUrl()}/invites`;

    let sent = 0;
    for (const invite of invites) {
      // Claim it first so a repeated call can't send it twice.
      const { data: claimed } = await admin
        .from("offering_invites")
        .update({ email_sent_at: new Date().toISOString() })
        .eq("id", invite.id)
        .is("email_sent_at", null)
        .select("id")
        .maybeSingle();
      if (!claimed) continue;

      const mentee = byId.get(invite.mentee_id);
      const mentor = byId.get(invite.offering!.mentor_id);
      if (!mentee?.email) continue;
      const offering = invite.offering!;
      const title = String(offering.title ?? "a mentorship session").trim();
      const mentorName = String(mentor?.full_name ?? "Your mentor").trim();
      const firstName = String(mentee.full_name ?? "").trim().split(/\s+/)[0] || "there";
      const price = offering.is_free || !offering.price ? "Free" : `₹${Number(offering.price).toLocaleString("en-IN")}`;
      const details = [offering.duration_minutes ? `${offering.duration_minutes} min` : null, price].filter(Boolean).join(" · ");

      const html = layout({
        heading: "You're invited",
        intro: `Hi ${escapeHtml(firstName)}, <strong>${escapeHtml(mentorName)}</strong> has invited you to book <strong>${escapeHtml(title)}</strong> on Mentorle. Only invited mentees can book it.`,
        body: `<table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;"><tr><td style="padding:12px 0;border-top:1px solid #eeeeee;border-bottom:1px solid #eeeeee;font-size:15px;">
          <strong style="font-weight:600;">${escapeHtml(title)}</strong><br/>
          <span style="font-size:14px;color:#686868;">with ${escapeHtml(mentorName)}${details ? ` · ${escapeHtml(details)}` : ""}</span>
        </td></tr></table>
        <p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:#686868;">Pick a time that suits you from your mentor's open slots. Sign in with this email address to see the invitation.</p>`,
        cta: { label: "See your invitation", url: invitesUrl },
        footer: "You're getting this because a mentor invited you to a session on mentorle.in.",
      });

      try {
        await sendEmail({ email: mentee.email, name: mentee.full_name }, `${mentorName} invited you to ${title}`, html);
        sent++;
      } catch (err) {
        console.error("send-invite-email", invite.id, err);
        await admin.from("offering_invites").update({ email_sent_at: null }).eq("id", invite.id);
      }
    }
    return json({ ok: true, sent });
  } catch (error) {
    console.error("send-invite-email", error);
    return json({ error: "Couldn't send the email" }, 500);
  }
});
