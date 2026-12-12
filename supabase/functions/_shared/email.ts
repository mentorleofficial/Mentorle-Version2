// Shared email pieces for the event emails (send-event-email, the event-day part of send-session-reminders):
// sending through Brevo (or Mailpit locally, via MAIL_SINK_URL, so tests never email real people), the
// mentorle.in look, and calendar (.ics) files.

export const SENDER = { email: "noreply@mentorle.in", name: "Mentorle" };

export type Recipient = { email: string; name?: string | null };
export type Attachment = { name: string; content: string; contentType: string }; // content: plain text

export const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const base64 = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

export async function sendEmail(to: Recipient, subject: string, html: string, attachments: Attachment[] = []) {
  const sink = Deno.env.get("MAIL_SINK_URL");
  if (sink) {
    const res = await fetch(`${sink.replace(/\/$/, "")}/api/v1/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        From: { Email: SENDER.email, Name: SENDER.name },
        To: [{ Email: to.email, Name: to.name ?? "" }],
        Subject: subject,
        HTML: html,
        Attachments: attachments.map((a) => ({ Filename: a.name, Content: base64(a.content), ContentType: a.contentType })),
      }),
    });
    if (!res.ok) throw new Error(`Mail sink ${res.status}: ${await res.text()}`);
    return;
  }
  const key = Deno.env.get("BREVO_API_KEY")?.trim();
  if (!key) throw new Error("BREVO_API_KEY not configured");
  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "Content-Type": "application/json", "api-key": key, accept: "application/json" },
    body: JSON.stringify({
      sender: SENDER,
      to: [{ email: to.email, name: to.name || to.email }],
      subject,
      htmlContent: html,
      ...(attachments.length ? { attachment: attachments.map((a) => ({ name: a.name, content: base64(a.content) })) } : {}),
    }),
  });
  if (!res.ok) throw new Error(`Brevo ${res.status}: ${await res.text()}`);
}

// The site's look: ink text, Mentorle orange button, square corners (as in send-order-email).
export const layout = (opts: { heading: string; intro: string; body: string; cta?: { label: string; url: string }; footer: string }) => `<!DOCTYPE html>
<html><head><meta charset="utf-8"/><title>${escapeHtml(opts.heading)}</title></head>
<body style="margin:0;padding:0;background:#f3f3f3;font-family:Manrope,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#2b2b2b;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f3f3f3;padding:32px 16px;">
    <tr><td align="center">
      <table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #d5d5d5;">
        <tr><td style="padding:28px 28px 0;"><p style="margin:0 0 18px;font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:#686868;">Mentorle</p>
          <h1 style="margin:0 0 12px;font-size:22px;font-weight:600;color:#2b2b2b;">${escapeHtml(opts.heading)}</h1>
          <p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:#2b2b2b;">${opts.intro}</p></td></tr>
        <tr><td style="padding:0 28px;">${opts.body}</td></tr>
        ${opts.cta ? `<tr><td style="padding:8px 28px 28px;"><a href="${escapeHtml(opts.cta.url)}" style="display:inline-block;background:#e8501b;color:#ffffff;text-decoration:none;padding:12px 22px;font-size:14px;">${escapeHtml(opts.cta.label)}</a></td></tr>` : `<tr><td style="padding:0 0 20px;"></td></tr>`}
        <tr><td style="background:#f3f3f3;padding:14px 28px;font-size:12px;color:#686868;">${escapeHtml(opts.footer)} Questions? Write to support@mentorle.in.</td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

// "Mon, 14 Dec · 6:00 – 8:00 PM IST"
export function dayLabel(startsAt: string, endsAt: string) {
  const zone = { timeZone: "Asia/Kolkata" } as const;
  const date = new Intl.DateTimeFormat("en-IN", { ...zone, weekday: "short", day: "numeric", month: "short" }).format(new Date(startsAt));
  const time = (iso: string) => new Intl.DateTimeFormat("en-IN", { ...zone, hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso)).toUpperCase();
  return `${date} · ${time(startsAt)} – ${time(endsAt)} IST`;
}

// A calendar file with one entry per event (Google Calendar, Outlook and Apple Calendar all import it).
export function calendarFile(entries: { uid: string; title: string; startsAt: string; endsAt: string; url?: string | null; description?: string }[]) {
  const stamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const text = (value: string) => value.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/[,;]/g, (c) => `\\${c}`);
  // Lines over 75 octets are folded (RFC 5545).
  const fold = (line: string) => {
    const out: string[] = [];
    let rest = line;
    while (rest.length > 74) {
      out.push(rest.slice(0, 74));
      rest = ` ${rest.slice(74)}`;
    }
    out.push(rest);
    return out.join("\r\n");
  };
  const now = stamp(new Date().toISOString());
  const events = entries.flatMap((e) => [
    "BEGIN:VEVENT",
    `UID:${e.uid}@mentorle.in`,
    `DTSTAMP:${now}`,
    `DTSTART:${stamp(e.startsAt)}`,
    `DTEND:${stamp(e.endsAt)}`,
    `SUMMARY:${text(e.title)}`,
    ...(e.description ? [`DESCRIPTION:${text(e.description)}`] : []),
    ...(e.url ? [`URL:${e.url}`, `LOCATION:${text(e.url)}`] : []),
    "END:VEVENT",
  ]);
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Mentorle//Events//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", ...events, "END:VCALENDAR"]
    .map(fold)
    .join("\r\n");
}

export const menteeSiteUrl = () => (Deno.env.get("MENTEE_SITE_URL") || "https://mentorle.in").replace(/\/$/, "");
