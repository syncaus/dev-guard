import type { EngineInterface, Register } from 'claude-code'
import { check, hitContext, type Condition } from './rules'
import { logDenial } from './denylog'
import { findWorktreeJunction, WORKTREE_LINK } from './worktree-link'

/**
 * 实测 py-stdin-cjk 的前提（#9）：python 起一个子 python，经标准输入喂它一段 UTF-8 编码、含中文的脚本，
 * 看子进程是否按 UTF-8 解码（len('中') == 1）。解成别的字退出 3，解码失败报 SyntaxError / UnicodeDecodeError，都算「不是 UTF-8」，
 * 外层统一退出 3。python 跑不起来等其他情况一律不算（宁可漏拦，不误拦）。外层脚本本身只有 ASCII，不受代码页影响。
 */
const PY_STDIN_PROBE = [
  'import subprocess, sys',
  "src = \"import sys\\nsys.exit(0 if len('\\u4e2d') == 1 else 3)\\n\".encode('utf-8')",
  "r = subprocess.run([sys.executable, '-'], input=src, capture_output=True)",
  "sys.exit(3 if r.returncode == 3 or b'SyntaxError' in r.stderr or b'UnicodeDecodeError' in r.stderr else 0)",
].join('\n')

async function pyStdinNotUtf8($: Pick<EngineInterface, 'process'>): Promise<boolean> {
  const r = await $.process.run(['python', '-c', PY_STDIN_PROBE], { timeoutMs: 10000 })
  return r.exitCode === 3
}

/** 后台执行时加上「在接力链项目里」这个前提：.relay 可能在会话中途才建，所以现查；查不到当作不是 */
async function conditionsFor($: Pick<EngineInterface, 'fs' | 'session'>, e: { run_in_background?: boolean }, base: ReadonlySet<Condition>): Promise<ReadonlySet<Condition>> {
  if (e.run_in_background !== true) return base
  const isRelay = await $.session.cwd().then(cwd => $.fs.exists(`${cwd}/.relay`)).catch(() => false)
  return isRelay ? new Set([...base, 'relay' as const]) : base
}

/** 规则表放行之后再查：worktree 里指向外面的 junction（要读磁盘，见 worktree-link.ts） */
async function denyWorktreeJunction($: EngineInterface, command: string): Promise<{ deny: string } | undefined> {
  const hit = await findWorktreeJunction($, command, await $.session.cwd())
  if (hit === undefined) return undefined
  await logDenial($, WORKTREE_LINK.id, command, hit)
  return { deny: `${$.plugin.name} [${WORKTREE_LINK.id}]：${WORKTREE_LINK.message}` }
}

export const register: Register = on => {
  // 会话开始时算好的前提（重载时 session.start 会再跑一次）
  const conditions = new Set<Condition>()

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    if (!e.isInteractive) conditions.add('unattended')
    try {
      const { platform } = await $.session.info()
      if (platform === 'windows') {
        conditions.add('windows')
        const r = await $.process.run(['where', 'python'], { timeoutMs: 5000 })
        const first = r.stdout.split(/\r?\n/)[0] ?? ''
        if (r.exitCode === 0 && /\\WindowsApps\\/i.test(first)) conditions.add('python-is-store-stub')
        else if (r.exitCode === 0 && await pyStdinNotUtf8($)) conditions.add('py-stdin-not-utf8')
      }
    } catch {
      // 查不到就不启用依赖它的规则（宁可漏拦，不误拦）
    }
    return result
  })

  // 规则自身出错时放行（.catch 交给 next），不挡正常工作
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const rule = check('Bash', e.command, await conditionsFor($, e, conditions), { background: e.run_in_background === true, timeout: e.timeout })
    if (!rule) return await denyWorktreeJunction($, e.command) ?? next(e)
    await logDenial($, rule.id, e.command, hitContext(rule, e.command))
    return { deny: `${$.plugin.name} [${rule.id}]：${rule.message}` }
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'PowerShell' }, async ($, e, next) => {
    const rule = check('PowerShell', e.command, await conditionsFor($, e, conditions), { background: e.run_in_background === true, timeout: e.timeout })
    if (!rule) return await denyWorktreeJunction($, e.command) ?? next(e)
    await logDenial($, rule.id, e.command, hitContext(rule, e.command))
    return { deny: `${$.plugin.name} [${rule.id}]：${rule.message}` }
  }).catch(($, e, next) => next(e))
}
