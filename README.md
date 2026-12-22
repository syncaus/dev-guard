# dev-guard

跨项目的操作纪律插件。Claude Code 每次要执行 Bash / PowerShell 命令前，按规则表检查命令文本，命中踩过坑的写法就拒绝，并告诉模型为什么、应该怎么改。装一次，所有项目生效。

## 规则

规则表在 `hooks/rules.ts`，每条都带出处（哪条规则、哪次事故）；worktree-junction 要查磁盘上的 `.git`，单独在 `hooks/worktree-link.ts`。当前包含：

| id | 拦什么 |
|---|---|
| push-pipe | `git push` 后接管道（吞掉退出码，推送失败后续命令照跑）；带 `set -o pipefail` 放行；管道后用 `;` 接的最后一条命令只报 `${PIPESTATUS[0]}` 也放行；引号里的 `git push`（如 grep 模式）不算 |
| add-all | `git add -A` / `git add .` / `--all` |
| no-verify | `--no-verify` 跳过 git 钩子（`--no-verify-xxx` 这类别的参数不算） |
| checkout-dir | 对目录做 `git checkout` / `git restore`（`.`、以 `/` 结尾的路径） |
| rerun-full | `gh run rerun` 不带 `--failed` / `--job`（整轮重跑浪费 CI 额度） |
| bare-python | Windows 上 `python` 是应用商店占位程序时，Git Bash 里裸用 `python` |
| exit-after-pipe | `cmd \| tail; echo $?`（拿到的是 tail 的退出码）；用 `${PIPESTATUS[0]}` 或 pipefail 放行；管道最后一段不是过滤命令（`printf x \| sh hook.sh; echo $?`）也放行 |
| ps-text-write / ps-text-write-bash | 用 `Set-Content` / `Add-Content` / `Out-File` 写文件（中文 UTF-8 文件会被写坏） |
| psql-c-cjk | Windows 上本机 `psql -c` 带中文（写进库的是 `?`）；psql 在 `ssh "…"` 的引号参数里（远端执行）放行 |
| heredoc-backslash | Windows Git Bash 里不带引号的 heredoc（`<<EOF`）正文含 `\\`（被压成 `\`）；`<<'EOF'` 经实测不改写，放行 |
| heredoc-too-long | Windows 上超过约 8KB 的 heredoc（命令行被截断） |
| remote-pgrep-f | 经 ssh 在远端 `pgrep -f` / `pkill -f`（匹配到 ssh 自己的命令行） |
| docker-exec-no-i | `docker exec` 不带 `-i` 却喂 heredoc / 管道（输入被静默吞掉） |
| git-archive-crlf | Windows 上 `git archive` 不关 `core.autocrlf`（脚本带 CRLF 到 Linux 跑不了） |
| rebase-then-push | 变基与推送之间用分号（变基冲突停在中途也照推） |
| if-cond-pipe | `if` / `while` 条件里 git 命令接管道（判的是 tail 的退出码） |
| push-then-continue | 推送后用分号接推另一个远端 / 释放认领 / 删 worktree / 删分支 |
| reset-hard-undo | `git reset --hard HEAD~N` 撤提交（连带清掉未提交的改动） |
| closing-keyword-negated | 提交说明写 `Fixes #N` 又写「不关」（GitHub 照样关单） |
| remote-compose-up | 经 ssh 在服务器上 `docker compose up` 不带 `--no-deps`（沿依赖重建数据库等） |
| dq-backtick | `node -e "…"` / `python -c "…"` / `git commit -m "…"` 的双引号里有反引号（被当命令替换） |
| quotepath-pipe | `git diff --name-only` 等交给 `while read` / `xargs` 不关 `core.quotepath`（中文路径被转义） |
| msys-ref-path | Windows Git Bash 里 `git show origin/main:路径` 不带 `MSYS_NO_PATHCONV=1` |
| py-stdin-cjk | `python - <<EOF` 的正文含中文，且会话开始时实测本机 python 从标准输入读脚本不按 UTF-8 解码（锚点失配）；实测按 UTF-8 解码的机器不启用 |
| git-ssh-command-empty | `GIT_SSH_COMMAND=` 空赋值（git 报 `cannot spawn`，pull / push 不执行） |
| mklink-relative | `cmd /c "mklink /J …"` 的目标写相对路径（按当前目录解析，写错也报成功，建出坏链接）；链接用相对路径、`/D` 不拦 |
| worktree-junction | 在 git worktree 里建指向外面的 junction（`mklink /J`、`New-Item -ItemType Junction`）：`git worktree remove` 会顺着它把目标目录里的文件删光 |
| bg-full-test | 接力链项目（当前目录下有 `.relay`）里用 `run_in_background` 跑不带文件、不分片的全量测试（会话交接时被停，没有结果） |
| bg-server-no-timeout | 无人值守的会话（`-p`、SDK、后台会话）里用 `run_in_background` 起常驻服务（`pnpm dev`、`vite`、`uvicorn`、`node …server.js` 等）却没设 `timeout`（默认 30 分钟被停；本地交互会话没有这个时限，不拦） |
| read-credential-file | 用 cat / head / Get-Content 等读出口令、AK/SK、私钥文件的内容（只按路径引用，`ssh -i key.pem` 不拦） |

拒绝信息形如 `dev-guard [add-all]：…`，按 id 在规则表里查出处。

匹配前先剥掉 heredoc 正文（`<<'EOF'` 到结束标记之间），写进文档、提交说明的字样不会误拦；规则字段 `scope: 'full'` 表示这条本来就要看正文（heredoc-backslash、heredoc-too-long、py-stdin-cjk、closing-keyword-negated），默认只看命令；`scope: 'unquoted'` 再清空引号里的数据和注释，ssh / `bash -c` / `eval` 的引号参数和 `"$(…)"` 照留（push-pipe、exit-after-pipe、if-cond-pipe、no-verify、rerun-full、docker-exec-no-i、rebase-then-push、push-then-continue、reset-hard-undo、bg-full-test、bg-server-no-timeout）。提交说明、SQL、grep 模式里的字样因此不会误拦；要看引号里数据的规则（psql-c-cjk、dq-backtick、git-ssh-command-empty 等）仍看原文。

## 拒绝日志

每次拒绝往 `~/.dev-guard/denials.log`（Windows 为 `%USERPROFILE%\.dev-guard\denials.log`）追加一行：`时间(ISO)<TAB>规则 id<TAB>命令前 200 字<TAB>命中片段`（命中处前后各约 80 字，0.4.3 起才有这一栏），用来复盘各规则拦了多少次。写失败不影响拦截；多个会话同时写时按版本重试，不互相覆盖；文件不会自动清理。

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
claude plugin test .       # 跑 hooks/*.test.ts
claude plugin validate .
```

加规则只改 `hooks/rules.ts`，并在 `hooks/rules.test.ts` 补「该拦」「不该拦」各至少一例；有一条测试专门检查每条规则都有该拦的例子。
