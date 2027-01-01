// Exercise the shipped bundle against the isolated local CPA fixture.
const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const webRequire = createRequire(
  require("node:path").join(__dirname, "../web/package.json"),
);
const { JSDOM, VirtualConsole } = webRequire("jsdom");
const { getByRole, getAllByRole, queryByRole, fireEvent, waitFor, within } =
  webRequire("@testing-library/dom");
const hosted = process.argv.includes("--hosted");
const { server, page, auths, detection } = require("./preview.cjs");
auths.find((a) => a.id === "workspace-gamma@example.test.json").priority = 100;
(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error) => {
    if (error.type !== "not-implemented") errors.push(error.message);
  });
  const requests = [];
  let copiedText;
  const channels = [];
  const dom = new JSDOM(page(), {
    url: origin + (hosted ? "/omc/api/v1/plugin-host/v0/resource/plugins/omcpa-codex-candy-eval/ui" : "/ui"),
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      // React scheduling uses MessageChannel in browsers; jsdom omits it.
      window.MessageChannel = class extends (
        require("node:worker_threads").MessageChannel
      ) {
        constructor() {
          super();
          channels.push(this);
        }
      };
      window.TextEncoder = TextEncoder;
      Object.defineProperty(window.navigator, "clipboard", {
        value: { async writeText(text) { copiedText = text; } },
      });
      window.localStorage.setItem(
        "omcpa-codex-candy-eval.omc.v2.settings",
        JSON.stringify({
          candy: { model: "gpt-6.1-sol", effort: "low", runs: 1 },
          pelican: { model: "gpt-6.1-sol", effort: "low" },
        }),
      );
      window.TextDecoder = TextDecoder;
      window.AbortController = AbortController;
      window.AbortSignal = AbortSignal;
      window.matchMedia = () => ({
        matches: false,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() {
          return true;
        },
      });
      window.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
      window.HTMLElement.prototype.scrollIntoView = function () {};
      const computed = window.getComputedStyle.bind(window);
      window.getComputedStyle = (element) => computed(element);
      window.fetch = (path, options = {}) => {
        requests.push({
          path: String(path),
          method: options.method || "GET",
          authorization: options.headers?.Authorization,
          generation: options.headers?.["X-CPA-Plugin-Generation"],
          artifact: options.headers?.["X-CPA-Plugin-SHA256"],
          body: options.body && JSON.parse(options.body),
        });
        return fetch(new URL(path, origin), options);
      };
    },
  });
  global.window = dom.window;
  global.document = dom.window.document;
  const body = dom.window.document.body;
  const role = (role, name) => getByRole(body, role, { name, exact: true });
  const stat = (label, count) =>
    getByRole(body, "button", {
      name: new RegExp("^" + label + "\\s*" + count + "$"),
    });
  const wait = (fn) => waitFor(fn, { container: body, timeout: 15000 });
  try {
    await wait(() => assert(stat("当前凭证", 4)));
    assert.deepEqual(
      [...body.querySelectorAll(".credential-name")].map(
        (node) => node.textContent,
      ),
      [
        "workspace-gamma@example.test",
        "workspace-delta@example.test",
        "workspace-alpha@example.test",
        "workspace-beta@example.test",
      ],
      "priority sorts first; equal priorities preserve the previous plan and source ordering",
    );
    assert(role("button", "测试全部 (3)"));
    assert(role("tab", "全部 4"));
    assert(role("tab", "Codex 4"));
    fireEvent.click(role("tab", "Codex 4"));
    await wait(() =>
      assert.equal(
        role("tab", "Codex 4").getAttribute("aria-selected"),
        "true",
      ),
    );
    assert(role("tab", "全部 4"));
    fireEvent.click(role("tab", "全部 4"));
    await wait(() =>
      assert.equal(role("tab", "全部 4").getAttribute("aria-selected"), "true"),
    );
    assert(
      !queryByRole(body, "tab", { name: /^AI 提供商/ }),
      "auth-file fixtures must not invent an AI provider filter",
    );
    fireEvent.click(role("button", "脱敏"));
    await wait(() =>
      assert.equal(
        role("button", "取消脱敏").getAttribute("aria-pressed"),
        "true",
      ),
    );
    assert(
      [...body.querySelectorAll(".credential-name")].every(
        (node) => node.textContent === "••••••••••••",
      ),
    );
    fireEvent.click(role("button", "取消脱敏"));
    await wait(() =>
      assert(
        [...body.querySelectorAll(".credential-name")].some((node) =>
          node.textContent.includes("@example.test"),
        ),
      ),
    );
    const search = role("searchbox", "搜索凭证");
    assert(role("combobox", "请求方式").textContent.includes("CLI"));
    fireEvent.click(role("combobox", "请求方式"));
    fireEvent.click(await wait(() => role("option", "API")));
    await wait(() => assert(role("combobox", "请求方式").textContent.includes("API")));
    fireEvent.input(search, { target: { value: "alpha" } });
    await wait(() => assert(stat("当前凭证", 1)));
    fireEvent.click(role("checkbox", "选择 workspace-alpha@example.test"));
    await wait(() => assert(role("button", "测试所选 (1)")));
    fireEvent.click(role("button", "测试所选 (1)"));
    await wait(() => assert(stat("测试中", 1)));
    await wait(() => assert(stat("可测试", 1)));
    const run = requests.find((r) => r.path.endsWith("/run"));
    assert.deepEqual(run.body.credential_ids, ["workspace-alpha@example.test.json"]);
    assert(!("model_catalog" in run.body), "the host resolves the available models");
    assert.equal(run.body.model, "gpt-6.1-sol", "keep the saved model");
    assert.equal(run.body.runner, "builtin");
    assert.equal(run.body.runs, 1);
    assert.equal(run.body.method, "candy");
    fireEvent.click(role("button", "展开行"));
    await wait(() => assert(body.textContent.includes("历史记录")));
    fireEvent.click(
      body.querySelector('.history [data-slot="accordion-trigger"]'),
    );
    await wait(() => assert(body.querySelector(".answer-markdown math")));
    const openAnswer = body.querySelector(".answer-markdown");
    dom.window.document.documentElement.dataset.theme = "dark";
    dom.window.document.documentElement.style.setProperty(
      "--accent",
      "#0f766e",
    );
    await wait(() =>
      assert.equal(
        dom.window
          .getComputedStyle(dom.window.document.documentElement)
          .getPropertyValue("--accent")
          .trim(),
        "#0f766e",
      ),
    );
    assert(openAnswer.isConnected, "theme changes preserve expanded history");
    fireEvent.click(role("tab", "指纹检测"));
    await wait(() => assert(role("spinbutton", "每凭证并发")));
    assert(role("combobox", "请求方式").textContent.includes("CLI"));
    assert(body.textContent.includes("每轮限时 180 秒"));
    assert(!body.textContent.includes("失败会重试"));
    // Row expansion is intentionally retained while switching test types.
    if (queryByRole(body, "button", { name: "展开行", exact: true }))
      fireEvent.click(role("button", "展开行"));
    fireEvent.click(role("button", "查看详情"));
    await wait(() => assert(role("dialog", "指纹检测详情")));
    await wait(() => assert(body.textContent.includes("候选模型排行")));
    fireEvent.click(
      within(role("dialog", "指纹检测详情")).getByText(/挑战 1 ·/),
    );
    await wait(() => assert(body.textContent.includes("开发者指令")));
    fireEvent.click(
      within(role("dialog", "指纹检测详情")).getByRole("button", {
        name: "关闭",
        exact: true,
      }),
    );
    await wait(() =>
      assert(
        !queryByRole(body, "dialog", { name: "指纹检测详情", exact: true }),
      ),
    );
    fireEvent.click(role("button", "测试全部 (1)"));
    await wait(() => assert(role("button", "停止")));
    const detectionRun = requests.find((r) =>
      r.path.endsWith("/fingerprint/run"),
    );
    assert.equal(detectionRun.body.concurrency, 3);
    assert.equal(detectionRun.body.runner, "codex_cli");
    assert(!("mode" in detectionRun.body));
    fireEvent.click(role("button", "停止"));
    await wait(() => assert(stat("可测试", 1)));
    assert(requests.some((r) => r.path.endsWith("/cancel")));
    // Partial detections must omit probabilities while retaining rankings and samples.
    detection.status = "partial";
    detection.model_match = false;
    detection.attribution.decision = "partial";
    detection.attribution.probability = null;
    for (const candidate of detection.attribution.results)
      candidate.probability = null;
    fireEvent.click(role("button", "查看详情"));
    await wait(() => assert(body.textContent.includes("有效回答不足三条")));
    assert(body.textContent.includes("候选模型排行"));
    assert(within(role("dialog", "指纹检测详情")).getByText("与测试模型不一致"));
    fireEvent.click(
      within(role("dialog", "指纹检测详情")).getByRole("button", {
        name: "关闭",
        exact: true,
      }),
    );
    await wait(() =>
      assert(
        !queryByRole(body, "dialog", { name: "指纹检测详情", exact: true }),
      ),
    );
    detection.status = "completed";
    detection.attribution.decision = "";
    fireEvent.click(role("button", "查看详情"));
    await wait(() => assert(body.textContent.includes("评分未校准")));
    assert(!body.textContent.includes("有效回答不足三条"));
    fireEvent.click(within(role("dialog", "指纹检测详情")).getByRole("button", { name: "关闭" }));
    await wait(() => assert(!queryByRole(body, "dialog", { name: "指纹检测详情" })));
    detection.attribution.replay = {
      pairs: [{ a: 1, b: 2, edits: 0 }],
      references: [{ sample: 1, model: "claude-sonnet-5.6", edits: 1 }],
    };
    fireEvent.click(role("button", "查看详情"));
    await wait(() => assert(body.textContent.includes("挑战 1 与挑战 2 完全一致")));
    assert(body.textContent.includes("参考序列 claude-sonnet-5.6 仅差 1 处"));
    assert(body.textContent.includes("不计算归因概率"));
    fireEvent.click(within(role("dialog", "指纹检测详情")).getByRole("button", { name: "关闭" }));
    await wait(() => assert(!queryByRole(body, "dialog", { name: "指纹检测详情" })));
    delete detection.attribution.replay;
    detection.attribution.decision = "not_model";
    fireEvent.click(role("button", "查看详情"));
    await wait(() => assert(body.textContent.includes("因此未生成排名")));
    assert(!body.textContent.includes("候选模型排行"));
    fireEvent.click(
      within(role("dialog", "指纹检测详情")).getByRole("button", {
        name: "关闭",
        exact: true,
      }),
    );
    await wait(() =>
      assert(
        !queryByRole(body, "dialog", { name: "指纹检测详情", exact: true }),
      ),
    );
    fireEvent.click(role("tab", "画鹈鹕"));
    await wait(() => assert(role("button", "放大查看鹈鹕动画")));
    await wait(() => assert(body.querySelector('iframe[title="鹈鹕动画预览"]')));
    const preview = new URL(requests.find(r => r.path.includes("/pelican/record?")).path, origin);
    assert.equal(preview.searchParams.get("credential_id"), "workspace-alpha@example.test.json");
    assert.equal(preview.searchParams.get("id"), "pl-demo");
    assert(role("combobox", "请求方式").textContent.includes("CLI"));
    assert(body.textContent.includes("每轮限时 600 秒"));
    fireEvent.click(role("button", "放大查看鹈鹕动画"));
    await wait(() => assert(role("dialog", "画鹈鹕详情")));
    await wait(() =>
      assert(
        body
          .querySelector('iframe[title="鹈鹕动画"]')
          .getAttribute("sandbox") === "allow-scripts",
      ),
    );
    fireEvent.click(
      within(role("dialog", "画鹈鹕详情")).getByRole("button", {
        name: "关闭",
        exact: true,
      }),
    );
    await wait(() =>
      assert(!queryByRole(body, "dialog", { name: "画鹈鹕详情", exact: true })),
    );
    fireEvent.click(role("combobox", "测试版本"));
    await wait(() => assert(role("option", "多合一版")));
    fireEvent.click(role("option", "多合一版"));
    await wait(() =>
      assert(role("combobox", "测试版本").textContent.includes("多合一版")),
    );
    fireEvent.click(role("button", "查看题目"), { detail: 1 });
    await wait(() => assert(role("button", "复制 / Copy")));
    const copyPrompt = role("button", "复制 / Copy");
    const prompt = copyPrompt.parentElement.querySelector("pre");
    assert(prompt?.textContent);
    fireEvent.click(copyPrompt);
    await wait(() => assert(role("button", "已复制 / Copied")));
    assert.equal(copiedText, prompt.textContent);
    fireEvent.click(role("button", "测试全部 (1)"));
    await wait(() =>
      assert(
        requests.some(
          (r) =>
            r.path.endsWith("/pelican/run") && r.body?.variant === "all-in-one" && r.body.runner === "codex_cli",
        ),
      ),
    );
    await wait(() => assert(!role("button", "测试全部 (1)").disabled));
    fireEvent.click(role("tab", "Ciallo"));
    await wait(() => assert(role("tabpanel", "Ciallo")));
    assert(!queryByRole(body, "combobox", { name: "测试方法" }));
    assert(role("combobox", "请求方式").textContent.includes("CLI"));
    assert(body.textContent.includes("各检测共用 4 个 CLI 进程名额，排队上限 180 秒，每轮限时 60 秒"));
    assert(!body.textContent.includes("Ciallo 规则（非模型身份鉴定）"));
    assert(!body.textContent.includes("历史按当前规则显示"));
    assert(!body.textContent.includes("仅供娱乐，不能确认模型身份或能力"));
    fireEvent.click(role("button", "测试全部 (1)"));
    await wait(() =>
      assert(
        requests.some(
          (r) => r.path.endsWith("/run") && r.body?.method === "ciallo" && r.body.runner === "codex_cli",
        ),
      ),
    );
    await wait(() => assert(stat("测试中", 1)));
    await wait(() => assert(stat("可测试", 1)));
    await wait(() => assert(body.textContent.includes("Ciallo 通过")));
    assert(!body.textContent.includes("答对"));
    fireEvent.click(role("tab", "糖果题"));
    await wait(() => assert(role("tabpanel", "糖果题")));
    assert(!body.textContent.includes("Ciallo 通过"));
    assert(role("combobox", "请求方式").textContent.includes("API"));
    await wait(() => assert(!role("button", "清空糖果题记录").disabled));
    fireEvent.click(role("button", "清空糖果题记录"));
    await wait(() => assert(role("dialog", "清空糖果题记录？")));
    assert.equal(
      requests.filter((r) => r.method === "DELETE").length,
      0,
      "opening clear confirmation must not delete",
    );
    fireEvent.click(
      within(role("dialog", "清空糖果题记录？")).getByRole("button", {
        name: /^取\s*消$/,
      }),
    );
    await wait(() =>
      assert(
        !queryByRole(body, "dialog", {
          name: "清空糖果题记录？",
          exact: true,
        }),
      ),
    );
    assert.equal(requests.filter((r) => r.method === "DELETE").length, 0);
    fireEvent.click(role("tab", "音频检测"));
    await wait(() => assert(role("tabpanel", "音频检测")));
    assert(role("combobox", "请求方式").textContent.includes("CLI"));
    const alpha = auths.find(a => a.id === "workspace-alpha@example.test.json");
    assert(alpha.use_siwc);
    assert(!role("button", "测试").disabled);
    assert(!role("button", "测试全部 (1)").disabled);
    assert(body.textContent.includes("音频检测使用普通 OAuth"));
    const refresh = () => fireEvent.click(role("button", "刷新凭证和模型"));
    alpha.unavailable = true;
    refresh();
    await wait(() => assert(role("button", "测试全部 (0)").disabled));
    assert(role("button", "测试").disabled, "OAuth routing must still respect cooldowns");
    delete alpha.unavailable;
    refresh();
    await wait(() => assert(!role("button", "测试全部 (1)").disabled));
    fireEvent.click(role("combobox", "请求方式"));
    const apiOption = await wait(() => role("option", "API"));
    assert.deepEqual(getAllByRole(body, "option").map(o => o.textContent.trim()), ["CLI", "API"]);
    fireEvent.click(apiOption);
    await wait(() => assert(!role("button", "测试全部 (1)").disabled));
    fireEvent.click(role("button", "测试全部 (1)"));
    const audioRun = await wait(() => {
      const req = requests.find(r => r.path.endsWith("/audio/run"));
      assert(req);
      return req;
    });
    assert.equal(audioRun.body.model, "gpt-6.3-astra");
    assert.equal(audioRun.body.runner, "builtin");
    assert.equal(audioRun.body.effort, undefined);
    await wait(() => assert(role("button", "停止")));
    await wait(() => assert(within(body).getByText("听到音频", {selector: ".result-cell .status-label-text"})));
    if (queryByRole(body, "button", {name: "展开行", exact: true}))
      fireEvent.click(role("button", "展开行"));
    fireEvent.click(await wait(() => role("button", "查看详情")));
    const audioDetail = await wait(() => role("dialog", "音频检测详情"));
    assert(within(audioDetail).getByText("LSLLSL"));
    assert(!requests.some(r => r.path.includes("/audio/record?")));
    fireEvent.click(within(audioDetail).getByRole("button", {name:"关闭", exact:true}));
    await wait(() => assert(!queryByRole(body, "dialog", {name:"音频检测详情"})));
    assert(role("combobox", "请求方式").textContent.includes("API"));
    fireEvent.click(role("combobox", "请求方式"));
    fireEvent.click(await wait(() => role("option", "CLI")));
    await wait(() => assert(body.textContent.includes("通过 codex app-server 提交音频")));
    assert(!role("button", "测试全部 (1)").disabled);
    fireEvent.input(search, { target: { value: "beta" } });
    await wait(() => assert(!role("button", "测试全部 (1)").disabled));
    fireEvent.click(role("button", "测试全部 (1)"));
    await wait(() => assert(requests.some(r => r.path.endsWith("/audio/run") && r.body.runner === "codex_cli" && r.body.credential_ids[0] === "workspace-beta@example.test.json")));
    await wait(() => assert(stat("测试中", 1)));
    await wait(() => assert(stat("可测试", 1)));
    assert(body.querySelector(".result-model").textContent.includes("CLI"));
    fireEvent.input(search, { target: { value: "alpha" } });
    await wait(() => assert(!role("checkbox", "选择 " + alpha.name).disabled));
    assert(!role("button", "测试").disabled);
    fireEvent.click(role("checkbox", "选择 " + alpha.name));
    await wait(() => assert(!role("button", "测试所选 (1)").disabled));
    fireEvent.click(role("button", "测试"));
    await wait(() => assert(requests.some(r => r.path.endsWith("/audio/run") &&
      r.body.runner === "codex_cli" && r.body.credential_ids.length === 1 && r.body.credential_ids[0] === alpha.id)));
    await wait(() => assert(stat("测试中", 1)));
    await wait(() => assert(stat("可测试", 1)));
    assert(body.querySelector(".result-model").textContent.includes("CLI"));
    assert(alpha.use_siwc && !requests.some(r => r.method === "PATCH" && typeof r.body?.use_siwc === "boolean"),
      "testing audio must not toggle SIWC");
    fireEvent.click(role("checkbox", "选择 " + alpha.name));
    fireEvent.click(role("button", "清空音频检测记录"));
    const confirmAudio = await wait(() => role("dialog", "清空音频检测记录？"));
    fireEvent.click(within(confirmAudio).getByRole("button", {name:"清空记录"}));
    await wait(() => assert(requests.some(r => r.method === "DELETE" && r.path.endsWith("/audio/records"))));
    await wait(() => assert(role("button", "清空音频检测记录").disabled));
    fireEvent.click(role("tab", "糖果题"));
    await wait(() => assert(!role("button", "清空糖果题记录").disabled));
    for (const [id, priority] of [
      ["supplier-a", 1000],
      ["supplier-b", 2000],
    ]) {
      auths.push({
        ...auths[0],
        id,
        name: id,
        source: "ai_providers",
        provider: "openai-compatibility",
        base_url: `https://${id}.example.test`,
        plan_type: undefined,
        priority,
        results: [],
        detections: [],
        pelicans: [],
      });
    }
    fireEvent.input(search, { target: { value: "" } });
    fireEvent.click(role("button", "刷新凭证和模型"));
    await wait(() => assert(stat("当前凭证", 6)));
    assert.deepEqual(
      [...body.querySelectorAll(".credential-name")].map(
        (node) => node.textContent,
      ),
      [
        "workspace-gamma@example.test",
        "workspace-delta@example.test",
        "workspace-alpha@example.test",
        "workspace-beta@example.test",
        "supplier-a.example.test",
        "supplier-b.example.test",
      ],
      "high-priority suppliers remain below credentials and preserve supplier order",
    );
    // New upstream SIWC capability uses our shipped Base UI and excludes suppliers.
    fireEvent.click(role("tab", "SIWC 检测"));
    await wait(() => assert(role("tabpanel", "SIWC 检测")));
    await wait(() => assert(stat("当前凭证", 4)));
    assert(role("button", "测试全部 (1)"));
    assert(body.textContent.includes("订阅共享受限"));
    assert(!body.textContent.includes("supplier-a.example.test"));
    assert(role("switch", "使用 SIWC workspace-gamma@example.test").disabled);
    assert(role("switch", "启用 workspace-delta@example.test").disabled, "nested auth files are read-only");
    const enabled = "启用 workspace-beta@example.test";
    for (const disabled of [true, false]) {
      await wait(() => assert(!role("switch", enabled).disabled));
      fireEvent.click(role("switch", enabled));
      await wait(() => assert(requests.some(r => r.method === "PATCH" &&
        r.path.endsWith("/credentials") &&
        r.body?.id === "workspace-beta@example.test.json" && r.body.disabled === disabled)));
      await wait(() => assert.equal(role("switch", enabled).getAttribute("aria-checked"), String(!disabled)));
    }
    const betaSwitch = role("switch", "使用 SIWC workspace-beta@example.test");
    assert.equal(betaSwitch.getAttribute("aria-checked"), "false");
    fireEvent.click(betaSwitch);
    await wait(() => assert(requests.some(r => r.path.endsWith("/credentials") && r.method === "PATCH" && r.body?.id === "workspace-beta@example.test.json" && r.body?.use_siwc === true)));
    await wait(() => assert.equal(role("switch", "使用 SIWC workspace-beta@example.test").getAttribute("aria-checked"), "true"));
    await wait(() => assert(role("button", "测试全部 (2)")));
    fireEvent.click(role("checkbox", "选择 workspace-beta@example.test"));
    await wait(() => assert(role("button", "测试所选 (1)")));
    fireEvent.click(role("button", "测试所选 (1)"));
    await wait(() => assert(requests.some(r => r.path.endsWith("/siwc/run") && r.body?.credential_ids?.[0] === "workspace-beta@example.test.json")));
    await wait(() => assert(stat("测试中", 1)));
    await wait(() => {
      const result = within(body).getByText("SIWC 可用", {selector: ".result-cell .status-label-text"});
      assert(within(result.closest(".result-cell")).getByText("Ciallo 未通过"));
    });
    fireEvent.input(search, { target: { value: "workspace-beta" } });
    await wait(() => assert(stat("当前凭证", 1)));
    fireEvent.click(role("button", "展开行"));
    await wait(() => assert(body.querySelector(".history").textContent.includes("Ciallo 未通过")));
    fireEvent.click(role("button", "查看详情"));
    const siwcDetail = await wait(() => role("dialog", "SIWC 检测详情"));
    assert(within(siwcDetail).getByText("SIWC 可用"));
    assert(within(siwcDetail).getByText("Ciallo 未通过"));
    assert(within(siwcDetail).getByText("Ciao! 👋"));
    assert(!requests.some(r => r.path.includes("/siwc/record?")), "SIWC records are already complete in state");
    const base = "/v8/management/plugin-routes/omcpa-codex-candy-eval/plugins/omcpa-codex-candy-eval/";
    assert.equal(requests.filter(r => r.path === "/v8/management/plugins").length, 1);
    assert(!requests.some(r => r.path === base + "credentials/sync"));
    assert(requests.some(r => r.path === base + "credentials" && r.method === "PATCH"));
    assert(requests.some(r => r.path === base + "state"));
    for (const r of requests) {
      assert(r.path.startsWith(base) || r.path === "/v8/management/plugins");
      const scoped = r.path.startsWith(base);
      assert.equal(r.generation, scoped ? "45" : undefined);
      assert.equal(r.artifact, scoped ? "a".repeat(64) : undefined);
    }
    if (hosted) {
      assert(requests.every(r => r.authorization === undefined), "hosted management requests use the OMC session");
      assert.equal(dom.window.localStorage.getItem("omcpa-codex-candy-eval.catalog.v1"), null, "shared session catalogs stay in memory");
    }
    assert.deepEqual(errors, []);
    console.log(
      "Shipped React UI passed: search, selection, run and polling, history, detection ranking, partial/not-model outcomes and cancellation, sandboxed pelican, audio run, detail and isolated clear.",
    );
  } finally {
    dom.window.close();
    for (const channel of channels) {
      channel.port1.close();
      channel.port2.close();
    }
    await new Promise((resolve) => server.close(resolve));
    server.closeAllConnections?.();
  }
})().catch((error) => {
  console.error(String(error.stack || error).slice(0, 3500));
  process.exitCode = 1;
});
