import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { Activity, Banknote, BookOpen, BriefcaseBusiness, Building2, CalendarDays, CheckSquare, ChevronLeft, ClipboardCheck, FileBarChart2, GraduationCap, HardDrive, LayoutDashboard, LogOut, Menu, ReceiptText, School, Settings2, ShieldCheck, Users, UserRoundSearch, WalletCards, X } from "lucide-react";
import { useSchoolAuth } from "@/contexts/SchoolAuthContext";
import { useSchoolPeriod } from "@/contexts/SchoolPeriodContext";
import { roleLabel } from "@shared/roles";

export function notify(message: string) { window.dispatchEvent(new CustomEvent("royal-school-toast", { detail: message })); }
const navGroups = [
  { title: "الرئيسية", links: [{ href: "/", title: "لوحة المدرسة", icon: LayoutDashboard, permission: "dashboard" }] },
  { title: "القبول وملفات الطلبة", links: [
    { href: "/students", title: "الطلاب وملفاتهم", icon: GraduationCap, permission: "students" },
    { href: "/admissions", title: "طلبات القبول", icon: ClipboardCheck, permission: "admissions" },
    { href: "/classes", title: "الصفوف والشعب", icon: School, permission: "classes" },
    { href: "/promotions", title: "ترفيع الطلبة", icon: ChevronLeft, permission: "students" },
  ] },
  { title: "التعليم والإرشاد", links: [
    { href: "/teachers", title: "إدارة المعلمين", icon: BriefcaseBusiness, permission: "staff" },
    { href: "/staff", title: "الموظفون والرواتب", icon: BriefcaseBusiness, permission: "staff" },
    { href: "/academics", title: "المواد والدرجات والجداول", icon: BookOpen, permission: "academics" },
    { href: "/attendance", title: "الحضور والغياب", icon: CalendarDays, permission: "attendance" },
    { href: "/behavior", title: "السلوك والإرشاد", icon: Activity, permission: "attendance" },
    { href: "/certificates", title: "الإفادات والبطاقات", icon: CheckSquare, permission: "students" },
  ] },
  { title: "المالية", links: [
    { href: "/finance", title: "مالية الطلاب", icon: Banknote, permission: "fin_students" },
    { href: "/expenses", title: "المصروفات الشهرية", icon: ReceiptText, permission: "expenses" },
    { href: "/reports", title: "التقارير المالية", icon: FileBarChart2, permission: "reports" },
  ] },
    { title: "إدارة النظام", links: [
    { href: "/users", title: "المستخدمون والصلاحيات", icon: ShieldCheck, permission: "users" },
    { href: "/settings", title: "إعدادات المدرسة", icon: Settings2, permission: "settings" },
    { href: "/backups", title: "النسخ الاحتياطي", icon: HardDrive, permission: "users" },
  ] },
];
const routeTitles: Record<string, string> = Object.fromEntries(navGroups.flatMap(group => group.links.map(link => [link.href, link.title])));

export function SchoolShell({ children }: { children: ReactNode }) {
  const auth = useSchoolAuth(); const [path, setLocation] = useLocation(); const period = useSchoolPeriod(); const [open, setOpen] = useState(false); const [toasts, setToasts] = useState<Array<{ id: number; text: string }>>([]);
  useEffect(() => { setOpen(false); }, [path]);
  useEffect(() => {
    const handler = (event: Event) => { const text = (event as CustomEvent<string>).detail; const id = Date.now() + Math.random(); setToasts(items => [...items, { id, text }]); window.setTimeout(() => setToasts(items => items.filter(item => item.id !== id)), 3800); };
    window.addEventListener("royal-school-toast", handler); return () => window.removeEventListener("royal-school-toast", handler);
  }, []);
  const initial = (auth.profile?.full_name || auth.user?.email || "م").slice(0, 1);
  return <div className="shell" dir="rtl">
    <div className={`mobile-overlay ${open ? "show" : ""}`} onClick={() => setOpen(false)} />
    <aside className={`sidebar ${open ? "open" : ""}`}>
      <div className="brand"><img className="brand-mark" src="/royal-school-mark.png" alt="" /><div><div className="brand-title">المدرسة الملكية</div><div className="brand-caption">نظام الإدارة المدرسية</div></div><button className="btn-icon mobile-menu" aria-label="إغلاق القائمة" onClick={() => setOpen(false)}><X size={18} /></button></div>
      <nav className="nav-area" aria-label="التنقل الرئيسي">
        {navGroups.map(group => {
          const links = group.links.filter(link => !link.permission || auth.can(link.permission));
          if (!links.length) return null;
          return <div className="nav-group" key={group.title}><div className="nav-group-title">{group.title}</div>{links.map(link => { const Icon = link.icon; const active = path === link.href || (link.href === "/" && path.startsWith("/period/")) || (link.href === "/academics" && path.startsWith("/academics")); return <Link href={link.href} key={link.href} className={`nav-link ${active ? "active" : ""}`}><Icon size={17} strokeWidth={1.8} /><span>{link.title}</span></Link>; })}</div>;
        })}
      </nav>
      <div className="sidebar-footer">نسخة المدرسة · صلاحيات مُدارة من قاعدة البيانات</div>
    </aside>
    <div className="main-area">
      <header className="topbar">
        <button className="btn-icon mobile-menu" aria-label="فتح القائمة" onClick={() => setOpen(true)}><Menu size={19} /></button>
        <span className="topbar-title">{path==="/period/morning"||path==="/period/evening"?`لوحة ${period.shift??"الفترة"}`:routeTitles[path] || "المدرسة الملكية"}</span>{period.shift&&path!=="/"&&<button type="button" className="btn btn-soft current-period-button" onClick={()=>{period.setShift(null);setLocation("/");}}>الفترة الحالية: {period.shift} · تغيير الفترة</button>}<span className="topbar-spacer" />
        <div className="user-chip"><span className="user-avatar">{initial}</span><div><div className="user-name">{auth.profile?.full_name || auth.user?.email}</div><div className="user-role">{roleLabel(auth.profile?.role)}</div></div></div>
        <button className="btn-icon" aria-label="تسجيل الخروج" title="تسجيل الخروج" onClick={() => auth.signOut().catch(error => notify(error.message))}><LogOut size={17} /></button>
      </header>
      <main className="content">{children}</main>
    </div>
    <div className="toast-root" role="status" aria-live="polite">{toasts.map(toast => <div className="toast-item" key={toast.id}>{toast.text}</div>)}</div>
  </div>;
}
