import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Express, Request, Response } from "express";
import { buildAuthRedirectUrl } from "./authRedirect";
import { SCHOOL_ROLES, type SchoolRole } from "@shared/roles";

type ProfileRow = {
  id: string;
  full_name: string | null;
  role: SchoolRole;
  active: boolean;
  created_at?: string;
};

export type AdminClients = {
  authClient: SupabaseClient;
  serviceClient: SupabaseClient;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function createClients(): AdminClients | null {
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !anonKey || !serviceRoleKey) return null;

  return {
    authClient: createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    }),
    serviceClient: createClient(url, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    }),
  };
}

function jsonError(res: Response, status: number, message: string) {
  res.status(status).json({ error: message });
}

export async function requireGeneralManager(req: Request, res: Response): Promise<{
  clients: AdminClients;
  userId: string;
} | null> {
  const clients = createClients();
  if (!clients) {
    jsonError(res, 503, "إدارة المستخدمين غير مهيأة على الخادم. أضف مفتاح Supabase الإداري إلى الأسرار الخادمية.");
    return null;
  }

  const authorization = req.header("authorization") ?? "";
  const match = /^Bearer\s+([^\s]+)$/i.exec(authorization);
  if (!match) {
    jsonError(res, 401, "يلزم تسجيل الدخول من جديد.");
    return null;
  }

  const { data: authData, error: authError } = await clients.authClient.auth.getUser(match[1]);
  if (authError || !authData.user) {
    jsonError(res, 401, "جلسة الدخول غير صالحة أو منتهية.");
    return null;
  }

  const { data: profile, error: profileError } = await clients.serviceClient
    .from("profiles")
    .select("role,active")
    .eq("id", authData.user.id)
    .maybeSingle();
  if (profileError) {
    jsonError(res, 503, "تعذّر التحقق من صلاحية المدير العام.");
    return null;
  }
  if (!profile?.active || profile.role !== "general_manager") {
    jsonError(res, 403, "ليس لديك صلاحية إدارة حسابات المستخدمين.");
    return null;
  }

  return { clients, userId: authData.user.id };
}

async function listAllAuthUsers(client: SupabaseClient) {
  const users: Array<{ id: string; email?: string; created_at?: string }> = [];
  for (let page = 1; page <= 10; page += 1) {
    const { data, error } = await client.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    users.push(...data.users.map(user => ({ id: user.id, email: user.email, created_at: user.created_at })));
    if (data.users.length < 1000) break;
  }
  return users;
}

function isSchoolRole(value: unknown): value is SchoolRole {
  return typeof value === "string" && SCHOOL_ROLES.includes(value as SchoolRole);
}

export function registerSchoolAdminRoutes(app: Express) {
  app.get("/api/admin/users", async (req, res) => {
    const access = await requireGeneralManager(req, res);
    if (!access) return;
    try {
      const [{ data: profiles, error: profilesError }, authUsers] = await Promise.all([
        access.clients.serviceClient
          .from("profiles")
          .select("id,full_name,role,active,created_at")
          .order("created_at", { ascending: false }),
        listAllAuthUsers(access.clients.serviceClient),
      ]);
      if (profilesError) {
        jsonError(res, 503, "تعذّر تحميل حسابات المستخدمين.");
        return;
      }
      const authById = new Map(authUsers.map(user => [user.id, user]));
      const users = ((profiles ?? []) as ProfileRow[]).map(profile => ({
        id: profile.id,
        email: authById.get(profile.id)?.email ?? null,
        full_name: profile.full_name,
        role: profile.role,
        active: profile.active,
        created_at: profile.created_at ?? authById.get(profile.id)?.created_at ?? null,
      }));
      res.set("Cache-Control", "no-store").json({ users });
    } catch {
      jsonError(res, 503, "تعذّر تحميل حسابات المستخدمين من Supabase.");
    }
  });

  app.post("/api/admin/users", async (req, res) => {
    const access = await requireGeneralManager(req, res);
    if (!access) return;
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const fullName = typeof req.body?.full_name === "string" ? req.body.full_name.trim().slice(0, 200) : "";
    const role = req.body?.role;
    if (!EMAIL_PATTERN.test(email) || email.length > 320 || !fullName || !isSchoolRole(role)) {
      jsonError(res, 400, "أدخل بريدًا إلكترونيًا واسمًا ودورًا صحيحًا.");
      return;
    }

    const redirectTo = buildAuthRedirectUrl(process.env.SUPABASE_AUTH_REDIRECT_URL, "invite");
    if (!redirectTo) {
      jsonError(res, 503, "إرسال الدعوات يحتاج إعداد SUPABASE_AUTH_REDIRECT_URL على الخادم لمسار /auth/complete وإضافته إلى قائمة Redirect URLs في Supabase.");
      return;
    }

    try {
      // Supabase sends the invitation/reset flow; no password is accepted, returned or logged.
      const { data, error } = await access.clients.serviceClient.auth.admin.inviteUserByEmail(email, {
        data: { full_name: fullName },
        redirectTo,
      });
      if (error || !data.user) {
        jsonError(res, 400, "تعذّر إرسال دعوة الحساب. تحقق من إعداد البريد أو من وجود حساب بهذا البريد.");
        return;
      }

      const { error: updateError } = await access.clients.serviceClient
        .from("profiles")
        .update({ full_name: fullName, role, active: false })
        .eq("id", data.user.id);
      if (updateError) {
        jsonError(res, 503, "أُنشئ الحساب لكن تعذّر تعيين دوره؛ اتركه غير مفعّل وراجع إعداد الملف من لوحة Supabase.");
        return;
      }
      res.status(201).json({
        user: { id: data.user.id, email: data.user.email, full_name: fullName, role, active: false },
        message: "أُرسلت دعوة الحساب. يبقى الحساب غير مفعّل حتى يفعّله المدير العام.",
      });
    } catch {
      jsonError(res, 503, "تعذّر إنشاء الحساب عبر Supabase.");
    }
  });

  app.patch("/api/admin/users/:id", async (req, res) => {
    const access = await requireGeneralManager(req, res);
    if (!access) return;
    const id = req.params.id;
    if (!UUID_PATTERN.test(id)) {
      jsonError(res, 400, "معرّف المستخدم غير صالح.");
      return;
    }

    const { role, active, reset_password: resetPassword } = req.body ?? {};
    const updates: Partial<Pick<ProfileRow, "role" | "active">> = {};
    if (role !== undefined) {
      if (!isSchoolRole(role)) {
        jsonError(res, 400, "الدور المحدد غير صالح.");
        return;
      }
      updates.role = role;
    }
    if (active !== undefined) {
      if (typeof active !== "boolean") {
        jsonError(res, 400, "حالة الحساب غير صالحة.");
        return;
      }
      updates.active = active;
    }
    if (resetPassword !== undefined && typeof resetPassword !== "boolean") {
      jsonError(res, 400, "طلب إعادة تعيين كلمة المرور غير صالح.");
      return;
    }
    if (!Object.keys(updates).length && resetPassword !== true) {
      jsonError(res, 400, "لا يوجد تغيير صالح لتنفيذه.");
      return;
    }

    try {
      const { data: target, error: targetError } = await access.clients.serviceClient
        .from("profiles")
        .select("id,role,active")
        .eq("id", id)
        .maybeSingle();
      if (targetError || !target) {
        jsonError(res, 404, "حساب المستخدم غير موجود.");
        return;
      }

      const nextRole = updates.role ?? target.role;
      const nextActive = updates.active ?? target.active;
      if (target.role === "general_manager" && (!nextActive || nextRole !== "general_manager")) {
        const { count, error: countError } = await access.clients.serviceClient
          .from("profiles")
          .select("id", { count: "exact", head: true })
          .eq("role", "general_manager")
          .eq("active", true);
        if (countError || (count ?? 0) <= 1) {
          jsonError(res, 409, "لا يمكن تعطيل أو خفض صلاحية آخر مدير عام مفعّل.");
          return;
        }
      }
      if (id === access.userId && (!nextActive || nextRole !== "general_manager")) {
        jsonError(res, 409, "لا يمكن خفض دور حساب المدير العام الحالي أو تعطيله من الجلسة نفسها.");
        return;
      }

      if (Object.keys(updates).length) {
        const { error } = await access.clients.serviceClient.from("profiles").update(updates).eq("id", id);
        if (error) {
          jsonError(res, 503, "تعذّر حفظ الدور أو حالة الحساب.");
          return;
        }
      }

      if (resetPassword === true) {
        const { data: userData, error: userError } = await access.clients.serviceClient.auth.admin.getUserById(id);
        if (userError || !userData.user?.email) {
          jsonError(res, 404, "تعذّر العثور على البريد المرتبط بالحساب لإعادة التعيين.");
          return;
        }
        const redirectTo = buildAuthRedirectUrl(process.env.SUPABASE_AUTH_REDIRECT_URL, "recovery");
        if (!redirectTo) {
          jsonError(res, 503, "إعادة التعيين تحتاج إعداد SUPABASE_AUTH_REDIRECT_URL على الخادم لمسار /auth/complete وإضافته إلى قائمة Redirect URLs في Supabase.");
          return;
        }
        const { error } = await access.clients.authClient.auth.resetPasswordForEmail(userData.user.email, { redirectTo });
        if (error) {
          jsonError(res, 503, "تعذّر إرسال رسالة إعادة تعيين كلمة المرور.");
          return;
        }
      }
      res.set("Cache-Control", "no-store").json({
        ok: true,
        message: resetPassword === true ? "أُرسلت رسالة إعادة تعيين كلمة المرور." : "تم تحديث الحساب.",
      });
    } catch {
      jsonError(res, 503, "تعذّر تنفيذ إجراء إدارة الحساب.");
    }
  });
}
