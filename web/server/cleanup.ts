import { readdirSync, statSync, unlinkSync } from 'node:fs'
import path from 'node:path'

export interface CleanupOptions {
  /** 超过这个时长的文件会被删除 */
  ttlMs: number
  /** 目录内最多保留多少个文件 */
  maxFiles: number
  /** 只清理这个后缀的文件，不传则全部 */
  extension?: string
}

export interface CleanupResult {
  removed: number
  freedBytes: number
  kept: number
}

/** 清理过期文件，按「先过期、再超量」两轮处理，永远保留最新的若干个 */
export function cleanupDirectory(dir: string, options: CleanupOptions): CleanupResult {
  const empty: CleanupResult = { removed: 0, freedBytes: 0, kept: 0 }

  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return empty
  }

  const files = names
    .filter((name) => (options.extension ? name.endsWith(options.extension) : true))
    .map((name) => {
      const fullPath = path.join(dir, name)
      try {
        const stats = statSync(fullPath)
        if (!stats.isFile()) return null
        return { fullPath, mtimeMs: stats.mtimeMs, size: stats.size }
      } catch {
        return null
      }
    })
    .filter((item): item is { fullPath: string; mtimeMs: number; size: number } => item !== null)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)

  const now = Date.now()
  const toRemove = new Set<string>()

  // 第一轮：按时间过期
  for (const file of files) {
    if (now - file.mtimeMs > options.ttlMs) toRemove.add(file.fullPath)
  }

  // 第二轮：数量超限，从最旧的开始删
  const survivors = files.filter((file) => !toRemove.has(file.fullPath))
  if (survivors.length > options.maxFiles) {
    for (const file of survivors.slice(options.maxFiles)) toRemove.add(file.fullPath)
  }

  let freedBytes = 0
  let removed = 0

  for (const file of files) {
    if (!toRemove.has(file.fullPath)) continue
    try {
      unlinkSync(file.fullPath)
      freedBytes += file.size
      removed += 1
    } catch {
      // 单个文件删不掉不影响整体
    }
  }

  return { removed, freedBytes, kept: files.length - removed }
}

/**
 * 定时清理截图目录。启动时先跑一次，之后按间隔重复。
 * 返回停止函数，方便测试和优雅退出。
 */
export function startShotCleanup(
  dir: string,
  options: CleanupOptions & { intervalMs?: number; onClean?: (result: CleanupResult) => void },
): () => void {
  const intervalMs = options.intervalMs ?? 30 * 60_000

  const run = () => {
    const result = cleanupDirectory(dir, options)
    if (result.removed > 0) options.onClean?.(result)
    return result
  }

  run()
  const timer = setInterval(run, intervalMs)
  // 不要因为这个定时器把进程吊着不让退出
  timer.unref?.()

  return () => clearInterval(timer)
}
