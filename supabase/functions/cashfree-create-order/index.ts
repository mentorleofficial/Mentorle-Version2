// Creates a Cashfree order for a one-time charge: a paid 1:1 session, a paid course, a paid event, a plan pass (Pro
// Pass…) or a book.
// Everything that decides the price is worked out here, never taken from the caller:
//   session     prepare_paid_session() checks the mentee, the offering and that the time is an open slot, and
//               gives the price (tier pricing grid), length and mentor payout; the slot is held for 15 minutes
//               while they pay.
//   course      prepare_paid_course() does the same for every chosen time (one per session, all within 90 days);
//               the price is the course's (grid price × sessions) and the payout is per session. Every time is held.
//               Members get their session discount; a plan's free sessions don't cover courses.
//   group       prepare_paid_group() checks the invitation and the mentee's calendar and gives the price a session
//               × the group's upcoming dates (fixed by the mentor, so nothing is held) and the payout a session.
//   event       the event's price; refused when full, past, or already registered.
//   membership  the plan's price (one-time plans only); refused while a pass is active, except in its last
//               30 days (then it extends the pass).
//   order       a book (or other resource) format: create_resource_order() checks it's on sale, prices it (MRP, the
//               everyone / member discount, GST, shipping) and records the order with the delivery address.
// Members get their plan's session / event discount (the mentor still gets the full payout).
// Records a `payments` row and returns the payment_session_id for Cashfree's checkout.
import { cashfree, cashfreeKeys, cashfreeMode, corsHeaders, json, serviceClient } from "../_shared/payments.ts";
import { createClient } from "npm:@supabase/supabase-js@2.57.0";

interface Payload {
  kind: "session" | "course" | "group" | "event" | "membership" | "order";
  offering_id?: string;
  scheduled_at?: string;
  slots?: string[]; // course: one start time per session
  notes?: string;
  program_id?: string | null;
  event_id?: string;
  plan_id?: string;
  format_id?: string;
  contact?: { name?: string; email?: string; phone?: string };
  shipping?: { name?: string; phone?: string; line1?: string; line2?: string; city?: string; state?: string; pincode?: string } | null;
  return_url?: string;
}

const RENEW_WINDOW_DAYS = 30;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) return json({ error: "Unauthorized" }, 401);
    if (!cashfreeKeys()) return json({ error: "Cashfree is not configured" }, 500);

    const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
    const { data: userData, error: userErr } = await userClient.auth.getUser();
    if (userErr || !userData.user) return json({ error: "Unauthorized" }, 401);
    const userId = userData.user.id;
    const admin = serviceClient();

    const body = (await req.json().catch(() => ({}))) as Payload;
    const { data: isMentee } = await admin.rpc("has_role", { _user_id: userId, _role: "mentee" });
    if (!isMentee) return json({ error: "Only student accounts can buy sessions, events, passes or books", code: "NOT_MENTEE" }, 403);

    // Back to the page that started checkout (same site only); Cashfree fills in {order_id}.
    const origin = req.headers.get("Origin") ?? "";
    const returnUrl = body.return_url && origin && body.return_url.startsWith(`${origin}/`) ? body.return_url : undefined;

    const { data: memberRows } = await admin.rpc("active_membership", { _user_id: userId });
    const member =
      (memberRows as { session_discount: number; event_discount: number; plan_id: string; plan_name: string; period_end: string | null }[] | null)?.[0] ?? null;

    let listPrice = 0;
    let discount = 0;
    let referenceId: string | null = null;
    let details: Record<string, unknown> = {};
    let holds: { mentorId: string; scheduledAt: string; duration: number }[] = [];
    let note = "Mentorle";

    if (body.kind === "session") {
      if (!body.offering_id || !body.scheduled_at) return json({ error: "offering_id and scheduled_at are required" }, 400);
      const { data, error } = await admin.rpc("prepare_paid_session", { _user_id: userId, _offering_id: body.offering_id, _scheduled_at: body.scheduled_at });
      if (error) return json({ error: error.message, code: error.code }, error.code === "23P01" ? 409 : 400);
      const offer = (data as { mentor_id: string; title: string; duration_minutes: number; price: number; mentor_payout: number }[])[0];
      listPrice = Number(offer.price);
      discount = Number(member?.session_discount ?? 0);
      referenceId = body.offering_id;
      // The price, length and mentor payout are fixed now (tier pricing grid), so later grid edits never change
      // this booking: complete_paid_session() records exactly this payout.
      details = {
        booking: {
          offering_id: body.offering_id,
          scheduled_at: body.scheduled_at,
          duration_minutes: offer.duration_minutes,
          notes: (body.notes ?? "").slice(0, 2000),
          program_id: body.program_id ?? null,
          mentor_id: offer.mentor_id,
        },
        mentor_payout: Number(offer.mentor_payout),
      };
      holds = [{ mentorId: offer.mentor_id, scheduledAt: body.scheduled_at, duration: offer.duration_minutes }];
      note = `Mentorle session: ${offer.title}`.slice(0, 200);
    } else if (body.kind === "course") {
      const slots = Array.isArray(body.slots) ? body.slots.filter((s): s is string => typeof s === "string").slice(0, 10) : [];
      if (!body.offering_id || slots.length < 2) return json({ error: "offering_id and slots are required" }, 400);
      const { data, error } = await admin.rpc("prepare_paid_course", { _user_id: userId, _offering_id: body.offering_id, _slots: slots });
      if (error) return json({ error: error.message, code: error.code }, error.code === "23P01" ? 409 : 400);
      const offer = (data as { mentor_id: string; title: string; duration_minutes: number; session_count: number; price: number; mentor_payout: number; slots: string[] }[])[0];
      listPrice = Number(offer.price);
      discount = Number(member?.session_discount ?? 0);
      referenceId = body.offering_id;
      // Price, length, times and the per-session payout are fixed now; complete_paid_course() books exactly these.
      details = {
        course: {
          offering_id: body.offering_id,
          duration_minutes: offer.duration_minutes,
          slots: offer.slots,
          notes: (body.notes ?? "").slice(0, 2000),
          mentor_id: offer.mentor_id,
        },
        mentor_payout: Number(offer.mentor_payout),
      };
      holds = offer.slots.map((scheduledAt) => ({ mentorId: offer.mentor_id, scheduledAt, duration: offer.duration_minutes }));
      note = `Mentorle course (${offer.session_count} sessions): ${offer.title}`.slice(0, 200);
    } else if (body.kind === "group") {
      if (!body.offering_id) return json({ error: "offering_id is required" }, 400);
      const { data, error } = await admin.rpc("prepare_paid_group", { _user_id: userId, _offering_id: body.offering_id });
      if (error) return json({ error: error.message, code: error.code }, error.code === "23P01" ? 409 : 400);
      const offer = (data as { mentor_id: string; title: string; duration_minutes: number; session_count: number; price: number; mentor_payout: number; schedule_ids: string[] }[])[0];
      listPrice = Number(offer.price);
      discount = Number(member?.session_discount ?? 0);
      referenceId = body.offering_id;
      // complete_paid_group() books these dates (any the mentor cancels meanwhile go on the refund list).
      details = {
        group: {
          offering_id: body.offering_id,
          duration_minutes: offer.duration_minutes,
          schedule_ids: offer.schedule_ids,
          notes: (body.notes ?? "").slice(0, 2000),
          mentor_id: offer.mentor_id,
        },
        mentor_payout: Number(offer.mentor_payout),
      };
      note = `Mentorle group (${offer.session_count} sessions): ${offer.title}`.slice(0, 200);
    } else if (body.kind === "event") {
      if (!body.event_id) return json({ error: "event_id is required" }, 400);
      const { data: ev } = await admin
        .from("events_programs")
        .select("id, title, price, created_by, status, start_date, registration_deadline, max_participants, participant_count")
        .eq("id", body.event_id)
        .maybeSingle();
      if (!ev || ev.status === "cancelled" || ev.status === "completed") return json({ error: "This event isn't open for registration" }, 404);
      if (ev.start_date && new Date(ev.start_date) < new Date()) return json({ error: "This event has already started" }, 409);
      if (ev.registration_deadline && new Date(ev.registration_deadline) < new Date()) return json({ error: "Registration for this event has closed" }, 409);
      if (Number(ev.price ?? 0) <= 0) return json({ error: "This event is free: register without checkout" }, 400);
      if (ev.max_participants && (ev.participant_count ?? 0) >= ev.max_participants) return json({ error: "This event is full" }, 409);
      const { data: already } = await admin.from("event_participants").select("id").eq("event_id", ev.id).eq("user_id", userId).maybeSingle();
      if (already) return json({ error: "You're already registered for this event" }, 409);
      listPrice = Number(ev.price);
      discount = Number(member?.event_discount ?? 0);
      referenceId = ev.id;
      details = { event: { event_id: ev.id, mentor_id: ev.created_by } };
      note = `Mentorle event: ${ev.title ?? ""}`.slice(0, 200);
    } else if (body.kind === "membership") {
      if (!body.plan_id) return json({ error: "plan_id is required" }, 400);
      const { data: plan } = await admin.from("subscription_plans").select("id, name, price, billing, is_active").eq("id", body.plan_id).maybeSingle();
      if (!plan || !plan.is_active || plan.billing !== "one_time" || Number(plan.price) <= 0) return json({ error: "This plan can't be bought right now" }, 404);
      if (member?.period_end) {
        const renewable = member.plan_id === plan.id && new Date(member.period_end).getTime() - Date.now() < RENEW_WINDOW_DAYS * 86_400_000;
        if (!renewable) return json({ error: `You already have ${member.plan_name} until ${new Date(member.period_end).toDateString()}`, code: "ALREADY_MEMBER" }, 409);
      }
      listPrice = Number(plan.price);
      referenceId = plan.id;
      details = { plan: { plan_id: plan.id, name: plan.name } };
      note = `Mentorle ${plan.name}`.slice(0, 200);
    } else if (body.kind === "order") {
      if (!body.format_id) return json({ error: "format_id is required" }, 400);
      const contact = { name: body.contact?.name ?? "", email: userData.user.email ?? body.contact?.email ?? "", phone: body.contact?.phone ?? "" };
      const { data, error } = await admin.rpc("create_resource_order", { _user_id: userId, _format_id: body.format_id, _contact: contact, _shipping: body.shipping ?? null });
      if (error) return json({ error: error.message, code: error.hint || error.code }, error.hint === "already_owned" ? 409 : 400);
      const created = (data as { order_id: string; order_number: string; total: number; title: string }[])[0];
      listPrice = Number(created.total);
      referenceId = created.order_id;
      details = { order: { order_id: created.order_id, order_number: created.order_number } };
      note = `Mentorle ${created.order_number}: ${created.title}`.slice(0, 200);
    } else {
      return json({ error: "Unknown kind" }, 400);
    }

    const amount = discount > 0 ? Math.round(listPrice * (1 - discount / 100) * 100) / 100 : listPrice;
    const { data: profile } = await admin.from("mentee_profiles").select("phone").eq("user_id", userId).maybeSingle();
    const phone = (body.kind === "order" ? body.contact?.phone ?? "" : "").replace(/\D/g, "").slice(-10) || (profile?.phone ?? "").replace(/\D/g, "").slice(-10) || "9999999999";
    const orderId = `mtl_${body.kind}_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
    const payload = { ...details, original_amount: listPrice, discount_percent: discount };

    const { data: pay, error: payErr } = await admin
      .from("payments")
      .insert({ user_id: userId, kind: body.kind, reference_id: referenceId, cashfree_order_id: orderId, amount, currency: "INR", status: "created", payload })
      .select("id")
      .single();
    if (payErr || !pay) return json({ error: "Couldn't start the payment" }, 500);
    if (body.kind === "order") await admin.from("orders").update({ payment_id: pay.id }).eq("id", referenceId);

    for (const hold of holds) {
      const { data: holdId, error: holdErr } = await admin.rpc("reserve_slot", {
        _mentor_id: hold.mentorId,
        _mentee_id: userId,
        _scheduled_at: hold.scheduledAt,
        _duration: hold.duration,
        _payment_id: pay.id,
        _ttl_minutes: 15,
      });
      if (holdErr || !holdId) {
        await admin.from("slot_holds").delete().eq("payment_id", pay.id);
        await admin.from("payments").update({ status: "failed" }).eq("id", pay.id);
        return json({ error: holds.length > 1 ? "One of those times is no longer available. Please pick another." : "That time is no longer available. Please pick another.", code: "23P01" }, 409);
      }
    }

    const order = await cashfree("/orders", {
      method: "POST",
      body: {
        order_id: orderId,
        order_amount: amount,
        order_currency: "INR",
        customer_details: { customer_id: userId, customer_email: userData.user.email ?? "", customer_phone: phone },
        order_meta: returnUrl ? { return_url: returnUrl } : {},
        order_note: note,
      },
    });
    if (!order.ok || !order.data.payment_session_id) {
      await admin.from("slot_holds").delete().eq("payment_id", pay.id);
      await admin.from("payments").update({ status: "failed", payload: { ...payload, cashfree: order.data } }).eq("id", pay.id);
      if (body.kind === "order") await admin.rpc("fail_resource_order", { _payment_id: pay.id });
      return json({ error: "Couldn't start the payment with Cashfree" }, 502);
    }
    await admin.from("payments").update({ cashfree_payment_session_id: order.data.payment_session_id, status: "pending", updated_at: new Date().toISOString() }).eq("id", pay.id);

    return json({ order_id: orderId, payment_session_id: order.data.payment_session_id, cashfree_mode: cashfreeMode(), amount, original_amount: listPrice, discount_percent: discount });
  } catch (e) {
    console.error("cashfree-create-order", e);
    return json({ error: "Something went wrong starting the payment" }, 500);
  }
});
