import Link from "next/link";
import { SensitiveAmount } from "@/components/app/sensitive-amount";
import type { HouseholdMonthSummary, HouseholdMonthTotals } from "@/server/services/household-allocation";

const amountFormat = new Intl.NumberFormat("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rateFormat = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 2 });

export function householdMoney(amount: number, currency: string) {
  return `${currency} ${amountFormat.format(amount)}`;
}

export function HouseholdCostSummary({ totals }: { totals: HouseholdMonthSummary }) {
  const metrics = [
    { label: "Costo total", amount: totals.original },
    { label: "Aportes recibidos", amount: totals.received },
    { label: `Aporte aplicado (${rateFormat.format(totals.coverage)}%)`, amount: totals.assigned },
    { label: "Pagos directos", amount: totals.direct },
    ...(totals.historical > 0 ? [{ label: "Cobertura histórica", amount: totals.historical }] : []),
    { label: "Mi costo neto", amount: totals.net },
    ...(totals.unapplied > 0 ? [{ label: "Aporte sin aplicar", amount: totals.unapplied }] : []),
  ];
  return (
    <dl className="grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3 xl:grid-cols-4">
      {metrics.map(({ label, amount }) => (
        <div key={label} className="min-w-0 space-y-1">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className={label === "Mi costo neto" ? "font-semibold text-primary" : "text-sm font-semibold"}>
            <SensitiveAmount value={householdMoney(amount, totals.currency)} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function HouseholdCostDetails({ totals }: {
  totals: Omit<HouseholdMonthTotals, "items"> & Partial<Pick<HouseholdMonthTotals, "items">>;
}) {
  const columns = [
    { key: "original", label: "Original" },
    { key: "assigned", label: "Aporte asignado" },
    ...(totals.direct > 0 ? [{ key: "direct", label: "Pago directo" } as const] : []),
    ...(totals.historical > 0 ? [{ key: "historical", label: "Cobertura histórica" } as const] : []),
    { key: "net", label: "Mi costo neto" },
  ] as const;

  const groups = [
    { label: "Por categoría", rows: totals.categories.map((category) => ({ ...category, detail: undefined })) },
    {
      label: "Por gasto",
      rows: (totals.items ?? []).map((item) => ({
        ...item,
        name: item.description || item.categoryName,
        detail: `${item.occurredAt} · ${item.categoryName}${item.isDirect ? " · Pago directo" : ""}`,
      })),
    },
  ];
  return (
    <div className="space-y-5">
      {groups.map(({ label, rows }) => rows.length > 0 && (
        <section key={label} className="space-y-2">
          <h3 className="text-sm font-semibold">{label}</h3>
          <ul className="divide-y rounded-xl border border-border">
            {rows.map((row) => (
              <li key={row.id} className="grid gap-3 px-3 py-3 sm:grid-cols-[minmax(8rem,1fr)_2fr]">
                <div className="min-w-0 break-words">
                  <p className="text-sm font-medium">{row.name}</p>
                  {row.detail && <p className="text-xs text-muted-foreground">{row.detail}</p>}
                </div>
                <dl className="flex flex-wrap gap-x-4 gap-y-2 sm:justify-end">
                  {columns.map(({ key, label: title }) => (
                    <div key={key} className="min-w-0">
                      <dt className="text-[11px] text-muted-foreground">{title}</dt>
                      <dd className={key === "net" ? "text-xs font-semibold text-primary" : "text-xs font-medium"}>
                        <SensitiveAmount value={householdMoney(row[key], totals.currency)} />
                      </dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export function HouseholdDashboardCard({ monthKey, totals }: { monthKey: string; totals: HouseholdMonthSummary[] }) {
  return (
    <section className="mb-5 space-y-4 rounded-2xl border border-border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">Hogar</h2>
        <div className="flex flex-wrap items-center gap-4">
          <Link className="text-sm font-medium text-primary" href={`/home-costs?month=${monthKey}`}>Ver detalle</Link>
          <Link className="inline-flex min-h-10 items-center rounded-xl bg-primary px-3 text-sm font-semibold text-primary-foreground"
            href={`/home-costs?month=${monthKey}&new=1`}>
            Registrar aporte al hogar
          </Link>
        </div>
      </div>
      {totals.length === 0 && <p className="text-sm text-muted-foreground">Sin gastos ni aportes de Hogar en este mes.</p>}
      {totals.map((total) => <HouseholdCostSummary key={total.currency} totals={total} />)}
    </section>
  );
}
