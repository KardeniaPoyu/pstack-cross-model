# pstack 跨模型验收

让一个模型实现，由其他模型家族在独立 Git 工作区验收。单个 PR 绑定到具体提交，跨 PR 用户旅程绑定到集成提交。主控使用同一套回执决定是否返工。适配 pstack-claude v0.9.139 的 shipping playbook。

## 安装

需要 Git、Node.js 20+、pstack，以及已登录且能运行项目验收工具的 Claude Code 或 Gemini CLI。在本仓库运行 `npm link` 注册 `pstack-verify`，或直接使用 `node /绝对路径/bin/verify.mjs`。将 `.agents/playbooks/cross-model-shipping.md` 复制到目标仓库的同名路径。在目标仓库运行 pstack 的 `skills/poteto-mode/scripts/check-playbooks.mjs` 检查与已安装版本的兼容性。

## 派工

1. 主控写一个 UTF-8 任务文件，列出用户入口、期望行为、验收边界和实现者家族。跨 PR 时加上所有参与的 PR 和预先组装好的集成提交。
2. 从目标仓库执行以下命令。参数末尾是主控选定的复跑命令。示例假设目标仓库以 `npm test` 检查该行为。将 `MODEL_ID` 替换为当前账号实际可调用的模型 ID。多个实现者家族用逗号分隔。使用 `openai`、`anthropic`、`google` 等小写组织标识。
3. 单项使用 `pr`。需要验证联合流程时，把 scope 换成 `integration`，HEAD 换成集成提交，改用另一可用家族。本机回执、正式 CI 和共享环境验收分别记录。

```sh
pstack-verify pr origin/main HEAD openai claude MODEL_ID /path/to/task.txt -- npm test > /tmp/pr-receipt.json
pstack-verify integration origin/main integration-head openai gemini MODEL_ID /path/to/journey.txt -- npm test > /tmp/journey-receipt.json
```

程序分别在临时的 base 和 head 工作区执行复跑命令，再让独立模型在 head 上运行自己的探查。运行者需事先准备好依赖、服务和 CLI 工具权限，并使用其有权交给该模型处理的仓库。检查输出的末尾最多 12,000 个字符会连同任务交给模型，选用适合共享的断言输出。两份工作区在运行后移除。

标准输出是一份 JSON 回执，包含 base、head、tree、检查参数、退出码、观察结果、CLI 上报的模型名、验收者引用的执行编号及覆盖缺口。验收者用内置命令采集器实际运行探查。采集器记录参数、工作目录、退出码和输出，主控将报告中的编号与本次 head 工作区的执行记录逐一核对。模型自报通过但没有对应记录时，结果为 PENDING。该回执用于可复查的工程协作，采集器与模型在同一操作系统账号下运行。PASS 退出 0，行为失败退出 1，无法验证退出 2。CLI 错误、缺少模型身份、缺少探查证据、工作区被修改均不能得到 PASS。模型身份取自 Claude 的 `modelUsage` 或 Gemini 的 `stats.models`；不提供这些字段的 CLI 版本会返回 PENDING。实现者家族由派工者声明。该工具不执行合并。

## 验证

运行 `npm test`。测试构造有两个提交的临时 Git 仓库，并通过 PATH 注入两个模拟 CLI，覆盖单 PR、集成提交、模型不可用和工作区清理。真实账号验收应在安装完成后针对一个已知改动单独运行。

[pstack shipping](https://github.com/michael-denyer/pstack-claude/blob/v0.9.139/plugins/pstack/skills/poteto-mode/playbooks/shipping.md) · [Claude CLI](https://code.claude.com/docs/en/cli-reference) · [Gemini CLI](https://geminicli.com/docs/cli/headless/)

## 相关项目

- [PAL MCP Server 的 clink](https://github.com/BeehiveInnovations/pal-mcp-server/blob/main/docs/tools/clink.md) 支持在当前会话里派发给外部 CLI；扩充模型入口时可以复用。
- [PR Cockpit](https://github.com/taovc/pr-cockpit) 提供本地 PR 工作台、独立工作区和人工确认的评审发布。
- [multi-model-peer-review](https://github.com/craigstoller/multi-model-peer-review) 面向需求、规格和设计稿，用多家模型并行审阅并合并意见。

本项目将行为验收嵌入 pstack shipping，支持按 PR 提交和跨 PR 集成提交分别保存回执。
