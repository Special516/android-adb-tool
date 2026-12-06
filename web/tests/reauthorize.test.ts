import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => ({ default: { spawn }, spawn }))

import { reauthorize } from '../server/adb'

/** 够 run() 用的假子进程：带 stdout/stderr 的 setEncoding，下一轮事件循环就退出 */
function fakeChild(code: number, stderr = ''): EventEmitter {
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
})
