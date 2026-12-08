import { unzipSync } from 'fflate'

/**
 * APK 本质上就是 ZIP。电视等精简系统常没有 unzip 命令，
 * 这时把整包拉回来在本地解：只解需要的几个条目，不把整个包展开到内存里。
 */

function u16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8)
}

function u32(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
}

/** 读 ZIP 中央目录，拿到全部条目名（不解压任何数据） */
export function zipEntryNames(bytes: Uint8Array): string[] {
  const min = Math.max(0, bytes.length - 22 - 0xffff)
  let eocd = -1
  for (let i = bytes.length - 22; i >= min; i -= 1) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('不是有效的安装包')

  const count = u16(bytes, eocd + 10)
  let offset = u32(bytes, eocd + 16)
  const names: string[] = []
  const decoder = new TextDecoder()

  for (let i = 0; i < count; i += 1) {
    if (offset + 46 > bytes.length || u32(bytes, offset) !== 0x02014b50) break
    const nameLength = u16(bytes, offset + 28)
    const extraLength = u16(bytes, offset + 30)
    const commentLength = u16(bytes, offset + 32)
    const start = offset + 46
    names.push(decoder.decode(bytes.subarray(start, start + nameLength)))
    offset = start + nameLength + extraLength + commentLength
  }
  return names
}

/** 从 ZIP 里只解出一个条目 */
export function readZipEntry(bytes: Uint8Array, name: string): Uint8Array {
  const files = unzipSync(bytes, { filter: (file) => file.name === name })
  const data = files[name]
  if (!data) throw new Error(`安装包里读不到 ${name}`)
  return data
}
