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
export type Condition = 'python-is-store-stub'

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
]

/** 命中的第一条规则；没有就是 undefined。conditions 是会话开始时算出的前提。 */
export function check(tool: string, command: string, conditions: ReadonlySet<Condition>): Rule | undefined {
  return RULES.find(r =>
    (r.tools as readonly string[]).includes(tool)
    && (r.when === undefined || conditions.has(r.when))
    && r.match.test(command)
    && !(r.unless?.test(command) ?? false))
}
