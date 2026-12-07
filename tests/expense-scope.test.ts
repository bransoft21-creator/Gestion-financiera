import assert from "node:assert/strict";
import { it } from "node:test";
import { getExpenseCategoryScopes } from "../lib/expense-scope";
import { listTransactionsSchema } from "../server/schemas/transactions";

it("classifies known household expenses and inherits explicitly assigned category groups", () => {
  const scopes = getExpenseCategoryScopes([
    { id: "groceries", name: "Supermercado", parentId: null },
    { id: "internet", name: "Internet / Telefonía", parentId: null },
    { id: "gym", name: "Gimnasio", parentId: null },
    { id: "home", name: "Hogar", parentId: null },
    { id: "home-pet", name: "Mascotas", parentId: "home" },
    { id: "personal", name: "Personal", parentId: null },
    { id: "custom", name: "Supermercado", parentId: "personal" },
    { id: "unknown", name: "Otros", parentId: null },
  ]);

  assert.equal(scopes.get("groceries"), "hogar");
  assert.equal(scopes.get("internet"), "hogar");
  assert.equal(scopes.get("gym"), "personal");
  assert.equal(scopes.get("home-pet"), "hogar");
  assert.equal(scopes.get("custom"), "personal");
  assert.equal(scopes.has("unknown"), false);
});

it("shares the optional scope validation for movements and CSV export", () => {
  assert.equal(listTransactionsSchema.parse({ householdId: "example", scope: "personal" }).scope, "personal");
  assert.equal(listTransactionsSchema.parse({ householdId: "example" }).scope, undefined);
  assert.equal(listTransactionsSchema.safeParse({ householdId: "example", scope: "unknown" }).success, false);
});
