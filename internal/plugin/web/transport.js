"use strict";

const PLUGIN_ID = "omcpa-codex-candy-eval";
const BASE = `/v8/management/plugin-routes/${PLUGIN_ID}/plugins/${PLUGIN_ID}`;
class AuthError extends Error {}

function cpampHost() {
  try {
    const host = window.parent !== window ? window.parent.__CPAMP_PLUGIN_HOST__ : null;
    return host?.version === 1 && typeof host.getBridgeContext === "function" && typeof host.request === "function" ? host : null;
  } catch (_) {
    return null;
  }
}

function cpampBridge() {
  const host = cpampHost();
  if (!host) return null;
  try {
    const context = host.getBridgeContext(window);
    return typeof context?.pluginRouteBase === "string" && context.pluginRouteBase ? { host, context } : null;
  } catch (_) {
    return null;
  }
}

// OMC projects location.pathname onto CPA paths; href keeps the host mount.
function isOMCHost() {
  try { return new URL(location.href).pathname.includes("/api/v1/plugin-host/"); } catch { return false; }
}

// The bridge accepts the parent-provided route key, never the management key.
async function bridgeRequest(bridge, path, { method = "GET", body, signal }) {
  const suffix = path.slice(BASE.length);
  const request = { target: "route", method, timeoutMs: 30000 };
  if (signal) request.signal = signal;
  if (body !== undefined) {
    request.headers = { "Content-Type": "application/json" };
    request.body = JSON.stringify(body);
  }
  const invoke = (base) => bridge.host.request(window, {
    ...request, path: base.replace(/\/$/, "") + suffix,
  });
  let response = await invoke(bridge.context.pluginRouteBase);
  if (method === "GET" && response.status === 409 &&
      ["plugin_generation_mismatch", "plugin_artifact_mismatch", "runtime_changed"].includes(response.errorCode) &&
      typeof bridge.host.refreshBridge === "function") {
    const generation = bridge.context.runtimeGeneration;
    const refreshed = await bridge.host.refreshBridge(window, generation == null ? undefined : { observedGeneration: generation });
    signal?.throwIfAborted();
    if (refreshed?.status === "updated" && refreshed.bridge?.pluginRouteBase) {
      response = await invoke(refreshed.bridge.pluginRouteBase);
    }
  }
  return response;
}

function pluginHeaders(data) {
  const plugin = Array.isArray(data.plugins) && data.plugins.find((item) => item?.id === PLUGIN_ID);
  const generation = plugin?.runtime_generation;
  if (!plugin?.registered || plugin.effective_enabled !== true || plugin.fused ||
      !(typeof generation === "string" || Number.isSafeInteger(generation)) ||
      !/^[1-9]\d{0,19}$/.test(generation) || BigInt(generation) > 18446744073709551615n) {
    throw new Error("糖果插件未启用或运行版本无效，请刷新后重试。");
  }
  const headers = { "X-CPA-Plugin-Generation": String(generation) };
  const sha = plugin.artifact_sha256;
  if (sha != null && sha !== "") {
    if (typeof sha !== "string" || !/^[a-f0-9]{64}$/i.test(sha)) throw new Error("糖果插件文件摘要无效。");
    headers["X-CPA-Plugin-SHA256"] = sha;
  }
  return headers;
}

// A null key delegates authentication to the host session or bridge.
function createManagementAPI(currentKey) {
  let identity;
  const reset = () => { identity = undefined; };

  async function send(path, key, { method = "GET", body, signal } = {}, assertions = {}) {
    const timeout = AbortSignal.timeout(30000);
    const headers = { ...assertions };
    if (key !== null) headers.Authorization = "Bearer " + key;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let response, text;
    try {
      const bridge = key === null && path.startsWith(BASE + "/") && cpampBridge();
      if (bridge) {
        response = await bridgeRequest(bridge, path, { method, body, signal });
        text = response.body || "";
      } else {
        if (key === null && !isOMCHost()) throw new AuthError("面板登录已过期，请返回面板重新登录。");
        response = await fetch(path, {
          method, headers, cache: "no-store", credentials: "same-origin", redirect: "error",
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        text = await response.text();
      }
    } catch (error) {
      if (signal?.aborted || error instanceof AuthError) throw error;
      if (error?.code === "unauthorized_caller" && key === currentKey()) throw new AuthError("面板登录已过期，请返回面板重新登录。");
      throw new Error(error.name === "TimeoutError" || error.code === "request_timeout" ? "连接超时，请稍后重试。" : "无法连接 CPA，请检查网络后重试。");
    }
    let data;
    try { data = JSON.parse(text); } catch {}
    if (response.status === 401 && key === currentKey()) {
      reset();
      throw new AuthError(key === null ? "面板登录已过期，请返回面板重新登录。" : "管理密钥无效，请重新输入。");
    }
    if (!response.ok) {
      const code = data?.error;
      const reason = typeof code === "string" ? code : code?.message;
      throw Object.assign(new Error(String(reason || data?.message || text || "HTTP " + response.status).slice(0, 500)), { status: response.status, code });
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("服务器返回了无效数据，请稍后重试。");
    return data;
  }

  /** @param {string} path
   *  @param {{ method?: string, body?: unknown, signal?: AbortSignal }} options */
  async function request(path, options = {}) {
    if (!path.startsWith("/v8/management/")) throw new Error("不支持的管理接口。");
    const key = currentKey();
    if (!path.startsWith(BASE + "/") || (key === null && cpampBridge())) return send(path, key, options);
    for (let attempt = 0; ; attempt++) {
      // Discovery is shared by concurrent requests, independent of their abort signals.
      const pending = identity ??= send("/v8/management/plugins", key).then(pluginHeaders);
      let assertions;
      try {
        assertions = await pending;
      } catch (error) {
        if (identity === pending) reset();
        throw error;
      }
      options.signal?.throwIfAborted();
      if (pending !== identity || key !== currentKey()) throw new Error("插件或登录状态已更新，请重试。");
      try {
        return await send(path, key, options, assertions);
      } catch (error) {
        if (error.status === 409 && (error.code === "plugin_generation_mismatch" || error.code === "plugin_artifact_mismatch")) {
          if (identity === pending) reset();
          if ((options.method ?? "GET") === "GET" && attempt === 0 && key === currentKey()) continue;
          throw Object.assign(new Error("糖果插件已更新，请刷新后重试。"), { status: error.status, code: error.code });
        }
        throw error;
      }
    }
  }
  return { request, reset };
}

// React bundles this module. The classic page loads it as a script before app.js.
if (typeof module !== "undefined") module.exports = { BASE, AuthError, createManagementAPI, cpampBridge, isOMCHost };
