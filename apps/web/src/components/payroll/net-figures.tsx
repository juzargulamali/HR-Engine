import { Money } from "@/components/payroll/figures";
import { figure, type CurrencyBreakdown } from "@/lib/payroll/breakdown";

/** The run's net per currency, as recorded by the database, with what it is made of where that reconciles. */
export function NetFigures({ totals, breakdown, affected }: { totals: { currency: string; total: number; people: number }[]; breakdown?: CurrencyBreakdown[] | null; affected: boolean }) {
  if (totals.length === 0) return <p className="text-sm text-muted-foreground">{affected ? "No monetary amount yet: leave encashment is recorded in days." : "No money lines yet."}</p>;
  return (
    <div className="space-y-4">
      {totals.map((t) => {
        const parts = breakdown?.find((b) => b.currency === t.currency)?.parts;
        return (
          <div key={t.currency} className="space-y-2" data-testid={`net-${t.currency}`}>
            <p className="text-3xl font-semibold tabular-nums sm:text-4xl"><Money>{`${t.currency} ${figure(t.total)}`}</Money></p>
            <p className="text-sm text-muted-foreground">{t.people} {t.people === 1 ? "person" : "people"}</p>
            {parts && parts.length > 1 ? (
              <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
                {parts.map((p) => <div key={p.label}><dt className="text-muted-foreground">{p.label}</dt><dd className="font-medium tabular-nums"><Money>{figure(p.total)}</Money></dd></div>)}
              </dl>
            ) : null}
          </div>
        );
      })}
      {affected ? <p className="text-sm text-muted-foreground">Leave encashment recorded in days is not money and is left out.</p> : null}
    </div>
  );
}
