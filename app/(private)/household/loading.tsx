export default function HouseholdLoading() {
  return (
    <div role="status" className="space-y-5">
      <span className="sr-only">Cargando historial compartido…</span>
      <div className="h-8 w-48 animate-pulse rounded-xl bg-muted" />
      <div className="h-32 animate-pulse rounded-2xl border border-border bg-muted/20" />
    </div>
  );
}
