import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export type PublicSchoolConfig = {
  configured: boolean;
  url: string;
  anonKey: string;
};

let configPromise: Promise<PublicSchoolConfig> | undefined;
let clientPromise: Promise<SupabaseClient | null> | undefined;

export function getPublicSchoolConfig() {
  if (!configPromise) {
    configPromise = fetch("/api/school/config", { credentials: "same-origin", cache: "no-store" })
      .then(async response => {
        if (!response.ok) throw new Error("تعذّر تحميل إعداد اتصال المدرسة.");
        return (await response.json()) as PublicSchoolConfig;
      })
      .catch(() => ({ configured: false, url: "", anonKey: "" }));
  }
  return configPromise;
}

export function getSchoolClient() {
  if (!clientPromise) {
    clientPromise = getPublicSchoolConfig().then(config =>
      config.configured && config.url && config.anonKey
        ? createClient(config.url, config.anonKey, {
            auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
          })
        : null,
    );
  }
  return clientPromise;
}

export function resetSchoolClientForTests() {
  configPromise = undefined;
  clientPromise = undefined;
}
