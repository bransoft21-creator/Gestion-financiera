"use client";

import { useEffect, useState } from "react";
import { ActionButton } from "@/components/ui-v2/action-button";
import { SensitiveAmount } from "@/components/app/sensitive-amount";
import type { IntegrationScope } from "@/server/schemas/integration";

const endpoint = "/api/integrations/trinity/access";
const scopeLabels: Record<IntegrationScope, string> = {
  "accounts.read": "Consultar cuentas y saldos",
  "expenses.read": "Buscar gastos y consultar totales",
  "expenses.create": "Crear gastos",
  "expenses.update": "Corregir gastos con aprobación",
  "expenses.delete": "Eliminar gastos con aprobación",
  "expenses.restore": "Restaurar gastos con aprobación",
  "debts.create": "Crear deudas",
};

type Grant = { id: string; scopes: IntegrationScope[]; expiresAt: string };
type Pending = {
  operationId: string;
  action: "expenses.update" | "expenses.delete" | "expenses.restore";
  result: {
    currency: "ARS" | "USD"; description: string | null; before: number | null; after: number | null;
    accountName: string; occurredAt: string;
  };
};

type Workspace = { id: string; name: string };

export function TrinityAccess({ households }: { households: Workspace[] }) {
  const [householdId, setHouseholdId] = useState(households.length === 1 ? households[0].id : "");
  const [scopes, setScopes] = useState<IntegrationScope[]>([]);
  const [access, setAccess] = useState<{ grants: Grant[]; pending: Pending[] } | null>(null);
  const [token, setToken] = useState("");
  const [message, setMessage] = useState("");
  const [isWorking, setIsWorking] = useState(false);

  async function loadAccess(id: string, signal?: AbortSignal) {
    const response = await fetch(`${endpoint}?householdId=${encodeURIComponent(id)}`, { cache: "no-store", signal });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error ?? "No se pudo cargar el acceso.");
    return payload.data as { grants: Grant[]; pending: Pending[] };
  }

  useEffect(() => {
    if (!householdId) return;
    const controller = new AbortController();
    loadAccess(householdId, controller.signal).then(setAccess).catch((error: Error) => {
      if (!controller.signal.aborted) setMessage(error.message);
    });
    return () => controller.abort();
  }, [householdId]);

  async function submit(method: "POST" | "PATCH" | "DELETE", body: object) {
    setIsWorking(true);
    setMessage("");
    setToken("");
    try {
      const response = await fetch(endpoint, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? "No se pudo guardar el cambio.");
      if (method === "POST") setToken(payload.data.token);
      if (method === "PATCH") setMessage("Aprobado. Trinity puede completar esta operación.");
      if (method === "DELETE") setMessage("Acceso revocado.");
      setAccess(await loadAccess(householdId));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Ocurrió un error.");
    } finally {
      setIsWorking(false);
    }
  }

  return (
    <section className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Acceso de Trinity</h1>
        <p className="mt-2 text-sm text-muted-foreground">Elegí el espacio y las acciones que querés autorizar.</p>
      </div>
      <label className="grid gap-2 text-sm">
        Espacio personal
        <select value={householdId} disabled={isWorking} className="rounded-xl border bg-card px-3 py-2"
          onChange={(event) => {
            setHouseholdId(event.target.value);
            setAccess(null);
            setToken("");
            setMessage("");
            setScopes([]);
          }}>
          <option value="">Elegí un espacio</option>
          {households.map(({ id, name }) => <option key={id} value={id}>{name} · {id}</option>)}
        </select>
      </label>

      {householdId && (
        <>
          <fieldset className="space-y-2 rounded-2xl border p-4" disabled={isWorking}>
            <legend className="px-1 text-sm font-semibold">Permisos</legend>
            {(Object.entries(scopeLabels) as [IntegrationScope, string][]).map(([scope, label]) => (
              <label key={scope} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={scopes.includes(scope)}
                  onChange={(event) => setScopes((current) => event.target.checked
                    ? [...current, scope] : current.filter((item) => item !== scope))} />
                {label}
              </label>
            ))}
            <ActionButton type="button" disabled={scopes.length === 0 || isWorking}
              onClick={() => void submit("POST", { householdId, scopes })}>
              Generar acceso por 7 días
            </ActionButton>
          </fieldset>
          {token && (
            <label className="grid gap-2 text-sm">
              Token de acceso · se muestra una sola vez
              <input readOnly value={token} onFocus={(event) => event.target.select()} autoComplete="off"
                className="rounded-xl border bg-card px-3 py-2 font-mono text-xs" />
            </label>
          )}
          <section className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold">Cambios por aprobar</h2>
              <ActionButton type="button" variant="glass" size="sm" disabled={isWorking}
                onClick={() => void loadAccess(householdId).then(setAccess).catch((error: Error) => setMessage(error.message))}>
                Actualizar
              </ActionButton>
            </div>
            {access?.pending.length === 0 && <p className="text-sm text-muted-foreground">No hay cambios pendientes.</p>}
            {access?.pending.map(({ operationId, action, result }) => (
              <div key={operationId} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3">
                <div className="text-sm">
                  <p>{result.description ?? "Gasto"} · {scopeLabels[action].split(" con aprobación")[0]}</p>
                  <p className="text-muted-foreground">
                    {result.accountName} · {new Date(result.occurredAt).toLocaleDateString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" })}
                  </p>
                  <p className="text-muted-foreground">
                    {result.before === null ? "Sin gasto" : <SensitiveAmount value={formatAmount(result.before, result.currency)} />}
                    {" → "}
                    {result.after === null ? "Sin gasto" : <SensitiveAmount value={formatAmount(result.after, result.currency)} />}
                  </p>
                </div>
                <ActionButton type="button" size="sm" disabled={isWorking}
                  onClick={() => void submit("PATCH", { householdId, operationId })}>
                  Aprobar cambio
                </ActionButton>
              </div>
            ))}
          </section>
          <section className="space-y-2">
            <h2 className="font-semibold">Accesos activos</h2>
            {access?.grants.length === 0 && <p className="text-sm text-muted-foreground">No hay accesos activos.</p>}
            {access?.grants.map((grant) => (
              <div key={grant.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 text-sm">
                <div>
                  <p>{grant.scopes.map((scope) => scopeLabels[scope]).join(" · ")}</p>
                  <p className="text-muted-foreground">Vence el {new Date(grant.expiresAt).toLocaleDateString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" })}</p>
                </div>
                <ActionButton type="button" size="sm" variant="glass" disabled={isWorking}
                  onClick={() => void submit("DELETE", { grantId: grant.id })}>
                  Revocar
                </ActionButton>
              </div>
            ))}
          </section>
        </>
      )}
      {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
    </section>
  );
}

function formatAmount(amount: number, currency: "ARS" | "USD") {
  return new Intl.NumberFormat("es-AR", { style: "currency", currency }).format(amount);
}
