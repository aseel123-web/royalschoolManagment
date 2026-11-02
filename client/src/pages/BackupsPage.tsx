import { useCallback, useEffect, useMemo, useState } from "react";
import { Archive, CheckCircle2, Download, HardDrive, LoaderCircle, RefreshCw, ShieldCheck, XCircle } from "lucide-react";
import { useSchoolAuth } from "@/contexts/SchoolAuthContext";
import { notify } from "@/components/SchoolShell";

type BackupRun = {
  id: string;
  status: "queued" | "running" | "completed" | "failed";
  stage: string;
  progress_percent: number;
  tables_total: number;
  tables_completed: number;
  rows_total: number;
  storage_buckets_total: number;
  storage_objects_total: number;
  file_name: string | null;
  archive_bytes: number | null;
  archive_sha256: string | null;
  error_message: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  encrypted: boolean;
  download_available: boolean;
};

type StatusResponse = { runs: BackupRun[]; storage: "temporary-server-memory" };
type FileWriter = { write(data: Uint8Array): Promise<void>; close(): Promise<void>; abort?(): Promise<void> };
type SaveFileHandle = { createWritable(): Promise<FileWriter> };
type SaveWindow = Window & { showSaveFilePicker?: (options: { suggestedName: string }) => Promise<SaveFileHandle> };

function formatDate(value: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat("ar", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function formatBytes(value: number | null) {
  if (value === null || !Number.isFinite(value)) return "—";
  if (value < 1024) return `${value.toLocaleString("ar")} بايت`;
  const units = ["ك.ب", "م.ب", "ج.ب", "ت.ب"];
  let size = value / 1024;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) { size /= 1024; index += 1; }
  return `${size.toLocaleString("ar", { maximumFractionDigits: 1 })} ${units[index]}`;
}

const statusLabel: Record<BackupRun["status"], string> = {
  queued: "بالانتظار",
  running: "قيد التنفيذ",
  completed: "مكتملة",
  failed: "فشلت",
};

export default function BackupsPage() {
  const auth = useSchoolAuth();
  const token = auth.session?.access_token;
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<"backup" | "download" | null>(null);
  const [downloadId, setDownloadId] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [encrypt, setEncrypt] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [passphraseConfirm, setPassphraseConfirm] = useState("");

  const api = useCallback(async <T,>(path: string, init: RequestInit = {}): Promise<T> => {
    if (!token) throw new Error("انتهت جلسة الدخول؛ سجّل الدخول مجددًا.");
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${token}`);
    if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    const response = await fetch(path, { ...init, headers, cache: "no-store" });
    const body = await response.json().catch(() => ({})) as { error?: string } & Partial<T>;
    if (!response.ok) throw new Error(body.error || "تعذر إكمال الطلب.");
    return body as T;
  }, [token]);

  const loadStatus = useCallback(async (initial = false) => {
    if (initial) setLoading(true);
    try {
      const data = await api<StatusResponse>("/api/admin/backups/status");
      setStatus(data);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تعذر تحميل حالة النسخ.");
    } finally {
      if (initial) setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void loadStatus(true);
    const timer = window.setInterval(() => { void loadStatus(); }, 3000);
    return () => window.clearInterval(timer);
  }, [loadStatus]);

  const activeRun = useMemo(() => status?.runs.find(run => run.status === "queued" || run.status === "running") ?? null, [status]);

  async function createBackup() {
    if (encrypt) {
      if ([...passphrase].length < 12) { setError("اختر كلمة مرور من 12 محرفًا على الأقل."); return; }
      if (passphrase !== passphraseConfirm) { setError("كلمتا المرور غير متطابقتين."); return; }
    }
    const detail = encrypt
      ? "ستُنشأ نسخة تشمل بيانات المدرسة والملفات الفعلية، ثم تُشفّر بكلمة المرور التي اخترتها وتُنزل إلى جهازك. لا تُحفظ كلمة المرور؛ إذا فقدتها لا يمكن استعادة الأرشيف. هل تريد المتابعة؟"
      : "ستُجمع بيانات الطلاب والموظفين والمالية وملفات Supabase Storage في ZIP غير مشفّر وتُنزل إلى هذا الجهاز. احفظه في مكان خاص، ويفضّل تشفيره قبل رفعه إلى أي خدمة سحابية. هل تريد المتابعة؟";
    if (!window.confirm(detail)) return;

    setBusy("backup");
    setError("");
    try {
      await api<{ id: string; status: string }>("/api/admin/backups/run", {
        method: "POST",
        body: JSON.stringify({ encrypt, ...(encrypt ? { passphrase } : {}) }),
      });
      setPassphrase("");
      setPassphraseConfirm("");
      notify("بدأ إنشاء النسخة. ستظهر مراحل التقدم هنا؛ نزّل الملف فور اكتماله.");
      await loadStatus();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تعذر بدء النسخ الاحتياطي.");
    } finally {
      setBusy(null);
    }
  }

  async function downloadBackup(run: BackupRun) {
    if (!token || !run.file_name) return;
    setBusy("download");
    setDownloadId(run.id);
    setDownloadProgress(0);
    setError("");
    let writer: FileWriter | null = null;
    let fileHandle: SaveFileHandle | null = null;
    try {
      const picker = (window as SaveWindow).showSaveFilePicker;
      if (picker) {
        try { fileHandle = await picker.call(window, { suggestedName: run.file_name }); }
        catch (cause) { if (cause instanceof DOMException && cause.name === "AbortError") return; throw cause; }
        writer = await fileHandle.createWritable();
      }
      const response = await fetch(`/api/admin/backups/${encodeURIComponent(run.id)}/download`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error || "تعذر تنزيل ملف النسخة.");
      }
      const total = Number(response.headers.get("Content-Length")) || run.archive_bytes || 0;
      if (writer && response.body) {
        const reader = response.body.getReader();
        let loaded = 0;
        try {
          while (true) {
            const part = await reader.read();
            if (part.done) break;
            if (!part.value) continue;
            await writer.write(part.value);
            loaded += part.value.byteLength;
            setDownloadProgress(total ? Math.min(100, Math.round((loaded / total) * 100)) : null);
          }
          await writer.close();
          writer = null;
          if (total && loaded !== total) throw new Error("اكتمل الاتصال لكن حجم التنزيل لا يطابق حجم النسخة المسجل؛ تحقّق من الملف قبل استخدامه.");
        } catch (cause) {
          if (writer?.abort) await writer.abort().catch(() => undefined);
          writer = null;
          throw cause;
        }
      } else {
        const blob = await response.blob();
        if (total && blob.size !== total) throw new Error("حجم الملف المنزّل لا يطابق حجم النسخة المسجل؛ لم يُعتبر التنزيل مكتملًا.");
        setDownloadProgress(100);
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = run.file_name;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
      notify(`تم تنزيل ${run.file_name}.`);
    } catch (cause) {
      await writer?.abort?.().catch(() => undefined);
      setError(cause instanceof Error ? cause.message : "تعذر تنزيل ملف النسخة.");
    } finally {
      setBusy(null);
      setDownloadId(null);
      window.setTimeout(() => setDownloadProgress(null), 1800);
    }
  }

  return <div dir="rtl">
    <div className="page-header">
      <div>
        <div className="section-kicker">حماية واستمرارية البيانات</div>
        <h1 className="page-title">النسخ الاحتياطي</h1>
        <p className="subheading">إنشاء ملف ZIP قابل للاستعادة وتنزيله مباشرة على جهازك، دون Google Cloud أو OAuth.</p>
      </div>
      <div className="page-header-actions">
        <button className="btn btn-soft" onClick={() => void loadStatus()} disabled={loading || busy !== null}>
          <RefreshCw size={16} /> تحديث الحالة
        </button>
        <button className="btn btn-primary" onClick={() => void createBackup()} disabled={Boolean(activeRun) || busy !== null || loading}>
          {busy === "backup" || activeRun ? <LoaderCircle className="spinner" size={16} /> : <Archive size={16} />}
          {activeRun ? "النسخة قيد التنفيذ" : "إنشاء ZIP وتنزيله"}
        </button>
      </div>
    </div>

    {error && <div className="error-box" role="alert" style={{ marginBottom: 14 }}>{error}</div>}
    {loading ? <div className="loading-line"><LoaderCircle className="spinner" /> جارٍ تحميل حالة النسخ…</div> : <>
      <section className="card panel" style={{ marginBottom: 16 }}>
        <div className="panel-heading">
          <div><div className="panel-title">حماية الملف</div><div className="panel-subtitle">اختر تشفير AES-256-GCM بكلمة مرور قبل تنزيل الأرشيف.</div></div>
          <ShieldCheck color="#436895" size={22} />
        </div>
        <label className="check-row" style={{ display: "flex", gap: 10, alignItems: "center", marginBlock: 12 }}>
          <input type="checkbox" checked={encrypt} onChange={event => { setEncrypt(event.target.checked); setError(""); }} disabled={Boolean(activeRun) || busy !== null} />
          <span>تشفير النسخة قبل تنزيلها</span>
        </label>
        {encrypt && <div className="form-grid" style={{ marginTop: 12 }}>
          <label className="field"><span>كلمة مرور التشفير (12 محرفًا على الأقل)</span><input type="password" autoComplete="new-password" value={passphrase} onChange={event => setPassphrase(event.target.value)} disabled={Boolean(activeRun) || busy !== null} /></label>
          <label className="field"><span>تأكيد كلمة المرور</span><input type="password" autoComplete="new-password" value={passphraseConfirm} onChange={event => setPassphraseConfirm(event.target.value)} disabled={Boolean(activeRun) || busy !== null} /></label>
          <div className="notice-box" style={{ gridColumn: "1 / -1" }}>كلمة المرور لا تُخزن في قاعدة البيانات أو على الخادم بعد انتهاء المهمة. احتفظ بها في مدير كلمات مرور منفصل؛ لا يمكن فك التشفير دونها.</div>
        </div>}
        <div className="notice-box" style={{ marginTop: 14 }}>يتطلب الخادم إعداد <code>SUPABASE_DB_URL</code> و<code>SUPABASE_SERVICE_ROLE_KEY</code> كأسرار خادمية. لا تصل هذه القيم إلى المتصفح. الملف المؤقت صالح للتنزيل لمدة 30 دقيقة فقط؛ نزّله فور اكتماله.</div>
      </section>

      {activeRun && <section className="card panel" style={{ marginBottom: 16 }}>
        <div className="panel-heading"><div><div className="panel-title">نسخة قيد التنفيذ</div><div className="panel-subtitle">{activeRun.stage}</div></div><LoaderCircle className="spinner" /></div>
        <progress value={activeRun.progress_percent} max={100} style={{ width: "100%", height: 10, accentColor: "var(--navy)" }} />
        <div className="quick-row"><span>التقدم</span><b>{activeRun.progress_percent.toLocaleString("ar")}٪</b></div>
        <div className="quick-row"><span>الجداول المكتملة</span><span>{activeRun.tables_completed.toLocaleString("ar")} من {activeRun.tables_total.toLocaleString("ar")}</span></div>
        <div className="quick-row"><span>الصفوف</span><span>{activeRun.rows_total.toLocaleString("ar")}</span></div>
        <div className="quick-row"><span>ملفات التخزين</span><span>{activeRun.storage_objects_total.toLocaleString("ar")}</span></div>
      </section>}
      {busy === "download" && downloadProgress !== null && <section className="card panel" style={{ marginBottom: 16 }}>
        <div className="quick-row"><span>تنزيل الملف</span><b>{downloadProgress.toLocaleString("ar")}٪</b></div>
        <progress value={downloadProgress} max={100} style={{ width: "100%", height: 8 }} />
      </section>}

      <section className="card panel" style={{ marginBottom: 16 }}>
        <div className="panel-heading"><div><div className="panel-title">محتوى النسخة</div><div className="panel-subtitle">ملف منظم ومرفق معه manifest وأداة استعادة وخطوات موثقة.</div></div><HardDrive size={20} color="#9a752b" /></div>
        <div className="quick-row"><span>جداول قاعدة البيانات</span><span>لقطة PostgreSQL متسقة للقراءة فقط مع تعريف العلاقات</span></div>
        <div className="quick-row"><span>الفترات والصفوف والشعب</span><span>سجلات الجداول العامة المرتبطة، بما فيها الفترتان</span></div>
        <div className="quick-row"><span>الحسابات</span><span>حقول أساسية مسموحة فقط؛ دون كلمات مرور أو جلسات أو رموز</span></div>
        <div className="quick-row"><span>Supabase Storage</span><span>محتوى الملفات الفعلي مع الحجم وبصمة SHA-256</span></div>
        <div className="quick-row"><span>الاستعادة</span><span>أداة CLI آمنة، ترتيب العلاقات، ترحيلات المخطط ودليل عربي</span></div>
        <div className="notice-box" style={{ marginTop: 14 }}>لا تُعد النسخة مكتملة إذا فشل أي جدول أو ملف. قاعدة البيانات وStorage لا تشتركان في معاملة ذرية واحدة. اختبر الاستعادة على مشروع Supabase منفصل قبل الاعتماد، ولا تجرّبها على قاعدة الإنتاج.</div>
      </section>

      <section className="card panel">
        <div className="panel-heading"><div><div className="panel-title">سجل النسخ في هذه الجلسة</div><div className="panel-subtitle">تُحفظ الحالة في ذاكرة الخادم فقط، ولا يُكتب سجل جديد في قاعدة المدرسة.</div></div><ShieldCheck size={20} color="#436895" /></div>
        {!status?.runs.length ? <div className="empty-state"><Archive size={24} /><strong>لا توجد عمليات نسخ في الجلسة الحالية</strong>ابدأ نسخة جديدة؛ بعد التنزيل ارفع ZIP يدويًا إلى مجلد خاص في Google Drive إن رغبت.</div> : <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>التاريخ</th><th>الحالة</th><th>التفاصيل</th><th>الجداول/الصفوف</th><th>ملفات Storage</th><th>الحجم</th><th>الحماية</th><th>الملف</th></tr></thead>
            <tbody>{status.runs.map(run => <tr key={run.id}>
              <td>{formatDate(run.created_at)}</td>
              <td><span className={`badge ${run.status === "completed" ? "badge-green" : run.status === "failed" ? "badge-red" : "badge-yellow"}`}>{run.status === "failed" ? <XCircle size={13} style={{ marginInlineEnd: 4 }} /> : run.status === "completed" ? <CheckCircle2 size={13} style={{ marginInlineEnd: 4 }} /> : null}{statusLabel[run.status]}</span></td>
              <td>{run.status === "failed" ? run.error_message || run.stage : run.stage}</td>
              <td>{run.tables_completed.toLocaleString("ar")}/{run.tables_total.toLocaleString("ar")} · {run.rows_total.toLocaleString("ar")} صف</td>
              <td>{run.storage_objects_total.toLocaleString("ar")}</td>
              <td>{formatBytes(run.archive_bytes)}</td>
              <td>{run.encrypted ? "AES-256-GCM" : "بدون تشفير"}</td>
              <td>{run.download_available ? <button type="button" className="btn btn-soft" disabled={busy !== null} onClick={() => void downloadBackup(run)}>{busy === "download" && downloadId === run.id ? <LoaderCircle className="spinner" size={15} /> : <Download size={15} />} تنزيل ZIP</button> : run.status === "completed" ? "انتهت مدة الملف المؤقت" : "—"}</td>
            </tr>)}</tbody>
          </table>
          {status.runs.filter(run => run.status === "completed" && run.archive_sha256).map(run => <div key={`${run.id}-hash`} className="quick-row" style={{ display: "block", marginTop: 10 }}>
            <span>{run.file_name} — بصمة SHA-256</span>
            <code dir="ltr" style={{ display: "block", overflowWrap: "anywhere", userSelect: "all", marginTop: 5 }}>{run.archive_sha256}</code>
          </div>)}
        </div>}
      </section>
    </>}
  </div>;
}
