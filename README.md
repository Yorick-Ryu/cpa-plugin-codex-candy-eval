# Codex Candy Eval · OMC Edition

基于 [haowang02/cpa-plugin-codex-candy-eval](https://github.com/haowang02/cpa-plugin-codex-candy-eval) 的 OMC 界面分支，保留上游 MIT 许可及测试能力。

- 使用 OMCPA v0.4.1 同款 React 19 + Base UI + Tailwind 组件：按钮、选择器、输入框、标签页、表格、开关、进度条、弹窗和提示。
- 直接复用 OMC 的 `createThemeConfig`、`StatTiles` 和 `StatusLabel` 源码，保留其 MIT 许可。
- 自动跟随 OMC 的深浅色、自定义配色和字体；独立页面跟随系统主题。
- 凭证默认按优先级从高到低排列，同优先级保留原有的套餐与来源顺序；AI 供应商始终放在底部，并保留供应商原顺序。
- 同步上游 v0.4.11，支持糖果题、Ciallo、指纹检测、音频检测、画鹈鹕及 SIWC 检测，保留当前筛选范围的凭证概览。SIWC 页支持绑定状态、通道开关、结果分类和独立历史。
- 嵌入 OMCPA 时复用宿主登录会话，不读取旧面板密钥。独立打开仍支持 CPA 管理密钥。两种模式均直接使用 CPA 宿主提供的模型和凭证列表。
- 历史格式升级到 schema 4，新增独立音频记录，保留已有测试历史。首次加载 schema 3 时，插件会将原文件保留为 `.v3.json`。旧版本无法直接读取 schema 4。
- 插件 ID 为 `omcpa-codex-candy-eval`，与原版 `cpa-codex-candy-eval` 独立，可同时加载；接口、测试记录和浏览器偏好分别保存。

从旧 OMC 版本升级：自 `v0.4.0-omc.3` 起使用独立 ID。安装新插件后，旧版配置和历史文件不会被自动修改。需要迁移记录时，先确认两边都没有运行测试，再将 `plugins/cpa-codex-candy-eval-state.json` 复制到 `plugins/omcpa-codex-candy-eval-state.json`，然后加载新插件；已有新历史时不要覆盖。定时巡检脚本也需将插件接口改为新 ID。

验证：`npm ci --prefix web`、`npm --prefix web run check`、`npm --prefix web run build`、`node scripts/test-react.mjs`、`node scripts/test-components.cjs`、`node scripts/test-theme.cjs`、`node scripts/test-scroll.cjs`、`go vet ./...`、`go test -race ./...`。

本地预览：`node scripts/preview.cjs`，打开 `http://127.0.0.1:4178`；使用本地合成凭证和 API 模拟服务，不连接生产 CPA。

[组件来源与构建说明](docs/omc-ui.md)

![OMC 暗色界面](docs/images/omc/dark.jpg)

[浅色预览](docs/images/omc/light.jpg) · [手机预览](docs/images/omc/mobile.jpg)

生产安装需要替换共享库并由宿主重新加载插件。仓库的 `scripts/deploy.sh` 会重启 CPA，执行前必须获得当前任务明确授权。界面预览和测试使用本地合成数据。

---

# 降智测试（CLIProxyAPI 插件）

在 [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) 管理面板中用**糖果题**、**Ciallo**、**指纹检测**、**音频检测**、**画鹈鹕**和 **SIWC 检测**测试 Codex 凭证。

| 测试项目 | 用途 | 每个凭证的请求次数（不含重试） | 单次时限 |
| --- | --- | --- | --- |
| 糖果题 | 检查逻辑题答案 | 1–10 次 | CLI 1 分钟，API 10 分钟 |
| Ciallo | 检查问候语的回复风格 | 1–10 次 | CLI 1 分钟，API 10 分钟 |
| 指纹检测 | 比对数字序列和参考库 | 3 次 | 3 分钟 |
| [音频检测](#音频检测) | 检查模型能否识别长短蜂鸣音 | 1 次 | 3 分钟 |
| 画鹈鹕 | 检查绘图和动画效果 | 1 次 | 10 分钟 |
| SIWC 检测 | 通过 SIWC 发送 `ciallo`，分别显示通道可用性和 Ciallo 判定 | 1 次 | 1 分钟 |

SIWC 请求正常完成即为当次可用。回复中仅出现独立词 `ciallo` 时通过，仅出现 `ciao` 时未通过，两者都有或都没有时无法判断。此结果仅供初筛。请求失败或跳过时不判分，原有可用性记录不补判。

![example](docs/images/example.png)

## 安装

### CPA 版本要求

上游最低要求 CPA [v8.0.37](https://github.com/router-for-me/CLIProxyAPI/releases/tag/v8.0.37)。OMC 版还需要支持运行代次校验的 v8 插件管理路由，不回退到旧版管理接口。账号开关只支持认证目录根层的独立 `.json` 文件，供应商配置请在 CPA 管理。

### 插件商店

CPA 管理面板（CPAMC、CPAMP 或 Oh My CPA）插件商店搜索安装 `omcpa-codex-candy-eval`，并在面板左侧打开「降智测试」。

<details>
<summary>用脚本或手动安装</summary>

进入 CPA 工作目录，执行对应的安装命令。macOS 和 Linux：

```sh
curl -fsSL https://raw.githubusercontent.com/Yorick-Ryu/cpa-plugin-codex-candy-eval/main/install.sh | sh
```

Windows 请先停止 CPA，再在 PowerShell 中运行：

```powershell
irm https://raw.githubusercontent.com/Yorick-Ryu/cpa-plugin-codex-candy-eval/main/install.ps1 | iex
```

也可以从 [Releases](https://github.com/Yorick-Ryu/cpa-plugin-codex-candy-eval/releases/latest) 下载对应平台的压缩包，解压后将插件文件重命名为 `omcpa-codex-candy-eval-v<版本号>.<扩展名>`，放入对应的 `plugins/<系统>/<架构>/` 目录。

在 CPA 的 `config.yaml` 中启用插件：

```yaml
plugins:
  enabled: true
  dir: "plugins"
  configs:
    omcpa-codex-candy-eval:
      enabled: true
```

</details>

## 使用

各测试页的模型下拉框优先显示 GPT 系列，包括带供应商前缀的模型。搜索和请求仍使用完整模型名，切换页面会保留各页的选择。指纹检测的候选排名只取决于评分。

在「凭证」标题右侧选择类型，默认「认证文件 · codex」，也可选择「全部凭证」。点击凭证旁的按钮单独测试，或勾选多个凭证批量测试。未勾选时，批量操作针对当前类型下的全部可用凭证。

### 检测的请求方式

糖果题、Ciallo、指纹检测、音频检测和画鹈鹕在管理页面默认使用「CLI」，可切换到「API」。请求均通过 CPA 执行。浏览器分别保存各页的选择。最近结果和历史记录显示请求方式，未标注方式的旧记录归入 API。糖果题和 Ciallo 按请求方式分别统计。SIWC 检测仍走独立入口。

选择 CLI 时，音频检测通过 `codex app-server` 创建临时会话，其他检测每轮启动一个 `codex exec --ephemeral` 进程。两者都使用空工作目录与独立的 `CODEX_HOME`。每个进程仅向自己的回环端口提交一次请求。插件用选中的凭证 ID 调用 CPA 的模型接口。CLI 不接收账号令牌、管理密钥或上游代理密码。插件只把最终文本返回给 CLI，不交给它执行工具调用。该模式仅支持当前可用的 Codex 认证文件。失败时不改用 API 或其他账号。CPA 自身的重试策略仍适用。

检测进程的临时配置会关闭使用分析、反馈上传、OpenTelemetry 导出、Statsig 实验配置、插件同步和启动更新检查，并停用 CLI 命令历史。内置 API 模式生成的 Codex 请求也将 `analytics_enabled` 设为 `false`。检测结果仍由插件保存。这些设置仅影响本插件，不修改系统网络规则。升级 CLI 后，建议在隔离环境里复查后台联网。

- **批量调度** 每个插件实例默认最多同时运行 4 个 CLI 进程，所有检测项和巡检任务共享名额。每道指纹题单独占用一个名额。可在加载插件前设置 CPA 进程的 `CPA_CANDY_CLI_CONCURRENCY`，支持 1 到 8 的整数，缺省或无效时采用 4。页面会显示实际生效值。单核主机可先设置为 2。
- **超时** 每轮在 CLI 进程池中最多排队 180 秒，取得名额后再启动进程。糖果题和 Ciallo 每轮限时 60 秒，指纹每题和音频每次限时 3 分钟，画鹈鹕限时 10 分钟。CLI 无法启动、排队或执行超时会跳过该轮。指纹仍有有效回答时会保留部分结果。若 CPA 正在建立上游连接且尚未返回流 ID，插件先报告超时，清理完成后再释放名额。取消任务同样会清理进程和临时目录。
- **运行环境** 需要在 CPA 进程所在的环境安装 `codex`，或用 `CPA_CANDY_CODEX_BIN` 指定可执行文件的绝对路径。使用容器时要在容器内验证路径，npm 发行版还需 Node 及对应架构的原生程序。无需在容器里登录账号。已用 CLI 0.180.0 和模拟模型服务测试。
- **接口** `/audio/run`、`/candy/run`、`/fingerprint/run` 和 `/pelican/run` 的 `runner` 统一使用 `codex_cli`（CLI）或 `builtin`（API）。省略时，音频默认使用 CLI，指纹和画鹈鹕默认使用 API，糖果题和 Ciallo 读取 `CPA_CANDY_RUNNER`，未配置时使用 API。CLI 需要独立模型名。糖果题、Ciallo 和画鹈鹕可通过 `effort` 设置推理强度，选择 `none` 时沿用 CLI 默认值。
- **验证** `CPA_CANDY_TEST_CLI=1 go test -count=1 -run '^TestCLI' ./internal/plugin` 启动已安装的 CLI，使用模拟凭证和模型回包检查并发隔离、失败和取消。不会连接真实 CPA 账号。

### 糖果题

选择模型、推理强度和每凭证次数，点击「测试」。推理强度选择 `none` 时由 CPA 决定。

正确答案为 **21**。展开凭证可查看历次回答，正确率按当前选择的模型、请求方式和推理强度统计。

### 指纹检测

插件从 36 道数字挑战中随机抽取 3 道，在本地与 90 个模型的指纹比对。「每凭证并发」可设为 1–3。CLI 模式下，每道题通过独立配置的 `developer_instructions` 传入该题附带的开发者指令，用户提示词保持独立。展开凭证并点击「查看详情」，可查看各题回答和候选排名。

- 三条回答都有效且没有完全重复的序列时，按模型平衡参考样本权重，结合数字转移规律对初排前四名重新评分。归因概率只反映库内的相对可能性，不能证明实际模型身份。
- 只有一两条有效或检测到完全重复序列时，仅显示排名。若序列特征不像语言模型回答，则不生成排名。

测试 `gpt-6.1-sol` 时命中 `gpt-6-astra` 视为一致。自 v0.4.9 起，`deepseek-flash` 对应 `deepseek-v4.1-flash-1214`。旧记录按当时的 1017 版本判断。页面与巡检共用记录中的 `model_match`，后续别名变化不会改写已有结果。

### 音频检测

| 请求方式 | 音频由谁发送 |
| --- | --- |
| CLI | 插件通过 `codex app-server` 的 `turn/start` 提交文字和 WAV。客户端决定是否保留音频，插件核对原始音频后才转发。 |
| API | 插件直接构造包含文字和 WAV 的请求。 |

音频检测的 CLI 模式使用可用的 Codex 认证文件。插件用本机 Codex CLI 的版本和 `codex_exec` 标识初始化 `codex app-server`，由它生成与 `codex exec` 一致的 User-Agent。CPA 按普通 OAuth 处理，无需关闭凭证的 SIWC 开关。独立的「SIWC 检测」仍走 SIWC 通道。

如果客户端未发送完整音频，插件会在本地停止，不会向模型发起请求，也不会自动切换检测方式。

插件向所选模型发送一段蜂鸣音，要求用 L 和 S 表示长短。模型列表中有 `gpt-6.3-astra` 时优先选用，也可以手动切换。每个凭证最多向模型发一次请求。

| 结果 | 含义 |
| --- | --- |
| 客户端未发送音频 | Codex 根据本地模型信息明确省略了音频，结果不代表上游模型的能力 |
| 听到音频 | 回复只含 L 和 S，不要求数量和顺序完全正确 |
| 不支持音频 | 上游明确拒绝该模型的音频输入 |
| 没听到 | 请求成功，回复未给出符合格式的长短音序列，可在历史中查看回答 |

检测结果仅供初筛，不能据此确认实际模型身份。

### 画鹈鹕

选择模型、推理强度和版本，点击「测试」。

- **原版**：模型写出一个用 SVG 绘制鹈鹕骑自行车动画的 HTML 页面。
- **多合一版**：模型画一张 SVG 图片，鹈鹕骑车在孙悟空驾驶的飞机机翼上，翅膀托着秦始皇骑的北极熊，并喊出糖果题的答案。

列表和历史记录显示缩略画面，点击即可放大查看，动画在放大后播放。

### SIWC 检测

在 CPA 的「OAuth 登录」中绑定 SIWC，开启凭证的「使用 SIWC」，选择模型后点击「检测」。未绑定的 Codex 凭证会提示先绑定。

`use_siwc` 关闭时无法检测，开启后也会用于该凭证的非 Codex 客户端请求。检测结果区分 SIWC 可用、订阅共享受限、认证异常和额度限制，可作为账号风控的参考。

### 记录与额度

- 测试会消耗凭证额度。使用 API 的糖果题、指纹检测、音频检测和画鹈鹕每次请求都以新会话的完整 Codex CLI 上下文发出，输入约 1.1 万 Token。SIWC 检测仅发送简短请求。
- 每个凭证的每种测试都保留最近 20 次记录，刷新或重启后仍可查看。
- 点击标签栏右侧的垃圾桶可清空全部测试记录；凭证列表右上角的垃圾桶只清空当前测试的记录。
- SIWC 检测、音频检测与 CLI 每轮只提交一次。其他测试遇到请求失败或无效回答时最多尝试 3 次。凭证冷却、额度用尽及糖果题答错不重试。耗时和 Token 包含所有重试；CPA 自身的重试由其配置决定。

### 定时巡检

巡检脚本定时用糖果题测试账号，默认跳过 Free 订阅。每个账号先测一次，状态变化须经两次复测确认；降智账号恢复前的复测等待 240 秒。开启自动调整后，脚本改变 priority，并通过 ntfy 或 Bark 通知恢复或降智。部署方法见 [定时糖果巡检](docs/inspection.md)。

<details>
<summary>让 AI 助手帮你部署巡检脚本</summary>

```text
请按照 https://raw.githubusercontent.com/Yorick-Ryu/cpa-plugin-codex-candy-eval/main/docs/inspection.md 在本机部署定时糖果巡检。

请先和我确认 CPA 地址、巡检频率、凭证范围、测试模型和推理强度，以及是否自动调整优先级、是否发送通知。其余选项保留默认值。

请告诉我在哪里填写管理密钥和通知凭据，等我在本机填好后，先手动运行一次。确认巡检正常后，再配置定时任务并告诉我日志位置。
```

</details>

## 致谢

- [codex-candy-eval](https://github.com/haowang02/codex-candy-eval)
- [Dubias](https://github.com/Ikaleio/dubias) — 指纹检测使用的数字指纹归因算法与参考库（MIT）
- [LINUX DO](https://linux.do/) - 新的理想型社区

### Browser asset caching

The UI document remains `no-store`; its scripts, styles and WOFF2 fonts are
separate content-addressed plugin resources with private, immutable browser
caching. Updates change their URLs automatically. Management and account data
are not cached. Reverse proxies must preserve these static resource cache
headers rather than append `no-store` to every response.

The page mirrors the embedding console's public font declarations and font roles,
resolving font URLs from their source stylesheet. Standalone pages use the bundled
regular, semibold and bold Sarasa core faces. No console build hash is hardcoded.
Scripts retain their original execution boundaries for the OMC resource adapter.

### Ciallo 回复规则

在独立的「Ciallo」标签页运行测试，仅发送 `ciallo`。
模型、推理强度、次数及凭证选择与糖果题分别保存；历史、正确率及清空操作按方法隔离。
回复中有独立词 `ciallo` 判通过，有 `ciao` 判未通过，忽略大小写、标点和表情；
两者都有或都没有则无法判断，不计入通过率，请求错误单独显示。
例如 `Ciallo! 👋 What can I help you with?`、`Ciallo～ 👋` 均通过。
历史展示按当前规则从原回复重判，原有回复和存储记录不被覆盖。
这是用户提供的社区回复风格规则，不能证实 GPT-6-Astra / GPT-6-Luna
身份或模型能力。原始回答及方法保留在历史中，正确率按方法分别统计。
`POST /candy/run` 可传 `method: "ciallo"`；省略或传 `"candy"` 仍运行糖果题，
自动巡检保持糖果题。旧版本可读取历史，但不识别新增判定字段，回滚后请勿
把 Ciallo 历史当成糖果成绩。
