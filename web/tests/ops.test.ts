import { describe, expect, it, vi } from 'vitest'
import {
  captureScreenshot,
  clearAppData,
  getApkPath,
  listPackages,
  parseStorage,
  readAppDetail,
  readInfo,
  rebootDevice,
  startApp,
  togglePackage,
  uninstallPackage,
} from '../shared/ops'
import { combinedText, ensureUsable } from '../shared/shell'
import type { AdbTransport, ShellOutcome } from '../shared/transport'

type Reply = string | Partial<ShellOutcome> | Uint8Array | Error

/**
 * 可编程的假设备：记下每一条发出去的命令，按处理器给的脚本应答。
 * 处理器返回字符串时当作「成功、只有标准输出」；返回 Error 时直接抛出，模拟连接断开。
 * 「发完就走」的能力要明确打开才有——手机端有，电脑端没有，两种都得考。
 */
class ScriptedTransport implements AdbTransport {
  readonly commands: string[] = []
  detached?: (command: string) => Promise<void>

  constructor(
    private handler: (command: string) => Reply = () => '',
    options: { detached?: boolean } = {},
  ) {
    if (options.detached) {
      this.detached = async (command) => {
        this.commands.push(command)
      }
    }
  }

  async shell(command: string): Promise<ShellOutcome> {
    this.commands.push(command)
    const reply = this.handler(command)
    if (reply instanceof Error) throw reply
    if (typeof reply === 'string') return { stdout: reply, stderr: '', code: 0 }
    return { stdout: reply.stdout ?? '', stderr: reply.stderr ?? '', code: reply.code ?? 0 }
  }

  async binary(command: string): Promise<Uint8Array> {
    this.commands.push(command)
    const reply = this.handler(command)
    if (reply instanceof Error) throw reply
    if (reply instanceof Uint8Array) return reply
    return new TextEncoder().encode(typeof reply === 'string' ? reply : reply.stdout ?? '')
  }
}

/**
 * 一台很小的假安卓：认得 readInfo / listPackages 用到的那几条命令。
 * 它只认「完整的命令」——谁要是把属性名 ro.product.model 当命令发出来，这里就只会回空白。
 */
function fakeDevice(props: Record<string, string> = {}) {
  const table: Record<string, string> = {
    'ro.product.model': 'TEST-MODEL',
    'ro.product.brand': 'TestBrand',
    'ro.product.manufacturer': 'TestBrand',
    'ro.product.device': 'test-device',
    'ro.build.version.release': '12',
    'ro.build.version.sdk': '31',
    'ro.build.display.id': 'TEST.000000.001',
    'ro.product.cpu.abi': 'arm64-v8a',
    'ro.serialno': 'abc123',
    ...props,
  }

  return (command: string): string => {
    let out = ''
    let section = ''
    for (const part of command.split('; ')) {
      const mark = /^echo @@(\w+)$/.exec(part)
      if (mark) {
        section = mark[1]
        out += `@@${section}\n`
        continue
      }
      out += run(part)
    }
    return out
  }

  function run(part: string): string {
    const getprop = /^getprop (\S+)$/.exec(part)
    if (getprop) return `${table[getprop[1]] ?? ''}\n`
    if (part === 'wm size') return 'Physical size: 1080x2340\n'
    if (part === 'df -k /data') return `${DF.join('\n')}\n`
    if (part === 'pm list packages -3 | wc -l') return '42\n'
    if (part === 'pm list packages -s | wc -l') return '187\n'
    if (part === 'pm list packages') {
      return `${PKGS.map((pkg) => `package:${pkg}`).join('\n')}\n`
    }
    return ''
  }
}

const DF = [
  'Filesystem     1K-blocks     Used Available Use% Mounted on',
  '/dev/block/dm-8 116086012 58347004  57690160  51% /data',
]

const PKGS = ['com.tencent.mm', 'com.miui.home', 'com.example.demo']

const DUMPSYS = `Packages:
  Package [com.example.demo] (abcdef12):
    codePath=/data/app/~~Xy1/com.example.demo-AbCd==/com.example.demo-1
    resourcePath=/data/app/~~Xy1/com.example.demo-AbCd==/com.example.demo-1
    versionName=2.3.4
    versionCode=234 minSdk=21 targetSdk=33
    userId=10177
    enabled=0
    dataDir=/data/user/0/com.example.demo
    firstInstallTime=2026-01-05 10:11:12
    lastUpdateTime=2026-03-06 09:08:07
`

describe('读取设备信息', () => {
  it('每条属性都通过 getprop 读取，九个字段一个不漏', async () => {
    const transport = new ScriptedTransport(fakeDevice())
    const info = await readInfo(transport, '192.0.2.29:5555')

    expect(info).toMatchObject({
      model: 'TEST-MODEL',
      brand: 'TestBrand',
      manufacturer: 'TestBrand',
      device: 'test-device',
      androidVersion: '12',
      sdk: 31,
      buildId: 'TEST.000000.001',
      abi: 'arm64-v8a',
      serialno: 'abc123',
      resolution: '1080×2340',
      appCount: { third: 42, system: 187 },
    })
    expect(info.storage?.totalBytes).toBe(116086012 * 1024)

    // 全部属性一次往返读完
    expect(transport.commands).toHaveLength(1)
    expect(transport.commands[0]).toContain('getprop ro.product.model')
    expect(transport.commands[0]).toContain('getprop ro.serialno')
  })

  it('读不到序列号时用连接标识兜底；分辨率优先取 Override size', async () => {
    const transport = new ScriptedTransport(
      fakeDevice({ 'ro.serialno': '', 'ro.build.version.sdk': '' }),
    )
    const base = transport.shell.bind(transport)
    transport.shell = async (command) => {
      const outcome = await base(command)
      return { ...outcome, stdout: outcome.stdout.replace('Physical size:', 'Override size: 1440x3200\nPhysical size:') }
    }

    const info = await readInfo(transport, '198.51.100.8:5555')

    expect(info.serialno).toBe('198.51.100.8:5555')
    expect(info.resolution).toBe('1440×3200')
    expect(info.sdk).toBeNull()
  })

  it('设备已断开时给出中文提示，而不是返回一张空表', async () => {
    const transport = new ScriptedTransport(() => ({ stdout: '', stderr: 'error: device offline', code: 1 }))

    await expect(readInfo(transport)).rejects.toThrow('设备已离线')
  })

  it('退出码不为零但有输出时放行——部分 ROM 的退出码不可靠', async () => {
    const transport = new ScriptedTransport(() => ({ stdout: '@@model\nPixel\n', stderr: '', code: 1 }))
    const info = await readInfo(transport)
    expect(info.model).toBe('Pixel')
  })

  it('什么都没输出且没有任何报错时，用调用方给的兜底话', () => {
    expect(() => ensureUsable({ stdout: '  ', stderr: '', code: 1 }, '读取失败')).toThrow('读取失败')
  })
})

describe('存储空间', () => {
  it('取 /dev 开头的那一行，KB 换算成字节', () => {
    expect(parseStorage(DF.join('\n'))).toEqual({
      totalBytes: 116086012 * 1024,
      usedBytes: 58347004 * 1024,
      freeBytes: 57690160 * 1024,
    })
  })

  it('只有三列（没有可用空间）时用总量减已用', () => {
    expect(parseStorage('/dev/block/sda1 100 30 40% /data')).toMatchObject({
      freeBytes: 70 * 1024,
    })
  })

  it('读不出数字时返回 null，不给出误导性的 0', () => {
    expect(parseStorage('df: /data: No such file or directory')).toBeNull()
    expect(parseStorage('')).toBeNull()
    expect(parseStorage('/dev/block/x 0 0 0 /data')).toBeNull()
  })
})

describe('应用列表与详情', () => {
  it('只保留 package: 开头的行并排序，第三方带 -3、系统带 -s', async () => {
    const transport = new ScriptedTransport(
      () => `package:com.z.last\npackage:com.a.first\ninfo: something else\n\n`,
    )

    const packages = await listPackages(transport, 'third')

    expect(packages).toEqual(['com.a.first', 'com.z.last'])
    expect(transport.commands).toEqual(['pm list packages -3'])

    await listPackages(transport, 'system')
    await listPackages(transport, 'all')
    expect(transport.commands.slice(1)).toEqual(['pm list packages -s', 'pm list packages'])
  })

  it('列表为空且报错时抛出，不把「断开」显示成「没有应用」', async () => {
    const transport = new ScriptedTransport(() => ({ stdout: '', stderr: 'error: no devices/emulators found', code: 1 }))
    await expect(listPackages(transport, 'third')).rejects.toThrow('设备未连接')
  })

  it('分包应用取 base.apk，即使它不在第一行', async () => {
    const split = new ScriptedTransport(
      () => 'package:/data/app/~~a/com.x-1/split_config.arm64_v8a.apk\npackage:/data/app/~~a/com.x-1/base.apk\n',
    )
    expect(await getApkPath(split, 'com.x')).toBe('/data/app/~~a/com.x-1/base.apk')

    const single = new ScriptedTransport(() => 'package:/system/priv-app/Settings/Settings.apk\n')
    expect(await getApkPath(single, 'com.android.settings')).toBe('/system/priv-app/Settings/Settings.apk')
  })

  it('从 dumpsys 输出里取出版本、路径与安装时间', async () => {
    const transport = new ScriptedTransport(() => DUMPSYS)

    expect(await readAppDetail(transport, 'com.example.demo')).toEqual({
      packageName: 'com.example.demo',
      versionName: '2.3.4',
      versionCode: '234',
      targetSdk: '33',
      minSdk: '21',
      uid: '10177',
      codePath: '/data/app/~~Xy1/com.example.demo-AbCd==/com.example.demo-1',
      dataDir: '/data/user/0/com.example.demo',
      firstInstallTime: '2026-01-05 10:11:12',
      lastUpdateTime: '2026-03-06 09:08:07',
      enabled: '0',
    })
  })

  it('包名会被拼进 shell 命令，带任何其他字符的一律拒绝，且命令不会发到设备', async () => {
    for (const evil of ['com.a;reboot', 'com.a rm -rf', 'a$(id)', 'a`id`', 'a|ls', 'a\nls', '../a', '']) {
      const transport = new ScriptedTransport()
      await expect(readAppDetail(transport, evil)).rejects.toThrow('包名不合法')
      await expect(startApp(transport, evil)).rejects.toThrow('包名不合法')
      await expect(clearAppData(transport, evil)).rejects.toThrow('包名不合法')
      await expect(uninstallPackage(transport, evil, 'normal')).rejects.toThrow('包名不合法')
      await expect(togglePackage(transport, evil, 'disable')).rejects.toThrow('包名不合法')
      expect(transport.commands).toEqual([])
    }
  })
})

describe('应用操作', () => {
  it('启动成功、没有启动入口、其他失败各有对应的提示', async () => {
    const ok = new ScriptedTransport(() => 'Events injected: 1\n## Network stats: elapsed time=123ms')
    expect((await startApp(ok, 'com.example.demo')).message).toBe('已在设备上启动')
    expect(ok.commands).toEqual(['monkey -p com.example.demo -c android.intent.category.LAUNCHER 1'])

    const none = new ScriptedTransport(() => '** No activities found to run, monkey aborted.')
    const failed = await startApp(none, 'com.example.demo')
    expect(failed.ok).toBe(false)
    expect(failed.message).toContain('没有启动入口')

    const denied = new ScriptedTransport(() => ({ stdout: '', stderr: 'Error: Permission Denial: not allowed', code: 1 }))
    expect((await startApp(denied, 'com.example.demo')).message).toContain('权限不足')
  })

  it('清除数据：认 Success 也认无输出的退出码 0，失败原因说人话', async () => {
    const success = new ScriptedTransport(() => 'Success')
    expect(await clearAppData(success, 'com.a')).toMatchObject({ ok: true, message: '已清除数据' })

    // 部分 ROM 清完什么都不打印，只靠退出码判断
    const silent = new ScriptedTransport(() => ({ stdout: '', stderr: '', code: 0 }))
    expect(await clearAppData(silent, 'com.a')).toMatchObject({ ok: true, message: '已清除数据' })

    const denied = new ScriptedTransport(() => ({ stdout: '', stderr: 'Failed', code: 1 }))
    expect((await clearAppData(denied, 'com.a')).message).toBe('Failed')

    // MIUI 把 SecurityException 写到 stderr，不能只丢给用户一段堆栈
    const protectedApp = new ScriptedTransport(() => ({
      stdout: '',
      stderr: 'java.lang.SecurityException: PID 1 does not have permission android.permission.CLEAR_APP_USER_DATA to clear data of package com.a',
      code: 255,
    }))
    expect((await clearAppData(protectedApp, 'com.a')).message).toContain('权限不足')

    const silentFailure = new ScriptedTransport(() => ({ stdout: '', stderr: '', code: 1 }))
    expect((await clearAppData(silentFailure, 'com.a')).message).toContain('退出码 1')
  })

  it('卸载三种模式发不同的命令，并给出不同的成功提示', async () => {
    const cases: Array<[Parameters<typeof uninstallPackage>[2], string, string]> = [
      ['normal', 'pm uninstall com.a', '已卸载'],
      ['user0', 'pm uninstall --user 0 com.a', '已为当前用户卸载'],
      ['disable', 'pm disable-user --user 0 com.a', '已停用'],
    ]

    for (const [mode, command, message] of cases) {
      const transport = new ScriptedTransport(() => 'Success')
      expect(await uninstallPackage(transport, 'com.a', mode)).toMatchObject({ ok: true, message })
      expect(transport.commands).toEqual([command])
    }
  })

  it('停用系统预装应用时设备回的是新状态而不是 Success', async () => {
    const transport = new ScriptedTransport(() => 'Package com.android.browser new state: disabled')
    expect(await uninstallPackage(transport, 'com.android.browser', 'disable')).toMatchObject({ ok: true })
  })

  it('启用与停用', async () => {
    const enable = new ScriptedTransport(() => 'Package com.a new state: enabled')
    expect(await togglePackage(enable, 'com.a', 'enable')).toMatchObject({ ok: true, message: '已启用' })

    const missing = new ScriptedTransport(() => 'Failed')
    expect((await togglePackage(missing, 'com.a', 'disable')).ok).toBe(false)
  })
})

describe('重启', () => {
  it('优先用「发完就走」，不等设备断开', async () => {
    const transport = new ScriptedTransport(() => new Error('connection closed'), { detached: true })
    const detached = vi.fn(transport.detached)
    transport.detached = detached

    expect(await rebootDevice(transport, 'recovery')).toEqual({ ok: true, message: '正在重启到 Recovery' })
    expect(detached).toHaveBeenCalledWith('reboot recovery')
  })

  it('电脑端没有「发完就走」：连接被掐断恰恰说明命令生效了，也算成功', async () => {
    // 抛出来的：adb 客户端、Node 的网络层、手机上的 dadb 各有各的说法
    const thrown = ['error: closed', 'read ECONNRESET', 'Connection reset by peer', 'Broken pipe', 'Unexpected end of stream']
    for (const message of thrown) {
      const transport = new ScriptedTransport(() => new Error(message))
      expect((await rebootDevice(transport, 'system')).ok, message).toBe(true)
    }

    // 没抛、但带着一句「连接已关闭」非零退出的：同样算成功
    const exited = new ScriptedTransport(() => ({ stdout: '', stderr: 'error: closed', code: 1 }))
    expect(await rebootDevice(exited, 'system')).toEqual({ ok: true, message: '正在正常重启' })
  })

  it('「连接被拒绝」是根本没连上，不能报成重启成功', async () => {
    const refused = new ScriptedTransport(() => new Error('connect ECONNREFUSED 198.51.100.9:5555'))
    await expect(rebootDevice(refused, 'system')).rejects.toThrow('ECONNREFUSED')

    const exited = new ScriptedTransport(() => ({ stdout: '', stderr: 'error: Connection refused', code: 1 }))
    expect((await rebootDevice(exited, 'system')).ok).toBe(false)
  })

  it('设备明确拒绝时如实报告失败', async () => {
    const denied = 'error: insufficient permissions for device: revoke USB debugging authorization?'
    const transport = new ScriptedTransport(() => ({ stdout: '', stderr: denied, code: 1 }))
    const result = await rebootDevice(transport, 'bootloader')

    expect(result.ok).toBe(false)
    expect(result.message).toBe(denied)
    expect(result.raw).toBe(denied)
  })

  it('三种模式对应三条命令；不认识的模式直接拒绝', async () => {
    for (const [mode, command] of [['system', 'reboot'], ['recovery', 'reboot recovery'], ['bootloader', 'reboot bootloader']] as const) {
      const transport = new ScriptedTransport(() => '')
      await rebootDevice(transport, mode)
      expect(transport.commands).toEqual([command])
    }
    const transport = new ScriptedTransport()
    await expect(rebootDevice(transport, 'edl' as never)).rejects.toThrow('不支持的重启模式')
    expect(transport.commands).toEqual([])
  })
})

describe('截图', () => {
  it('空输出说明没抓到画面', async () => {
    await expect(captureScreenshot(new ScriptedTransport(() => ''))).rejects.toThrow('没有抓到画面')
  })

  it('从 PNG 头里读出宽高', async () => {
    const transport = new ScriptedTransport(() => pngHeader(720, 1600))
    const shot = await captureScreenshot(transport)

    expect(shot.width).toBe(720)
    expect(shot.height).toBe(1600)
    expect(shot.bytes[0]).toBe(0x89)
    expect(transport.commands).toEqual(['screencap -p'])
  })
})

describe('命令输出', () => {
  it('标准输出与错误输出首尾相接，只去掉整体的头尾空白', () => {
    expect(combinedText({ stdout: ' out \n', stderr: ' err \n', code: 0 })).toBe('out \n\n err')
    expect(combinedText({ stdout: '', stderr: '', code: 1 })).toBe('')
  })
})

/** 只够 readPngSize 用的最小 PNG 头 */
function pngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  new DataView(bytes.buffer).setUint32(16, width)
  new DataView(bytes.buffer).setUint32(20, height)
  return bytes
}
