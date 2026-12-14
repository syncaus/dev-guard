import type { EngineInterface } from 'claude-code'

type Io = Pick<EngineInterface, 'fs' | 'env'>

/** 一行日志：时间、规则 id、命令前 200 字（换行换成空格），制表符分隔。 */
export function formatDenial(ruleId: string, command: string, now: Date = new Date()): string {
  const head = command.slice(0, 200).replace(/\s*[\r\n]+\s*/g, ' ')
  return `${now.toISOString()}\t${ruleId}\t${head}\n`
}

/** 默认日志位置：用户目录下 .dev-guard/denials.log（HOME，Windows 回落 USERPROFILE） */
async function defaultPath($: Io): Promise<string | undefined> {
  const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'))
  return home ? `${home.replace(/[\\/]+$/, '')}/.dev-guard/denials.log` : undefined
}

/**
 * 拒绝时追加一行。$.fs 没有追加，只能读后整体写回（并发时可能丢行，复盘用的旁路可接受）。
 * 任何失败都吞掉，不影响拦截。file 给定时用它（测试用）。
 */
export async function logDenial($: Io, ruleId: string, command: string, file?: string): Promise<void> {
  try {
    const path = file ?? await defaultPath($)
    if (!path) return
    let old = ''
    try { old = await $.fs.read(path) } catch { /* 文件还不存在 */ }
    await $.fs.write(path, old + formatDenial(ruleId, command))
  } catch {
    // 日志只是旁路
  }
}
