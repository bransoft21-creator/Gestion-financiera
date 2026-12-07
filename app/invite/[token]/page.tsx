import Link from "next/link";

export default function InvitePage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 p-6">
      <h1 className="text-2xl font-semibold">Invitación archivada</h1>
      <p className="text-sm text-muted-foreground">Meridian es de uso personal.</p>
      <Link href="/login" className="w-fit text-sm font-semibold text-primary underline">Ir al inicio de sesión</Link>
    </main>
  );
}
