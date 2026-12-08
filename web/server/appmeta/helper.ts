import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { run } from '../adb'
import type { AppMeta } from '../../shared/types'

interface HelperMeta extends AppMeta {
  package?: string
  iconPath: string
  hasIcon: boolean
}

const helperRoot = '/data/local/tmp/adbtool'
const helperRemote = `${helperRoot}/adbhelper-server.apk`
const helperReady = new Set<string>()

function helperApk(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  return process.env.ADB_HELPER_APK || path.resolve(here, '../../vendor/adbhelper-server.apk')
}

/**
 * 设备端 helper 的 SHA-1 与本地一致才跳过推送。
 * 只比大小不够：改了代码但 APK 大小恰好没变时，设备会一直跑旧版本。
 * 设备没有 sha1sum 时输出为空，按需要推送处理，宁可多推一次。
 */
export function helperNeedsPush(localSha1: string, probeOutput: string): boolean {
  const remote = probeOutput.trim().split(/\s+/)[0]?.toLowerCase() ?? ''
  return remote !== localSha1.toLowerCase()
}

let localHashCache: { file: string; mtimeMs: number; sha1: string } | null = null

function localHelperSha1(file: string): string {
  const { mtimeMs } = statSync(file)
  if (localHashCache?.file !== file || localHashCache.mtimeMs !== mtimeMs) {
    localHashCache = { file, mtimeMs, sha1: createHash('sha1').update(readFileSync(file)).digest('hex') }
  }
  return localHashCache.sha1
}

async function ensureHelper(serial: string): Promise<void> {
  if (helperReady.has(serial)) return
  const local = helperApk()
  if (!existsSync(local)) throw new Error('helper APK 不存在')
  const probe = await run(['-s', serial, 'shell', `sha1sum ${helperRemote} 2>/dev/null`], 10_000)
  if (!helperNeedsPush(localHelperSha1(local), probe.stdout)) {
    helperReady.add(serial)
    return
  }
  await run(['-s', serial, 'shell', `mkdir -p ${helperRoot}`], 10_000)
  const pushed = await run(['-s', serial, 'push', local, helperRemote], 120_000)
  if (pushed.code !== 0) throw new Error(pushed.stderr || '推送 helper APK 失败')
  helperReady.add(serial)
}

function parseLine(line: string): HelperMeta | null {
  try {
    const value = JSON.parse(line) as HelperMeta
    if (!value.package || !value.label) return null
    return {
      packageName: value.package,
      label: value.label,
      icon: null,
      versionName: value.versionName || '',
      versionCode: String(value.versionCode || ''),
      apkPath: value.apkPath || '',
      iconPath: value.iconPath || '',
      hasIcon: Boolean(value.hasIcon),
    }
  } catch {
    return null
  }
}

export async function readHelperMetas(serial: string, scope: 'all' | 'third' | 'system'): Promise<HelperMeta[]> {
  await ensureHelper(serial)
  const result = await run([
    '-s', serial,
    'shell',
    `CLASSPATH=${helperRemote}`,
    'app_process', '/',
    'com.funtal.adbtool.helper.Server',
    `root=${helperRoot}`,
    `scope=${scope}`,
  ], 180_000)
  if (result.code !== 0 || /helper-error:/.test(result.stderr)) {
    // 下次读取重新校验哈希：文件损坏会被哈希发现并重推，不必在这里删文件。
    helperReady.delete(serial)
    throw new Error(result.stderr || 'helper 读取应用失败')
  }
  const rows = result.stdout.split(/\r?\n/).map(parseLine).filter((row): row is HelperMeta => Boolean(row))
  if (!rows.length) throw new Error('helper 没有返回应用数据')
  return rows
}

/**
 * 一次拉回 helper 写出的整个图标目录，避免每个应用都启动一次 adb pull。
 *
 * 注意 `adb pull <远端目录> <已存在的本地目录>` 会在本地目录下再建一层同名子目录，
 * 所以图标实际落在 `<localParent>/icons/`。返回真正放图标的目录，失败返回空串。
 */
export async function pullHelperIcons(serial: string, localParent: string): Promise<string> {
  mkdirSync(localParent, { recursive: true })
  const result = await run(['-s', serial, 'pull', `${helperRoot}/icons`, localParent], 120_000)
  const iconDir = path.join(localParent, 'icons')
  return result.code === 0 && existsSync(iconDir) ? iconDir : ''
}

export async function pullHelperIcon(serial: string, remotePath: string, localPath: string): Promise<boolean> {
  if (!remotePath) return false
  mkdirSync(path.dirname(localPath), { recursive: true })
  const result = await run(['-s', serial, 'pull', remotePath, localPath], 60_000)
  return result.code === 0 && existsSync(localPath)
}

export async function cleanupHelper(serial: string): Promise<void> {
  helperReady.delete(serial)
  await run(['-s', serial, 'shell', `rm -rf ${helperRoot}`], 10_000).catch(() => undefined)
}
