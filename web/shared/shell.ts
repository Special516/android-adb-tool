import { humanize } from './errors'
import type { ShellOutcome } from './transport'

const MARK = '@@'

/**
 * 把多个小命令拼成一次 shell 调用，每段输出前打一个标记，回来再按标记切开。
 *
 * 一次往返读完全部属性，比逐条 getprop 快一个数量级；
 * 手机端每次调用都要穿过 WebView 桥，这里省得更明显。
 */
export function runSections(sections: Array<[string, string]>): string {
  return sections.map(([key, command]) => `echo ${MARK}${key}; ${command}`).join('; ')
}

export function splitSections(output: string): Record<string, string[]> {
  const map: Record<string, string[]> = {}
  let current = ''
  for (const line of output.split('\n')) {
    if (line.startsWith(MARK)) {
      current = line.slice(MARK.length).trim()
      if (!map[current]) map[current] = []
    } else if (current) {
      map[current].push(line)
    }
  }
  return map
}

export function firstValue(map: Record<string, string[]>, key: string): string {
  return (map[key]?.[0] ?? '').trim()
}

/**
 * 把「失败且什么都没输出」的情况转成异常。
 * 有输出就放行：部分 ROM 的系统工具退出码不可靠，输出本身才是可信的。
 */
export function ensureUsable(outcome: ShellOutcome, fallback: string): void {
  if (outcome.code !== 0 && !outcome.stdout.trim()) {
    const message = humanize(outcome.stderr)
    throw new Error(message === '操作失败，且没有返回任何信息' ? fallback : message)
  }
}

/** 命令输出（stdout 与 stderr 合并） */
export function combinedText(outcome: ShellOutcome): string {
  return `${outcome.stdout}\n${outcome.stderr}`.trim()
}
