import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { istToIso, previewDates, previewNewDates, type PreviewDate } from "./api";

export type PlannedDate = { date: string; time: string }; // IST "yyyy-MM-dd" and "HH:mm"

export const plannedToIso = (dates: PlannedDate[]) => sortPlanned(dates).map((d) => istToIso(d.date, d.time));
export const sortPlanned = (dates: PlannedDate[]) => [...dates].sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`));


// Live check of the picked dates. `offeringId` when the group exists (its own dates don't count as clashes).
export function useGroupDateCheck(dates: PlannedDate[], durationMinutes: number, offeringId?: string) {
  const iso = useMemo(() => plannedToIso(dates), [dates]);
  const [debounced, setDebounced] = useState(iso);
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(iso), 350);
    return () => window.clearTimeout(id);
  }, [iso]);
  const query = useQuery({
    queryKey: ["mentor", "group-date-check", offeringId ?? "new", durationMinutes, debounced],
    enabled: debounced.length > 0,
    queryFn: () => (offeringId ? previewDates(offeringId, debounced) : previewNewDates(durationMinutes, debounced)),
    staleTime: 30_000,
  });
  const settled = debounced.join() === iso.join() && !query.isFetching;
  const byIso = new Map<string, PreviewDate>((query.data ?? []).map((row) => [new Date(row.starts_at).toISOString(), row]));
  const problem = (iso: string) => {
    const row = byIso.get(iso);
    if (!row) return null;
    return row.in_past ? "This time has passed" : row.clash ? `Clashes with ${row.clash}` : null;
  };
  // Two dates on the same day closer than the session length overlap each other.
  const sorted = sortPlanned(dates);
  const overlaps = sorted.some((d, i) => i > 0 && Date.parse(istToIso(d.date, d.time)) - Date.parse(istToIso(sorted[i - 1].date, sorted[i - 1].time)) < durationMinutes * 60_000);
  const hasProblems = overlaps || iso.some((d) => problem(d) !== null);
  return {
    checking: dates.length > 0 && !settled,
    error: query.isError ? query.error : null,
    problem,
    overlaps,
    // Ready to save: checked, nothing in red.
    ok: dates.length > 0 && settled && !query.isError && !hasProblems,
  };
}

