import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => ({ default: { spawn }, spawn }))

import { connect, pair, reauthorize } from '../server/adb'

/** 够 run() 用的假子进程：带 stdout/stderr 的 setEncoding，下一轮事件循环就退出 */
function fakeChild(code: number, stderr = '', stdoutText = ''): EventEmitter {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter & { setEncoding: () => void }
    stderr: EventEmitter & { setEncoding: () => void }
    kill: () => void
  }
  const stdout = new EventEmitter() as EventEmitter & { setEncoding: () => void }
  const error = new EventEmitter() as EventEmitter & { setEncoding: () => void }
  stdout.setEncoding = () => {}
  error.setEncoding = () => {}
  child.stdout = stdout
  child.stderr = error
  child.kill = () => {}
  setImmediate(() => {
    if (stdoutText) stdout.emit('data', stdoutText)
    if (stderr) error.emit('data', stderr)
    child.emit('close', code)
  })
  return child
}

describe('重新拉起 USB 授权', () => {
  beforeEach(() => {
    spawn.mockReset()
  })

  it('走 adb reconnect offline，重置 unauthorized 设备重新握手', async () => {
    spawn.mockImplementation(() => fakeChild(0))

    const result = await reauthorize('some-serial')

    expect(spawn).toHaveBeenCalledWith(expect.any(String), ['reconnect', 'offline'], { env: process.env })
    expect(result.ok).toBe(true)
    expect(result.message).toContain('允许 USB 调试')
  })

  it('命令失败时如实报告，不假装弹了授权框', async () => {
    spawn.mockImplementation(() => fakeChild(1, 'daemon not running'))

    const result = await reauthorize('some-serial')

    expect(result.ok).toBe(false)
    expect(result.message).toContain('daemon not running')
  })

  it('无线设备只重置自己，断开后立即重连触发授权框', async () => {
    spawn.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === 'connect') return fakeChild(0, '', 'failed to authenticate to 192.0.2.40:5555')
      return fakeChild(0)
    })

    const result = await reauthorize('192.0.2.40:5555')

    expect(spawn).toHaveBeenCalledWith(expect.any(String), ['disconnect', '192.0.2.40:5555'], { env: process.env })
    expect(spawn).toHaveBeenCalledWith(expect.any(String), ['connect', '192.0.2.40:5555'], { env: process.env })
    expect(result.ok).toBe(true)
    expect(result.authPending).toBe(true)
    expect(result.message).toContain('配对码')
  })
})

describe('无线调试配对码', () => {
  beforeEach(() => {
    spawn.mockReset()
  })

  it('调用 adb pair 并带上设备显示的配对码', async () => {
    spawn.mockImplementation(() => fakeChild(0, '', 'Successfully paired to 192.0.2.40:37685'))

    const result = await pair('192.0.2.40', 37685, '123456')

    expect(spawn).toHaveBeenCalledWith(expect.any(String), ['pair', '192.0.2.40:37685', '123456'], { env: process.env })
    expect(result.ok).toBe(true)
    expect(result.message).toContain('配对成功')
  })
})

describe('adb connect 的授权状态', () => {
  beforeEach(() => {
    spawn.mockReset()
  })

  it('already connected 但设备未授权时不能算连接成功', async () => {
    spawn.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === 'connect') return fakeChild(0, '', 'already connected to 192.0.2.30:5555\n')
      if (args[0] === 'devices') return fakeChild(0, '', 'List of devices attached\n192.0.2.30:5555\tunauthorized transport_id:1\n')
      return fakeChild(0)
    })

    const result = await connect('192.0.2.30', 5555, 0)

    expect(result.ok).toBe(false)
    expect(result.authPending).toBe(true)
    expect(result.message).toContain('尚未授权')
  })

  it('failed to authenticate 表示授权框刚弹出，不能当成用户已拒绝', async () => {
    spawn.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === 'connect') return fakeChild(1, 'failed to authenticate to 192.0.2.31:5555')
      return fakeChild(0)
    })

    const result = await connect('192.0.2.31', 5555, 0)

    expect(result.ok).toBe(false)
    expect(result.authPending).toBe(true)
    expect(result.message).toContain('尚未授权')
    expect(result.message).not.toContain('拒绝')
  })

  it('No route to host 时先只断开这一台再重试，不重启 adb server', async () => {
    let connectAttempt = 0
    spawn.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === 'connect') {
        connectAttempt += 1
        if (connectAttempt === 1) return fakeChild(0, "failed to connect to '192.168.5.21:5555': No route to host")
        return fakeChild(0, '', 'connected to 192.168.5.21:5555\n')
      }
      if (args[0] === 'devices') return fakeChild(0, '', 'List of devices attached\n192.168.5.21:5555\tdevice product:test model:Test transport_id:1\n')
      return fakeChild(0)
    })

    const result = await connect('192.168.5.21', 5555, 0)

    expect(result.ok).toBe(true)
    expect(connectAttempt).toBe(2)
    expect(spawn).toHaveBeenCalledWith(expect.any(String), ['disconnect', '192.168.5.21:5555'], { env: process.env })
    expect(spawn).not.toHaveBeenCalledWith(expect.any(String), ['kill-server'], { env: process.env })
  })

  it('断开重试仍 No route、且没有其他设备时才重启 adb server', async () => {
    let connectAttempt = 0
    spawn.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === 'connect') {
        connectAttempt += 1
        if (connectAttempt <= 2) return fakeChild(0, "failed to connect to '192.168.5.21:5555': No route to host")
        return fakeChild(0, '', 'connected to 192.168.5.21:5555\n')
      }
      if (args[0] === 'devices') {
        const online = connectAttempt >= 3 ? '192.168.5.21:5555\tdevice product:test model:Test transport_id:1\n' : ''
        return fakeChild(0, '', `List of devices attached\n${online}`)
      }
      return fakeChild(0)
    })

    const result = await connect('192.168.5.21', 5555, 0)

    expect(result.ok).toBe(true)
    expect(connectAttempt).toBe(3)
    expect(spawn).toHaveBeenCalledWith(expect.any(String), ['kill-server'], { env: process.env })
  })

  it('还有其他设备在线时绝不重启 adb server，免得把它们一起断开', async () => {
    spawn.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === 'connect') return fakeChild(0, "failed to connect to '192.168.5.21:5555': No route to host")
      if (args[0] === 'devices') return fakeChild(0, '', 'List of devices attached\nusb-serial\tdevice usb:1 transport_id:1\n')
      return fakeChild(0)
    })

    const result = await connect('192.168.5.21', 5555, 0)

    expect(result.ok).toBe(false)
    expect(spawn).not.toHaveBeenCalledWith(expect.any(String), ['kill-server'], { env: process.env })
  })

  it('Connection refused 说明端口没开，不重试也不重启 adb server', async () => {
    spawn.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === 'connect') return fakeChild(1, "failed to connect to '192.168.5.21:5555': Connection refused")
      return fakeChild(0)
    })

    const result = await connect('192.168.5.21', 5555, 0)

    expect(result.ok).toBe(false)
    expect(spawn.mock.calls.filter(([, args]) => args[0] === 'connect')).toHaveLength(1)
    expect(spawn).not.toHaveBeenCalledWith(expect.any(String), ['kill-server'], { env: process.env })
  })

  it('mDNS 自动连上的无线设备也只重置自己，不走 USB 的 reconnect offline', async () => {
    const serial = 'adb-a3a760d6-AbCdEf._adb-tls-connect._tcp'
    spawn.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === 'connect') return fakeChild(0, '', `failed to authenticate to ${serial}`)
      return fakeChild(0)
    })

    const result = await reauthorize(serial)

    expect(spawn).toHaveBeenCalledWith(expect.any(String), ['disconnect', serial], { env: process.env })
    expect(spawn).not.toHaveBeenCalledWith(expect.any(String), ['reconnect', 'offline'], { env: process.env })
    expect(result.authPending).toBe(true)
  })

  it('设备确实在线时才算连接成功', async () => {
    spawn.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === 'connect') return fakeChild(0, '', 'already connected to 192.0.2.30:5555\n')
      if (args[0] === 'devices') return fakeChild(0, '', 'List of devices attached\n192.0.2.30:5555\tdevice product:test model:Test transport_id:1\n')
      return fakeChild(0)
    })

    const result = await connect('192.0.2.30', 5555, 0)

    expect(result.ok).toBe(true)
    expect(result.message).toContain('已连接到')
  })
})
