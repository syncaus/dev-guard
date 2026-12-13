# dev-guard

跨项目的操作纪律插件。Claude Code 每次要执行 Bash / PowerShell 命令前，按规则表检查命令文本，命中踩过坑的写法就拒绝，并告诉模型为什么、应该怎么改。装一次，所有项目生效。

## 规则

规则表在 `hooks/rules.ts`，每条都带出处（哪条规则、哪次事故）。当前包含：

| id | 拦什么 |
|---|---|
| push-pipe | `git push` 后接管道（吞掉退出码，推送失败后续命令照跑）；带 `set -o pipefail` 放行 |
| add-all | `git add -A` / `git add .` / `--all` |
| no-verify | `--no-verify` 跳过 git 钩子 |
| checkout-dir | 对目录做 `git checkout` / `git restore`（`.`、以 `/` 结尾的路径） |
| rerun-full | `gh run rerun` 不带 `--failed` / `--job`（整轮重跑浪费 CI 额度） |
| bare-python | Windows 上 `python` 是应用商店占位程序时，Git Bash 里裸用 `python` |

拒绝信息形如 `dev-guard [add-all]：…`，按 id 在规则表里查出处。

## 安装

在终端里的 Claude Code 会话输入：

```
/plugin install dev-guard --marketplace syncaus/dev-guard
```

按提示输入 `y` 添加市场，再选安装范围（选用户级，所有项目生效）。

## 收集别的电脑上的规则

在那台电脑的 Claude Code 里说「收集本机规则」，会触发插件自带的 `harvest-rules` 技能：读本机的 CLAUDE.md、记忆、项目规则和任务链的坑，把能看命令文本判定的整理成新规则并补测试，问过你之后开 PR。

## 开发

```
claude plugin test .       # 跑 hooks/rules.test.ts
claude plugin validate .
```

加规则只改 `hooks/rules.ts`，并在 `hooks/rules.test.ts` 补「该拦」「不该拦」各至少一例；有一条测试专门检查每条规则都有该拦的例子。
