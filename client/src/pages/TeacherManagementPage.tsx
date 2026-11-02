import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { ArrowDownToLine, Pencil, Plus, RefreshCw, Search, Trash2, Upload, Users } from "lucide-react";
import { useSchoolAuth } from "@/contexts/SchoolAuthContext";
import { SCHOOL_SHIFTS, useSchoolPeriod, type SchoolShift } from "@/contexts/SchoolPeriodContext";
import { notify } from "@/components/SchoolShell";
import { exportRows } from "@/lib/excel";
import { downloadTeacherTemplate, latinDigits, parseTeacherWorkbook, type TeacherImport, type TeacherImportPreview } from "@/lib/teacherExcel";
import "@/pages/TeacherManagementPage.css";

type Teacher = {
  id: string;
  full_name: string;
  national_id: string | null;
  employee_no: string | null;
  job_title: string;
  subject: string;
  gender: string | null;
  birth_date: string | null;
  phone: string;
  notes: string;
  active: boolean;
  staff_type: string;
  salary_due?: number | null;
  shifts?: SchoolShift[];
};
type SchoolClass = { id: string; name: string; section: string; shift: SchoolShift; active: boolean };
type TimetableLink = { employee_id: string | null; class_id: string | null };
type TeacherForm = Omit<TeacherImport, "shifts" | "gender"> & { gender: "" | TeacherImport["gender"]; shifts: SchoolShift[]; notes: string; active: boolean };
type ImportResult = { row: number; ok: boolean; error?: string };
const emptyForm = (shifts: SchoolShift[]): TeacherForm => ({
  full_name: "", employee_no: "", national_id: "", job_title: "", subject: "", gender: "",
  birth_date: "", phone: "", shifts, notes: "", active: true,
});
const text = (value: unknown) => String(value ?? "");
const personFields = (row: Teacher): TeacherImport => ({
  full_name: row.full_name ?? "", employee_no: row.employee_no ?? "", national_id: row.national_id ?? "",
  job_title: row.job_title ?? "", subject: row.subject ?? "", gender: (row.gender ?? "غير محدد") as TeacherImport["gender"],
  birth_date: row.birth_date ?? "", phone: row.phone ?? "", shifts: Array.isArray(row.shifts) ? row.shifts : [],
});

function TeacherModal({ title, onClose, children, footer }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  return <div className="modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="modal" role="dialog" aria-modal="true" aria-label={title}>
      <header className="modal-header"><h2 className="modal-title">{title}</h2><button type="button" className="btn-icon" onClick={onClose} aria-label="إغلاق">×</button></header>
      <div className="modal-body">{children}</div>{footer && <footer className="modal-footer">{footer}</footer>}
    </section>
  </div>;
}

function Field({ label, children, full = false }: { label: string; children: ReactNode; full?: boolean }) {
  return <div className={`field ${full ? "field-full" : ""}`}><label>{label}</label>{children}</div>;
}

function ShiftChecks({ value, onChange, disabled = false }: { value: SchoolShift[]; onChange: (next: SchoolShift[]) => void; disabled?: boolean }) {
  const toggle = (shift: SchoolShift) => onChange(value.includes(shift) ? value.filter(item => item !== shift) : [...value, shift]);
  return <div className="teacher-shift-options" role="group" aria-label="الفترات الدراسية">
    {SCHOOL_SHIFTS.map(shift => <label key={shift} className="teacher-shift-option">
      <input type="checkbox" disabled={disabled} checked={value.includes(shift)} onChange={() => toggle(shift)} />{shift}
    </label>)}
  </div>;
}

export default function TeacherManagementPage() {
  const auth = useSchoolAuth();
  const period = useSchoolPeriod();
  const canManage = auth.can("manage_staff");
  const canView = auth.can("staff");
  const canViewAssignments = auth.can("classes") || auth.can("academics");
  const isViewer = auth.profile?.role === "viewer";
  const [directory, setDirectory] = useState<Teacher[]>([]);
  const [classes, setClasses] = useState<SchoolClass[]>([]);
  const [links, setLinks] = useState<TimetableLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [assignmentWarning, setAssignmentWarning] = useState("");
  const [query, setQuery] = useState("");
  const [subjectFilter, setSubjectFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Teacher | null>(null);
  const [form, setForm] = useState<TeacherForm>(emptyForm(["الفترة الصباحية"]));
  const [importOpen, setImportOpen] = useState(false);
  const [importFileName, setImportFileName] = useState("");
  const [preview, setPreview] = useState<TeacherImportPreview[] | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importProgress, setImportProgress] = useState("");
  const [importResult, setImportResult] = useState<{ added: number; skipped: number; details: Map<number, string> } | null>(null);

  const load = useCallback(async () => {
    if (!auth.client || !canView) { setDirectory([]); setLoading(false); return; }
    setLoading(true); setLoadError(""); setAssignmentWarning("");
    try {
      const directoryResult = await auth.client.from("employee_directory").select("*").order("full_name");
      if (directoryResult.error) throw directoryResult.error;
      setDirectory((directoryResult.data ?? []) as Teacher[]);
      if (!canViewAssignments) { setClasses([]); setLinks([]); return; }
      const [classesResult, linksResult] = await Promise.all([
        auth.client.from("school_classes").select("id,name,section,shift,active").order("grade"),
        auth.client.from("class_timetable").select("employee_id,class_id"),
      ]);
      if (classesResult.error) {
        setClasses([]);
        setAssignmentWarning("تعذّر تحميل قائمة الصفوف والشعب؛ تحقق من ترحيلات الفترات وسياسات قراءة الصفوف.");
      } else setClasses((classesResult.data ?? []) as SchoolClass[]);
      if (linksResult.error) {
        setLinks([]);
        setAssignmentWarning(current => current || "تعذّر تحميل إسنادات الجدول الدراسي؛ ستظهر المعلمات دون إسنادات إلى حين التحقق من صلاحية القراءة.");
      } else setLinks((linksResult.data ?? []) as TimetableLink[]);
    } catch (error) {
      setDirectory([]);
      setLoadError(error instanceof Error ? error.message : "تعذّر تحميل سجل المعلمين.");
    } finally { setLoading(false); }
  }, [auth.client, canView, canViewAssignments]);

  useEffect(() => { void load(); }, [load]);

  const teacherRows = useMemo(() => directory.filter(row => row.staff_type === "teacher"), [directory]);
  const classesById = useMemo(() => new Map(classes.map(row => [row.id, row])), [classes]);
  const assignedClasses = useMemo(() => {
    const map = new Map<string, SchoolClass[]>();
    for (const link of links) {
      if (!link.employee_id || !link.class_id) continue;
      const schoolClass = classesById.get(link.class_id);
      if (!schoolClass) continue;
      const current = map.get(link.employee_id) ?? [];
      if (!current.some(item => item.id === schoolClass.id)) current.push(schoolClass);
      map.set(link.employee_id, current);
    }
    return map;
  }, [classesById, links]);
  const subjects = useMemo(() => [...new Set(teacherRows.map(row => text(row.subject).trim()).filter(Boolean))].sort((a,b) => a.localeCompare(b, "ar")), [teacherRows]);
  const filtered = useMemo(() => teacherRows.filter(row => {
    const shifts = Array.isArray(row.shifts) ? row.shifts : [];
    const inPeriod = !period.shift || shifts.includes(period.shift);
    const inStatus = statusFilter === "all" || String(row.active) === statusFilter;
    const inSubject = !subjectFilter || row.subject === subjectFilter;
    const searchText = `${row.full_name} ${row.employee_no ?? ""} ${row.national_id ?? ""} ${row.job_title} ${row.subject} ${row.phone}`.toLocaleLowerCase("ar");
    return inPeriod && inStatus && inSubject && searchText.includes(query.trim().toLocaleLowerCase("ar"));
  }), [period.shift, query, statusFilter, subjectFilter, teacherRows]);
  const missingShiftSchema = teacherRows.some(row => !Array.isArray(row.shifts));

  function openForm(row?: Teacher) {
    setEditing(row ?? null);
    setForm(row ? { ...personFields(row), shifts: Array.isArray(row.shifts) ? [...row.shifts] : [], notes: row.notes ?? "", active: Boolean(row.active) } : emptyForm(period.shift ? [period.shift] : ["الفترة الصباحية"]));
    setFormOpen(true);
  }

  function validateForm(): string | null {
    if (form.full_name.trim().split(/\s+/).filter(Boolean).length < 4) return "أدخل الاسم الرباعي للمعلم.";
    if (!form.employee_no.trim() && !form.national_id.trim()) return "أدخل الرقم الوظيفي أو رقم الهوية على الأقل.";
    const nationalId = latinDigits(form.national_id).replace(/[\s\-–—]/g, "").trim();
    if (nationalId && !/^\d{5,20}$/.test(nationalId)) return "رقم الهوية يجب أن يتكون من 5 إلى 20 رقمًا.";
    if (!form.job_title.trim() || !form.subject.trim()) return "المسمى الوظيفي والتخصص مطلوبان.";
    if (!form.gender) return "اختر الجنس.";
    if (!form.birth_date) return "تاريخ الميلاد مطلوب.";
    if (!form.phone.trim()) return "رقم الجوال مطلوب.";
    if (!form.shifts.length) return "اختر فترة واحدة على الأقل.";
    return null;
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const validationError = validateForm();
    if (validationError) { notify(validationError); return; }
    if (!auth.client || !canManage) return;
    setSaving(true);
    try {
      const result = await auth.client.rpc("save_teacher", {
        p_teacher_id: editing?.id ?? null,
        p_full_name: form.full_name,
        p_national_id: form.national_id,
        p_employee_no: form.employee_no,
        p_job_title: form.job_title,
        p_subject: form.subject,
        p_gender: form.gender,
        p_birth_date: form.birth_date,
        p_phone: form.phone,
        p_shifts: form.shifts,
        p_active: form.active,
        p_notes: form.notes,
      });
      if (result.error) throw result.error;
      notify(editing ? "تم تعديل بيانات المعلم مع الحفاظ على المعرّف والسجلات المرتبطة." : "تمت إضافة المعلم بنجاح.");
      setFormOpen(false);
      await load();
    } catch (error) {
      const message = error instanceof Error ? error.message : "تعذّر حفظ بيانات المعلم.";
      notify(message.includes("save_teacher") || message.includes("schema cache") ? "ميزة إدارة المعلمين تتطلب تطبيق Migration 008_teacher_management.sql على Supabase أولًا." : message);
    } finally { setSaving(false); }
  }

  async function toggleActive(row: Teacher) {
    if (!auth.client || !canManage) return;
    const next = !row.active;
    if (!window.confirm(`تأكيد ${next ? "إعادة تفعيل" : "إيقاف/أرشفة"} المعلم «${row.full_name}»؟ لن تُحذف تقييماته أو سجلاته.`)) return;
    const result = await auth.client.rpc("set_teacher_active", { p_teacher_id: row.id, p_active: next });
    if (result.error) { notify(result.error.message); return; }
    notify(next ? "تمت إعادة تفعيل المعلم." : "تم إيقاف المعلم وأُبقيت سجلاته محفوظة.");
    await load();
  }

  async function remove(row: Teacher) {
    if (!auth.client || !canManage) return;
    if (!window.confirm(`هل تريد حذف «${row.full_name}»؟ إذا كانت هناك إحالات تاريخية فسيتم أرشفته بدل حذف السجل، ولن تُحذف تقييمات أو جداول أو سجلات مالية.`)) return;
    const result = await auth.client.rpc("remove_teacher", { p_teacher_id: row.id });
    if (result.error) { notify(result.error.message); return; }
    if (result.data === "archived") notify("للمعلم سجلات أو إحالات مرتبطة؛ تم إيقافه بدل حذفه مع الحفاظ على تاريخه.");
    else notify("حُذف سجل المعلم؛ أكد الخادم عدم وجود أي سجل مرتبط به.");
    await load();
  }

  async function selectFile(file?: File) {
    if (!file || !auth.client) return;
    setImportOpen(true);
    setImportFileName(file.name); setImportBusy(true); setImportResult(null);
    try {
      const parsed = await parseTeacherWorkbook(file, directory.map(row => ({ employee_no: row.employee_no, national_id: row.national_id })));
      setPreview(parsed);
    } catch (error) {
      setPreview(null);
      notify(error instanceof Error ? error.message : "تعذّرت قراءة ملف المعلمين.");
    } finally { setImportBusy(false); }
  }

  const readyRows = preview?.filter(row => row.data) ?? [];
  const duplicateCount = preview?.filter(row => row.kind === "duplicate").length ?? 0;
  const invalidCount = preview?.filter(row => row.kind === "invalid").length ?? 0;

  async function importValidRows() {
    if (!auth.client || !canManage || !readyRows.length) return;
    if (!window.confirm(`سيتم إرسال ${readyRows.length} سجلًا صالحًا للاستيراد. المكرر والخاطئ مستبعد ولن تُستبدل بيانات موجودة. متابعة؟`)) return;
    setImportBusy(true); setImportProgress("جارٍ استيراد الصفوف الصحيحة…");
    try {
      const result = await auth.client.rpc("import_teachers", { p_records: readyRows.map(row => row.data) });
      if (result.error) throw result.error;
      const response = result.data as { total?: number; results?: ImportResult[] } | null;
      if (!response || !Array.isArray(response.results)) throw new Error("أعاد الخادم تقرير استيراد غير مكتمل؛ راجع السجلات قبل إعادة المحاولة.");
      const details = new Map<number, string>();
      let added = 0;
      response.results.forEach((item, index) => {
        const sourceRow = readyRows[index]?.row ?? item.row + 1;
        if (item.ok) { added += 1; details.set(sourceRow, "تمت الإضافة"); }
        else details.set(sourceRow, item.error || "لم تتم الإضافة؛ تحقق من التكرار أو صحة البيانات.");
      });
      const skipped = (preview?.length ?? 0) - added;
      setImportResult({ added, skipped, details });
      setImportProgress("");
      notify(`انتهى الاستيراد: أُضيف ${added}، وتُجاهل ${skipped}.`);
      await load();
    } catch (error) {
      setImportProgress("");
      const message = error instanceof Error ? error.message : "تعذّر استيراد المعلمين.";
      notify(message.includes("import_teachers") || message.includes("schema cache") ? "الاستيراد يتطلب تطبيق Migration 008_teacher_management.sql على Supabase." : message);
    } finally { setImportBusy(false); }
  }

  async function exportTeachers() {
    try { await exportRows(
      "قائمة-المعلمين.xlsx",
      "المعلمون",
      ["الرقم الوظيفي", "رقم الهوية", "اسم المعلم", "المسمى الوظيفي", "التخصص", "الجنس", "تاريخ الميلاد", "رقم الجوال", "الفترة الدراسية", "الصفوف والشعب", "الحالة"],
      filtered.map(row => [
        row.employee_no ?? "", row.national_id ?? "", row.full_name, row.job_title, row.subject, row.gender ?? "", row.birth_date ?? "", row.phone,
        row.shifts?.join("، ") ?? "غير محددة",
        (assignedClasses.get(row.id) ?? []).filter(item => !period.shift || item.shift === period.shift).map(item => `${item.name} · ${item.section} · ${item.shift}`).join("، "),
        row.active ? "نشط" : "غير نشط",
      ]),
    ); } catch (error) { notify(error instanceof Error ? error.message : "تعذّر تصدير قائمة المعلمين."); }
  }

  const headingActions = <div className="teacher-actions">
    {canManage && <button className="btn btn-primary" type="button" onClick={() => openForm()}><Plus size={16} />إضافة معلم</button>}
    {canManage && canViewAssignments && <a className="btn btn-soft" href="/academics" title="تعديل إسنادات المعلمين يتم عبر الجدول الدراسي القائم"><Users size={16} />إدارة إسنادات الجدول</a>}
    {canManage && <label className={`btn btn-soft ${importBusy ? "teacher-disabled" : ""}`}><Upload size={16} />استيراد Excel<input type="file" accept=".xlsx,.xls" hidden disabled={importBusy} onChange={event => { void selectFile(event.currentTarget.files?.[0]); event.currentTarget.value = ""; }} /></label>}
    {canManage && <button className="btn btn-soft" type="button" onClick={() => void downloadTeacherTemplate().catch(error => notify(error instanceof Error ? error.message : "تعذّر إنشاء قالب Excel."))}><ArrowDownToLine size={16} />تنزيل القالب</button>}
    {canManage && <button className="btn btn-soft" type="button" onClick={() => void exportTeachers()}><ArrowDownToLine size={16} />تصدير Excel</button>}
    <button className="btn btn-soft" type="button" onClick={() => void load()} disabled={loading}><RefreshCw size={16} />تحديث</button>
  </div>;

  return <div dir="rtl">
    <header className="page-header"><div><h1 className="page-title">إدارة المعلمين</h1><p className="subheading">سجل واحد لكل معلم مع ربط قابل للتعدد بالفترتين. لا تُنشأ نسخة مستقلة للمعلم عند العمل في الفترتين.</p></div><div className="page-header-actions">{headingActions}</div></header>
    <div className="teacher-notices">
      {isViewer && <div className="notice-box">حساب مشاهدة: عرض فقط. بيانات الهوية والجنس وتاريخ الميلاد محجوبة لهذا الدور، ولا تظهر البيانات المالية.</div>}
      {period.shift && <div className="notice-box">يعرض هذا السجل معلمي <b>{period.shift}</b> فقط. المعلم المسند للفترتين يظهر هنا دون إنشاء سجل مكرر.</div>}
      {missingShiftSchema && <div className="error-box" role="alert">مخطط الفترات غير متاح بعد. نفّذ Migration 008؛ المعلمون غير المعينين لفترة لن يظهروا عند اختيار فترة محددة.</div>}
      {assignmentWarning && <div className="notice-box">{assignmentWarning}</div>}
    </div>

    <div className="teacher-filter-card card">
      <div className="teacher-filter-search"><Search size={16}/><input className="input" value={query} onChange={event => setQuery(event.target.value)} placeholder="ابحث بالاسم أو الهوية أو الرقم الوظيفي أو الجوال…" /></div>
      <Field label="الفترة الدراسية"><select className="input" value={period.shift ?? ""} onChange={event => period.setShift(event.target.value ? event.target.value as SchoolShift : null)}><option value="">كل الفترات</option>{SCHOOL_SHIFTS.map(shift => <option key={shift} value={shift}>{shift}</option>)}</select></Field>
      <Field label="التخصص"><select className="input" value={subjectFilter} onChange={event => setSubjectFilter(event.target.value)}><option value="">كل التخصصات</option>{subjects.map(subject => <option key={subject} value={subject}>{subject}</option>)}</select></Field>
      <Field label="الحالة"><select className="input" value={statusFilter} onChange={event => setStatusFilter(event.target.value)}><option value="all">كل الحالات</option><option value="true">نشط</option><option value="false">غير نشط / مؤرشف</option></select></Field>
      <span className="badge badge-blue"><Users size={14} />{filtered.length.toLocaleString("ar")} معلم</span>
    </div>

    {loadError && <div className="error-box" role="alert"><b>تعذّر تحميل بيانات المعلمين:</b> {loadError}<p>إذا لم يُعتمد الترحيل 008 بعد، يمكن عرض الحقول القديمة فقط؛ عمليات الحفظ والاستيراد تتطلب تطبيقه.</p></div>}
    {loading ? <div className="loading-line"><span className="spinner"/>جارٍ تحميل سجل المعلمين…</div> : !filtered.length ? <div className="empty-state"><Users size={26}/><strong>لا يوجد معلمون مطابقون للفلاتر الحالية.</strong><span>جرّب اختيار كل الفترات أو تغيير البحث والتخصص.</span></div> :
      <div className="table-wrap teacher-table-wrap"><table className="data-table"><thead><tr>
        <th>رقم الهوية</th><th>اسم المعلم</th><th>التخصص</th><th>الجنس</th><th>تاريخ الميلاد</th><th>رقم الجوال</th><th>الفترة</th><th>الصفوف والشعب المسندة</th><th>الحالة</th>{canManage && <th>الإجراءات</th>}
      </tr></thead><tbody>{filtered.map(row => {
        const teacherShifts = Array.isArray(row.shifts) ? row.shifts : [];
        const teacherClasses = (assignedClasses.get(row.id) ?? []).filter(item => !period.shift || item.shift === period.shift);
        return <tr key={row.id}>
          <td>{isViewer ? "—" : row.national_id || "—"}</td><td><b>{row.full_name}</b><div className="stat-foot">{row.employee_no ? `الرقم الوظيفي: ${row.employee_no}` : row.job_title}</div></td>
          <td>{row.subject || "—"}<div className="stat-foot">{row.job_title || ""}</div></td><td>{isViewer ? "—" : row.gender || "—"}</td><td>{isViewer ? "—" : row.birth_date || "—"}</td><td>{row.phone || "—"}</td>
          <td>{teacherShifts.length ? teacherShifts.join("، ") : <span className="badge badge-yellow">غير محددة</span>}</td>
          <td>{teacherClasses.length ? teacherClasses.map(item => <div key={item.id}>{item.name} · {item.section} · {item.shift}</div>) : "—"}</td>
          <td><span className={`badge ${row.active ? "badge-green" : "badge-gray"}`}>{row.active ? "نشط" : "غير نشط"}</span></td>
          {canManage && <td><div className="teacher-row-actions"><button className="btn-icon" type="button" title="تعديل بيانات المعلم" aria-label={`تعديل ${row.full_name}`} onClick={() => openForm(row)}><Pencil size={15}/></button><button className="btn btn-soft" type="button" onClick={() => void toggleActive(row)}>{row.active ? "إيقاف" : "تفعيل"}</button><button className="btn-icon teacher-delete" type="button" title="حذف آمن أو أرشفة" aria-label={`حذف آمن ${row.full_name}`} onClick={() => void remove(row)}><Trash2 size={15}/></button></div></td>}
        </tr>;
      })}</tbody></table></div>}

    {formOpen && canManage && <TeacherModal title={editing ? "تعديل بيانات المعلم" : "إضافة معلم جديد"} onClose={() => !saving && setFormOpen(false)} footer={<><button form="teacher-form" className="btn btn-primary" type="submit" disabled={saving}>{saving ? "جارٍ الحفظ…" : editing ? "حفظ التعديلات" : "إضافة المعلم"}</button><button className="btn btn-soft" type="button" onClick={() => setFormOpen(false)} disabled={saving}>إلغاء</button></>}>
      <form id="teacher-form" className="teacher-form-grid" onSubmit={event => void save(event)}>
        <Field label="اسم المعلم الرباعي"><input className="input" required maxLength={200} aria-label="اسم المعلم الرباعي" value={form.full_name} onChange={event => setForm({ ...form, full_name: event.target.value })}/></Field>
        <Field label="الرقم الوظيفي"><input className="input" maxLength={80} value={form.employee_no} onChange={event => setForm({ ...form, employee_no: event.target.value })}/></Field>
        <Field label="رقم الهوية"><input className="input" maxLength={80} value={form.national_id} onChange={event => setForm({ ...form, national_id: event.target.value })}/></Field>
        <Field label="المسمى الوظيفي"><input className="input" required maxLength={100} value={form.job_title} onChange={event => setForm({ ...form, job_title: event.target.value })}/></Field>
        <Field label="التخصص"><input className="input" required maxLength={100} value={form.subject} onChange={event => setForm({ ...form, subject: event.target.value })}/></Field>
        <Field label="الجنس"><select className="input" required value={form.gender} onChange={event => setForm({ ...form, gender: event.target.value as TeacherForm["gender"] })}><option value="">اختر الجنس</option><option value="ذكر">ذكر</option><option value="أنثى">أنثى</option><option value="غير محدد">غير محدد</option></select></Field>
        <Field label="تاريخ الميلاد"><input className="input" type="date" required max={new Date().toISOString().slice(0,10)} value={form.birth_date} onChange={event => setForm({ ...form, birth_date: event.target.value })}/></Field>
        <Field label="رقم الجوال"><input className="input" required maxLength={25} inputMode="tel" value={form.phone} onChange={event => setForm({ ...form, phone: event.target.value })}/></Field>
        <Field label="الفترات الدراسية" full><ShiftChecks value={form.shifts} onChange={shifts => setForm({ ...form, shifts })}/></Field>
        <Field label="حالة المعلم"><select className="input" value={String(form.active)} onChange={event => setForm({ ...form, active: event.target.value === "true" })}><option value="true">نشط</option><option value="false">غير نشط / مؤرشف</option></select></Field>
        <Field label="ملاحظات اختيارية" full><textarea className="input" maxLength={4000} value={form.notes} onChange={event => setForm({ ...form, notes: event.target.value })}/></Field>
        <p className="teacher-form-note">يجب إدخال رقم هوية أو رقم وظيفي. تُحفظ الفترتان في ارتباطين للسجل نفسه. تعديل البيانات لا ينشئ معرفًا جديدًا ولا يغير سجل الجدول الدراسي.</p>
      </form>
    </TeacherModal>}

    {importOpen && <TeacherModal title="استيراد المعلمين من Excel" onClose={() => !importBusy && setImportOpen(false)} footer={<><button className="btn btn-primary" type="button" disabled={!readyRows.length || importBusy || Boolean(importResult)} onClick={() => void importValidRows()}>{importBusy ? importProgress || "جارٍ الاستيراد…" : `استيراد ${readyRows.length} سجلًا صالحًا`}</button><button className="btn btn-soft" type="button" disabled={importBusy} onClick={() => setImportOpen(false)}>إغلاق</button></>}>
      <p>الملف: <b>{importFileName || "لم يتم اختيار ملف"}</b></p>
      {importBusy && <div className="loading-line"><span className="spinner"/>{importProgress || "جارٍ تحليل الملف…"}</div>}
      {preview && <>
        <div className="teacher-import-stats"><span>الإجمالي: <b>{preview.length}</b></span><span>جاهز: <b>{readyRows.length}</b></span><span>مكرر: <b>{duplicateCount}</b></span><span>أخطاء: <b>{invalidCount}</b></span></div>
        {importResult && <div className="notice-box" role="status">اكتمل الاستيراد: أُضيف <b>{importResult.added}</b> وتُجاهل <b>{importResult.skipped}</b>. الأسباب التفصيلية موضحة في نتيجة كل صف أدناه.</div>}
        <p className="subheading">لا تُستبدل بيانات موجودة. يتم حفظ كل سجل صحيح بمعاملة مستقلة، ولا يؤدي رفض صف إلى التراجع عن الصفوف التي نجحت.</p>
        <div className="table-wrap teacher-preview-wrap"><table className="data-table"><thead><tr><th>صف Excel</th><th>اسم المعلم</th><th>الرقم الوظيفي</th><th>رقم الهوية</th><th>الفترة</th><th>النتيجة</th></tr></thead><tbody>{preview.map(row => {
          const resultText = importResult?.details.get(row.row);
          const error = row.error || resultText || "جاهز للإضافة";
          const isError = Boolean(row.error || (resultText && resultText !== "تمت الإضافة"));
          return <tr key={row.row}><td>{row.row}</td><td>{row.data?.full_name ?? "—"}</td><td>{row.data?.employee_no || "—"}</td><td>{row.data?.national_id || "—"}</td><td>{row.data?.shifts.join("، ") || "—"}</td><td><span className={`badge ${resultText === "تمت الإضافة" ? "badge-green" : isError ? "badge-red" : "badge-blue"}`}>{error}</span></td></tr>;
        })}</tbody></table></div>
      </>}
    </TeacherModal>}
  </div>;
}
