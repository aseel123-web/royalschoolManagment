import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Session, SupabaseClient, User } from "@supabase/supabase-js";
import { getPublicSchoolConfig, getSchoolClient } from "@/lib/supabase";
import { getRolePermissions, SCHOOL_ROLES, type SchoolRole } from "@shared/roles";

export type SchoolProfile = { id: string; full_name: string | null; role: SchoolRole; active: boolean };
type AuthState = {
  client: SupabaseClient | null;
  configStatus: "loading" | "ready" | "missing";
  session: Session | null;
  user: User | null;
  profile: SchoolProfile | null;
  permissions: string[];
  loading: boolean;
  error: string;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  reloadProfile: () => Promise<void>;
  can: (permission: string) => boolean;
};
const Context = createContext<AuthState | null>(null);

export function SchoolAuthProvider({ children }: { children: ReactNode }) {
  const [client, setClient] = useState<SupabaseClient | null>(null);
  const [configStatus, setConfigStatus] = useState<AuthState["configStatus"]>("loading");
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<SchoolProfile | null>(null);
  const [permissions, setPermissions] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadProfile = useCallback(async (api: SupabaseClient, current: Session | null) => {
    if (!current) { setProfile(null); setPermissions([]); return; }
    const p = await api.from("profiles").select("id,full_name,role,active").eq("id", current.user.id).maybeSingle();
    if (p.error) throw new Error(`تعذّر التحقق من صلاحية الحساب: ${p.error.message}`);
    if (!p.data || !p.data.active) {
      // A newly invited user must keep the temporary Supabase session long
      // enough to choose a password on the public completion route. This route
      // never grants application permissions; all other inactive sessions sign out.
      const completingAuth = typeof window !== "undefined" && window.location.pathname === "/auth/complete";
      if (!completingAuth) await api.auth.signOut();
      setProfile(null); setPermissions([]); setError("الحساب غير مفعّل. يرجى مراجعة المدير العام.");
      return;
    }
    if (!SCHOOL_ROLES.includes(p.data.role as SchoolRole)) {
      await api.auth.signOut();
      setProfile(null); setPermissions([]);
      setError("دور الحساب غير معروف. يرجى مراجعة المدير العام.");
      return;
    }
    setProfile(p.data as SchoolProfile);
    setPermissions(getRolePermissions(p.data.role));
    setError("");
  }, []);

  useEffect(() => {
    let mounted = true;
    let unsubscribe: (() => void) | undefined;
    (async () => {
      setLoading(true);
      const config = await getPublicSchoolConfig();
      if (!mounted) return;
      if (!config.configured) { setConfigStatus("missing"); setLoading(false); return; }
      const api = await getSchoolClient();
      if (!mounted) return;
      if (!api) { setConfigStatus("missing"); setLoading(false); return; }
      setClient(api); setConfigStatus("ready");
      const { data, error: sessionError } = await api.auth.getSession();
      if (!mounted) return;
      if (sessionError) setError(`تعذّر استعادة جلسة الدخول: ${sessionError.message}`);
      setSession(data.session);
      try { await loadProfile(api, data.session); }
      catch (e) { setError(e instanceof Error ? e.message : "تعذّر التحقق من الحساب."); }
      setLoading(false);
      const { data: listener } = api.auth.onAuthStateChange((_event, next) => {
        if (!mounted) return;
        setSession(next);
        if (!next) { setProfile(null); setPermissions([]); setLoading(false); return; }
        queueMicrotask(() => loadProfile(api, next).catch(e => setError(e instanceof Error ? e.message : "تعذّر التحقق من الحساب.")));
      });
      unsubscribe = () => listener.subscription.unsubscribe();
    })().catch(e => { if (mounted) { setError(e instanceof Error ? e.message : "تعذّر الاتصال بخدمة تسجيل الدخول."); setLoading(false); } });
    return () => { mounted = false; unsubscribe?.(); };
  }, [loadProfile]);

  const signIn = useCallback(async (email: string, password: string) => {
    if (!client) throw new Error("إعداد Supabase غير مكتمل.");
    setError("");
    const result = await client.auth.signInWithPassword({ email: email.trim(), password });
    if (result.error) throw new Error("تعذّر تسجيل الدخول. تحقق من البريد وكلمة المرور أو حالة الحساب.");
    setSession(result.data.session);
    await loadProfile(client, result.data.session);
  }, [client, loadProfile]);
  const signOut = useCallback(async () => {
    if (client) {
      const result = await client.auth.signOut();
      if (result.error) throw new Error("تعذّر إنهاء الجلسة بأمان.");
    }
    setSession(null); setProfile(null); setPermissions([]);
  }, [client]);
  const reloadProfile = useCallback(async () => { if (client) await loadProfile(client, session); }, [client, loadProfile, session]);
  const value = useMemo<AuthState>(() => ({ client, configStatus, session, user: session?.user ?? null, profile, permissions, loading, error, signIn, signOut, reloadProfile, can: permission => permissions.includes(permission) }), [client, configStatus, session, profile, permissions, loading, error, signIn, signOut, reloadProfile]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useSchoolAuth() {
  const value = useContext(Context);
  if (!value) throw new Error("useSchoolAuth must be used inside SchoolAuthProvider");
  return value;
}
