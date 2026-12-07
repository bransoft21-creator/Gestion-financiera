"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { SensitiveAmount } from "@/components/app/sensitive-amount";
import { PremiumCard } from "@/components/ui-v2/premium-card";
import { formatDate, formatMoney } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import type { CommitmentItem } from "@/server/services/commitments";

export function UpcomingCommitments({ householdId, monthKey }: { householdId: string; monthKey: string }) {
  const { data: upcoming, isError, isPending } = useQuery({
    queryKey: [...queryKeys.dashboard.all, "commitments", householdId, monthKey],
    queryFn: async () => {
      const response = await fetch(`/api/commitments?${new URLSearchParams({ householdId, monthKey })}`);
      if (!response.ok) throw new Error("No se pudieron consultar los vencimientos.");
      const { data }: { data: { items: CommitmentItem[] } } = await response.json();
      return data.items.filter((item) => item.status !== "PAID").slice(0, 3);
    },
  });

  return (
    <PremiumCard className="p-4 sm:p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">Próximos vencimientos</h2>
        <Link href="/commitments" className="shrink-0 text-xs font-semibold text-primary">Ver todos</Link>
      </div>
      {isPending && <p className="mt-3 text-sm text-muted-foreground" role="status">Cargando vencimientos…</p>}
      {isError && <p className="mt-3 text-sm text-muted-foreground">No se pudieron consultar los vencimientos.</p>}
      {upcoming?.length === 0 && <p className="mt-3 text-sm text-muted-foreground">No tenés compromisos pendientes este mes.</p>}
      {upcoming && upcoming.length > 0 && (
        <ul className="mt-2 divide-y divide-border">
          {upcoming.map((item) => (
            <li key={item.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
              <div className="min-w-0">
                <p className="break-words font-medium">{item.name}</p>
                <p className="text-xs text-muted-foreground">
                  {item.status === "OVERDUE" ? "Vencido" : "Pendiente"}
                  {item.dueDate && <> · <time dateTime={item.dueDate}>{formatDate(item.dueDate)}</time></>}
                </p>
              </div>
              <span className="shrink-0 tabular-nums">
                <SensitiveAmount value={formatMoney(item.amount, item.currency)} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </PremiumCard>
  );
}
