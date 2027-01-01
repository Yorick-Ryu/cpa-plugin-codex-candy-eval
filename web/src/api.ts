import { BASE, AuthError, createManagementAPI } from "../../internal/plugin/web/transport.js";
export { BASE, AuthError };

function panelValue(name: string): any {
  try {
    const raw = localStorage.getItem(name);
    const prefix = /^enc::v([12])::/.exec(raw || "");
    if (!prefix) return JSON.parse(raw || "null");
    const scopes = {
      1: [location.host + "|" + navigator.userAgent],
      2: [location.host, "v2|" + location.host],
    }[Number(prefix[1]) as 1 | 2];
    const bytes = Uint8Array.from(atob(raw!.slice(prefix[0].length)), (c) => c.charCodeAt(0));
    for (const scope of scopes) {
      const secret = new TextEncoder().encode("cli-proxy-api-webui::secure-storage|" + scope);
      const decoded = bytes.map((byte, i) => byte ^ secret[i % secret.length]);
      try {
        return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decoded));
      } catch (_) {}
    }
  } catch (_) {}
  return null;
}

export const HOST_SESSION = "__omcpa_host_session__";
export const hostSession = () => {
  try { return new URL(location.href).pathname.includes("/api/v1/plugin-host/"); } catch { return false; }
};
export const KEY_STORE = "omcpa-codex-candy-eval.key";
let sessionKey = "";
const transport = createManagementAPI(() => sessionKey === HOST_SESSION ? null : sessionKey);
export const api = transport.request;
export const setSessionKey = (value: string) => {
  transport.reset();
  sessionKey = value;
};
export function initialKey(): string {
  if (hostSession()) return HOST_SESSION;
  try {
    const key = panelValue("cli-proxy-auth")?.state?.managementKey;
    if (typeof key === "string" && key.trim()) return key.trim();
  } catch {}
  try {
    return sessionStorage.getItem(KEY_STORE) || "";
  } catch {
    return "";
  }
}
