import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { Save, Info, Upload, Film, Download, Copy, QrCode, Volume2, Printer } from "lucide-react";
import {
  DEFAULT_TV_VOICE,
  parseTvVoiceSettings,
  rateLabel,
  SPANISH_VOICE_CATALOG,
  speakTvUtterance,
  VOICE_PREVIEW_TEXT,
  VOICE_RATE_MAX,
  VOICE_RATE_MIN,
  VOICE_RATE_STEP,
} from "@/lib/tv-voice";
import {
  DEFAULT_THERMAL_PRINTER,
  parseThermalPrinterSettings,
  type ThermalPrinterSettings,
} from "@/lib/thermal-printer";
import { parseDayQueueSettings } from "@/lib/day-queue-settings";

export const Route = createFileRoute("/_authenticated/admin/settings")({
  head: () => ({ meta: [{ title: "Configuración — SIGAT" }] }),
  component: SettingsPage,
});

type Row = { key: string; value: Record<string, unknown> };
export type VideoSource = "none" | "file" | "youtube" | "url" | "iframe";

const MAX_VIDEO_BYTES = 100 * 1024 * 1024; // 100 MB
const CITIZEN_QR_URL = "https://turn-hub-flow.vercel.app";
const STAFF_URL = "https://turn-hub-flow.vercel.app/staff";

function SettingsPage() {
  const fileRef = useRef<HTMLInputElement>(null);
  const [hoursStart, setHoursStart] = useState("08:30");
  const [hoursEnd, setHoursEnd] = useState("16:30");
  const [institution, setInstitution] = useState("Jefatura de Recaudaciones");
  const [subtitle, setSubtitle] = useState("Sistema Integral de Gestión de Atención por Turnos");
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [voiceLang, setVoiceLang] = useState(DEFAULT_TV_VOICE.voiceLang);
  const [voiceRate, setVoiceRate] = useState(DEFAULT_TV_VOICE.rate);
  const [videoEnabled, setVideoEnabled] = useState(false);
  const [videoSource, setVideoSource] = useState<VideoSource>("file");
  const [videoUrl, setVideoUrl] = useState("");
  const [videoFileName, setVideoFileName] = useState("");
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [thermal, setThermal] = useState<ThermalPrinterSettings>(DEFAULT_THERMAL_PRINTER);
  const [queueOperator, setQueueOperator] = useState(true);
  const [queueHost, setQueueHost] = useState(true);
  const [queueCitizen, setQueueCitizen] = useState(false);

  useEffect(() => {
    QRCode.toDataURL(CITIZEN_QR_URL, { width: 512, margin: 2, errorCorrectionLevel: "M" })
      .then(setQrDataUrl)
      .catch(() => toast.error("No se pudo generar el QR"));
  }, []);

  useEffect(() => {
    supabase.from("settings").select("*").then(({ data }) => {
      const r = (data ?? []) as Row[];
      const hours = r.find((x) => x.key === "working_hours")?.value as { start?: string; end?: string } | undefined;
      const tv = r.find((x) => x.key === "tv_display")?.value as {
        institution?: string;
        subtitle?: string;
        videoEnabled?: boolean;
        videoSource?: VideoSource;
        videoUrl?: string;
        videoFileName?: string;
      } | undefined;
      const sound = r.find((x) => x.key === "sound")?.value as Record<string, unknown> | undefined;
      const thermalRow = r.find((x) => x.key === "thermal_printer")?.value;
      const queues = parseDayQueueSettings(r.find((x) => x.key === "day_queues")?.value);
      setQueueOperator(queues.operator);
      setQueueHost(queues.host);
      setQueueCitizen(queues.citizen);
      if (hours?.start) setHoursStart(hours.start);
      if (hours?.end) setHoursEnd(hours.end);
      if (tv?.institution) setInstitution(tv.institution);
      if (tv?.subtitle) setSubtitle(tv.subtitle);
      if (typeof tv?.videoEnabled === "boolean") setVideoEnabled(tv.videoEnabled);
      if (tv?.videoSource) setVideoSource(tv.videoSource === "none" ? "file" : tv.videoSource);
      if (tv?.videoUrl) setVideoUrl(tv.videoUrl);
      if (tv?.videoFileName) setVideoFileName(tv.videoFileName);
      if (typeof sound?.enabled === "boolean") setSoundEnabled(sound.enabled as boolean);
      if (typeof sound?.voice === "boolean") setVoiceEnabled(sound.voice as boolean);
      const parsed = parseTvVoiceSettings(sound);
      setVoiceLang(parsed.voiceLang);
      setVoiceRate(parsed.rate);
      setThermal(parseThermalPrinterSettings(thermalRow));
    });
  }, []);

  async function uploadVideo(file: File) {
    if (!file.type.startsWith("video/")) {
      toast.error("Selecciona un archivo de video (MP4, WebM, etc.)");
      return;
    }
    if (file.size > MAX_VIDEO_BYTES) {
      toast.error("El video no debe superar 100 MB");
      return;
    }

    setUploading(true);
    const ext = file.name.split(".").pop()?.toLowerCase() || "mp4";
    const path = `tv/loop-${Date.now()}.${ext}`;
    const { error } = await supabase.storage.from("tv-media").upload(path, file, {
      cacheControl: "3600",
      upsert: true,
      contentType: file.type,
    });
    if (error) {
      setUploading(false);
      toast.error(error.message);
      return;
    }

    const { data } = supabase.storage.from("tv-media").getPublicUrl(path);
    setVideoUrl(data.publicUrl);
    setVideoFileName(file.name);
    setVideoSource("file");
    setVideoEnabled(true);
    setUploading(false);
    toast.success("Video subido. Guarda la configuración para aplicarlo en la TV.");
  }

  async function save() {
    setLoading(true);
    const updates = [
      { key: "working_hours", value: { start: hoursStart, end: hoursEnd } },
      {
        key: "tv_display",
        value: {
          institution,
          subtitle,
          videoEnabled,
          videoSource: videoEnabled ? videoSource : "none",
          videoUrl: videoUrl.trim(),
          videoFileName: videoFileName || null,
        },
      },
      {
        key: "sound",
        value: {
          enabled: soundEnabled,
          voice: voiceEnabled,
          voiceURI: "",
          voiceName: voiceLang === "es-MX" ? "Dalia" : "",
          voiceLang,
          rate: voiceRate,
        },
      },
      {
        key: "thermal_printer",
        value: {
          enabled: thermal.enabled,
          host: thermal.host.trim(),
          port: thermal.port || 9100,
          autoCut: thermal.autoCut,
        },
      },
      {
        key: "day_queues",
        value: {
          operator: queueOperator,
          host: queueHost,
          citizen: queueCitizen,
        },
      },
    ];
    const { error } = await supabase.from("settings").upsert(updates);
    setLoading(false);
    if (error) return toast.error(error.message);
    toast.success("Configuración guardada");
  }

  function downloadQr() {
    if (!qrDataUrl) return;
    const a = document.createElement("a");
    a.href = qrDataUrl;
    a.download = "sigat-qr.png";
    a.click();
  }

  async function copyUrl() {
    try {
      await navigator.clipboard.writeText(CITIZEN_QR_URL);
      toast.success("URL copiada");
    } catch {
      toast.error("No se pudo copiar la URL");
    }
  }

  async function copyStaffUrl() {
    try {
      await navigator.clipboard.writeText(STAFF_URL);
      toast.success("URL de funcionarios copiada");
    } catch {
      toast.error("No se pudo copiar la URL");
    }
  }

  const europeVoices = SPANISH_VOICE_CATALOG.filter((v) => v.group === "europa");
  const latinVoices = SPANISH_VOICE_CATALOG.filter((v) => v.group === "latinoamerica");

  return (
    <div className="p-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] md:p-10">
      <h1 className="text-2xl font-extrabold md:text-3xl">Configuración</h1>
      <p className="text-sm text-muted-foreground">Horarios, pantalla, video, sonidos, impresora térmica, colas y QR</p>

      <div className="mt-5 grid gap-4 md:mt-6 md:grid-cols-2 md:gap-6">
        <Card title="Horario de atención">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Inicio"><input type="time" value={hoursStart} onChange={(e) => setHoursStart(e.target.value)} className="input" /></Field>
            <Field label="Fin"><input type="time" value={hoursEnd} onChange={(e) => setHoursEnd(e.target.value)} className="input" /></Field>
          </div>
        </Card>
        <Card title="Colas del día">
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={queueOperator}
              onChange={(e) => setQueueOperator(e.target.checked)}
            />
            <span>
              Mostrar la cola del día en el operador
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Lista y búsqueda de turnos en el puesto de atención.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={queueHost}
              onChange={(e) => setQueueHost(e.target.checked)}
            />
            <span>
              Mostrar la cola del día en el mostrador
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Lista para quien saca turnos en recepción.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={queueCitizen}
              onChange={(e) => setQueueCitizen(e.target.checked)}
            />
            <span>
              Mostrar la cola del día en el celular
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Página donde el contribuyente saca su turno y busca su número.
              </span>
            </span>
          </label>
          <p className="flex items-start gap-2 rounded-lg bg-accent/50 p-3 text-xs text-muted-foreground">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            Si una cola está apagada, esa pantalla deja de consultar la lista del día. Guardá los cambios para aplicar.
          </p>
        </Card>
        <Card title="Pantalla TV — textos">
          <Field label="Institución"><input value={institution} onChange={(e) => setInstitution(e.target.value)} className="input" /></Field>
          <Field label="Subtítulo"><input value={subtitle} onChange={(e) => setSubtitle(e.target.value)} className="input" /></Field>
        </Card>

        <Card title="Pantalla TV — video">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={videoEnabled} onChange={(e) => setVideoEnabled(e.target.checked)} />
            Mostrar video en la pantalla
          </label>
          {videoEnabled && (
            <>
              <Field label="Tipo de fuente">
                <select
                  value={videoSource}
                  onChange={(e) => setVideoSource(e.target.value as VideoSource)}
                  className="input"
                >
                  <option value="file">Archivo de la computadora (recomendado)</option>
                  <option value="youtube">YouTube</option>
                  <option value="url">URL directa de video</option>
                  <option value="iframe">Página web embebida</option>
                </select>
              </Field>

              {videoSource === "file" && (
                <div className="space-y-3">
                  <input
                    ref={fileRef}
                    type="file"
                    accept="video/mp4,video/webm,video/ogg,video/quicktime,.mp4,.webm,.mov"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void uploadVideo(f);
                      e.target.value = "";
                    }}
                  />
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => fileRef.current?.click()}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-background px-4 py-6 text-sm font-semibold hover:border-primary/50 hover:bg-accent disabled:opacity-50"
                  >
                    <Upload className="h-4 w-4" />
                    {uploading ? "Subiendo video…" : "Elegir video de la computadora"}
                  </button>
                  {videoUrl ? (
                    <div className="flex items-start gap-3 rounded-xl border border-border bg-accent/40 p-3">
                      <Film className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                      <div className="min-w-0 text-xs">
                        <p className="truncate font-semibold">{videoFileName || "Video cargado"}</p>
                        <p className="mt-1 break-all text-muted-foreground">{videoUrl}</p>
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">Aún no hay video cargado.</p>
                  )}
                  <p className="flex items-start gap-2 rounded-lg bg-accent/50 p-3 text-xs text-muted-foreground">
                    <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    Formatos: MP4 / WebM (máx. 100 MB). Se guarda en la nube y se reproduce en bucle sin sonido en la TV.
                  </p>
                </div>
              )}

              {videoSource !== "file" && (
                <>
                  <Field label={videoSource === "youtube" ? "URL de YouTube" : videoSource === "url" ? "URL del video" : "URL de la página"}>
                    <input
                      value={videoUrl}
                      onChange={(e) => setVideoUrl(e.target.value)}
                      placeholder={
                        videoSource === "youtube"
                          ? "https://www.youtube.com/watch?v=... o https://youtu.be/..."
                          : videoSource === "url"
                            ? "https://ejemplo.com/video.mp4"
                            : "https://ejemplo.com/pagina"
                      }
                      className="input"
                    />
                  </Field>
                  <p className="flex items-start gap-2 rounded-lg bg-accent/50 p-3 text-xs text-muted-foreground">
                    <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    {videoSource === "youtube" && "Se reproduce en bucle, sin sonido, para no interferir con el llamado de turnos."}
                    {videoSource === "url" && "Enlace directo a un archivo .mp4 o .webm público."}
                    {videoSource === "iframe" && "La página debe permitir embeberse (sin X-Frame-Options que lo bloquee)."}
                  </p>
                </>
              )}
            </>
          )}
        </Card>

        <Card title="Sonido y voz">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={soundEnabled} onChange={(e) => setSoundEnabled(e.target.checked)} /> Activar sonido
          </label>
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={voiceEnabled} onChange={(e) => setVoiceEnabled(e.target.checked)} /> Anunciar por voz
          </label>
          {voiceEnabled && (
            <>
              <Field label="Acento / país">
                <select
                  value={voiceLang}
                  onChange={(e) => setVoiceLang(e.target.value || DEFAULT_TV_VOICE.voiceLang)}
                  className="input"
                >
                  <optgroup label="España">
                    {europeVoices.map((v) => (
                      <option key={v.lang} value={v.lang}>
                        {v.label}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="América Latina">
                    {latinVoices.map((v) => (
                      <option key={v.lang} value={v.lang}>
                        {v.label}
                      </option>
                    ))}
                  </optgroup>
                </select>
              </Field>
              <Field label={`Velocidad: ${rateLabel(voiceRate)} (${voiceRate.toFixed(2)}×)`}>
                <input
                  type="range"
                  min={VOICE_RATE_MIN}
                  max={VOICE_RATE_MAX}
                  step={VOICE_RATE_STEP}
                  value={voiceRate}
                  onChange={(e) => setVoiceRate(Number(e.target.value))}
                  className="mt-2 w-full accent-primary"
                />
                <div className="mt-1 flex justify-between text-[11px] text-muted-foreground">
                  <span>Más lenta</span>
                  <span>Más rápida</span>
                </div>
              </Field>
              <button
                type="button"
                onClick={() => {
                  void speakTvUtterance(VOICE_PREVIEW_TEXT, {
                    voiceURI: "",
                    voiceName: voiceLang === "es-MX" ? "Dalia" : "",
                    voiceLang,
                    rate: voiceRate,
                  }, { interrupt: true }).catch(() => toast.error("No se pudo reproducir la prueba"));
                }}
                className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-full border border-border px-4 py-2 text-sm font-semibold hover:bg-accent sm:w-auto"
              >
                <Volume2 className="h-4 w-4" /> Probar voz
              </button>
            </>
          )}
          <p className="mt-3 flex items-start gap-2 rounded-lg bg-accent/50 p-3 text-xs text-muted-foreground">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            La lista de países es la misma en celular y computadora. El acento real depende de las voces instaladas en la TV: si no hay voz de ese país, se usa la más cercana (México o España).
          </p>
        </Card>

        <Card title="Impresora térmica (RawBT / Android)">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={thermal.enabled}
              onChange={(e) => setThermal((t) => ({ ...t, enabled: e.target.checked }))}
            />
            Usar RawBT en Android (rápida, con corte)
          </label>
          {thermal.enabled && (
            <>
              <Field label="IP de la impresora">
                <input
                  value={thermal.host}
                  onChange={(e) => setThermal((t) => ({ ...t, host: e.target.value }))}
                  className="input"
                  placeholder="192.168.1.50"
                  inputMode="decimal"
                  autoComplete="off"
                />
              </Field>
              <Field label="Puerto">
                <input
                  type="number"
                  value={thermal.port}
                  onChange={(e) => setThermal((t) => ({ ...t, port: Number(e.target.value) || 9100 }))}
                  className="input"
                  placeholder="9100"
                />
              </Field>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={thermal.autoCut}
                  onChange={(e) => setThermal((t) => ({ ...t, autoCut: e.target.checked }))}
                />
                Cortar papel al final
              </label>
              <p className="flex items-start gap-2 rounded-lg bg-accent/50 p-3 text-xs text-muted-foreground">
                <Printer className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  Poné la misma IP y puerto en la app <strong>RawBT</strong> del celular
                  (conexión WiFi / Ethernet, puerto 9100). SIGAT abre RawBT solo al tocar{" "}
                  <strong>Imprimir</strong>. En PC se usa el diálogo del navegador.
                </span>
              </p>
            </>
          )}
        </Card>

        <Card title="QR de acceso">
          <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start">
            <div className="shrink-0 rounded-xl border border-border bg-white p-3">
              {qrDataUrl ? (
                <img src={qrDataUrl} alt="QR SIGAT" className="h-44 w-44" />
              ) : (
                <div className="flex h-44 w-44 items-center justify-center text-muted-foreground">
                  <QrCode className="h-10 w-10 animate-pulse" />
                </div>
              )}
            </div>
            <div className="min-w-0 flex-1 space-y-3">
              <p className="break-all text-sm font-medium text-primary">{CITIZEN_QR_URL}</p>
              <p className="text-xs text-muted-foreground">
                El contribuyente escanea este código y va directo a sacar turno.
              </p>
              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                <button
                  type="button"
                  disabled={!qrDataUrl}
                  onClick={downloadQr}
                  className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-full border border-border px-4 py-2 text-sm font-semibold hover:bg-accent disabled:opacity-50 sm:w-auto"
                >
                  <Download className="h-4 w-4" /> Descargar PNG
                </button>
                <button
                  type="button"
                  onClick={() => void copyUrl()}
                  className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-full border border-border px-4 py-2 text-sm font-semibold hover:bg-accent sm:w-auto"
                >
                  <Copy className="h-4 w-4" /> Copiar URL turno
                </button>
                <button
                  type="button"
                  onClick={() => void copyStaffUrl()}
                  className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-full border border-border px-4 py-2 text-sm font-semibold hover:bg-accent sm:w-auto"
                >
                  <Copy className="h-4 w-4" /> Copiar URL funcionarios
                </button>
              </div>
              <p className="break-all text-xs text-muted-foreground">
                Funcionarios: <span className="font-medium text-foreground">{STAFF_URL}</span>
              </p>
              <p className="flex items-start gap-2 rounded-lg bg-accent/50 p-3 text-xs text-muted-foreground">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                Imprime el PNG y colócalo en el mostrador o cartelería de atención.
              </p>
            </div>
          </div>
        </Card>
      </div>

      <button
        type="button"
        onClick={save}
        disabled={loading || uploading}
        className="mt-5 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-gradient-primary px-6 py-3 font-semibold text-primary-foreground shadow-elegant disabled:opacity-50 sm:mt-6 sm:w-auto sm:py-2.5"
      >
        <Save className="h-4 w-4" /> {loading ? "Guardando..." : "Guardar cambios"}
      </button>

      <style>{`.input { width:100%; border:1px solid var(--input); border-radius: 0.5rem; padding: 0.625rem 0.75rem; background: var(--background); outline: none; margin-top: 0.25rem; min-height: 2.5rem; }`}</style>
    </div>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-border bg-card p-4 md:p-5">
      <h3 className="text-sm font-semibold uppercase tracking-widest text-muted-foreground">{title}</h3>
      <div className="mt-3 space-y-3">{children}</div>
    </div>
  );
}
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block text-sm"><span className="font-medium">{label}</span>{children}</label>;
}
