import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => ({ default: { spawn }, spawn }))

import { downloadName, pushFile } from '../server/adb'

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

describe('文件名安全', () => {
  it('只取最后一段，不能靠文件名跑出 Download 目录', () => {
    expect(downloadName('../../etc/passwd')).toBe('passwd')
    expect(downloadName('a/b/../c.txt')).toBe('c.txt')
    expect(downloadName('../../etc/passwd')).not.toContain('/')
    expect(downloadName('')).toBe('file')
  })
})

describe('发送文件到手机', () => {
  beforeEach(() => {
    spawn.mockReset()
  })

  it('推到 /sdcard/Download 下', async () => {
    spawn.mockImplementation(() => fakeChild(0))

    const result = await pushFile('SERIAL', '/tmp/a.txt', 'a.txt')

    expect(spawn).toHaveBeenCalledWith(
      expect.any(String),
      ['-s', 'SERIAL', 'push', '/tmp/a.txt', '/sdcard/Download/a.txt'],
      { env: process.env },
    )
    expect(result.ok).toBe(true)
    expect(result.message).toContain('/sdcard/Download/a.txt')
  })

  it('推送失败时如实报告', async () => {
    spawn.mockImplementation(() => fakeChild(1, 'failed to copy'))

    const result = await pushFile('SERIAL', '/tmp/a.txt', 'a.txt')

    expect(result.ok).toBe(false)
    expect(result.message).toContain('failed to copy')
  })
})
