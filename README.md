# pstack 跨模型验收

让一个模型实现，由其他模型家族在独立 Git 工作区验收。单个 PR 绑定到具体提交，跨 PR 用户旅程绑定到集成提交。主控使用同一套回执决定是否返工。适配 pstack-claude v0.9.139 的 shipping playbook。

## 安装

需要 Git、Node.js 20+、pstack，以及已登录且能执行命令的 Claude Code 或 Gemini CLI。在 Linux 上将本仓库保存在固定目录，运行：

```sh
bash install-local.sh --daily
```

安装器将三个命令链接到 `~/.local/bin`，并将规划和交付 playbook 链接到 `~/.agents/playbooks`。请保留此检出。已有其他同名文件时会提示冲突。安装器会用本机 pstack-claude 的 playbook checker 校验，其他安装位置可用 `PSTACK_CHECK_PLAYBOOKS` 指定脚本。只装命令和 playbook 时省略 `--daily`。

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

程序分别在临时的 base 和 head 工作区执行复跑命令，再让独立模型在 head 上运行自己的探查。运行者需事先准备好依赖、服务和 CLI 工具权限，并使用其有权交给该模型处理的仓库。每次主控检查最多保存末尾 12,000 个字符。验收者收到任务和提交标识，主控的检查结果保留在回执里，供独立探查结束后核对。两份工作区在运行后移除。

标准输出是一份 JSON 回执，包含 base、head、tree、检查参数、退出码、观察结果、CLI 上报的模型名、验收者引用的执行编号及覆盖缺口。验收者用内置命令采集器实际运行探查。采集器记录参数、工作目录、退出码和输出，主控将报告中的编号与本次 head 工作区的执行记录逐一核对。模型自报通过但没有对应记录时，结果为 PENDING。每个探查默认预期退出 0；有意验证拒绝路径时可以在报告中声明对应的非零 expectedStatus。实际退出码与预期不一致时，工具会把 PASS 改判为 FAIL，并记下两者。该回执用于可复查的工程协作，采集器与模型在同一操作系统账号下运行。PASS 退出 0，行为失败退出 1，无法验证退出 2。CLI 错误、缺少模型身份、缺少探查证据、工作区被修改均不能得到 PASS。模型身份取自 Claude 的 `modelUsage` 或 Gemini 的 `stats.models`；不提供这些字段的 CLI 版本会返回 PENDING。实现者家族由派工者声明。该工具不执行合并。

## 验证

运行 `npm test`。测试构造有两个提交的临时 Git 仓库，并通过 PATH 注入两个模拟 CLI，覆盖单 PR、集成提交、模型不可用和工作区清理。真实账号验收应在安装完成后针对一个已知改动单独运行。

[pstack shipping](https://github.com/michael-denyer/pstack-claude/blob/v0.9.139/plugins/pstack/skills/poteto-mode/playbooks/shipping.md) · [Claude CLI](https://code.claude.com/docs/en/cli-reference) · [Gemini CLI](https://geminicli.com/docs/cli/headless/)

## 相关项目

- [PAL MCP Server 的 clink](https://github.com/BeehiveInnovations/pal-mcp-server/blob/main/docs/tools/clink.md) 支持在当前会话里派发给外部 CLI；扩充模型入口时可以复用。
- [PR Cockpit](https://github.com/taovc/pr-cockpit) 提供本地 PR 工作台、独立工作区和人工确认的评审发布。
- [multi-model-peer-review](https://github.com/craigstoller/multi-model-peer-review) 面向需求、规格和设计稿，用多家模型并行审阅并合并意见。

本项目将行为验收嵌入 pstack shipping，支持按 PR 提交和跨 PR 集成提交分别保存回执。
