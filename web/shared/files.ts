import { humanize } from './errors'
import { combinedText, ensureUsable } from './shell'
import { shellQuote, type AdbTransport } from './transport'
import type { FileEntry, OpResult } from './types'

/**
 * 文件管理用的 shell 命令。
 *
 * 路径全部走 shellQuote，且只允许绝对路径、不接受 .. 和控制字符；
 * 这样用户输入的目录名再怪，也不会变成第二条命令。
 */

const CONTROL = /[\x00-\x1f\x7f]/

export function normalizeDevicePath(input: string): string {
  const raw = String(input ?? '').trim()
  if (!raw.startsWith('/')) throw new Error('路径必须是绝对路径')
  if (CONTROL.test(raw)) throw new Error('路径含有非法字符')

  const parts = raw.split('/').filter(Boolean)
  if (parts.indexOf('..') >= 0) throw new Error('路径不能包含 ..')
  return parts.length ? `/${parts.join('/')}` : '/'
}

export function assertFileName(input: string): string {
  const name = String(input ?? '').trim()
  if (!name || name === '.' || name === '..') throw new Error('名称不合法')
  if (CONTROL.test(name) || name.indexOf('/') >= 0) throw new Error('名称不能包含斜杠或控制字符')
  return name
}

export function parentPath(input: string): string {
  const path = normalizeDevicePath(input)
  const index = path.lastIndexOf('/')
  return index <= 0 ? '/' : path.slice(0, index)
}

export function childPath(dir: string, name: string): string {
  const base = normalizeDevicePath(dir)
  const safeName = assertFileName(name)
  return base === '/' ? `/${safeName}` : `${base}/${safeName}`
}

/**
 * 解析 `ls -la` 的输出。
 * Android 的 toybox 时间列可能是 `2026-12-06 16:20`，也可能是 `Dec 6 16:20`，
 * 所以按 token 数区分；文件名本身允许带空格，剩下的 token 全部拼回去。
 */
export function parseFileList(text: string, dir: string): FileEntry[] {
  const entries: FileEntry[] = []
  const base = normalizeDevicePath(dir)
  const linePattern = /^([dlbcps-][rwxstST-]{9})\s+(\d+)\s+(\S+)\s+(\S+)\s+(\d+)\s+(.+)$/

  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || /^total\s+\d+/i.test(line)) continue

    const match = linePattern.exec(line)
    if (!match) continue

    const [, mode, , owner, group, sizeText, remainder] = match
    const tokens = remainder.trim().split(/\s+/)
    const numericDate = /^\d{4}-\d{2}-\d{2}$/.test(tokens[0] ?? '')
    const nameStart = numericDate ? 2 : 3
    const modified = tokens.slice(0, nameStart).join(' ')
    // 符号链接会输出 `link -> target`，列表里只显示链接自己的名字
    const name = tokens.slice(nameStart).join(' ').replace(/\s+->\s+.*$/, '')
    // /sdcard 这类路径本身是符号链接时，ls 会回一行「/sdcard -> …」，
    // 名字里带斜杠不是文件，别拿它去拼子路径
    if (!name || name === '.' || name === '..' || name.indexOf('/') >= 0) continue

    const marker = mode[0]
    const type: FileEntry['type'] =
      marker === 'd' ? 'dir' : marker === 'l' ? 'link' : marker === '-' ? 'file' : 'other'

    entries.push({
      name,
      path: childPath(base, name),
      type,
      permissions: mode,
      size: Number(sizeText) || 0,
      modified,
      owner,
      group,
    })
  }

  return entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : b.type === 'dir' ? 1 : 0
    return a.name.localeCompare(b.name)
  })
}

export function listFilesCommand(path: string): string {
  const dir = normalizeDevicePath(path)
  // 尾斜杠让 toybox 跟着符号链接列目录本身，而不是只回链接那一行
  return `ls -la ${shellQuote(dir === '/' ? dir : `${dir}/`)}`
}

export async function listFiles(transport: AdbTransport, path: string): Promise<FileEntry[]> {
  const dir = normalizeDevicePath(path)
  const outcome = await transport.shell(listFilesCommand(dir))
  const text = combinedText(outcome)

  if (/No such file or directory|cannot access|not a directory/i.test(text)) {
    throw new Error(`目录不存在或不是文件夹：${dir}`)
  }
  if (/Permission denied|Operation not permitted/i.test(text)) {
    throw new Error(`没有权限读取这个目录：${dir}`)
  }
  ensureUsable(outcome, `读取目录失败：${dir}`)
  return parseFileList(outcome.stdout, dir)
}

/** mv / rm / mkdir 成功时通常什么也不打印，按退出码加错误关键字判断 */
function mutationResult(outcome: { stdout: string; stderr: string; code: number }, okMessage: string, failMessage: string): OpResult {
  const text = combinedText(outcome)
  const bad = /permission denied|operation not permitted|no such file|not a directory|file exists|read-only|failed|error|cannot|invalid/i.test(text)
  const ok = outcome.code === 0 && !bad
  const message = ok ? okMessage : humanize(text) === '操作失败，且没有返回任何信息' ? failMessage : humanize(text)
  return { ok, message, raw: text }
}

export function renameCommand(path: string, newName: string): string {
  const source = normalizeDevicePath(path)
  const target = childPath(parentPath(source), newName)
  return `mv ${shellQuote(source)} ${shellQuote(target)}`
}

export async function renameFile(transport: AdbTransport, path: string, newName: string): Promise<OpResult> {
  return mutationResult(await transport.shell(renameCommand(path, newName)), `已重命名为 ${newName}`, '重命名失败')
}

export function deleteFileCommand(path: string, recursive: boolean): string {
  return `${recursive ? 'rm -r' : 'rm -f'} ${shellQuote(normalizeDevicePath(path))}`
}

export async function deleteFile(transport: AdbTransport, path: string, recursive: boolean): Promise<OpResult> {
  return mutationResult(await transport.shell(deleteFileCommand(path, recursive)), '已删除', '删除失败')
}

export function mkdirCommand(dir: string, name: string): string {
  return `mkdir -p ${shellQuote(childPath(dir, name))}`
}

export async function createDirectory(transport: AdbTransport, dir: string, name: string): Promise<OpResult> {
  return mutationResult(await transport.shell(mkdirCommand(dir, name)), '已新建文件夹', '新建文件夹失败')
}
