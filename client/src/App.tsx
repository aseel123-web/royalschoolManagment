import { Route, Switch, Redirect, useLocation } from "wouter";
import { SchoolAuthProvider, useSchoolAuth } from "@/contexts/SchoolAuthContext";
import { SchoolPeriodProvider } from "@/contexts/SchoolPeriodContext";
import LoginPage from "@/pages/LoginPage";
import AuthCompletionPage from "@/pages/AuthCompletionPage";
import SchoolApp from "@/pages/SchoolApp";
import { LoaderCircle } from "lucide-react";

const protectedPaths = ["/", "/period/morning", "/period/evening", "/students", "/staff", "/teachers", "/classes", "/admissions", "/attendance", "/behavior", "/academics", "/finance", "/expenses", "/reports", "/users", "/settings", "/backups", "/promotions", "/certificates"];
function AppRoutes() {
  const auth = useSchoolAuth();
  const [path] = useLocation();
  if (auth.loading || auth.configStatus === "loading") return <div className="loading-line" style={{ minHeight: "100vh", justifyContent: "center" }}><LoaderCircle className="spinner" /> جارٍ تهيئة جلسة المدرسة…</div>;
  if (auth.configStatus === "missing") return <section className="login-page"><div className="login-form-side"><div className="login-card"><img src="/royal-school-mark.png" alt="شعار المدرسة الملكية" style={{ width: 76, height: 76, objectFit: "contain" }} /><h2>الاتصال غير مهيأ</h2><p>لم يتم تحميل إعدادات Supabase اللازمة لتسجيل الدخول. أعد تشغيل الخدمة بعد إعداد المتغيرات المحمية، ثم أعد تحميل الصفحة.</p><div className="notice-box">لا تُدخل أي مفتاح إداري هنا. يتطلب التطبيق عنوان المشروع ومفتاح anon العام فقط، وتُفرض الصلاحيات من قاعدة البيانات.</div></div></div></section>;
  if (path === "/auth/complete") return <AuthCompletionPage />;
  if (!auth.session || !auth.profile) {
    if (path !== "/login") return <Redirect to="/login" />;
    return <LoginPage />;
  }
  if (path === "/login") return <Redirect to="/" />;
  return <Switch>
    {protectedPaths.map(route => <Route key={route} path={route} component={SchoolApp} />)}
    <Route><div className="content"><h1 className="page-title">الصفحة غير موجودة</h1><a className="btn btn-primary" href="/">العودة إلى لوحة المدرسة</a></div></Route>
  </Switch>;
}
export default function App() { return <SchoolAuthProvider><SchoolPeriodProvider><AppRoutes /></SchoolPeriodProvider></SchoolAuthProvider>; }
