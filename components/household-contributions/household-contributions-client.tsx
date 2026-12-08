"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { AppFormPanel, appFormContentClass, appFormHeaderClass } from "@/components/app/mobile-form";
import { SensitiveAmount, SensitiveText } from "@/components/app/sensitive-amount";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { queryKeys } from "@/lib/query-keys";
import type { HouseholdContributionRecord, HouseholdContributionWorkspace } from "@/server/services/household-contributions";
import { HouseholdContributionForm } from "./household-contribution-form";
import { HouseholdCostDetails, HouseholdCostSummary, householdMoney } from "./household-costs";

type Panel =
  | { kind: "form"; record: HouseholdContributionRecord | null }
  | { kind: "void"; record: HouseholdContributionRecord };

const endpoint = "/api/household-contributions";

export function HouseholdContributionsClient({ initialWorkspace, defaultCurrency, startOpen }: {
  initialWorkspace: HouseholdContributionWorkspace;
  defaultCurrency: "ARS" | "USD";
  startOpen: boolean;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [panel, setPanel] = useState<Panel | null>(startOpen ? { kind: "form", record: null } : null);
  const [requestId, setRequestId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const { monthKey, totals, contributions } = initialWorkspace;

  function open(next: Panel | null) {
    setError(null);
    setStatus("");
    setPanel(next);
    setRequestId(undefined);
    if (startOpen && !next) router.replace(`/home-costs?month=${monthKey}`, { scroll: false });
  }

  async function mutate(method: "POST" | "PATCH" | "DELETE", body: object, id?: string) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(id ? `${endpoint}/${id}` : endpoint, {
        method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      if (!response.ok) {
        const data = await response.json() as { error?: string; fieldErrors?: Record<string, string> };
        throw new Error(Object.values(data.fieldErrors ?? {})[0] || data.error || "No pudimos guardar el aporte.");
      }
      const saved = method === "DELETE" ? null : (await response.json() as { data: HouseholdContributionRecord }).data;
      open(null);
      setStatus(method === "DELETE" ? "Aporte anulado." : "Aporte guardado.");
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all });
      if (saved && saved.monthKey !== monthKey) {
        router.replace(`/home-costs?month=${saved.monthKey}`);
      }
      router.refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No pudimos guardar el aporte.");
    } finally {
      setBusy(false);
    }
  }

  function save(data: object) {
    if (panel?.record) {
      void mutate("PATCH", data, panel.record.id);
    } else {
      const key = requestId ?? crypto.randomUUID();
      setRequestId(key);
      void mutate("POST", { requestId: key, contribution: data });
    }
  }

  function confirmVoid(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!panel?.record) return;
    const fields = new FormData(event.currentTarget);
    void mutate("DELETE", { receiptAction: fields.get("receiptAction") ?? "keep" }, panel.record.id);
  }

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Hogar</h1>
          <p className="mt-1 text-sm text-muted-foreground">Gastos, aportes y mi costo neto por mes.</p>
        </div>
        <Button className="min-h-11" onClick={() => open({ kind: "form", record: null })}>Registrar aporte al hogar</Button>
      </header>

      <div className="flex flex-wrap items-end gap-4">
        <div className="min-w-0 space-y-1">
          <Label htmlFor="home-cost-month">Mes de Hogar</Label>
          <Input id="home-cost-month" type="month" value={monthKey}
            onChange={(event) => {
              const value = event.target.value;
              if (value) router.push(`/home-costs?month=${encodeURIComponent(value)}`);
            }} />
        </div>
        {status && <p role="status" className="pb-2 text-sm text-primary">{status}</p>}
      </div>

      <div className={panel ? "grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(22rem,29rem)]" : undefined}>
        <div className="min-w-0 space-y-5">
          {totals.length === 0 && (
            <p className="rounded-2xl border bg-card p-4 text-sm text-muted-foreground">Sin gastos ni aportes de Hogar en este mes.</p>
          )}
          {totals.map((total) => (
            <section key={total.currency} aria-label={`Costo de Hogar en ${total.currency}`} className="space-y-5 rounded-2xl border bg-card p-4 sm:p-5">
              <h2 className="font-semibold">{total.currency}</h2>
              <HouseholdCostSummary totals={total} />
              <HouseholdCostDetails totals={total} />
            </section>
          ))}
          <section className="space-y-3 rounded-2xl border bg-card p-4 sm:p-5">
            <h2 className="font-semibold">Aportes del mes</h2>
            {contributions.length === 0 && <p className="text-sm text-muted-foreground">Todavía no hay aportes para este mes.</p>}
            <ul className="divide-y">
              {contributions.map((record) => (
                <li key={record.id} className="flex flex-wrap justify-between gap-3 py-3">
                  <div className="min-w-0 space-y-1 break-words">
                    <p className="text-sm font-medium">
                      <SensitiveText text={record.contributor} />
                      {" · "}
                      <SensitiveAmount value={householdMoney(record.amount, record.currency)} />
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {record.source === "direct"
                        ? `Pago directo · ${record.directDescription}`
                        : `Transferencia recibida · ${record.accountName}`}
                      {" · "}{record.receivedAt}
                    </p>
                    {record.targetExpenseId && <p className="text-xs text-muted-foreground">Aporte a factura puntual</p>}
                    {record.notes && <p className="text-xs text-muted-foreground"><SensitiveText text={record.notes} /></p>}
                  </div>
                  <div className="flex flex-wrap items-start gap-2">
                    <Button variant="outline" size="sm" className="min-h-10" onClick={() => open({ kind: "form", record })}>Editar</Button>
                    <Button variant="ghost" size="sm" className="min-h-10" onClick={() => open({ kind: "void", record })}>Anular</Button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </div>

        <AppFormPanel isOpen={panel !== null} desktopAlwaysOpen={false} onClose={() => { if (!busy) open(null); }}>
          {panel?.kind === "form" && <HouseholdContributionForm
            key={panel.record?.id ?? "new"} record={panel.record} workspace={initialWorkspace} defaultCurrency={defaultCurrency}
            busy={busy} error={error} onClose={() => open(null)} onSave={save} />}
          {panel?.kind === "void" && (
            <>
              <header className={appFormHeaderClass("px-4 py-4 sm:px-6")}>
                <h2 className="text-lg font-semibold">Anular aporte</h2>
              </header>
              <form onSubmit={confirmVoid} className={appFormContentClass(true, "space-y-4 px-4 py-4 sm:px-6")}>
                <p className="text-sm text-muted-foreground">El aporte dejará de cubrir gastos del mes.</p>
                {panel.record.receiptId && (
                  <fieldset className="space-y-2" disabled={busy}>
                    <legend className="pb-2 text-sm font-medium">Abono en {panel.record.accountName}</legend>
                    <label className="flex min-h-11 items-center gap-2 rounded-xl border px-3 text-sm">
                      <input name="receiptAction" type="radio" value="keep" required defaultChecked />
                      Conservar el abono en la cuenta
                    </label>
                    <label className="flex min-h-11 items-center gap-2 rounded-xl border px-3 text-sm">
                      <input name="receiptAction" type="radio" value="reverse" required />
                      Revertir el abono y descontarlo del saldo
                    </label>
                  </fieldset>
                )}
                {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" variant="destructive" disabled={busy}>{busy ? "Anulando…" : "Confirmar anulación"}</Button>
                  <Button type="button" variant="outline" disabled={busy} onClick={() => open(null)}>Cerrar</Button>
                </div>
              </form>
            </>
          )}
        </AppFormPanel>
      </div>
    </div>
  );
}
