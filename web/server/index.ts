import express, { type NextFunction, type Request, type Response } from 'express'
import { copyFileSync, createWriteStream, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import type { AppScope, RebootMode, UninstallMode } from '../shared/types'
import * as adb from './adb'
import { cleanupStaleMetaCache, clearHelperMeta, getAppMeta, getAppMetas } from './appmeta'
import { startShotCleanup } from './cleanup'
import { humanize } from '../shared/errors'
import { readPngSize, timestampName } from '../shared/png'
import { getJob, startPull } from './pull'

const here = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(here, '..')
const port = Number(process.env.PORT ?? 3001)
const shotsDir = path.join(projectRoot, 'shots')
const downloadsDir = path.join(projectRoot, 'downloads')

mkdirSync(shotsDir, { recursive: true })
mkdirSync(downloadsDir, { recursive: true })

// 截图清理策略：超过 24 小时的删除，且最多保留 100 张
const SHOT_TTL_HOURS = Number(process.env.SHOT_TTL_HOURS ?? 24)
const SHOT_MAX_FILES = Number(process.env.SHOT_MAX_COUNT ?? 100)

startShotCleanup(shotsDir, {
  ttlMs: SHOT_TTL_HOURS * 3600_000,
  maxFiles: SHOT_MAX_FILES,
  extension: '.png',
  intervalMs: 30 * 60_000,
  onClean: (result) => {
    const freed = (result.freedBytes / 1048576).toFixed(1)
    console.log(`  截图清理：删除 ${result.removed} 个，释放 ${freed} MB，保留 ${result.kept} 个`)
  },
})

const app = express()
app.use(express.json({ limit: '2mb' }))

type Handler = (req: Request, res: Response) => Promise<void>

function wrap(handler: Handler) {
  return (req: Request, res: Response, next: NextFunction) => {
    handler(req, res).catch(next)
  }
}

app.get(
  '/api/env',
  wrap(async (_req, res) => {
    const version = await adb.getEnvVersion()
    let deviceCount = 0
    if (version.available) {
      try {
        deviceCount = (await adb.listDevices()).length
      } catch {
        deviceCount = 0
      }
    }
    res.json({ platform: process.platform, adb: version, deviceCount })
  }),
)

app.get(
  '/api/devices',
  wrap(async (_req, res) => {
    const devices = await adb.listDevices()
    res.json({ devices })
  }),
)

app.get(
  '/api/devices/scan',
  wrap(async (req, res) => {
    const port = Number(req.query.port ?? 5555)
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      res.status(400).json({ ok: false, message: '端口号不合法' })
      return
    }
    const timeoutMs = req.query.timeout === undefined ? undefined : Number(req.query.timeout)
    if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs < 50 || timeoutMs > 5000)) {
      res.status(400).json({ ok: false, message: '探测超时不合法' })
      return
    }
    res.json({ hosts: await adb.scanLan(port, timeoutMs) })
  }),
)

app.post(
  '/api/devices/connect',
  wrap(async (req, res) => {
    const host = String(req.body?.host ?? '').trim()
    const portNumber = Number(req.body?.port ?? 5555)
    if (!host) {
      res.status(400).json({ ok: false, message: '请填写设备 IP 地址' })
      return
    }
    if (!Number.isFinite(portNumber) || portNumber <= 0 || portNumber > 65535) {
      res.status(400).json({ ok: false, message: '端口号不合法' })
      return
    }
    const waitAuthMs = req.body?.waitAuthMs === undefined ? undefined : Number(req.body.waitAuthMs)
    if (waitAuthMs !== undefined && (!Number.isFinite(waitAuthMs) || waitAuthMs < 0)) {
      res.status(400).json({ ok: false, message: '授权等待时间不合法' })
      return
    }
    res.json(await adb.connect(host, portNumber, waitAuthMs))
  }),
)

app.post(
  '/api/devices/pair',
  wrap(async (req, res) => {
    const host = String(req.body?.host ?? '').trim()
    const portNumber = Number(req.body?.port ?? 0)
    const code = String(req.body?.code ?? '').trim()
    if (!host || !Number.isInteger(portNumber) || portNumber <= 0 || portNumber > 65535) {
      res.status(400).json({ ok: false, message: '配对地址不合法' })
      return
    }
    if (!/^\d{6,}$/.test(code)) {
      res.status(400).json({ ok: false, message: '配对码一般是 6 位数字' })
      return
    }
    res.json(await adb.pair(host, portNumber, code))
  }),
)

app.post(
  '/api/devices/:serial/disconnect',
  wrap(async (req, res) => {
    res.json(await adb.disconnect(req.params.serial))
  }),
)

app.post(
  '/api/devices/:serial/reauthorize',
  wrap(async (req, res) => {
    res.json(await adb.reauthorize(req.params.serial))
  }),
)

app.post(
  '/api/devices/:serial/tcpip',
  wrap(async (req, res) => {
    const port = Number(req.body?.port ?? 5555)
    if (!Number.isFinite(port) || port <= 0 || port > 65535) {
      res.status(400).json({ ok: false, message: '端口号不合法' })
      return
    }
    res.json(await adb.enableTcpip(req.params.serial, port))
  }),
)

app.post(
  '/api/devices/:serial/reboot',
  wrap(async (req, res) => {
    const mode = String(req.body?.mode ?? 'system') as RebootMode
    if (!['system', 'recovery', 'bootloader'].includes(mode)) {
      res.status(400).json({ ok: false, message: `不支持的重启模式：${mode}` })
      return
    }
    res.json(await adb.rebootDevice(req.params.serial, mode))
  }),
)

app.get(
  '/api/devices/:serial/info',
  wrap(async (req, res) => {
    res.json(await adb.getInfo(req.params.serial))
  }),
)

app.get(
  '/api/devices/:serial/apps',
  wrap(async (req, res) => {
    const scope = (req.query.scope as AppScope) ?? 'third'
    clearHelperMeta(req.params.serial)
    const packages = await adb.listPackages(req.params.serial, scope)
    res.json({ packages })
  }),
)

app.post(
  '/api/devices/:serial/uninstall',
  wrap(async (req, res) => {
    const pkg = String(req.body?.package ?? '').trim()
    const mode = (req.body?.mode as UninstallMode) ?? 'normal'
    if (!pkg) {
      res.status(400).json({ ok: false, message: '缺少包名' })
      return
    }
    res.json(await adb.uninstall(req.params.serial, pkg, mode))
  }),
)

app.post(
  '/api/devices/:serial/toggle',
  wrap(async (req, res) => {
    const pkg = String(req.body?.package ?? '').trim()
    const action = req.body?.action === 'enable' ? 'enable' : 'disable'
    if (!pkg) {
      res.status(400).json({ ok: false, message: '缺少包名' })
      return
    }
    res.json(await adb.togglePackage(req.params.serial, pkg, action))
  }),
)

app.post(
  '/api/devices/:serial/install',
  wrap(async (req, res) => {
    const serial = req.params.serial
    const rawName = String(req.query.name ?? 'upload.apk')
    const safeName = rawName.replace(/[^\w.\-]/g, '_') || 'upload.apk'
    const fileName = safeName.toLowerCase().endsWith('.apk') ? safeName : `${safeName}.apk`

    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'adb-tool-'))
    const filePath = path.join(tmpDir, fileName)

    try {
      await pipeline(req, createWriteStream(filePath))
      const result = await adb.installApk(serial, filePath)
      res.json(result)
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
    }
  }),
)

app.post(
  '/api/devices/:serial/push',
  wrap(async (req, res) => {
    const name = adb.downloadName(String(req.query.name ?? 'file'))
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'adb-tool-push-'))
    const filePath = path.join(tmpDir, name)

    try {
      await pipeline(req, createWriteStream(filePath))
      res.json(await adb.pushFile(req.params.serial, filePath, name))
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
    }
  }),
)

app.get(
  '/api/devices/:serial/apps/:pkg/meta',
  wrap(async (req, res) => {
    const force = req.query.force === '1'
    res.json(await getAppMeta(req.params.serial, req.params.pkg, force))
  }),
)

app.post(
  '/api/devices/:serial/apps/meta',
  wrap(async (req, res) => {
    const packages = Array.isArray(req.body?.packages) ? req.body.packages.map(String).filter(Boolean) : []
    const force = req.body?.force === true
    res.json({ metas: await getAppMetas(req.params.serial, packages, force) })
  }),
)

app.get(
  '/api/devices/:serial/apps/:pkg/detail',
  wrap(async (req, res) => {
    res.json(await adb.getAppDetail(req.params.serial, req.params.pkg))
  }),
)

app.post(
  '/api/devices/:serial/apps/:pkg/action',
  wrap(async (req, res) => {
    const serial = req.params.serial
    const pkg = req.params.pkg
    const action = String(req.body?.action ?? '')
    const mode = (req.body?.mode as UninstallMode) ?? 'normal'

    switch (action) {
      case 'start':
        res.json(await adb.startApp(serial, pkg))
        return
      case 'clear':
        res.json(await adb.clearAppData(serial, pkg))
        return
      case 'disable':
        res.json(await adb.togglePackage(serial, pkg, 'disable'))
        return
      case 'enable':
        res.json(await adb.togglePackage(serial, pkg, 'enable'))
        return
      case 'uninstall':
        res.json(await adb.uninstall(serial, pkg, mode))
        return
      default:
        res.status(400).json({ ok: false, message: `不支持的操作：${action}` })
    }
  }),
)

app.post(
  '/api/devices/:serial/apps/:pkg/pull',
  wrap(async (req, res) => {
    const job = await startPull(req.params.serial, req.params.pkg, downloadsDir)
    res.json({ jobId: job.id, total: job.total })
  }),
)

app.get(
  '/api/pull/:jobId',
  wrap(async (req, res) => {
    const job = getJob(req.params.jobId)
    if (!job) {
      res.status(404).json({ ok: false, message: '任务不存在或已过期' })
      return
    }
    res.json(job)
  }),
)

app.post(
  '/api/devices/:serial/screenshot',
  wrap(async (req, res) => {
    const buffer = await adb.screenshot(req.params.serial)
    const capturedAt = Date.now()
    const filePath = path.join(shotsDir, `shot-${capturedAt}.png`)
    writeFileSync(filePath, buffer)

    const size = readPngSize(buffer)
    res.json({
      url: `/shots/${path.basename(filePath)}`,
      path: filePath,
      width: size?.width ?? 0,
      height: size?.height ?? 0,
      size: buffer.length,
      capturedAt,
    })
  }),
)

app.post(
  '/api/shot/save',
  wrap(async (req, res) => {
    const requested = String(req.body?.path ?? '')
    const resolved = path.resolve(requested)

    if (!resolved.startsWith(`${shotsDir}${path.sep}`)) {
      res.status(400).json({ ok: false, message: '只能保存本工具生成的截图' })
      return
    }
    if (!existsSync(resolved)) {
      res.status(404).json({ ok: false, message: '截图文件已不存在，请重新抓一张' })
      return
    }

    const albumDir = path.join(os.homedir(), 'Pictures', 'ADB截图')
    mkdirSync(albumDir, { recursive: true })

    const target = path.join(albumDir, `ADB截图-${timestampName()}`)
    copyFileSync(resolved, target)

    res.json({ ok: true, message: `已保存到相册：${target}`, path: target })
  }),
)

app.post(
  '/api/devices/:serial/shell',
  wrap(async (req, res) => {
    const command = String(req.body?.cmd ?? '').trim()
    if (!command) {
      res.status(400).json({ message: '请输入要执行的命令' })
      return
    }
    res.json(await adb.shell(req.params.serial, command))
  }),
)

// 截图以静态文件方式提供，避免把几 MB 的图转成 base64 塞进 JSON
app.use('/shots', express.static(shotsDir, { maxAge: '1h' }))

const distDir = path.join(projectRoot, 'dist')
if (existsSync(distDir)) {
  app.use(express.static(distDir))
  app.get('*', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'))
  })
}

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  const message = humanize(err?.message ?? '')
  res.status(500).json({ ok: false, message, raw: err?.message })
})

const version = await adb.getEnvVersion()
const metaCleanupTimer = setInterval(() => {
  void cleanupStaleMetaCache(async (serial) => adb.listPackages(serial, 'all'))
}, 10 * 60_000)
metaCleanupTimer.unref?.()
void cleanupStaleMetaCache(async (serial) => adb.listPackages(serial, 'all'))
console.log('')
console.log('  ADB 工具箱 · 服务已启动')
console.log(`  地址      http://127.0.0.1:${port}`)
console.log(`  adb       ${version.available ? `${version.version} (${version.path})` : '未找到'}`)
console.log(`  截图保留  ${SHOT_TTL_HOURS} 小时 / 最多 ${SHOT_MAX_FILES} 张`)
console.log('')

app.listen(port, '127.0.0.1', () => {
  if (!existsSync(distDir)) {
    console.log('  开发模式：界面在 http://127.0.0.1:5173')
    console.log('')
  }
})
