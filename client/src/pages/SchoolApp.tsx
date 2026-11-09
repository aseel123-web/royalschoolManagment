import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useLocation } from "wouter";
import { ArrowDownToLine, ArrowLeftRight, BadgeCheck, Banknote, BookOpen, CalendarDays, Check, ChevronDown, CircleAlert, ClipboardList, FileSpreadsheet, GraduationCap, LoaderCircle, Pencil, Plus, Printer, Search, ShieldAlert, Trash2, Upload, Users, X } from "lucide-react";
import { useSchoolAuth } from "@/contexts/SchoolAuthContext";
import { SCHOOL_SHIFTS, useSchoolPeriod, type SchoolShift } from "@/contexts/SchoolPeriodContext";
import UserManagement from "@/pages/UserManagement";
import BackupsPage from "@/pages/BackupsPage";
import TeacherManagementPage from "@/pages/TeacherManagementPage";
import { SchoolShell, notify } from "@/components/SchoolShell";
import { EXPENSE_CATEGORIES, formatMoney, isConcreteMonth, MONTHS, PARTIAL_25_STUDENT_EXEMPTION, PARTIAL_50_STUDENT_EXEMPTION, STANDARD_STUDENT_FEE, studentBalance, expenseTotals } from "@/lib/finance";
import { downloadFinanceTemplate, exportRows, parseFinanceWorkbook, type PreviewRow } from "@/lib/excel";
import { exportOverdueWhatsApp } from "@/lib/overdueExport";
import { downloadStudentTemplate, parseStudentWorkbook, type StudentImportPreview } from "@/lib/studentExcel";

type Row = Record<string, any>;
type Column = { title: string; cell: (row: Row) => ReactNode };
const ROLES = ["general_manager", "admin_staff", "viewer"] as const;
const WEEKDAYS = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
const currentYear = () => { const y = new Date().getFullYear(); return `${y}/${y + 1}`; };
const today = () => new Date().toISOString().slice(0, 10);
const txt = (value: unknown) => String(value ?? "");
type CurrentSchoolTerm = "الفصل الأول" | "الفصل الثاني";
type TermLoadStatus = "loading" | "ready" | "missing" | "error";
const DEFAULT_SCHOOL_TERM: CurrentSchoolTerm = "الفصل الأول";
const SCHOOL_TERM_OPTIONS = [
  { value: "الفصل الأول", label: "الفصل الأول" },
  { value: "الفصل الثاني", label: "الفصل الثاني" },
];
function isCurrentSchoolTerm(value: unknown): value is CurrentSchoolTerm {
  return value === "الفصل الأول" || value === "الفصل الثاني";
}
function isMissingTermSettingsSchema(error: { code?: string; message?: string }) {
  const message = String(error.message ?? "").toLowerCase();
  return error.code === "42P01" || ((error.code === "PGRST205" || error.code === "PGRST204") && message.includes("school_term_settings"));
}
function isMissingAdmissionTermColumn(error: { code?: string; message?: string }) {
  const message = String(error.message ?? "").toLowerCase();
  return (error.code === "42703" || error.code === "PGRST204") && message.includes("term");
}
function useCurrentSchoolTerm(schoolYear: string) {
  const auth = useSchoolAuth();
  const [term, setTerm] = useState<CurrentSchoolTerm>(DEFAULT_SCHOOL_TERM);
  const [status, setStatus] = useState<TermLoadStatus>("loading");
  useEffect(() => {
    let active = true;
    setTerm(DEFAULT_SCHOOL_TERM);
    setStatus("loading");
    if (!auth.client || !schoolYear) {
      setStatus("error");
      return () => { active = false; };
    }
    void (async () => {
      try {
        const result = await auth.client!.from("school_term_settings")
          .select("current_term").eq("school_year", schoolYear).maybeSingle();
        if (!active) return;
        if (result.error) {
          setTerm(DEFAULT_SCHOOL_TERM);
          setStatus(isMissingTermSettingsSchema(result.error) ? "missing" : "error");
          return;
        }
        setTerm(isCurrentSchoolTerm(result.data?.current_term) ? result.data.current_term : DEFAULT_SCHOOL_TERM);
        setStatus("ready");
      } catch {
        if (active) {
          setTerm(DEFAULT_SCHOOL_TERM);
          setStatus("error");
        }
      }
    })();
    return () => { active = false; };
  }, [auth.client, schoolYear]);
  const updateTerm = (value: string) => { if (isCurrentSchoolTerm(value)) setTerm(value); };
  return { term, setTerm: updateTerm, status, setStatus };
}
function useSchoolYearChoice(rows: Row[]) {
  const [schoolYear, setSchoolYear] = useState(currentYear());
  useEffect(() => {
    if (!rows.length || rows.some(row => String(row.year) === schoolYear)) return;
    const preferred = rows.find(row => String(row.year) === currentYear()) ?? rows[0];
    setSchoolYear(String(preferred.year));
  }, [rows, schoolYear]);
  return [schoolYear, setSchoolYear] as const;
}
function schoolYearOptions(rows: Row[], selectedYear: string) {
  return [...new Set([selectedYear, ...rows.map(row => String(row.year ?? ""))].filter(Boolean))]
    .map(value => ({ value, label: value }));
}

function useRows(table: string, order = "created_at", enabled = true, version = 0) {
  const { client } = useSchoolAuth();
  const [rows, setRows] = useState<Row[]>([]); const [loading, setLoading] = useState(enabled); const [error, setError] = useState("");
  const reload = useCallback(async () => {
    if (!client || !enabled) { setRows([]); setLoading(false); setError(""); return; }
    setLoading(true); setError("");
    try {
      const all: Row[] = []; const pageSize = 1000; const maxRows = 100000; let totalRows: number | null = null;
      for (let start = 0; start < maxRows; start += pageSize) {
        const result = await client.from(table).select("*", { count: start === 0 ? "exact" : undefined }).order(order, { ascending: false }).range(start, start + pageSize - 1);
        if (result.error) throw result.error;
        if (totalRows === null) totalRows = result.count;
        const batch = result.data ?? []; all.push(...batch);
        if (batch.length < pageSize || (totalRows !== null && all.length >= totalRows)) break;
        if (all.length >= maxRows) break;
      }
      setRows(all);
      if (totalRows !== null && all.length < totalRows) setError(`عُرضت أول ${all.length.toLocaleString("ar")} من ${totalRows.toLocaleString("ar")} سجلًا؛ التقرير جزئي لأن حد التحميل الآمن هو ${maxRows.toLocaleString("ar")} سجل. استخدم فلاتر أضيق أو راجع مسؤول قاعدة البيانات.`);
    } catch (e) { setError(e instanceof Error ? e.message : "تعذّر تحميل السجلات من قاعدة البيانات."); }
    finally { setLoading(false); }
  }, [client, enabled, order, table]);
  useEffect(() => { void reload(); }, [reload, version]);
  return { rows, loading, error, reload };
}
function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) { return <div className="page-header"><div><h1 className="page-title">{title}</h1>{subtitle && <p className="subheading">{subtitle}</p>}</div>{actions && <div className="page-header-actions">{actions}</div>}</div>; }
function Stat({ label, value, foot, icon }: { label: string; value: ReactNode; foot?: string; icon?: ReactNode }) { return <div className="card stat-card"><div className="stat-label">{icon}{label}</div><div className="stat-value">{value}</div>{foot && <div className="stat-foot">{foot}</div>}</div>; } function StatLink({ label, value, foot, onClick }: { label: string; value: ReactNode; foot?: string; onClick: () => void }) { return <button type="button" className="dashboard-stat-link" onClick={onClick}><Stat label={label} value={value} foot={foot}/></button>; }
function Loading({ text = "جارٍ تحميل البيانات…" }: { text?: string }) { return <div className="loading-line"><span className="spinner" />{text}</div>; }
function ErrorBox({ text }: { text: string }) { return text ? <div className="error-box" role="alert">{text}</div> : null; }
function Empty({ title, detail }: { title: string; detail?: string }) { return <div className="empty-state"><ClipboardList size={25} /><strong>{title}</strong>{detail && <span>{detail}</span>}</div>; }
function Badge({ children, tone = "gray" }: { children: ReactNode; tone?: "green" | "red" | "yellow" | "blue" | "gray" }) { return <span className={`badge badge-${tone}`}>{children}</span>; }
function Table({ columns, rows, rowKey = "id", empty = "لا توجد سجلات حتى الآن." }: { columns: Column[]; rows: Row[]; rowKey?: string; empty?: string }) {
  if (!rows.length) return <Empty title={empty} />;
  return <div className="table-wrap"><table className="data-table"><thead><tr>{columns.map((col, i) => <th key={`${col.title}-${i}`}>{col.title}</th>)}</tr></thead><tbody>{rows.map((row, index) => <tr key={txt(row[rowKey] ?? index)}>{columns.map((col, i) => <td key={`${col.title}-${i}`}>{col.cell(row)}</td>)}</tr>)}</tbody></table></div>;
}
function Modal({ title, onClose, children, footer }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) { return <div className="modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}><section className="modal" role="dialog" aria-modal="true" aria-label={title}><header className="modal-header"><h2 className="modal-title">{title}</h2><button className="btn-icon" onClick={onClose} aria-label="إغلاق"><X size={18} /></button></header><div className="modal-body">{children}</div>{footer && <footer className="modal-footer">{footer}</footer>}</section></div>; }
function Field({ label, children, full = false }: { label: string; children: ReactNode; full?: boolean }) { return <div className={`field ${full ? "field-full" : ""}`}><label>{label}</label>{children}</div>; }
function TextInput(props: React.InputHTMLAttributes<HTMLInputElement>) { return <input {...props} className={`input ${props.className ?? ""}`} />; }
function SelectInput({ value, onChange, options, placeholder = "اختر…", required = false, disabled = false }: { value: string; onChange: (value: string) => void; options: Array<{ value: string; label: string }>; placeholder?: string; required?: boolean; disabled?: boolean }) { return <select className="input" disabled={disabled} required={required} value={value} onChange={event => onChange(event.target.value)}><option value="">{placeholder}</option>{options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>; }
function SearchInput({ value, onChange, placeholder = "ابحث بالاسم أو الرقم…" }: { value: string; onChange: (value: string) => void; placeholder?: string }) { return <div className="toolbar-search"><Search size={16} /><input className="input" value={value} onChange={event => onChange(event.target.value)} placeholder={placeholder} /></div>; }
function ErrorPanel({ error }: { error: string }) { return error ? <div className="error-box" style={{ marginBottom: 14 }}><b>تعذّر جلب البيانات:</b> {error}<p style={{ margin: "5px 0 0" }}>تحقق من تنفيذ ترحيلات Supabase وصلاحية الدور الحالي.</p></div> : null; }
function ExportButton({ onClick, label = "تصدير Excel" }: { onClick: () => void; label?: string }) { return <button className="btn btn-soft no-print" onClick={onClick}><ArrowDownToLine size={16} />{label}</button>; }
function PrintButton({ label = "طباعة" }: { label?: string }) { return <button className="btn btn-soft no-print" onClick={() => window.print()}><Printer size={16} />{label}</button>; }
function usePageData(table: string, enabled = true) { return useRows(table, "created_at", enabled); }
function PageGate({ permission, children }: { permission: string; children: ReactNode }) {
  const auth = useSchoolAuth();
  const [, setLocation] = useLocation();
  const allowed = auth.can(permission);
  const destination = auth.can("students") ? "/students" : "/";
  useEffect(() => {
    if (allowed) return;
    const timer = window.setTimeout(() => setLocation(destination), 900);
    return () => window.clearTimeout(timer);
  }, [allowed, destination, setLocation]);
  if (!allowed) return <div className="notice-box" role="alert"><ShieldAlert size={18} style={{ verticalAlign: "middle", marginInlineEnd: 7 }} />ليس لديك صلاحية للوصول إلى هذه الصفحة. ستتم إعادتك إلى صفحة مسموحة.</div>;
  return <>{children}</>;
}

function PeriodHome() {
  const period = useSchoolPeriod();
  const [, setLocation] = useLocation();
  const choose = (shift: SchoolShift) => { period.setShift(shift); setLocation(shift === "الفترة الصباحية" ? "/period/morning" : "/period/evening"); };
  return <>
    <PageHeader title="لوحة المدرسة" subtitle="اختر فترة الدوام لعرض الأقسام والبيانات المرتبطة بها."/>
    <div className="period-choice-grid" dir="rtl">
      {SCHOOL_SHIFTS.map((shift, index) => <button key={shift} type="button" className={`card period-choice ${index === 0 ? "period-morning" : "period-evening"}`} onClick={() => choose(shift)}>
        <span className="section-kicker">المدرسة الملكية · إدارة الدوام</span>
        <strong>{shift}</strong>
        <span>فتح لوحة الفترة ←</span>
      </button>)}
    </div>
    <div className="notice-box" style={{marginTop:16}}>يُختار الصف حسب الفترة المسجلة في قاعدة البيانات. السجلات المالية القديمة غير المرتبطة بملف طالب أو بفترة تبقى محفوظة ولا تُنسب تلقائيًا إلى فترة.</div>
  </>;
}

function Dashboard({ shift }: { shift: SchoolShift }) {
  const auth = useSchoolAuth();
  const classes = useRows("school_classes", "grade", auth.can("classes") || auth.can("students"));
  const students = usePageData("students", auth.can("students"));
  const staff = usePageData("employee_directory", auth.can("staff"));
  const apps = usePageData("admission_applications", auth.can("admissions"));
  const finReadable = auth.can("fin_students") || auth.can("reports");
  const fin = usePageData("fin_students", finReadable);
  const classIds = new Set(classes.rows.filter(row => row.shift === shift).map(row => String(row.id)));
  const periodStudents = students.rows.filter(row => row.class_id && classIds.has(String(row.class_id)));
  const studentIds = new Set(periodStudents.map(row => String(row.id)));
  const fRows = fin.rows.filter(row => row.year === currentYear() && Number(row.month) === new Date().getMonth() + 1 && !row.voided && row.student_id && studentIds.has(String(row.student_id)));
  const received = fRows.reduce((sum,row) => sum + Number(row.paid || 0),0);
  const receivable = fRows.reduce((sum,row) => sum + studentBalance({due:Number(row.due),paid:Number(row.paid),exm:row.exm,exa:Number(row.exa)}).remaining,0);
  const pending = apps.rows.filter(row => row.status === "pending" && row.desired_class_id && classIds.has(String(row.desired_class_id))).length;
  const unlinkedFinancial = fin.rows.filter(row => row.year === currentYear() && Number(row.month) === new Date().getMonth() + 1 && !row.voided && (!row.student_id || !studentIds.has(String(row.student_id)))).length;
  const loading = classes.loading || students.loading || staff.loading || apps.loading || fin.loading;
  const navigate = (path:string) => window.location.assign(path);
  const availableLinks = ([
    ["/classes","إدارة الصفوف والشعب","classes"], ["/students","إدارة الطلاب","students"],
    ["/staff","المعلمون والموظفون","staff"], ["/finance","الرسوم والتحصيلات","fin_students"],
    ["/admissions","طلبات القبول","admissions"], ["/reports","التقارير","reports"],
  ] as Array<[string,string,string]>).filter(([, , permission]) => auth.can(permission));
  return <>
    <PageHeader title={`لوحة ${shift}`} subtitle="الأعداد والرسوم المرتبطة بطلاب الصفوف المسجلة في هذه الفترة." actions={<button type="button" className="btn btn-soft" onClick={() => navigate("/")}>العودة إلى اختيار الفترة</button>}/>
    {loading && <Loading/>}
    <ErrorPanel error={classes.error || students.error || staff.error || apps.error || fin.error}/>
    <div className="stat-grid">
      {auth.can("classes") && <Stat label="الصفوف والشعب" value={classes.loading?"—":classes.rows.filter(row=>row.shift===shift).length.toLocaleString("ar")} foot={shift}/>}
      {auth.can("students") && <Stat label="الطلاب المسجلون" value={students.loading?"—":periodStudents.filter(row=>row.status==="enrolled").length.toLocaleString("ar")} foot="بحسب الصف المرتبط والفترة" icon={<GraduationCap size={16}/>}/>}
      {auth.can("staff") && <Stat label="المعلمون والموظفون" value={staff.loading?"—":staff.rows.filter(row=>row.active).length.toLocaleString("ar")} foot="دليل الموظفين مشترك؛ لا يحتوي المخطط الحالي على حقل فترة للموظف" icon={<Users size={16}/>}/>}
      {auth.can("admissions") && <Stat label="طلبات قبول قيد المراجعة" value={apps.loading?"—":pending.toLocaleString("ar")} foot="مرتبطة بصف مطلوب في هذه الفترة"/>}
      {finReadable && <Stat label="المقبوض من طلاب الفترة هذا الشهر" value={fin.loading?"—":formatMoney(received)} foot="السجلات المرتبطة بطلاب هذه الفترة فقط" icon={<Banknote size={16}/>}/>}
      {finReadable && <Stat label="ذمم طلاب الفترة هذا الشهر" value={fin.loading?"—":formatMoney(receivable)} foot="المتبقي بعد الإعفاء والدفعات"/>}
    </div>
    <section className="card panel"><div className="panel-heading"><div><div className="panel-title">أقسام {shift}</div><div className="panel-subtitle">لا تظهر الروابط التي لا تسمح بها صلاحيتك.</div></div></div><div className="period-section-grid">{availableLinks.map(([href,title])=><button type="button" key={href} className="btn btn-soft period-section-link" onClick={()=>navigate(href)}>{title} <span>←</span></button>)}</div></section>
    {unlinkedFinancial>0 && <div className="notice-box" style={{marginTop:14}}>{unlinkedFinancial.toLocaleString("ar")} سجل مالي لا يمكن نسبته لهذه الفترة لأنه غير مرتبط بملف طالب فيها؛ لم يُنقل أو يُحذف. راجع السجلات غير المرتبطة قبل اعتماد تقارير الفترة.</div>}
    {auth.can("expenses") && <div className="notice-box" style={{marginTop:14}}>المصروفات التشغيلية العامة لا تحتوي حاليًا على حقل فترة في قاعدة البيانات؛ لم تُدرج في مؤشرات هذه اللوحة لتجنب خلط بيانات الفترتين.</div>}
  </>;
}

type StudentForm = { full_name: string; national_id: string; guardian_phone: string; alternate_phone: string; class_id: string; status: string; notes: string };
const emptyStudent: StudentForm = { full_name: "", national_id: "", guardian_phone: "", alternate_phone: "", class_id: "", status: "enrolled", notes: "" };
function StudentsPage() {
  const auth = useSchoolAuth(); const [, setLocation] = useLocation(); const period = useSchoolPeriod(); const data = usePageData("students"); const classes = useRows("school_classes", "grade"); const [query,setQuery]=useState(""); const [classFilter,setClassFilter]=useState(""); const [modal,setModal]=useState(false); const [editing,setEditing]=useState<Row|null>(null); const [form,setForm]=useState<StudentForm>(emptyStudent); const [saving,setSaving]=useState(false); const [certificate,setCertificate]=useState<Row|null>(null); const [studentPreview,setStudentPreview]=useState<StudentImportPreview[]|null>(null); const [studentFileName,setStudentFileName]=useState(""); const [importBusy,setImportBusy]=useState(false);
  const periodClassIds = new Set(classes.rows.filter(row=>!period.shift||row.shift===period.shift).map(row=>String(row.id)));
  const unassignedCount = data.rows.filter(row=>!row.class_id).length;
  const filtered = data.rows.filter(row => { const inPeriod=!period.shift||(row.class_id&&periodClassIds.has(String(row.class_id))); const inClass=!classFilter||(classFilter==="unassigned"?!row.class_id:String(row.class_id)===classFilter); return Boolean(inPeriod&&inClass)&&`${row.full_name} ${row.national_id} ${row.guardian_phone}`.includes(query.trim()); });
  const className = (id: string) => { const row=classes.rows.find(c => c.id === id); return row?`${row.name} · ${row.section} · ${row.shift}`:"—"; };
  function openForm(row?: Row) { setEditing(row ?? null); setForm(row ? { full_name:row.full_name??"",national_id:row.national_id??"",guardian_phone:row.guardian_phone??"",alternate_phone:row.alternate_phone??"",class_id:row.class_id??"",status:row.status??"enrolled",notes:row.notes??"" } : emptyStudent); setModal(true); }
  async function selectStudentFile(file?:File) { if(!file)return; setStudentFileName(file.name); setImportBusy(true); try { setStudentPreview(await parseStudentWorkbook(file,classes.rows.filter(c=>!period.shift||c.shift===period.shift).map(c=>({id:String(c.id),name:String(c.name),section:c.section,shift:c.shift,active:c.active})),data.rows.map(student=>({national_id:String(student.national_id)})))); } catch(e) { notify(e instanceof Error?e.message:"تعذّرت قراءة ملف الطلاب."); setStudentPreview(null); } finally { setImportBusy(false); } }
  const validStudentRows=studentPreview?.filter(row=>row.data)??[];
  async function importStudents() { if(!validStudentRows.length)return; if(!window.confirm(`سيُضاف ${validStudentRows.length} ملف طالب صحيح، وتُستبعد ${studentPreview!.length-validStudentRows.length} سجلات خاطئة. هل تعتمد الاستيراد؟`))return; setImportBusy(true); try { const result=await auth.client!.from("students").insert(validStudentRows.map(row=>row.data!)); if(result.error)throw result.error; notify(`تم استيراد ${validStudentRows.length} ملف طالب. لم تُنشأ ملفات مكررة.`); setStudentPreview(null); await data.reload(); } catch(e) { notify(e instanceof Error?e.message:"تعذّر حفظ ملفات الطلاب."); } finally { setImportBusy(false); } }
  async function save(event:FormEvent) { event.preventDefault(); if(!form.full_name.trim()||!form.national_id.trim())return notify("الاسم ورقم الهوية مطلوبان."); setSaving(true); try { const payload={...form,class_id:form.class_id||null,updated_at:new Date().toISOString()}; const result=editing?await auth.client!.from("students").update(payload).eq("id",editing.id):await auth.client!.from("students").insert(payload); if(result.error) throw result.error; notify(editing?"تم تحديث ملف الطالب.":"تم تسجيل الطالب.");setModal(false);await data.reload(); } catch(e){notify(e instanceof Error?e.message:"تعذّر حفظ بيانات الطالب.");} finally{setSaving(false);} }
  async function toggleStatus(row:Row) { const next=row.status==="enrolled"?"withdrawn":"enrolled"; if(!window.confirm(next==="withdrawn"?`تأكيد تسجيل انسحاب ${row.full_name}؟ سيبقى الملف محفوظًا.`:`تأكيد إعادة قيد ${row.full_name}؟`))return; const result=await auth.client!.from("students").update({status:next,updated_at:new Date().toISOString()}).eq("id",row.id); if(result.error)notify(result.error.message);else{notify(next==="withdrawn"?"تم تسجيل الانسحاب.":"تمت إعادة القيد.");await data.reload();} }
  const columns:Column[]=[{title:"الطالب",cell:r=><><b>{r.full_name}</b><div className="stat-foot">{r.national_id}</div></>},{title:"الصف / الشعبة",cell:r=>className(r.class_id)},{title:"جوال ولي الأمر",cell:r=>r.guardian_phone||"—"},{title:"الحالة",cell:r=><Badge tone={r.status==="enrolled"?"green":r.status==="withdrawn"?"red":"gray"}>{r.status==="enrolled"?"مسجل":r.status==="withdrawn"?"منسحب":"متخرج"}</Badge>},{title:"الإجراءات",cell:r=>(auth.can("manage_students")||auth.can("fin_students"))?<div className="toolbar">{auth.can("manage_students")&&<><button className="btn-icon" title="تعديل" onClick={()=>openForm(r)}><Pencil size={15}/></button><button className="btn-icon" title="بطاقة الطالب" onClick={()=>setCertificate(r)}><BadgeCheck size={15}/></button><button className="btn btn-soft" onClick={()=>void toggleStatus(r)}>{r.status==="enrolled"?"تسجيل انسحاب":"إعادة قيد"}</button></>}{auth.can("fin_students")&&<button className="btn btn-soft" onClick={()=>setLocation(`/finance?studentId=${encodeURIComponent(String(r.id))}`)}>السجل المالي / الدفعات</button>}</div>:<span className="stat-foot">عرض فقط</span>}];
  return <PageGate permission="students"><PageHeader title="الطلاب وملفاتهم" subtitle={`سجل مركزي؛ الفترة الحالية: ${period.shift??"كل الفترات"}. ترتبط النتائج بالصف عبر class_id.`} actions={auth.can("manage_students") ? <><button className="btn btn-primary" onClick={()=>openForm()}><Plus size={17}/>تسجيل طالب</button><label className="btn btn-soft"><Upload size={16}/>استيراد Excel<input type="file" accept=".xlsx,.xlsm" hidden onChange={e=>{void selectStudentFile(e.target.files?.[0]);e.currentTarget.value=""}}/></label><button className="btn btn-soft" onClick={()=>void downloadStudentTemplate()}><ArrowDownToLine size={16}/>نموذج Excel</button><PrintButton/></> : null} />
    <div className="toolbar" style={{marginBottom:14}}><Field label="الفترة"><SelectInput value={period.shift??""} onChange={value=>period.setShift(value?(value as SchoolShift):null)} options={SCHOOL_SHIFTS.map(value=>({value,label:value}))} placeholder="كل الفترات"/></Field><Field label="الصف والشعبة"><SelectInput value={classFilter} onChange={setClassFilter} options={[...classes.rows.filter(row=>!period.shift||row.shift===period.shift).map(row=>({value:String(row.id),label:`${row.name} · ${row.section} · ${row.shift}`})),{value:"unassigned",label:"دون صف"}]} placeholder="كل الصفوف"/></Field><SearchInput value={query} onChange={setQuery} placeholder="ابحث بالاسم أو رقم الهوية…"/><Badge>{filtered.length.toLocaleString("ar")} سجل</Badge>{auth.can("manage_students") && <ExportButton label="تصدير الطلاب" onClick={()=>void exportRows("الطلاب.xlsx","الطلاب",["اسم الطالب","رقم الهوية","جوال ولي الأمر","الصف","الحالة"],filtered.map(r=>[r.full_name,r.national_id,r.guardian_phone,className(r.class_id),r.status]))}/>}</div><ErrorPanel error={data.error}/>{period.shift&&unassignedCount>0&&<div className="notice-box" style={{marginBottom:12}}>{unassignedCount.toLocaleString("ar")} طالب دون صف؛ لم يُنسبوا تلقائيًا إلى فترة. اختر «كل الفترات» ثم «دون صف» لمعالجتهم.</div>}{data.loading?<Loading/>:<Table columns={columns} rows={filtered} empty="لا توجد ملفات طلاب بعد. أضف سجلًا حقيقيًا للبدء."/>}
    {studentPreview&&<Modal title="معاينة استيراد ملفات الطلاب" onClose={()=>setStudentPreview(null)} footer={<><button className="btn btn-primary" disabled={!validStudentRows.length||importBusy} onClick={()=>void importStudents()}>{importBusy?"جارٍ الحفظ…":`اعتماد ${validStudentRows.length} ملفًا صحيحًا`}</button><button className="btn btn-soft" onClick={()=>setStudentPreview(null)}>إلغاء</button></>}><p>الملف: <b>{studentFileName}</b> · صالح: <b>{validStudentRows.length}</b> · أخطاء أو تكرار: <b>{studentPreview.length-validStudentRows.length}</b></p><p className="subheading">لا يُحفظ شيء قبل الاعتماد؛ لتصحيح السجلات الخاطئة صحّح ملف Excel ثم ارفعه مجددًا.</p><div className="table-wrap"><table className="data-table"><thead><tr><th>السطر</th><th>اسم الطالب</th><th>رقم الهوية</th><th>الصف</th><th>النتيجة</th></tr></thead><tbody>{studentPreview.map(row=><tr key={row.row}><td>{row.row}</td><td>{row.data?.full_name||"—"}</td><td>{row.data?.national_id||"—"}</td><td>{row.data?.class_id?classes.rows.find(c=>c.id===row.data?.class_id)?.name||"—":"دون تعيين"}</td><td>{row.error?<Badge tone="red">{row.error}</Badge>:<Badge tone="green">جاهز للحفظ</Badge>}</td></tr>)}</tbody></table></div></Modal>}
    {modal&&<Modal title={editing?"تعديل ملف الطالب":"تسجيل طالب جديد"} onClose={()=>setModal(false)} footer={<><button className="btn btn-primary" disabled={saving} onClick={()=>document.getElementById("student-save")?.click()}>{saving?"جارٍ الحفظ…":"حفظ الطالب"}</button><button className="btn btn-soft" onClick={()=>setModal(false)}>إلغاء</button></>}><form id="student-form" className="form-grid" onSubmit={save}><Field label="الاسم الكامل"><TextInput required value={form.full_name} onChange={e=>setForm({...form,full_name:e.target.value})}/></Field><Field label="رقم الهوية"><TextInput required value={form.national_id} onChange={e=>setForm({...form,national_id:e.target.value})}/></Field><Field label="رقم جوال ولي الأمر"><TextInput value={form.guardian_phone} onChange={e=>setForm({...form,guardian_phone:e.target.value})}/></Field><Field label="رقم جوال بديل"><TextInput value={form.alternate_phone} onChange={e=>setForm({...form,alternate_phone:e.target.value})}/></Field><Field label="الصف والشعبة"><SelectInput value={form.class_id} onChange={value=>setForm({...form,class_id:value})} options={classes.rows.filter(c=>c.active&&(!period.shift||c.shift===period.shift)).map(c=>({value:c.id,label:`${c.name} · ${c.section} · ${c.shift}`}))} placeholder="دون تعيين صف"/></Field><Field label="الحالة"><SelectInput value={form.status} onChange={value=>setForm({...form,status:value})} options={[{value:"enrolled",label:"مسجل"},{value:"withdrawn",label:"منسحب"},{value:"graduated",label:"متخرج"}]}/></Field><Field label="ملاحظات" full><textarea className="input" value={form.notes} onChange={e=>setForm({...form,notes:e.target.value})}/></Field><button id="student-save" type="submit" hidden/></form></Modal>}
    {certificate&&<Modal title="بطاقة الطالب" onClose={()=>setCertificate(null)} footer={<><button className="btn btn-primary" onClick={()=>window.print()}><Printer size={16}/>طباعة البطاقة</button><button className="btn btn-soft" onClick={()=>setCertificate(null)}>إغلاق</button></>}><div className="card" style={{padding:24,borderColor:"#d7b25c",background:"#fffaf0"}}><div style={{display:"flex",alignItems:"center",gap:14}}><img src="/royal-school-mark.png" alt="" width="66" height="66"/><div><div className="section-kicker">المدرسة الملكية</div><h3 style={{margin:0,color:"var(--navy)"}}>بطاقة طالب</h3></div></div><div className="separator"/><p><b>الاسم:</b> {certificate.full_name}</p><p><b>رقم الهوية:</b> {certificate.national_id}</p><p><b>الصف:</b> {className(certificate.class_id)}</p><p><b>الحالة:</b> {certificate.status==="enrolled"?"مسجل":"غير مسجل"}</p></div></Modal>}
  </PageGate>;
}

type StaffForm={full_name:string;national_id:string;employee_no:string;job_title:string;phone:string;subject:string;staff_type:"teacher"|"employee";salary_due:string;active:boolean;notes:string};
const emptyStaff:StaffForm={full_name:"",national_id:"",employee_no:"",job_title:"",phone:"",subject:"",staff_type:"employee",salary_due:"0",active:true,notes:""};
function StaffPage(){
  const auth=useSchoolAuth();
  const period=useSchoolPeriod();
  const canManage=auth.can("manage_staff");
  const canSeeSalary=auth.can("expenses");
  const data=usePageData("employee_directory");
  const [q,setQ]=useState("");const [open,setOpen]=useState(false);const [editing,setEditing]=useState<Row|null>(null);const [f,setF]=useState<StaffForm>(emptyStaff);const [busy,setBusy]=useState(false);
  const filtered=data.rows.filter(r=>`${r.full_name} ${r.employee_no} ${r.job_title} ${r.subject}`.includes(q.trim()));
  function start(row?:Row){setEditing(row??null);setF(row?{full_name:row.full_name??"",national_id:row.national_id??"",employee_no:row.employee_no??"",job_title:row.job_title??"",phone:row.phone??"",subject:row.subject??"",staff_type:row.staff_type??"employee",salary_due:String(row.salary_due??0),active:row.active,notes:row.notes??""}:emptyStaff);setOpen(true)}
  async function save(e:FormEvent){e.preventDefault();setBusy(true);try{const payload:Row={full_name:f.full_name,national_id:f.national_id||null,employee_no:f.employee_no||null,job_title:f.job_title,phone:f.phone,subject:f.subject,staff_type:f.staff_type,active:f.active,notes:f.notes,updated_at:new Date().toISOString()};if(canSeeSalary)payload.salary_due=Number(f.salary_due||0);const x=editing?await auth.client!.from("employees").update(payload).eq("id",editing.id):await auth.client!.from("employees").insert(payload);if(x.error)throw x.error;notify("تم حفظ بيانات الموظف.");setOpen(false);await data.reload()}catch(err){notify(err instanceof Error?err.message:"تعذّر حفظ الموظف.")}finally{setBusy(false)}}
  const columns:Column[]=[{title:"الموظف",cell:r=><b>{r.full_name}</b>},{title:"الرقم الوظيفي",cell:r=>r.employee_no||"—"},{title:"المسمى",cell:r=>r.job_title||"—"},{title:"التصنيف",cell:r=>r.staff_type==="teacher"?"معلم/معلمة":"موظف"},{title:"الهاتف",cell:r=>r.phone||"—"},{title:"المادة",cell:r=>r.subject||"—"},...(canSeeSalary?[{title:"الراتب الشهري",cell:(r:Row)=>formatMoney(r.salary_due)}]:[]),{title:"الحالة",cell:r=><Badge tone={r.active?"green":"gray"}>{r.active?"نشط":"غير نشط"}</Badge>},{title:"إجراء",cell:r=>canManage?<button className="btn-icon" title="تعديل" onClick={()=>start(r)}><Pencil size={15}/></button>:<Badge tone="blue">عرض فقط</Badge>}];
  return <PageGate permission="staff"><PageHeader title="المعلمون والموظفون" subtitle="سجل المدرسة؛ بيانات الرواتب لا تظهر إلا للمدير العام." actions={canManage&&<button className="btn btn-primary" onClick={()=>start()}><Plus size={17}/>إضافة موظف</button>}/><div className="toolbar" style={{marginBottom:14}}><SearchInput value={q} onChange={setQ}/>{canManage&&<><ExportButton onClick={()=>void exportRows("الموظفون.xlsx","الموظفون",["الاسم","الرقم الوظيفي","المسمى","الهاتف","المادة",...(canSeeSalary?["الراتب المستحق"]:[])],filtered.map(r=>[r.full_name,r.employee_no,r.job_title,r.phone,r.subject,...(canSeeSalary?[r.salary_due]:[])]))}/><PrintButton/></>}</div><ErrorPanel error={data.error}/>{data.loading?<Loading/>:<Table rows={filtered} columns={columns} empty="لا توجد سجلات موظفين بعد."/>}
  {open&&canManage&&<Modal title={editing?"تعديل بيانات الموظف":"إضافة معلم أو موظف"} onClose={()=>setOpen(false)} footer={<><button className="btn btn-primary" onClick={()=>document.getElementById("staff-save")?.click()} disabled={busy}>{busy?"جارٍ الحفظ…":"حفظ"}</button><button className="btn btn-soft" onClick={()=>setOpen(false)}>إلغاء</button></>}><form className="form-grid" onSubmit={save}><Field label="اسم الموظف"><TextInput required value={f.full_name} onChange={e=>setF({...f,full_name:e.target.value})}/></Field><Field label="الرقم الوظيفي"><TextInput value={f.employee_no} onChange={e=>setF({...f,employee_no:e.target.value})}/></Field><Field label="رقم الهوية"><TextInput value={f.national_id} onChange={e=>setF({...f,national_id:e.target.value})}/></Field><Field label="المسمى الوظيفي"><TextInput value={f.job_title} onChange={e=>setF({...f,job_title:e.target.value})}/></Field><Field label="رقم الهاتف"><TextInput value={f.phone} onChange={e=>setF({...f,phone:e.target.value})}/></Field><Field label="المادة"><TextInput value={f.subject} onChange={e=>setF({...f,subject:e.target.value})}/></Field><Field label="تصنيف السجل"><SelectInput value={f.staff_type} onChange={value=>setF({...f,staff_type:value as "teacher"|"employee"})} options={[{value:"teacher",label:"معلم/معلمة"},{value:"employee",label:"موظف"}]}/></Field>{canSeeSalary&&<Field label="الراتب المستحق"><TextInput type="number" min="0" step="0.01" value={f.salary_due} onChange={e=>setF({...f,salary_due:e.target.value})}/></Field>}<Field label="الحالة"><SelectInput value={String(f.active)} onChange={value=>setF({...f,active:value==="true"})} options={[{value:"true",label:"نشط"},{value:"false",label:"غير نشط"}]}/></Field><Field label="ملاحظات" full><textarea className="input" value={f.notes} onChange={e=>setF({...f,notes:e.target.value})}/></Field><button id="staff-save" type="submit" hidden/></form></Modal>}
  </PageGate>
}

function ClassesPage() {
  const auth = useSchoolAuth();
  const period = useSchoolPeriod();
  const data = useRows("school_classes", "grade", auth.can("classes") || auth.can("students"));
  const students = useRows("students", "created_at", auth.can("students"));
  const canManage = auth.can("classes") && auth.can("manage_students");
  const [query,setQuery] = useState("");
  const [gradeFilter,setGradeFilter] = useState("");
  const [sectionFilter,setSectionFilter] = useState("");
  const [selected,setSelected] = useState<Row|null>(null);
  const [viewMode,setViewMode] = useState<"table"|"cards">("table");
  const [open,setOpen] = useState(false);
  const [editing,setEditing] = useState<Row|null>(null);
  const [busy,setBusy] = useState(false);
  const [form,setForm] = useState({grade:"1",name:"",section:"أ",shift:period.shift??"الفترة الصباحية",school_year:currentYear(),active:true,notes:""});
  const shiftOptions = [{value:"",label:"كل الفترات"},...SCHOOL_SHIFTS.map(value=>({value,label:value}))];
  const classRows = data.rows.filter(row => (!period.shift || row.shift===period.shift) && (!gradeFilter || String(row.grade)===gradeFilter) && (!sectionFilter || String(row.section)===sectionFilter) && `${row.name} ${row.section} ${row.school_year} ${row.shift}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).sort((a,b)=>Number(a.grade)-Number(b.grade)||String(a.name).localeCompare(String(b.name),"ar")||String(a.section).localeCompare(String(b.section),"ar"));
  const gradeOptions=[...new Set(data.rows.filter(row=>!period.shift||row.shift===period.shift).map(row=>String(row.grade)))].sort((a,b)=>Number(a)-Number(b)).map(value=>({value,label:`المرحلة ${value}`}));
  const sectionOptions=[...new Set(data.rows.filter(row=>(!period.shift||row.shift===period.shift)&&(!gradeFilter||String(row.grade)===gradeFilter)).map(row=>String(row.section)))].sort((a,b)=>a.localeCompare(b,"ar")).map(value=>({value,label:`الشعبة ${value}`}));
  const linkedStudents=(classId:string)=>students.rows.filter(row=>String(row.class_id)===classId);
  function start(row?:Row){setEditing(row??null);setForm(row?{grade:String(row.grade),name:String(row.name??""),section:String(row.section??"أ"),shift:row.shift,school_year:String(row.school_year??currentYear()),active:Boolean(row.active),notes:String(row.notes??"")}:{grade:"1",name:"",section:"أ",shift:period.shift??"الفترة الصباحية",school_year:currentYear(),active:true,notes:""});setOpen(true)}
  async function dependencies(classId:string){
    const [studentResult,admissionResult,timetableResult,promotionResult]=await Promise.all([
      auth.client!.from("students").select("id",{count:"exact",head:true}).eq("class_id",classId),
      auth.client!.from("admission_applications").select("id",{count:"exact",head:true}).eq("desired_class_id",classId),
      auth.client!.from("class_timetable").select("id",{count:"exact",head:true}).eq("class_id",classId),
      auth.client!.from("student_promotions").select("id",{count:"exact",head:true}).or(`from_class_id.eq.${classId},to_class_id.eq.${classId}`),
    ]);
    const results=[studentResult,admissionResult,timetableResult,promotionResult];
    const failure=results.find(result=>result.error);
    if(failure?.error) throw failure.error;
    return {students:studentResult.count??0,admissions:admissionResult.count??0,timetable:timetableResult.count??0,promotions:promotionResult.count??0};
  }
  async function save(event:FormEvent){
    event.preventDefault();
    if(!form.name.trim()||!form.section.trim()||!/^\d{4}\/\d{4}$/.test(form.school_year.trim())||!Number.isInteger(Number(form.grade))||Number(form.grade)<0||Number(form.grade)>12)return notify("تحقق من اسم الصف والشعبة والمرحلة (0–12) والسنة بصيغة YYYY/YYYY.");
    setBusy(true);
    try{
      if(editing&&form.shift!==editing.shift){
        const linked=await dependencies(String(editing.id));
        if(Object.values(linked).some(Number))return notify("لا يمكن نقل الصف بين الفترتين مع وجود طلاب أو طلبات أو جدول أو تاريخ ترفيع مرتبط. عالج الارتباطات بإجراء مستقل أولًا.");
      }
      const payload={grade:Number(form.grade),name:form.name.trim(),section:form.section.trim(),shift:form.shift,school_year:form.school_year.trim(),active:form.active,notes:form.notes.trim()||null};
      const result=editing?await auth.client!.from("school_classes").update(payload).eq("id",editing.id):await auth.client!.from("school_classes").insert(payload);
      if(result.error)throw result.error;
      notify(editing?"تم تعديل بيانات الصف دون تغيير معرّفه أو روابطه.":"تمت إضافة الصف/الشعبة.");setOpen(false);setEditing(null);await data.reload();
    }catch(error){notify(error instanceof Error?error.message:"تعذّر حفظ بيانات الصف.");}finally{setBusy(false);}
  }
  async function remove(row:Row){
    if(!window.confirm(`تأكيد حذف ${row.name} · ${row.section}؟ لن يُحذف أي طالب أو سجل تابع؛ سيُرفض الحذف إذا وُجدت أي ارتباطات.`))return;
    setBusy(true);
    try{
      const linked=await dependencies(String(row.id));
      const reasons=[linked.students&&`${linked.students} طالب`,linked.admissions&&`${linked.admissions} طلب قبول`,linked.timetable&&`${linked.timetable} حصة جدول`,linked.promotions&&`${linked.promotions} سجل ترفيع`].filter(Boolean);
      if(reasons.length)return notify(`لم يُحذف الصف. توجد ارتباطات محفوظة: ${reasons.join("، ")}. انقل الطلاب أو عالج السجلات، أو أوقف الصف بدلًا من حذفه.`);
      const result=await auth.client!.from("school_classes").delete().eq("id",row.id);
      if(result.error)throw result.error;
      notify("تم حذف الصف الخالي من الارتباطات.");setSelected(null);await data.reload();
    }catch(error){notify(error instanceof Error?`تعذّر الحذف؛ لم تُحذف بيانات الطلاب: ${error.message}`:"تعذّر التحقق من الارتباطات؛ لم يُحذف الصف.");}finally{setBusy(false);}
  }
  async function toggleActive(row:Row){
    const result=await auth.client!.from("school_classes").update({active:!row.active}).eq("id",row.id);
    if(result.error)notify(result.error.message);else{notify(row.active?"تم إيقاف الصف مع الاحتفاظ بروابطه وسجلاته.":"تم تفعيل الصف.");await data.reload();}
  }
  return <PageGate permission="classes"><PageHeader title="إدارة الصفوف والشعب" subtitle={`مرتبة حسب المرحلة؛ بيانات الفترة: ${period.shift??"كل الفترات"}.`} actions={canManage?<button type="button" className="btn btn-primary" onClick={()=>start()}><Plus size={17}/>إضافة صف</button>:null}/>
    <div className="toolbar class-filter-toolbar" style={{marginBottom:14}}>
      <Field label="الفترة"><SelectInput value={period.shift??""} onChange={value=>period.setShift(value?(value as SchoolShift):null)} options={shiftOptions} placeholder="كل الفترات"/></Field>
      <Field label="المرحلة"><SelectInput value={gradeFilter} onChange={setGradeFilter} options={gradeOptions} placeholder="كل المراحل"/></Field>
      <Field label="الشعبة"><SelectInput value={sectionFilter} onChange={setSectionFilter} options={sectionOptions} placeholder="كل الشعب"/></Field>
      <SearchInput value={query} onChange={setQuery} placeholder="ابحث عن صف أو شعبة أو سنة…"/>
      <Badge tone="blue">{classRows.length.toLocaleString("ar")} صف/شعبة</Badge><div className="toolbar"><button type="button" className={`btn ${viewMode==="table"?"btn-primary":"btn-soft"}`} onClick={()=>setViewMode("table")}>جدول</button><button type="button" className={`btn ${viewMode==="cards"?"btn-primary":"btn-soft"}`} onClick={()=>setViewMode("cards")}>بطاقات</button></div><PrintButton/>
    </div>
    <ErrorPanel error={data.error||students.error}/>
    {data.loading?<Loading/>:classRows.length?(viewMode==="table"?<Table rows={classRows} columns={[{title:"الصف / الشعبة",cell:row=><b>{row.name} · {row.section}</b>},{title:"المرحلة",cell:row=>row.grade},{title:"الفترة",cell:row=>row.shift},{title:"السنة الدراسية",cell:row=>row.school_year},{title:"عدد الطلاب",cell:row=>linkedStudents(String(row.id)).length.toLocaleString("ar")},{title:"الحالة",cell:row=><Badge tone={row.active?"green":"gray"}>{row.active?"نشط":"موقوف"}</Badge>},{title:"الإجراءات",cell:row=><div className="toolbar"><button type="button" className="btn btn-soft" onClick={()=>setSelected(row)}>عرض الطلاب</button>{canManage&&<><button type="button" className="btn-icon" title="تعديل الصف" onClick={()=>start(row)}><Pencil size={15}/></button><button type="button" className="btn-icon" title="إيقاف أو تفعيل" onClick={()=>void toggleActive(row)}>{row.active?<X size={16}/>:<Check size={16}/>}</button><button type="button" className="btn-icon class-delete" title="حذف الصف" disabled={busy} onClick={()=>void remove(row)}><Trash2 size={15}/></button></>}</div>}]} empty="لا توجد صفوف مطابقة."/>:<div className="class-card-grid">{classRows.map(row=>{const roster=linkedStudents(String(row.id));return <article className="card class-card" key={row.id}>
      <button type="button" className="class-card-main" onClick={()=>setSelected(row)} aria-label={`عرض طلاب ${row.name} ${row.section}`}>
        <span className="section-kicker">المرحلة {row.grade} · {row.shift}</span><strong>{row.name}</strong><span>الشعبة {row.section} · {row.school_year}</span>{row.notes&&<span className="stat-foot">{row.notes}</span>}<span className="badge badge-blue">{roster.length.toLocaleString("ar")} طالب</span>
      </button>
      <div className="class-card-actions"><Badge tone={row.active?"green":"gray"}>{row.active?"نشط":"موقوف"}</Badge>{canManage&&<><button type="button" className="btn-icon" title="تعديل الصف" aria-label={`تعديل ${row.name}`} onClick={()=>start(row)}><Pencil size={15}/></button><button type="button" className="btn-icon" title="إيقاف أو تفعيل" aria-label={row.active?"إيقاف الصف":"تفعيل الصف"} onClick={()=>void toggleActive(row)}>{row.active?<X size={16}/>:<Check size={16}/>}</button><button type="button" className="btn-icon class-delete" title="حذف الصف" aria-label={`حذف ${row.name}`} disabled={busy} onClick={()=>void remove(row)}><Trash2 size={15}/></button></>}</div>
    </article>})}</div>):<Empty title="لا توجد صفوف مطابقة لهذه الفلاتر." detail="يمكنك تغيير الفترة أو البحث، أو إضافة صف إذا كانت لديك الصلاحية."/>}
    {open&&<Modal title={editing?"تعديل الصف أو الشعبة":"إضافة صف"} onClose={()=>setOpen(false)} footer={<><button form="class-form" className="btn btn-primary" type="submit" disabled={busy}>{busy?"جارٍ الحفظ…":"حفظ الصف"}</button><button type="button" className="btn btn-soft" onClick={()=>setOpen(false)}>إلغاء</button></>}><form id="class-form" onSubmit={save} className="form-grid">
      <Field label="اسم الصف"><TextInput required value={form.name} onChange={event=>setForm({...form,name:event.target.value})} placeholder="الصف الأول / بستان KG1"/></Field>
      <Field label="المرحلة الدراسية"><TextInput required type="number" min="0" max="12" value={form.grade} onChange={event=>setForm({...form,grade:event.target.value})}/></Field>
      <Field label="الشعبة"><TextInput required value={form.section} onChange={event=>setForm({...form,section:event.target.value})}/></Field>
      <Field label="الفترة"><SelectInput value={form.shift} onChange={value=>setForm({...form,shift:value as SchoolShift})} options={SCHOOL_SHIFTS.map(value=>({value,label:value}))}/></Field>
      <Field label="السنة الدراسية"><TextInput required value={form.school_year} onChange={event=>setForm({...form,school_year:event.target.value})}/></Field>
      <Field label="الحالة"><SelectInput value={form.active?"true":"false"} onChange={value=>setForm({...form,active:value==="true"})} options={[{value:"true",label:"نشط"},{value:"false",label:"موقوف / مؤرشف"}]}/></Field><Field label="ملاحظات اختيارية" full><textarea className="input" value={form.notes} onChange={event=>setForm({...form,notes:event.target.value})}/></Field>
    </form><div className="notice-box" style={{marginTop:12}}>يُحفظ الصف بمعرّفه الحالي؛ تعديل الاسم أو الشعبة لا ينشئ سجلًا جديدًا. يمنع التكرار قيد قاعدة البيانات للمرحلة والشعبة والفترة والسنة.</div></Modal>}
    {selected&&<Modal title={`${selected.name} · الشعبة ${selected.section}`} onClose={()=>setSelected(null)}><div className="toolbar" style={{marginBottom:12}}><Badge tone="blue">{selected.shift}</Badge><Badge>{linkedStudents(String(selected.id)).length.toLocaleString("ar")} طالب</Badge><span>{selected.school_year}</span></div>{students.loading?<Loading text="جارٍ تحميل طلاب الصف…"/>:<Table rows={linkedStudents(String(selected.id)).sort((a,b)=>String(a.full_name).localeCompare(String(b.full_name),"ar"))} columns={[{title:"اسم الطالب/ة",cell:row=><b>{row.full_name}</b>},{title:"رقم الهوية",cell:row=>row.national_id||"—"},{title:"الصف والشعبة",cell:()=>`${selected.name} · ${selected.section}`},{title:"الفترة",cell:()=>selected.shift},{title:"الحالة",cell:row=><Badge tone={row.status==="enrolled"?"green":"gray"}>{row.status==="enrolled"?"مسجل":row.status==="withdrawn"?"منسحب":"متخرج"}</Badge>},{title:"جوال ولي الأمر",cell:row=>row.guardian_phone||"—"}]} empty="لا يوجد طلاب مسجلون في هذا الصف."/>}</Modal>}
  </PageGate>;
}

function AdmissionsPage() {
  const auth = useSchoolAuth();
  const period = useSchoolPeriod();
  const data = usePageData("admission_applications");
  const classes = useRows("school_classes", "grade");
  const years = useRows("fin_years", "year");
  const [schoolYear, setSchoolYear] = useSchoolYearChoice(years.rows);
  const schoolTerm = useCurrentSchoolTerm(schoolYear);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [nid, setNid] = useState("");
  const [phone, setPhone] = useState("");
  const [classId, setClassId] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!schoolYear || !isCurrentSchoolTerm(schoolTerm.term)) return notify("اختر السنة والفصل الدراسي.");
    setBusy(true);
    try {
      const payload = {
        full_name: name.trim(), national_id: nid.trim(), guardian_phone: phone,
        desired_class_id: classId || null, notes,
      };
      const termValue = `${schoolYear} · ${schoolTerm.term}`;
      let result = await auth.client!.from("admission_applications").insert({ ...payload, term: termValue });
      let termSaved = true;
      if (result.error && isMissingAdmissionTermColumn(result.error)) {
        // Older deployments can still accept the application until migration 004 is applied.
        result = await auth.client!.from("admission_applications").insert(payload);
        termSaved = false;
      }
      if (result.error) throw result.error;
      notify(termSaved
        ? "تم تسجيل طلب القبول."
        : "تم تسجيل طلب القبول، لكن لم يُحفظ الفصل الدراسي. نفّذ ترحيل 004 لحفظه.");
      setOpen(false);
      setName(""); setNid(""); setPhone(""); setNotes("");
      await data.reload();
    } catch (error) {
      notify(error instanceof Error ? error.message : "تعذّر تسجيل الطلب.");
    } finally {
      setBusy(false);
    }
  }

  async function decide(row: Row, accept: boolean) {
    if (!window.confirm(accept ? `اعتماد قبول ${row.full_name} وإنشاء ملف طالب؟` : `رفض طلب ${row.full_name}؟`)) return;
    try {
      if (accept) {
        const result = await auth.client!.rpc("accept_admission", { p_id: row.id });
        if (result.error) throw result.error;
      } else {
        const result = await auth.client!.from("admission_applications")
          .update({ status: "rejected", decided_by: auth.user?.id, decided_at: new Date().toISOString() }).eq("id", row.id);
        if (result.error) throw result.error;
      }
      notify(accept ? "تم قبول الطلب وربطه بملف الطالب." : "تم رفض الطلب.");
      await data.reload();
    } catch (error) {
      notify(error instanceof Error ? error.message : "تعذّر تنفيذ القرار.");
    }
  }

  const periodClassIds = new Set(classes.rows.filter(row=>!period.shift||row.shift===period.shift).map(row=>String(row.id)));
  const rows = data.rows.filter(row=>!period.shift||(row.desired_class_id&&periodClassIds.has(String(row.desired_class_id))));
  return <PageGate permission="admissions">
    <PageHeader title="طلبات القبول" subtitle={`مراجعة الطلبات المرتبطة بصفوف ${period.shift??"كل الفترات"}، ثم إنشاء ملف الطالب وربطه عند القبول.`}
      actions={<button className="btn btn-primary" onClick={() => setOpen(true)}><Plus size={17}/>تسجيل طلب قبول</button>}/>
    <div className="stat-grid" style={{ gridTemplateColumns: "repeat(3,minmax(0,1fr))" }}>
      <Stat label="كل الطلبات" value={rows.length}/>
      <Stat label="قيد المراجعة" value={rows.filter(row => row.status === "pending").length}/>
      <Stat label="المقبولة" value={rows.filter(row => row.status === "accepted").length}/>
    </div>
    <ErrorPanel error={data.error}/>
    {data.loading ? <Loading/> : <Table rows={rows} columns={[
      { title: "الطالب", cell: row => <b>{row.full_name}</b> },
      { title: "رقم الهوية", cell: row => row.national_id },
      { title: "جوال ولي الأمر", cell: row => row.guardian_phone || "—" },
      { title: "الصف المطلوب", cell: row => classes.rows.find(item => item.id === row.desired_class_id)?.name || "—" },
      { title: "الفصل الدراسي", cell: row => row.term || "—" },
      { title: "تاريخ الطلب", cell: row => row.application_date },
      { title: "الحالة", cell: row => <Badge tone={row.status === "accepted" ? "green" : row.status === "rejected" ? "red" : "yellow"}>{row.status === "accepted" ? "مقبول" : row.status === "rejected" ? "مرفوض" : "قيد المراجعة"}</Badge> },
      { title: "الإجراء", cell: row => row.status === "pending" ? <div className="toolbar"><button className="btn btn-gold" onClick={() => void decide(row, true)}>قبول</button><button className="btn btn-danger" onClick={() => void decide(row, false)}>رفض</button></div> : row.student_id ? <Badge tone="blue">مرتبط بملف طالب</Badge> : "—" },
    ]} empty="لا توجد طلبات قبول."/>}
    {open && <Modal title="تسجيل طلب قبول" onClose={() => setOpen(false)} footer={<>
      <button form="admission-form" type="submit" className="btn btn-primary" disabled={busy}>{busy ? "جارٍ الحفظ…" : "تسجيل الطلب"}</button>
      <button className="btn btn-soft" onClick={() => setOpen(false)}>إلغاء</button>
    </>}>
      <form id="admission-form" onSubmit={create} className="form-grid">
        <Field label="اسم الطالب"><TextInput required value={name} onChange={event => setName(event.target.value)}/></Field>
        <Field label="رقم الهوية"><TextInput required value={nid} onChange={event => setNid(event.target.value)}/></Field>
        <Field label="جوال ولي الأمر"><TextInput value={phone} onChange={event => setPhone(event.target.value)}/></Field>
        <Field label="الصف المطلوب"><SelectInput value={classId} onChange={setClassId} options={classes.rows.filter(row=>!period.shift||row.shift===period.shift).map(row => ({ value: row.id, label: `${row.name} · ${row.section} · ${row.shift}` }))}/></Field>
        <Field label="السنة الدراسية"><SelectInput value={schoolYear} onChange={setSchoolYear} options={schoolYearOptions(years.rows, schoolYear)}/></Field>
        <Field label="الفصل الدراسي"><SelectInput value={schoolTerm.term} onChange={schoolTerm.setTerm} options={SCHOOL_TERM_OPTIONS}/></Field>
        {schoolTerm.status === "missing" && <div className="field-full"><div className="notice-box">سيُستخدم الفصل الأول افتراضيًا حتى تنفيذ ترحيل 004. قد يُحفظ الطلب دون الفصل في هذه الأثناء.</div></div>}
        <Field label="ملاحظات" full><textarea className="input" value={notes} onChange={event => setNotes(event.target.value)}/></Field>
      </form>
    </Modal>}
  </PageGate>;
}

function AttendancePage(){const auth=useSchoolAuth();const period=useSchoolPeriod();const students=useRows("students");const classes=useRows("school_classes","grade");const records=useRows("attendance_records");const [date,setDate]=useState(today());const [classId,setClassId]=useState("");const [statuses,setStatuses]=useState<Record<string,string>>({});const [reportStudentId,setReportStudentId]=useState("");const [busy,setBusy]=useState(false);const periodClassIds=new Set(classes.rows.filter(c=>!period.shift||c.shift===period.shift).map(c=>String(c.id)));const periodStudents=students.rows.filter(s=>!period.shift||(s.class_id&&periodClassIds.has(String(s.class_id))));const classStudents=periodStudents.filter(s=>s.status==="enrolled"&&(!classId||s.class_id===classId));const reportRows=records.rows.filter(r=>r.student_id===reportStudentId).sort((a,b)=>String(b.attendance_date).localeCompare(String(a.attendance_date))).slice(0,100);
useEffect(()=>{const next:Record<string,string>={};records.rows.filter(r=>r.attendance_date===date).forEach(r=>{next[r.student_id]=r.status;next[`note:${r.student_id}`]=r.notes||""});setStatuses(next)},[date,records.rows]);
async function save(){if(!classStudents.length)return notify("لا يوجد طلاب في الصف المحدد.");setBusy(true);try{const rows=classStudents.map(s=>({student_id:s.id,attendance_date:date,status:statuses[s.id]||"present",notes:statuses[`note:${s.id}`]||"",recorded_by:auth.user?.id}));const result=await auth.client!.from("attendance_records").upsert(rows,{onConflict:"student_id,attendance_date"});if(result.error)throw result.error;notify(`تم حفظ حضور ${rows.length} طالبًا.`);await records.reload()}catch(e){notify(e instanceof Error?e.message:"تعذّر حفظ سجل الحضور.")}finally{setBusy(false)}}
return <PageGate permission="attendance"><PageHeader title="الحضور والغياب" subtitle={`سجّل حضور الطلاب يوميًا حسب الصف؛ الفترة الحالية: ${period.shift??"كل الفترات"}.`} actions={<button className="btn btn-primary" onClick={()=>void save()} disabled={busy}><Check size={17}/>{busy?"جارٍ الحفظ…":"حفظ سجل اليوم"}</button>}/><div className="card panel" style={{marginBottom:14}}><div className="toolbar"><Field label="التاريخ"><TextInput type="date" value={date} onChange={e=>setDate(e.target.value)}/></Field><Field label="الصف والشعبة"><SelectInput value={classId} onChange={setClassId} options={classes.rows.filter(c=>c.active&&(!period.shift||c.shift===period.shift)).map(c=>({value:c.id,label:`${c.name} · ${c.section} · ${c.shift}`}))} placeholder="كل الصفوف"/></Field><button className="btn btn-soft" onClick={()=>setStatuses(Object.fromEntries(classStudents.map(s=>[s.id,"present"]))) }>تحضير الجميع</button><Badge>{classStudents.length} طالب</Badge></div></div><ErrorPanel error={students.error||records.error}/>{students.loading?<Loading/>:<Table rows={classStudents} columns={[{title:"الطالب",cell:r=><b>{r.full_name}</b>},{title:"رقم الهوية",cell:r=>r.national_id},{title:"حالة الحضور",cell:r=><SelectInput value={statuses[r.id]??"present"} onChange={value=>setStatuses(current=>({...current,[r.id]:value}))} options={[{value:"present",label:"حاضر"},{value:"absent",label:"غائب"},{value:"late",label:"متأخر"},{value:"excused",label:"بعذر"}]}/>},{title:"ملاحظة",cell:r=><TextInput aria-label={`ملاحظة ${r.full_name}`} value={statuses[`note:${r.id}`]??""} onChange={e=>setStatuses(current=>({...current,[`note:${r.id}`]:e.target.value}))}/>}]} empty="لا يوجد طلاب في الصف المحدد."/>}<section className="card panel" style={{marginTop:16}}><div className="toolbar"><Field label="تقرير حضور الطالب"><SelectInput value={reportStudentId} onChange={setReportStudentId} options={periodStudents.map(s=>({value:s.id,label:`${s.full_name} · ${s.national_id}`}))} placeholder="اختر طالبًا لعرض سجله"/></Field>{reportStudentId&&<PrintButton label="طباعة التقرير"/>}</div>{reportStudentId&&<Table rows={reportRows} columns={[{title:"التاريخ",cell:r=>r.attendance_date},{title:"الطالب",cell:r=>students.rows.find(s=>s.id===r.student_id)?.full_name||"—"},{title:"الحالة",cell:r=>({present:"حاضر",absent:"غائب",late:"متأخر",excused:"بعذر"}[String(r.status)]||String(r.status))},{title:"العذر/الملاحظة",cell:r=>r.notes||"—"}]} empty="لا توجد سجلات حضور لهذا الطالب."/>}</section><div className="notice-box" style={{marginTop:14}}>تُحفظ العلامة مرة لكل طالب في اليوم المختار؛ إعادة الحفظ تعدّل السجل نفسه بدل إنشاء تكرار.</div></PageGate>}

function BehaviorPage(){const auth=useSchoolAuth();const period=useSchoolPeriod();const students=useRows("students");const classes=useRows("school_classes","grade");const data=usePageData("behavior_records");const periodClassIds=new Set(classes.rows.filter(c=>!period.shift||c.shift===period.shift).map(c=>String(c.id)));const periodStudents=students.rows.filter(s=>!period.shift||(s.class_id&&periodClassIds.has(String(s.class_id))));const periodStudentIds=new Set(periodStudents.map(s=>String(s.id)));const visibleRows=data.rows.filter(r=>!period.shift||periodStudentIds.has(String(r.student_id)));const [studentId,setStudentId]=useState("");const [kind,setKind]=useState("commendation");const [detail,setDetail]=useState("");const [date,setDate]=useState(today());const [notes,setNotes]=useState("");const [busy,setBusy]=useState(false);async function save(e:FormEvent){e.preventDefault();if(!studentId)return notify("اختر الطالب.");setBusy(true);const result=await auth.client!.from("behavior_records").insert({student_id:studentId,kind,detail:detail.trim(),recorded_at:date,notes,recorded_by:auth.user?.id});setBusy(false);if(result.error)notify(result.error.message);else{notify("تم حفظ الملاحظة السلوكية.");setDetail("");setNotes("");await data.reload()}}
return <PageGate permission="attendance"><PageHeader title="الملاحظات السلوكية" subtitle={`سجل مربوط بطلاب ${period.shift??"كل الفترات"}.`}/><div className="card panel" style={{marginBottom:15}}><form className="form-grid" onSubmit={save}><Field label="الطالب"><SelectInput value={studentId} onChange={setStudentId} options={periodStudents.map(s=>({value:s.id,label:`${s.full_name} · ${s.national_id}`}))}/></Field><Field label="النوع"><SelectInput value={kind} onChange={setKind} options={[{value:"commendation",label:"إشادة"},{value:"incident",label:"مخالفة / متابعة"}]}/></Field><Field label="التاريخ"><TextInput type="date" value={date} onChange={e=>setDate(e.target.value)}/></Field><Field label="الملاحظة" full><TextInput required value={detail} onChange={e=>setDetail(e.target.value)}/></Field><Field label="ملاحظات إضافية" full><textarea className="input" value={notes} onChange={e=>setNotes(e.target.value)}/></Field><div className="field-full"><button className="btn btn-primary" type="submit" disabled={busy}><Plus size={16}/>إضافة الملاحظة</button></div></form></div><ErrorPanel error={data.error}/>{data.loading?<Loading/>:<Table rows={visibleRows} columns={[{title:"التاريخ",cell:r=>r.recorded_at},{title:"الطالب",cell:r=>students.rows.find(s=>s.id===r.student_id)?.full_name||"—"},{title:"النوع",cell:r=><Badge tone={r.kind==="commendation"?"green":"yellow"}>{r.kind==="commendation"?"إشادة":"مخالفة"}</Badge>},{title:"الملاحظة",cell:r=>r.detail},{title:"ملاحظات",cell:r=>r.notes||"—"}]} empty="لا توجد ملاحظات مسجلة."/>}</PageGate>}

function AcademicsPage() {
  const auth = useSchoolAuth();
  const schoolPeriod = useSchoolPeriod();
  const students = useRows("students");
  const employees = useRows("employee_directory");
  const classes = useRows("school_classes", "grade");
  const years = useRows("fin_years", "year");
  const subjects = usePageData("school_subjects");
  const grades = usePageData("student_grades");
  const timetable = usePageData("class_timetable");
  const periodClassIds = new Set(classes.rows.filter(row=>!schoolPeriod.shift||row.shift===schoolPeriod.shift).map(row=>String(row.id)));
  const periodClasses = classes.rows.filter(row=>!schoolPeriod.shift||row.shift===schoolPeriod.shift);
  const periodStudents = students.rows.filter(row=>!schoolPeriod.shift||(row.class_id&&periodClassIds.has(String(row.class_id))));
  const periodStudentIds = new Set(periodStudents.map(row=>String(row.id)));
  const periodGrades = grades.rows.filter(row=>!schoolPeriod.shift||periodStudentIds.has(String(row.student_id)));
  const periodTimetable = timetable.rows.filter(row=>!schoolPeriod.shift||periodClassIds.has(String(row.class_id)));
  const [schoolYear, setSchoolYear] = useSchoolYearChoice(years.rows);
  const schoolTerm = useCurrentSchoolTerm(schoolYear);
  const [tab, setTab] = useState("subjects");
  const [subject, setSubject] = useState("");
  const [studentId, setStudentId] = useState("");
  const [subjectId, setSubjectId] = useState("");
  const [score, setScore] = useState("");
  const [maxScore, setMaxScore] = useState("100");
  const [classId, setClassId] = useState("");
  const [teacherId, setTeacherId] = useState("");
  const [weekday, setWeekday] = useState("0");
  const [period, setPeriod] = useState("1");
  const [busy, setBusy] = useState(false);

  async function addSubject(event: FormEvent) {
    event.preventDefault();
    const result = await auth.client!.from("school_subjects").insert({ name: subject.trim() });
    if (result.error) notify(result.error.message);
    else { setSubject(""); notify("تمت إضافة المادة."); await subjects.reload(); }
  }
  async function addGrade(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    const termValue = `${schoolYear} · ${schoolTerm.term}`;
    const result = await auth.client!.from("student_grades").upsert({
      student_id: studentId, subject_id: subjectId, term: termValue,
      score: Number(score), max_score: Number(maxScore), recorded_by: auth.user?.id,
      updated_at: new Date().toISOString(),
    }, { onConflict: "student_id,subject_id,term" });
    setBusy(false);
    if (result.error) notify(result.error.message);
    else { notify("تم حفظ الدرجة."); setScore(""); await grades.reload(); }
  }
  async function addSlot(event: FormEvent) {
    event.preventDefault();
    const result = await auth.client!.from("class_timetable").insert({
      class_id: classId, subject_id: subjectId, employee_id: teacherId || null,
      weekday: Number(weekday), period: Number(period), school_year: schoolYear,
    });
    if (result.error) notify(result.error.message);
    else { notify("تمت إضافة الحصة إلى الجدول."); await timetable.reload(); }
  }

  return <PageGate permission="academics">
    <PageHeader title="المواد والدرجات والجداول" subtitle={`سجلات تعليمية مرتبطة بصفوف وطلاب ${schoolPeriod.shift??"كل الفترات"}.`}/>
    <div className="toolbar" style={{ marginBottom: 15 }}>
      {[ ["subjects", "المواد والمدرسون"], ["grades", "رصد الدرجات"], ["timetable", "الجدول الدراسي"] ].map(([id, label]) =>
        <button key={id} className={`btn ${tab === id ? "btn-primary" : "btn-soft"}`} onClick={() => setTab(id)}>{label}</button>)}
    </div>
    {tab === "subjects" && <>
      <div className="card panel" style={{ marginBottom: 14 }}><form className="toolbar" onSubmit={addSubject}>
        <Field label="اسم المادة"><TextInput required value={subject} onChange={event => setSubject(event.target.value)} placeholder="اللغة العربية"/></Field>
        <button className="btn btn-primary" type="submit"><Plus size={16}/>إضافة مادة</button>
      </form></div>
      <ErrorPanel error={subjects.error}/>
      <Table rows={subjects.rows} columns={[
        { title: "المادة", cell: row => <b>{row.name}</b> },
        { title: "الحالة", cell: row => <Badge tone={row.active ? "green" : "gray"}>{row.active ? "نشطة" : "موقوفة"}</Badge> },
        { title: "الإجراء", cell: row => <button className="btn btn-soft" onClick={async () => { const result = await auth.client!.from("school_subjects").update({ active: !row.active }).eq("id", row.id); if (result.error) notify(result.error.message); else await subjects.reload(); }}>{row.active ? "إيقاف" : "تفعيل"}</button> },
      ]} empty="أضف المواد والمدرسين لاستخدامها في الدرجات والجداول."/>
    </>}
    {tab === "grades" && <>
      <div className="card panel" style={{ marginBottom: 14 }}><form className="form-grid" onSubmit={addGrade}>
        <Field label="الطالب"><SelectInput value={studentId} onChange={setStudentId} options={periodStudents.map(row => ({ value: row.id, label: row.full_name }))}/></Field>
        <Field label="المادة"><SelectInput value={subjectId} onChange={setSubjectId} options={subjects.rows.filter(row => row.active).map(row => ({ value: row.id, label: row.name }))}/></Field>
        <Field label="السنة الدراسية"><SelectInput value={schoolYear} onChange={setSchoolYear} options={schoolYearOptions(years.rows, schoolYear)}/></Field>
        <Field label="الفصل الدراسي"><SelectInput value={schoolTerm.term} onChange={schoolTerm.setTerm} options={SCHOOL_TERM_OPTIONS}/></Field>
        <Field label="الدرجة"><TextInput required type="number" min="0" step="0.01" value={score} onChange={event => setScore(event.target.value)}/></Field>
        <Field label="من"><TextInput required type="number" min="1" step="0.01" value={maxScore} onChange={event => setMaxScore(event.target.value)}/></Field>
        <div className="field-full"><button className="btn btn-primary" type="submit" disabled={busy}><Check size={16}/>حفظ الدرجة</button></div>
      </form></div>
      {schoolTerm.status === "missing" && <div className="notice-box">لم يُنفذ ترحيل 004؛ الفصل الأول هو القيمة الافتراضية حتى إعداد الفصل في صفحة الإعدادات.</div>}
      <ErrorPanel error={grades.error}/>
      <Table rows={periodGrades} columns={[
        { title: "الطالب", cell: row => students.rows.find(item => item.id === row.student_id)?.full_name || "—" },
        { title: "المادة", cell: row => subjects.rows.find(item => item.id === row.subject_id)?.name || "—" },
        { title: "الفصل", cell: row => row.term },
        { title: "الدرجة", cell: row => <b>{row.score} / {row.max_score}</b> },
      ]} empty="لا توجد درجات مسجلة."/>
    </>}
    {tab === "timetable" && <>
      <div className="card panel" style={{ marginBottom: 14 }}><form className="form-grid" onSubmit={addSlot}>
        <Field label="الصف"><SelectInput value={classId} onChange={setClassId} options={periodClasses.map(row => ({ value: row.id, label: `${row.name} · ${row.section} · ${row.shift}` }))}/></Field>
        <Field label="المادة"><SelectInput value={subjectId} onChange={setSubjectId} options={subjects.rows.map(row => ({ value: row.id, label: row.name }))}/></Field>
        <Field label="المعلم"><SelectInput value={teacherId} onChange={setTeacherId} options={employees.rows.filter(row => row.active).map(row => ({ value: row.id, label: row.full_name }))} placeholder="اختر المعلم إن عُيّن"/></Field>
        <Field label="اليوم"><SelectInput value={weekday} onChange={setWeekday} options={WEEKDAYS.map((name, index) => ({ value: String(index), label: name }))}/></Field>
        <Field label="الحصة"><TextInput type="number" min="1" max="12" value={period} onChange={event => setPeriod(event.target.value)}/></Field>
        <Field label="السنة الدراسية"><SelectInput value={schoolYear} onChange={setSchoolYear} options={schoolYearOptions(years.rows, schoolYear)}/></Field>
        <div className="field-full"><button className="btn btn-primary" type="submit"><Plus size={16}/>إضافة حصة</button></div>
      </form></div>
      <ErrorPanel error={timetable.error}/>
      <Table rows={periodTimetable} columns={[
        { title: "الصف", cell: row => classes.rows.find(item => item.id === row.class_id)?.name || "—" },
        { title: "اليوم", cell: row => WEEKDAYS[row.weekday] || "—" },
        { title: "الحصة", cell: row => row.period },
        { title: "المادة", cell: row => subjects.rows.find(item => item.id === row.subject_id)?.name || "—" },
        { title: "المعلم", cell: row => employees.rows.find(item => item.id === row.employee_id)?.full_name || "—" },
        { title: "السنة", cell: row => row.school_year },
      ]} empty="لا توجد حصص في الجدول."/>
    </>}
  </PageGate>;
}

function FinancePage(){const auth=useSchoolAuth();const [,setLocation]=useLocation();const period=useSchoolPeriod();const canManage=auth.can("fin_students");const data=usePageData("fin_students");const students=usePageData("students",auth.can("students")||auth.can("fin_students"));const paymentEvents=usePageData("student_fin_payments",auth.can("fin_students"));const classes=useRows("school_classes","grade",auth.can("classes")||auth.can("students"));const years=useRows("fin_years","year");const [year,setYear]=useState(()=>sessionStorage.getItem("finance.year")||currentYear());const [month,setMonth]=useState(()=>Number(sessionStorage.getItem("finance.month"))||0);useEffect(()=>{sessionStorage.removeItem("finance.year");sessionStorage.removeItem("finance.month")},[]);const [query,setQuery]=useState("");const linkedStudentId=new URLSearchParams(window.location.search).get("studentId");const [addOpen,setAddOpen]=useState(false);const [editingFinance,setEditingFinance]=useState<Row|null>(null);const [payment,setPayment]=useState<Row|null>(null);const [editingPayment,setEditingPayment]=useState<Row|null>(null);const [paymentRequestKey,setPaymentRequestKey]=useState(()=>crypto.randomUUID());const [preview,setPreview]=useState<PreviewRow[]|null>(null);const [importing,setImporting]=useState(false);const [fileName,setFileName]=useState("");const [busy,setBusy]=useState(false);const [form,setForm]=useState({name:"",nid:"",phone:"",due:String(STANDARD_STUDENT_FEE),paid:"0",exm:"",exa:"0",note:""});const [pay,setPay]=useState({amount:"",date:today(),method:"",receipt:"",notes:""});
useEffect(()=>{if(years.rows.length&&!years.rows.some(r=>r.year===year))setYear(years.rows[0].year)},[years.rows,year]);
const periodClassIds=new Set(classes.rows.filter(c=>!period.shift||c.shift===period.shift).map(c=>String(c.id)));const periodStudentIds=new Set(students.rows.filter(s=>s.class_id&&periodClassIds.has(String(s.class_id))).map(s=>String(s.id)));const unassignedFinancialCount=period.shift?data.rows.filter(r=>r.year===year&&!r.voided&&(!r.student_id||!periodStudentIds.has(String(r.student_id)))).length:0;const yearRows=data.rows.filter(r=>(linkedStudentId||r.year===year)&&!r.voided&&(linkedStudentId||!period.shift||(r.student_id&&periodStudentIds.has(String(r.student_id)))));const selected=yearRows.filter(r=>month===0||Number(r.month)===month);const visible=selected.filter(r=>(!linkedStudentId||String(r.student_id)===linkedStudentId)&&`${r.name} ${r.nid} ${r.phone}`.includes(query.trim()));
const monthTotals=(m:number)=>{const list=yearRows.filter(r=>Number(r.month)===m);const sums=list.reduce((out,r)=>{const v=studentBalance({due:Number(r.due),paid:Number(r.paid),exm:r.exm,exa:Number(r.exa)});out.due+=v.dueAfterExemption;out.paid+=v.paid;out.remaining+=v.remaining;if(r.exm)out.exempt++;if(v.status==="مسدد بالكامل")out.full++;else if(v.status==="مسدد جزئيًا")out.part++;else if(v.status==="غير مسدد")out.none++;return out},{count:list.length,due:0,paid:0,remaining:0,exempt:0,full:0,part:0,none:0});return sums};
const totals=selected.reduce((out,r)=>{const b=studentBalance({due:Number(r.due),paid:Number(r.paid),exm:r.exm,exa:Number(r.exa)});out.due+=b.dueAfterExemption;out.paid+=b.paid;out.remaining+=b.remaining;if(r.exm)out.exempt++;if(b.status==="مسدد بالكامل")out.full++;else if(b.status==="مسدد جزئيًا")out.part++;else if(b.status==="غير مسدد")out.none++;return out},{count:selected.length,due:0,paid:0,remaining:0,exempt:0,full:0,part:0,none:0});
async function addRecord(e:FormEvent){e.preventDefault();if(!editingFinance&&!isConcreteMonth(month))return notify("اختر شهرًا محددًا قبل إضافة السجل المالي.");const due=editingFinance?Number(form.due):STANDARD_STUDENT_FEE,paid=Number(form.paid||0),apiExm=form.exm.startsWith("part")?"part":form.exm,exa=editingFinance?Number(form.exa||0):(form.exm==="part25"?PARTIAL_25_STUDENT_EXEMPTION:form.exm==="part50"?PARTIAL_50_STUDENT_EXEMPTION:0);if(!Number.isFinite(due)||!Number.isFinite(paid)||!Number.isFinite(exa)||due<0||paid<0||exa<0||(apiExm==="part"&&(exa<=0||exa>=due))||(apiExm==="full"&&paid>0)||(apiExm!=="full"&&paid>due-exa))return notify("تحقق من المبالغ والإعفاء؛ لا يتجاوز المدفوع المستحق بعد الإعفاء.");setBusy(true);try{const result=editingFinance?await auth.client!.rpc("update_fin_student",{p_fin_student_id:editingFinance.id,p_due:due,p_exm:apiExm,p_exa:apiExm==="part"?exa:0,p_note:form.note}):await auth.client!.rpc("import_finance_students",{p_year:year,p_month:month,p_records:[{name:form.name.trim(),nid:form.nid.trim(),phone:form.phone,due,paid,exm:apiExm,exa:apiExm==="part"?exa:0,note:form.note}]});if(result.error)throw result.error;notify(editingFinance?"تم تعديل المستحق والإعفاء دون المساس بالدفعات أو هوية الطالب.":"تم حفظ السجل وربطه بملف الطالب.");setAddOpen(false);setEditingFinance(null);setForm({name:"",nid:"",phone:"",due:String(STANDARD_STUDENT_FEE),paid:"0",exm:"",exa:"0",note:""});await data.reload();await years.reload()}catch(err){notify(err instanceof Error?err.message:typeof err==="object"&&err!==null&&"message" in err?String(err.message):"تعذّر حفظ السجل المالي.")}finally{setBusy(false)}}
function editFinance(row:Row){setEditingFinance(row);setForm({name:row.name,nid:row.nid,phone:row.phone||"",due:String(row.due),paid:String(row.paid),exm:row.exm==="part"?`part${row.exa}`:row.exm||"",exa:String(row.exa||0),note:row.note||""});setAddOpen(true)}
async function selectFile(file?:File){if(!file)return;if(!isConcreteMonth(month)){notify("اختر شهرًا محددًا قبل استيراد ملف المالية.");return;}setFileName(file.name);setImporting(true);try{const rows=await parseFinanceWorkbook(file);const dup=new Set(yearRows.filter(r=>r.year===year&&Number(r.month)===(month)).map(r=>String(r.nid).trim()));const seen=new Set<string>();setPreview(rows.map(row=>{if(!row.data)return row;const nid=String(row.data.nid).trim();if(!students.rows.some(student=>String(student.national_id).trim()===nid))return {...row,data:null,error:"رقم الهوية لا يطابق طالبًا مسجلًا؛ لم يُنشأ ملف جديد."};if(dup.has(nid)||seen.has(nid))return {...row,data:null,error:"رقم الهوية مكرر في الكشف أو مسجل مسبقًا لهذا الشهر."};seen.add(nid);return row;}));}catch(e){notify(e instanceof Error?e.message:"تعذّرت قراءة الملف.");setPreview(null)}finally{setImporting(false)}}
const valid=preview?.filter(row=>row.data&&students.rows.some(student=>String(student.national_id).trim()===String(row.data!.nid).trim()))??[];
async function importValid(){if(!preview||!valid.length)return;if(!isConcreteMonth(month)){notify("اختر شهرًا محددًا قبل اعتماد الاستيراد.");return;}setBusy(true);try{const result=await auth.client!.rpc("import_finance_students",{p_year:year,p_month:month,p_records:valid.map(({data:r})=>({name:r!.name,nid:r!.nid,phone:r!.phone,due:r!.due,paid:r!.paid,exm:r!.exm,exa:r!.exa,note:r!.note}))});if(result.error)throw result.error;notify(`تم اعتماد ${valid.length} سجلًا. السجلات الخاطئة لم تحفظ.`);setPreview(null);setFileName("");await data.reload();await years.reload()}catch(e){notify(e instanceof Error?e.message:"فشل الاستيراد؛ لم تحفظ الدفعة.")}finally{setBusy(false)}}
async function recordPayment(e:FormEvent){e.preventDefault();if(!payment)return;setBusy(true);try{const result=await auth.client!.rpc("record_student_fin_payment_safe",{p_fin_student_id:payment.id,p_amount:Number(pay.amount),p_date:pay.date,p_method:pay.method,p_receipt:"",p_notes:pay.notes,p_request_key:paymentRequestKey});if(result.error)throw result.error;notify("تم تسجيل الدفعة وتحديث الرصيد.");setPayment(null);setPaymentRequestKey(crypto.randomUUID());setPay({amount:"",date:today(),method:"",receipt:"",notes:""});await data.reload();await paymentEvents.reload()}catch(e){notify(e instanceof Error?e.message:typeof e==="object"&&e!==null&&"message" in e?String(e.message):"تعذّر تسجيل الدفعة.")}finally{setBusy(false)}}
async function updatePayment(e:FormEvent){e.preventDefault();if(!editingPayment)return;setBusy(true);try{const result=await auth.client!.rpc("update_student_fin_payment_safe",{p_payment_id:editingPayment.id,p_amount:Number(pay.amount),p_date:pay.date,p_method:pay.method,p_receipt:editingPayment.receipt_no||"",p_notes:pay.notes});if(result.error)throw result.error;notify("تم تعديل الدفعة وإعادة احتساب الرصيد.");setEditingPayment(null);setPay({amount:"",date:today(),method:"",receipt:"",notes:""});await data.reload();await paymentEvents.reload()}catch(e){notify(e instanceof Error?e.message:typeof e==="object"&&e!==null&&"message" in e?String(e.message):"تعذّر تعديل الدفعة.")}finally{setBusy(false)}}
async function voidRecord(row:Row){const reason=window.prompt("أدخل سبب إلغاء السجل المالي (مطلوب):");if(!reason?.trim())return;if(!window.confirm(`تأكيد إلغاء سجل ${row.name}؟ سيبقى السجل محفوظًا في التدقيق.`))return;const result=await auth.client!.rpc("void_fin_student",{p_fin_student_id:row.id,p_reason:reason.trim()});if(result.error)notify(result.error.message);else{notify("تم إلغاء السجل دون حذفه.");await data.reload()}}
const monthLabel=month?MONTHS.find(m=>m.id===month)?.name:"كل الأشهر";
return <PageGate permission={canManage?"fin_students":"reports"}><PageHeader title={linkedStudentId?"السجل المالي / الدفعات":"الإدارة المالية للطلاب"} subtitle={`${linkedStudentId?"السجل المالي المرتبط بمعرّف الطالب المحدد؛ تعرض جميع الدفعات الشهرية المرتبطة به.":month===0?"تعرض القائمة جميع الأشهر؛ اختر شهرًا محددًا قبل إضافة أو استيراد سجلات جديدة.":"كشف شهري مرتبط بملفات الطلاب؛ المقبوض والإعفاء والرصيد محسوبة منفصلة."} ${period.shift?`الفترة: ${period.shift}.`:""}`} actions={canManage&&<><button className="btn btn-primary" disabled={!isConcreteMonth(month)} onClick={()=>{setEditingFinance(null);const linked=linkedStudentId?students.rows.find(s=>String(s.id)===linkedStudentId):null;setForm(linked?{name:linked.full_name,nid:linked.national_id,phone:linked.guardian_phone||"",due:String(STANDARD_STUDENT_FEE),paid:"0",exm:"",exa:"0",note:""}:{name:"",nid:"",phone:"",due:String(STANDARD_STUDENT_FEE),paid:"0",exm:"",exa:"0",note:""});setAddOpen(true)}}><Plus size={17}/>إضافة سجل شهري</button>{linkedStudentId&&<button className="btn btn-soft" onClick={()=>setLocation("/students")}>العودة إلى الطلاب</button>}<button className="btn btn-soft" onClick={()=>void downloadFinanceTemplate()}><FileSpreadsheet size={16}/>قالب Excel</button><PrintButton label="طباعة الكشف"/></>}/>
<div className="card panel" style={{marginBottom:15}}><div className="month-toolbar"><Field label="السنة المالية"><SelectInput value={year} onChange={setYear} options={[...new Set([year,...years.rows.map(r=>r.year)])].map(value=>({value,label:value}))} placeholder={year}/></Field><Field label="الشهر المحدد"><SelectInput value={String(month)} onChange={value=>setMonth(Number(value))} options={[{value:"0",label:"كل الأشهر"},...MONTHS.map(m=>({value:String(m.id),label:m.name}))]}/></Field>{canManage&&<label className="btn btn-soft no-print" style={{marginTop:19}} onClick={e=>{if(!isConcreteMonth(month)){e.preventDefault();notify("اختر شهرًا محددًا قبل استيراد ملف المالية.")}}}><Upload size={15}/>استيراد Excel<input type="file" accept=".xlsx,.xlsm" hidden onChange={e=>{void selectFile(e.target.files?.[0]);e.currentTarget.value=""}}/></label>}<ExportButton label="تصدير الكشف" onClick={()=>void exportRows(`مالية-الطلاب-${year}-${month||"كل-الأشهر"}.xlsx`,"السجل المالي",["اسم الطالب","رقم الهوية","جوال ولي الأمر","الشهر","المستحق","المدفوع","المتبقي","الإعفاء","الحالة","ملاحظات"],visible.map(r=>{const b=studentBalance({due:+r.due,paid:+r.paid,exm:r.exm,exa:+r.exa});return[r.name,r.nid,r.phone,MONTHS.find(m=>m.id===+r.month)?.name,+r.due,b.paid,b.remaining,r.exm==="full"?"كامل":r.exm==="part"?"جزئي":"لا",b.status,r.note]}))}/><ExportButton label="تصدير المتأخرين للواتساب" onClick={()=>{if(!isConcreteMonth(month)){notify("اختر شهراً محدداً");return}void exportOverdueWhatsApp(year,month,selected).then(result=>notify(result.count?`تم تصدير ${result.count} طالبًا متأخرًا${result.invalid?`، منهم ${result.invalid} بدون رقم جوال صالح`:""}.`:"لا يوجد طلاب متأخرون في هذا الشهر")).catch(error=>notify(error instanceof Error?error.message:"تعذّر تصدير المتأخرين."))}}/></div></div>
{month===0&&<div className="month-grid" style={{marginBottom:16}}>{MONTHS.map(m=>{const t=monthTotals(m.id);return <button key={m.id} className="month-card" onClick={()=>setMonth(m.id)}><div className="month-card-name">{m.name}</div><div className="month-card-total">{t.count.toLocaleString("ar")} طالب · {formatMoney(t.paid)} مدفوع</div></button>})}</div>}
<div className="stat-grid"><Stat label="عدد الطلاب" value={totals.count.toLocaleString("ar")}/><Stat label="المستحق بعد الإعفاء" value={formatMoney(totals.due)}/><Stat label="المبلغ المدفوع" value={formatMoney(totals.paid)}/><Stat label="المتبقي" value={formatMoney(totals.remaining)}/><Stat label="المعفيون" value={totals.exempt.toLocaleString("ar")}/><Stat label="مسدد بالكامل" value={totals.full.toLocaleString("ar")}/><Stat label="مسدد جزئيًا" value={totals.part.toLocaleString("ar")}/><Stat label="دون سداد" value={totals.none.toLocaleString("ar")}/></div>
<div className="toolbar" style={{marginBottom:12}}><SearchInput value={query} onChange={setQuery}/><Badge tone="blue">{monthLabel} · {year}</Badge>{month>0&&<button className="btn btn-soft" onClick={()=>setMonth(0)}>عرض كل الأشهر</button>}</div><ErrorPanel error={data.error||students.error||classes.error||paymentEvents.error}/>{period.shift&&unassignedFinancialCount>0&&<div className="notice-box" style={{marginBottom:12}}>{unassignedFinancialCount.toLocaleString("ar")} سجل مالي غير مرتبط بطالب في الفترة المحددة؛ لم يُحذف ولم يُنسب تلقائيًا. اختر «كل الفترات» لعرض السجل التاريخي الكامل.</div>}{data.loading?<Loading/>:<Table rows={visible} empty={`لا توجد سجلات مالية في ${monthLabel} ${year}. يمكنك استيراد كشف أو إضافة سجل يدوي.`} columns={[{title:"الطالب",cell:r=><b>{r.name}</b>},{title:"رقم الهوية",cell:r=>r.nid},{title:"السنة",cell:r=>r.year},{title:"الشهر",cell:r=>MONTHS.find(m=>m.id===Number(r.month))?.name},{title:"المستحق",cell:r=>formatMoney(studentBalance({due:+r.due,paid:+r.paid,exm:r.exm,exa:+r.exa}).dueAfterExemption)},{title:"المدفوع / تفاصيل الدفعات",cell:r=><div>{formatMoney(r.paid)}{paymentEvents.rows.filter(p=>String(p.fin_student_id)===String(r.id)).sort((a,b)=>String(b.payment_date).localeCompare(String(a.payment_date))).map(p=><div key={p.id} className="stat-foot">{p.payment_date} · {formatMoney(p.amount)}{p.method?` · ${p.method}`:""}{p.notes?` · ${p.notes}`:""}{canManage&&<button className="btn-icon" title="تعديل الدفعة" onClick={()=>{setEditingPayment(p);setPay({amount:String(p.amount),date:String(p.payment_date),method:p.method||"",receipt:p.receipt_no||"",notes:p.notes||""})}}><Pencil size={13}/></button>}</div>)}</div>},{title:"المتبقي",cell:r=>formatMoney(studentBalance({due:+r.due,paid:+r.paid,exm:r.exm,exa:+r.exa}).remaining)},{title:"الحالة",cell:r=>{const b=studentBalance({due:+r.due,paid:+r.paid,exm:r.exm,exa:+r.exa});return <Badge tone={b.status==="مسدد بالكامل"?"green":b.status==="غير مسدد"?"red":"yellow"}>{b.status}</Badge>}},{title:"إجراء",cell:r=>canManage?<div className="toolbar"><button className="btn-icon" aria-label="تعديل المبالغ" onClick={()=>editFinance(r)}><Pencil size={15}/></button><button className="btn btn-soft" disabled={r.exm==="full"||Number(r.paid)>=Number(r.due)-Number(r.exa)} onClick={()=>{setPaymentRequestKey(crypto.randomUUID());setPayment(r)}}>دفعة</button><button className="btn btn-danger" onClick={()=>void voidRecord(r)}>إلغاء</button></div>:<Badge tone="blue">قراءة فقط</Badge>}]} />}
{addOpen&&canManage&&<Modal title={editingFinance?"تعديل سجل مالي شهري":"إضافة سجل مالي شهري"} onClose={()=>{setAddOpen(false);setEditingFinance(null)}} footer={<><button form="finance-add" className="btn btn-primary" type="submit" disabled={busy}>{busy?"جارٍ الحفظ…":"حفظ السجل"}</button><button className="btn btn-soft" onClick={()=>{setAddOpen(false);setEditingFinance(null)}}>إلغاء</button></>}><form id="finance-add" className="form-grid" onSubmit={addRecord}><Field label="الشهر"><SelectInput disabled={Boolean(editingFinance)} value={String(month||Number(editingFinance?.month)||new Date().getMonth()+1)} onChange={value=>setMonth(Number(value))} options={MONTHS.map(m=>({value:String(m.id),label:m.name}))}/></Field><Field label="السنة"><TextInput disabled={Boolean(editingFinance)} value={editingFinance?.year||year} onChange={e=>setYear(e.target.value)} pattern="\d{4}/\d{4}" required/></Field><Field label="اسم الطالب"><TextInput disabled={Boolean(editingFinance||linkedStudentId)} required value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></Field><Field label="رقم الهوية"><TextInput disabled={Boolean(editingFinance||linkedStudentId)} required value={form.nid} onChange={e=>setForm({...form,nid:e.target.value})}/></Field><Field label="جوال ولي الأمر"><TextInput disabled={Boolean(editingFinance||linkedStudentId)} value={form.phone} onChange={e=>setForm({...form,phone:e.target.value})}/></Field><Field label="المبلغ المستحق"><TextInput disabled={!editingFinance} required min="0" step="0.01" type="number" value={form.due} onChange={e=>setForm({...form,due:e.target.value})}/></Field><Field label={editingFinance?"المبلغ المدفوع (يُسجل من زر الدفعة)":"المبلغ المدفوع الافتتاحي"}><TextInput disabled={Boolean(editingFinance)} min="0" step="0.01" type="number" value={form.paid} onChange={e=>setForm({...form,paid:e.target.value})}/></Field><Field label="الإعفاء"><SelectInput value={form.exm} onChange={value=>setForm({...form,exm:value,exa:value==="part25"?String(PARTIAL_25_STUDENT_EXEMPTION):value==="part50"?String(PARTIAL_50_STUDENT_EXEMPTION):"0"})} options={[{value:"",label:"غير معفى"},{value:"part25",label:"إعفاء جزئي (25%)"},{value:"part50",label:"إعفاء جزئي (50%)"},{value:"full",label:"إعفاء كامل (100%)"}]}/></Field><Field label="ملاحظات" full><textarea className="input" value={form.note} onChange={e=>setForm({...form,note:e.target.value})}/></Field></form></Modal>}
{preview&&canManage&&<Modal title="معاينة استيراد كشف Excel" onClose={()=>setPreview(null)} footer={<><button className="btn btn-primary" disabled={!valid.length||busy} onClick={()=>void importValid()}>{busy?"جارٍ الاعتماد…":`اعتماد ${valid.length} سجلًا صحيحًا`}</button><button className="btn btn-soft" onClick={()=>setPreview(null)}>إلغاء الاستيراد</button></>}><p>الملف: <b>{fileName}</b></p><div className="toolbar" style={{marginBottom:10}}><Badge tone="green">صالح: {valid.length}</Badge><Badge tone={preview.length-valid.length?"red":"gray"}>أخطاء/تكرار: {preview.length-valid.length}</Badge></div><p className="subheading">لن تُحفظ أي بيانات قبل الضغط على زر الاعتماد. تُستبعد الصفوف الخاطئة، ويُربط الطالب الموجود برقم هويته فقط؛ لا ينشئ الاستيراد ملفات طلاب.</p><div className="table-wrap"><table className="data-table"><thead><tr><th>السطر</th><th>الاسم</th><th>الهوية</th><th>المستحق</th><th>المدفوع</th><th>المتبقي</th><th>النتيجة</th></tr></thead><tbody>{preview.map(r=><tr key={r.sourceRow}><td>{r.sourceRow}</td><td>{r.data?.name||"—"}</td><td>{r.data?.nid||"—"}</td><td>{r.data?formatMoney(r.data.due):"—"}</td><td>{r.data?formatMoney(r.data.paid):"—"}</td><td>{r.data?formatMoney(r.data.remaining):"—"}</td><td>{r.error?<Badge tone="red">{r.error}</Badge>:<Badge tone="green">جاهز للحفظ</Badge>}</td></tr>)}</tbody></table></div></Modal>}
{payment&&<Modal title={`تسجيل دفعة · ${payment.name}`} onClose={()=>setPayment(null)} footer={<><button form="finance-payment" type="submit" className="btn btn-primary" disabled={busy}>{busy?"جارٍ الحفظ…":"تسجيل الدفعة"}</button><button className="btn btn-soft" onClick={()=>setPayment(null)}>إلغاء</button></>}><p className="subheading">الرصيد قبل الدفعة: {formatMoney(studentBalance({due:+payment.due,paid:+payment.paid,exm:payment.exm,exa:+payment.exa}).remaining)}</p><form id="finance-payment" className="form-grid" onSubmit={recordPayment}><Field label="مبلغ الدفعة"><TextInput type="number" min="0.01" step="0.01" required value={pay.amount} onChange={e=>setPay({...pay,amount:e.target.value})}/></Field><Field label="تاريخ الدفع"><TextInput type="date" required value={pay.date} onChange={e=>setPay({...pay,date:e.target.value})}/></Field><Field label="طريقة الدفع"><TextInput value={pay.method} onChange={e=>setPay({...pay,method:e.target.value})} placeholder="نقدي / تحويل"/></Field><Field label="ملاحظات" full><TextInput value={pay.notes} onChange={e=>setPay({...pay,notes:e.target.value})}/></Field></form></Modal>}
{editingPayment&&<Modal title="تعديل تفاصيل الدفعة" onClose={()=>setEditingPayment(null)} footer={<><button form="finance-payment-edit" type="submit" className="btn btn-primary" disabled={busy}>{busy?"جارٍ الحفظ…":"حفظ التعديل"}</button><button className="btn btn-soft" onClick={()=>setEditingPayment(null)}>إلغاء</button></>}><p className="subheading">بعد التعديل يعاد احتساب إجمالي المدفوع والمتبقي تلقائيًا.</p><form id="finance-payment-edit" className="form-grid" onSubmit={updatePayment}><Field label="مبلغ الدفعة"><TextInput type="number" min="0.01" step="0.01" required value={pay.amount} onChange={e=>setPay({...pay,amount:e.target.value})}/></Field><Field label="تاريخ الدفع"><TextInput type="date" required value={pay.date} onChange={e=>setPay({...pay,date:e.target.value})}/></Field><Field label="طريقة الدفع"><TextInput value={pay.method} onChange={e=>setPay({...pay,method:e.target.value})}/></Field><Field label="ملاحظات" full><TextInput value={pay.notes} onChange={e=>setPay({...pay,notes:e.target.value})}/></Field></form></Modal>}{importing&&<Loading text="جارٍ فحص ملف Excel…"/>}</PageGate>}

const expenseFields:Record<string,{title:string;who:string;details:Array<[string,string]>}>={
 sal:{title:"اسم الموظف",who:"المسمى الوظيفي",details:[["employee_no","الرقم الوظيفي"],["job_title","المسمى الوظيفي"]]},
 hos:{title:"اسم الصنف",who:"اسم المورد",details:[["invoice","رقم الفاتورة"]]},
 mnt:{title:"وصف العمل",who:"الفني أو الشركة",details:[["maintenance_type","نوع الصيانة"],["materials_cost","تكلفة المواد"],["labor_cost","أجرة العمل"],["invoice","رقم الفاتورة"]]},
 rent:{title:"إيجار الأرض",who:"الجهة المستفيدة",details:[["receipt","رقم الإيصال"]]},
 pty:{title:"اسم المصروف",who:"الجهة أو الشخص المستفيد",details:[["description","الوصف"],["payment_method","طريقة الدفع"],["receipt","رقم الإيصال"]]},
 prn:{title:"اسم المادة أو الخدمة",who:"اسم المورد",details:[["work_type","نوع العمل"],["invoice","رقم الفاتورة"]]},
 net:{title:"اسم الشركة أو مزود الخدمة",who:"نوع الخدمة",details:[["subscription","رقم الاشتراك أو الخط"],["invoice","رقم الفاتورة"]]},
};
function ExpensesPage(){const auth=useSchoolAuth();const period=useSchoolPeriod();const canManage=auth.can("expenses");const data=usePageData("expenses");const employees=useRows("employee_directory");const [category,setCategory]=useState(()=>sessionStorage.getItem("expenses.category")||"sal");const [year,setYear]=useState(()=>sessionStorage.getItem("expenses.year")||currentYear());const [month,setMonth]=useState(()=>{const saved=sessionStorage.getItem("expenses.month");return saved===null?new Date().getMonth()+1:Number(saved)});const [query,setQuery]=useState("");const [open,setOpen]=useState(false);const [editing,setEditing]=useState<Row|null>(null);const [payment,setPayment]=useState<Row|null>(null);const [busy,setBusy]=useState(false);const [form,setForm]=useState({title:"",who:"",employee_id:"",qty:"",unit:"",due:"",date:today(),note:"",details:{} as Record<string,string>});const [pay,setPay]=useState({amount:"",date:today(),method:"",receipt:"",notes:""});const catFields=category==="all"?{title:"بيان المصروف",who:"المستفيد أو المورد",details:[] as [string,string][]}:expenseFields[category as keyof typeof expenseFields];useEffect(()=>{sessionStorage.removeItem("expenses.category");sessionStorage.removeItem("expenses.year");sessionStorage.removeItem("expenses.month")},[]);
const scoped=data.rows.filter(r=>(category==="all"||r.cat===category)&&r.year===year&&(month===0||Number(r.month)===month)&&!r.voided);const filtered=scoped.filter(r=>`${r.title} ${r.who} ${r.note}`.includes(query.trim()));const totals=expenseTotals(scoped.map(r=>({due:Number(r.due),pays:Array.isArray(r.pays)?r.pays:[]})));
function openForm(row?:Row){if(row)setCategory(row.cat);else if(category==="all")setCategory("sal");setEditing(row??null);setForm(row?{title:row.title,who:row.who||"",employee_id:row.employee_id||"",qty:row.qty==null?"":String(row.qty),unit:row.unit==null?"":String(row.unit),due:String(row.due),date:row.d||today(),note:row.note||"",details:Object.fromEntries(Object.entries(row.details||{}).map(([k,v])=>[k,String(v)]))}: {title:"",who:"",employee_id:"",qty:"",unit:"",due:"",date:today(),note:"",details:{}});setOpen(true)}
async function save(e:FormEvent){e.preventDefault();if(!editing&&!isConcreteMonth(month))return notify("اختر شهرًا محددًا قبل إضافة المصروف.");if(!/^\d{4}\/\d{4}$/.test(year))return notify("اكتب السنة بصيغة YYYY/YYYY.");const quantity=form.qty?Number(form.qty):null;const unit=form.unit?Number(form.unit):null;const material=Number(form.details.materials_cost||0),labor=Number(form.details.labor_cost||0);const measured=quantity!==null&&unit!==null;const due=category==="mnt"&&(form.details.materials_cost||form.details.labor_cost)?material+labor:measured?quantity!*unit!:Number(form.due);if(!form.title.trim()||!Number.isFinite(due)||due<0||[quantity,unit,material,labor].some(v=>v!==null&&(!Number.isFinite(v!)||v!<0)))return notify("تحقق من البيان والكمية والتكاليف والمبلغ.");setBusy(true);try{const savedYear=editing?.year||year;const savedMonth=editing?Number(editing.month):month;const common={p_cat:category,p_title:form.title.trim(),p_who:form.who,p_employee_id:category==="sal"?form.employee_id||null:null,p_qty:quantity,p_unit:unit,p_due:due,p_note:form.note,p_date:form.date||null,p_details:form.details};const result=editing?await auth.client!.rpc("update_expense",{p_expense_id:editing.id,...common}):await auth.client!.rpc("create_expense",{p_year:savedYear,p_month:savedMonth,...common});if(result.error)throw result.error;notify(editing?"تم تعديل سجل المصروف مع الحفاظ على شهره وسنته ودفعاته.":"تمت إضافة المصروف.");setOpen(false);setEditing(null);await data.reload()}catch(err){notify(err instanceof Error?err.message:"تعذّر حفظ المصروف.")}finally{setBusy(false)}}
async function recordPayment(e:FormEvent){e.preventDefault();if(!payment)return;setBusy(true);try{const result=await auth.client!.rpc("record_expense_payment",{p_expense_id:payment.id,p_amount:Number(pay.amount),p_date:pay.date,p_method:pay.method,p_receipt:pay.receipt,p_notes:pay.notes});if(result.error)throw result.error;notify("تم حفظ الدفعة وتحديث المتبقي.");setPayment(null);setPay({amount:"",date:today(),method:"",receipt:"",notes:""});await data.reload()}catch(err){notify(err instanceof Error?err.message:"تعذّر تسجيل الدفعة.")}finally{setBusy(false)}}
async function voidExpense(row:Row){const reason=window.prompt("سبب إلغاء المصروف (مطلوب):");if(!reason?.trim())return;if(!window.confirm(`تأكيد إلغاء السجل «${row.title}»؟ سيبقى محفوظًا للتدقيق.`))return;const result=await auth.client!.rpc("void_expense",{p_expense_id:row.id,p_reason:reason.trim()});if(result.error)notify(result.error.message);else{notify("تم إلغاء السجل دون حذفه.");await data.reload()}}
return <PageGate permission="expenses"><PageHeader title="المصروفات الشهرية" subtitle={month===0?"القائمة تعرض كل الأشهر؛ اختر شهرًا واحدًا قبل إضافة سجل جديد. ويمكنك تعديل السجلات الحالية.":"سبعة تصنيفات؛ كل سجل مرتبط بالشهر والسنة ودفعاته الفعلية."} actions={canManage&&<button className="btn btn-primary" disabled={!isConcreteMonth(month)} onClick={()=>{if(category==="all")setCategory("sal");openForm()}}><Plus size={17}/>إضافة سجل</button>}/><div className="month-grid" style={{marginBottom:16}}>{EXPENSE_CATEGORIES.map(cat=>{const total=expenseTotals(data.rows.filter(r=>r.cat===cat.id&&r.year===year&&(month===0||Number(r.month)===month)&&!r.voided).map(r=>({due:+r.due,pays:Array.isArray(r.pays)?r.pays:[]})));return <button key={cat.id} className={`month-card ${category===cat.id?"active":""}`} onClick={()=>setCategory(cat.id)}><div className="month-card-name">{cat.name}</div><div className="month-card-total">مدفوع {formatMoney(total.paid)}</div></button>})}</div><div className="card panel" style={{marginBottom:14}}><div className="toolbar"><Field label="السنة"><TextInput value={year} onChange={e=>setYear(e.target.value)}/></Field><Field label="الشهر"><SelectInput value={String(month)} onChange={v=>setMonth(Number(v))} options={[{value:"0",label:"كل الأشهر"},...MONTHS.map(m=>({value:String(m.id),label:m.name}))]}/></Field><div className="month-toolbar" style={{marginTop:20}}><Stat label="المستحق" value={formatMoney(totals.due)}/><Stat label="المدفوع" value={formatMoney(totals.paid)}/><Stat label="المتبقي" value={formatMoney(totals.remaining)}/></div></div></div><div className="toolbar" style={{marginBottom:12}}><SearchInput value={query} onChange={setQuery}/><Badge tone="blue">{category==="all"?"كل التصنيفات":EXPENSE_CATEGORIES.find(c=>c.id===category)?.name} · {month===0?"كل الأشهر":MONTHS.find(m=>m.id===month)?.name} {year}</Badge><ExportButton onClick={()=>void exportRows(`مصروفات-${category}-${year}-${month}.xlsx`,`المصروفات`,["البيان","المستفيد/المورد","الكمية","سعر الوحدة","المستحق","المدفوع","المتبقي","التاريخ","ملاحظات"],filtered.map(r=>{const paid=(r.pays||[]).reduce((s:number,p:Row)=>s+Number(p.a||0),0);return[r.title,r.who,r.qty,r.unit,r.due,paid,Number(r.due)-paid,r.d,r.note]}))}/><PrintButton/></div><ErrorPanel error={data.error}/>{period.shift&&<div className="notice-box" style={{marginBottom:12}}>سجلات المصروفات الحالية عامة ولا تحمل حقل فترة؛ هذه الصفحة تعرض سجل المدرسة العام ولا تنسبه إلى الفترة المختارة.</div>}{data.loading?<Loading/>:<Table rows={filtered} columns={[{title:catFields.title,cell:r=><b>{r.title}</b>},{title:catFields.who,cell:r=>category==="sal"?employees.rows.find(e=>e.id===r.employee_id)?.full_name||r.who||"—":r.who||"—"},{title:"الكمية",cell:r=>r.qty??"—"},{title:"سعر الوحدة",cell:r=>r.unit==null?"—":formatMoney(r.unit)},{title:"المستحق",cell:r=>formatMoney(r.due)},{title:"المدفوع",cell:r=>formatMoney((r.pays||[]).reduce((s:number,p:Row)=>s+Number(p.a||0),0))},{title:"المتبقي",cell:r=>formatMoney(Math.max(Number(r.due)-(r.pays||[]).reduce((s:number,p:Row)=>s+Number(p.a||0),0),0))},{title:"التاريخ",cell:r=>r.d||"—"},{title:"إجراءات",cell:r=>canManage?<div className="toolbar"><button className="btn btn-soft" onClick={()=>setPayment(r)}>دفعة</button><button className="btn-icon" aria-label="تعديل" onClick={()=>openForm(r)}><Pencil size={15}/></button><button className="btn btn-danger" onClick={()=>void voidExpense(r)}>إلغاء</button></div>:<Badge tone="blue">قراءة فقط</Badge>}]} empty="لا توجد مصروفات في هذا التصنيف للشهر المختار."/>}
{open&&<Modal title={editing?"تعديل سجل المصروف":"إضافة سجل مصروف"} onClose={()=>setOpen(false)} footer={<><button form="expense-form" className="btn btn-primary" type="submit" disabled={busy}>{busy?"جارٍ الحفظ…":"حفظ السجل"}</button><button className="btn btn-soft" onClick={()=>setOpen(false)}>إلغاء</button></>}><form id="expense-form" className="form-grid" onSubmit={save}>{category==="sal"&&<Field label="الموظف المرتبط"><SelectInput value={form.employee_id} onChange={value=>{const emp=employees.rows.find(e=>e.id===value);setForm({...form,employee_id:value,title:emp?.full_name||form.title,who:emp?.job_title||form.who,due:String(emp?.salary_due??form.due)})}} options={employees.rows.filter(e=>e.active).map(e=>({value:e.id,label:`${e.full_name} · ${e.job_title}`}))} placeholder="اختر موظفًا"/></Field>}<Field label={catFields.title}><TextInput required value={form.title} onChange={e=>setForm({...form,title:e.target.value})}/></Field><Field label={catFields.who}><TextInput value={form.who} onChange={e=>setForm({...form,who:e.target.value})}/></Field>{category!=="rent"&&<><Field label="الكمية"><TextInput type="number" min="0" step="0.01" value={form.qty} onChange={e=>setForm({...form,qty:e.target.value})}/></Field><Field label="سعر الوحدة"><TextInput type="number" min="0" step="0.01" value={form.unit} onChange={e=>setForm({...form,unit:e.target.value})}/></Field></>}<Field label="المبلغ المستحق (إذا لم تُدخل الكمية والسعر)"><TextInput type="number" min="0" step="0.01" required value={form.due} onChange={e=>setForm({...form,due:e.target.value})}/></Field><Field label="التاريخ"><TextInput type="date" value={form.date} onChange={e=>setForm({...form,date:e.target.value})}/></Field>{catFields.details.map(([key,label])=><Field key={key} label={label}><TextInput value={form.details[key]||""} onChange={e=>setForm({...form,details:{...form.details,[key]:e.target.value}})}/></Field>)}<Field label="ملاحظات" full><textarea className="input" value={form.note} onChange={e=>setForm({...form,note:e.target.value})}/></Field><div className="field-full notice-box">تُضاف الدفعات لاحقًا من سجل المصروف مع تاريخ وطريقة ورقم إيصال؛ لا يُحتسب الالتزام غير المدفوع على أنه نقد مصروف.</div></form></Modal>}
{payment&&<Modal title={`دفعة مصروف · ${payment.title}`} onClose={()=>setPayment(null)} footer={<><button form="expense-payment" type="submit" className="btn btn-primary" disabled={busy}>{busy?"جارٍ الحفظ…":"تسجيل الدفعة"}</button><button className="btn btn-soft" onClick={()=>setPayment(null)}>إلغاء</button></>}><p className="subheading">المتبقي: {formatMoney(Math.max(Number(payment.due)-(payment.pays||[]).reduce((s:number,p:Row)=>s+Number(p.a||0),0),0))}</p><form id="expense-payment" className="form-grid" onSubmit={recordPayment}><Field label="المبلغ"><TextInput required type="number" min="0.01" step="0.01" value={pay.amount} onChange={e=>setPay({...pay,amount:e.target.value})}/></Field><Field label="تاريخ الدفع"><TextInput required type="date" value={pay.date} onChange={e=>setPay({...pay,date:e.target.value})}/></Field><Field label="طريقة الدفع"><TextInput value={pay.method} onChange={e=>setPay({...pay,method:e.target.value})}/></Field><Field label="رقم الإيصال/الفاتورة"><TextInput value={pay.receipt} onChange={e=>setPay({...pay,receipt:e.target.value})}/></Field><Field label="ملاحظات" full><TextInput value={pay.notes} onChange={e=>setPay({...pay,notes:e.target.value})}/></Field></form></Modal>}</PageGate>}

function ReportsPage(){
  const auth=useSchoolAuth();
  const period=useSchoolPeriod();
  const canViewExpenses=auth.can("expenses")&&!period.shift;
  const fin=useRows("fin_students","created_at",auth.can("fin_students"));
  const expenses=useRows("expenses","created_at",canViewExpenses);
  const years=useRows("fin_years","year",auth.can("fin_students")||auth.can("expenses"));
  const students=useRows("students","created_at",Boolean(period.shift));
  const classes=useRows("school_classes","grade",Boolean(period.shift));
  const periodClassIds=new Set(classes.rows.filter(c=>!period.shift||c.shift===period.shift).map(c=>String(c.id)));
  const periodStudentIds=new Set(students.rows.filter(s=>s.class_id&&periodClassIds.has(String(s.class_id))).map(s=>String(s.id)));
  const visibleFin=fin.rows.filter(r=>!period.shift||(r.student_id&&periodStudentIds.has(String(r.student_id))));
  const [year,setYear]=useState(currentYear());
  const studentMonths=MONTHS.map(month=>{const rows=visibleFin.filter(r=>r.year===year&&Number(r.month)===month.id&&!r.voided);const received=rows.reduce((sum,r)=>sum+Number(r.paid||0),0);const receivable=rows.reduce((sum,r)=>sum+studentBalance({due:+r.due,paid:+r.paid,exm:r.exm,exa:+r.exa}).remaining,0);return {month,received,receivable}});
  const expenseMonths=MONTHS.map(month=>{const rows=expenses.rows.filter(r=>r.year===year&&Number(r.month)===month.id&&!r.voided);const due=rows.reduce((sum,r)=>sum+Number(r.due||0),0);const paid=rows.reduce((sum,r)=>sum+(r.pays||[]).reduce((part:number,p:Row)=>part+Number(p.a||0),0),0);return {month,due,paid,remaining:due-paid}});
  const categoryTotals=EXPENSE_CATEGORIES.map(cat=>{const rows=expenses.rows.filter(r=>r.year===year&&r.cat===cat.id&&!r.voided);const due=rows.reduce((sum,r)=>sum+Number(r.due||0),0);const paid=rows.reduce((sum,r)=>sum+(r.pays||[]).reduce((part:number,p:Row)=>part+Number(p.a||0),0),0);return {id:cat.id,name:cat.name,due,paid,remaining:due-paid}});
  const annual=years.rows.map(y=>{const rows=visibleFin.filter(r=>r.year===y.year&&!r.voided);const received=rows.reduce((sum,r)=>sum+Number(r.paid||0),0);const receivable=rows.reduce((sum,r)=>sum+studentBalance({due:+r.due,paid:+r.paid,exm:r.exm,exa:+r.exa}).remaining,0);return {year:y.year,received,receivable}});
  const openFinance=()=>{sessionStorage.setItem("finance.year",year);sessionStorage.setItem("finance.month","0");window.location.assign("/finance")};
  const exportReport=()=>void exportRows(`التقرير-المالي-للطلاب-${year}.xlsx`,"مالية الطلاب",["الشهر","الإيراد المحصل","مستحق غير محصل"],studentMonths.map(r=>[r.month.name,r.received,r.receivable]));
  return <PageGate permission="reports"><PageHeader title={canViewExpenses?"التقارير المالية العامة":"تقارير رسوم الطلاب والتحصيلات"} subtitle={period.shift?`تقرير رسوم الطلاب المرتبطين بصفوف ${period.shift}؛ المصروفات العامة لا تظهر لأنها غير مصنفة حسب الفترة.`:canViewExpenses?"ملخص الرسوم والتحصيلات ومصروفات المدرسة متاح للمدير العام فقط.":"هذا التقرير يقتصر على رسوم الطلاب والتحصيلات ولا يتضمن بيانات مصروفات المدرسة."} actions={<><Field label="السنة"><SelectInput value={year} onChange={setYear} options={[...new Set([year,...years.rows.map(r=>r.year)])].map(value=>({value,label:value}))}/></Field><ExportButton label="تصدير التقرير" onClick={exportReport}/><PrintButton/></>} /><ErrorPanel error={fin.error||(canViewExpenses?expenses.error:"")||years.error}/>{fin.loading||(canViewExpenses&&expenses.loading)?<Loading/>:<><div className="stat-grid"><StatLink label="الإيراد المحصل" value={formatMoney(studentMonths.reduce((s,r)=>s+r.received,0))} foot="المقبوض فعليًا من رسوم الطلاب" onClick={openFinance}/><StatLink label="المستحق غير المحصل" value={formatMoney(studentMonths.reduce((s,r)=>s+r.receivable,0))} foot="بعد الإعفاء والدفعات" onClick={openFinance}/>{canViewExpenses&&<><Stat label="المصروف المدفوع" value={formatMoney(expenseMonths.reduce((s,r)=>s+r.paid,0))} foot="المدير العام فقط"/><Stat label="التزامات المصروفات" value={formatMoney(expenseMonths.reduce((s,r)=>s+r.remaining,0))} foot="المدير العام فقط"/></>}</div><div className="card panel" style={{marginTop:16}}><div className="panel-title">تحصيل رسوم الطلاب حسب الشهر · {year}</div><Table rows={studentMonths.map(r=>({...r,id:r.month.id}))} columns={[{title:"الشهر",cell:r=><b>{r.month.name}</b>},{title:"الإيراد المحصل",cell:r=>formatMoney(r.received)},{title:"المستحق غير المحصل",cell:r=>formatMoney(r.receivable)},{title:"التفاصيل",cell:()=> <button className="btn btn-soft" onClick={openFinance}>فتح مالية الطلاب</button>}]} empty="لا توجد سجلات تحصيل للسنة المحددة."/></div>{canViewExpenses&&<><div className="card panel" style={{marginTop:16}}><div className="panel-title">المصروفات حسب التصنيف · {year}</div><Table rows={categoryTotals} columns={[{title:"التصنيف",cell:r=><b>{r.name}</b>},{title:"المستحق",cell:r=>formatMoney(r.due)},{title:"المدفوع",cell:r=>formatMoney(r.paid)},{title:"المتبقي",cell:r=>formatMoney(r.remaining)},{title:"التفاصيل",cell:r=><button className="btn btn-soft" onClick={()=>{sessionStorage.setItem("expenses.year",year);sessionStorage.setItem("expenses.month","0");sessionStorage.setItem("expenses.category",r.id);window.location.assign("/expenses")}}>فتح التفاصيل</button>}]} empty="لا توجد مصروفات للسنة المحددة."/></div><div className="card panel" style={{marginTop:16}}><div className="panel-title">مقارنة المصروفات حسب الشهر · {year}</div><Table rows={expenseMonths.map(r=>({...r,id:r.month.id}))} columns={[{title:"الشهر",cell:r=><b>{r.month.name}</b>},{title:"المستحق",cell:r=>formatMoney(r.due)},{title:"المدفوع",cell:r=>formatMoney(r.paid)},{title:"المتبقي",cell:r=>formatMoney(r.remaining)}]} empty="لا توجد مصروفات للفترة المحددة."/></div></>}</>}</PageGate>;
}

function PromotionsPage(){const auth=useSchoolAuth();const period=useSchoolPeriod();const classes=useRows("school_classes","grade");const students=useRows("students");const history=usePageData("student_promotions");const periodClassIds=new Set(classes.rows.filter(c=>!period.shift||c.shift===period.shift).map(c=>String(c.id)));const periodHistory=history.rows.filter(r=>!period.shift||periodClassIds.has(String(r.from_class_id))||periodClassIds.has(String(r.to_class_id)));const [from,setFrom]=useState("");const [to,setTo]=useState("");const [year,setYear]=useState(currentYear());const [busy,setBusy]=useState(false);async function promote(){if(!from||!to||from===to)return notify("اختر صفين مختلفين.");const count=students.rows.filter(s=>s.class_id===from&&s.status==="enrolled").length;if(!count)return notify("لا يوجد طلاب نشطون في الصف المصدر.");if(!window.confirm(`سيُنقل ${count} طالبًا إلى الصف المحدد. هل تعتمد العملية؟`))return;setBusy(true);const result=await auth.client!.rpc("promote_class_students",{p_from_class_id:from,p_to_class_id:to,p_school_year:year});setBusy(false);if(result.error)notify(result.error.message);else{notify(`تم ترفيع ${result.data} طالبًا مع حفظ سجل الترفيع.`);await students.reload();await history.reload()}}
return <PageGate permission="students"><PageHeader title="ترفيع الطلبة" subtitle={`ترحيل داخل ${period.shift??"كل الفترات"} مع حفظ سجل الصف السابق والجديد.`}/><div className="card panel" style={{marginBottom:15}}><div className="form-grid"><Field label="من الصف"><SelectInput value={from} onChange={setFrom} options={classes.rows.filter(c=>c.active&&(!period.shift||c.shift===period.shift)).map(c=>({value:c.id,label:`${c.name} · ${c.section}`}))}/></Field><Field label="إلى الصف"><SelectInput value={to} onChange={setTo} options={classes.rows.filter(c=>c.active&&(!period.shift||c.shift===period.shift)).map(c=>({value:c.id,label:`${c.name} · ${c.section}`}))}/></Field><Field label="السنة الدراسية"><TextInput value={year} onChange={e=>setYear(e.target.value)}/></Field><div className="field" style={{alignSelf:"end"}}><button className="btn btn-primary" onClick={()=>void promote()} disabled={busy}><ArrowLeftRight size={16}/>{busy?"جارٍ الترحيل…":"ترفيع الصف"}</button></div></div><p className="subheading">النقل يُعتمد مرة واحدة عبر معاملة قاعدة بيانات ويحفظ سجلًا تاريخيًا. لا يتم حذف ملفات الطلاب.</p></div><ErrorPanel error={history.error}/><Table rows={periodHistory} columns={[{title:"التاريخ",cell:r=>new Date(r.created_at).toLocaleDateString("ar")},{title:"الطالب",cell:r=>students.rows.find(s=>s.id===r.student_id)?.full_name||"—"},{title:"من",cell:r=>classes.rows.find(c=>c.id===r.from_class_id)?.name||"—"},{title:"إلى",cell:r=>classes.rows.find(c=>c.id===r.to_class_id)?.name||"—"},{title:"السنة",cell:r=>r.school_year},{title:"النوع",cell:r=>r.action}]} empty="لا يوجد سجل ترفيع."/></PageGate>}

function CertificatesPage(){
  const period=useSchoolPeriod();const students=useRows("students");const classes=useRows("school_classes","grade");const [q,setQ]=useState("");const [issued,setIssued]=useState<{student:Row;kind:"certificate"|"card"}|null>(null);const periodClassIds=new Set(classes.rows.filter(c=>!period.shift||c.shift===period.shift).map(c=>String(c.id)));const rows=students.rows.filter(r=>r.status==="enrolled"&&(!period.shift||(r.class_id&&periodClassIds.has(String(r.class_id))))&&`${r.full_name} ${r.national_id}`.includes(q.trim()));
  return <PageGate permission="students"><PageHeader title="الإفادات وبطاقات الطلبة" subtitle={`إفادات وبطاقات طلاب ${period.shift??"كل الفترات"}.`} actions={<PrintButton label="طباعة القائمة"/>}/><SearchInput value={q} onChange={setQ}/><div className="cards" style={{marginTop:14}}>{rows.map(student=><div className="card" key={student.id} style={{padding:16}}><div style={{display:"flex",alignItems:"center",gap:9}}><img src="/royal-school-mark.png" alt="" width="38" height="38"/><b>{student.full_name}</b></div><div className="subheading">{student.national_id} · {classes.rows.find(c=>c.id===student.class_id)?.name||"غير محدد"}</div><div className="toolbar" style={{marginTop:12}}><button className="btn btn-soft" onClick={()=>setIssued({student,kind:"certificate"})}><Printer size={15}/>إفادة قيد</button><button className="btn btn-gold" onClick={()=>setIssued({student,kind:"card"})}><BadgeCheck size={15}/>بطاقة الطالب</button></div></div>)}</div>{!students.loading&&!rows.length&&<Empty title="لا توجد ملفات طلاب مطابقة."/>}{issued&&<Modal title={issued.kind==="certificate"?"إفادة قيد طالب":"بطاقة الطالب"} onClose={()=>setIssued(null)} footer={<><button className="btn btn-primary" onClick={()=>window.print()}><Printer size={16}/>طباعة</button><button className="btn btn-soft" onClick={()=>setIssued(null)}>إغلاق</button></>}><article className="print-document card" style={{padding:32,borderColor:"#d7b25c",background:"#fffdf8",textAlign:"center"}}><img src="/royal-school-mark.png" alt="شعار المدرسة الملكية" width="82" height="82"/><div className="section-kicker" style={{marginTop:10}}>المدرسة الملكية</div><h2 style={{color:"var(--navy)"}}>{issued.kind==="certificate"?"إفادة قيد":"بطاقة طالب"}</h2><div className="separator"/><p>تشهد المدرسة بأن الطالب/ة <b>{issued.student.full_name}</b>، حامل/ة رقم الهوية <b>{issued.student.national_id}</b>، {issued.kind==="certificate"?"مقيد/ة في":"مسجل/ة في"} صف <b>{classes.rows.find(c=>c.id===issued.student.class_id)?.name||"غير محدد"}</b>.</p><p>تاريخ الإصدار: {new Date().toLocaleDateString("ar")}</p><div style={{display:"flex",justifyContent:"space-between",marginTop:44}}><span>إدارة المدرسة</span><span>الختم والتوقيع</span></div></article></Modal>}</PageGate>
}

function SettingsPage() {
  const auth = useSchoolAuth();
  const canEditSettings = auth.can("settings");
  const canManageYears = auth.can("fin_students") || auth.can("expenses");
  const canReadYears = canManageYears || auth.can("reports");
  const years = useRows("fin_years", "year", canReadYears);
  const classes = useRows("school_classes", "grade");
  const [year, setYear] = useState("");
  const [termYear, setTermYear] = useSchoolYearChoice(years.rows);
  const schoolTerm = useCurrentSchoolTerm(termYear);
  const [busy, setBusy] = useState(false);
  const [savingTerm, setSavingTerm] = useState(false);

  async function addYear(event: FormEvent) {
    event.preventDefault();
    if (!canManageYears) return notify("لا تملك صلاحية تعديل السنوات المالية.");
    if (!/^\d{4}\/\d{4}$/.test(year)) return notify("اكتب السنة بصيغة 2026/2027.");
    setBusy(true);
    const result = await auth.client!.from("fin_years").insert({ year });
    setBusy(false);
    if (result.error) notify(result.error.message);
    else { notify("تمت إضافة السنة المالية."); setYear(""); await years.reload(); }
  }

  async function saveSchoolTerm() {
    if (!canEditSettings) return notify("لا تملك صلاحية تعديل إعدادات المدرسة.");
    if (!auth.client) return notify("إعداد Supabase غير مكتمل.");
    if (!termYear || !isCurrentSchoolTerm(schoolTerm.term)) return notify("اختر السنة والفصل الدراسي.");
    setSavingTerm(true);
    try {
      const result = await auth.client.from("school_term_settings").upsert({
        school_year: termYear,
        current_term: schoolTerm.term,
        updated_by: auth.user?.id ?? null,
        updated_at: new Date().toISOString(),
      }, { onConflict: "school_year" });
      if (result.error) {
        if (isMissingTermSettingsSchema(result.error)) {
          schoolTerm.setStatus("missing");
          notify("تعذر حفظ الفصل لأن ترحيل 004 غير منفذ. نفّذ SQL ثم أعد تحميل الصفحة.");
        } else notify(`تعذر حفظ الفصل الدراسي: ${result.error.message}`);
        return;
      }
      schoolTerm.setStatus("ready");
      notify(`تم حفظ ${schoolTerm.term} للسنة ${termYear}.`);
    } catch (error) {
      notify(error instanceof Error ? error.message : "تعذر حفظ الفصل الدراسي.");
    } finally {
      setSavingTerm(false);
    }
  }

  return <>
    <PageHeader title="إعدادات المدرسة" subtitle="السنة المالية والصفوف الدراسية والفصل الدراسي الحالي. تُحفظ التغييرات في قاعدة البيانات."/>
    <div className="split-layout">
      <section className="card panel">
        <div className="panel-title">السنوات المالية</div>
        <p className="panel-subtitle">أضف سنة بصيغة YYYY/YYYY؛ لا تعدّل السجلات التاريخية تلقائيًا.</p>
        {canManageYears && <form className="toolbar" style={{ marginTop: 14 }} onSubmit={addYear}>
          <TextInput required placeholder="2026/2027" pattern="\d{4}/\d{4}" value={year} onChange={event => setYear(event.target.value)}/>
          <button className="btn btn-primary" disabled={busy}><Plus size={16}/>إضافة سنة</button>
        </form>}
        {!canReadYears && <p className="subheading">لا تتوفر لديك صلاحية عرض السنوات المالية.</p>}
        <div className="quick-list" style={{ marginTop: 12 }}>{years.rows.map(row => <div className="quick-row" key={row.year}><b>{row.year}</b><Badge tone="blue">سنة محفوظة</Badge></div>)}</div>
        {canEditSettings && <>
          <div className="separator"/>
          <div className="panel-title">الفصل الدراسي الحالي</div>
          <p className="panel-subtitle">يُحفظ الاختيار لكل سنة دراسية/مالية، ويُستخدم افتراضيًا في رصد الدرجات وطلبات القبول.</p>
          <div className="form-grid" style={{ marginTop: 12 }}>
            <Field label="السنة الدراسية / المالية"><SelectInput value={termYear} onChange={setTermYear} options={schoolYearOptions(years.rows, termYear)}/></Field>
            <Field label="الفصل الدراسي الحالي"><SelectInput value={schoolTerm.term} onChange={schoolTerm.setTerm} options={SCHOOL_TERM_OPTIONS}/></Field>
            <div className="field-full"><button type="button" className="btn btn-primary" disabled={savingTerm || schoolTerm.status === "loading"} onClick={() => void saveSchoolTerm()}>{savingTerm ? "جارٍ الحفظ…" : "حفظ الفصل الدراسي"}</button></div>
          </div>
          {schoolTerm.status === "missing" && <div className="notice-box" style={{ marginTop: 12 }}>ميزة حفظ الفصل تتطلب تنفيذ `supabase/migrations/004_school_terms.sql` في Supabase. تبقى بقية الصفحة متاحة، ويُستخدم الفصل الأول افتراضيًا حتى تنفيذ الترحيل.</div>}
          {schoolTerm.status === "error" && <div className="notice-box" style={{ marginTop: 12 }}>تعذر تحميل إعداد الفصل؛ القيمة الافتراضية هي الفصل الأول. تحقق من الاتصال وصلاحيات Supabase.</div>}
        </>}
      </section>
      <section className="card panel">
        <div className="panel-title">الفصول والصفوف</div>
        <p className="panel-subtitle">تُدار بيانات الصفوف والشعب والفترات من صفحة الصفوف.</p>
        <a href="/classes" className="btn btn-gold" style={{ marginTop: 14 }}>فتح إدارة الصفوف</a>
        <div className="separator"/><div>عدد الفصول المعرفة: <b>{classes.rows.length.toLocaleString("ar")}</b></div>
        <div className="separator"/><div className="notice-box">الاتصال بقاعدة المدرسة: Supabase. متغيرا الاتصال محفوظان في إعدادات البيئة المحمية؛ المفتاح الإداري غير مستخدم في المتصفح.</div>
      </section>
    </div>
  </>;
}

const routePermissions:Record<string,string>={"/":"dashboard","/period/morning":"dashboard","/period/evening":"dashboard","/students":"students","/staff":"staff","/teachers":"staff","/classes":"classes","/admissions":"admissions","/attendance":"attendance","/behavior":"attendance","/academics":"academics","/finance":"fin_students","/expenses":"expenses","/reports":"reports","/users":"users","/settings":"settings","/backups":"users","/promotions":"students","/certificates":"students"};
export default function SchoolApp(){
  const [path]=useLocation();
  const period=useSchoolPeriod();
  useEffect(()=>{if(path==="/period/morning")period.setShift("الفترة الصباحية");else if(path==="/period/evening")period.setShift("الفترة المسائية");},[path]);
  const page=useMemo(()=>{switch(path){case "/":return <PeriodHome/>;case "/period/morning":return <Dashboard shift="الفترة الصباحية"/>;case "/period/evening":return <Dashboard shift="الفترة المسائية"/>;case "/students":return <StudentsPage/>;case "/staff":return <StaffPage/>;case "/teachers":return <TeacherManagementPage/>;case "/classes":return <ClassesPage/>;case "/admissions":return <AdmissionsPage/>;case "/attendance":return <AttendancePage/>;case "/behavior":return <BehaviorPage/>;case "/academics":return <AcademicsPage/>;case "/finance":return <FinancePage/>;case "/expenses":return <ExpensesPage/>;case "/reports":return <ReportsPage/>;case "/users":return <UserManagement/>;case "/settings":return <SettingsPage/>;case "/backups":return <BackupsPage/>;case "/promotions":return <PromotionsPage/>;case "/certificates":return <CertificatesPage/>;default:return <PeriodHome/>}},[path]);
  return <SchoolShell><PageGate permission={routePermissions[path]??"dashboard"}>{page}</PageGate></SchoolShell>;
}
