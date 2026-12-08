import { Capacitor, registerPlugin } from '@capacitor/core'
import { buildAppMeta, buildAppMetaPlan, bytesToBase64, readAppIcon, type AppMetaPlan } from '../../shared/appmeta/meta'
import { humanize } from '../../shared/errors'
import * as files from '../../shared/files'
import * as ops from '../../shared/ops'
import { readPngSize, timestampName } from '../../shared/png'
import type {
  AppDetail,
  AppMeta,
  AppScope,
  Device,
  DeviceInfo,
  EnvInfo,
  FileEntry,
  OpResult,
  RebootMode,
  ScreenshotResult,
  ShellResult,
  UninstallMode,
} from '../../shared/types'
import type { AdbTransport } from '../../shared/transport'

/**
 * 手机端实现：调用原生 AdbBridge 插件（Kotlin + dadb）。
 *
 * 这里不写任何业务逻辑，只把「传输层」接到 shared/ 上——
 * 设备信息、应用名解析、重启、截图这些代码和电脑端是同一份。
 */

interface FileResult {
  path: string
  size: number
}

interface AdbBridgePlugin {
  getEnv(): Promise<EnvInfo>
  connections(): Promise<{ devices: Device[] }>
  connect(options: { host: string; port: number; waitAuthMs?: number }): Promise<OpResult & { serial: string; model: string }>
  disconnect(options: { serial: string }): Promise<OpResult>
  exec(options: { serial: string; command: string }): Promise<ShellResult>
  execDetached(options: { serial: string; command: string }): Promise<{ ok: boolean }>
  execOutToFile(options: { serial: string; command: string; name: string }): Promise<FileResult>
  deleteFile(options: { path: string }): Promise<{ ok: boolean }>
  pickFile(): Promise<{ cancelled: boolean; path?: string; name?: string }>
  pushFile(options: { serial: string; path: string; name: string }): Promise<OpResult>
  installFile(options: { serial: string; path: string; name: string }): Promise<OpResult>
  saveToAlbum(options: { path: string; name: string; mime: string }): Promise<{ ok: boolean; message: string; path?: string }>
  scan(options: { port: number }): Promise<{ hosts: string[]; port: number }>
  helperApps(options: { serial: string; scope: string }): Promise<{ output: string }>
}

export const AdbBridge = registerPlugin<AdbBridgePlugin>('AdbBridge')

/** 原生层 reject 过来的可能是字符串，统一成 Error，界面只处理 Error */
function toError(error: unknown): Error {
  if (error instanceof Error) return error
  return new Error(typeof error === 'string' ? error : '操作失败')
}

let tempCounter = 0

/**
 * 把一次二进制输出搬到网页里：原生写进缓存目录，网页用 fetch 读出来，读完即删。
 * 原生只回传一个路径，几 MB 的内容不经过 WebView 桥。
 */
async function readBinary(file: FileResult): Promise<Uint8Array> {
  try {
    const response = await fetch(Capacitor.convertFileSrc(file.path))
    if (!response.ok) throw new Error(`读取临时文件失败（HTTP ${response.status}）`)
    return new Uint8Array(await response.arrayBuffer())
  } finally {
    // 读没读成都要删，不然每次加载图标都会在缓存目录里留一个文件
    await AdbBridge.deleteFile({ path: file.path }).catch(() => undefined)
  }
}

function transportFor(serial: string): AdbTransport {
  return {
    shell: async (command) => {
      const result = await AdbBridge.exec({ serial, command })
      return { stdout: result.stdout ?? '', stderr: result.stderr ?? '', code: result.code ?? 0 }
    },
    binary: async (command) => {
      const file = await AdbBridge.execOutToFile({ serial, command, name: `tmp/${Date.now()}-${tempCounter++}.bin` })
      return readBinary(file)
    },
    detached: async (command) => {
      await AdbBridge.execDetached({ serial, command })
    },
  }
}

/** 应用名与图标的会话内缓存。只放内存：图标加起来有几 MB，不值得写进本地存储 */
const metaCache = new Map<string, AppMeta>()
const labelCache = new Map<string, AppMeta>()
const planCache = new Map<string, AppMetaPlan>()
const helperCache = new Map<string, Map<string, { meta: AppMeta; iconPath: string }>>()
/** helper 返回的图标在后台整批读取；界面先拿名称渲染列表，图标到位后再补上 */
const helperIconLoading = new Map<string, Promise<void>>()
let helperIconGeneration = 0
const cleanupScheduled = new Set<string>()
/** helper 跑不起来的设备。记住它，免得每次读列表都白跑一遍 helper 再退回 APK 解析；手动刷新时重试 */
const helperUnavailable = new Set<string>()

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

/** 原生桥是单线程，逐个 cat 图标会有几十次往返；改为一次命令批量 base64 输出。 */
async function preloadHelperIcons(serial: string, packages: string[], generation: number): Promise<void> {
  const entries = packages
    .map((pkg) => helperCache.get(serial)?.get(pkg))
    .filter((entry): entry is { meta: AppMeta; iconPath: string } => Boolean(entry?.iconPath))
  if (!entries.length) return

  const command = entries
    .map((entry, index) => `echo '--ADBTOOL-ICON-${index}--'; base64 ${shellQuote(entry.iconPath)} 2>/dev/null`)
    .join('; ')
  const file = await AdbBridge.execOutToFile({
    serial,
    command,
    name: `tmp/helper-icons-${Date.now()}-${tempCounter++}.txt`,
  })
  const text = new TextDecoder().decode(await readBinary(file))
  // 刷新时可能已经开始了新一轮图标读取，旧结果不要再写进缓存。
  if (generation !== helperIconGeneration) return
  const chunks: string[][] = []
  let current = -1
  for (const line of text.split(/\r?\n/)) {
    const marker = /^--ADBTOOL-ICON-(\d+)--$/.exec(line.trim())
    if (marker) {
      current = Number(marker[1])
      chunks[current] = []
    } else if (current >= 0 && line.trim()) {
      ;(chunks[current] ??= []).push(line.trim())
    }
  }
  for (let index = 0; index < entries.length; index++) {
    const encoded = chunks[index]?.join('')
    if (!encoded) continue
    const meta: AppMeta = {
      ...entries[index].meta,
      icon: `data:image/png;base64,${encoded}`,
      source: 'helper',
      cached: true,
    }
    metaCache.set(`${serial}|${meta.packageName}`, meta)
  }
}

function scheduleCacheCleanup(serial: string) {
  if (cleanupScheduled.has(serial)) return
  cleanupScheduled.add(serial)
  globalThis.setTimeout(async () => {
    try {
      const active = new Set(await ops.listPackages(transportFor(serial), 'all'))
      for (const cache of [metaCache, labelCache]) {
        for (const key of cache.keys()) {
          if (key.startsWith(`${serial}|`) && !active.has(key.slice(serial.length + 1))) cache.delete(key)
        }
      }
      for (const key of planCache.keys()) {
        if (key.startsWith(`${serial}|`) && !active.has(key.slice(serial.length + 1))) planCache.delete(key)
      }
    } catch {
      // 设备暂时离线时保留缓存，下次读取时再清理。
    } finally {
      cleanupScheduled.delete(serial)
    }
  }, 5000)
}

export function createCapacitorClient() {
  return {
    env: () => AdbBridge.getEnv(),

    async devices() {
      return (await AdbBridge.connections()).devices
    },

    async connect(host: string, port: number, waitAuthMs?: number): Promise<OpResult> {
      try {
        return await AdbBridge.connect({ host, port, waitAuthMs })
      } catch (error) {
        return { ok: false, message: humanize(toError(error).message) }
      }
    },

    disconnect: (serial: string) => AdbBridge.disconnect({ serial }),

    info: (serial: string) => ops.readInfo(transportFor(serial), serial),

    async apps(serial: string, scope: AppScope) {
      const packages = await ops.listPackages(transportFor(serial), scope)
      scheduleCacheCleanup(serial)
      return packages
    },

    reboot: (serial: string, mode: RebootMode) => ops.rebootDevice(transportFor(serial), mode),

    shell: (serial: string, cmd: string) => AdbBridge.exec({ serial, command: cmd }),

    listFiles: (serial: string, path: string): Promise<FileEntry[]> => files.listFiles(transportFor(serial), path),

    renameFile: (serial: string, path: string, newName: string): Promise<OpResult> =>
      files.renameFile(transportFor(serial), path, newName),

    deleteFile: (serial: string, path: string, recursive: boolean): Promise<OpResult> =>
      files.deleteFile(transportFor(serial), path, recursive),

    createDirectory: (serial: string, dir: string, name: string): Promise<OpResult> =>
      files.createDirectory(transportFor(serial), dir, name),

    appMeta: async (serial: string, pkg: string, force = false): Promise<AppMeta> => {
      const key = `${serial}|${pkg}`
      // 强制刷新时 appMetaBatch 已经重跑过 helper 并写回缓存，这里直接复用新数据。
      if (!force || helperCache.has(serial)) {
        const cached = metaCache.get(key)
        if (cached?.icon) return cached
      }
      const helper = helperCache.get(serial)?.get(pkg)
      if (helper) {
        // 图标可能还在后台整批读取，等它写完再返回，避免退化成逐个 cat。
        await helperIconLoading.get(serial)
        const ready = metaCache.get(key)
        if (ready?.icon) return ready
        if (!force && helper.iconPath) {
          const file = await AdbBridge.execOutToFile({ serial, command: `cat '${helper.iconPath.replace(/'/g, "'\\''")}'`, name: `tmp/helper-${Date.now()}-${tempCounter++}.png` })
          const icon = `data:image/png;base64,${bytesToBase64(await readBinary(file))}`
          const meta = { ...helper.meta, icon, source: 'helper' as const, cached: true }
          metaCache.set(key, meta)
          return meta
        }
      }
      let plan = force ? undefined : planCache.get(key)
      if (!plan) {
        plan = await buildAppMetaPlan(transportFor(serial), pkg)
        planCache.set(key, plan)
      }
      const meta = { ...plan.meta, icon: await readAppIcon(transportFor(serial), plan), source: 'apk' as const, cached: false }
      metaCache.set(key, meta)
      return meta
    },

    async appMetaBatch(serial: string, packages: string[], force = false): Promise<AppMeta[]> {
      if (force) helperUnavailable.delete(serial)
      if (!helperUnavailable.has(serial)) try {
        // 已有 helper 结果就直接用；只有强制刷新才重新跑 helper，避免重复推 APK。
        if (force || !helperCache.has(serial)) {
          const raw = await AdbBridge.helperApps({ serial, scope: 'all' })
          const rows = raw.output.split(/\r?\n/).map((line) => {
            try { return JSON.parse(line) as { package: string; label: string; apkPath: string; iconPath: string; versionName: string; versionCode: string } } catch { return null }
          }).filter((row): row is { package: string; label: string; apkPath: string; iconPath: string; versionName: string; versionCode: string } => Boolean(row?.package))
          const map = new Map<string, { meta: AppMeta; iconPath: string }>()
          for (const row of rows) map.set(row.package, { meta: { packageName: row.package, label: row.label || row.package, icon: null, versionName: row.versionName || '', versionCode: row.versionCode || '', apkPath: row.apkPath || '' }, iconPath: row.iconPath || '' })
          helperCache.set(serial, map)
        }
        if (force) {
          // 丢掉上一轮的合并结果，强制刷新时用刚读到的 helper 数据重建图标。
          for (const pkg of packages) metaCache.delete(`${serial}|${pkg}`)
        }
        const helper = helperCache.get(serial)!
        // helper 输出自带名称和版本，先写进缓存让列表可以立刻渲染；
        // 图标整批读取放到后台，读完后 appMeta 会直接从缓存拿到。
        for (const pkg of packages) {
          const entry = helper.get(pkg)
          if (!entry) continue
          const meta: AppMeta = { ...entry.meta, source: 'helper', cached: true }
          metaCache.set(`${serial}|${pkg}`, meta)
        }
        const generation = ++helperIconGeneration
        const iconTask = preloadHelperIcons(serial, packages, generation).catch(() => undefined)
        helperIconLoading.set(serial, iconTask)
        return packages
          .map((pkg) => metaCache.get(`${serial}|${pkg}`))
          .filter((meta): meta is AppMeta => Boolean(meta))
      } catch {
        // helper 不可执行时继续使用现有 APK 解析。
        helperUnavailable.add(serial)
        helperCache.delete(serial)
      }
      const result: AppMeta[] = []
      let cursor = 0
      const worker = async () => {
        while (cursor < packages.length) {
          const index = cursor++
          const pkg = packages[index]
          const key = `${serial}|${pkg}`
          if (!force) {
            const cached = labelCache.get(key)
            if (cached) {
              result[index] = cached
              continue
            }
          }
          // 批量阶段只解析名称和版本，图标留给可见行按需读取。
          const plan = await buildAppMetaPlan(transportFor(serial), pkg)
          planCache.set(key, plan)
          const label = { ...plan.meta, source: 'apk' as const, cached: false }
          labelCache.set(key, label)
          result[index] = label
        }
      }
      await Promise.all(Array.from({ length: Math.min(4, packages.length) }, worker))
      return result
    },

    appDetail: (serial: string, pkg: string) => ops.readAppDetail(transportFor(serial), pkg),

    async appAction(serial: string, pkg: string, action: 'start' | 'stop' | 'disable' | 'enable' | 'clear' | 'uninstall', mode?: UninstallMode): Promise<OpResult> {
      const transport = transportFor(serial)
      switch (action) {
        case 'start':
          return ops.startApp(transport, pkg)
        case 'clear':
          return ops.clearAppData(transport, pkg)
        case 'disable':
          return ops.togglePackage(transport, pkg, 'disable')
        case 'enable':
          return ops.togglePackage(transport, pkg, 'enable')
        case 'uninstall':
          return ops.uninstallPackage(transport, pkg, mode ?? 'normal')
        default:
          throw new Error(`不支持的操作：${action}`)
      }
    },

    /** 截图直接留在缓存目录里：弹窗里要显示它，「保存到相册」也要用同一个文件 */
    async screenshot(serial: string): Promise<ScreenshotResult> {
      const capturedAt = Date.now()
      const file = await AdbBridge.execOutToFile({ serial, command: ops.SCREENSHOT_COMMAND, name: `shots/shot-${capturedAt}.png` })
      if (!file.size) {
        await AdbBridge.deleteFile({ path: file.path }).catch(() => undefined)
        throw new Error('没有抓到画面：设备可能锁屏或已断开')
      }

      // 宽高写在 PNG 头里。图片是本地文件，再读一遍只是为了取这两个数
      const png = await fetch(Capacitor.convertFileSrc(file.path))
        .then((response) => response.arrayBuffer())
        .then((buffer) => new Uint8Array(buffer))
        .catch(() => null)
      const size = png ? readPngSize(png) : null

      return {
        url: Capacitor.convertFileSrc(file.path),
        path: file.path,
        width: size?.width ?? 0,
        height: size?.height ?? 0,
        size: file.size,
        capturedAt,
      }
    },

    async saveShot(filePath: string): Promise<{ ok: boolean; message: string; path?: string }> {
      const result = await AdbBridge.saveToAlbum({ path: filePath, name: `ADB截图-${timestampName()}`, mime: 'image/png' })
      return { ok: result.ok, message: result.message, path: result.path }
    },

    /** 手机端自己弹系统文件选择器，所以界面不用再开网页的 input */
    async pickFile(): Promise<void> {},

    /** 手机端从系统选择器拿 APK，交给原生 dadb 安装；缓存文件装完就删 */
    async install(serial: string, file?: File): Promise<OpResult> {
      if (file) throw new Error('手机端请从系统文件选择器里选 APK')
      const picked = await AdbBridge.pickFile()
      if (picked.cancelled || !picked.path || !picked.name) {
        return { ok: false, message: '已取消选择安装包' }
      }
      try {
        return await AdbBridge.installFile({ serial, path: picked.path, name: picked.name })
      } finally {
        await AdbBridge.deleteFile({ path: picked.path }).catch(() => undefined)
      }
    },

    async pushFile(serial: string): Promise<OpResult> {
      const picked = await AdbBridge.pickFile()
      if (picked.cancelled || !picked.path || !picked.name) {
        return { ok: false, message: '已取消选择文件' }
      }
      try {
        return await AdbBridge.pushFile({ serial, path: picked.path, name: picked.name })
      } finally {
        await AdbBridge.deleteFile({ path: picked.path }).catch(() => undefined)
      }
    },

    /** 扫描局域网内开放 ADB 端口的设备 */
    async scan(port = 5555): Promise<string[]> {
      return (await AdbBridge.scan({ port })).hosts
    },
  }
}
