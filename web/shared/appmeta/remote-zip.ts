import { inflateSync } from 'fflate'
import { shellQuote, type AdbTransport } from '../transport'

/**
 * 从设备上的 APK 里定点取文件，不把整包拉回来。
 *
 * 电视等精简系统没有 unzip，但 toybox 的 tail/head 支持按字节截取。
 * ZIP 的目录在文件尾部，先读目录，再只取清单、资源表、图标那几个条目的字节，
 * 一个 30 MB 的包通常只要几百 KB。目录只读一次，整页应用共用。
 */

interface ZipEntry {
  method: number
  packedSize: number
  size: number
  localOffset: number
}

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50

function u16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8)
}

function u32(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
}

export class RemoteZip {
  private entries: Map<string, ZipEntry> | null = null

  constructor(
    private readonly transport: AdbTransport,
    private readonly apkPath: string,
  ) {}

  private rangeCommand(offset: number, length: number): string {
    return `tail -c +${offset + 1} ${shellQuote(this.apkPath)} | head -c ${length}`
  }

  private async loadEntries(): Promise<Map<string, ZipEntry>> {
    if (this.entries) return this.entries

    // ZIP 注释最多 65535 字节，加上 EOCD 固定 22 字节
    const tail = await this.transport.binary(`tail -c 65558 ${shellQuote(this.apkPath)}`)
    let eocd = -1
    for (let index = tail.length - 22; index >= 0; index -= 1) {
      if (u32(tail, index) === EOCD_SIGNATURE && u16(tail, index + 8) === u16(tail, index + 10)) {
        eocd = index
        break
      }
    }
    if (eocd < 0) throw new Error('不是有效的安装包')

    const size = u32(tail, eocd + 12)
    const offset = u32(tail, eocd + 16)
    if (!size || size > 32 * 1024 * 1024) throw new Error('安装包目录异常')
    const central = await this.transport.binary(this.rangeCommand(offset, size))

    const decoder = new TextDecoder()
    const entries = new Map<string, ZipEntry>()
    let at = 0
    while (at + 46 <= central.length && u32(central, at) === CENTRAL_SIGNATURE) {
      const method = u16(central, at + 10)
      const packedSize = u32(central, at + 20)
      const unpackedSize = u32(central, at + 24)
      const nameLength = u16(central, at + 28)
      const extraLength = u16(central, at + 30)
      const commentLength = u16(central, at + 32)
      const name = decoder.decode(central.subarray(at + 46, at + 46 + nameLength))
      entries.set(name, { method, packedSize, size: unpackedSize, localOffset: u32(central, at + 42) })
      at += 46 + nameLength + extraLength + commentLength
    }
    if (!entries.size) throw new Error('安装包目录读不到')

    this.entries = entries
    return entries
  }

  async names(): Promise<string[]> {
    return Array.from((await this.loadEntries()).keys())
  }

  async read(name: string): Promise<Uint8Array> {
    const entry = (await this.loadEntries()).get(name)
    if (!entry) throw new Error(`安装包里读不到 ${name}`)

    // 本地文件头里有文件名和扩展字段的长度，据此算出压缩数据真正开始的位置
    const header = await this.transport.binary(this.rangeCommand(entry.localOffset, 30))
    if (header.length < 30) throw new Error(`安装包里读不到 ${name}`)
    const dataOffset = entry.localOffset + 30 + u16(header, 26) + u16(header, 28)
    const packed = await this.transport.binary(this.rangeCommand(dataOffset, entry.packedSize))
    if (packed.length < entry.packedSize) throw new Error(`安装包里读不到 ${name}`)

    if (entry.method === 0) return packed
    if (entry.method === 8) return inflateSync(packed, { out: new Uint8Array(entry.size) })
    throw new Error(`不支持的压缩方式：${entry.method}`)
  }
}
