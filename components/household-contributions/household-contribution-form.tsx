"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SensitiveAmount } from "@/components/app/sensitive-amount";
import { appFormContentClass, appFormHeaderClass } from "@/components/app/mobile-form";
import { useHideAmounts } from "@/hooks/use-hide-amounts";
import { formatArgentinaDateInput } from "@/lib/dates";
import type { HouseholdContributionRecord, HouseholdContributionWorkspace, HouseholdReceipt } from "@/server/services/household-contributions";
import { householdMoney } from "./household-costs";

export const householdSelectClass = "min-h-11 w-full min-w-0 rounded-xl border border-input bg-background px-3 text-base sm:text-sm";

type Source = HouseholdContributionRecord["source"];
type Props = {
  workspace: HouseholdContributionWorkspace;
  defaultCurrency: "ARS" | "USD";
  record: HouseholdContributionRecord | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (data: object) => void;
};

export function HouseholdContributionForm({ workspace, defaultCurrency, record, busy, error, onClose, onSave }: Props) {
  const hideAmounts = useHideAmounts();
  const today = formatArgentinaDateInput();
  const [source, setSource] = useState<Source>(record?.source ?? "new");
  const [currency, setCurrency] = useState(record?.currency ?? defaultCurrency);
  const [month, setMonth] = useState(record?.monthKey ?? workspace.monthKey);
  const [receiptMonth, setReceiptMonth] = useState(today.slice(0, 7));
  const [receiptId, setReceiptId] = useState(record?.receiptId ?? "");
  const [receiptQuery, setReceiptQuery] = useState("");
  const [receipts, setReceipts] = useState<HouseholdReceipt[]>([]);
  const [receiptStatus, setReceiptStatus] = useState("");
  const [targetId, setTargetId] = useState(record?.targetExpenseId ?? "");
  const [targetMonth, setTargetMonth] = useState(workspace);
  const [targetStatus, setTargetStatus] = useState("");
  const receipt = receipts.find(({ id }) => id === receiptId);
  const effectiveCurrency = source === "linked" ? receipt?.currency ?? record?.currency : currency;

  useEffect(() => {
    if (source !== "linked" || record || !receiptMonth) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setReceiptStatus("Buscando abonos…");
      try {
        const params = new URLSearchParams({ month: receiptMonth, search: receiptQuery });
        const response = await fetch(`/api/household-contributions/receipts?${params}`, { signal: controller.signal });
        if (!response.ok) throw new Error();
        const { data: items } = await response.json() as { data: HouseholdReceipt[] };
        setReceipts(items);
        setReceiptStatus(items.length === 0 ? "No hay abonos disponibles con esos filtros." : "");
      } catch {
        if (!controller.signal.aborted) setReceiptStatus("No pudimos buscar los abonos.");
      }
    }, 200);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [source, record, receiptMonth, receiptQuery]);

  useEffect(() => {
    if (!month || month === workspace.monthKey) return;
    const controller = new AbortController();
    fetch(`/api/household-contributions?month=${encodeURIComponent(month)}`, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error();
        return response.json() as Promise<{ data: HouseholdContributionWorkspace }>;
      })
      .then(({ data }) => { setTargetMonth(data); setTargetStatus(""); })
      .catch(() => {
        if (!controller.signal.aborted) setTargetStatus("No pudimos cargar los gastos del mes elegido.");
      });
    return () => controller.abort();
  }, [month, workspace.monthKey]);

  const targets = (month === workspace.monthKey ? workspace : targetMonth.monthKey === month ? targetMonth : null)
    ?.totals.find((total) => total.currency === effectiveCurrency)?.items.filter((item) => !item.isDirect) ?? [];
  const accounts = workspace.accounts.filter((a) => a.currency === currency);
  const existingTargetUnavailable = record?.targetExpenseId && !targets.some(({ id }) => id === record.targetExpenseId);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const common = { source, monthKey: month, contributor: fields.get("contributor"), notes: fields.get("notes") };
    if (source === "linked") {
      onSave({ ...common, receiptId, targetExpenseId: targetId || null });
      return;
    }
    const amounts = { amount: fields.get("amount"), receivedAt: fields.get("receivedAt"), currency };
    onSave(source === "direct"
      ? { ...common, ...amounts, directCategoryId: fields.get("directCategoryId"), directDescription: fields.get("directDescription") }
      : { ...common, ...amounts, accountId: fields.get("accountId"), targetExpenseId: targetId || null });
  }

  return (
    <>
      <header className={appFormHeaderClass("space-y-1 px-4 py-4 sm:px-6")}>
        <h2 className="text-lg font-semibold">{record ? "Editar aporte" : "Registrar aporte al hogar"}</h2>
      </header>
      <form onSubmit={save} className={appFormContentClass(true, "space-y-4 px-4 py-4 sm:px-6")}>
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          {!record && <div className="space-y-1">
            <Label htmlFor="contribution-source">Cómo se hizo el aporte</Label>
            <select id="contribution-source" className={householdSelectClass} value={source}
              onChange={(event) => { setSource(event.target.value as Source); setTargetId(""); }}>
              <option value="new">Transferencia recibida</option>
              <option value="linked">Vincular un abono de Movimientos</option>
              <option value="direct">Pago directo de una factura</option>
            </select>
          </div>}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <Label htmlFor="contribution-person">Quién hizo el aporte</Label>
              <Input id="contribution-person" name="contributor" maxLength={100} required defaultValue={record?.contributor} placeholder="Zoi" />
            </div>
            <div className="min-w-0 space-y-1">
              <Label htmlFor="contribution-month">Mes que cubre</Label>
              <Input id="contribution-month" type="month" required value={month}
                onChange={(event) => { setMonth(event.target.value); setTargetId(""); setTargetStatus(""); }} />
            </div>
          </div>

          {source === "linked" ? record ? (
            <p className="space-x-1 rounded-xl border p-3 text-sm">
              <span>{record.accountName} · {record.receivedAt} ·</span>
              <SensitiveAmount value={householdMoney(record.amount, record.currency)} />
            </p>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="min-w-0 space-y-1">
                  <Label htmlFor="receipt-month">Mes de recepción</Label>
                  <Input id="receipt-month" type="month" required value={receiptMonth}
                    onChange={(event) => { setReceiptMonth(event.target.value); setReceiptId(""); setTargetId(""); setReceipts([]); }} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="receipt-search">Buscar por concepto o cuenta</Label>
                  <Input id="receipt-search" value={receiptQuery}
                    onChange={(event) => { setReceiptQuery(event.target.value); setReceiptId(""); setTargetId(""); setReceipts([]); }} />
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="contribution-receipt">Abono a vincular</Label>
                <select id="contribution-receipt" className={householdSelectClass} required value={receiptId}
                  onChange={(event) => { setReceiptId(event.target.value); setTargetId(""); }}>
                  <option value="">Elegí un abono</option>
                  {receipts.map((item) => <option key={item.id} value={item.id}>
                    {item.occurredAt} · {item.description || item.account.name}{hideAmounts ? "" : ` · ${householdMoney(item.amount, item.currency)}`}
                  </option>)}
                </select>
                {receiptStatus && <p role="status" className="text-xs text-muted-foreground">{receiptStatus}</p>}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="contribution-amount">Importe</Label>
                <Input id="contribution-amount" name="amount" inputMode="decimal" required defaultValue={record?.amount} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="contribution-currency">Moneda</Label>
                <select id="contribution-currency" className={householdSelectClass} value={currency}
                  onChange={(event) => { setCurrency(event.target.value as "ARS" | "USD"); setTargetId(""); }}>
                  <option>ARS</option><option>USD</option>
                </select>
              </div>
              {source === "new" && <div className="space-y-1">
                <Label htmlFor="contribution-account">Cuenta receptora</Label>
                <select key={currency} id="contribution-account" name="accountId" className={householdSelectClass}
                  defaultValue={record?.currency === currency ? record.accountId ?? "" : ""} required>
                  <option value="">Elegí una cuenta</option>
                  {record?.currency === currency && record.accountId && !accounts.some((account) => account.id === record.accountId) &&
                    <option value={record.accountId}>{record.accountName}</option>}
                  {accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
                </select>
              </div>}
              <div className="min-w-0 space-y-1">
                <Label htmlFor="contribution-date">{source === "direct" ? "Fecha del pago" : "Fecha de recepción"}</Label>
                <Input id="contribution-date" name="receivedAt" type="date" required defaultValue={record?.receivedAt ?? today} />
              </div>
            </div>
          )}

          {source === "direct" ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="direct-category">Categoría de Hogar</Label>
                <select id="direct-category" name="directCategoryId" className={householdSelectClass}
                  defaultValue={record?.directCategoryId ?? ""} required>
                  <option value="">Elegí una categoría</option>
                  {workspace.categories.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="direct-description">Factura o gasto</Label>
                <Input id="direct-description" name="directDescription" maxLength={160} required defaultValue={record?.directDescription ?? ""} />
              </div>
            </div>
          ) : (
            <div className="space-y-1">
              <Label htmlFor="contribution-target">Destino del aporte</Label>
              <select id="contribution-target" className={householdSelectClass} value={targetId}
                onChange={(event) => setTargetId(event.target.value)}>
                <option value="">Repartir entre los gastos de Hogar</option>
                {existingTargetUnavailable && <option value={record.targetExpenseId!}>Factura vinculada sin costo elegible</option>}
                {targets.map((item) => <option key={item.id} value={item.id}>
                  {item.description || item.categoryName} · {item.occurredAt}{hideAmounts ? "" : ` · ${householdMoney(item.original, effectiveCurrency!)}`}
                </option>)}
              </select>
              {targetStatus && <p role="status" className="text-xs text-muted-foreground">{targetStatus}</p>}
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor="contribution-notes">Nota (opcional)</Label>
            <textarea id="contribution-notes" name="notes" rows={2} maxLength={1000}
              defaultValue={record?.notes ?? ""} className={`${householdSelectClass} py-2`} />
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={source === "linked" && !receiptId}>{busy ? "Guardando…" : "Guardar aporte"}</Button>
            <Button type="button" variant="outline" onClick={onClose}>Cerrar</Button>
          </div>
        </fieldset>
      </form>
    </>
  );
}
