import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Search, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { MAX_INVITES_PER_SEND, MIN_SEARCH, joinedLabel, searchMenteesForMentor, type MenteeMatch } from "./api";
import MenteeIdentity from "./MenteeIdentity";
import { useDebounced } from "./useDebounced";

// Choose mentees to invite before the offering is saved (the Add offering window). The invites go out when it's
// saved; until then nothing is sent.
type Props = {
  value: Map<string, MenteeMatch>;
  onChange: (next: Map<string, MenteeMatch>) => void;
  disabled?: boolean;
};

export default function MenteePicker({ value, onChange, disabled }: Props) {
  const [query, setQuery] = useState("");
  const debounced = useDebounced(query);
  const search = useQuery({
    queryKey: ["offering-invites", "search-new", debounced.trim()],
    enabled: !disabled && debounced.trim().length >= MIN_SEARCH,
    queryFn: () => searchMenteesForMentor(debounced),
    staleTime: 30_000,
  });
  const results = search.data ?? [];

  const toggle = (m: MenteeMatch) => {
    const next = new Map(value);
    if (next.has(m.id)) next.delete(m.id);
    else if (next.size < MAX_INVITES_PER_SEND) next.set(m.id, m);
    onChange(next);
  };

  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by name or the start of their email"
          className="pl-9"
          aria-label="Search mentees"
          disabled={disabled}
        />
      </div>

      {value.size > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {[...value.values()].map((m) => (
            <Badge key={m.id} variant="secondary" className="gap-1 pr-1">
              {m.full_name || "Unnamed"}
              <button type="button" onClick={() => toggle(m)} className="rounded-full p-0.5 hover:bg-muted-foreground/20" aria-label={`Remove ${m.full_name ?? "mentee"}`}>
                <X className="h-3 w-3" />
              </button>
            </Badge>
          ))}
        </div>
      )}

      {debounced.trim().length >= MIN_SEARCH && !disabled && (
        <div className="max-h-56 overflow-y-auto rounded-md border">
          {search.isLoading ? (
            <p className="flex items-center justify-center gap-2 p-4 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Searching…</p>
          ) : search.isError ? (
            <p className="p-4 text-center text-sm text-destructive">Couldn't search right now. Try again.</p>
          ) : results.length === 0 ? (
            <p className="p-4 text-center text-sm text-muted-foreground">No mentees match "{debounced.trim()}".</p>
          ) : (
            <ul className="divide-y">
              {results.map((m) => {
                const checked = value.has(m.id);
                return (
                  <li key={m.id}>
                    <label className="flex cursor-pointer items-start gap-3 px-3 py-2.5 hover:bg-muted/50">
                      <Checkbox
                        className="mt-2.5"
                        checked={checked}
                        disabled={!checked && value.size >= MAX_INVITES_PER_SEND}
                        onCheckedChange={() => toggle(m)}
                        aria-label={`Select ${m.full_name ?? "mentee"}`}
                      />
                      <MenteeIdentity
                        name={m.full_name}
                        avatar={m.avatar_url}
                        emailHint={m.email_hint}
                        college={m.college}
                        location={m.location}
                        extra={[m.headline, joinedLabel(m.joined_at)].filter(Boolean).join(" · ")}
                      />
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
