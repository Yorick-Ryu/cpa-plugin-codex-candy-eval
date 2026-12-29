import { Toaster } from "./presentation";
import "./omc-next/index.css";
import {
  AppModal,
  Badge,
  Button,
  ChoiceSelect,
  DisclosureList,
  EmptyState,
  FormField,
  FormLayout,
  Input,
  Notice,
  NumberInput,
  Panel,
  PromptText,
  PasswordInput,
  ProgressMeter,
  RecordTable,
  SearchInput,
  Spinner,
  Stack,
  Tabs,
  Text,
  Tooltip,
  toast,
} from "./presentation";
import { recordsFor } from "./model";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import {
  Candy,
  Hand,
  AudioLines,
  Fingerprint,
  Play,
  RefreshCw,
  Trash2,
  Eye,
  EyeOff,
  ExternalLink,
  Square,
} from "lucide-react";
import { Switch } from "./omc-next/components/common/Switch";
import { ProviderFilterTabs } from "./omc-next/components/common/ProviderFilterTabs";
import { ProviderBrandIcon } from "./omc/common/ProviderBrandIcon";
import { StatTiles } from "./omc-next/components/common/StatTiles";
import { StatusLabel } from "./omc-next/components/common/StatusLabel";
import {
  api,
  BASE,
  KEY_STORE,
  initialKey,
  hostSession,
  HOST_SESSION,
  setSessionKey,
  AuthError,
} from "./api";
import {
  configure,
  openCatalogCache,
  refreshCatalog,
  resetCatalogCache,
  modelCatalog,
  catalogCache,
  credentialPlan,
  planRank,
  unavailableReason,
} from "legacy";
import {
  runnerLabel,
  runBlocker,
  compareCredentialPriority,
  modelChoices,
  busy,
  provider,
  tests,
  progress,
  verdict,
  fmtTime,
  percent,
  parseState,
  type Credential,
  type RecordData,
  type Runner,
  type Test,
} from "./model";
import { Answer, RecordDetail, RecordMeta, ResultLabels } from "./RecordDetail";
import { PelicanPreview } from "./PelicanPreview";
import "./style.css";
const config = window.CANDY_CONFIG;
const defaultModel = "gpt-6.3-astra";
const pref = (name: string, fallback: any) => {
  try {
    const v = JSON.parse(
      localStorage.getItem("omcpa-codex-candy-eval.omc.v2." + name) || "null",
    );
    if (name === "settings" && v && typeof v === "object")
      return Object.fromEntries(
        Object.keys(tests).map((t) => [t, { ...fallback[t], ...v[t] }]),
      );
    return v ?? fallback;
  } catch {
    return fallback;
  }
};
function usePreference<T>(name: string, fallback: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => pref(name, fallback));
  return [
    value,
    (v: T) => {
      setValue(v);
      try {
        localStorage.setItem(
          "omcpa-codex-candy-eval.omc.v2." + name,
          JSON.stringify(v),
        );
      } catch {}
    },
  ];
}
const emptySelection = () => ({
  candy: [] as React.Key[],
  ciallo: [] as React.Key[],
  detection: [] as React.Key[],
  audio: [] as React.Key[],
  pelican: [] as React.Key[],
  siwc: [] as React.Key[],
});
const icons = {
  candy: <Candy size={15} />,
  ciallo: <Hand size={15} aria-hidden="true" />,
  detection: <Fingerprint size={15} />,
  audio: <AudioLines size={15} />,
  pelican: <Play size={15} />,
  siwc: <Fingerprint size={15} />,
};
const promptText = (id: string) =>
  (document.getElementById(id) as HTMLTemplateElement)?.content.textContent ||
  "";
function EvaluationApp() {
  const message = toast;
  const [auth, setAuth] = useState(initialKey);
  const [auths, setAuths] = useState<Credential[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [storageError, setStorageError] = useState("");
  const [cliAvailable, setCliAvailable] = useState(false);
  const [cliLimits, setCliLimits] = useState<{
    concurrency: number;
    queue_seconds: number;
    turn_seconds: number;
    challenge_seconds: number;
    pelican_seconds: number;
  }>();
  const [pending, setPending] = useState(false);
  const [switching, setSwitching] = useState<Set<string>>(new Set());
  const [test, setTest] = usePreference<Test>("tab", "candy");
  const active: Test = tests[test] ? test : "candy";
  const isReplyTest = active === "candy" || active === "ciallo";
  const [masked, setMasked] = usePreference("masked", false);
  const [type, setType] = usePreference("provider", "all");
  const [generalPlan, setGeneralPlan] = usePreference("plan", "all");
  const [siwcPlan, setSiwcPlan] = usePreference("siwcPlan", "all");
  const plan = active === "siwc" ? siwcPlan : generalPlan;
  const setPlan = active === "siwc" ? setSiwcPlan : setGeneralPlan;
  const [enabledOnly, setEnabledOnly] = usePreference("enabledOnly", false);
  const [search, setSearch] = useState("");
  const [tile, setTile] = useState("all");
  const [selected, setSelected] = useState(emptySelection);
  const [settings, setSettings] = usePreference<
    Record<
      Test,
      {
        model: string;
        effort: string;
        runner?: Runner;
        runs: number;
        variant: string;
        concurrency: number;
      }
    >
  >(
    "settings",
    Object.fromEntries(
      Object.keys(tests).map((t) => [
        t,
        {
          model: defaultModel,
          effort: "low",
          runs: 1,
          variant: "original",
          concurrency: config.detection.requests,
        },
      ]),
    ) as any,
  );
  const [detail, setDetail] = useState<{
    test: Test;
    authId: string;
    record: RecordData;
  } | null>(null);
  const [detailData, setDetailData] = useState<RecordData | null>(null);
  const [detailError, setDetailError] = useState("");
  const [clearTarget, setClearTarget] = useState<Test | "all" | null>(null);
  const stateRef = useRef(auths);
  stateRef.current = auths;
  const request = useRef<AbortController | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const locked = useRef(false);
  const activeAuth = useRef(auth);
  activeAuth.current = auth;
  const defaultSettings = {
    model: defaultModel,
    runner: undefined,
    effort: "low",
    runs: 1,
    variant: "original",
    concurrency: config.detection.requests,
  };
  const currentSettings = settings[active] || defaultSettings;
  const hasRunner = active !== "siwc";
  const useCLI = hasRunner && currentSettings.runner !== "builtin";
  const selectedRunner: Runner = useCLI ? "codex_cli" : "builtin";
  const cliAudio = active === "audio" && useCLI;
  const turnSeconds = active === "pelican" ? cliLimits?.pelican_seconds
    : active === "detection" || active === "audio" ? cliLimits?.challenge_seconds
    : cliLimits?.turn_seconds;
  const runnerName = runnerLabel(selectedRunner);
  const logout = useCallback((reason: string) => {
    request.current?.abort();
    clearTimeout(timer.current);
    activeAuth.current = "";
    setSessionKey("");
    configure("", []);
    resetCatalogCache();
    setAuth("");
    setAuths([]);
    setModels([]);
    setSelected(emptySelection());
    setDetail(null);
    setLoaded(false);
    setError(reason);
    try {
      sessionStorage.removeItem(KEY_STORE);
    } catch {}
  }, []);
  const load = useCallback(
    async (force = false) => {
      if (!auth) return;
      clearTimeout(timer.current);
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      setLoading(true);
      try {
        let catalogError = "";
        try {
          await refreshCatalog({ signal: controller.signal, force });
          if (controller.signal.aborted) return;
          setModels(catalogCache.models?.ids || []);
        } catch (e: any) {
          if (e instanceof AuthError) throw e;
          if (controller.signal.aborted) return;
          catalogError = "读取模型和凭证列表失败：" + e.message;
        }
        const data = await api(BASE + "/state", { signal: controller.signal });
        if (controller.signal.aborted) return;
        const next = parseState(data);
        configure(auth, next);
        stateRef.current = next;
        setAuths(next);
        setCliAvailable(data.cli_available === true);
        setCliLimits(data.cli_limits);
        setStorageError(data.storage_error || "");
        setError(catalogError);
        setLoaded(true);
      } catch (e: any) {
        if (controller.signal.aborted) return;
        if (e instanceof AuthError) {
          logout(e.message);
          return;
        }
        setError(e.message);
      } finally {
        if (request.current === controller && !controller.signal.aborted) {
          setLoading(false);
          timer.current = setTimeout(
            () => void load(),
            stateRef.current.some(busy) ? 2500 : 20000,
          );
        }
      }
    },
    [auth, logout],
  );
  useEffect(() => {
    if (!auth) return;
    let cancelled = false;
    setSessionKey(auth);
    configure(auth, []);
    void openCatalogCache(auth === HOST_SESSION ? null : auth).then(() => {
      if (!cancelled) void load(true);
    });
    return () => {
      cancelled = true;
      request.current?.abort();
      clearTimeout(timer.current);
    };
  }, [auth, load]);
  useEffect(() => {
    if (!models.length) return;
    const next = { ...settings };
    let changed = false;
    for (const name of Object.keys(tests) as Test[]) {
      const list =
        name === "detection" ? models.filter((m) => !/[()]/.test(m)) : models;
      if (!next[name]) {
        next[name] = { ...defaultSettings };
        changed = true;
      }
      if (!list.includes(next[name].model) && list.length) {
        next[name] = {
          ...next[name],
          model: list.includes(defaultModel) ? defaultModel : list[0],
        };
        changed = true;
      }
    }
    if (changed) setSettings(next);
  }, [models]);
  useEffect(() => {
    if (!detail) return;
    const controller = new AbortController();
    setDetailData(null);
    setDetailError("");
    if (detail.test === "candy" || detail.test === "ciallo" || detail.test === "siwc" || detail.test === "audio") {
      setDetailData(detail.record);
      return;
    }
    void api(
      `${BASE}${tests[detail.test].scope}/record?${new URLSearchParams({ credential_id: detail.authId, id: detail.record.id || "" })}`,
      { signal: controller.signal },
    )
      .then((record) => {
        if (!controller.signal.aborted) setDetailData(record);
      })
      .catch((e: any) => {
        if (!controller.signal.aborted) {
          if (e instanceof AuthError) logout(e.message);
          else setDetailError(e.message);
        }
      });
    return () => controller.abort();
  }, [detail, logout]);
  const setSetting = (key: string, value: any) =>
    setSettings({
      ...settings,
      [active]: { ...currentSettings, [key]: value },
    });
  const execute = async (task: () => Promise<any>, success?: string) => {
    if (locked.current) return;
    locked.current = true;
    setPending(true);
    clearTimeout(timer.current);
    request.current?.abort();
    setLoading(false);
    try {
      const result = await task();
      if (success) message.success(success);
      return result;
    } catch (e: any) {
      if (e instanceof AuthError) logout(e.message);
      else message.error(e.message);
      throw e;
    } finally {
      locked.current = false;
      setPending(false);
      if (activeAuth.current) await load();
    }
  };
  const run = async (ids: string[]) => {
    const snapshot = { ...currentSettings };
    try {
      await execute(async () => {
        await refreshCatalog();
        setModels(catalogCache.models?.ids || []);
        if (!catalogCache.models?.ids.includes(snapshot.model))
          throw new Error("所选模型已不在模型列表中，请重新选择。");
        const body: any = {
          credential_ids: ids,
          model: snapshot.model,
          model_catalog: await modelCatalog(ids),
        };
        if (isReplyTest || active === "pelican") body.effort = snapshot.effort;
        if (isReplyTest) {
          body.runs = snapshot.runs;
          body.method = active;
        }
        if (hasRunner) body.runner = selectedRunner;

        if (active === "pelican") body.variant = snapshot.variant;
        if (active === "detection") body.concurrency = snapshot.concurrency;
        const result = await api(BASE + tests[active].scope + "/run", {
          method: "POST",
          body,
        });
        const notes = [
          `已为 ${result.started || 0} 个凭证开始测试`,
          result.skipped ? `${result.skipped} 个不支持该模型，已跳过` : "",
          result.unchecked
            ? `${result.unchecked} 个无法确认模型列表，仍会尝试`
            : "",
          result.busy ? `${result.busy} 个正在测试，已跳过` : "",
        ].filter(Boolean);
        message.info(notes.join("；"));
      });
    } catch {}
  };
  const changeCredential = async (a: Credential, field: "disabled" | "use_siwc", value: boolean) => {
    setSwitching((s) => new Set([...s, a.id]));
    try {
      await execute(async () => {
        await api("/v0/management/auth-files/" + (field === "disabled" ? "status" : "fields"), {
          method: "PATCH",
          body: { name: a.id, [field]: value },
        });
        if (a.source !== "auth_files") await refreshCatalog({ force: true });
      });
    } catch {
    } finally {
      setSwitching((s) => {
        const next = new Set(s);
        next.delete(a.id);
        return next;
      });
    }
  };
  const changeFilter = (change: () => void) => {
    change();
    setSelected(emptySelection());
    setTile("all");
  };
  const typeFiltered = auths.filter(
    (a) => active === "siwc" ? a.source === "auth_files" && a.provider === "codex" : type === "all" || provider(a) === type,
  );
  const plans = [
    ...new Map(
      typeFiltered
        .map(credentialPlan)
        .filter(Boolean)
        .map((p) => [p!.label, p!]),
    ).values(),
  ].sort((a, b) => a.rank - b.rank);
  const planOptions = [
    { value: "all", label: "所有订阅类型" },
    ...(plans.filter((p) => p.pro).length > 1
      ? [{ value: "Pro ALL", label: "Pro ALL" }]
      : []),
    ...plans.map((p) => ({ value: p.label, label: p.label })),
  ];
  const filtered = typeFiltered
    .filter(
      (a) =>
        (!enabledOnly || !a.disabled) &&
        (plan === "all" ||
          (plan === "Pro ALL"
            ? credentialPlan(a)?.pro
            : credentialPlan(a)?.label === plan)) &&
        (!search ||
          [a.name, a.email, a.provider_name, a.base_url].some((v) =>
            v?.toLowerCase().includes(search.toLowerCase()),
          )),
    )
    .sort(
      (a, b) => compareCredentialPriority(a, b) || planRank(a) - planRank(b),
    );
  const blocker = (a: Credential) => {
    if (useCLI) {
      if (!cliAvailable) return "CPA 运行环境中未找到 Codex CLI";
      if (a.source !== "auth_files" || a.provider !== "codex") return "CLI 仅支持 Codex 认证文件";
      if (cliAudio && a.use_siwc) return "此凭证启用了 SIWC，请选择 API";
      if (a.unavailable) return "凭证暂不可用";
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_./:-]{0,199}$/.test(currentSettings.model)) return "请选择不带推理后缀的模型";
    }
    return runBlocker(a, active);
  };
  const canRun = (a: Credential) => !blocker(a);
  const hasHistory = (a: Credential) => recordsFor(a, active).length > 0;
  const visible = filtered.filter(
    (a) =>
      tile === "all" ||
      (tile === "ready"
        ? canRun(a)
        : tile === "running"
          ? busy(a)
          : hasHistory(a)),
  );
  const selectedAuths = visible.filter((a) => selected[active].includes(a.id));
  const targets = (selectedAuths.length ? selectedAuths : visible).filter(
    canRun,
  );
  const showDetail = (a: Credential, r: RecordData) => {
    setDetailData(null);
    setDetailError("");
    setDetail({ test: active, authId: a.id, record: r });
  };
  const resultCell = (a: Credential) => {
    const p = progress(a, active);
    const r = recordsFor(a, active).at(-1);
    const s = verdict(r, active);
    return (
      <div className="result-cell">
        {active === "siwc" && !a.siwc_bound ? (
          <StatusLabel tone="neutral">需先绑定 SIWC</StatusLabel>
        ) : p ? (
          <>
            <StatusLabel tone="accent">
              {p.phase === "cancelling"
                ? "正在停止"
                : p.phase === "queued"
                  ? "排队中"
                  : p.phase === "comparing"
                    ? "正在分析"
                    : "测试中"}
            </StatusLabel>
            {typeof p === "object" && (
              <ProgressMeter
                size="small"
                percent={Math.round(
                  ((p.done || 0) / (p.total || config.detection.requests)) *
                    100,
                )}
                format={() =>
                  `${p.done || 0}/${p.total || config.detection.requests}`
                }
              />
            )}
          </>
        ) : (
          <>
            <ResultLabels state={s} error={r?.error} />
            {s.comparison && (
              <span className="secondary">
                {s.comparison}
                {r?.status === "partial" ? " · 部分结果" : ""}
              </span>
            )}
            {r && (
              <>
                <span className="secondary mono result-model">
                  {r.model}
                  {r.effort ? " · " + r.effort : ""}
                  {hasRunner && " · " + runnerLabel(r.runner)}
                  {active === "detection"
                    ? " · " + percent(r.attribution?.probability)
                    : ""}
                </span>
                <span className="secondary">
                  {r.duration_ms == null
                    ? "—"
                    : (r.duration_ms / 1000).toFixed(1) + "s"}{" "}
                  · 输出 {r.output_tokens?.toLocaleString() ?? "—"}
                </span>
              </>
            )}
          </>
        )}
      </div>
    );
  };
  const columns: any[] = [
    {
      title: "凭证",
      key: "credential",
      width: 300,
      render: (_: unknown, a: Credential) => (
        <div className="credential-cell">
          <Tooltip title={masked ? "凭证已脱敏" : a.email || a.name}>
            <Text
              className={masked ? "credential-name masked" : "credential-name"}
              ellipsis
            >
              {masked
                ? "••••••••••••"
                : a.source === "ai_providers"
                  ? a.base_url?.replace(/^https?:\/\//, "") || "默认地址"
                  : a.email || a.name}
            </Text>
          </Tooltip>
          {a.source === "ai_providers" && (
            <span
              className={masked ? "secondary mono masked" : "secondary mono"}
            >
              {masked ? "••••••••" : a.name}
            </span>
          )}
          <Stack size={[4, 4]} wrap>
            <Badge>
              <span className="provider-label">
                <ProviderBrandIcon provider={provider(a)} size={12} />
                {provider(a)}
              </span>
            </Badge>
            {a.provider_name && <Badge>{a.provider_name}</Badge>}
            {credentialPlan(a) && (
              <Badge className="subscription-label">
                {credentialPlan(a)!.label}
              </Badge>
            )}
            <span className="secondary mono">P{a.priority ?? 0}</span>
            {a.unavailable && (
              <Tooltip title={unavailableReason(a)}>
                <StatusLabel tone="warn">不可用</StatusLabel>
              </Tooltip>
            )}
          </Stack>
        </div>
      ),
    },
    {
      title: "最近一次",
      key: "result",
      width: 240,
      render: (_: unknown, a: Credential) => resultCell(a),
    },
    ...(isReplyTest
      ? [
          {
            title: active === "ciallo" ? "通过率" : "正确率",
            key: "rate",
            width: 90,
            render: (_: unknown, a: Credential) => {
              const graded = recordsFor(a, active).filter(
                (r) =>
                  (active !== "ciallo" ||
                    r.verdict === "pass" ||
                    r.verdict === "fail") &&
                  (r.runner || "builtin") === selectedRunner &&
                  r.model === currentSettings.model &&
                  (r.effort || "none") === currentSettings.effort &&
                  !r.error &&
                  !r.skipped,
              );
              const ok = graded.filter((r) => r.ok).length;
              return graded.length ? (
                <div className="rate">
                  <strong>{Math.round((ok / graded.length) * 100)}%</strong>
                  <small>
                    {ok}/{graded.length}
                  </small>
                </div>
              ) : (
                <span className="secondary">—</span>
              );
            },
          },
          {
            title: "最近 20 次",
            key: "marks",
            width: 160,
            render: (_: unknown, a: Credential) => (
              <div className="result-marks">
                {recordsFor(a, active)
                  .slice(-20)
                  .map((r, i) => {
                    const s = verdict(r, active);
                    const dim =
                      (r.runner || "builtin") !== selectedRunner ||
                      r.model !== currentSettings.model ||
                      (r.effort || "none") !== currentSettings.effort;
                    return (
                      <Tooltip
                        key={i}
                        title={`${fmtTime(r.time)} · ${r.model} · ${runnerLabel(r.runner)} · ${s.label}`}
                      >
                        <Button
                          variant="ghost"
                          className={`result-mark tone-${s.tone} ${dim ? "is-dim" : ""}`}
                          size="sm"
                          aria-label={`${fmtTime(r.time)} ${s.label}`}
                          onClick={() => showDetail(a, r)}
                        >
                          <span />
                        </Button>
                      </Tooltip>
                    );
                  })}
              </div>
            ),
          },
        ]
      : [
          {
            title: "测试时间",
            key: "time",
            width: 160,
            render: (_: unknown, a: Credential) => (
              <span className="secondary mono">
                {fmtTime(recordsFor(a, active).at(-1)?.time)}
              </span>
            ),
          },
        ]),
    ...(active === "pelican"
      ? [
          {
            title: "动画",
            key: "preview",
            width: 160,
            render: (_: unknown, a: Credential) => {
              const r = a.pelicans.at(-1);
              return r?.id && !r.error ? (
                <PelicanPreview
                  authId={a.id}
                  recordId={r.id}
                  onOpen={() => showDetail(a, r)}
                />
              ) : (
                <span className="secondary">—</span>
              );
            },
          },
        ]
      : []),
    ...(active === "siwc" ? [{
      title: "使用 SIWC", key: "use_siwc", width: 110,
      render: (_: unknown, a: Credential) => (
        <Tooltip title={!a.siwc_bound ? "请先在 CPA 的 OAuth 登录中绑定 SIWC" : busy(a) ? "测试进行中" : ""}>
          <Switch size="small" aria-label={`使用 SIWC ${a.name}`}
            checked={!!a.use_siwc} disabled={!a.siwc_bound || busy(a) || pending}
            loading={switching.has(a.id)}
            onChange={checked => void changeCredential(a, "use_siwc", checked)} />
        </Tooltip>
      ),
    }] : []),
    {
      title: "启用",
      key: "enabled",
      width: 75,
      render: (_: unknown, a: Credential) => {
        const can =
          a.source === "auth_files" || a.id.startsWith(a.provider + ":apikey:");
        return (
          <Tooltip
            title={
              !can ? "请在 CPA 中启用或停用此凭证" : busy(a) ? "测试进行中" : ""
            }
          >
            <Switch
              size="small"
              aria-label={`启用 ${a.name}`}
              checked={!a.disabled}
              disabled={!can || busy(a) || pending}
              loading={switching.has(a.id)}
              onChange={(checked) => void changeCredential(a, "disabled", !checked)}
            />
          </Tooltip>
        );
      },
    },
    {
      title: "操作",
      key: "actions",
      width: 100,
      fixed: "right",
      render: (_: unknown, a: Credential) => {
        const cancellable = hasRunner && progress(a, active);
        return cancellable ? (
          <Button
            size="sm"
            icon={<Square size={12} />}
            disabled={pending || progress(a, active)?.phase === "cancelling"}
            onClick={() =>
              void execute(() =>
                api(BASE + "/cancel", {
                  method: "POST",
                  body: { credential_ids: [a.id] },
                }),
              ).catch(() => {})
            }
          >
            停止
          </Button>
        ) : (
          <Tooltip
            title={
              blocker(a) || (!currentSettings.model
                    ? "请选择模型"
                    : "")
            }
          >
            <Button
              size="sm"
              icon={<Play size={12} />}
              disabled={
                pending ||
                !canRun(a) ||
                !models.includes(currentSettings.model)
              }
              onClick={() => void run([a.id])}
            >
              测试
            </Button>
          </Tooltip>
        );
      },
    },
  ];
  const history = (a: Credential) => {
    const records = [...recordsFor(a, active)].reverse();
    return records.length ? (
      <div className="history">
        <h3>
          历史记录 <span className="secondary">{records.length}</span>
        </h3>
        {isReplyTest ? (
          <DisclosureList
            items={records.map((r, i) => {
              const s = verdict(r, active);
              return {
                key: String(records.length - 1 - i),
                label: (
                  <Stack wrap>
                    <StatusLabel tone={s.tone}>{s.label}</StatusLabel>
                    <span className="mono secondary">
                      {fmtTime(r.time)} · {r.model} · {r.effort || "none"} · {runnerLabel(r.runner)}
                    </span>
                  </Stack>
                ),
                children: (
                  <>
                    <RecordMeta record={r} />
                    <Answer record={r} />
                  </>
                ),
              };
            })}
          />
        ) : (
          <RecordTable
            size="small"
            pagination={false}
            rowKey={(r: RecordData) => r.id || r.time}
            dataSource={records}
            scroll={{ x: 600 }}
            columns={[
              { title: "时间", dataIndex: "time", render: fmtTime },
              { title: "模型", dataIndex: "model" },
              ...(hasRunner ? [{
                title: "请求方式",
                dataIndex: "runner",
                render: (v?: string) => runnerLabel(v),
              }] : []),
              {
                title: "结果",
                render: (_: unknown, r: RecordData) => {
                  const s = verdict(r, active);
                  return <ResultLabels state={s} />;
                },
              },
              {
                title: "耗时",
                dataIndex: "duration_ms",
                render: (v: number) =>
                  v == null ? "—" : (v / 1000).toFixed(1) + "s",
              },
              {
                title: "操作",
                render: (_: unknown, r: RecordData) => (
                  <Button
                    variant="link"
                    size="sm"
                    onClick={() => showDetail(a, r)}
                  >
                    查看详情
                  </Button>
                ),
              },
            ]}
          />
        )}
      </div>
    ) : (
      <EmptyState description="暂无测试记录" />
    );
  };
  const clearHistory = async () => {
    if (!clearTarget) return;
    const scope = clearTarget === "all" ? "" : tests[clearTarget].scope;
    try {
      await execute(
        () =>
          api(
            BASE +
              scope +
              "/records" +
              (clearTarget === "candy" || clearTarget === "ciallo"
                ? "?method=" + clearTarget
                : ""),
            { method: "DELETE" },
          ),
        "测试记录已清空",
      );
      setClearTarget(null);
    } catch {}
  };
  if (!auth)
    return hostSession() ? (
      <main className="login-page"><Panel title="面板登录已过期" className="login-card">
        <p>{error || "请返回 OMCPA 重新登录后刷新插件。"}</p>
        <Button onClick={() => location.reload()}>刷新</Button>
      </Panel></main>
    ) : (
      <main className="login-page">
        <Panel title="连接 CPA" className="login-card">
          <p className="secondary">使用 CPA 管理密钥访问凭证和测试记录。</p>
          {error && <Notice type="error" showIcon title={error} />}
          <FormLayout
            layout="vertical"
            onFinish={({ key }) => {
              const next = key.trim();
              if (!next) return;
              setError("");
              try {
                sessionStorage.setItem(KEY_STORE, next);
              } catch {}
              setAuth(next);
            }}
          >
            <FormField label="管理密钥">
              <PasswordInput
                name="key"
                required
                autoComplete="current-password"
              />
            </FormField>
            <Button variant="primary" type="submit" block>
              连接
            </Button>
          </FormLayout>
        </Panel>
      </main>
    );
  const modelOptions = modelChoices(models, active);
  return (
    <main className="evaluation-page">
      <div className="standalone-heading">
        <h1>降智测试</h1>
        <span className="secondary">
          检查推理表现、模型身份与代码生成能力。
        </span>
      </div>
      <StatTiles
        ariaLabel="凭证概览"
        selected={tile}
        onSelect={setTile}
        tiles={[
          {
            key: "all",
            label: "当前凭证",
            count: loaded ? filtered.length : undefined,
            tone: "neutral",
          },
          {
            key: "ready",
            label: "可测试",
            count: loaded ? filtered.filter(canRun).length : undefined,
            tone: "neutral",
          },
          {
            key: "running",
            label: "测试中",
            count: loaded ? filtered.filter(busy).length : undefined,
            tone: "accent",
          },
          {
            key: "history",
            label: "含历史记录",
            count: loaded ? filtered.filter(hasHistory).length : undefined,
            tone: "neutral",
          },
        ]}
      />
      <Tabs
        activeKey={active}
        onChange={(v) => {
          setTest(v as Test);
          setTile("all");
        }}
        items={(Object.keys(tests) as Test[]).map((t) => ({
          key: t,
          label: (
            <span className="tab-label">
              {icons[t]}
              {tests[t].label}
            </span>
          ),
        }))}
        tabBarExtraContent={
          <Stack size={4}>
            <Tooltip title="清空全部测试记录">
              <Button
                variant="ghost"
                aria-label="清空全部测试记录"
                icon={<Trash2 size={15} />}
                disabled={
                  pending ||
                  !auths.some((a) =>
                    Object.values(tests).some((t) => a[t.field].length),
                  )
                }
                onClick={() => setClearTarget("all")}
              />
            </Tooltip>
            <Tooltip title="刷新凭证和模型">
              <Button
                variant="ghost"
                aria-label="刷新凭证和模型"
                loading={loading}
                icon={<RefreshCw size={15} />}
                disabled={pending}
                onClick={() => {
                  resetCatalogCache();
                  void load(true);
                }}
              />
            </Tooltip>
          </Stack>
        }
      />
      <section
        role="tabpanel"
        aria-label={tests[active].label}
        className="evaluation-tab-panel"
      >
        {error && (
          <Notice
            type="error"
            showIcon
            title={error}
            closable
            onClose={() => setError("")}
          />
        )}
        {storageError && (
          <Notice type="warning" showIcon title={storageError} />
        )}
        <div className="test-intro">
          <p>{tests[active].description}</p>
          <DisclosureList
            ghost
            size="small"
            items={[
              {
                key: "prompt",
                label:
                  isReplyTest || active === "pelican" ? "查看题目" : "查看原理",
                children:
                  isReplyTest || active === "pelican" ? (
                    <PromptText>
                      {active === "ciallo"
                        ? "ciallo"
                        : active === "pelican"
                          ? config.pelican_variants?.find(
                              (v: any) => v.id === currentSettings.variant,
                            )?.prompt || promptText("pelican-prompt")
                          : promptText(active + "-prompt")}
                    </PromptText>
                  ) : active === "audio" ? (
                    <div className="principle">
                      <p>每个凭证最多向上游请求一次。模型回复仅含 L 和 S 时计为听到音频，允许长短顺序或数量有误。结果仅供初筛。</p>
                      <p>选择「CLI」时，插件通过 codex app-server 提交音频。如果客户端根据模型信息移除了音频，插件会显示“客户端未发送音频”，并在本地停止。</p>
                      <p>上游明确拒绝音频输入时显示“不支持音频”。请求成功但回复不符合格式时显示“没听到”。</p>
                      <PromptText>{config.audio_prompt}</PromptText>
                    </div>
                  ) : active === "siwc" ? (
                    <div className="principle">
                      <p>请先绑定 SIWC 并开启「使用 SIWC」。请求正常完成即显示“SIWC 可用”。只有明确的错误码才会标记为订阅共享受限。</p>
                      <p>回复只含独立词 ciallo 时通过，只含 ciao 时未通过。两者都出现或都没出现时无法判断。请求失败时不判分。</p>
                    </div>
                  ) : (
                    <div className="principle">
                      <p>
                        不同模型生成整数时，对数值、区间、末位数字及相邻数字变化的偏好相对稳定。每次从参考库的
                        36 道挑战中随机抽取 3 道进行比对。
                      </p>
                      <p>
                        三条回答都有效时，评分器会平衡各模型的参考样本权重，根据数字转移、连续三元组和跳幅变化对初排前四名重新评分。只有一两条有效回答时，仅显示初排结果。序列特征不像语言模型时不生成排名。归因概率仅在参考库模型之间分配，不能证明模型身份。
                      </p>
                      <a
                        href="https://github.com/Ikaleio/dubias"
                        target="_blank"
                        rel="noreferrer"
                      >
                        Dubias <ExternalLink size={12} />
                      </a>
                    </div>
                  ),
              },
            ]}
          />
        </div>
        <Panel className="test-controls">
          <FormLayout
            layout="inline"
            className="control-form"
            onFinish={() => void run(targets.map((a) => a.id))}
          >
            <FormField label="模型">
              <ChoiceSelect
                aria-label="模型"
                showSearch
                optionFilterProp="label"
                value={currentSettings.model}
                options={modelOptions}
                onChange={(v) => setSetting("model", v)}
                notFoundContent="模型列表为空，请刷新"
              />
            </FormField>
            {hasRunner && (
              <FormField label="请求方式">
                <ChoiceSelect
                  aria-label="请求方式"
                  value={selectedRunner}
                  options={[
                    { value: "codex_cli", label: runnerLabel("codex_cli") },
                    { value: "builtin", label: runnerLabel("builtin") },
                  ]}
                  onChange={(v) => setSetting("runner", v)}
                />
              </FormField>
            )}
            {(isReplyTest || active === "pelican") && (
              <FormField label="推理强度">
                <ChoiceSelect
                  aria-label="推理强度"
                  value={currentSettings.effort}
                  options={[
                    "none",
                    "low",
                    "medium",
                    "high",
                    "xhigh",
                    "max",
                  ].map((value) => ({ value, label: value }))}
                  onChange={(v) => setSetting("effort", v)}
                />
              </FormField>
            )}
            {active === "pelican" && (
              <FormField label="测试版本">
                <ChoiceSelect
                  aria-label="测试版本"
                  value={currentSettings.variant}
                  options={[
                    { value: "original", label: "原版" },
                    { value: "all-in-one", label: "多合一版" },
                  ]}
                  onChange={(v) => setSetting("variant", v)}
                />
              </FormField>
            )}
            {isReplyTest && (
              <FormField label="每凭证次数">
                <NumberInput
                  aria-label="每凭证次数"
                  min={1}
                  max={10}
                  precision={0}
                  value={currentSettings.runs}
                  onChange={(v) => setSetting("runs", v ?? 1)}
                />
              </FormField>
            )}

            {active === "detection" && (
              <FormField label="每凭证并发">
                <NumberInput
                  aria-label="每凭证并发"
                  min={1}
                  max={config.detection.requests}
                  precision={0}
                  value={currentSettings.concurrency}
                  onChange={(v) => setSetting("concurrency", v ?? 1)}
                />
              </FormField>
            )}
            <FormField className="batch-control">
              <Button
                variant="primary"
                type="submit"
                icon={<Play size={14} />}
                loading={pending}
                disabled={
                  !targets.length || !models.includes(currentSettings.model)
                }
              >
                测试
                {selectedAuths.length ? "所选" : "全部"} ({targets.length})
              </Button>
            </FormField>
          </FormLayout>
          {useCLI && (
            <div className="secondary" role="status">
              {cliAudio && "CLI 通过 codex app-server 提交音频。若客户端省略音频，插件会在本地停止。启用 SIWC 的凭证请使用 API。"}
              {!cliAvailable
                ? "CPA 运行环境中未找到 Codex CLI。请安装后刷新，或选择 API。"
                : cliLimits && turnSeconds
                  ? `仅测试可用的 Codex 认证文件。各检测共用 ${cliLimits.concurrency} 个 CLI 进程名额，排队上限 ${cliLimits.queue_seconds} 秒，每轮限时 ${turnSeconds} 秒。超时跳过，不计入评分。`
                  : "仅测试可用的 Codex 认证文件。每轮使用独立的 Codex 进程。"}
            </div>
          )}
        </Panel>
        <div className="test-notes">
          {isReplyTest ? (
            <>
              <Stack size={14} wrap>
                <StatusLabel tone="success">
                  {active === "ciallo" ? "通过" : "答对"}
                </StatusLabel>
                <StatusLabel tone="danger">
                  {active === "ciallo"
                    ? "未通过 / 请求出错"
                    : "答错 / 请求出错"}
                </StatusLabel>
                <StatusLabel tone="neutral">已跳过</StatusLabel>
              </Stack>
              <span>
                {active === "ciallo" ? "通过率" : "正确率"}按{" "}
                {currentSettings.model} ({currentSettings.effort}) · {runnerName} 统计
              </span>
            </>
          ) : (
            <span>
              每个凭证{cliAudio ? "最多" : ""} {active === "detection" ? config.detection.requests : 1}{" "}
              次请求
              {active === "detection" && !useCLI ? "（失败会重试）" : ""}
            </span>
          )}
        </div>
        <section className="credential-panel">
          {active !== "siwc" && <div className="credential-provider-tabs">
            <ProviderFilterTabs
              providers={["all", ...[...new Set(auths.map(provider))].sort()]}
              counts={Object.fromEntries([
                ["all", auths.length],
                ...[...new Set(auths.map(provider))].map((value) => [
                  value,
                  auths.filter((a) => provider(a) === value).length,
                ]),
              ])}
              active={type}
              onChange={(value) =>
                changeFilter(() => {
                  setType(value);
                  setPlan("all");
                })
              }
            />
          </div>}
          <div className="credential-toolbar">
            <Stack size={12} wrap>
              <strong>凭证</strong>
              <Stack size={6}>
                <Switch
                  size="small"
                  aria-label="仅启用"
                  checked={enabledOnly}
                  onChange={(v) => changeFilter(() => setEnabledOnly(v))}
                />
                <span className="secondary">仅启用</span>
              </Stack>
              <ChoiceSelect
                aria-label="订阅类型"
                value={plan}
                options={
                  planOptions.some((o) => o.value === plan)
                    ? planOptions
                    : [...planOptions, { value: plan, label: plan }]
                }
                onChange={(v) => changeFilter(() => setPlan(v))}
              />
            </Stack>
            <Stack size={4}>
              <SearchInput
                aria-label="搜索凭证"
                placeholder="搜索凭证"
                value={search}
                allowClear
                onChange={(e) => changeFilter(() => setSearch(e.target.value))}
              />
              <Tooltip title={masked ? "取消脱敏" : "脱敏"}>
                <Button
                  aria-label={masked ? "取消脱敏" : "脱敏"}
                  aria-pressed={masked}
                  className={
                    masked ? "privacy-toggle is-active" : "privacy-toggle"
                  }
                  icon={masked ? <EyeOff size={15} /> : <Eye size={15} />}
                  onClick={() => setMasked(!masked)}
                >
                  脱敏
                </Button>
              </Tooltip>
              <Tooltip title={`清空${tests[active].label}记录`}>
                <Button
                  variant="ghost"
                  aria-label={`清空${tests[active].label}记录`}
                  icon={<Trash2 size={15} />}
                  disabled={
                    pending || !auths.some((a) => recordsFor(a, active).length)
                  }
                  onClick={() => setClearTarget(active)}
                />
              </Tooltip>
            </Stack>
          </div>
          <RecordTable<Credential>
            size="small"
            className="credential-table"
            rowKey="id"
            loading={loading && !loaded}
            columns={columns}
            dataSource={visible}
            scroll={{ x: isReplyTest ? 1060 : 970 }}
            pagination={false}
            rowSelection={{
              selectedRowKeys: selected[active],
              onChange: (keys) => setSelected({ ...selected, [active]: keys }),
              getCheckboxProps: (a) => ({
                disabled: pending || !canRun(a),
                "aria-label": `选择 ${a.name}`,
              }),
            }}
            expandable={{
              expandedRowRender: history,
              rowExpandable: (a) => recordsFor(a, active).length > 0,
            }}
            locale={{
              emptyText: (
                <EmptyState
                  description={
                    error ? "读取失败，请刷新重试" : "没有符合筛选条件的凭证"
                  }
                />
              ),
            }}
          />
        </section>
      </section>
      <AppModal
        title={detail ? tests[detail.test].label + "详情" : ""}
        open={!!detail}
        onCancel={() => setDetail(null)}
        footer={null}
        size="wide"
        destroyOnHidden
      >
        {detailError ? (
          <Notice type="error" showIcon title={detailError} />
        ) : detailData && detail ? (
          <RecordDetail
            key={detail.authId + detail.record.id + detail.record.time}
            record={detailData}
            test={detail.test}
          />
        ) : (
          <div className="detail-loading">
            <Spinner />
          </div>
        )}
      </AppModal>
      <AppModal
        title={`清空${clearTarget === "all" ? "全部测试" : clearTarget ? tests[clearTarget].label : ""}记录？`}
        open={!!clearTarget}
        onCancel={() => setClearTarget(null)}
        onOk={() => void clearHistory()}
        okText="清空记录"
        cancelText="取消"
        okButtonProps={{ danger: true, loading: pending }}
      >
        <p>
          此操作对所有凭证生效，删除后无法恢复。正在进行的测试不受影响，完成后仍会保存结果。
        </p>
      </AppModal>
    </main>
  );
}
function Root() {
  return (
    <>
      <Toaster />
      <EvaluationApp />
    </>
  );
}
createRoot(document.getElementById("root")!).render(<Root />);
