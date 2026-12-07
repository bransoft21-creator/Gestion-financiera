export const expenseScopes = ["hogar", "personal"] as const;
export type ExpenseScope = (typeof expenseScopes)[number];

export const expenseScopeOptions = [
  { value: "", label: "Todo" },
  { value: "hogar", label: "Hogar" },
  { value: "personal", label: "Personal" },
] as const;

type ScopeCategory = { id: string; name: string; parentId: string | null };

const defaultScopes = new Map<string, ExpenseScope>([
  ...[
    "alquiler", "alquiler / hipoteca", "expensas", "cochera", "luz", "gas",
    "internet", "internet / telefonia", "servicios (luz, gas, agua)", "supermercado",
  ].map((name): [string, ExpenseScope] => [name, "hogar"]),
  ["gimnasio", "personal"],
]);

function normalize(name: string) {
  return name.normalize("NFD").replace(/\p{Diacritic}/gu, "").trim().toLowerCase();
}

export function getExpenseCategoryScopes(categories: ScopeCategory[]) {
  const byId = new Map(categories.map((category) => [category.id, category]));
  const scopes = new Map<string, ExpenseScope>();

  for (const category of categories) {
    let current: ScopeCategory | undefined = category;
    let fallback: ExpenseScope | undefined;
    const visited = new Set<string>();

    while (current && !visited.has(current.id)) {
      visited.add(current.id);
      const name = normalize(current.name);
      if (name === "hogar" || name === "personal") {
        fallback = name;
        break;
      }
      fallback ??= defaultScopes.get(name);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }

    if (fallback) scopes.set(category.id, fallback);
  }

  return scopes;
}
