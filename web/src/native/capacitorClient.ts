import { Capacitor, registerPlugin } from '@capacitor/core'
import { buildAppMeta } from '../../shared/appmeta/meta'
import { humanize } from '../../shared/errors'
import * as ops from '../../shared/ops'
import { readPngSize, timestampName } from '../../shared/png'
import type {
  AppDetail,
  AppMeta,
  AppScope,
  Device,
  DeviceInfo,
  EnvInfo,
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
  connect(options: { host: string; port: number }): Promise<OpResult & { serial: string; model: string }>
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

export function createCapacitorClient() {
  return {
    env: () => AdbBridge.getEnv(),

    async devices() {
      return (await AdbBridge.connections()).devices
    },

    async connect(host: string, port: number): Promise<OpResult> {
      try {
        return await AdbBridge.connect({ host, port })
      } catch (error) {
        return { ok: false, message: humanize(toError(error).message) }
      }
    },

    disconnect: (serial: string) => AdbBridge.disconnect({ serial }),

    info: (serial: string) => ops.readInfo(transportFor(serial), serial),

    apps: (serial: string, scope: AppScope) => ops.listPackages(transportFor(serial), scope),

    reboot: (serial: string, mode: RebootMode) => ops.rebootDevice(transportFor(serial), mode),

    shell: (serial: string, cmd: string) => AdbBridge.exec({ serial, command: cmd }),

    appMeta: async (serial: string, pkg: string, force = false): Promise<AppMeta> => {
      const key = `${serial}|${pkg}`
      if (!force) {
        const cached = metaCache.get(key)
        if (cached) return cached
      }
      const meta = await buildAppMeta(transportFor(serial), pkg)
      metaCache.set(key, meta)
      return meta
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
