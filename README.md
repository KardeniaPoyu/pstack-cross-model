# pstack 跨模型验收

让一个模型实现，由其他模型家族在独立 Git 工作区验收。单个 PR 绑定到具体提交，跨 PR 用户旅程绑定到集成提交。主控使用同一套回执决定是否返工。适配 pstack-claude v0.9.139 的 shipping playbook。

## 安装

需要 Git、Node.js 20+、pstack，以及已登录且能执行命令的 Claude Code 或 Gemini CLI。在 Linux 上将本仓库保存在固定目录，运行：

```sh
bash install-local.sh --daily
```

安装器将 `pstack-verify`、`pstack-eval`、`pstack-advise`、`pstack-record` 和 `pstack-board` 链接到 `~/.local/bin`，并将规划和交付 playbook 链接到 `~/.agents/playbooks`。请保留此检出。已有其他同名文件时会提示冲突。安装器会用本机 pstack-claude 的 playbook checker 校验，其他安装位置可用 `PSTACK_CHECK_PLAYBOOKS` 指定脚本。只装命令和 playbook 时省略 `--daily`。看板和派发记录不使用这项定时任务。

### 本机持续评测

`--daily` 需要可用的 systemd 用户服务。安装后立即排入一次试跑，随后每天本地时间零点后 20 分钟内运行。只有同一用户服务管理器运行时定时器才会触发；错过的时间在下次激活后补跑一次。通过 `systemctl --user list-timers pstack-cross-model-eval.timer` 查看下次运行，通过 `journalctl --user -u pstack-cross-model-eval.service -n 60` 查看上次结果。用 `systemctl --user disable --now pstack-cross-model-eval.timer` 关闭后续定时任务。也可以直接执行 `~/.local/bin/pstack-eval`。

每轮创建独立的合成 Git 仓库。需求规定购买 3 件起打九折。修复版的 3 件价格为 270 分；跨分支合入后，折扣错误地从 4 件起算，3 件变为 300 分。主控只验单件价格，两份提交都能过。验收模型要走 CLI 并核对折扣边界。每个模型有一项预期 PASS 和一项预期 FAIL。汇总分别记录正确、误放行、误拒和待验；不把缺少账号、运行工具权限或模型元数据记为通过。

默认调用 PATH 上可用的 Claude、Gemini，每个 CLI 每轮两次调用，最多四次，使用该 CLI 当前配置的模型。通过 `~/.config/pstack-cross-model/eval.env` 选择 `PSTACK_PROVIDERS=claude` 或设置 `PSTACK_CLAUDE_MODEL`、`PSTACK_GEMINI_MODEL`。使用自定义 XDG 配置时在对应配置目录下设置。手动调用可直接传同名环境变量。计费和用量归各 CLI 本机账号。安装器仅向用户服务保存 PATH。每次试跑在 `${XDG_STATE_HOME:-~/.local/state}/pstack-cross-model/evals/` 下记录 summary.json 及逐项命令回执。试跑不使用工作项目，不自动修改工作代码，也不上传本机回执。

GitHub Actions 在每次推送以及每天 **06:17 UTC** 用模拟 CLI 跑两轮同样的题目，并保留 14 天回执。回执的 `mode` 标明 `fixture` 或 `live`。模拟模型故意对两个版本都报告 PASS，用来检查工具能否凭命令证据拦住错误版本。这两道题衡量折扣边界及回执判定，不能外推到全部项目。

## 独立方案和交接

卡兹克的实践中，Claude 负责协调，Gemini 提供独立方案和界面意见，Codex 承接接口已定的实现。本项目沿用当前 pstack 主控。在 Codex 会话可以继续由 Codex 拍板；小改动直接做。有架构取舍时，主控先记下自己的方案，另写一份只含用户原话、必要事实和成功标准的 brief，让顾问独立答题。[作者原文](https://x.com/Khazix0918/status/2124680457623425334)

```sh
pstack-advise plan gemini default /path/to/requirements.txt
pstack-advise ux gemini default /path/to/interface-brief.txt
```

顾问命令只传入指定文件的正文，并以临时空目录作为工作目录。结果记录 CLI 报告的模型和建议；收到建议时返回 `RECEIVED`，不可用时返回 `PENDING` 并退出 2。主控对照代码或实验解决关键分歧，接口、文件归属和验收样例明确后再交给实现者。界面评审可以提供已有文案，重点核实建议的操作是否真的能在页面完成。日常评测仍然运行行为用例，方案顾问按需调用。

## 派工

1. 主控写一个 UTF-8 任务文件，列出用户入口、期望行为、验收边界和实现者家族。跨 PR 时加上所有参与的 PR 和预先组装好的集成提交。
2. 从目标仓库执行以下命令。参数末尾是主控选定的复跑命令。示例假设目标仓库以 `npm test` 检查该行为。将 `MODEL_ID` 替换为当前账号实际可调用的模型 ID。多个实现者家族用逗号分隔。使用 `openai`、`anthropic`、`google` 等小写组织标识。
3. 单项使用 `pr`。需要验证联合流程时，把 scope 换成 `integration`，HEAD 换成集成提交，改用另一可用家族。本机回执、正式 CI 和共享环境验收分别记录。

```sh
pstack-verify pr origin/main HEAD openai claude MODEL_ID /path/to/task.txt -- npm test > /tmp/pr-receipt.json
pstack-verify integration origin/main integration-head openai gemini MODEL_ID /path/to/journey.txt -- npm test > /tmp/journey-receipt.json
```

程序分别在临时的 base 和 head 工作区执行复跑命令，再让独立模型在 head 上运行自己的探查。运行者需事先准备好依赖、服务和 CLI 工具权限，并使用其有权交给该模型处理的仓库。每次主控检查最多保存末尾 12,000 个字符。验收者收到任务和提交标识，主控的检查结果保留在回执里，供独立探查结束后核对。两份工作区在运行后移除。这条命令只把回执打到标准输出；要把它放进下面的看板，需另行保存。

标准输出是一份 JSON 回执，包含 base、head、tree、检查参数、退出码、观察结果、CLI 上报的模型名、验收者引用的执行编号及覆盖缺口。验收者用内置命令采集器实际运行探查。采集器记录参数、工作目录、退出码和输出，主控将报告中的编号与本次 head 工作区的执行记录逐一核对。模型自报通过但没有对应记录时，结果为 PENDING。每个探查默认预期退出 0；有意验证拒绝路径时可以在报告中声明对应的非零 expectedStatus。实际退出码与预期不一致时，工具会把 PASS 改判为 FAIL，并记下两者。该回执用于可复查的工程协作，采集器与模型在同一操作系统账号下运行。PASS 退出 0，行为失败退出 1，无法验证退出 2。CLI 错误、缺少模型身份、缺少探查证据、工作区被修改均不能得到 PASS。模型身份取自 Claude 的 `modelUsage` 或 Gemini 的 `stats.models`；不提供这些字段的 CLI 版本会返回 PENDING。实现者家族由派工者声明。该工具不执行合并。

## 派发记录和只读看板

pstack 不跨模型派发，也不查看 Pebrel 或 tmux。协调者如果在别的会话里派了工，可以用 `pstack-record` 把这件事追加到本机状态目录。看板只读已经写入的派发事件、结果事件、操作者另行保存的验收或顾问回执，以及 `pstack-eval` 写在 `evals/` 下的回执。没有写入的格子标为「未取得」。这个词表示记录里没有这一项，不表示工作未发生，也不表示会话正在等待。

`pstack-verify` 和 `pstack-advise` 的标准输出不变。要留下回执时，把 JSON 交给 `pstack-record receipt`。无法识别的 JSON、与 verify 回执 `head` 不一致的 `--commit`，以及正文里像令牌、私钥、TUIC 地址或 `password=` / `token=` 赋值的内容会被拒绝，并且不会写入。只带 `version`、`scope`、`verdict` 和完整 `head`、没有探针捕获和检查结果的 PASS 或 FAIL 也拒绝写入。这种文件若已经在目录里，看板标为未取得，不标已核实。顾问回执要有 `pstack-advise` 实际写出的模型身份；收到建议时还要有建议正文。缺字段时直接拒绝，不从文件 mtime、窗格标题或代理最后一条消息补齐。时间缺省为执行这条命令时的 UTC，写成带 `Z` 的 ISO-8601；过去的时间要用 `--at` 显式传入同样格式。

状态目录是 `${XDG_STATE_HOME:-~/.local/state}/pstack-cross-model/`。事件追加到 `dispatch/events.jsonl`，一行一个 JSON 对象。保存的回执在 `dispatch/receipts/`。评测目录仍由 `pstack-eval` 写入。看板只读其中的 `summary.json` 和它点名的分项文件，目录名不当作时间。

```sh
pstack-record dispatch --host lab-1 --pane session:0.1 --coordinator claude-main --target gemini-review --task pricing-boundary --commit 0123456789abcdef0123456789abcdef01234567
pstack-record result --host lab-1 --pane session:0.1 --coordinator claude-main --target gemini-review --commit 0123456789abcdef0123456789abcdef01234567 --claim PASS
pstack-verify pr origin/main HEAD openai claude MODEL_ID /path/to/task.txt -- npm test > /tmp/pr-receipt.json
pstack-record receipt --file /tmp/pr-receipt.json --task pricing-boundary
pstack-board
pstack-board --html "$HOME/pstack-board.html"
pstack-board --example
pstack-board --empty
```

`--claim` 只表示当时的声称，看板把它标为「助手自称」。和已保存回执对得上的结论标为「已核实」，并带上回执里的原文。绑定只有两种：事件的 `receipt` 等于回执 id，或事件的 `commit` 与 verify 回执的 `head` 全长相同。事件和回执若都写了 `task` 或都写了 `commit`，而两边不一致，则不绑定。不按正文相似度或时间接近程度配对。短哈希会被拒绝。verify 回执如果写了 `head`，必须是完整提交号；`PASS` 和 `FAIL` 不能缺少 `head`。同一条事件可以用 `--id` 重试：相同 id 且内容一致时不会再追加，内容不同则拒绝。HTML 文件默认只有当前用户可读。状态目录本身如果是指向目录的符号链接，读写都会落到它的真实目录；目录里面的符号链接则拒绝跟随。

一条事件包含 `version`（固定为 1）、`type`（`dispatch` 或 `result`）、`at`、`host`、`pane`、`coordinator`、`target`，以及 `join` 中的 `task`、`commit`、`receipt` 至少一项。`result` 可以另带 `claim`，取值为 `PASS`、`FAIL`、`PENDING` 或 `RECEIVED`。`note` 是可选短注。`pane` 只是操作者写下的标识，不是窗格是否还开着。

看板不连接 Pebrel、SSH 或远程 tmux，不需要常驻进程，也不注册 systemd。`--html` 额外写出单个静态文件，终端上仍打印同一份看板；打开 HTML 时不请求网络。输出路径上的符号链接会被拒绝，避免覆盖状态目录里的记录。包装字段和回执正文不一致时，该回执不参与绑定。`--example` 使用仓库里标明示例的夹具，不读本机状态。`--empty` 展示空存储，每一项都是「未取得」，避免把空白看成无人值守。Codex 仍只是实现者家族的别名，不是验收 CLI。看板不会把 Codex、agy 或某个窗格显示成在线对端。探针输出和任务正文留在回执文件里，看板不展开。

这些命令是 Node 脚本。Linux 上由安装器链到 `~/.local/bin`。在 Windows 上于本仓库执行 `node bin/record.mjs` 和 `node bin/board.mjs` 即可。

## 验证

运行 `npm test`。测试构造有两个提交的临时 Git 仓库，并通过 PATH 注入两个模拟 CLI，覆盖单 PR、集成提交、模型不可用和工作区清理。真实账号验收应在安装完成后针对一个已知改动单独运行。

[pstack shipping](https://github.com/michael-denyer/pstack-claude/blob/v0.9.139/plugins/pstack/skills/poteto-mode/playbooks/shipping.md) · [Claude CLI](https://code.claude.com/docs/en/cli-reference) · [Gemini CLI](https://geminicli.com/docs/cli/headless/)

## 相关项目

- [PAL MCP Server 的 clink](https://github.com/BeehiveInnovations/pal-mcp-server/blob/main/docs/tools/clink.md) 支持在当前会话里派发给外部 CLI；扩充模型入口时可以复用。
- [PR Cockpit](https://github.com/taovc/pr-cockpit) 提供本地 PR 工作台、独立工作区和人工确认的评审发布。
- [multi-model-peer-review](https://github.com/craigstoller/multi-model-peer-review) 面向需求、规格和设计稿，用多家模型并行审阅并合并意见。

本项目将行为验收嵌入 pstack shipping，支持按 PR 提交和跨 PR 集成提交分别保存回执。
