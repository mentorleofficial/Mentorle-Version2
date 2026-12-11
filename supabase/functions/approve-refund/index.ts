// Approves a refund from Admin → Refunds to approve. Admins only. Refunds are never automatic: this is the only way
// money goes back.
//
// { requestId }                    refunds the amount through Cashfree (a refund on the original order), then marks
//                                  the request refunded and tells the student.
// { requestId, manual: true, note } records a refund an admin already made outside Cashfree (bank transfer, the
//                                  Cashfree dashboard…); no money moves here.
// Declining goes through the decline_refund_request() database function instead.
import { cashfree, cashfreeKeys, corsHeaders, json, serviceClient } from "../_shared/payments.ts";
import { createClient } from "npm:@supabase/supabase-js@2.57.0";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) return json({ error: "Not signed in" }, 401);
    const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
    const { data: userData } = await userClient.auth.getUser();
    const adminId = userData?.user?.id;
    if (!adminId) return json({ error: "Not signed in" }, 401);
    const admin = serviceClient();
    const { data: isAdmin } = await admin.rpc("has_role", { _user_id: adminId, _role: "admin" });
    if (!isAdmin) return json({ error: "Admins only" }, 403);

    const body = (await req.json().catch(() => ({}))) as { requestId?: unknown; manual?: unknown; note?: unknown };
    if (typeof body.requestId !== "string") return json({ error: "Missing requestId" }, 400);
    const manual = body.manual === true;
    const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";
    if (manual && note.length < 3) return json({ error: "Say how it was refunded (for example the bank reference)" }, 400);
    if (!manual && !cashfreeKeys()) return json({ error: "Cashfree isn't configured here. Refund it outside Cashfree and record it instead." }, 400);

    // Claim it so two admins (or a double click) can't refund it twice.
    const { data: claimed, error: claimErr } = await admin.rpc("claim_refund_request", { _id: body.requestId, _admin: adminId });
    const request = claimed as { id: string | null; payment_id: string; amount: number; reason: string } | null;
    if (claimErr || !request?.id) return json({ error: "This refund has already been handled" }, 409);

    const finish = (ok: boolean, refundId: string | null, gateway: unknown) =>
      admin.rpc("finish_refund_request", { _id: request.id, _ok: ok, _refund_id: refundId, _gateway: gateway ?? {}, _manual: manual, _note: note || null });

    if (manual) {
      await finish(true, null, { manual: true });
      return json({ ok: true });
    }

    const { data: payment } = await admin.from("payments").select("cashfree_order_id, amount").eq("id", request.payment_id).maybeSingle();
    if (!payment?.cashfree_order_id) {
      await finish(false, null, { error: "no order" });
      return json({ error: "This payment has no Cashfree order to refund. Record a manual refund instead." }, 400);
    }
    const refundId = `rf_${request.id.replace(/-/g, "")}`; // the same id every try, so Cashfree never refunds twice
    let res: Awaited<ReturnType<typeof cashfree>>;
    try {
      res = await cashfree(`/orders/${encodeURIComponent(payment.cashfree_order_id)}/refunds`, {
        method: "POST",
        body: { refund_amount: Number(request.amount), refund_id: refundId, refund_note: request.reason.slice(0, 100) },
      });
    } catch (error) {
      await finish(false, null, { error: String(error) }); // back on the list to try again
      throw error;
    }
    // Cashfree says a refund with this id already exists: it went through on an earlier try.
    const duplicate = !res.ok && /already exists|duplicate/i.test(String(res.data.message ?? ""));
    if (!res.ok && !duplicate) {
      await finish(false, null, res.data);
      return json({ error: `Cashfree refused the refund: ${String(res.data.message ?? res.status)}` }, 502);
    }
    await finish(true, refundId, res.data);
    return json({ ok: true, refund_id: refundId, refund_status: res.data.refund_status ?? null });
  } catch (error) {
    console.error("approve-refund", error);
    return json({ error: "Couldn't approve the refund" }, 500);
  }
});
