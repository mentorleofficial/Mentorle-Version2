import { useEffect, useMemo, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Loader2, Wand2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import {
  DEFAULT_PG_FEE,
  DEFAULT_PLATFORM_SHARE,
  SESSION_LENGTHS,
  fetchTierPrices,
  fetchTiers,
  formatRupees,
  payoutFromHourly,
  platformMargin,
  saveSessionPricing,
  suggestPrice,
  type MentorTier,
  type TierPrice,
} from "@/lib/tierPricing";

// Admin → Settings → Payments → Session pricing: the fixed price of a paid 1:1 session for each mentor tier and
// length, and what the mentor is paid for it. Mentors only choose the length; the database prices their offerings
// from this grid. Saving reprices every paid offering for new bookings; existing bookings keep their saved price
// and payout. The formula (Master Blueprint §2A) only suggests numbers: what's saved is what's typed.

const db = supabase as unknown as SupabaseClient;

type Cell = { price: string; payout: string };
type Grid = Record<string, Record<number, Cell>>;

const cellKey = (tier: string, minutes: number) => `${tier}:${minutes}`;

const SessionPricingSettings = () => {
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [settingsId, setSettingsId] = useState<string | null>(null);
  const [share, setShare] = useState(String(DEFAULT_PLATFORM_SHARE));
  const [pgFee, setPgFee] = useState(String(DEFAULT_PG_FEE));
  const [tiers, setTiers] = useState<MentorTier[]>([]);
  const [grid, setGrid] = useState<Grid>({});
  const [hourly, setHourly] = useState<Record<string, string>>({});
  // One tier's grid at a time; edits to the others are kept until "Save session pricing" saves them all.
  const [activeTier, setActiveTier] = useState<string | null>(null);
  const tierSwitcher = useRef<HTMLDivElement>(null);

  useEffect(() => {
    (async () => {
      try {
        const [tierRows, priceRows, { data: settings }] = await Promise.all([
          fetchTiers(),
          fetchTierPrices(),
          db.from("payment_settings").select("id, platform_share_percent, pg_fee_percent").limit(1).maybeSingle(),
        ]);
        setTiers(tierRows);
        setGrid(toGrid(tierRows, priceRows));
        setActiveTier(tierRows[0]?.key ?? null);
        if (settings) {
          setSettingsId(settings.id as string);
          setShare(String(settings.platform_share_percent ?? DEFAULT_PLATFORM_SHARE));
          setPgFee(String(settings.pg_fee_percent ?? DEFAULT_PG_FEE));
        }
      } catch (err) {
        toast({ variant: "destructive", title: "Couldn't load session pricing", description: (err as Error).message });
      } finally {
        setLoading(false);
      }
    })();
  }, [toast]);

  const shareNum = Number(share) || 0;
  const feeNum = Number(pgFee) || 0;

  const errors = useMemo(() => {
    const found: Record<string, string> = {};
    for (const tier of tiers) {
      for (const minutes of SESSION_LENGTHS) {
        const cell = grid[tier.key]?.[minutes];
        const price = Number(cell?.price);
        const payout = Number(cell?.payout);
        if (!cell || cell.price === "" || !(price > 0)) found[cellKey(tier.key, minutes)] = "Enter a price above ₹0";
        else if (cell.payout === "" || payout < 0) found[cellKey(tier.key, minutes)] = "Enter a payout of ₹0 or more";
        else if (payout > price) found[cellKey(tier.key, minutes)] = "The payout can't be more than the price";
      }
    }
    return found;
  }, [grid, tiers]);

  const tierHasErrors = (tier: string) => SESSION_LENGTHS.some((minutes) => !!errors[cellKey(tier, minutes)]);

  const setCell = (tier: string, minutes: number, patch: Partial<Cell>) =>
    setGrid((prev) => ({ ...prev, [tier]: { ...prev[tier], [minutes]: { ...prev[tier]?.[minutes], ...patch } as Cell } }));

  // Fills a tier's payouts from an hourly payout, and each price from the formula.
  const fillFromHourly = (tier: string) => {
    const rate = Number(hourly[tier]);
    if (!(rate > 0)) {
      toast({ variant: "destructive", title: "Enter an hourly payout first" });
      return;
    }
    setGrid((prev) => {
      const row = { ...prev[tier] };
      for (const minutes of SESSION_LENGTHS) {
        const payout = payoutFromHourly(rate, minutes);
        row[minutes] = { payout: String(payout), price: String(suggestPrice(payout, shareNum, feeNum)) };
      }
      return { ...prev, [tier]: row };
    });
  };

  const save = async () => {
    if (Object.keys(errors).length > 0) {
      // Open the first tier with a problem, so the highlighted cell is visible.
      const firstBad = tiers.find((tier) => tierHasErrors(tier.key));
      if (firstBad) {
        setActiveTier(firstBad.key);
        tierSwitcher.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      toast({ variant: "destructive", title: "Fix the highlighted prices first", description: firstBad ? `Check the ${firstBad.name} tier.` : undefined });
      return;
    }
    if (tiers.some((tier) => !tier.name.trim())) {
      toast({ variant: "destructive", title: "Every tier needs a name" });
      return;
    }
    setSaving(true);
    try {
      const prices: TierPrice[] = tiers.flatMap((tier) =>
        SESSION_LENGTHS.map((minutes) => ({
          tier: tier.key,
          duration_minutes: minutes,
          price: Number(grid[tier.key][minutes].price),
          mentor_payout: Number(grid[tier.key][minutes].payout),
        })),
      );
      await saveSessionPricing(
        prices,
        tiers.map((tier) => ({ key: tier.key, name: tier.name.trim() })),
      );
      if (settingsId) {
        const { error } = await db
          .from("payment_settings")
          .update({ platform_share_percent: shareNum, pg_fee_percent: feeNum, updated_at: new Date().toISOString() })
          .eq("id", settingsId);
        if (error) throw error;
      }
      toast({ title: "Session pricing saved", description: "Paid offerings now use these prices for new bookings." });
    } catch (err) {
      toast({ variant: "destructive", title: "Save failed", description: (err as Error).message });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <Card>
        <CardContent className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading session pricing…
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Session pricing (1:1)</CardTitle>
        <CardDescription>
          Fixed prices for paid 1:1 sessions, by mentor tier and length. Mentors only pick the length and see what they earn; the mentee pays the price
          here. Changes apply to new bookings right away. Existing bookings keep their saved price and payout. Assign tiers in Users → a mentor.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-8">
        <div className="space-y-3 rounded-lg border p-4">
          <div>
            <p className="text-sm font-medium">Formula for suggested prices</p>
            <p className="text-xs text-muted-foreground">
              Price = payout ÷ (1 − platform share − gateway fee), rounded up to the next ₹…99. Used by "Fill" and the suggested column; it never
              changes saved prices on its own.
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="pricing-share">Platform share (%)</Label>
              <Input id="pricing-share" type="number" min={0} max={90} step="0.01" value={share} onChange={(e) => setShare(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pricing-fee">Payment gateway fee (%)</Label>
              <Input id="pricing-fee" type="number" min={0} max={10} step="0.01" value={pgFee} onChange={(e) => setPgFee(e.target.value)} />
            </div>
          </div>
        </div>

        <div className="space-y-4">
          <div ref={tierSwitcher} role="tablist" aria-label="Mentor tier" className="scroll-mt-4 inline-flex flex-wrap gap-1 rounded-lg bg-muted p-1">
            {tiers.map((tier) => {
              const selected = tier.key === activeTier;
              return (
                <button
                  key={tier.key}
                  type="button"
                  role="tab"
                  id={`tier-tab-${tier.key}`}
                  aria-selected={selected}
                  aria-controls={`tier-panel-${tier.key}`}
                  onClick={() => setActiveTier(tier.key)}
                  className={`relative rounded-md px-4 py-1.5 text-sm font-medium transition-colors ${
                    selected ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {tier.name.trim() || tier.key}
                  {tierHasErrors(tier.key) && (
                    <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-destructive" aria-label="has errors" />
                  )}
                </button>
              );
            })}
          </div>

        {tiers.filter((tier) => tier.key === activeTier).map((tier) => (
          <section key={tier.key} id={`tier-panel-${tier.key}`} role="tabpanel" aria-labelledby={`tier-tab-${tier.key}`} className="space-y-3">
            <div className="flex flex-wrap items-end gap-3">
              <div className="space-y-1.5">
                <Label htmlFor={`tier-${tier.key}`}>Tier name</Label>
                <Input
                  id={`tier-${tier.key}`}
                  className="w-48"
                  maxLength={40}
                  value={tier.name}
                  onChange={(e) => setTiers((prev) => prev.map((t) => (t.key === tier.key ? { ...t, name: e.target.value } : t)))}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`hourly-${tier.key}`}>Hourly payout (₹)</Label>
                <Input
                  id={`hourly-${tier.key}`}
                  className="w-32"
                  type="number"
                  min={0}
                  placeholder={grid[tier.key]?.[60]?.payout ? `now ${grid[tier.key][60].payout}` : "e.g. 800"}
                  value={hourly[tier.key] ?? ""}
                  onChange={(e) => setHourly((prev) => ({ ...prev, [tier.key]: e.target.value }))}
                />
              </div>
              <Button type="button" variant="outline" onClick={() => fillFromHourly(tier.key)}>
                <Wand2 className="mr-2 h-4 w-4" /> Fill from hourly payout
              </Button>
            </div>
            {tier.description && <p className="text-xs text-muted-foreground">{tier.description}</p>}

            <div className="overflow-x-auto rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-24">Length</TableHead>
                    <TableHead>Mentee price (₹)</TableHead>
                    <TableHead>Mentor payout (₹)</TableHead>
                    <TableHead className="whitespace-nowrap">Suggested price</TableHead>
                    <TableHead className="whitespace-nowrap">Mentorle keeps</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {SESSION_LENGTHS.map((minutes) => {
                    const cell = grid[tier.key]?.[minutes] ?? { price: "", payout: "" };
                    const price = Number(cell.price) || 0;
                    const payout = Number(cell.payout) || 0;
                    const suggested = suggestPrice(payout, shareNum, feeNum);
                    const margin = platformMargin(price, payout, feeNum);
                    const error = errors[cellKey(tier.key, minutes)];
                    return (
                      <TableRow key={minutes}>
                        <TableCell className="font-medium whitespace-nowrap">{minutes} min</TableCell>
                        <TableCell>
                          <Input
                            aria-label={`${tier.name} ${minutes} min mentee price`}
                            aria-invalid={!!error}
                            className={`w-28 ${error ? "border-destructive" : ""}`}
                            type="number"
                            min={1}
                            value={cell.price}
                            onChange={(e) => setCell(tier.key, minutes, { price: e.target.value })}
                          />
                        </TableCell>
                        <TableCell>
                          <Input
                            aria-label={`${tier.name} ${minutes} min mentor payout`}
                            aria-invalid={!!error}
                            className={`w-28 ${error ? "border-destructive" : ""}`}
                            type="number"
                            min={0}
                            value={cell.payout}
                            onChange={(e) => setCell(tier.key, minutes, { payout: e.target.value })}
                          />
                          {error && <p className="mt-1 text-xs text-destructive">{error}</p>}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          {suggested > 0 ? (
                            <button
                              type="button"
                              className="text-sm text-primary hover:underline disabled:text-muted-foreground disabled:no-underline"
                              disabled={suggested === price}
                              title="Use this price"
                              onClick={() => setCell(tier.key, minutes, { price: String(suggested) })}
                            >
                              {formatRupees(suggested)}
                            </button>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-sm">
                          {price > 0 ? (
                            <span className={margin.net < 0 ? "text-destructive" : undefined}>
                              {formatRupees(margin.net)} <span className="text-muted-foreground">({margin.percent.toFixed(1)}%)</span>
                            </span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </section>
        ))}
        </div>

        <p className="text-xs text-muted-foreground">
          "Mentorle keeps" is the price minus the mentor payout and the gateway fee, before any member discount (members' discounts come out of
          Mentorle's share; the mentor always gets the full payout).
        </p>

        <div className="flex justify-end">
          <Button onClick={save} disabled={saving}>
            {saving ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Saving…
              </>
            ) : (
              "Save session pricing"
            )}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
};

function toGrid(tiers: MentorTier[], prices: TierPrice[]): Grid {
  const grid: Grid = {};
  for (const tier of tiers) {
    grid[tier.key] = {};
    for (const minutes of SESSION_LENGTHS) {
      const row = prices.find((p) => p.tier === tier.key && p.duration_minutes === minutes);
      grid[tier.key][minutes] = { price: row ? String(row.price) : "", payout: row ? String(row.mentor_payout) : "" };
    }
  }
  return grid;
}

export default SessionPricingSettings;
