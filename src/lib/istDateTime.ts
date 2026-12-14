import { formatInTimeZone } from "date-fns-tz";

// India-time (IST) date helpers for the schedule pickers (src/components/ui/ist-date-time.tsx).
const IST = "Asia/Kolkata";

export const istToday = () => formatInTimeZone(new Date(), IST, "yyyy-MM-dd");
export const istNowTime = () => formatInTimeZone(new Date(), IST, "HH:mm");

// "yyyy-MM-dd" <-> a local Date at midnight, which is what the calendar works with.
export const toDate = (value: string) => {
  const [y, m, d] = value.split("-").map(Number);
  return new Date(y, m - 1, d);
};
export const fromDate = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

export const dateLabel = (value: string) =>
  toDate(value).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric" });

export const timeLabel = (value: string) => {
  const [h, m] = value.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
};
