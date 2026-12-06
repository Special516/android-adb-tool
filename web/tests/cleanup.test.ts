import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanupDirectory } from '../server/cleanup'

const HOUR = 3600_000

let dir = ''

function makeFile(name: string, ageHours: number, size = 1024) {
  const fullPath = path.join(dir, name)
  writeFileSync(fullPath, Buffer.alloc(size))
  const stamp = new Date(Date.now() - ageHours * HOUR)
  utimesSync(fullPath, stamp, stamp)
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'adb-cleanup-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('截图目录清理', () => {
  it('超过保留时长的文件会被删除，新的保留', () => {
    makeFile('old.png', 72)
    makeFile('fresh.png', 1)

    const result = cleanupDirectory(dir, { ttlMs: 24 * HOUR, maxFiles: 100 })

    expect(result.removed).toBe(1)
    expect(result.kept).toBe(1)
    expect(readdirSync(dir)).toEqual(['fresh.png'])
  })

  it('数量超过上限时，从最旧的开始删', () => {
    makeFile('a.png', 5)
    makeFile('b.png', 4)
    makeFile('c.png', 3)
    makeFile('d.png', 2)
    makeFile('e.png', 1)

    const result = cleanupDirectory(dir, { ttlMs: 24 * HOUR, maxFiles: 2 })

    expect(result.removed).toBe(3)
    expect(readdirSync(dir).sort()).toEqual(['d.png', 'e.png'])
  })

  it('只清理指定后缀，不碰其他文件', () => {
    makeFile('shot.png', 48)
    makeFile('keep.txt', 48)

    cleanupDirectory(dir, { ttlMs: 24 * HOUR, maxFiles: 100, extension: '.png' })

    expect(readdirSync(dir)).toEqual(['keep.txt'])
  })

  it('释放的字节数与删除文件大小一致', () => {
    makeFile('big.png', 48, 4096)
    makeFile('small.png', 1, 1024)

    const result = cleanupDirectory(dir, { ttlMs: 24 * HOUR, maxFiles: 100 })

    expect(result.removed).toBe(1)
    expect(result.freedBytes).toBe(4096)
  })

  it('目录不存在时安静返回，不抛错', () => {
    const result = cleanupDirectory(path.join(dir, 'not-here'), { ttlMs: HOUR, maxFiles: 10 })
    expect(result).toEqual({ removed: 0, freedBytes: 0, kept: 0 })
  })

  it('没有需要清理的文件时什么都不做', () => {
    makeFile('a.png', 1)
    makeFile('b.png', 2)

    const result = cleanupDirectory(dir, { ttlMs: 24 * HOUR, maxFiles: 10 })

    expect(result).toEqual({ removed: 0, freedBytes: 0, kept: 2 })
    expect(readdirSync(dir).length).toBe(2)
  })
})
