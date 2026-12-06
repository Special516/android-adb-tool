import type { AppMeta } from '../types'
import { getApkPath, listApkEntries, readApkEntry } from '../ops'
import type { AdbTransport } from '../transport'
import { parseAxml } from './axml'
import { createArscResolver } from './arsc'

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
export const META_LOGIC_VERSION = 4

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
export async function buildAppMeta(transport: AdbTransport, pkg: string): Promise<AppMeta> {
  const apkPath = await getApkPath(transport, pkg)
  if (!apkPath) throw new Error('找不到这个应用的安装包')

  const manifest = parseAxml(await readApkEntry(transport, apkPath, 'AndroidManifest.xml'))

  let resolve: ((resourceId: number) => string | null) | null = null
  if (manifest.label?.type === 'ref' || manifest.icon?.type === 'ref') {
    try {
      resolve = createArscResolver(await readApkEntry(transport, apkPath, 'resources.arsc'))
    } catch {
      resolve = null
    }
  }

  let label = pkg
  if (manifest.label?.type === 'string' && manifest.label.value) label = manifest.label.value
  else if (manifest.label?.type === 'ref' && resolve) label = resolve(manifest.label.id) ?? pkg

  let iconEntry: string | null = null
  if (manifest.icon?.type === 'string') iconEntry = manifest.icon.value
  else if (manifest.icon?.type === 'ref' && resolve) iconEntry = resolve(manifest.icon.id)

  const usableIcon = iconEntry && /\.(png|webp|jpg)$/i.test(iconEntry) ? iconEntry : null

  if (!usableIcon) {
    // 自适应图标指向 xml，或者没解析出来：翻文件清单挑一个位图
    try {
      iconEntry = pickIconEntry(await listApkEntries(transport, apkPath), iconEntry)
    } catch {
      iconEntry = null
    }
  } else {
    iconEntry = usableIcon
  }

  let icon: string | null = null
  if (iconEntry) {
    try {
      const data = await readApkEntry(transport, apkPath, iconEntry)
      icon = bytesToDataUrl(data, iconEntry)
    } catch {
      icon = null
    }
  }

  return {
    packageName: pkg,
    label: label || pkg,
    icon,
    versionName: manifest.versionName,
    versionCode: manifest.versionCode,
    apkPath,
  }
}
