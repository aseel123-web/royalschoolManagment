import { useState, type FormEvent } from "react";
import { ArrowLeft, KeyRound, LockKeyhole } from "lucide-react";
import { useSchoolAuth } from "@/contexts/SchoolAuthContext";

export default function AuthCompletionPage() {
  const auth = useSchoolAuth();
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [complete, setComplete] = useState(false);
  const flow = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("flow") : null;
  const heading = flow === "recovery" ? "إعادة تعيين كلمة المرور" : "إنشاء كلمة المرور";

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (password.length < 8) {
      setError("يجب أن تتكون كلمة المرور من 8 أحرف أو أكثر.");
      return;
    }
    if (password !== confirmation) {
      setError("كلمتا المرور غير متطابقتين.");
      return;
    }
    if (!auth.client || !auth.session) {
      setError("رابط الدعوة غير صالح أو منتهي. اطلب من المدير العام إرسال دعوة أو رابط جديد.");
      return;
    }

    setBusy(true);
    try {
      const { error: updateError } = await auth.client.auth.updateUser({ password });
      if (updateError) throw updateError;
      // The invite session is temporary. Sign out locally so the new user must
      // enter their email and chosen password through the normal login screen.
      await auth.client.auth.signOut().catch(() => undefined);
      setPassword("");
      setConfirmation("");
      setComplete(true);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "تعذّر حفظ كلمة المرور.";
      setError(`تعذّر حفظ كلمة المرور. ${message}`);
    } finally {
      setBusy(false);
    }
  }

  return <main className="login-page" dir="rtl">
    <section className="login-aside"><div className="login-brand"><img src="/royal-school-mark.png" alt="شعار المدرسة الملكية" /><h1>المدرسة الملكية</h1><p>إعداد آمن لكلمة مرور الحساب</p></div></section>
    <section className="login-form-side"><div className="login-card">
      <span className="section-kicker"><KeyRound size={15} style={{ verticalAlign: "middle", marginInlineEnd: 5 }} />تفعيل الحساب</span>
      <h2>{complete ? "تم حفظ كلمة المرور" : heading}</h2>
      {complete ? <>
        <div className="notice-box" role="status" style={{ marginTop: 14 }}>
          أصبحت كلمة المرور جاهزة. سجّل الدخول بالبريد الإلكتروني وكلمة المرور التي اخترتها. إذا كان هذا حسابًا جديدًا، يجب أن يفعّله المدير العام أولًا.
        </div>
        <a className="btn btn-primary" href="/login" style={{ marginTop: 16 }}>الانتقال إلى تسجيل الدخول <ArrowLeft size={17} /></a>
      </> : <>
        <p>اختر كلمة مرور خاصة بك، ثم استخدم بريد الدعوة وكلمة المرور للدخول.</p>
        {!auth.session ? <>
          <div className="error-box" role="alert" style={{ marginTop: 14 }}>
            لا توجد جلسة دعوة صالحة. قد يكون الرابط منتهيًا أو لم يُعَد توجيهه إلى الموقع. اطلب من المدير العام إعادة إرسال الدعوة أو رابط تعيين كلمة المرور.
          </div>
          <a className="btn btn-soft" href="/login" style={{ marginTop: 14 }}>العودة إلى تسجيل الدخول</a>
        </> : <form onSubmit={submit} className="form-grid" style={{ gridTemplateColumns: "1fr", marginTop: 14 }}>
          <div className="field"><label htmlFor="new-password">كلمة المرور الجديدة</label><div style={{ position: "relative" }}><LockKeyhole size={17} style={{ position: "absolute", right: 12, top: 13, color: "#8c95a5" }} /><input className="input" id="new-password" type="password" autoComplete="new-password" minLength={8} required value={password} onChange={event => setPassword(event.target.value)} placeholder="8 أحرف أو أكثر" style={{ paddingRight: 40 }} /></div></div>
          <div className="field"><label htmlFor="confirm-password">تأكيد كلمة المرور</label><input className="input" id="confirm-password" type="password" autoComplete="new-password" minLength={8} required value={confirmation} onChange={event => setConfirmation(event.target.value)} /></div>
          {error && <div className="error-box" role="alert">{error}</div>}
          <div className="notice-box">بعد حفظ كلمة المرور، قد يحتاج المدير العام إلى تفعيل الحساب قبل أول دخول.</div>
          <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? <span className="spinner" /> : "حفظ كلمة المرور"}</button>
        </form>}
      </>}
    </div></section>
  </main>;
}
