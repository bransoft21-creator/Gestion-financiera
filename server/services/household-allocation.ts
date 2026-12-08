import type { CurrencyCode, Prisma } from "@prisma/client";

type Money = number | Prisma.Decimal;

export type HouseholdExpense = {
  id: string;
  categoryId: string;
  categoryName: string;
  description: string | null;
  occurredAt: string;
  currency: CurrencyCode;
  amount: Money;
  historicalNet?: Money | null;
};

export type AllocationContribution = {
  id: string;
  currency: CurrencyCode;
  amount: Money;
  targetExpenseId: string | null;
};

type Cost = {
  original: bigint;
  assigned: bigint;
  direct: bigint;
  historical: bigint;
};

function cents(amount: Money) {
  return BigInt(amount.toFixed(2).replace(".", ""));
}

function emptyCost(): Cost {
  return { original: 0n, assigned: 0n, direct: 0n, historical: 0n };
}

function remaining(cost: Cost) {
  return cost.original - cost.assigned - cost.direct - cost.historical;
}

function accumulate(total: Cost, cost: Cost) {
  total.original += cost.original;
  total.assigned += cost.assigned;
  total.direct += cost.direct;
  total.historical += cost.historical;
}

function asMoney(amount: bigint) {
  return Number(amount) / 100;
}

function serializeCost(cost: Cost) {
  return {
    original: asMoney(cost.original),
    assigned: asMoney(cost.assigned),
    direct: asMoney(cost.direct),
    historical: asMoney(cost.historical),
    net: asMoney(remaining(cost)),
  };
}

function min(a: bigint, b: bigint) {
  return a < b ? a : b;
}

function distributeGeneral(costs: Map<string, Cost>, available: bigint) {
  const eligible = [...costs]
    .map(([id, cost]) => ({ id, cost, uncovered: remaining(cost) }))
    .filter(({ uncovered }) => uncovered > 0n);
  const uncoveredTotal = eligible.reduce((sum, row) => sum + row.uncovered, 0n);
  const applied = min(uncoveredTotal, available);
  if (applied === 0n) return;

  // Assign any remaining cents by largest remainder, breaking ties by expense ID.
  const ranked = eligible.map(({ id, cost, uncovered }) => {
    const numerator = applied * uncovered;
    const share = numerator / uncoveredTotal;
    cost.assigned += share;
    return { id, cost, share, remainder: numerator % uncoveredTotal };
  });
  const spare = Number(applied - ranked.reduce((sum, row) => sum + row.share, 0n));
  ranked.sort((a, b) => {
    if (a.remainder !== b.remainder) return a.remainder > b.remainder ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  for (const { cost } of ranked.slice(0, spare)) cost.assigned += 1n;
}

export function allocateHouseholdMonth(
  expenses: HouseholdExpense[],
  transfers: AllocationContribution[],
  directPayments: HouseholdExpense[],
) {
  const currencies = new Set([...expenses, ...transfers, ...directPayments].map(({ currency }) => currency));

  return [...currencies].sort().map((currency) => {
    const paid = expenses.filter((expense) => expense.currency === currency);
    const direct = directPayments.filter((expense) => expense.currency === currency);
    const costs = new Map<string, Cost>();
    for (const expense of paid) {
      const original = cents(expense.amount);
      const historicalNet = expense.historicalNet == null ? original : cents(expense.historicalNet);
      const historical = original - min(original, historicalNet < 0n ? 0n : historicalNet);
      costs.set(expense.id, { ...emptyCost(), original, historical });
    }

    let received = 0n;
    let general = 0n;
    for (const transfer of transfers) {
      if (transfer.currency !== currency) continue;
      const amount = cents(transfer.amount);
      received += amount;
      if (transfer.targetExpenseId === null) {
        general += amount;
        continue;
      }
      const target = costs.get(transfer.targetExpenseId);
      if (target) target.assigned += min(amount, remaining(target));
    }
    distributeGeneral(costs, general);

    const total = emptyCost();
    const categories = new Map<string, { name: string; cost: Cost }>();
    const addExpense = (expense: HouseholdExpense, cost: Cost, isDirect: boolean) => {
      accumulate(total, cost);
      const category = categories.get(expense.categoryId) ?? { name: expense.categoryName, cost: emptyCost() };
      accumulate(category.cost, cost);
      categories.set(expense.categoryId, category);
      const { id, categoryId, categoryName, description, occurredAt } = expense;
      return { id, categoryId, categoryName, description, occurredAt, isDirect, ...serializeCost(cost) };
    };

    const items = [
      ...paid.map((expense) => addExpense(expense, costs.get(expense.id)!, false)),
      ...direct.map((expense) => addExpense(
        expense,
        { ...emptyCost(), original: cents(expense.amount), direct: cents(expense.amount) },
        true,
      )),
    ].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || a.id.localeCompare(b.id));

    return {
      currency,
      ...serializeCost(total),
      received: asMoney(received),
      unapplied: asMoney(received - total.assigned),
      coverage: total.original > 0n ? Number(total.assigned * 10000n / total.original) / 100 : 0,
      categories: [...categories].map(([id, { name, cost }]) => ({ id, name, ...serializeCost(cost) }))
        .sort((a, b) => b.original - a.original || a.name.localeCompare(b.name, "es-AR")),
      items,
    };
  });
}

export type HouseholdMonthTotals = ReturnType<typeof allocateHouseholdMonth>[number];
export type HouseholdMonthSummary = Omit<HouseholdMonthTotals, "items" | "categories">;
