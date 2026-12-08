import { spawn } from 'node:child_process'
import net from 'node:net'
import os from 'node:os'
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

function localLanHosts(): string[] {
  const hosts = new Set<string>()
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family !== 'IPv4' || address.internal) continue
      const parts = address.address.split('.')
      if (parts.length !== 4) continue
      for (let last = 1; last < 255; last += 1) {
        const host = `${parts[0]}.${parts[1]}.${parts[2]}.${last}`
        if (host !== address.address) hosts.add(host)
      }
    }
  }
  return [...hosts]
}

function probeTcp(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port })
    let settled = false
    const finish = (result: boolean) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(result)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

/**
 * 有些桌面环境里 Node 自己的 socket 连不上局域网设备（connect 直接 EHOSTUNREACH），
 * 但系统的 nc 能连通。探测不到任何主机时再用 nc 兜一遍，避免页面一直显示空列表。
 */
function probeWithNc(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const seconds = Math.max(1, Math.ceil(timeoutMs / 1000))
    const flag = process.platform === 'darwin' ? '-G' : '-w'
    const child = spawn('nc', ['-z', flag, String(seconds), host, String(port)], { stdio: 'ignore' })
    let settled = false
    const finish = (result: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.kill()
      resolve(result)
    }
    const timer = setTimeout(() => finish(false), timeoutMs + 500)
    child.once('error', () => finish(false))
    child.once('close', (code) => finish(code === 0))
  })
}

async function probeAll(candidates: string[], port: number, timeoutMs: number, probe: (host: string) => Promise<boolean>): Promise<string[]> {
  const found: string[] = []
  let cursor = 0
  const worker = async () => {
    while (cursor < candidates.length) {
      const host = candidates[cursor++]
      if (await probe(host)) found.push(host)
    }
  }
  await Promise.all(Array.from({ length: Math.min(64, candidates.length) }, worker))
  return found
}

export async function scanLan(port = 5555, timeoutMs = 300): Promise<string[]> {
  const candidates = localLanHosts()
  const found = await probeAll(candidates, port, timeoutMs, (host) => probeTcp(host, port, timeoutMs))
  if (!found.length && process.platform !== 'win32') {
    found.push(...(await probeAll(candidates, port, timeoutMs, (host) => probeWithNc(host, port, Math.max(timeoutMs, 1000)))))
  }
  return found.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
}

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

/**
 * 无线设备的两种 serial：手动 connect 的 `ip:port`，
 * 以及 Android 11+ 配对后经 mDNS 自动连上的 `adb-xxx._adb-tls-connect._tcp`。
 */
export function isWirelessSerial(serial: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(serial) || /\._adb-tls-connect\._tcp\.?$/.test(serial)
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
      wireless: isWirelessSerial(serial),
    })
  }
  return devices
}

const NETWORK_ERROR = /no route|cannot connect|failed to connect|connection refused/i

/** 合并 connect 的 stdout/stderr，兼容 adb 把失败写在任意一边。 */
function connectOutput(result: { stdout: string; stderr: string }) {
  return `${result.stdout}\n${result.stderr}`.trim()
}

/** 只有这种错误才可能是 adb server 里残留了失效传输；Connection refused 说明端口没开，重试无用 */
const STALE_TRANSPORT = /no route to host/i

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * ADB server 偶尔会保留失效的无线传输，扫描能发现端口但 connect 报 No route to host。
 *
 * 恢复顺序从影响最小的开始：先只断开这一台再连；仍不行且 server 上没有别的设备时
 * 才重启 server。kill-server 会把所有 USB / 无线设备和正在跑的命令一起掐断，
 * 绝不能因为一台设备连不上就牵连其他设备。
 */
async function connectWithRecovery(target: string, timeout: number) {
  let text = connectOutput(await run(['connect', target], timeout))
  if (!STALE_TRANSPORT.test(text)) return text

  await run(['disconnect', target], 8000).catch(() => undefined)
  await sleep(250)
  text = connectOutput(await run(['connect', target], timeout))
  if (!STALE_TRANSPORT.test(text)) return text

  const others = (await listDevices().catch(() => [] as Device[])).filter((device) => device.serial !== target)
  if (others.length) return text

  await run(['kill-server'], 8000)
  await sleep(250)
  return connectOutput(await run(['connect', target], timeout))
}

export async function connect(host: string, port: number, waitAuthMs?: number): Promise<OpResult> {
  const target = `${host}:${port}`
  // 卡片点击时由前端负责授权倒计时和取消，快速探测只留一点时间让 adb
  // 返回结果；手动连接仍沿用原来的 20 秒网络超时。
  const timeout = waitAuthMs === undefined ? 20_000 : Math.min(20_000, Math.max(1_000, waitAuthMs + 1_000))
  let text = await connectWithRecovery(target, timeout)
  let ok = /connected to|already connected/i.test(text) && !/failed|cannot|unable/i.test(text)
  let authPending = false

  // adb 的 "already connected" 只表示传输还在，不代表已授权。
  // 这里必须看设备状态，否则前端会把未授权当成连接成功，直接跳过等待授权的弹层。
  if (ok) {
    const connected = (await listDevices()).find((device) => device.serial === target)
    if (connected && connected.state !== 'device') {
      ok = false
      authPending = true
      text = `设备已连接但尚未授权（${connected.state}），请在手机屏幕上点「允许」`
    }
  }

  // 无线 ADB 在授权框刚弹出、还没点、点了取消或拒绝密钥时都可能返回
  // failed to authenticate。它只表示尚未授权，不代表用户已经拒绝。
  if (!ok && /failed to authenticate|authentication failure/i.test(text)) {
    authPending = true
    text = '设备尚未授权：请在屏幕上点「允许 USB 调试」；Android 11+ 无线调试若没有弹窗，请用配对码重新配对'
  }
  return { ok, message: ok ? `已连接到 ${target}` : humanize(text), raw: text, authPending }
}

export async function disconnect(serial: string): Promise<OpResult> {
  const { stdout, stderr } = await run(['disconnect', serial], 15_000)
  const text = `${stdout}\n${stderr}`.trim()
  return { ok: !/error|failed/i.test(text), message: text || '已断开', raw: text }
}

/**
 * Android 11+ 的无线调试用配对码建立信任。撤销授权后 connect 不会再弹
 * 「允许 USB 调试」，必须重新走 adb pair。
 */
export async function pair(host: string, port: number, code: string): Promise<OpResult> {
  const target = `${host}:${port}`
  const { stdout, stderr, code: exitCode } = await run(['pair', target, code], 30_000)
  const text = `${stdout}\n${stderr}`.trim()
  const ok = exitCode === 0 && /successfully paired|paired successfully/i.test(text)
  return {
    ok,
    message: ok ? `已与 ${target} 配对成功，正在连接设备` : humanize(text),
    raw: text,
  }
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
  // 无线设备：只重置这一台的传输。单独 reconnect offline 只是把设备从列表里
  // 摘掉，必须紧接着 connect 才会重新握手、让设备屏幕弹出授权框。
  if (isWirelessSerial(serial)) {
    await run(['disconnect', serial], 10_000)
    const text = await connectWithRecovery(serial, 15_000)
    if (NETWORK_ERROR.test(text)) {
      return { ok: false, message: humanize(text) || '重新发起授权失败', raw: text }
    }
    return {
      ok: true,
      message: '已重新发起连接；若设备没有弹出授权框，请在「无线调试 → 使用配对码配对设备」里重新配对',
      raw: text,
      authPending: true,
    }
  }

  // USB 设备没有 disconnect，reconnect offline 会把 unauthorized 传输重置后重新握手。
  const { stdout, stderr, code } = await run(['reconnect', 'offline'], 15_000)
  const text = `${stdout}\n${stderr}`.trim()

  if (code !== 0 || /error|failed|cannot/i.test(text)) {
    return { ok: false, message: humanize(text) || '重新拉起授权失败', raw: text }
  }

  return {
    ok: true,
    message: '已重新发起连接，请在设备屏幕上点「允许 USB 调试」',
    raw: text,
    authPending: true,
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
