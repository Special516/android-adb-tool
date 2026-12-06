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

export type RebootMode = 'system' | 'recovery' | 'bootloader'

export interface PullJob {
  id: string
  status: 'running' | 'done' | 'error'
  received: number
  total: number
  path?: string
  message: string
}
