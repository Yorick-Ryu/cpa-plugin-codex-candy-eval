"use strict";

async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(value);
  if (window.crypto?.subtle) {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  // Public HTTP origins lack SubtleCrypto; identity hashes must still match.
  const constants = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
    0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
    0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
    0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
    0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  const hash = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const padded = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const data = new DataView(padded.buffer);
  const bitLength = bytes.length * 8;
  data.setUint32(padded.length - 8, Math.floor(bitLength / 0x100000000));
  data.setUint32(padded.length - 4, bitLength >>> 0);
  const words = new Uint32Array(64);
  const rotate = (word, bits) => (word >>> bits) | (word << (32 - bits));
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) words[i] = data.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const x = words[i - 15], y = words[i - 2];
      const s0 = rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3);
      const s1 = rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10);
      words[i] = words[i - 16] + s0 + words[i - 7] + s1;
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i++) {
      const sum1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
      const choice = (e & f) ^ (~e & g);
      const t1 = (h + sum1 + choice + constants[i] + words[i]) >>> 0;
      const sum0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (sum0 + majority) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    const block = [a, b, c, d, e, f, g, h];
    for (let i = 0; i < 8; i++) hash[i] += block[i];
  }
  return Array.from(hash, (word) => word.toString(16).padStart(8, "0")).join("");
}

function previewCredential(value) {
  value = String(value || "").trim();
  if (value.length <= 12) return "*".repeat(value.length);
  return value.slice(0, 6) + "…" + value.slice(-4);
}

// Match CPA's ExpandV8Groups, provider normalization and stable ID generation.
async function configuredCredentials(config) {
  const record = (value) => !!value && typeof value === "object" && !Array.isArray(value);
  if (!record(config)) throw new Error("CPA 凭证配置格式无效");
  const groups = config["api-keys"] ?? {};
  if (!record(groups)) throw new Error("CPA 凭证配置格式无效：api-keys");
  const credentials = [], counters = new Map();
  const text = (v) => String(v ?? "").trim();
  const entries = (field, value) => {
    if (!Array.isArray(value) || !value.every(record)) throw new Error("CPA 凭证配置格式无效：" + field);
    return value;
  };
  const overrides = (value) => Object.fromEntries(Object.entries(value || {}).filter(([, v]) => v != null));
  function headers(entry) {
    const pairs = Object.entries(entry.headers || {}).map(([k, v]) => [text(k), text(v)]).filter(([k, v]) => k && v);
    const normalized = Object.fromEntries(pairs);
    return Object.keys(normalized).sort().map((k) => k + "\0" + normalized[k] + "\0").join("");
  }
  function poolID(group, key) {
    const defaults = group["connection-pool"], override = key?.["connection-pool"];
    if (!defaults && !override) return "";
    const pool = { ...defaults, ...overrides(override) };
    return "pool:" + [pool.enabled, text(pool["idle-conn-timeout"]), pool["max-idle-conns-per-host"]].join("\0");
  }
  async function add(kind, parts, provider, disabled, apiKey, baseURL, providerName, priority) {
    const digest = await sha256Hex(kind + parts.map((part) => "\0" + text(part)).join(""));
    const base = kind + ":" + digest.slice(0, 12), collision = counters.get(base) || 0;
    counters.set(base, collision + 1);
    const id = collision ? base + "-" + collision : base;
    credentials.push({ id, provider, name: previewCredential(apiKey) || provider + " · " + id.slice(kind.length + 1), base_url: text(baseURL), provider_name: text(providerName), disabled, priority: priority ?? 0 });
  }
  for (const family of ["gemini", "interactions", "claude", "codex", "xai", "meta", "openai-compatibility", "vertex"]) {
    const seen = new Set();
    for (const group of entries(family, groups[family] ?? [])) {
      const keys = entries(family + ".keys", group.keys);
      const base = text(group["base-url"]) || (family === "meta" ? "https://api.meta.ai/v1" : "");
      if (family === "openai-compatibility") {
        if (group.disabled || !base) continue;
        const name = text(group.name).toLowerCase() || family;
        const provider = name === family || name.startsWith("openai-compatible-") ? name : "openai-compatible-" + name;
        for (const key of keys.length ? keys : [null]) {
          const parts = key ? [key["api-key"], base, key["proxy-url"]] : [base];
          const pool = poolID(group, key);
          if (pool) parts.push(pool);
          await add(family + ":" + name, parts, provider, false, key?.["api-key"], base, group.name, group.priority);
        }
        continue;
      }
      const provider = family === "interactions" ? "gemini-interactions" : family;
      for (const key of keys) {
        const entry = { ...group, ...overrides(key) };
        const apiKey = text(key["api-key"]);
        if (!apiKey && !base) continue;
        if ((family === "codex" || family === "xai") && !base) continue;
        if (family === "meta" && (!apiKey || apiKey.startsWith("dca:"))) continue;
        if (family === "vertex" && !apiKey) continue;
        const parts = [apiKey, base, text(entry["proxy-url"])];
        if (family !== "vertex") {
          const prefix = text(entry.prefix).replace(/^\/+|\/+$/g, "");
          parts.push(prefix.includes("/") ? "" : prefix, headers(entry));
        }
        const pool = poolID(group, key);
        if (pool) parts.push(pool);
        if (["gemini", "interactions", "vertex"].includes(family)) {
          const identity = JSON.stringify(family === "vertex" ? [apiKey, base, pool] : parts);
          if (seen.has(identity)) continue;
          seen.add(identity);
        }
        const disabled = Array.isArray(entry["excluded-models"]) && entry["excluded-models"].some((model) => text(model) === "*");
        await add(provider + ":apikey", parts, provider, disabled, apiKey, base, group.name, entry.priority);
      }
    }
  }
  return credentials;
}
