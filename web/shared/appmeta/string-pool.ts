/**
 * Android 二进制资源里的字符串池（ResStringPool）。
 *
 * 只按需解码、解过即缓存：一个 resources.arsc 里动辄几万条字符串，
 * 而解析一个应用名只会用到其中两三条。原实现一次性全量解码，在手机的 WebView 上是笔不小的开销。
 *
 * 用 Uint8Array 而不是 Buffer：这段代码同时跑在 Node 和 Android WebView 里。
 */

const utf8Decoder = new TextDecoder('utf-8')
const utf16Decoder = new TextDecoder('utf-16le')

export function u16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8)
}

export function u32(bytes: Uint8Array, offset: number): number {
  // 不用 << 24：那一移会把最高位当成符号位，得到负数
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16)) + bytes[offset + 3] * 0x1000000
}

const EMPTY: LazyStringPool = { length: 0, get: () => '' }

export interface LazyStringPool {
  readonly length: number
  get(index: number): string
}

export function readStringPool(bytes: Uint8Array, offset: number): LazyStringPool {
  // 池头固定 28 字节，都不够长就当空池，交给上层决定怎么处理
  if (offset < 0 || offset + 28 > bytes.length) return EMPTY

  const headerSize = u16(bytes, offset + 2)
  const stringCount = u32(bytes, offset + 8)
  const flags = u32(bytes, offset + 16)
  const stringsStart = u32(bytes, offset + 20)
  const offsets = offset + headerSize
  const dataStart = offset + stringsStart
  const utf8 = (flags & 0x100) !== 0
  const cache = new Map<number, string>()

  function decode(index: number): string {
    // 下面的偏移量都来自文件内容，网络抖动导致半截文件时可能是任意值，每一处读取前都要卡边界
    const slot = offsets + index * 4
    if (index < 0 || slot + 4 > bytes.length) return ''
    let cursor = dataStart + u32(bytes, slot)
    if (cursor >= bytes.length) return ''

    if (utf8) {
      // UTF-8 字符串有两个长度：先是字符数，再是字节数。字符数只用来跳过
      const charLength = bytes[cursor]
      cursor += 1
      if (charLength & 0x80) cursor += 1

      let byteLength = bytes[cursor]
      cursor += 1
      if (byteLength & 0x80) {
        byteLength = ((byteLength & 0x7f) << 8) | bytes[cursor]
        cursor += 1
      }
      return utf8Decoder.decode(bytes.subarray(cursor, Math.min(cursor + byteLength, bytes.length)))
    }

    let charLength = u16(bytes, cursor)
    cursor += 2
    if (charLength & 0x8000) {
      charLength = ((charLength & 0x7fff) << 16) | u16(bytes, cursor)
      cursor += 2
    }
    return utf16Decoder.decode(bytes.subarray(cursor, Math.min(cursor + charLength * 2, bytes.length)))
  }

  return {
    length: stringCount,
    get(index: number): string {
      const hit = cache.get(index)
      if (hit !== undefined) return hit
      const value = decode(index)
      cache.set(index, value)
      return value
    },
  }
}
