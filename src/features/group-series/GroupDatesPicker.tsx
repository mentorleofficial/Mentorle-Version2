import { useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, Repeat, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TimeField } from "@/components/ui/ist-date-time";
import { dateLabel, fromDate, istNowTime, istToday, toDate } from "@/lib/istDateTime";
import { MAX_GROUP_DATES, istToIso } from "./api";
import { sortPlanned, type PlannedDate, type useGroupDateCheck } from "./useGroupDateCheck";

// Picks a group's dates: tap days on the calendar (up to 10), one time for all of them, a different time for any
// single date, or "repeat weekly" from the first date. Each change is checked against the mentor's calendar right
// away (clashes and times already gone show in red), so there's no separate "check" step.

const addDays = (date: string, days: number) => {
  const d = toDate(date);
  d.setDate(d.getDate() + days);
  return fromDate(d);
};

type Props = {
  value: PlannedDate[];
  onChange: (dates: PlannedDate[]) => void;
  durationMinutes: number;
  check: ReturnType<typeof useGroupDateCheck>;
  disabled?: boolean;
};

export default function GroupDatesPicker({ value, onChange, durationMinutes, check, disabled }: Props) {
  const [time, setTime] = useState(value[0]?.time ?? "17:00");
  const [weeks, setWeeks] = useState("4");
  const today = istToday();
  const lastDay = addDays(today, 365);
  const sorted = sortPlanned(value);
  const full = value.length >= MAX_GROUP_DATES;

  const pickDays = (days: Date[] | undefined) => {
    const picked = new Set((days ?? []).map(fromDate));
    const kept = value.filter((d) => picked.has(d.date));
    const added = [...picked].filter((day) => !value.some((d) => d.date === day)).map((day) => ({ date: day, time }));
    onChange([...kept, ...added].slice(0, MAX_GROUP_DATES));
  };

  const setAllTimes = (next: string) => {
    setTime(next);
    onChange(value.map((d) => ({ ...d, time: next })));
  };

  // The first date, then the same weekday every week, up to `weeks` dates in all (and at most 10).
  const repeatWeekly = () => {
    const first = sorted[0];
    if (!first) return;
    const out: PlannedDate[] = [first];
    for (let i = 1; out.length < Math.min(Number(weeks), MAX_GROUP_DATES); i++) {
      const day = addDays(first.date, i * 7);
      if (day > lastDay) break;
      out.push({ date: day, time: first.time });
    }
    onChange(out);
  };

  const gone = (d: PlannedDate) => d.date < today || (d.date === today && d.time <= istNowTime());

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-[auto_1fr]">
        <div className="rounded-lg border">
          <Calendar
            mode="multiple"
            selected={value.map((d) => toDate(d.date))}
            onSelect={pickDays}
            max={MAX_GROUP_DATES}
            defaultMonth={sorted[0] ? toDate(sorted[0].date) : toDate(today)}
            fromDate={toDate(today)}
            toDate={toDate(lastDay)}
            disabled={disabled ? true : [{ before: toDate(today) }, { after: toDate(lastDay) }]}
            className="mx-auto w-fit"
          />
        </div>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="group-time">Time for every date (IST)</Label>
            <TimeField id="group-time" value={time} onChange={setAllTimes} disabled={disabled} />
            <p className="text-xs text-muted-foreground">Change a single date's time in the list below.</p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="group-weeks">Repeat weekly</Label>
            <div className="flex gap-2">
              <Select value={weeks} onValueChange={setWeeks} disabled={disabled}>
                <SelectTrigger id="group-weeks" className="w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Array.from({ length: MAX_GROUP_DATES - 1 }, (_, i) => i + 2).map((n) => (
                    <SelectItem key={n} value={String(n)}>{n} weeks</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button type="button" variant="outline" disabled={disabled || !sorted.length} onClick={repeatWeekly}>
                <Repeat className="mr-2 h-4 w-4" /> Repeat
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {sorted.length ? `Every ${toDate(sorted[0].date).toLocaleDateString("en-IN", { weekday: "long" })} from ${dateLabel(sorted[0].date)}; replaces the other dates.` : "Pick the first date on the calendar, then repeat it weekly."}
            </p>
          </div>
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-medium">
            {value.length ? `${value.length} ${value.length === 1 ? "date" : "dates"}` : "No dates yet"}
            <span className="font-normal text-muted-foreground"> · {durationMinutes} min each{full ? ` · ${MAX_GROUP_DATES} at most` : ""}</span>
          </p>
          {check.checking ? (
            <span className="flex items-center gap-1 text-xs text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" /> Checking your calendar…</span>
          ) : check.ok ? (
            <span className="flex items-center gap-1 text-xs text-emerald-600"><CheckCircle2 className="h-3 w-3" /> No clashes</span>
          ) : null}
        </div>
        {sorted.length > 0 && (
          <ul className="divide-y rounded-lg border">
            {sorted.map((d, i) => {
              const issue = gone(d) ? "This time has passed" : check.problem(istToIso(d.date, d.time));
              return (
                <li key={d.date} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                  <span className="w-5 text-muted-foreground">{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{dateLabel(d.date)}</p>
                    {issue && (
                      <p className="flex items-center gap-1 text-xs text-destructive">
                        <AlertTriangle className="h-3 w-3 shrink-0" /> {issue}
                      </p>
                    )}
                  </div>
                  <TimeField
                    value={d.time}
                    date={d.date}
                    onChange={(next) => onChange(value.map((x) => (x.date === d.date ? { ...x, time: next } : x)))}
                    disabled={disabled}
                    className="h-8 w-32"
                    aria-label={`Time on ${dateLabel(d.date)}`}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7"
                    disabled={disabled}
                    aria-label={`Remove ${dateLabel(d.date)}`}
                    onClick={() => onChange(value.filter((x) => x.date !== d.date))}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
        {check.overlaps && <p className="text-xs text-destructive">Two dates overlap. Space them at least {durationMinutes} minutes apart.</p>}
        {check.error && <p className="text-xs text-destructive">Couldn't check the dates: {(check.error as Error).message}</p>}
        {sorted.length > 0 && !check.ok && !check.checking && !check.overlaps && !check.error && (
          <p className="text-xs text-destructive">Change or remove the dates marked in red.</p>
        )}
      </div>
    </div>
  );
}
