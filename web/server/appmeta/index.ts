import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { META_LOGIC_VERSION, buildAppMeta } from '../../shared/appmeta/meta'
import type { AppMeta } from '../../shared/types'
import { transportFor } from '../adb'

/**
 * 应用名与图标的磁盘缓存。
 *
 * 解析本身在 shared/appmeta（与手机端共用同一份），这里只负责把结果存下来，
 * 同一个应用不用每次打开页面都重新抽一遍 APK。
 */

const here = path.dirname(fileURLToPath(import.meta.url))
const cacheDir = path.resolve(here, '../../.cache/appmeta')

mkdirSync(cacheDir, { recursive: true })

function cacheFile(serial: string, pkg: string): string {
  const key = createHash('sha1')
    .update(`v${META_LOGIC_VERSION}|${serial}|${pkg}`)
    .digest('hex')
  return path.join(cacheDir, `${key}.json`)
}

export async function getAppMeta(serial: string, pkg: string, force = false): Promise<AppMeta> {
  const file = cacheFile(serial, pkg)

  if (!force && existsSync(file)) {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as AppMeta
    } catch {
      // 缓存坏了就走重新解析
    }
  }

  const meta = await buildAppMeta(transportFor(serial), pkg)
  writeFileSync(file, JSON.stringify(meta))
  return meta
}

export function clearMetaCache(serial: string, pkg: string): void {
  const file = cacheFile(serial, pkg)
  if (existsSync(file)) unlinkSync(file)
}
