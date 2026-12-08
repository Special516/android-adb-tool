import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { META_LOGIC_VERSION, buildAppMetaPlan, bytesToBase64, mimeOf, readAppIcon, type AppMetaPlan } from '../../shared/appmeta/meta'
import type { AppMeta } from '../../shared/types'
import { transportFor } from '../adb'
import { pullHelperIcon, pullHelperIcons, readHelperMetas } from './helper'

/**
 * 应用名与图标的磁盘缓存。
 *
 * 解析本身在 shared/appmeta（与手机端共用同一份），这里只负责把结果存下来，
 * 同一个应用不用每次打开页面都重新抽一遍 APK。
 */

const here = path.dirname(fileURLToPath(import.meta.url))
const cacheDir = path.resolve(here, '../../.cache/appmeta')
const planCache = new Map<string, AppMetaPlan>()
const indexFile = path.join(cacheDir, '.index.json')
const cacheIndex = new Map<string, { serial: string; pkg: string; includeIcon: boolean }>()
const helperUnavailable = new Set<string>()
const helperMetaCache = new Map<string, Map<string, { meta: AppMeta; iconPath: string }>>()
const helperIconDirs = new Map<string, string>()
const helperLoading = new Map<string, Promise<void>>()
/** 图标目录在后台拉取；名称不等它，按需读图标时才等 */
const helperIconPulls = new Map<string, Promise<void>>()

mkdirSync(cacheDir, { recursive: true })

try {
  const saved = JSON.parse(readFileSync(indexFile, 'utf8')) as Record<string, { serial: string; pkg: string; includeIcon: boolean }>
  for (const [file, entry] of Object.entries(saved)) cacheIndex.set(file, entry)
} catch {
  // 首次运行或旧版本缓存没有索引，后续写入时逐步建立。
}

function saveIndex() {
  writeFileSync(indexFile, JSON.stringify(Object.fromEntries(cacheIndex)))
}

function cacheFile(serial: string, pkg: string, includeIcon: boolean): string {
  const key = createHash('sha1')
    .update(`v${META_LOGIC_VERSION}|${includeIcon ? 'full' : 'label'}|${serial}|${pkg}`)
    .digest('hex')
  return path.join(cacheDir, `${key}.json`)
}

function rememberCache(file: string, serial: string, pkg: string, includeIcon: boolean) {
  cacheIndex.set(path.basename(file), { serial, pkg, includeIcon })
  saveIndex()
}

/**
 * 批量请求会并发进这里，必须共用同一次 helper 执行，不能一台设备跑四遍。
 * helper 一跑完就把名称交出去；图标目录（几百个文件，WiFi 下要一两秒）在后台拉，
 * 不让列表上的中文名等图标。
 */
async function loadHelperRows(serial: string): Promise<void> {
  let pending = helperLoading.get(serial)
  if (!pending) {
    pending = (async () => {
      const fetched = await readHelperMetas(serial, 'all')
      const rows = new Map<string, { meta: AppMeta; iconPath: string }>()
      for (const row of fetched) rows.set(row.packageName, { meta: row, iconPath: row.iconPath })

      const parent = path.join(cacheDir, 'helper-icons', createHash('sha1').update(serial).digest('hex'))
      rmSync(parent, { recursive: true, force: true })
      helperIconDirs.delete(serial)
      helperIconPulls.set(
        serial,
        pullHelperIcons(serial, parent)
          .then((dir) => void helperIconDirs.set(serial, dir))
          .catch(() => void helperIconDirs.set(serial, '')),
      )
      helperMetaCache.set(serial, rows)
    })().finally(() => helperLoading.delete(serial))
    helperLoading.set(serial, pending)
  }
  await pending
}

/**
 * 读 helper 写出的图标。优先用整目录拉回来的本地文件；
 * allowPull 为 true 时本地没有才逐个 adb pull（批量阶段不允许，几百次 pull 会拖慢名称返回）。
 */
async function helperIcon(serial: string, pkg: string, iconPath: string, allowPull: boolean): Promise<string | null> {
  // 按需读取时等后台的整目录拉取完成，避免退化成逐个 pull
  if (allowPull) await helperIconPulls.get(serial)
  const iconDir = helperIconDirs.get(serial)
  const local = iconDir ? path.join(iconDir, path.basename(iconPath)) : ''
  if (local && existsSync(local)) {
    return `data:${mimeOf(local)};base64,${bytesToBase64(readFileSync(local))}`
  }
  if (!allowPull) return null
  const fallback = path.join(cacheDir, `${createHash('sha1').update(`${serial}|${pkg}`).digest('hex')}.png`)
  try {
    if (!(await pullHelperIcon(serial, iconPath, fallback))) return null
    return `data:${mimeOf(fallback)};base64,${bytesToBase64(readFileSync(fallback))}`
  } finally {
    rmSync(fallback, { force: true })
  }
}

async function helperMeta(serial: string, pkg: string, includeIcon: boolean, allowPull = true): Promise<AppMeta | null> {
  if (helperUnavailable.has(serial)) return null
  if (!helperMetaCache.has(serial)) {
    try {
      await loadHelperRows(serial)
    } catch {
      // 只有 helper 本身跑不起来才停用整台设备的 helper
      helperUnavailable.add(serial)
      helperMetaCache.delete(serial)
      return null
    }
  }
  const row = helperMetaCache.get(serial)?.get(pkg)
  if (!row) return null
  const meta: AppMeta = { ...row.meta, icon: null }
  if (includeIcon && row.iconPath) {
    // 单个图标读不到只影响这一个应用：名称照常返回，图标交给前端按需重试
    meta.icon = await helperIcon(serial, pkg, row.iconPath, allowPull).catch(() => null)
  }
  return meta
}

export function clearHelperMeta(serial: string): void {
  helperMetaCache.delete(serial)
  helperUnavailable.delete(serial)
  const iconDir = helperIconDirs.get(serial)
  helperIconDirs.delete(serial)
  helperIconPulls.delete(serial)
  if (iconDir) rmSync(iconDir, { recursive: true, force: true })
}

export async function getAppMeta(serial: string, pkg: string, force = false, includeIcon = true): Promise<AppMeta> {
  const file = cacheFile(serial, pkg, includeIcon)

  if (!force && existsSync(file)) {
    try {
      const cached = JSON.parse(readFileSync(file, 'utf8')) as AppMeta
      rememberCache(file, serial, pkg, includeIcon)
      if (cached.source === 'helper') {
        // helper 结果只在当前读取会话有效，不使用旧的 helper 磁盘缓存。
        unlinkSync(file)
        cacheIndex.delete(path.basename(file))
      } else if (helperUnavailable.has(serial)) {
        return { ...cached, cached: true }
      } else {
      const upgraded = await helperMeta(serial, pkg, includeIcon)
      if (upgraded) {
        const next = { ...upgraded, source: 'helper' as const, cached: false }
        writeFileSync(file, JSON.stringify(next))
        return next
      }
      return { ...cached, cached: true }
      }
    } catch {
      // 缓存坏了就走重新解析
    }
  }

  const key = `${serial}|${pkg}`
  let meta: AppMeta
  const helper = await helperMeta(serial, pkg, includeIcon)
  if (helper) {
    return { ...helper, source: 'helper' }
  }
  if (includeIcon) {
    let plan = force ? undefined : planCache.get(key)
    if (!plan) {
      plan = await buildAppMetaPlan(transportFor(serial), pkg)
      planCache.set(key, plan)
    }
    meta = { ...plan.meta, icon: await readAppIcon(transportFor(serial), plan), source: 'apk', cached: false }
  } else {
    const plan = await buildAppMetaPlan(transportFor(serial), pkg)
    planCache.set(key, plan)
    meta = { ...plan.meta, source: 'apk', cached: false }
  }
  writeFileSync(file, JSON.stringify(meta))
  rememberCache(file, serial, pkg, includeIcon)
  return meta
}

/**
 * 批量读取名称和版本。
 *
 * helper 可用时图标已经整目录拉到本地，顺带返回几乎不花时间；
 * helper 不可用时只解析名称，不在批量阶段逐个抽图标，否则几百个应用的名称要等全部图标抽完才能显示。
 * 缺图标的应用由前端随后按需读取。
 */
export async function getAppMetas(serial: string, packages: string[], force = false): Promise<AppMeta[]> {
  const result: AppMeta[] = []
  let cursor = 0
  const worker = async () => {
    while (cursor < packages.length) {
      const index = cursor++
      try {
        const helper = await helperMeta(serial, packages[index], true, false)
        result[index] = helper
          ? { ...helper, source: 'helper', cached: false }
          : await getAppMeta(serial, packages[index], force, false)
      } catch {
        result[index] = {
          packageName: packages[index],
          label: packages[index],
          icon: null,
          versionName: '',
          versionCode: '',
          apkPath: '',
        }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, packages.length) }, worker))
  return result
}

export function clearMetaCache(serial: string, pkg: string): void {
  planCache.delete(`${serial}|${pkg}`)
  for (const includeIcon of [false, true]) {
    const file = cacheFile(serial, pkg, includeIcon)
    const basename = path.basename(file)
    if (existsSync(file)) unlinkSync(file)
    cacheIndex.delete(basename)
  }
  saveIndex()
}

/** 后台清理已卸载应用的名称、图标和解析计划缓存。设备离线时保留缓存，避免误删。 */
export async function cleanupStaleMetaCache(listPackages: (serial: string) => Promise<string[]>): Promise<void> {
  const serials = [...new Set([...cacheIndex.values()].map((entry) => entry.serial))]
  for (const serial of serials) {
    let active: Set<string>
    try {
      active = new Set(await listPackages(serial))
    } catch {
      continue
    }
    for (const [basename, entry] of cacheIndex) {
      if (entry.serial !== serial || active.has(entry.pkg)) continue
      const file = path.join(cacheDir, basename)
      if (existsSync(file)) unlinkSync(file)
      cacheIndex.delete(basename)
      planCache.delete(`${serial}|${entry.pkg}`)
    }
  }
  saveIndex()
}
