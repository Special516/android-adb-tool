export type DeviceState = 'device' | 'offline' | 'unauthorized' | 'no permissions' | 'bootloader' | string

export interface Device {
  serial: string
  state: DeviceState
  model?: string
  product?: string
  transportId?: string
  usable: boolean
  wireless: boolean
}

export interface EnvInfo {
  platform: string
  adb: {
    available: boolean
    path: string
    version: string
  }
  deviceCount: number
}

export interface DeviceInfo {
  model: string
  brand: string
  manufacturer: string
  device: string
  androidVersion: string
  sdk: number | null
  buildId: string
  abi: string
  serialno: string
  resolution: string
  storage: {
    totalBytes: number
    usedBytes: number
    freeBytes: number
  } | null
  appCount: {
    third: number
    system: number
  }
}

export type AppScope = 'third' | 'system' | 'all'
export type UninstallMode = 'normal' | 'user0' | 'disable'

export interface OpResult {
  ok: boolean
  message: string
  raw?: string
  /** 授权请求已发出，正在等设备点「允许」；不算失败也不算已授权 */
  authPending?: boolean
}

export interface ShellResult {
  stdout: string
  stderr: string
  code: number
}

export interface ScreenshotResult {
  url: string
  path: string
  width: number
  height: number
  size: number
  capturedAt: number
}

export interface AppMeta {
  packageName: string
  label: string
  icon: string | null
  versionName: string
  versionCode: string
  apkPath: string
  /** 当前元数据来源；helper 不可用时回退到 APK 解析 */
  source?: 'helper' | 'apk'
  /** 是否直接命中持久化/会话缓存 */
  cached?: boolean
}

export interface AppDetail {
  packageName: string
  versionName: string
  versionCode: string
  targetSdk: string
  minSdk: string
  uid: string
  codePath: string
  dataDir: string
  firstInstallTime: string
  lastUpdateTime: string
  enabled: string
}

export type AppAction = 'start' | 'stop' | 'disable' | 'enable' | 'clear' | 'uninstall'

export type FileEntryType = 'dir' | 'file' | 'link' | 'other'

/** `ls -la` 的一行。size 是字节数，modified 保留设备上的原始时间文本 */
export interface FileEntry {
  name: string
  path: string
  type: FileEntryType
  permissions: string
  size: number
  modified: string
  owner: string
  group: string
}

export type RebootMode = 'system' | 'recovery' | 'bootloader'

export interface PullJob {
  id: string
  status: 'running' | 'done' | 'error'
  received: number
  total: number
  path?: string
  message: string
}
