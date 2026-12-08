import type { AppMeta } from '../types'
import { getApkPath, listApkEntries, readApkEntry } from '../ops'
import type { AdbTransport } from '../transport'
import { parseAxml } from './axml'
import { createArscResolver } from './arsc'
import { RemoteZip } from './remote-zip'

/**
 * 应用名与图标从哪来：adb 不提供，只能自己解 APK 里的二进制。
 *
 * 不会把整个 APK 拉回来——设备自带的 unzip 能在设备上抽出单个文件，
 * 清单几百 KB、资源表几 MB，比整包（几十到几百 MB）小一个数量级。
 */

const DENSITY_RANK = ['xxxhdpi', 'xxhdpi', 'xhdpi', 'hdpi', 'mdpi']

/**
 * 解析逻辑变更时递增。电脑端的磁盘缓存靠它判断旧结果是否还有效，
 * 不然改了解析规则，列表里还是旧名字。
 */
export const META_LOGIC_VERSION = 7

export function mimeOf(entry: string): string {
  if (/\.webp$/i.test(entry)) return 'image/webp'
  if (/\.jpe?g$/i.test(entry)) return 'image/jpeg'
  return 'image/png'
}

/** 从 APK 的文件清单里挑一个最合适的图标位图（应对自适应图标指向 xml 的情况） */
export function pickIconEntry(entries: string[], manifestIcon: string | null): string | null {
  const bitmaps = entries.filter((entry) => /\.(png|webp)$/i.test(entry))

  const fromManifest = manifestIcon && bitmaps.find((entry) => entry === manifestIcon)
  if (fromManifest) return fromManifest

  const scored = bitmaps
    .filter((entry) => /mipmap/i.test(entry) && /launcher|app_icon|icon/i.test(entry))
    .map((entry) => {
      const density = DENSITY_RANK.findIndex((item) => entry.includes(item))
      return { entry, score: density === -1 ? 0 : DENSITY_RANK.length - density }
    })
    .sort((a, b) => b.score - a.score)

  if (scored.length) return scored[0].entry

  const fallback = bitmaps.find((entry) => /launcher|app_icon/i.test(entry))
  return fallback ?? null
}

/** 浏览器和 Node 都能用的 base64。图标最多几十 KB，分块转足够快 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const CHUNK = 0x8000
  for (let index = 0; index < bytes.length; index += CHUNK) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(index, index + CHUNK)))
  }
  return btoa(binary)
}

function bytesToDataUrl(bytes: Uint8Array, entry: string): string {
  return `data:${mimeOf(entry)};base64,${bytesToBase64(bytes)}`
}

/**
 * 解析一个应用的名字、图标和版本。
 *
 * 失败是分级的，不能一处出错就整体失败：
 * - 读不到安装包：抛出，这是硬错误
 * - 应用名解不出来：退回包名
 * - 图标解不出来：返回 null，由界面显示默认图标
 */
export interface AppMetaPlan {
  meta: AppMeta
  iconEntry: string | null
  /** 复用解析阶段的 ZIP 读取器，避免无 unzip 设备重复读取中央目录。 */
  readIcon?: () => Promise<Uint8Array>
}

/** 解析一次 APK 的清单、资源表和图标路径，供名称与图标读取复用。 */
export async function buildAppMetaPlan(transport: AdbTransport, pkg: string): Promise<AppMetaPlan> {
  const apkPath = await getApkPath(transport, pkg)
  if (!apkPath) throw new Error('找不到这个应用的安装包')

  // 有 unzip 就让它抽，省事又快；电视上没这个命令时改用定点读取，
  // 只传 ZIP 目录和真正需要的几个条目，不再把几十 MB 的整包拉回来。
  let remote: RemoteZip | null = null
  let useRemote = false
  let firstRead = true
  function remoteZip(): RemoteZip {
    if (!remote) remote = new RemoteZip(transport, apkPath)
    return remote
  }
  async function readEntry(name: string): Promise<Uint8Array> {
    const isFirst = firstRead
    firstRead = false
    if (!useRemote) {
      try {
        return await readApkEntry(transport, apkPath, name)
      } catch {
        // 只有连清单都抽不出来才说明设备没有 unzip。
        // 后面某个条目缺失（比如没有资源表）不该让整条链路改走兜底。
        if (isFirst) useRemote = true
      }
    }
    return remoteZip().read(name)
  }
  async function listEntries(): Promise<string[]> {
    if (!useRemote) {
      try {
        const entries = await listApkEntries(transport, apkPath)
        if (entries.length) return entries
      } catch {
        // 没有 unzip 或命令报错，走下面的定点读取
      }
      useRemote = true
    }
    return remoteZip().names()
  }

  const manifest = parseAxml(await readEntry('AndroidManifest.xml'))

  let resolve: ((resourceId: number) => string | null) | null = null
  if (manifest.label?.type === 'ref' || manifest.icon?.type === 'ref') {
    try {
      resolve = createArscResolver(await readEntry('resources.arsc'))
    } catch {
      resolve = null
    }
  }

  let label = pkg
  if (manifest.label?.type === 'string' && manifest.label.value) label = manifest.label.value
  else if (manifest.label?.type === 'ref' && resolve) label = resolve(manifest.label.id) ?? pkg

  const manifestIcon = manifest.icon?.type === 'string'
    ? manifest.icon.value
    : manifest.icon?.type === 'ref' && resolve
      ? resolve(manifest.icon.id)
      : null
  let iconEntry: string | null = manifestIcon && /\.(png|webp|jpg)$/i.test(manifestIcon) ? manifestIcon : null
  let iconResolved = Boolean(iconEntry)
  async function resolveIconEntry(): Promise<string | null> {
    if (iconResolved) return iconEntry
    iconResolved = true
    try {
      iconEntry = pickIconEntry(await listEntries(), manifestIcon)
    } catch {
      iconEntry = null
    }
    return iconEntry
  }

  const plan: AppMetaPlan = {
    meta: {
      packageName: pkg,
      label: label || pkg,
      icon: null,
      versionName: manifest.versionName,
      versionCode: manifest.versionCode,
      apkPath,
    },
    iconEntry,
    readIcon: async () => {
      const entry = await resolveIconEntry()
      if (!entry) throw new Error('找不到应用图标')
      plan.iconEntry = entry
      return readEntry(entry)
    },
  }
  return plan
}

export async function readAppIcon(transport: AdbTransport, plan: AppMetaPlan): Promise<string | null> {
  try {
    const data = plan.readIcon
      ? await plan.readIcon()
      : plan.iconEntry
        ? await readApkEntry(transport, plan.meta.apkPath, plan.iconEntry)
        : null
    if (!data) return null
    return bytesToDataUrl(data, plan.iconEntry ?? 'icon.png')
  } catch {
    if (plan.iconEntry) {
      try {
        const data = await new RemoteZip(transport, plan.meta.apkPath).read(plan.iconEntry)
        return bytesToDataUrl(data, plan.iconEntry)
      } catch {
        return null
      }
    }
    return null
  }
}

export async function buildAppMeta(transport: AdbTransport, pkg: string, includeIcon = true): Promise<AppMeta> {
  const plan = await buildAppMetaPlan(transport, pkg)
  return {
    ...plan.meta,
    icon: includeIcon ? await readAppIcon(transport, plan) : null,
  }
}
