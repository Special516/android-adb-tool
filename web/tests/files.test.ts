import { describe, expect, it } from 'vitest'
import {
  assertFileName,
  createDirectory,
  deleteFile,
  deleteFileCommand,
  listFiles,
  listFilesCommand,
  mkdirCommand,
  normalizeDevicePath,
  parseFileList,
  renameCommand,
  renameFile,
} from '../shared/files'
import type { AdbTransport, ShellOutcome } from '../shared/transport'

function transport(handler: (command: string) => ShellOutcome | Promise<ShellOutcome>): AdbTransport {
  return {
    shell: async (command) => handler(command),
    binary: async () => new Uint8Array(),
  }
}

describe('文件操作命令', () => {
  it('只接受绝对路径，且拒绝 .. 和控制字符', () => {
    expect(normalizeDevicePath('//sdcard//Download/')).toBe('/sdcard/Download')
    expect(normalizeDevicePath('/')).toBe('/')
    expect(() => normalizeDevicePath('sdcard/Download')).toThrow('绝对路径')
    expect(() => normalizeDevicePath('/sdcard/../data')).toThrow('..')
    expect(() => normalizeDevicePath('/sdcard\nrm -rf /')).toThrow('非法字符')
  })

  it('新名称不能带斜杠，也不能是 . 或 ..', () => {
    expect(assertFileName('my file.txt')).toBe('my file.txt')
    expect(() => assertFileName('')).toThrow('名称不合法')
    expect(() => assertFileName('..')).toThrow('名称不合法')
    expect(() => assertFileName('a/b')).toThrow('斜杠')
  })

  it('路径和文件名都用单引号包起来，引号本身也会转义', () => {
    expect(listFilesCommand('/sdcard/Download/A B')).toBe("ls -la '/sdcard/Download/A B/'")
    expect(renameCommand('/sdcard/Download/a b.txt', "x'y.txt")).toBe(
      "mv '/sdcard/Download/a b.txt' '/sdcard/Download/x'\\''y.txt'",
    )
    expect(deleteFileCommand('/sdcard/Download/a b.txt', true)).toBe("rm -r '/sdcard/Download/a b.txt'")
    expect(mkdirCommand('/sdcard/Download', '新 目录')).toBe("mkdir -p '/sdcard/Download/新 目录'")
  })
})

describe('解析 ls -la', () => {
  it('两种时间格式都能读，目录排前面，符号链接只取链接名', () => {
    const output = [
      'total 12',
      'drwxr-xr-x 3 shell shell 4096 2026-12-06 16:20 .',
      'drwxr-xr-x 2 shell shell 4096 2026-12-06 16:20 Folder A',
      '-rw-r--r-- 1 shell shell 1234 2026-12-06 16:20 note.txt',
      'lrwxrwxrwx 1 shell shell 12 Dec 6 16:20 link -> note.txt',
    ].join('\n')

    const entries = parseFileList(output, '/sdcard/Download')

    expect(entries.map((entry) => entry.name)).toEqual(['Folder A', 'note.txt', 'link'])
    expect(entries[0]).toMatchObject({ type: 'dir', path: '/sdcard/Download/Folder A', size: 4096 })
    expect(entries[1]).toMatchObject({ type: 'file', size: 1234, permissions: '-rw-r--r--' })
    expect(entries[2]).toMatchObject({ type: 'link', modified: 'Dec 6 16:20' })
  })

  it('列根目录自身是符号链接时跳过它，不用 /sdcard 去拼文件名', () => {
    const output = 'lrw-r--r-- 1 root root 21 2009-01-01 08:00 /sdcard -> /storage/self/primary'
    expect(parseFileList(output, '/sdcard')).toEqual([])
  })
})

describe('文件读写操作', () => {
  it('列出目录时把权限错误翻译成人话', async () => {
    const client = transport(() => ({ stdout: '', stderr: 'ls: Permission denied', code: 1 }))
    await expect(listFiles(client, '/data/data')).rejects.toThrow('没有权限读取')
  })

  it('mv / rm / mkdir 静默成功时按退出码判定，失败时给出原文', async () => {
    const ok = transport(() => ({ stdout: '', stderr: '', code: 0 }))
    expect((await renameFile(ok, '/sdcard/a.txt', 'b.txt')).ok).toBe(true)
    expect((await deleteFile(ok, '/sdcard/a.txt', false)).ok).toBe(true)
    expect((await createDirectory(ok, '/sdcard', 'new')).ok).toBe(true)

    const failed = transport(() => ({ stdout: '', stderr: 'rm: failed to remove', code: 1 }))
    const result = await deleteFile(failed, '/sdcard/a.txt', false)
    expect(result.ok).toBe(false)
    expect(result.message).toContain('failed to remove')
  })
})
