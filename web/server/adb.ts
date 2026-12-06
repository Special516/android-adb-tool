import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AppDetail, AppScope, Device, DeviceInfo, OpResult, RebootMode, ShellResult, UninstallMode } from '../shared/types'
import type { AdbTransport } from '../shared/transport'
import * as ops from '../shared/ops'
import { humanize } from '../shared/errors'
import { splitSections } from '../shared/shell'

/**
 * 电脑端：通过 adb 可执行文件操作设备。
 *
 * 这个文件只管「怎么连、怎么跑命令」。具体做什么（读设备信息、列应用、解析 APK）
 * 都在 shared/ops.ts 和 shared/appmeta 里，手机端跑的是同一份。
 */

const here = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(here, '..')

function resolveAdb(): string {
  const candidates = [
    process.env.ADB_PATH,
    path.join(projectRoot, 'vendor/platform-tools/adb'),
    '/opt/homebrew/bin/adb',
    '/usr/local/bin/adb',
    path.join(process.env.HOME ?? '', 'Library/Android/sdk/platform-tools/adb'),
  ].filter((p): p is string => Boolean(p))

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return 'adb'
}

export const adbPath = resolveAdb()

export interface RunResult {
  stdout: string
  stderr: string
  code: number
}

export function run(args: string[], timeout = 30_000): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(adbPath, args, { env: process.env })
    let stdout = ''
    let stderr = ''

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })

    const timer = setTimeout(() => child.kill('SIGKILL'), timeout)
    child.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ stdout, stderr, code: code ?? -1 })
    })
  })
}

export async function execOut(serial: string, args: string[], timeout = 30_000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(adbPath, ['-s', serial, 'exec-out', ...args], { env: process.env })
    const chunks: Buffer[] = []
    let stderr = ''

    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })

    const timer = setTimeout(() => child.kill('SIGKILL'), timeout)
    child.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(Buffer.concat(chunks))
      else reject(new Error(stderr || `命令执行失败（退出码 ${code}）`))
    })
  })
}

export function sh(serial: string, command: string, timeout = 30_000): Promise<RunResult> {
  return run(['-s', serial, 'shell', command], timeout)
}

/** 给 shared/ops 用的传输层实现。不提供 detached：adb reboot 在电脑上会正常返回 */
export function transportFor(serial: string): AdbTransport {
  return {
    shell: (command) => sh(serial, command, 90_000),
    // APK 资源表最大见过 10MB，WiFi 慢时要多给点时间
    binary: (command) => execOut(serial, [command], 120_000),
  }
}

export async function getEnvVersion() {
  try {
    const { stdout } = await run(['version'], 8000)
    const first = stdout.split('\n')[0] ?? ''
    const version = first.replace(/^Android Debug Bridge version\s*/i, '').trim()
    return { available: true, path: adbPath, version: version || '未知版本' }
  } catch {
    return { available: false, path: adbPath, version: '' }
  }
}

export async function listDevices(): Promise<Device[]> {
  const { stdout } = await run(['devices', '-l'], 15_000)
  const lines = stdout.split('\n').slice(1)

  const devices: Device[] = []
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue

    const parts = line.split(/\s+/)
    const serial = parts[0]
    const state = parts[1] ?? 'unknown'

    const extra: Record<string, string> = {}
    for (const token of parts.slice(2)) {
      const idx = token.indexOf(':')
      if (idx > 0) extra[token.slice(0, idx)] = token.slice(idx + 1)
    }

    devices.push({
      serial,
      state,
      model: extra.model,
      product: extra.product,
      transportId: extra.transport_id,
      usable: state === 'device',
      wireless: /\d+\.\d+\.\d+\.\d+/.test(serial),
    })
  }
  return devices
}

export async function connect(host: string, port: number): Promise<OpResult> {
  const target = `${host}:${port}`
  const { stdout, stderr } = await run(['connect', target], 20_000)
  const text = `${stdout}\n${stderr}`.trim()
  const ok = /connected to|already connected/i.test(text) && !/failed|cannot|unable/i.test(text)
  return { ok, message: ok ? `已连接到 ${target}` : humanize(text), raw: text }
}

export async function disconnect(serial: string): Promise<OpResult> {
  const { stdout, stderr } = await run(['disconnect', serial], 15_000)
  const text = `${stdout}\n${stderr}`.trim()
  return { ok: !/error|failed/i.test(text), message: text || '已断开', raw: text }
}

/**
 * 重新拉起 USB 授权。
 *
 * 插上数据线但没在设备上点「允许」时，状态会停在 unauthorized。
 * adb 没有「按序列号弹一次框」的命令，但 `reconnect offline` 会把所有
 * offline / unauthorized 的传输重置并重新握手，设备屏幕就会再弹一次授权框。
 * 它作用于全部这类设备，不只 serial 这一台，所以文案里说清楚。
 */
export async function reauthorize(serial: string): Promise<OpResult> {
  void serial // 保留参数是为了接口对称，前端只按当前设备调用
  const { stdout, stderr, code } = await run(['reconnect', 'offline'], 15_000)
  const text = `${stdout}\n${stderr}`.trim()

  if (code !== 0 || /error|failed|cannot/i.test(text)) {
    return { ok: false, message: humanize(text) || '重新拉起授权失败', raw: text }
  }

  return {
    ok: true,
    message: '已重新发起连接，请在设备屏幕上点「允许 USB 调试」',
    raw: text,
  }
}

/** 读设备 WiFi 地址。依次尝试 wlan0、路由表、dhcp 属性，兼容不同 ROM。 */
export async function readWifiAddress(serial: string): Promise<string> {
  const script = ['echo @@a; ip -f inet addr show wlan0 2>/dev/null', 'echo @@b; ip route 2>/dev/null', 'echo @@c; getprop dhcp.wlan0.ipaddress'].join('; ')
  const { stdout } = await sh(serial, script, 15_000)
  const map = splitSections(stdout)

  const patterns = [/inet\s+(\d+\.\d+\.\d+\.\d+)/, /src\s+(\d+\.\d+\.\d+\.\d+)/, /(\d+\.\d+\.\d+\.\d+)/]
  for (const section of [map.a, map.b, map.c]) {
    const text = (section ?? []).join('\n')
    for (const pattern of patterns) {
      const match = pattern.exec(text)
      if (match) return match[1]
    }
  }
  return ''
}

/**
 * 把 adb 从 USB 通道切到 TCP 通道（adb tcpip）。
 * Android 的机制：TCP 监听只能通过 USB 通道开启，之后才能拔线无线用。
 */
export async function enableTcpip(serial: string, port: number): Promise<OpResult & { address?: string }> {
  if (serial.includes(':')) {
    return { ok: false, message: '这台设备已经是无线连接，不需要再开启' }
  }

  const devices = await listDevices()
  const target = devices.find((item) => item.serial === serial)

  if (!target) {
    return { ok: false, message: '设备不在线：请先插上 USB 数据线，再点开启无线调试' }
  }
  if (!target.usable) {
    return { ok: false, message: `设备当前状态是「${target.state}」，无法执行这个操作` }
  }

  const ip = await readWifiAddress(serial)
  if (!ip) {
    return { ok: false, message: '读不到设备的 WiFi IP：请确认手机已连上 WiFi（只用移动数据不行）' }
  }

  const { stdout, stderr } = await run(['-s', serial, 'tcpip', String(port)], 20_000)
  const text = `${stdout}\n${stderr}`.trim()

  if (!/restarting in TCP mode/i.test(text)) {
    return { ok: false, message: humanize(text), raw: text }
  }

  return {
    ok: true,
    message: `已开启无线调试：${ip}:${port}`,
    address: `${ip}:${port}`,
    raw: text,
  }
}

/**
 * 手机下载目录里的文件名。只取最后一段并把特殊字符换掉，
 * 免得上传上来的名字带上 ../ 跑到别的目录去。
 */
export function downloadName(raw: string): string {
  const base = path.basename(String(raw ?? '')).replace(/[^\w.\-]/g, '_').slice(0, 120)
  return base || 'file'
}

/** 把电脑上的文件推到手机的 Download 目录 */
export async function pushFile(serial: string, localPath: string, name: string): Promise<OpResult> {
  const remote = `/sdcard/Download/${downloadName(name)}`
  const { stdout, stderr, code } = await run(['-s', serial, 'push', localPath, remote], 5 * 60_000)
  const text = `${stdout}\n${stderr}`.trim()

  if (code !== 0 || /failed|error|cannot/i.test(text)) {
    return { ok: false, message: humanize(text) || '发送文件失败', raw: text }
  }

  return { ok: true, message: `已发送到手机：${remote}`, raw: text }
}

export async function installApk(serial: string, filePath: string): Promise<OpResult & { log: string }> {
  const timeout = 10 * 60_000
  const streamed = await run(['-s', serial, 'install', '-r', '-d', filePath], timeout)
  const streamedText = `${streamed.stdout}\n${streamed.stderr}`.trim()

  if (/Success/i.test(streamed.stdout)) {
    return { ok: true, message: '安装成功', log: streamedText }
  }

  if (/INSTALL_FAILED_|INSTALL_PARSE_FAILED_|Failure \[/i.test(streamedText)) {
    return { ok: false, message: humanize(streamedText), log: streamedText }
  }

  const remote = `/data/local/tmp/${path.basename(filePath)}`
  const push = await run(['-s', serial, 'push', filePath, remote], timeout)
  if (push.code !== 0) {
    const log = `${streamedText}\n${push.stdout}\n${push.stderr}`.trim()
    return { ok: false, message: humanize(push.stderr || push.stdout), log }
  }

  const pm = await sh(serial, `pm install -r -d "${remote}"`, timeout)
  await sh(serial, `rm -f "${remote}"`, 15_000).catch(() => undefined)

  const log = `${streamedText}\n${pm.stdout}\n${pm.stderr}`.trim()
  const ok = /Success/i.test(pm.stdout)
  return { ok, message: ok ? '安装成功（兼容模式）' : humanize(log), log }
}

export async function shell(serial: string, command: string): Promise<ShellResult> {
  return sh(serial, command, 60_000)
}

// ---------- 以下都是 shared/ops 的薄封装：电脑端只负责把传输层接上 ----------

export const getInfo = (serial: string): Promise<DeviceInfo> => ops.readInfo(transportFor(serial), serial)
export const listPackages = (serial: string, scope: AppScope): Promise<string[]> => ops.listPackages(transportFor(serial), scope)
export const getApkPath = (serial: string, pkg: string): Promise<string> => ops.getApkPath(transportFor(serial), pkg)
export const getAppDetail = (serial: string, pkg: string): Promise<AppDetail> => ops.readAppDetail(transportFor(serial), pkg)
export const startApp = (serial: string, pkg: string): Promise<OpResult> => ops.startApp(transportFor(serial), pkg)
export const clearAppData = (serial: string, pkg: string): Promise<OpResult> => ops.clearAppData(transportFor(serial), pkg)
export const uninstall = (serial: string, pkg: string, mode: UninstallMode): Promise<OpResult> =>
  ops.uninstallPackage(transportFor(serial), pkg, mode)
export const togglePackage = (serial: string, pkg: string, action: 'disable' | 'enable'): Promise<OpResult> =>
  ops.togglePackage(transportFor(serial), pkg, action)
export const rebootDevice = (serial: string, mode: RebootMode): Promise<OpResult> =>
  ops.rebootDevice(transportFor(serial), mode)

/** 抓一张屏幕截图，返回原始 PNG 字节 */
export async function screenshot(serial: string): Promise<Buffer> {
  return Buffer.from((await ops.captureScreenshot(transportFor(serial))).bytes)
}
