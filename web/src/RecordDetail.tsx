import {
  DetailList,
  DisclosureList,
  Notice,
  ProgressMeter,
  RecordTable,
  Stack,
  Tooltip,
} from "./presentation";
import React, { useMemo } from "react";

import { StatusLabel } from "./omc-next/components/common/StatusLabel";
import { fmtTime, percent, runnerLabel, verdict, type RecordData, type Test } from "./model";
const md = window
  .markdownit({ breaks: true })
  .disable(["link", "image", "autolink"])
  .use(window.markdownItCjkFriendly)
  .use(window.texmath, {
    engine: window.temml,
    delimiters: ["dollars", "brackets"],
  });
export function Answer({ record }: { record: RecordData }) {
  const html = useMemo(
    () => (record.error ? "" : md.render(record.answer || "")),
    [record.answer, record.error],
  );
  return record.error ? (
    <Notice type="error" title={record.error} showIcon />
  ) : (
    <div
      className="answer-markdown"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
export function RecordMeta({ record: r, test }: { record: RecordData; test?: Test }) {
  return (
    <div className="record-meta">
      <span>{fmtTime(r.time)}</span>
      {r.method && (
        <span>{r.method === "ciallo" ? "Ciallo 回复规则" : "糖果题"}</span>
      )}
      {r.verdict_rule && <span>按 ciallo / ciao 词语规则判定</span>}
      <span>
        {r.model}
        {r.effort ? ` · ${r.effort}` : ""}
        {test !== "siwc" && " · " + runnerLabel(r.runner)}
      </span>
      <span>
        {r.duration_ms == null ? "—" : (r.duration_ms / 1000).toFixed(1) + "s"}
      </span>
      <span>
        输入 {r.input_tokens?.toLocaleString() ?? "—"} · 输出{" "}
        {r.output_tokens?.toLocaleString() ?? "—"} · 推理{" "}
        {r.reasoning_tokens?.toLocaleString() ?? "—"}
      </span>
    </div>
  );
}
export function ResultLabels({ state, error }: { state: ReturnType<typeof verdict>; error?: string }) {
  const status = <StatusLabel tone={state.tone}>{state.label}</StatusLabel>;
  if (!state.reply) return error ? <Tooltip title={error}>{status}</Tooltip> : status;
  return (
    <Stack wrap>
      {status}
      <StatusLabel tone={state.reply.tone}>{state.reply.label}</StatusLabel>
    </Stack>
  );
}
export function RecordDetail({
  record: r,
  test,
}: {
  record: RecordData;
  test: Test;
}) {
  const a = r.attribution || {};
  const matches = [
    ...(a.replay?.references ?? []).map((m: {sample: number; model: string; edits: number}) =>
      ({ label: `挑战 ${m.sample} 与参考序列 ${m.model}`, edits: m.edits })),
    ...(a.replay?.pairs ?? []).map((m: {a: number; b: number; edits: number}) =>
      ({ label: `挑战 ${m.a} 与挑战 ${m.b}`, edits: m.edits })),
  ];
  const state = verdict(r, test);
  return (
    <div className="record-detail">
      <RecordMeta record={r} test={test} />
      <ResultLabels state={state} />
      {test === "audio" && r.status === "client_omitted" && (
        <p>Codex 客户端根据模型信息省略了音频。插件已在本地停止，未向上游模型发送请求。可用 API 单独检测上游。</p>
      )}
      {test === "audio" && r.answer && <p className="mono">{r.answer}</p>}
      {test === "siwc" && state.reply && (
        r.answer ? <Answer record={r} /> : <p className="secondary">模型未返回文本</p>
      )}
      {test === "siwc" && (r.code || r.http_status) && <p className="mono">{r.code}{r.http_status ? ` · HTTP ${r.http_status}` : ""}</p>}
      {r.error && <Notice type="error" showIcon title={r.error} />}
      {(test === "candy" || test === "ciallo") && <Answer record={r} />}
      {test === "pelican" && r.html && (
        <iframe
          title="鹈鹕动画"
          className="pelican-frame"
          sandbox="allow-scripts"
          srcDoc={r.html}
        />
      )}
      {test === "detection" && (
        <>
          {r.attribution && a.decision !== "not_model" && (
            <>
              {state.comparison && <p className="secondary">{state.comparison}</p>}
              <DetailList
                size="small"
                bordered
                items={[
                  {
                    key: "p",
                    label: "最接近的模型",
                    children: a.prediction_name || a.prediction,
                  },
                  {
                    key: "prob",
                    label: "归因概率",
                    children: percent(a.probability),
                  },
                  {
                    key: "fam",
                    label: "模型家族",
                    children: a.family_prediction_name,
                  },
                  {
                    key: "used",
                    label: "有效回答",
                    children: `${a.used_outputs ?? 0} / ${window.CANDY_CONFIG.detection.requests}`,
                  },
                ]}
              />
              {matches.length > 0 && (
                <p>检测到重复序列：{matches.map(m => m.label + (m.edits === 0 ? " 完全一致" : ` 仅差 ${m.edits} 处`)).join("；")}。</p>
              )}
              {a.probability == null && (
                <p className="secondary">
                  {a.decision === "partial" || r.status === "partial"
                    ? "有效回答不足三条，仅给出排名，不计算归因概率。"
                    : matches.some(m => m.edits === 0)
                      ? "检测到完全重复的序列，不计算归因概率。"
                      : "评分未校准，不计算归因概率。"}
                </p>
              )}
              <h3>候选模型排行</h3>
              <RecordTable
                size="small"
                pagination={false}
                rowKey="model"
                dataSource={a.results || []}
                columns={[
                  {
                    title: "模型",
                    render: (_: unknown, v: any) => v.display_name || v.model,
                  },
                  {
                    title: "归因概率",
                    dataIndex: "probability",
                    render: (v: number | null) =>
                      v == null ? (
                        "—"
                      ) : (
                        <ProgressMeter
                          percent={Math.max(0, Math.min(100, v * 100))}
                          format={() => percent(v)}
                        />
                      ),
                  },
                ]}
              />
            </>
          )}
          {a.decision === "not_model" && (
            <Notice
              type="warning"
              showIcon
              title="数字序列的变化方式与参考库中的语言模型不同，因此未生成排名。"
            />
          )}
          {r.status === "partial" && <p className="secondary">部分结果</p>}
          <h3>挑战记录</h3>
          <DisclosureList
            items={(r.samples || []).map((s: any, i: number) => ({
              key: String(i),
              label: `挑战 ${i + 1} · ${s.parsed_numbers} / ${s.expected_count} 个数字 · ${s.accepted ? "有效" : "未计入"}`,
              children: (
                <>
                  <p className="secondary">请求次数 {s.attempts || 1}</p>
                  {s.instructions && (
                    <>
                      <h3>开发者指令</h3>
                      <pre>{s.instructions}</pre>
                    </>
                  )}
                  <h3>提示词</h3>
                  <pre>{s.prompt}</pre>
                  {s.error && <Notice type="error" title={s.error} />}
                  <pre>{s.text}</pre>
                </>
              ),
            }))}
          />
        </>
      )}
    </div>
  );
}
