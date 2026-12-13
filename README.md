# Codex Candy Eval · OMC Edition

基于 [haowang02/cpa-plugin-codex-candy-eval](https://github.com/haowang02/cpa-plugin-codex-candy-eval) 的 OMC 界面分支，保留上游 MIT 许可及测试能力。

- 使用 OMCPA v0.4.1 同款 React 19 + Base UI + Tailwind 组件：按钮、选择器、输入框、标签页、表格、开关、进度条、弹窗和提示。
- 直接复用 OMC 的 `createThemeConfig`、`StatTiles` 和 `StatusLabel` 源码，保留其 MIT 许可。
- 自动跟随 OMC 的深浅色、自定义配色和字体；独立页面跟随系统主题。
- 凭证默认按优先级从高到低排列，同优先级保留原有的套餐与来源顺序；AI 供应商始终放在底部，并保留供应商原顺序。
- 同步上游 v0.4.6，支持糖果题、Ciallo、Persistent 检测、指纹检测、画鹈鹕及 SIWC 检测，保留当前筛选范围的凭证概览。SIWC 页支持绑定状态、通道开关、结果分类和独立历史。
- 嵌入 OMCPA 时复用宿主登录会话，不读取旧面板密钥、不持久保存共享会话的模型缓存；独立打开仍支持 CPA 管理密钥。
- 历史由 schema 2 升级到 schema 3，自动保留原文件为 `.v2.json`；糖果题、Ciallo、指纹与鹈鹕记录保留。回滚旧插件前需备份最新历史并将 schema 降回 2，新 SIWC 历史需单独保留。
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

在 [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) 管理面板中用**糖果题**、**Ciallo**、**Persistent 检测**、**指纹检测**、**画鹈鹕**和 **SIWC 检测**测试 Codex 凭证。

![example](docs/images/example.png)

## 安装

### CPA 版本要求

最低要求 CPA [v7.3.3](https://github.com/router-for-me/CLIProxyAPI/releases/tag/v7.3.3)。

### 插件商店

CPA 管理面板（CPAMC、CPAMP 或 Oh My CPA）插件商店搜索安装 `omcpa-codex-candy-eval`，并在面板左侧打开「降智测试」。

### 人工安装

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

## 使用

在「凭证」标题右侧选择类型，默认「认证文件 · codex」，也可选择「全部凭证」。点击凭证旁的按钮单独测试，或勾选多个凭证批量测试。未勾选时，批量操作针对当前类型下的全部可用凭证。

### 糖果题

选择模型、推理强度和每凭证次数，点击「测试」。推理强度选择 `none` 时由 CPA 决定。

正确答案为 **21**。展开凭证可查看历次回答，正确率按当前选择的模型和推理强度统计。

### Persistent 检测

在「Persistent 检测」页选择一个或多个 Codex 认证文件，点击「测试」。无需绑定 SIWC。插件通过原始 Codex 通道向 `gpt-6.3-astra` 发送一次简短的 Responses 请求，固定使用 `reasoning.effort = "disabled"`。请使用能透传该参数的 CPA 版本。模型列表缺少此模型时，页面会提示并禁用测试。

- **疑似降智**表示上游明确返回该模型不支持 `disabled` 的特定报错。可展开凭证查看错误详情。
- **未发现异常**表示上游已确认模型和推理强度，或请求正常完成且没有返回冲突的参数。确认参数后会提前关闭流，此时可能没有完整的 Token 用量。
- 认证异常、额度或频率受限分别显示。超时、其他报错及参数不一致显示**无法判断**。已知不支持该模型的凭证会跳过。

这项[社区方法](https://x.com/feishutoday/status/2132114924252054014)仅用于排查单个 Codex 账号的路由异常。模型支持范围和代理改写都可能影响结果，不能据此确认实际模型或账号风控状态。检测不会修改账号优先级，也不影响定时巡检。

管理接口 `POST /persistent/run` 接受 `credential_ids` 或 `all: true`，可传 `model_catalog`。结果保存在 `GET /state` 的各凭证 `persistent` 数组中，`DELETE /persistent/records` 只清空本项历史。原有 schema 3 文件可直接读取，旧版插件重新保存时会丢弃新增字段。

### 指纹检测

选择模型，点击凭证旁的「测试」，或勾选凭证批量测试。插件从参考库的 36 道数字挑战中随机抽取 3 道，与参考库中的模型比对，显示最接近的模型、家族及归因概率。测试 gpt-6.1-sol 时命中 gpt-6-astra/6.1-sol，测试 deepseek-flash 时命中 deepseek-v4.1-flash-1017，均视为一致。展开凭证可查看历史记录和详情。

### 画鹈鹕

选择模型、推理强度和版本，点击「测试」。

- **原版**：模型写出一个用 SVG 绘制鹈鹕骑自行车动画的 HTML 页面。
- **多合一版**：模型画一张 SVG 图片，鹈鹕骑车在孙悟空驾驶的飞机机翼上，翅膀托着秦始皇骑的北极熊，并喊出糖果题的答案。

列表和历史记录显示缩略画面，点击即可放大查看，动画在放大后播放。

### SIWC 检测

在 CPA 的「OAuth 登录」中绑定 SIWC，开启凭证的「使用 SIWC」，选择模型后点击「检测」。未绑定的 Codex 凭证会提示先绑定。

`use_siwc` 关闭时无法检测，开启后也会用于该凭证的非 Codex 客户端请求。检测结果区分 SIWC 可用、订阅共享受限、认证异常和额度限制，可作为账号风控的参考。

### 记录与额度

- 测试会消耗凭证额度。糖果题、指纹检测和画鹈鹕每次请求都以新会话的完整 Codex CLI 上下文发出，输入约 1.4 万 Token；Persistent 和 SIWC 检测仅发送简短请求。
- 每个凭证的每种测试都保留最近 20 次记录，刷新或重启后仍可查看。
- 点击标签栏右侧的垃圾桶可清空全部测试记录；凭证列表右上角的垃圾桶只清空当前测试的记录。
- 单次请求有时间限制：Persistent 和 SIWC 检测 1 分钟，指纹检测 3 分钟，糖果题和画鹈鹕 10 分钟。超时的请求会被中断。
- Persistent 和 SIWC 检测在插件内仅请求一次；其他测试遇到请求失败或无效回答时最多尝试 3 次。凭证冷却、额度用尽及糖果题答错不重试。耗时和 Token 包含所有重试；CPA 自身的重试由其配置决定。

### 定时巡检

巡检脚本定时用糖果题测试账号，默认跳过 Free 订阅。每个账号先测一次，状态变化须经两次复测确认；降智账号恢复前的复测等待 240 秒。开启自动调整后，脚本改变 priority，并通过 ntfy 或 Bark 通知恢复或降智。部署方法见 [定时糖果巡检](docs/inspection.md)。

也可以补全下面的提示词，发给 Codex、Claude Code 等 AI 助手，让它帮你部署：

```text
请按照 https://raw.githubusercontent.com/Yorick-Ryu/cpa-plugin-codex-candy-eval/main/docs/inspection.md 中的教程，在这台机器上部署降智测试插件的定时巡检。

我的配置（没写的项保持脚本默认值）：
- CPA 地址：
- CPA 管理密钥：
- 巡检频率：（例如每 30 分钟）
- 糖果测试模型和推理强度：（例如 gpt-6.1-sol、low）
- 巡检范围：（例如所有 codex- 开头的认证文件）
- 是否自动调整 priority：（是或否，可指定降智和正常账号的 priority）
- 通知方式：（ntfy 的服务器地址、主题和账号密码，Bark 的推送地址，或不通知）

部署后先手动运行一次，确认巡检能正常完成，再配置 crontab，最后告诉我日志的位置。缺少必要信息时先问我。
```

## 致谢

- [codex-candy-eval](https://github.com/haowang02/codex-candy-eval)
- [LM Fingerpoint Detector](https://github.com/Ikaleio/lm-detector) — 指纹检测使用的数字指纹归因算法与参考库（MIT）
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
