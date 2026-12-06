import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createWriteStream, existsSync, renameSync, unlinkSync } from 'node:fs'
import path from 'node:path'
import type { PullJob } from '../shared/types'
import { adbPath, getApkPath, sh } from './adb'

interface JobEntry extends PullJob {
  createdAt: number
}

const jobs = new Map<string, JobEntry>()
const MAX_JOBS = 50
const MAX_AGE_MS = 30 * 60_000

export function getJob(id: string): PullJob | null {
  const job = jobs.get(id)
  if (!job) return null
  const { createdAt, ...rest } = job
  return rest
}

function evictOldJobs() {
  const now = Date.now()
  for (const [id, job] of jobs) {
    if (job.status !== 'running' && now - job.createdAt > MAX_AGE_MS) jobs.delete(id)
  }
  while (jobs.size > MAX_JOBS) {
    const oldest = [...jobs.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)[0]
    if (!oldest) break
    jobs.delete(oldest[0])
  }
}

async function remoteSize(serial: string, remote: string): Promise<number> {
  const { stdout } = await sh(serial, `stat -c %s '${remote}' 2>/dev/null || echo 0`, 15_000)
  const value = Number(stdout.trim())
  return Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * 把设备上的安装包拉到本地目录，后台流式写入并按字节报告进度。
 * 返回的 job 可以轮询读取 received / total。
 */
export async function startPull(serial: string, pkg: string, targetDir: string): Promise<PullJob> {
  const remote = await getApkPath(serial, pkg)
  if (!remote) throw new Error('找不到这个应用的安装包')

  const total = await remoteSize(serial, remote)
  const id = randomUUID()

  const entry: JobEntry = {
    id,
    status: 'running',
    received: 0,
    total,
    message: '正在下载',
    createdAt: Date.now(),
  }

  evictOldJobs()
  jobs.set(id, entry)

  const partPath = path.join(targetDir, `${pkg}.${id}.part`)
  const finalPath = path.join(targetDir, `${pkg}.apk`)

  let settled = false

  const fail = (reason: string) => {
    if (settled) return
    settled = true
    entry.status = 'error'
    entry.message = reason
    if (existsSync(partPath)) {
      try {
        unlinkSync(partPath)
      } catch {
        // 清理失败不影响结果
      }
    }
  }

  const child = spawn(adbPath, ['-s', serial, 'exec-out', `cat '${remote}'`])
  const stream = createWriteStream(partPath)

  // 只统计字节数，实际写盘交给 pipe，让流控生效
  child.stdout.on('data', (chunk: Buffer) => {
    entry.received += chunk.length
  })
  child.stdout.pipe(stream)

  stream.on('finish', () => {
    if (settled) return
    if (entry.received === 0) {
      fail('读取安装包失败，设备可能已断开')
      return
    }
    settled = true
    renameSync(partPath, finalPath)
    entry.status = 'done'
    entry.total = entry.total || entry.received
    entry.path = finalPath
    entry.message = '安装包已下载'
  })

  child.on('error', (error) => fail(error.message))
  child.on('close', (code) => {
    if (code !== 0) fail('下载中断，请确认设备仍在线')
  })

  const { createdAt, ...result } = entry
  return result
}
