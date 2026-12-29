import type { StatusTone } from "./omc/common/StatusLabel";
export type Test = "candy" | "ciallo" | "detection" | "audio" | "pelican" | "siwc";
export type Runner = "builtin" | "codex_cli";
export const runnerLabel = (runner?: string) =>
  runner === "codex_cli" ? "CLI" : "API";

export type RecordData = {
  code?: string;
  http_status?: number;
  method?: string;
  runner?: Runner;
  verdict?: string;
  verdict_rule?: string;
  id?: string;
  time: string;
  model: string;
  effort?: string;
  ok?: boolean;
  answer?: string;
  error?: string;
  skipped?: boolean;
  status?: string;
  duration_ms?: number;
  input_tokens?: number;
  output_tokens?: number;
  reasoning_tokens?: number;
  mode?: string;
  done?: number;
  total?: number;
  valid?: number;
  errors?: number;
  html?: string;
  model_match?: boolean;
  attribution?: any;
  samples?: any[];
};
export type Credential = {
  id: string;
  provider: string;
  source: string;
  name: string;
  email?: string;
  base_url?: string;
  provider_name?: string;
  plan_type?: string;
  siwc_bound?: boolean;
  use_siwc?: boolean;
  audios: RecordData[];
  audio_running?: any;
  siwc: RecordData[];
  siwc_running?: any;
  priority: number;
  disabled: boolean;
  unavailable?: boolean;
  status_message?: string;
  next_retry_after?: string;
  results: RecordData[];
  detections: RecordData[];
  pelicans: RecordData[];
  running?: any;
  detection_running?: any;
  pelican_running?: boolean;
};
export const tests: Record<
  Test,
  {
    label: string;
    field: "results" | "detections" | "audios" | "pelicans" | "siwc";
    scope: string;
    description: string;
  }
> = {
  siwc: {
    label: "SIWC 检测", field: "siwc", scope: "/siwc",
    description: "通过 SIWC 发送一次 ciallo，同时检查通道可用性和回复表现。Ciallo 结果仅供初筛。",
  },
  candy: {
    label: "糖果题",
    field: "results",
    scope: "/candy",
    description: "让模型解一道糖果题，答出 21 即为正确。",
  },
  ciallo: {
    label: "Ciallo", field: "results", scope: "/candy",
    description: "发送 ciallo，回复含独立词 ciallo 为通过，含 ciao 为未通过，忽略大小写、标点和表情；两者都有或都没有则无法判断。",
  },
  detection: {
    label: "指纹检测",
    field: "detections",
    scope: "/fingerprint",
    description: "通过三次随机数字挑战，识别参考库中最接近的模型与家族。",
  },
  audio: {
    label: "音频检测",
    field: "audios",
    scope: "/audio",
    description: "发送一段长短不同的蜂鸣音，检查模型能否识别音频输入。",
  },
  pelican: {
    label: "画鹈鹕",
    field: "pelicans",
    scope: "/pelican",
    description: "让模型用 HTML 和 SVG 绘制鹈鹕骑自行车的动画。",
  },
};
export const busy = (a: Credential) =>
  !!(
    a.running ||
    a.detection_running ||
    a.audio_running ||
    a.pelican_running ||
    a.siwc_running
  );
export const available = (a: Credential) =>
  !a.disabled && !busy(a);
export const progress = (a: Credential, test: Test) =>
  (test === "candy" || test === "ciallo")
    ? ((a.running?.method || "candy") === test ? a.running : undefined)
    : test === "audio" ? a.audio_running
    : test === "detection" ? a.detection_running : test === "siwc" ? a.siwc_running : a.pelican_running;

export const provider = (a: Credential) =>
  a.provider.startsWith("openai-compatible-")
    ? "openai-compatibility"
    : a.provider;
export const credentialType = (a: Credential) => a.source + ":" + provider(a);
export const compareCredentialPriority = (a: Credential, b: Credential) => {
  const aSupplier = a.source === "ai_providers";
  const bSupplier = b.source === "ai_providers";
  if (aSupplier !== bSupplier) return aSupplier ? 1 : -1;
  if (aSupplier) return 0;
  return (b.priority ?? 0) - (a.priority ?? 0);
};
export const typeLabel = (type: string) => {
  const [source, ...rest] = type.split(":");
  return (
    (source === "auth_files" ? "认证文件" : "AI 提供商") +
    " · " +
    rest.join(":")
  );
};
export const fmtTime = (time?: string) =>
  time ? new Date(time).toLocaleString("zh-CN", { hour12: false }) : "—";
export const percent = (value?: number) =>
  typeof value === "number" && Number.isFinite(value)
    ? (value * 100).toFixed(1) + "%"
    : "—";
type ResultLabel = { label: string; tone: StatusTone };
function cialloLabel(value?: string): ResultLabel {
  if (value === "pass") return { label: "Ciallo 通过", tone: "success" };
  if (value === "fail") return { label: "Ciallo 未通过", tone: "danger" };
  return { label: "Ciallo 无法判断", tone: "neutral" };
}
export function verdict(
  r: RecordData | undefined,
  test: Test,
): ResultLabel & { comparison?: string; reply?: ResultLabel } {
  if (!r) return { label: "尚未测试", tone: "neutral" };
  if (test === "siwc") {
    const states: Record<string, ResultLabel> = {
      available: {label: "SIWC 可用", tone: "success"},
      restricted: {label: "订阅共享受限", tone: "danger"},
      limited: {label: "额度或频率受限", tone: "warn"},
      auth_error: {label: "认证异常", tone: "danger"},
      failed: {label: "检测未完成", tone: "danger"},
      skipped: {label: "已跳过", tone: "neutral"},
    };
    if (r.status === "available" && r.verdict)
      return { ...states.available, reply: cialloLabel(r.verdict) };
    return states[r.status || "failed"] || states.failed;
  }
  if (r.skipped || r.status === "skipped")
    return { label: "已跳过", tone: "neutral" };
  if (r.status === "cancelled") return { label: "已停止", tone: "neutral" };
  if ((r.error && !(test === "detection" && r.attribution)) || r.status === "failed")
    return {
      label: (test === "candy" || test === "ciallo") ? "请求出错" : "测试失败",
      tone: "danger",
    };
  if (test === "audio") {
    if (r.status === "client_omitted") return { label: "客户端未发送音频", tone: "neutral" };
    if (r.status === "heard") return { label: "听到音频", tone: "success" };
    if (r.status === "unsupported") return { label: "不支持音频", tone: "warn" };
    if (r.status === "unheard") return { label: "没听到", tone: "danger" };
    return { label: "无法判断", tone: "neutral" };
  }
  if (test === "ciallo" || (test === "candy" && r.method === "ciallo")) {
    return cialloLabel(r.verdict);
  }
  if (test === "candy")
    return { label: r.ok ? "答对" : "答错", tone: r.ok ? "success" : "danger" };
  if (test === "pelican") return { label: "已生成", tone: "success" };
  if (!r.attribution) return { label: "暂无归因结果", tone: "neutral" };
  if (r.attribution.decision === "not_model")
    return { label: "不像语言模型回答", tone: "warn" };
  const match = r.model_match;
  return {
    label: r.attribution.prediction_name || r.attribution.prediction || "暂无结果",
    tone: match == null ? "neutral" : match ? "success" : "warn",
    comparison: match == null ? undefined : match ? "与测试模型一致" : "与测试模型不一致",
  };
}

// Only reorder the picker. Keep catalog IDs, saved selections and attribution ranks intact.
export function modelChoices(models: readonly string[], test: Test) {
  const gpt: string[] = [];
  const others: string[] = [];
  for (const id of models) {
    if (test === "detection" && /[()]/.test(id)) continue;
    const name = id.slice(id.lastIndexOf("/") + 1);
    (/^gpt-/i.test(name) ? gpt : others).push(id);
  }
  return [...gpt, ...others].map((value) => ({ value, label: value }));
}

export function parseState(data: any): Credential[] {
  if (!Array.isArray(data?.credentials) || data.credentials.some((a: any) =>
    !a || typeof a.id !== "string" || !a.id.trim() ||
    ["candies", "fingerprints", "pelicans"].some(f => !Array.isArray(a[f]) ||
      a[f].some((r: any) => !r || typeof r !== "object" || Array.isArray(r)))))
    throw new Error("服务器返回的测试记录格式无效。");
  for (const field of ["siwc", "audios"]) {
    if (data.credentials.some((a: any) => a[field] !== undefined && (!Array.isArray(a[field]) ||
      a[field].some((r: any) => !r || typeof r !== "object" || Array.isArray(r)))))
      throw new Error("服务器返回的" + (field === "siwc" ? " SIWC " : "音频") + "记录格式无效。");
  }
  return data.credentials.map((a: any) => {
    const p = a.running ? {...a.running, phase: a.running.cancelling ? "cancelling" : a.running.queued ? "queued" : "running"} : undefined;
    return {...a,
      results: a.candies.map((r: any) => ({...r, ok: r.status === "correct", skipped: r.status === "skipped"})),
      detections: a.fingerprints,
      running: p?.test === "candy" ? p : undefined,
      detection_running: p?.test === "fingerprint" ? p : undefined,
      pelican_running: p?.test === "pelican" ? p : undefined,
      audios: a.audios || [],
      audio_running: p?.test === "audio" ? p : undefined,
      siwc_running: p?.test === "siwc" ? p : undefined,
      siwc: a.siwc || [],
    };
  });
}

export function recordsFor(a: Credential, test: Test): RecordData[] {
  const records = a[tests[test].field];
  return test === "candy" || test === "ciallo"
    ? records.filter(r => (r.method || "candy") === test)
    : records;
}

export function runBlocker(a: Credential, test: Test): string {
  if (a.disabled) return "凭证已停用";
  if (busy(a)) return "凭证正在测试";
  if (test === "siwc") {
    if (a.source !== "auth_files" || a.provider !== "codex") return "仅支持 Codex 认证文件";
    if (!a.siwc_bound) return "请先在 CPA 的 OAuth 登录中绑定 SIWC";
    if (!a.use_siwc) return "请先开启「使用 SIWC」";
    if (a.unavailable) return "凭证暂不可用";
  }
  return "";
}
