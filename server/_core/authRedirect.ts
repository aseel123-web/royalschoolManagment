export type AuthRedirectFlow = "invite" | "recovery";

/**
 * Builds a server-controlled Supabase redirect URL. The configured base must be
 * the exact /auth/complete route; only https origins or localhost over http are
 * accepted so invite/reset links cannot be redirected to arbitrary websites.
 */
export function buildAuthRedirectUrl(
  configuredUrl: string | undefined,
  flow: AuthRedirectFlow,
): string | null {
  if (!configuredUrl?.trim()) return null;

  try {
    const url = new URL(configuredUrl.trim());
    const isLocalHttp = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      (url.protocol !== "https:" && !isLocalHttp) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname.replace(/\/$/, "") !== "/auth/complete"
    ) {
      return null;
    }
    url.searchParams.set("flow", flow);
    return url.toString();
  } catch {
    return null;
  }
}
