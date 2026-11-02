import { useState, type FormEvent } from "react";
import { ArrowLeft, LockKeyhole, Mail } from "lucide-react";
import { useSchoolAuth } from "@/contexts/SchoolAuthContext";

export default function LoginPage() {
  const { signIn, error: authError } = useSchoolAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault(); setError(""); setBusy(true);
    try { await signIn(email, password); }
    catch (e) { setError(e instanceof Error ? e.message : "تعذّر تسجيل الدخول."); }
    finally { setBusy(false); }
  }
  return <main className="login-page" dir="rtl">
    <section className="login-aside"><div className="login-brand"><img src="/royal-school-mark.png" alt="شعار المدرسة الملكية" /><h1>المدرسة الملكية</h1><p>منصة موحّدة للإدارة المدرسية والمالية</p></div></section>
    <section className="login-form-side"><div className="login-card">
      <span className="section-kicker">بوابة الموظفين</span><h2>تسجيل الدخول</h2><p>أدخل بيانات الحساب الذي أنشأه مدير النظام.</p>
      <form onSubmit={submit} className="form-grid" style={{ gridTemplateColumns: "1fr" }}>
        <div className="field"><label htmlFor="email">البريد الإلكتروني</label><div style={{ position: "relative" }}><Mail size={17} style={{ position: "absolute", right: 12, top: 13, color: "#8c95a5" }} /><input className="input" id="email" type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} placeholder="name@school.edu" style={{ paddingRight: 40 }} /></div></div>
        <div className="field"><label htmlFor="password">كلمة المرور</label><div style={{ position: "relative" }}><LockKeyhole size={17} style={{ position: "absolute", right: 12, top: 13, color: "#8c95a5" }} /><input className="input" id="password" type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} placeholder="••••••••" style={{ paddingRight: 40 }} /></div></div>
        {(error || authError) && <div className="error-box" role="alert">{error || authError}</div>}
        <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? <span className="spinner" /> : <>دخول إلى النظام <ArrowLeft size={17} /></>}</button>
      </form>
      <div className="login-help">لا يوجد تسجيل ذاتي. يضيف المدير العام حسابات الموظفين في Supabase Authentication ثم يعيّن الدور ويفعّل الملف. إذا تعذر الدخول، راجع مسؤول النظام.</div>
    </div></section>
  </main>;
}
