"use client";

import { useState, useEffect, useRef } from "react";
import {
  ArrowLeftRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  CircleSlash,
  Download,
  FolderTree,
  Globe,
  HelpCircle,
  KeyRound,
  LifeBuoy,
  Loader2,
  Mail,
  Monitor,
  Moon,
  Palette,
  ScanLine,
  Settings,
  Sun,
  TriangleAlert,
  Type,
} from "lucide-react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { ActionButton } from "@/components/ui-v2/action-button";
import {
  PremiumCard,
  PremiumCardContent,
  PremiumCardHeader,
  PremiumCardTitle,
} from "@/components/ui-v2/premium-card";
import { usePreferences } from "@/components/app/preferences-provider";
import { useTutorial } from "@/components/app/tutorial";
import { useFxRate } from "@/hooks/use-fx-rate";
import { trackProductEvent } from "@/lib/observability/client";
import Link from "next/link";

type Preferences = {
  theme: "system" | "dark" | "light";
  textSize: "normal" | "large";
  language: "es" | "en";
  primaryCurrency: "ARS" | "USD";
  onboardingGoals: string[];
};

type SettingsClientProps = {
  preferences: Preferences;
  integrationEnabled: boolean;
};

const faqs = [
  {
    q: "¿Meridian conecta con mi banco?",
    a: "No. Meridian no se conecta con bancos ni hace scraping. Registrás tus movimientos manualmente o usás Smart Import para subir capturas de pantalla o PDFs de tus resúmenes.",
  },
  {
    q: "¿Mis datos financieros son privados?",
    a: "Sí. Tus datos son tuyos y están protegidos. No se comparten con terceros. La IA solo accede a totales y promedios agregados, nunca a información personal o datos bancarios identificables.",
  },
  {
    q: "¿Cómo funciona el disponible real?",
    a: "Es tu ingreso menos los gastos registrados, el presupuesto reservado no gastado y las obligaciones próximas (recurrentes, metas, deudas). Representa lo que podés gastar sin comprometer ningún compromiso.",
  },
  {
    q: "¿Qué pasa si tengo cuentas en ARS y USD?",
    a: "Meridian muestra activos, pasivos y patrimonio separados por moneda. No suma ARS + USD para evitar conversiones incorrectas. Podés ver tu situación en cada moneda de forma independiente.",
  },
  {
    q: "¿Qué es Smart Import?",
    a: "Una función de IA que lee imágenes, PDFs o texto con movimientos bancarios y los convierte en transacciones. La IA extrae fecha, monto y descripción; vos revisás y confirmás antes de importar.",
  },
  {
    q: "¿Puedo exportar mis datos?",
    a: "Sí. Desde Datos y privacidad podés exportar todo en formato JSON (con metadata completa) o un CSV con tus movimientos para usar en planillas.",
  },
  {
    q: "¿Cómo funcionan las categorías?",
    a: "Las categorías agrupan tus transacciones para reportes y presupuesto. Podés crear las tuyas, editarlas y asignarles ícono y color. Los gastos sin categoría cuentan en el consumo y aparecen como «Sin categoría» en el tablero.",
  },
  {
    q: "¿Meridian reemplaza una planilla de Excel?",
    a: "Depende. Meridian calcula el disponible real, detecta alertas y genera análisis automáticos con IA. No tiene fórmulas personalizadas ni gráficos ad-hoc, pero sí da contexto financiero instantáneo sin trabajo manual.",
  },
  {
    q: "¿Qué pasa si borro mis datos?",
    a: "Se eliminan permanentemente todos tus registros: cuentas, transacciones, presupuestos, metas, deudas y análisis IA. Tu cuenta de acceso (email y contraseña) queda intacta y podés empezar de cero. No se puede deshacer.",
  },
];

export function SettingsClient({ preferences: initialPrefs, integrationEnabled }: SettingsClientProps) {
  const router = useRouter();
  const { start: startTutorial } = useTutorial();
  const { updatePreference } = usePreferences();
  const { rate: fxRate, setRate: setFxRate, loaded: fxLoaded } = useFxRate();
  const [fxInput, setFxInput] = useState<string>("");
  const [openFaq, setOpenFaq] = useState<number | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteInput, setDeleteInput] = useState("");
  const [isDeleting, setIsDeleting] = useState(false);
  const modalCardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!deleteOpen) return;
    const vv = window.visualViewport;
    if (!vv) return;
    const el = modalCardRef.current;
    if (!el) return;
    const adjust = () => {
      const keyboard = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      if (keyboard > 0) {
        el.style.bottom = `${keyboard}px`;
        el.style.maxHeight = `${vv.height - 8}px`;
        el.style.overflowY = "auto";
      } else {
        el.style.bottom = "";
        el.style.maxHeight = "";
        el.style.overflowY = "";
      }
    };
    vv.addEventListener("resize", adjust);
    vv.addEventListener("scroll", adjust);
    adjust();
    return () => {
      vv.removeEventListener("resize", adjust);
      vv.removeEventListener("scroll", adjust);
      el.style.bottom = "";
      el.style.maxHeight = "";
      el.style.overflowY = "";
    };
  }, [deleteOpen]);
  const [isExporting, setIsExporting] = useState(false);
  const [prefs, setPrefs] = useState<Preferences>(initialPrefs);

  // Sync fxInput once localStorage rate is loaded
  useEffect(() => {
    if (!fxLoaded) return;
    const timer = window.setTimeout(() => { setFxInput(String(fxRate)); }, 0);
    return () => window.clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fxLoaded]);

  async function savePreference<K extends keyof Preferences>(key: K, value: Preferences[K]) {
    setPrefs((p) => ({ ...p, [key]: value }));
    await updatePreference(key, value);
  }

  async function handleExport(format: "json" | "transactions-csv") {
    setIsExporting(true);
    try {
      const response = await fetch(format === "json" ? "/api/user/export" : "/api/user/export?format=transactions-csv");
      if (!response.ok) {
        toast.error("No se pudo generar el export. Intentá de nuevo.");
        return;
      }
      const blob = await response.blob();
      const date = new Date().toISOString().slice(0, 10);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = format === "json" ? `meridian-export-${date}.json` : `meridian-movimientos-${date}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success(format === "json" ? "Export JSON generado." : "CSV de movimientos generado.");
    } catch {
      toast.error("Error de red. Verificá tu conexión.");
    } finally {
      setIsExporting(false);
    }
  }

  async function handleDeleteData() {
    if (deleteInput !== "ELIMINAR") return;
    setIsDeleting(true);
    try {
      const response = await fetch("/api/user/data", { method: "DELETE" });
      if (!response.ok) {
        toast.error("No se pudo borrar la información. Intentá de nuevo.");
        return;
      }
      toast.success("Información financiera eliminada. Tu cuenta de acceso sigue activa.");
      setDeleteOpen(false);
      setDeleteInput("");
      router.push("/dashboard");
    } catch {
      toast.error("Error de red. Verificá tu conexión.");
    } finally {
      setIsDeleting(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-8">

      {/* Header */}
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-border bg-muted/50 text-muted-foreground">
          <Settings className="h-5 w-5" aria-hidden="true" />
        </div>
        <div>
          <h1 className="text-xl font-bold text-foreground">Ajustes</h1>
          <p className="text-sm text-muted-foreground">Preferencias y configuración de Meridian</p>
        </div>
      </div>

      {/* ── Apariencia ── */}
      <Section icon={Palette} title="Apariencia">
        <div className="px-5 py-4">
          <div className="mb-3 flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border bg-muted/30 text-muted-foreground">
              <Palette className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <p className="text-sm font-semibold text-foreground">Tema</p>
              <p className="text-xs text-muted-foreground">Apariencia visual de la interfaz</p>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {([
              { value: "system", label: "Sistema", icon: Monitor },
              { value: "dark",   label: "Oscuro",  icon: Moon },
              { value: "light",  label: "Claro",   icon: Sun },
            ] as const).map(({ value, label, icon: Icon }) => (
              <button
                key={value}
                type="button"
                onClick={() => void savePreference("theme", value)}
                className={`flex flex-col items-center gap-2 rounded-2xl border px-3 py-3 text-xs font-medium transition-all ${
                  prefs.theme === value
                    ? "border-teal-400/30 bg-teal-400/10 text-teal-300"
                    : "border-border bg-muted/30 text-muted-foreground hover:bg-muted/60"
                }`}
              >
                <Icon className="h-5 w-5" aria-hidden="true" />
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="border-t border-border/50 px-5 py-4">
          <div className="mb-3 flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border bg-muted/30 text-muted-foreground">
              <Type className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <p className="text-sm font-semibold text-foreground">Tamaño de texto</p>
              <p className="text-xs text-muted-foreground">Ajustá la legibilidad del contenido</p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {([
              { value: "normal", label: "Normal" },
              { value: "large",  label: "Grande" },
            ] as const).map(({ value, label }) => (
              <button
                key={value}
                type="button"
                onClick={() => void savePreference("textSize", value)}
                className={`flex items-center justify-center rounded-2xl border px-3 py-3 text-sm font-medium transition-all ${
                  prefs.textSize === value
                    ? "border-teal-400/30 bg-teal-400/10 text-teal-300"
                    : "border-border bg-muted/30 text-muted-foreground hover:bg-muted/60"
                } ${value === "large" ? "text-base" : ""}`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </Section>

      {/* ── Región e idioma ── */}
      <Section icon={Globe} title="Región e idioma">
        <div className="px-5 py-4">
          <div className="mb-3 flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border bg-muted/30 text-muted-foreground">
              <Globe className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <p className="text-sm font-semibold text-foreground">Moneda principal</p>
              <p className="text-xs text-muted-foreground">Default en formularios. Números y fechas en formato Argentina</p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {(["ARS", "USD"] as const).map((currency) => (
              <button
                key={currency}
                type="button"
                onClick={() => void savePreference("primaryCurrency", currency)}
                className={`flex items-center justify-center gap-2 rounded-2xl border px-3 py-3 text-sm font-semibold transition-all ${
                  prefs.primaryCurrency === currency
                    ? "border-teal-400/30 bg-teal-400/10 text-teal-300"
                    : "border-border bg-muted/30 text-muted-foreground hover:bg-muted/60"
                }`}
              >
                {currency === "ARS" ? "🇦🇷" : "🇺🇸"} {currency}
              </button>
            ))}
          </div>
          <p className="mt-3 text-[11px] text-muted-foreground">
            No convierte ni suma monedas. Solo define el default en formularios.
          </p>
        </div>

        <div className="border-t border-border/50 px-5 py-4">
          <div className="mb-3 flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border bg-muted/30 text-muted-foreground">
              <Type className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <p className="text-sm font-semibold text-foreground">Idioma de la app</p>
              <p className="text-xs text-muted-foreground">Se guardará la preferencia cuando llegue la traducción completa</p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {([
              { value: "es", label: "Español" },
              { value: "en", label: "English" },
            ] as const).map(({ value, label }) => (
              <button
                key={value}
                type="button"
                onClick={() => void savePreference("language", value)}
                className={`relative flex flex-col items-center gap-1.5 rounded-2xl border px-3 py-3 text-sm font-medium transition-all ${
                  prefs.language === value
                    ? "border-teal-400/30 bg-teal-400/10 text-teal-300"
                    : "border-border bg-muted/30 text-muted-foreground hover:bg-muted/60"
                }`}
              >
                {label}
                {value === "en" && (
                  <span className="rounded-full border border-border bg-muted/50 px-2 py-0.5 text-[10px] text-muted-foreground">
                    Próximamente
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>

        <div className="border-t border-border/50 px-5 py-4">
          <div className="mb-3 flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border bg-muted/30 text-muted-foreground">
              <ArrowLeftRight className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <p className="text-sm font-semibold text-foreground">Tipo de cambio USD → ARS</p>
              <p className="text-xs text-muted-foreground">Estimado manual para mostrar equivalencias en el dashboard</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">1 USD =</span>
              <input
                type="number"
                min="1"
                step="1"
                value={fxInput}
                onChange={(e) => setFxInput(e.target.value)}
                onBlur={() => {
                  const parsed = Number(fxInput);
                  if (Number.isFinite(parsed) && parsed > 0) {
                    setFxRate(parsed);
                    trackProductEvent("fx_rate_updated", {
                      fxRateBucket: parsed < 800 ? "low" : parsed < 1500 ? "mid" : "high",
                    });
                  } else {
                    setFxInput(String(fxRate));
                  }
                }}
                className="w-full rounded-xl border border-border bg-muted/30 py-2.5 pl-14 pr-12 text-sm font-semibold tabular-nums text-foreground outline-none focus:border-teal-400/30 focus:ring-1 focus:ring-teal-400/20"
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">ARS</span>
            </div>
          </div>
          <p className="mt-2.5 text-[11px] leading-4 text-muted-foreground">
            Solo afecta las estimaciones visuales. No se usa para cálculos financieros ni conversiones reales.
          </p>
        </div>
      </Section>

      {/* ── Organización ── */}
      <Section icon={FolderTree} title="Organización">
        <SettingRow
          icon={FolderTree}
          label="Categorías"
          description="Administrá y organizá tus categorías de gastos e ingresos"
          action={
            <Link
              href="/categories"
              className="flex shrink-0 items-center gap-1 rounded-xl border border-border bg-muted/30 px-3 py-1.5 text-xs font-semibold text-muted-foreground transition hover:bg-muted/70 hover:text-foreground"
            >
              Ir
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          }
        />
        <SettingRow
          icon={ScanLine}
          label="Revisar movimientos"
          description="Detectá movimientos sin categoría y datos que afectan reportes"
          action={
            <Link
              href="/settings/data-quality"
              className="flex shrink-0 items-center gap-1 rounded-xl border border-border bg-muted/30 px-3 py-1.5 text-xs font-semibold text-muted-foreground transition hover:bg-muted/70 hover:text-foreground"
            >
              Ir
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          }
        />
      </Section>

      {/* ── Datos y privacidad ── */}
      <Section icon={KeyRound} title="Datos y privacidad">
        {integrationEnabled && (
          <SettingRow icon={KeyRound} label="Acceso de Trinity" description="Administrá permisos y revisá cambios pendientes."
            action={<Link href="/settings/trinity" className="rounded-xl border px-3 py-1.5 text-xs font-semibold">Gestionar</Link>} />
        )}
        <SettingRow
          icon={KeyRound}
          label="Contraseña"
          description="Solicitá un enlace seguro para crear una contraseña nueva"
          action={
            <Link
              href="/login?mode=forgot"
              className="shrink-0 rounded-xl border border-border bg-muted/30 px-3 py-1.5 text-xs font-semibold text-muted-foreground transition hover:bg-muted/70 hover:text-foreground"
            >
              Recuperar
            </Link>
          }
        />
        <SettingRow
          icon={Download}
          label="Exportar datos"
          description="JSON completo con metadata, esquema, fecha, zona horaria y conteos"
          action={
            <ActionButton
              variant="glass"
              size="sm"
              onClick={() => void handleExport("json")}
              disabled={isExporting}
            >
              {isExporting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {isExporting ? "Generando…" : "Exportar"}
            </ActionButton>
          }
        />
        <SettingRow
          icon={Download}
          label="CSV de movimientos"
          description="Formato simple para planillas. No incluye contraseñas ni datos de otros usuarios"
          action={
            <ActionButton
              variant="glass"
              size="sm"
              onClick={() => void handleExport("transactions-csv")}
              disabled={isExporting}
            >
              {isExporting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              CSV
            </ActionButton>
          }
        />
        <div className="px-5 py-3">
          <p className="text-xs leading-5 text-muted-foreground">
            Podés controlar qué datos exportás y qué permisos otorgás a una integración. Las exportaciones incluyen fecha y zona horaria.
          </p>
        </div>
      </Section>

      {/* ── Tutorial y soporte ── */}
      <Section icon={LifeBuoy} title="Tutorial y soporte">
        <SettingRow
          icon={BookOpen}
          label="Tutorial interactivo"
          description="Repasá las funciones principales de Meridian paso a paso"
          action={
            <ActionButton variant="glass" size="sm" onClick={startTutorial}>
              Ver tutorial
            </ActionButton>
          }
        />
        <SettingRow
          icon={Mail}
          label="Escribirnos"
          description="Comentarios, sugerencias o reportar un problema"
          action={
            <a
              href="mailto:bransoft21@gmail.com?subject=Meridian%20%E2%80%94%20Feedback&body=Hola%2C%20quiero%20compartir%20lo%20siguiente%3A%0A%0A"
              className="shrink-0 rounded-xl border border-border bg-muted/30 px-3 py-1.5 text-xs font-semibold text-muted-foreground transition hover:bg-muted/70 hover:text-foreground"
            >
              Escribir
            </a>
          }
        />
      </Section>

      {/* ── Preguntas frecuentes ── */}
      <Section icon={HelpCircle} title="Preguntas frecuentes">
        <div className="divide-y divide-border/50">
          {faqs.map((faq, i) => (
            <button
              key={i}
              type="button"
              onClick={() => setOpenFaq(openFaq === i ? null : i)}
              className="w-full px-5 py-4 text-left transition hover:bg-muted/20"
              aria-expanded={openFaq === i}
            >
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm font-medium text-foreground">{faq.q}</span>
                {openFaq === i
                  ? <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  : <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                }
              </div>
              {openFaq === i && (
                <p className="mt-2.5 text-[13px] leading-[1.6] text-muted-foreground">{faq.a}</p>
              )}
            </button>
          ))}
        </div>
      </Section>

      {/* ── Zona de riesgo ── */}
      <PremiumCard className="border-rose-500/15 bg-rose-500/[0.04]">
        <PremiumCardHeader className="border-b border-rose-500/10 pb-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-rose-500/20 bg-rose-500/10 text-rose-400">
              <TriangleAlert className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <PremiumCardTitle className="text-sm text-rose-200">Zona de riesgo</PremiumCardTitle>
              <p className="text-xs text-muted-foreground">Las acciones de esta sección son irreversibles</p>
            </div>
          </div>
        </PremiumCardHeader>
        <PremiumCardContent className="p-0">
          <div className="flex items-start justify-between gap-4 px-5 py-4">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border bg-muted/30 text-muted-foreground">
                <CircleSlash className="h-4 w-4" aria-hidden="true" />
              </div>
              <div>
                <p className="text-sm font-semibold text-foreground">Borrar toda la información</p>
                <p className="mt-0.5 text-xs leading-4 text-muted-foreground">
                  Elimina cuentas, transacciones, presupuestos, metas, deudas y recurrentes. Tu cuenta de acceso queda intacta.
                </p>
              </div>
            </div>
            <ActionButton
              type="button"
              variant="danger"
              size="sm"
              className="shrink-0"
              onClick={() => { setDeleteOpen(true); setDeleteInput(""); }}
            >
              Borrar
            </ActionButton>
          </div>
        </PremiumCardContent>
      </PremiumCard>

      {/* ── Dialog: Borrar datos ── */}
      {deleteOpen && (
        <div className="fixed inset-0 z-[140]">
          <div
            className="absolute inset-0 bg-black/70 backdrop-blur-sm"
            onClick={() => { setDeleteOpen(false); setDeleteInput(""); }}
          />
          <div
            ref={modalCardRef}
            className="fixed inset-x-4 bottom-0 mx-auto w-full max-w-md rounded-t-[28px] border border-border bg-card/98 p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] shadow-2xl sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:w-full sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-[28px] sm:pb-6"
          >
              <div className="mb-5 flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-rose-500/20 bg-rose-500/10 text-rose-400">
                  <TriangleAlert className="h-5 w-5" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-foreground">Borrar toda la información</h2>
                  <p className="text-xs text-muted-foreground">Esta acción es irreversible</p>
                </div>
              </div>
              <div className="mb-5 rounded-2xl border border-rose-500/15 bg-rose-500/[0.06] p-4">
                <p className="text-xs leading-5 text-muted-foreground">
                  Se eliminarán permanentemente todas las cuentas, transacciones, presupuestos, metas, deudas, recurrentes y análisis IA.{" "}
                  <strong className="text-rose-300">No se puede deshacer.</strong>
                </p>
                <p className="mt-2 text-xs leading-5 text-muted-foreground">
                  Tu cuenta de acceso (email y contraseña) queda intacta.
                </p>
              </div>
              <div className="mb-4 space-y-2">
                <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Escribí <span className="font-bold text-rose-300">ELIMINAR</span> para confirmar
                </label>
                <input
                  type="text"
                  value={deleteInput}
                  onChange={(e) => setDeleteInput(e.target.value)}
                  placeholder="ELIMINAR"
                  className="w-full rounded-xl border border-border bg-muted/30 px-4 py-3 text-sm text-foreground placeholder-zinc-600 outline-none focus:border-rose-500/40 focus:ring-1 focus:ring-rose-500/20"
                  autoComplete="off"
                />
              </div>
              <div className="flex gap-3">
                <ActionButton
                  type="button"
                  variant="glass"
                  className="flex-1"
                  onClick={() => { setDeleteOpen(false); setDeleteInput(""); }}
                >
                  Cancelar
                </ActionButton>
                <ActionButton
                  type="button"
                  variant="danger"
                  className="flex-1"
                  disabled={deleteInput !== "ELIMINAR" || isDeleting}
                  onClick={() => void handleDeleteData()}
                >
                  {isDeleting ? "Borrando…" : "Confirmar borrado"}
                </ActionButton>
              </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Section({
  icon: Icon,
  title,
  children,
}: {
  icon: React.ElementType;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 px-1">
        <Icon className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
        <h2 className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">{title}</h2>
      </div>
      <PremiumCard>
        <PremiumCardContent className="divide-y divide-border/50 p-0">
          {children}
        </PremiumCardContent>
      </PremiumCard>
    </div>
  );
}

function SettingRow({
  icon: Icon,
  label,
  description,
  action,
}: {
  icon: React.ElementType;
  label: string;
  description: string;
  action: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4 px-5 py-4">
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border bg-muted/30 text-muted-foreground">
          <Icon className="h-4 w-4" aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-foreground">{label}</p>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
      </div>
      <div className="shrink-0">{action}</div>
    </div>
  );
}
