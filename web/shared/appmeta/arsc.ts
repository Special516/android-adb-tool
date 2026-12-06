import { readStringPool, u16, u32 } from './string-pool'

/**
 * ARSC（resources.arsc）解析器。
 * 只做一件事：把一个资源 ID（如 0x7f0f0001）解析成字符串值。
 * 用来把 AndroidManifest 里的 @string/app_name 变成真正的中文应用名。
 */

const TABLE_TYPE = 0x0002
const TABLE_PACKAGE = 0x0200
const TABLE_TYPE_TYPE = 0x0201

const VALUE_TYPE_STRING = 0x03
const VALUE_TYPE_REFERENCE = 0x01

interface TypeChunk {
  chunkStart: number
  headerSize: number
  flags: number
  entryCount: number
  entriesStart: number
  score: number
}

interface PackageChunk {
  id: number
  chunks: Map<number, TypeChunk[]>
}

export interface Locale {
  language: string
  country: string
}

function readLocale(bytes: Uint8Array, configStart: number): Locale {
  const language = String.fromCharCode(bytes[configStart + 8] ?? 0, bytes[configStart + 9] ?? 0)
    .replace(/\0/g, '')
    .trim()
  const country = String.fromCharCode(bytes[configStart + 10] ?? 0, bytes[configStart + 11] ?? 0)
    .replace(/\0/g, '')
    .trim()
  return { language, country }
}

/**
 * 一个配置块（语言 + 地区）的优先级。分数越高越优先。
 *
 * 分数 3 和 2 的先后是这里最容易写错的地方：
 * 「同语言、不同地区」必须排在默认资源后面。Android 自己就是这么匹配的。
 * 写反了的话，「讯飞输入法小米版」会显示成繁体「訊飛輸入法小米版」——
 * 它根本没有简体资源，简体就写在默认值里。
 */
export function scoreLocale(locale: Locale, target?: Locale): number {
  const lang = locale.language.toLowerCase()
  const region = locale.country.toLowerCase()

  // 与目标设备语言完全一致，最高优先
  if (target?.language && lang === target.language.toLowerCase() && region === target.country.toLowerCase()) {
    return 6
  }

  // 简体中文优先于其他中文变体（本工具面向简体用户）
  if (lang === 'zh' && region === 'cn') return 5

  // 仅语言的中文资源（如 values-zh）
  if (lang === 'zh' && !region) return 4

  // 默认资源
  if (!lang) return 3

  // 其他中文地区（zh-TW / zh-HK）
  if (lang === 'zh') return 2

  return 1
}

function collectPackages(bytes: Uint8Array, globalStringsStart: number, target?: Locale): PackageChunk[] {
  const packages: PackageChunk[] = []
  let offset = globalStringsStart

  while (offset + 8 <= bytes.length) {
    const type = u16(bytes, offset)
    const headerSize = u16(bytes, offset + 2)
    const size = u32(bytes, offset + 4)
    if (size <= 0 || offset + size > bytes.length) break

    if (type === TABLE_PACKAGE) {
      if (offset + 8 + 4 > bytes.length) break
      const id = u32(bytes, offset + 8)
      const chunks = new Map<number, TypeChunk[]>()

      let inner = offset + headerSize
      const packageEnd = offset + size
      while (inner + 20 <= packageEnd) {
        const innerType = u16(bytes, inner)
        const innerSize = u32(bytes, inner + 4)
        if (innerSize <= 0 || inner + innerSize > packageEnd) break

        if (innerType === TABLE_TYPE_TYPE) {
          const typeId = bytes[inner + 8]
          const chunk: TypeChunk = {
            chunkStart: inner,
            headerSize: u16(bytes, inner + 2),
            flags: bytes[inner + 9],
            entryCount: u32(bytes, inner + 12),
            entriesStart: u32(bytes, inner + 16),
            score: scoreLocale(readLocale(bytes, inner + 20), target),
          }
          const list = chunks.get(typeId) ?? []
          list.push(chunk)
          chunks.set(typeId, list)
        }
        inner += innerSize
      }

      packages.push({ id, chunks })
    }

    offset += size
  }

  return packages
}

function findEntryOffset(bytes: Uint8Array, chunk: TypeChunk, entryId: number): number {
  const offsetsStart = chunk.chunkStart + chunk.headerSize
  const NO_ENTRY = -1

  if (chunk.flags & 0x01) {
    // 稀疏表：每项 4 字节（idx u16 + offset/4 u16）
    for (let index = 0; index < chunk.entryCount; index += 1) {
      if (offsetsStart + index * 4 + 4 > bytes.length) return NO_ENTRY
      const entryIndex = u16(bytes, offsetsStart + index * 4)
      if (entryIndex === entryId) return u16(bytes, offsetsStart + index * 4 + 2) * 4
      if (entryIndex > entryId) return NO_ENTRY
    }
    return NO_ENTRY
  }

  if (entryId >= chunk.entryCount) return NO_ENTRY

  if (chunk.flags & 0x02) {
    // 16 位偏移
    if (offsetsStart + entryId * 2 + 2 > bytes.length) return NO_ENTRY
    const value = u16(bytes, offsetsStart + entryId * 2)
    return value === 0xffff ? NO_ENTRY : value * 4
  }

  if (offsetsStart + entryId * 4 + 4 > bytes.length) return NO_ENTRY
  const value = u32(bytes, offsetsStart + entryId * 4)
  return value === 0xffffffff ? NO_ENTRY : value
}

interface Table {
  globalStrings: { get(index: number): string }
  packages: PackageChunk[]
}

function readTable(bytes: Uint8Array, target?: Locale): Table {
  if (bytes.length < 12 || u16(bytes, 0) !== TABLE_TYPE) {
    throw new Error('不是有效的 resources.arsc')
  }

  const headerSize = u16(bytes, 2)
  return {
    globalStrings: readStringPool(bytes, headerSize),
    packages: collectPackages(bytes, headerSize + u32(bytes, headerSize + 4), target),
  }
}

/** 把资源 ID 拆成 包 / 类型 / 条目 三段 */
function splitResourceId(resourceId: number) {
  return {
    packageId: (resourceId >>> 24) & 0xff,
    typeId: (resourceId >>> 16) & 0xff,
    entryId: resourceId & 0xffff,
  }
}

export function createArscResolver(
  bytes: Uint8Array,
  target?: Locale,
): (resourceId: number) => string | null {
  const { globalStrings, packages } = readTable(bytes, target)

  function resolve(resourceId: number, depth = 0): string | null {
    if (depth > 4) return null

    const { packageId, typeId, entryId } = splitResourceId(resourceId)

    const pkg = packages.find((item) => item.id === packageId)
    if (!pkg) return null

    const candidates = pkg.chunks.get(typeId)
    if (!candidates?.length) return null

    // 按配置优先级逐个尝试：中文 > 默认 > 其他。
    // 不能只取第一个——某个语言配置块里可能根本没有这个条目。
    const ordered = [...candidates].sort((a, b) => b.score - a.score)

    for (const chunk of ordered) {
      const entryOffset = findEntryOffset(bytes, chunk, entryId)
      if (entryOffset < 0) continue

      const entryStart = chunk.chunkStart + chunk.entriesStart + entryOffset
      if (entryStart + 8 > bytes.length) continue

      const entrySize = u16(bytes, entryStart)
      const entryFlags = u16(bytes, entryStart + 2)
      if (entryFlags & 0x0001) continue // 复杂条目（bag/map），不是字符串

      const valueStart = entryStart + entrySize
      if (valueStart + 8 > bytes.length) continue

      const dataType = bytes[valueStart + 3]
      const data = u32(bytes, valueStart + 4)

      if (dataType === VALUE_TYPE_STRING) {
        const value = globalStrings.get(data)
        if (value) return value
        continue
      }
      if (dataType === VALUE_TYPE_REFERENCE) {
        const value = resolve(data >>> 0, depth + 1)
        if (value) return value
      }
    }

    return null
  }

  return resolve
}

export interface ResourceVariant extends Locale {
  score: number
  dataType: number
  value: string | null
}

/** 调试用：列出某个资源在所有配置块里的取值，一眼看出是「应用只提供了繁体」还是「我们选错了」 */
export function inspectResource(bytes: Uint8Array, resourceId: number): ResourceVariant[] {
  const { globalStrings, packages } = readTable(bytes)
  const { packageId, typeId, entryId } = splitResourceId(resourceId)

  const pkg = packages.find((item) => item.id === packageId)
  const candidates = pkg?.chunks.get(typeId) ?? []
  const rows: ResourceVariant[] = []

  for (const chunk of candidates) {
    const offset = findEntryOffset(bytes, chunk, entryId)
    if (offset < 0) continue

    const entryStart = chunk.chunkStart + chunk.entriesStart + offset
    if (entryStart + 8 > bytes.length) continue
    const valueStart = entryStart + u16(bytes, entryStart)
    if (valueStart + 8 > bytes.length) continue

    const dataType = bytes[valueStart + 3]
    const data = u32(bytes, valueStart + 4)

    rows.push({
      ...readLocale(bytes, chunk.chunkStart + 20),
      score: chunk.score,
      dataType,
      value: dataType === VALUE_TYPE_STRING ? globalStrings.get(data) : null,
    })
  }

  return rows
}
