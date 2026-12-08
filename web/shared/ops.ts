import { humanize } from './errors'
import { readPngSize } from './png'
import { combinedText, ensureUsable, firstValue, runSections, splitSections } from './shell'
import { shellQuote, type AdbTransport } from './transport'
import type {
  AppDetail,
  AppScope,
  DeviceInfo,
  OpResult,
  RebootMode,
  UninstallMode,
} from './types'

/**
 * 在设备上做的事，全部写在这里，只依赖 AdbTransport。
 * 电脑端的本地服务和手机端的原生插件都调用这一份。
 */

// ---------- 设备信息 ----------

const INFO_PROPS: Array<[string, string]> = [
  ['model', 'ro.product.model'],
  ['brand', 'ro.product.brand'],
  ['manufacturer', 'ro.product.manufacturer'],
  ['device', 'ro.product.device'],
  ['androidVersion', 'ro.build.version.release'],
  ['sdk', 'ro.build.version.sdk'],
  ['buildId', 'ro.build.display.id'],
  ['abi', 'ro.product.cpu.abi'],
  ['serialno', 'ro.serialno'],
]

/** `df -k` 的一行。第 2、3、4 列是总容量、已用、可用，单位 KB */
export function parseStorage(text: string): DeviceInfo['storage'] {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  const target = lines.find((l) => l.startsWith('/dev/')) ?? lines[lines.length - 1]
  if (!target) return null

  const cols = target.split(/\s+/)
  const total = Number(cols[1])
  const used = Number(cols[2])
  let free = Number(cols[3])

  if (!Number.isFinite(total) || total <= 0) return null
  if (!Number.isFinite(used)) return null
  if (!Number.isFinite(free)) free = Math.max(total - used, 0)

  return { totalBytes: total * 1024, usedBytes: used * 1024, freeBytes: free * 1024 }
}

/**
 * 包名会直接拼进 shell 命令，而电脑端的包名来自 URL 路径。
 * Android 包名只有字母、数字、下划线和点，别的字符一律拒绝，不给命令注入留口子。
 */
export function assertPackageName(pkg: string): void {
  if (!/^[\w.]+$/.test(pkg)) throw new Error(`包名不合法：${pkg}`)
}

export async function readInfo(transport: AdbTransport, fallbackSerial = ''): Promise<DeviceInfo> {
  // 属性表里只存属性名，发出去的必须是完整的 getprop 命令
  const script = runSections([
    ...INFO_PROPS.map(([key, prop]): [string, string] => [key, `getprop ${prop}`]),
    ['resolution', 'wm size'],
    ['storage', 'df -k /data'],
    ['third', 'pm list packages -3 | wc -l'],
    ['system', 'pm list packages -s | wc -l'],
  ])

  const outcome = await transport.shell(script)
  ensureUsable(outcome, '读取设备信息失败，设备可能已断开')
  const map = splitSections(outcome.stdout)

  const resolutionLines = map.resolution ?? []
  const preferred =
    resolutionLines.find((l) => /Override size/i.test(l)) ?? resolutionLines.find((l) => /Physical size/i.test(l))
  const match = /(\d+)\s*x\s*(\d+)/.exec(preferred ?? resolutionLines.join(' '))

  const sdkRaw = Number(firstValue(map, 'sdk'))

  return {
    model: firstValue(map, 'model') || '未知型号',
    brand: firstValue(map, 'brand'),
    manufacturer: firstValue(map, 'manufacturer'),
    device: firstValue(map, 'device'),
    androidVersion: firstValue(map, 'androidVersion'),
    sdk: Number.isFinite(sdkRaw) && sdkRaw > 0 ? sdkRaw : null,
    buildId: firstValue(map, 'buildId'),
    abi: firstValue(map, 'abi'),
    // 读不到序列号时回退成连接用的标识，至少能对上号
    serialno: firstValue(map, 'serialno') || fallbackSerial,
    resolution: match ? `${match[1]}×${match[2]}` : '未知',
    storage: parseStorage((map.storage ?? []).join('\n')),
    appCount: {
      third: Number((map.third ?? [])[0]) || 0,
      system: Number((map.system ?? [])[0]) || 0,
    },
  }
}

// ---------- 应用列表与操作 ----------

export async function listPackages(transport: AdbTransport, scope: AppScope): Promise<string[]> {
  const flag = scope === 'third' ? '-3' : scope === 'system' ? '-s' : ''
  const outcome = await transport.shell(`pm list packages ${flag}`.trim())
  ensureUsable(outcome, '读取应用列表失败，设备可能已断开')

  return outcome.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('package:'))
    .map((l) => l.slice('package:'.length))
    .sort((a, b) => a.localeCompare(b))
}

/** 取应用安装包在设备上的路径（分包应用取 base.apk） */
export async function getApkPath(transport: AdbTransport, pkg: string): Promise<string> {
  assertPackageName(pkg)
  const outcome = await transport.shell(`pm path ${pkg}`)
  const paths = outcome.stdout
    .split('\n')
    .map((item) => item.trim())
    .filter((item) => item.startsWith('package:'))
    .map((item) => item.slice('package:'.length))
  // 系统不保证 base.apk 排在第一行；没有 base.apk 的老式单包应用才取第一行
  return paths.find((item) => item.endsWith('/base.apk')) ?? paths[0] ?? ''
}

/** 在设备上直接把 APK 里的某个文件抽成二进制流的命令。用设备自带的 unzip，不用把整个 APK 拉回来 */
export function readApkEntryCommand(apkPath: string, entry: string): string {
  return `unzip -p ${shellQuote(apkPath)} ${shellQuote(entry)} 2>/dev/null`
}

/**
 * 读 APK 里的一个文件。
 * 判失败只看「有没有字节」：手机端的 exec 协议拿不到退出码，
 * 而这两个文件正常时不可能为空。
 */
export async function readApkEntry(transport: AdbTransport, apkPath: string, entry: string): Promise<Uint8Array> {
  const bytes = await transport.binary(readApkEntryCommand(apkPath, entry))
  if (!bytes.length) throw new Error(`安装包里读不到 ${entry}`)
  return bytes
}

export async function listApkEntries(transport: AdbTransport, apkPath: string): Promise<string[]> {
  const outcome = await transport.shell(`unzip -l ${shellQuote(apkPath)}`)
  const entries: string[] = []
  for (const line of outcome.stdout.split('\n')) {
    const parts = line.trim().split(/\s+/)
    if (parts.length >= 4 && /^\d+$/.test(parts[0])) {
      entries.push(parts[parts.length - 1])
    }
  }
  return entries
}

export async function readAppDetail(transport: AdbTransport, pkg: string): Promise<AppDetail> {
  assertPackageName(pkg)
  const outcome = await transport.shell(`dumpsys package ${pkg}`)
  ensureUsable(outcome, `读不到 ${pkg} 的详情，可能已被卸载`)

  const text = outcome.stdout
  const pick = (pattern: RegExp): string => {
    const match = pattern.exec(text)
    return match ? match[1].trim() : ''
  }

  return {
    packageName: pkg,
    versionName: pick(/versionName=(\S+)/),
    versionCode: pick(/versionCode=(\d+)/),
    targetSdk: pick(/targetSdk=(\d+)/),
    minSdk: pick(/minSdk=(\d+)/),
    uid: pick(/userId=(\d+)/),
    codePath: pick(/codePath=(\S+)/),
    dataDir: pick(/dataDir=(\S+)/),
    firstInstallTime: pick(/firstInstallTime=(.+)/),
    lastUpdateTime: pick(/lastUpdateTime=(.+)/),
    enabled: pick(/enabled=(\w+)/),
  }
}

/** 通过 LAUNCHER intent 启动应用 */
export async function startApp(transport: AdbTransport, pkg: string): Promise<OpResult> {
  assertPackageName(pkg)
  const outcome = await transport.shell(`monkey -p ${pkg} -c android.intent.category.LAUNCHER 1`)
  const text = combinedText(outcome)

  if (/Events injected: 1/.test(text)) return { ok: true, message: '已在设备上启动', raw: text }
  if (/No activities found|monkey aborted/i.test(text)) {
    return { ok: false, message: '这个应用没有启动入口（可能是纯服务类或系统组件）', raw: text }
  }
  return { ok: false, message: humanize(text), raw: text }
}

/** pm clear 的失败原因必须说人话，不能把一整段 Java 堆栈丢给用户 */
function clearFailureText(text: string, code: number): string {
  if (/CLEAR_APP_USER_DATA|does not have permission[^\n]*clear data|Permission Denial/i.test(text)) {
    return '权限不足：系统保护了这个应用，无法清除数据（需要 root 或设备主人授权）'
  }
  if (/Unknown package|not found|does not exist/i.test(text)) {
    return '找不到这个应用，可能已被卸载'
  }
  const message = humanize(text)
  return message === '操作失败，且没有返回任何信息'
    ? `清除失败（退出码 ${code}），设备没有返回错误信息`
    : message
}

export async function clearAppData(transport: AdbTransport, pkg: string): Promise<OpResult> {
  assertPackageName(pkg)
  const outcome = await transport.shell(`pm clear ${pkg}`)
  const text = combinedText(outcome)
  // 部分 ROM 清除成功时不打印 Success，只给退出码 0；有报错字样时不能只凭退出码判成功
  const ok = /Success/i.test(text) || (outcome.code === 0 && !/Error|Failed|Exception/i.test(text))
  return {
    ok,
    message: ok ? '已清除数据' : clearFailureText(text, outcome.code),
    raw: text,
  }
}

export async function uninstallPackage(transport: AdbTransport, pkg: string, mode: UninstallMode): Promise<OpResult> {
  assertPackageName(pkg)
  const command =
    mode === 'user0'
      ? `pm uninstall --user 0 ${pkg}`
      : mode === 'disable'
        ? `pm disable-user --user 0 ${pkg}`
        : `pm uninstall ${pkg}`

  const text = combinedText(await transport.shell(command))
  const ok = /Success|new state: disabled/i.test(text)

  return {
    ok,
    message: ok
      ? mode === 'disable'
        ? '已停用'
        : mode === 'user0'
          ? '已为当前用户卸载'
          : '已卸载'
      : humanize(text),
    raw: text,
  }
}

export async function togglePackage(
  transport: AdbTransport,
  pkg: string,
  action: 'disable' | 'enable',
): Promise<OpResult> {
  assertPackageName(pkg)
  const command = action === 'disable' ? `pm disable-user --user 0 ${pkg}` : `pm enable ${pkg}`
  const text = combinedText(await transport.shell(command))
  const ok = /new state: (disabled|enabled)|Success/i.test(text)

  return {
    ok,
    message: ok ? (action === 'disable' ? '已停用' : '已启用') : humanize(text),
    raw: text,
  }
}

// ---------- 重启 ----------

const REBOOT_LABEL: Record<RebootMode, string> = {
  system: '正在正常重启',
  recovery: '正在重启到 Recovery',
  bootloader: '正在重启到 Fastboot',
}

export function isRebootMode(value: unknown): value is RebootMode {
  return value === 'system' || value === 'recovery' || value === 'bootloader'
}

/**
 * 设备重启把连接掐断时，各个实现层的说法不一样，只能按关键字认。
 * 故意收得很紧：不能让「Connection refused」这种「根本没连上」的报错蒙混进来，
 * 否则会把失败报成重启成功。
 */
const DISCONNECTED = /closed|reset by peer|connection (?:was )?reset|econnreset|\beof\b|end of stream|broken pipe/i

function isDisconnect(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return DISCONNECTED.test(message)
}

/**
 * 重启设备。
 *
 * 关键点：设备一重启，这条命令的连接就断了——实现层要么直接抛「连接已关闭」，
 * 要么带着一句「error: closed」非零退出。两种都恰恰说明命令生效了。
 * 所以优先用「发完就走」（detached），退而求其次时把连接中断当作成功。
 */
export async function rebootDevice(transport: AdbTransport, mode: RebootMode): Promise<OpResult> {
  if (!isRebootMode(mode)) throw new Error(`不支持的重启模式：${String(mode)}`)
  const command = mode === 'system' ? 'reboot' : `reboot ${mode}`
  const label = REBOOT_LABEL[mode]

  if (transport.detached) {
    await transport.detached(command)
    return { ok: true, message: label }
  }

  try {
    const outcome = await transport.shell(command)
    if (isDisconnect(combinedText(outcome))) return { ok: true, message: label }

    const text = combinedText(outcome)
    if (outcome.code !== 0 || /error|failed|cannot/i.test(text)) {
      return { ok: false, message: humanize(text), raw: text }
    }
    return { ok: true, message: label, raw: text }
  } catch (error) {
    if (isDisconnect(error)) return { ok: true, message: label }
    throw error
  }
}

// ---------- 截图 ----------

export const SCREENSHOT_COMMAND = 'screencap -p'

export async function captureScreenshot(transport: AdbTransport): Promise<{
  bytes: Uint8Array
  width: number
  height: number
}> {
  const bytes = await transport.binary(SCREENSHOT_COMMAND)
  if (!bytes.length) throw new Error('没有抓到画面：设备可能锁屏或已断开')
  const size = readPngSize(bytes)
  return { bytes, width: size?.width ?? 0, height: size?.height ?? 0 }
}
