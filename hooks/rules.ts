// 规则表：每条是一次真实踩过的坑。加规则只改这个文件，并在 hooks/rules.test.ts 里补「该拦」「不该拦」各至少一例。
// 字段：
//   id       稳定名，拒绝信息里带出，便于在 README 里查
//   tools    对哪个命令工具生效（Bash / PowerShell）
//   when     可选的前提，由 register.ts 在会话开始时算好（如 'python-is-store-stub'）
//   match    命中即拒绝的正则（作用于整条命令文本）
//   unless   命中 match 但同时命中它就放行
//   message  拒绝时给模型看的话：说清为什么、改成什么
//   origin   出处：哪条规则、哪次事故（日期）

export type Tool = 'Bash' | 'PowerShell'
export type Condition = 'python-is-store-stub' | 'windows'

export type Rule = {
  id: string
  tools: readonly Tool[]
  when?: Condition
  match: RegExp
  unless?: RegExp
  message: string
  origin: string
}

/** 一条命令的开头：行首，或空白 ; & | ( 之后（避免把文件名里的 git-push 之类当成命令） */
const AT = String.raw`(?:^|[\s;&|(])`
/** git 及它的全局选项（-C <目录>、-c <配置>、--xxx），后面接子命令 */
const GIT = String.raw`${AT}git(?:\s+-[Cc]\s+\S+|\s+--[\w-]+(?:=\S+)?)*\s+`
/** 同一条命令内的参数：到 ; && || 换行为止；2>&1、&> 这类重定向里的 & 不算断开 */
const ARGS = String.raw`(?:[^;&|\n]|>&|&>)*`

export const RULES: readonly Rule[] = [
  {
    id: 'push-pipe',
    tools: ['Bash'],
    match: new RegExp(String.raw`${GIT}push\b${ARGS}\|(?!\|)`),
    unless: /set\s+-o\s+pipefail/,
    message: 'git push 后面接了管道（| tail 等），管道会吞掉推送的退出码：推送被拒时后面的 && 照样执行。去掉管道直接推；要截输出就在命令开头加 set -o pipefail;。',
    origin: '2026-12-13：推 GitHub 被拒，| tail 吞掉退出码，&& 继续把另一个远端推了上去，两边 main 分叉',
  },
  {
    id: 'add-all',
    tools: ['Bash', 'PowerShell'],
    match: new RegExp(String.raw`${GIT}add\b${ARGS}?\s(?:-A|--all|\.)(?=$|[\s;&|])`),
    message: '不要用 git add -A / git add . / --all：会把别的窗口或工具留下的改动一起提交。写明要暂存的文件。',
    origin: '个人全局规则第 9 节；多窗口共用工作区时把别人未提交的改动带进自己的提交（2026-09-24）',
  },
  {
    id: 'no-verify',
    tools: ['Bash', 'PowerShell'],
    match: new RegExp(String.raw`${GIT}(?:commit|push|merge|rebase|am|cherry-pick)\b${ARGS}\s--no-verify\b`),
    message: '不要用 --no-verify 跳过钩子。钩子拦下就修掉它报的问题；修不掉就停下来说明原因。',
    origin: '个人全局规则第 10 节；2026-10-04 用 --no-verify 绕过 pre-push 门禁的违规',
  },
  {
    id: 'checkout-dir',
    tools: ['Bash', 'PowerShell'],
    match: new RegExp(String.raw`${GIT}(?:checkout|restore)\b${ARGS}?\s(?:\.|\*|[^\s;&|]+/)(?=$|[\s;&|])`),
    message: '不要对目录（. 或以 / 结尾的路径）做 git checkout / restore：会冲掉别的窗口未提交的改动。只恢复具体文件。',
    origin: '个人全局规则第 13 节「恢复时只 checkout 单个文件」',
  },
  {
    id: 'rerun-full',
    tools: ['Bash', 'PowerShell'],
    match: new RegExp(String.raw`${AT}gh\s+run\s+rerun\b`),
    unless: /--failed\b|--job\b/,
    message: 'gh run rerun 不带 --failed 会整轮重跑所有 job，浪费 Actions 额度。用 gh run rerun <id> --failed 只重跑失败的。',
    origin: '2026-12-12：一天整轮重跑 5 次，私有仓库 Actions 额度用光，CI 全部停摆',
  },
  {
    id: 'bare-python',
    tools: ['Bash'],
    when: 'python-is-store-stub',
    match: new RegExp(String.raw`${AT}python3?(?:\.exe)?(?=$|[\s;&|<>])`),
    message: '这台 Windows 上的 python 是应用商店占位程序，在 Git Bash 里会挂到超时。用项目 venv 的完整路径（如 backend/venv/Scripts/python.exe）或 py。',
    origin: '一条长任务链的踩坑记录：python - <<EOF 两次把整条命令挂到超时（2026-12-12）',
  },
  {
    id: 'exit-after-pipe',
    tools: ['Bash'],
    match: new RegExp(String.raw`(?<!\|)\|(?!\|)(?:[^;&\n]|>&|&>)*(?:;|&&)\s*echo\b[^;&\n]*\$\?`),
    unless: /set\s+-o\s+pipefail/,
    message: '管道后面 echo $? 拿到的是最后一段（tail / head / grep）的退出码，恒为 0，不是前面命令的。要退出码就别接管道：cmd > 日志文件 2>&1; echo "exit=$?"，再读日志；非要管道就用 ${PIPESTATUS[0]} 或开头加 set -o pipefail;。',
    origin: '个人记忆「管道吞掉退出码」：2026-08-13 三处门禁报 exit=0 实为没测到；2026-08-27 tsc | head 读成 0，真值 2，假绿混到生产',
  },
  {
    id: 'ps-text-write',
    tools: ['PowerShell'],
    match: /(?:^|[\s;|({])(?:Set-Content|Add-Content|Out-File)\b/i,
    message: '不要用 Set-Content / Add-Content / Out-File 写文件：Windows PowerShell 5.1 按系统 ANSI（GBK）读写，含中文的 UTF-8 文件会整文件损坏。写文件用 Write / Edit 工具。',
    origin: '个人记忆「PowerShell 改中文文件乱码」：2026-06-10 批量替换把两份中文文档整文件写坏（diff 4951 行）',
  },
  {
    id: 'ps-text-write-bash',
    tools: ['Bash'],
    match: new RegExp(String.raw`${AT}(?:powershell|pwsh)(?:\.exe)?\b[^\n]*\b(?:Set-Content|Add-Content|Out-File)\b`, 'i'),
    message: '不要经 powershell -c 用 Set-Content / Add-Content / Out-File 写文件：含中文的 UTF-8 文件会被按 ANSI 读写而损坏。写文件用 Write / Edit 工具。',
    origin: '同 ps-text-write（2026-06-10）',
  },
  {
    id: 'psql-c-cjk',
    tools: ['Bash', 'PowerShell'],
    when: 'windows',
    match: new RegExp(String.raw`${AT}psql(?:\.exe)?\b[^\n]*?\s-c\s+[^\n]*[\u4e00-\u9fff]`),
    message: 'Windows 下 psql -c 里的中文会被按系统代码页转码，写进库的是 ? 或乱码，而且返回 UPDATE 1 看起来成功。把 SQL 写进 .sql 文件（Write 工具，UTF-8）再 psql -f。',
    origin: '个人记忆「psql 中文」：一次修库把中文内容写成了全 ?，psql 照样报成功',
  },
  {
    id: 'heredoc-backslash',
    tools: ['Bash'],
    when: 'windows',
    match: /<<-?\s*['"]?\w+['"]?[\s\S]*?(?:\\\\|\\n)/,
    message: 'Windows 的 Git Bash 里 heredoc 会把 \\\\ 压成 \\、把字符串里的 \\n 变成真换行，正则和测试字符串会被写坏且到运行时才报。含反斜杠的内容用 Write / Edit 工具写文件，再执行文件。',
    origin: '个人全局规则第 13 节；2026-09-29 一轮栽三次，2026-12 长任务链又栽两次',
  },
  {
    id: 'heredoc-too-long',
    tools: ['Bash'],
    when: 'windows',
    match: /^(?=[\s\S]*<<)[\s\S]{7500,}$/,
    message: 'Windows 命令行有长度上限，超过约 8KB 的 heredoc 会被截断，报 unexpected EOF（报错行号大于实际行数）。整文件用 Write 工具写，脚本先写进临时目录再执行。',
    origin: '个人记忆「heredoc 长度上限」：8KB 以上的 cat > / python - heredoc 被截断，拆段重试也不行',
  },
  {
    id: 'remote-pgrep-f',
    tools: ['Bash', 'PowerShell'],
    match: new RegExp(String.raw`${AT}ssh\b[^\n]*?\bp(?:grep|kill)\s+(?:-\w+\s+)*-\w*f\b`),
    message: '经 ssh 在远端用 pgrep -f / pkill -f 会匹配到 ssh 自己那条 bash -c 命令行（它也含这段字符串）：pgrep 永远等不到结束，pkill 会把连接自己杀掉。先拿到目标进程的 pid，再用 kill -0 <pid> 轮询。',
    origin: '个人全局规则第 13 节；部署时等远端进程结束永远等不到、pkill -f 把 ssh 连接杀掉（exit 255）',
  },
  {
    id: 'docker-exec-no-i',
    tools: ['Bash', 'PowerShell'],
    match: new RegExp(String.raw`(?:${AT}docker\s+exec\b(?![^\n<|]*?\s-[a-zA-Z]*i[a-zA-Z]*\b)[^\n|]*?(?:<<|<\s*\S)|\|\s*docker\s+exec\b(?![^\n]*?\s-[a-zA-Z]*i[a-zA-Z]*\b))`),
    message: 'docker exec 不带 -i 时标准输入不会转进容器：heredoc 或管道喂的内容被整段吞掉，命令读到 EOF 立刻退出，无输出、退出码 0，看起来像成功。加 -i（docker exec -i ...）。',
    origin: '个人记忆：docker exec 喂 psql heredoc 没加 -i，事务根本没跑，回查表才发现',
  },
  {
    id: 'git-archive-crlf',
    tools: ['Bash', 'PowerShell'],
    when: 'windows',
    match: new RegExp(String.raw`${GIT}archive\b`),
    unless: /core\.autocrlf=false/,
    message: 'Windows 上 core.autocrlf=true 时 git archive 也会把文件转成 CRLF，打出去的 .sh / Dockerfile 在 Linux 上执行报 illegal option 或 $\'\\r\'。加 -c core.autocrlf=false -c core.eol=lf：git -c core.autocrlf=false -c core.eol=lf archive ...',
    origin: '个人记忆「git archive CRLF」：2026-08-12 部署文档站，docker build 在 RUN sh xxx.sh 处 exit 2',
  },
  {
    id: 'rebase-then-push',
    tools: ['Bash'],
    match: new RegExp(String.raw`${GIT}(?:pull\b${ARGS}--rebase\b|rebase\b)${ARGS};(?!\s*then\b)[^\n]*?${GIT}push\b`),
    message: '变基和推送之间用了分号：变基冲突停在中途时，推送照样执行，把半截历史推上去。写成 git pull --rebase ... && git push ...，或 if git pull --rebase ...; then git push ...; fi。',
    origin: '个人记忆「推送前守住变基」：2026-10-08 变基冲突停在中途，分号后的推送把只含前一个提交的 HEAD 推上了主分支，后一个提交漏推',
  },
  {
    id: 'if-cond-pipe',
    tools: ['Bash'],
    match: new RegExp(String.raw`${AT}(?:if|while|until)\s+(?:!\s+)?git\b[^;\n]*?(?<!\|)\|(?!\|)[^;\n]*;\s*(?:then|do)\b`),
    unless: /set\s+-o\s+pipefail/,
    message: 'if / while 的条件里 git 命令接了管道：判的是管道最后一段（tail / grep）的退出码，git 失败也当成功。把 git 单独放进条件，输出另行处理。',
    origin: '个人记忆「推送前守住变基」：2026-10-10 if git pull --rebase ... | tail -1; then 判成功，变基冲突照样推了半截',
  },
  {
    id: 'push-then-continue',
    tools: ['Bash'],
    match: new RegExp(String.raw`${GIT}push\b${ARGS};(?!\s*then\b)[^\n]*?(?:${GIT}(?:push|worktree\s+remove|branch\s+-[dD])\b|claim\.py\s+done\b)`),
    message: '推送后面用分号接了「推另一个远端 / 释放认领 / 删 worktree / 删分支」：推送被拒（门禁跑的几分钟里别人先推了是常态）时这些照样执行。用 && 串起来，或放进 if git push ...; then ...; fi 的成功分支。',
    origin: '个人记忆「推送前守住变基」：2026-10-13 主仓库拒收后另一个远端照收、认领照放，两边分叉；2026-10-14 推送失败后 worktree 和分支照删，提交只剩悬空对象',
  },
  {
    id: 'reset-hard-undo',
    tools: ['Bash', 'PowerShell'],
    match: new RegExp(String.raw`${GIT}reset\b(?=${ARGS}\s--hard\b)(?=${ARGS}\sHEAD(?:~|\^|@\{))`),
    message: '用 git reset --hard HEAD~N 撤提交会连带清掉工作区里所有未提交的改动，无从恢复。撤提交用 git reset --soft HEAD~N（改动留在暂存区），要丢的文件再单独删。',
    origin: '个人记忆「撤探针提交别用 reset --hard」：2026-10-11 撤一个临时探针提交，把 6 个文件的未提交改动一起清掉，只能重做',
  },
  {
    id: 'closing-keyword-negated',
    tools: ['Bash', 'PowerShell'],
    match: new RegExp(String.raw`${GIT}commit\b(?=[\s\S]*\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#\d+)(?=[\s\S]*(?:不关|不结案|暂不关|后再关|后关闭|do not close|don't close))`, 'i'),
    message: '提交说明里写了 Fixes / Closes / Resolves #N，又写了「不关」：GitHub 只认关键字加编号，推到默认分支就会关掉这个 Issue，不看后面的限定语。不结案的提交只写 (#N) 或「见 #N」。',
    origin: '个人记忆「Fixes 关键字会关单」：2026-11-10 说明写「Fixes #N 待改回后关闭，本提交不关」，推送后 Issue 立即被关',
  },
  {
    id: 'remote-compose-up',
    tools: ['Bash', 'PowerShell'],
    match: new RegExp(String.raw`${AT}ssh\b[^\n]*?\bdocker(?:\s+compose|-compose)\b[^\n]*?\sup\b`),
    unless: /--no-deps\b|--dry-run\b/,
    message: '经 ssh 在服务器上 docker compose up 不带 --no-deps：不写服务名会拉起全部服务，写了服务名也会沿 depends_on 重建它依赖的数据库、缓存、网关和在线服务。加 --no-deps；先用 --dry-run 看清会动哪些容器。',
    origin: '某项目规则「蓝绿部署硬规则」：2026-09-21 在生产服务器 up -d 两个监控服务，连带重建了数据库、缓存、网关和在线色',
  },
  {
    id: 'dq-backtick',
    tools: ['Bash'],
    match: new RegExp(String.raw`(?:(?:^|[\s;&|(/\\])(?:node|python3?|py|ruby|perl)(?:\.exe)?\s+(?:-\S+\s+)*-[ec]|${GIT}commit\b${ARGS}?\s-m)\s+"(?:[^"\\]|\\.)*?(?<!\\)\``),
    message: '双引号字符串里的反引号会被 bash 当成命令替换执行：内容静默消失或报 syntax error。node -e / python -c 的脚本用单引号包，或先用 Write 写成文件再执行；提交说明里要反引号就用 git commit -F <文件>。',
    origin: '一条长任务链的踩坑记录（2026-12-09 两次）：node -e "..." 里写 markdown 反引号，内容被吞掉',
  },
  {
    id: 'quotepath-pipe',
    tools: ['Bash'],
    match: new RegExp(String.raw`${GIT}(?:diff\b${ARGS}--name-(?:only|status)\b|grep\b${ARGS}\s-[a-zA-Z]*l\b|ls-files\b|status\b${ARGS}--porcelain\b)${ARGS}(?<!\|)\|(?!\|)\s*(?:while\b|xargs\b)`),
    unless: /core\.quotepath=(?:false|off|0)|\s-z\b/,
    message: 'git 默认把非 ASCII（如中文）路径转义并加引号输出，交给 while read / xargs 的是一串 "\\346\\241..."，后面的脚本找不到文件。写成 git -c core.quotepath=false ...，或用 -z 配合 xargs -0。',
    origin: '一条长任务链的踩坑记录（2026-12-09）：git diff --name-only 的中文路径喂给核对脚本，脚本报「目标不存在」退出 2',
  },
  {
    id: 'msys-ref-path',
    tools: ['Bash'],
    when: 'windows',
    match: new RegExp(String.raw`${GIT}(?:show|cat-file)\b${ARGS}\s[\w.-]+/[\w./-]*:[^\s;&|]+`),
    unless: /MSYS_NO_PATHCONV=1/,
    message: 'Windows 的 Git Bash 会把 origin/main:路径 这种参数当成路径列表转换（变成 origin\\main;路径），git 报 ambiguous argument。前面加 MSYS_NO_PATHCONV=1。',
    origin: '一条长任务链的踩坑记录；2026-12-13 读 origin/main 上的基线文件又栽一次',
  },
  {
    id: 'py-stdin-cjk',
    tools: ['Bash'],
    when: 'windows',
    match: new RegExp(String.raw`(?:^|[\s;&|(/\\])(?:python3?|py)(?:\.exe)?\s+(?:-\S+\s+)*-\s*<<[\s\S]*[一-鿿]`),
    unless: /PYTHONUTF8=1|PYTHONIOENCODING=utf-?8|-X\s*utf8/i,
    message: 'Windows 上 python 从标准输入（python - <<EOF）读脚本按系统代码页（GBK）解码，heredoc 里的中文锚点会变成乱码、替换命中 0 次且不报错。前面加 PYTHONUTF8=1，或把脚本写成 .py 文件再执行；改含中文的源码优先用 Edit 工具。',
    origin: '一条长任务链的踩坑记录（2026-12-10）：heredoc 喂 python 改中文文件，锚点全部失配',
  },
]

/** 命中的第一条规则；没有就是 undefined。conditions 是会话开始时算出的前提。 */
export function check(tool: string, command: string, conditions: ReadonlySet<Condition>): Rule | undefined {
  return RULES.find(r =>
    (r.tools as readonly string[]).includes(tool)
    && (r.when === undefined || conditions.has(r.when))
    && r.match.test(command)
    && !(r.unless?.test(command) ?? false))
}
