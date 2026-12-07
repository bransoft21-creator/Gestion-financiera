import { SensitiveAmount } from "@/components/app/sensitive-amount";
import { V2PageShell } from "@/components/layout/v2-page-shell";
import { ARGENTINA_TIME_ZONE } from "@/lib/dates";
import { getCurrentUser } from "@/server/auth/current-user";
import { listSharedHouseholdHistory } from "@/server/services/households";

const dateFormatter = new Intl.DateTimeFormat("es-AR", {
  dateStyle: "medium",
  timeZone: ARGENTINA_TIME_ZONE,
});

function formatMoney(amount: number, currency: string) {
  return new Intl.NumberFormat("es-AR", { style: "currency", currency }).format(amount);
}

export default async function HouseholdPage() {
  const { userProfile } = await getCurrentUser();
  const households = await listSharedHouseholdHistory(userProfile.id);

  return (
    <V2PageShell title="Historial compartido" description="Consultá los gastos y liquidaciones de tus grupos anteriores.">
      {households.length === 0 && <p className="text-sm text-muted-foreground">No hay grupos en tu historial.</p>}
      {households.map((household) => (
        <section key={household.id} className="space-y-4 rounded-2xl border border-border bg-card p-4 sm:p-6">
          <h2 className="font-semibold">{household.name}</h2>
          <details open className="space-y-2">
            <summary className="cursor-pointer text-sm font-medium">Gastos registrados</summary>
            {household.sharedTransactions.length === 0 && <p className="text-sm text-muted-foreground">Sin gastos registrados.</p>}
            <ul className="divide-y divide-border">
              {household.sharedTransactions.map(({ id, transaction }) => (
                <li key={id} className="flex items-start justify-between gap-4 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="break-words">{transaction.description || "Gasto compartido"}</p>
                    <time className="text-xs text-muted-foreground" dateTime={transaction.occurredAt.toISOString()}>
                      {dateFormatter.format(transaction.occurredAt)}
                    </time>
                  </div>
                  <div className="shrink-0 text-right tabular-nums">
                    <SensitiveAmount value={formatMoney(Number(transaction.amount), transaction.currency)} />
                    {transaction.createdById === userProfile.id && transaction.userShareAmount != null && (
                      <p className="text-xs text-muted-foreground">
                        Tu parte <SensitiveAmount value={formatMoney(Number(transaction.userShareAmount), transaction.currency)} />
                      </p>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </details>
          {household.recurringPayments.length > 0 && (
            <details className="space-y-2">
              <summary className="cursor-pointer text-sm font-medium">Recurrentes archivados</summary>
              <ul className="divide-y divide-border">
                {household.recurringPayments.map((payment) => (
                  <li key={payment.id} className="py-3 text-sm">
                    <div className="flex justify-between gap-3">
                      <p className="min-w-0 break-words">{payment.name}</p>
                      <span className="shrink-0 tabular-nums">
                        <SensitiveAmount value={formatMoney(Number(payment.estimatedAmount), payment.currency)} />
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Vencía el día {payment.dueDay} · {payment.occurrences.filter(({ status }) => status === "PAID").length} pagos registrados
                    </p>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {household.settlements.length > 0 && (
            <details className="space-y-2">
              <summary className="cursor-pointer text-sm font-medium">Liquidaciones registradas</summary>
              <ul className="divide-y divide-border">
                {household.settlements.map((settlement) => (
                  <li key={settlement.id} className="flex items-start justify-between gap-4 py-3 text-sm">
                    <div className="min-w-0">
                      <time dateTime={settlement.createdAt.toISOString()}>{dateFormatter.format(settlement.createdAt)}</time>
                      {settlement.notes && <p className="break-words text-xs text-muted-foreground">{settlement.notes}</p>}
                    </div>
                    <div className="shrink-0 text-right tabular-nums">
                      <SensitiveAmount value={settlement.amount.toFixed(2)} />
                      <p className="text-xs text-muted-foreground">Moneda sin registrar</p>
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      ))}
    </V2PageShell>
  );
}
