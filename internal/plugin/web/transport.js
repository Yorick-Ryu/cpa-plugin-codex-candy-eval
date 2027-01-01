"use strict";

const PLUGIN_ID = "omcpa-codex-candy-eval";
const BASE = `/v8/management/plugin-routes/${PLUGIN_ID}/plugins/${PLUGIN_ID}`;
class AuthError extends Error {}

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

// A null key means that OMCPA authenticates management requests via its session.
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
      response = await fetch(path, {
        method, headers, cache: "no-store", credentials: "same-origin",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      text = await response.text();
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new Error(error.name === "TimeoutError" ? "连接超时，请稍后重试。" : "无法连接 CPA，请检查网络后重试。");
    }
    let data;
    try { data = JSON.parse(text); } catch {}
    if (response.status === 401 && path !== "/v1/models" && key === currentKey()) {
      reset();
      throw new AuthError(key === null ? "面板登录已过期，请返回 OMCPA 重新登录。" : "管理密钥无效，请重新输入。");
    }
    if (!response.ok) {
      const code = data?.error;
      const reason = typeof code === "string" ? code : code?.message;
      throw Object.assign(new Error(String(reason || text || "HTTP " + response.status).slice(0, 500)), { status: response.status, code });
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("服务器返回了无效数据，请稍后重试。");
    return data;
  }

  /** @param {string} path
   *  @param {{ method?: string, body?: unknown, apiKey?: string, signal?: AbortSignal }} options */
  async function request(path, options = {}) {
    if (path === "/v1/models") return send(path, options.apiKey ?? "", options);
    if (!path.startsWith("/v8/management/")) throw new Error("不支持的管理接口。");
    const key = currentKey();
    if (!path.startsWith(BASE + "/")) return send(path, key, options);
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
if (typeof module !== "undefined") module.exports = { BASE, AuthError, createManagementAPI };
