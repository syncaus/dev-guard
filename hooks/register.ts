import type { Register } from 'claude-code'
import { check, type Condition } from './rules'
import { logDenial } from './denylog'

export const register: Register = on => {
  // 会话开始时算好的前提（重载时 session.start 会再跑一次）
  const conditions = new Set<Condition>()

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    try {
      const { platform } = await $.session.info()
      if (platform === 'windows') {
        conditions.add('windows')
        const r = await $.process.run(['where', 'python'], { timeoutMs: 5000 })
        const first = r.stdout.split(/\r?\n/)[0] ?? ''
        if (r.exitCode === 0 && /\\WindowsApps\\/i.test(first)) conditions.add('python-is-store-stub')
      }
    } catch {
      // 查不到就不启用依赖它的规则（宁可漏拦，不误拦）
    }
    return result
  })

  // 规则自身出错时放行（.catch 交给 next），不挡正常工作
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const rule = check('Bash', e.command, conditions)
    if (!rule) return next(e)
    await logDenial($, rule.id, e.command)
    return { deny: `${$.plugin.name} [${rule.id}]：${rule.message}` }
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'PowerShell' }, async ($, e, next) => {
    const rule = check('PowerShell', e.command, conditions)
    if (!rule) return next(e)
    await logDenial($, rule.id, e.command)
    return { deny: `${$.plugin.name} [${rule.id}]：${rule.message}` }
  }).catch(($, e, next) => next(e))
}
