import { useState } from "react";
import { CalendarDays } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { dateLabel, fromDate, istNowTime, istToday, timeLabel, toDate } from "@/lib/istDateTime";

// Date and time pickers for schedules mentors set (events, event sessions, group dates). Everything is India time
// (IST), as the rest of the platform: dates are "yyyy-MM-dd", times "HH:mm". Days before `min` are greyed out in the
// calendar, and on today's date the times that have already passed are greyed out too, so a mentor can't pick a
// moment that's gone. Helpers in src/lib/istDateTime.ts.

type DateFieldProps = {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  // Earliest day that can be picked ("yyyy-MM-dd"); defaults to today in IST.
  min?: string;
  max?: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
};

export function DateField({ id, value, onChange, min = istToday(), max, placeholder = "Pick a date", disabled, className, ...rest }: DateFieldProps) {
  const [open, setOpen] = useState(false);
  const minDate = toDate(min);
  const maxDate = max ? toDate(max) : undefined;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          disabled={disabled}
          aria-label={rest["aria-label"]}
          className={cn("w-full justify-start font-normal", !value && "text-muted-foreground", className)}
        >
          <CalendarDays className="mr-2 h-4 w-4 shrink-0 opacity-70" />
          <span className="truncate">{value ? dateLabel(value) : placeholder}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar
          mode="single"
          selected={value ? toDate(value) : undefined}
          defaultMonth={value ? toDate(value) : minDate}
          fromDate={minDate}
          toDate={maxDate}
          disabled={[{ before: minDate }, ...(maxDate ? [{ after: maxDate }] : [])]}
          onSelect={(date) => {
            if (!date) return;
            onChange(fromDate(date));
            setOpen(false);
          }}
          initialFocus
        />
      </PopoverContent>
    </Popover>
  );
}

type TimeFieldProps = {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  // The day this time is on: on today (IST) the times already gone are greyed out.
  date?: string;
  // Times at or before this are greyed out (an end time after its start time).
  after?: string;
  stepMinutes?: number;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
};

export function TimeField({ id, value, onChange, date, after, stepMinutes = 15, placeholder = "Pick a time", disabled, className, ...rest }: TimeFieldProps) {
  const now = date && date === istToday() ? istNowTime() : null;
  const options: string[] = [];
  for (let m = 0; m < 24 * 60; m += stepMinutes) options.push(`${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
  // A saved time that isn't on the step (an older event at 10:10) still shows.
  if (value && !options.includes(value)) {
    options.push(value);
    options.sort();
  }
  const gone = (t: string) => (now !== null && t <= now) || (after !== undefined && after !== "" && t <= after);
  return (
    <Select value={value || undefined} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger id={id} aria-label={rest["aria-label"]} className={className}>
        <SelectValue placeholder={placeholder}>{value ? timeLabel(value) : undefined}</SelectValue>
      </SelectTrigger>
      <SelectContent className="max-h-72">
        {options.map((t) => (
          <SelectItem key={t} value={t} disabled={gone(t) && t !== value}>
            {timeLabel(t)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
