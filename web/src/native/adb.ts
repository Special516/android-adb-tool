import { Capacitor } from '@capacitor/core'
import * as files from '../../shared/files'
import type { AdbTransport } from '../../shared/transport'
import type {
  AppAction,
  AppDetail,
  AppMeta,
  AppScope,
  Device,
  DeviceInfo,
  EnvInfo,
  FileEntry,
  OpResult,
  PullJob,
  RebootMode,
  ScreenshotResult,
  ShellResult,
  UninstallMode,
} from '../../shared/types'
import { createCapacitorClient } from './capacitorClient'

/**
 * 原生能力适配层。
 *
 * 界面只依赖这个接口，永远不知道底下是 HTTP 还是原生插件。
 * V0（电脑端）：HTTP 打本地 Node 服务
 * V1（手机端）：换成 Capacitor 插件实现，界面一行不用改
 */
export interface AdbClient {
  env(): Promise<EnvInfo>
  devices(): Promise<Device[]>
  /** waitAuthMs=0 让原生连接快速失败，把授权等待交给前端统一控制 */
  connect(host: string, port: number, waitAuthMs?: number): Promise<OpResult>
  disconnect(serial: string): Promise<OpResult>
  info(serial: string): Promise<DeviceInfo>
  apps(serial: string, scope: AppScope): Promise<string[]>
  reboot(serial: string, mode: RebootMode): Promise<OpResult>
  shell(serial: string, cmd: string): Promise<ShellResult>
  /** 文件管理：目录列表和三个写操作，两端都走 shared/files */
  listFiles(serial: string, path: string): Promise<FileEntry[]>
  renameFile(serial: string, path: string, newName: string): Promise<OpResult>
  deleteFile(serial: string, path: string, recursive: boolean): Promise<OpResult>
  createDirectory(serial: string, dir: string, name: string): Promise<OpResult>
  appMeta(serial: string, pkg: string, force?: boolean): Promise<AppMeta>
  appMetaBatch?(serial: string, packages: string[], force?: boolean): Promise<AppMeta[]>
  appDetail(serial: string, pkg: string): Promise<AppDetail>
  appAction(serial: string, pkg: string, action: AppAction, mode?: UninstallMode): Promise<OpResult>
  screenshot(serial: string): Promise<ScreenshotResult>
  saveShot(path: string): Promise<{ ok: boolean; message: string; path?: string }>

  // 以下不是两端都有。界面按「方法在不在」决定显不显示入口，不按平台判断
  /** 仅手机端：扫描局域网内开放 ADB 端口的主机 */
  scan?(port?: number): Promise<string[]>
  /** 仅电脑端：手机端本来就连的网络，不存在「从 USB 切到无线」这一步 */
  enableWireless?(serial: string, port: number): Promise<OpResult & { address?: string }>
  /** 仅电脑端：重新拉起 USB 授权弹窗（手机端没法替目标设备弹框） */
  reauthorize?(serial: string): Promise<OpResult>
  /** 仅电脑端：Android 11+ 无线调试用配对码重新建立信任 */
  pair?(host: string, port: number, code: string): Promise<OpResult>
  /** 电脑端传 File；手机端不传，由系统文件选择器选 APK */
  install?(serial: string, file?: File, onProgress?: (percent: number) => void): Promise<OpResult>
  /** 把文件送到手机的 Download 目录。电脑端传 File，手机端自己弹系统文件选择器 */
  pushFile?(serial: string, file?: File, onProgress?: (percent: number) => void): Promise<OpResult>
  /** 手机端：pushFile 会自己打开系统选择器，界面不用再开网页 input */
  pickFile?(): Promise<void>
  /** 仅电脑端：手机端拉几百 MB 的安装包不现实 */
  startPull?(serial: string, pkg: string): Promise<{ jobId: string; total: number }>
  pullStatus?(jobId: string): Promise<PullJob>
}

function encode(serial: string): string {
  return encodeURIComponent(serial)
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(url, init)
  } catch {
    throw new Error('无法连接本地服务，请确认 npm run dev 还在运行')
  }

  const text = await response.text()
  let data: unknown
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    throw new Error(`服务返回了无法解析的内容（HTTP ${response.status}）`)
  }

  if (!response.ok) {
    const message = (data as { message?: string }).message
    throw new Error(message ?? `请求失败（HTTP ${response.status}）`)
  }
  return data as T
}

function post<T>(url: string, body?: unknown): Promise<T> {
  return request<T>(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
}

class HttpAdbClient implements AdbClient {
  /** 文件操作只需要 shell，不需要把二进制读进网页 */
  private fileTransport(serial: string): AdbTransport {
    return {
      shell: (command) => this.shell(serial, command),
      binary: async () => {
        throw new Error('文件操作不需要读取二进制')
      },
    }
  }

  env() {
    return request<EnvInfo>('/api/env')
  }

  async devices() {
    const data = await request<{ devices: Device[] }>('/api/devices')
    return data.devices
  }

  scan(port = 5555) {
    return request<{ hosts: string[] }>(`/api/devices/scan?port=${port}`).then((data) => data.hosts)
  }

  connect(host: string, port: number, waitAuthMs?: number) {
    return post<OpResult>('/api/devices/connect', { host, port, waitAuthMs })
  }

  disconnect(serial: string) {
    return post<OpResult>(`/api/devices/${encode(serial)}/disconnect`)
  }

  enableWireless(serial: string, port: number) {
    return post<OpResult & { address?: string }>(`/api/devices/${encode(serial)}/tcpip`, { port })
  }

  reauthorize(serial: string) {
    return post<OpResult>(`/api/devices/${encode(serial)}/reauthorize`)
  }

  pair(host: string, port: number, code: string) {
    return post<OpResult>('/api/devices/pair', { host, port, code })
  }

  info(serial: string) {
    return request<DeviceInfo>(`/api/devices/${encode(serial)}/info`)
  }

  async apps(serial: string, scope: AppScope) {
    const data = await request<{ packages: string[] }>(`/api/devices/${encode(serial)}/apps?scope=${scope}`)
    return data.packages
  }

  uninstall(serial: string, pkg: string, mode: UninstallMode) {
    return post<OpResult>(`/api/devices/${encode(serial)}/uninstall`, { package: pkg, mode })
  }

  toggle(serial: string, pkg: string, action: 'disable' | 'enable') {
    return post<OpResult>(`/api/devices/${encode(serial)}/toggle`, { package: pkg, action })
  }

  install(serial: string, file?: File, onProgress?: (percent: number) => void) {
    if (!file) return Promise.reject(new Error('请先选择 APK 文件'))
    return new Promise<OpResult>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('POST', `/api/devices/${encode(serial)}/install?name=${encodeURIComponent(file.name)}`)

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && onProgress) {
          onProgress(Math.round((event.loaded / event.total) * 100))
        }
      }

      xhr.onload = () => {
        try {
          const data = JSON.parse(xhr.responseText || '{}')
          if (xhr.status >= 400) {
            reject(new Error(data.message ?? `上传失败（HTTP ${xhr.status}）`))
            return
          }
          resolve(data)
        } catch {
          reject(new Error('服务返回了无法解析的内容'))
        }
      }
      xhr.onerror = () => reject(new Error('上传失败，请检查服务是否在运行'))
      xhr.send(file)
    })
  }

  pushFile(serial: string, file?: File, onProgress?: (percent: number) => void) {
    if (!file) return Promise.reject(new Error('请选择要发送的文件'))
    return new Promise<OpResult>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('POST', `/api/devices/${encode(serial)}/push?name=${encodeURIComponent(file.name)}`)
      // 用二进制类型，避免 .json 之类的文件被 express.json 当成请求体解析掉
      xhr.setRequestHeader('Content-Type', 'application/octet-stream')

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && onProgress) {
          onProgress(Math.round((event.loaded / event.total) * 100))
        }
      }

      xhr.onload = () => {
        try {
          const data = JSON.parse(xhr.responseText || '{}')
          if (xhr.status >= 400) {
            reject(new Error(data.message ?? `上传失败（HTTP ${xhr.status}）`))
            return
          }
          resolve(data)
        } catch {
          reject(new Error('服务返回了无法解析的内容'))
        }
      }
      xhr.onerror = () => reject(new Error('上传失败，请检查服务是否在运行'))
      xhr.send(file)
    })
  }

  screenshot(serial: string) {
    return post<ScreenshotResult>(`/api/devices/${encode(serial)}/screenshot`)
  }

  saveShot(filePath: string) {
    return post<{ ok: boolean; message: string; path?: string }>('/api/shot/save', { path: filePath })
  }

  reboot(serial: string, mode: RebootMode) {
    return post<OpResult>(`/api/devices/${encode(serial)}/reboot`, { mode })
  }

  shell(serial: string, cmd: string) {
    return post<ShellResult>(`/api/devices/${encode(serial)}/shell`, { cmd })
  }

  listFiles(serial: string, path: string) {
    return files.listFiles(this.fileTransport(serial), path)
  }

  renameFile(serial: string, path: string, newName: string) {
    return files.renameFile(this.fileTransport(serial), path, newName)
  }

  deleteFile(serial: string, path: string, recursive: boolean) {
    return files.deleteFile(this.fileTransport(serial), path, recursive)
  }

  createDirectory(serial: string, dir: string, name: string) {
    return files.createDirectory(this.fileTransport(serial), dir, name)
  }

  appMeta(serial: string, pkg: string, force = false) {
    const suffix = force ? '?force=1' : ''
    return request<AppMeta>(`/api/devices/${encode(serial)}/apps/${encodeURIComponent(pkg)}/meta${suffix}`)
  }

  appMetaBatch(serial: string, packages: string[], force = false) {
    return post<{ metas: AppMeta[] }>(`/api/devices/${encode(serial)}/apps/meta`, { packages, force }).then((data) => data.metas)
  }

  appDetail(serial: string, pkg: string) {
    return request<AppDetail>(`/api/devices/${encode(serial)}/apps/${encodeURIComponent(pkg)}/detail`)
  }

  appAction(serial: string, pkg: string, action: AppAction, mode: UninstallMode = 'normal') {
    return post<OpResult>(`/api/devices/${encode(serial)}/apps/${encodeURIComponent(pkg)}/action`, {
      action,
      mode,
    })
  }

  startPull(serial: string, pkg: string) {
    return post<{ jobId: string; total: number }>(
      `/api/devices/${encode(serial)}/apps/${encodeURIComponent(pkg)}/pull`,
    )
  }

  pullStatus(jobId: string) {
    return request<PullJob>(`/api/pull/${encodeURIComponent(jobId)}`)
  }
}

export const adb: AdbClient = Capacitor.isNativePlatform()
  ? createCapacitorClient()
  : new HttpAdbClient()
