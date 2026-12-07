"use client";

import { ChevronDown, CreditCard, Filter, Loader2, Plus, ScanLine, Search } from "lucide-react";
import Link from "next/link";
import { ActionButton } from "@/components/ui-v2/action-button";
import { PremiumCard, PremiumCardContent, PremiumCardHeader } from "@/components/ui-v2/premium-card";
import { Input } from "@/components/ui/input";
import { expenseScopeOptions, type ExpenseScope } from "@/lib/expense-scope";
import { cn } from "@/lib/utils";
import { compactSelectClass, expenseTypeLabels, paymentMethodLabels, transactionTypeLabels, transactionTypes } from "./constants";
import { Field } from "./field";
import type { AccountOption, CategoryOption, ExpenseType, Filters, PaymentMethod } from "./types";

const QUICK_TYPES = [
  { value: "", label: "Todos" },
  { value: "INCOME", label: "Ingresos" },
  { value: "EXPENSE", label: "Gastos" },
  { value: "TRANSFER", label: "Transferencias" },
] as const;

export function TransactionFilters({
  search,
  filters,
  categories,
  accounts,
  activeFilterCount,
  isFiltersOpen,
  isLoading,
  onSearchChange,
  onFiltersChange,
  onQuickTypeChange,
  onScopeChange,
  onToggleFilters,
  onSubmit,
  onClearFilters,
  onNew,
  onPayCreditCard,
}: {
  search: string;
  filters: Filters;
  categories: CategoryOption[];
  accounts: AccountOption[];
  activeFilterCount: number;
  isFiltersOpen: boolean;
  isLoading: boolean;
  onSearchChange: (value: string) => void;
  onFiltersChange: (filters: Filters) => void;
  onQuickTypeChange: (type: string) => void;
  onScopeChange: (scope: ExpenseScope | "") => void;
  onToggleFilters: () => void;
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
  onClearFilters: () => void;
  onNew: () => void;
  onPayCreditCard?: () => void;
}) {
  return (
    <PremiumCard className="overflow-hidden rounded-[1.25rem] border-border/70 bg-card/85 shadow-none backdrop-blur-none">
      <PremiumCardHeader className={cn(
        "bg-muted/[0.06] p-3.5 sm:p-4",
        isFiltersOpen && "border-b border-border/60",
      )}>
        <div role="group" aria-label="Ámbito de los gastos" className="mb-3 grid grid-cols-3 gap-1 rounded-xl bg-muted/55 p-1">
          {expenseScopeOptions.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              aria-pressed={filters.scope === value}
              onClick={() => onScopeChange(value)}
              className={cn(
                "v2-focus-ring rounded-lg px-2 py-2 text-xs font-semibold",
                filters.scope === value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="mb-2.5 flex min-w-0 gap-1.5 overflow-x-auto pb-0.5">
          {QUICK_TYPES.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              onClick={() => onQuickTypeChange(value)}
              className={cn(
                "shrink-0 rounded-full border px-3 py-1 text-[11px] font-semibold transition",
                filters.type === value
                  ? "border-primary/40 bg-primary/15 text-primary"
                  : "border-border bg-muted/30 text-muted-foreground hover:bg-muted/60 hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="grid min-w-0 gap-2 sm:flex sm:items-center">
          <div className="relative min-w-0 sm:flex-1">
            <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              className="h-10 min-w-0 rounded-2xl border-border/80 bg-background/70 pl-8 text-base transition focus:bg-background md:text-xs"
              placeholder="Buscar..."
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
            />
          </div>
          <div className={cn(
            "grid min-w-0 gap-2",
            onPayCreditCard ? "grid-cols-4" : "grid-cols-3",
            "sm:flex sm:shrink-0 sm:items-center",
          )}>
            <ActionButton
              type="button"
              variant={activeFilterCount > 0 ? "glass" : "quiet"}
              size="sm"
              className="min-w-0 px-2 sm:px-3"
              onClick={onToggleFilters}
              aria-expanded={isFiltersOpen}
            >
              <Filter className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate">{activeFilterCount > 0 ? `${activeFilterCount}` : "Filtros"}</span>
              <ChevronDown className={`h-3.5 w-3.5 shrink-0 transition ${isFiltersOpen ? "rotate-180" : ""}`} aria-hidden="true" />
            </ActionButton>
            <ActionButton asChild variant="quiet" size="sm" className="min-w-0 px-2 sm:px-3">
              <Link href="/smart-import">
                <ScanLine className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 truncate">Importar</span>
              </Link>
            </ActionButton>
            <ActionButton type="button" size="sm" className="min-w-0 px-2 sm:px-3" onClick={onNew}>
              <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate">Nuevo</span>
            </ActionButton>
            {onPayCreditCard ? (
              <ActionButton type="button" variant="quiet" size="sm" className="min-w-0 px-2 sm:px-3" onClick={onPayCreditCard}>
                <CreditCard className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 truncate">Tarjeta</span>
              </ActionButton>
            ) : null}
          </div>
        </div>
      </PremiumCardHeader>

      {isFiltersOpen ? (
        <PremiumCardContent className="px-3.5 pb-3.5 pt-3 sm:px-4 sm:pb-4">
          <form className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6" onSubmit={onSubmit}>
            <Field label="Tipo">
              <select
                className={compactSelectClass}
                value={filters.type}
                onChange={(event) => onFiltersChange({ ...filters, type: event.target.value })}
              >
                <option value="">Todos</option>
                {transactionTypes.map((type) => (
                  <option key={type} value={type}>
                    {transactionTypeLabels[type]}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Cuenta">
              <select
                className={compactSelectClass}
                value={filters.accountId}
                onChange={(event) => onFiltersChange({ ...filters, accountId: event.target.value })}
              >
                <option value="">Todas</option>
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name} · {account.currency}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Categoría">
              <select
                className={compactSelectClass}
                value={filters.categoryId}
                onChange={(event) => onFiltersChange({ ...filters, categoryId: event.target.value })}
              >
                <option value="">Todas</option>
                {categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Tipo de gasto">
              <select
                className={compactSelectClass}
                value={filters.expenseType}
                onChange={(event) => onFiltersChange({ ...filters, expenseType: event.target.value })}
              >
                <option value="">Todos</option>
                {(Object.keys(expenseTypeLabels) as ExpenseType[]).map((et) => (
                  <option key={et} value={et}>{expenseTypeLabels[et]}</option>
                ))}
              </select>
            </Field>

            <Field label="Método de pago">
              <select
                className={compactSelectClass}
                value={filters.paymentMethod}
                onChange={(event) => onFiltersChange({ ...filters, paymentMethod: event.target.value })}
              >
                <option value="">Todos</option>
                {(Object.keys(paymentMethodLabels) as PaymentMethod[]).map((pm) => (
                  <option key={pm} value={pm}>{paymentMethodLabels[pm]}</option>
                ))}
              </select>
            </Field>

            <Field label="Desde">
              <Input
                className="h-9 text-base md:text-xs"
                type="date"
                value={filters.from}
                onChange={(event) => onFiltersChange({ ...filters, from: event.target.value })}
              />
            </Field>
            <Field label="Hasta">
              <Input
                className="h-9 text-base md:text-xs"
                type="date"
                value={filters.to}
                onChange={(event) => onFiltersChange({ ...filters, to: event.target.value })}
              />
            </Field>

            <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-1">
              <ActionButton size="sm" className="flex-1" disabled={isLoading}>
                {isLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
                Aplicar
              </ActionButton>
              {activeFilterCount > 0 ? (
                <ActionButton type="button" variant="quiet" size="sm" onClick={onClearFilters}>
                  Limpiar
                </ActionButton>
              ) : null}
            </div>
          </form>
        </PremiumCardContent>
      ) : null}
    </PremiumCard>
  );
}
