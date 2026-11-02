import { useCallback, useEffect, useState, type FormEvent } from "react";
import { KeyRound, MailPlus, RefreshCw, ShieldCheck, UserRoundCog } from "lucide-react";
import { useSchoolAuth } from "@/contexts/SchoolAuthContext";
import { roleLabel, SCHOOL_ROLES, type SchoolRole } from "@shared/roles";

type ManagedUser = {
  id: string;
  email: string | null;
  full_name: string | null;
  role: SchoolRole;
  active: boolean;
  created_at: string | null;
};

const roleOptions: Array<{ value: SchoolRole; label: string }> = [
  { value: "general_manager", label: "المدير العام" },
  { value: "admin_staff", label: "مستخدم الإدارة" },
  { value: "viewer", label: "مستخدم المشاهدة" },
];

export default function UserManagement() {
  const auth = useSchoolAuth();
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [role, setRole] = useState<SchoolRole>("viewer");

  const request = useCallback(async (url: string, init: RequestInit = {}) => {
    const token = auth.session?.access_token;
    if (!token) throw new Error("انتهت جلسة الدخول. سجّل الدخول مجددًا.");
    const response = await fetch(url, {
      ...init,
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        ...(init.headers ?? {}),
      },
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : "تعذّر تنفيذ طلب إدارة الحسابات.");
    return body;
  }, [auth.session?.access_token]);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const body = await request("/api/admin/users", { method: "GET" });
      setUsers(Array.isArray(body.users) ? body.users as ManagedUser[] : []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذّر تحميل الحسابات.");
    } finally {
      setLoading(false);
    }
  }, [request]);

  useEffect(() => { void loadUsers(); }, [loadUsers]);

  async function createUser(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(""); setNotice("");
    try {
      const body = await request("/api/admin/users", {
        method: "POST",
        body: JSON.stringify({ email, full_name: fullName, role }),
      });
      setNotice(body.message || "أُرسلت دعوة الحساب.");
      setEmail(""); setFullName(""); setRole("viewer");
      await loadUsers();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذّر إنشاء الحساب.");
    } finally {
      setBusy(false);
    }
  }

  async function updateUser(user: ManagedUser, change: { role?: SchoolRole; active?: boolean; reset_password?: true }) {
    if (change.active === false && user.id === auth.user?.id) {
      setError("لا يمكن تعطيل حساب المدير العام الحالي من الجلسة نفسها.");
      return;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      const body = await request(`/api/admin/users/${encodeURIComponent(user.id)}`, {
        method: "PATCH",
        body: JSON.stringify(change),
      });
      setNotice(body.message || "تم تحديث الحساب.");
      await loadUsers();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذّر تحديث الحساب.");
    } finally {
      setBusy(false);
    }
  }

  return <>
    <header className="page-header">
      <div>
        <h1 className="page-title">إدارة المستخدمين</h1>
        <p className="subheading">إنشاء الحسابات وتعيين أحد الأدوار الثلاثة وتفعيل الحسابات وإرسال رابط إعادة تعيين آمن.</p>
      </div>
      <div className="page-header-actions">
        <button className="btn btn-soft" onClick={() => void loadUsers()} disabled={loading || busy}>
          <RefreshCw size={16} /> تحديث القائمة
        </button>
      </div>
    </header>

    <div className="notice-box" style={{ marginBottom: 16 }}>
      لا تُدخل كلمة مرور في هذه الصفحة. تُرسل الدعوة إلى البريد المسجل، ويختار صاحب الحساب كلمة مروره من الرابط. بعد ذلك فعّل الحساب من القائمة ليتمكن من الدخول. لإعادة التعيين، أرسل رابطًا جديدًا من الجدول.
    </div>
    {error && <div className="error-box" role="alert" style={{ marginBottom: 14 }}>{error}</div>}
    {notice && <div className="notice-box" role="status" style={{ marginBottom: 14 }}>{notice}</div>}

    <section className="card panel" style={{ marginBottom: 16 }}>
      <div className="panel-title"><MailPlus size={17} style={{ verticalAlign: "middle", marginInlineEnd: 6 }} />إنشاء حساب وإرسال دعوة</div>
      <form className="form-grid" onSubmit={createUser} style={{ marginTop: 14 }}>
        <div className="field"><label htmlFor="user-full-name">الاسم الكامل</label><input id="user-full-name" className="input" required maxLength={200} value={fullName} onChange={event => setFullName(event.target.value)} /></div>
        <div className="field"><label htmlFor="user-email">البريد الإلكتروني</label><input id="user-email" className="input" type="email" required maxLength={320} autoComplete="off" value={email} onChange={event => setEmail(event.target.value)} /></div>
        <div className="field"><label htmlFor="user-role">الدور</label><select id="user-role" className="input" value={role} onChange={event => setRole(event.target.value as SchoolRole)}>{roleOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></div>
        <div className="field" style={{ alignSelf: "end" }}><button className="btn btn-primary" type="submit" disabled={busy}><UserRoundCog size={16} />إرسال الدعوة</button></div>
      </form>
    </section>

    <section className="card panel">
      <div className="panel-heading">
        <div><div className="panel-title"><ShieldCheck size={17} style={{ verticalAlign: "middle", marginInlineEnd: 6 }} />الحسابات الحالية</div><div className="panel-subtitle">تغيير الدور والتفعيل يتم على الخادم، وتطبّق سياسات قاعدة البيانات الصلاحية عند كل طلب.</div></div>
      </div>
      {loading ? <div className="loading-line"><span className="spinner" />جارٍ تحميل الحسابات…</div> : !users.length ? <div className="empty-state">لا توجد حسابات لعرضها.</div> : <div className="table-wrap"><table className="data-table"><thead><tr><th>الاسم والبريد</th><th>الدور</th><th>الحالة</th><th>إعادة تعيين كلمة المرور</th></tr></thead><tbody>
        {users.map(user => <tr key={user.id}>
          <td><b>{user.full_name || "(دون اسم)"}</b><div className="stat-foot">{user.email || user.id}</div></td>
          <td><select className="input" value={user.role} disabled={busy} aria-label={`دور ${user.email || user.id}`} onChange={event => void updateUser(user, { role: event.target.value as SchoolRole })}>{roleOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select><div className="stat-foot">{roleLabel(user.role)}</div></td>
          <td><select className="input" value={String(user.active)} disabled={busy} aria-label={`حالة ${user.email || user.id}`} onChange={event => void updateUser(user, { active: event.target.value === "true" })}><option value="true">مفعّل</option><option value="false">غير مفعّل</option></select></td>
          <td><button type="button" className="btn btn-soft" disabled={busy || !user.email} onClick={() => void updateUser(user, { reset_password: true })}><KeyRound size={15} />إرسال رابط</button></td>
        </tr>)}
      </tbody></table></div>}
    </section>
  </>;
}
