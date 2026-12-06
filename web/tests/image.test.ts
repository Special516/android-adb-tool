import { describe, expect, it } from 'vitest'
import { readPngSize, timestampName } from '../shared/png'

function pngHeader(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0)
  buffer.writeUInt32BE(13, 8)
  buffer.write('IHDR', 12, 'ascii')
  buffer.writeUInt32BE(width, 16)
  buffer.writeUInt32BE(height, 20)
  return buffer
}

describe('截图元信息', () => {
  it('能从 PNG 头读出分辨率', () => {
    expect(readPngSize(pngHeader(1080, 2340))).toEqual({ width: 1080, height: 2340 })
  })

  it('不是 PNG 时返回 null，而不是猜一个值', () => {
    expect(readPngSize(Buffer.from('not a png at all, really not'))).toBeNull()
    expect(readPngSize(Buffer.alloc(4))).toBeNull()
  })

  it('生成的文件名合法且带时间戳', () => {
    expect(timestampName()).toMatch(/^\d{8}-\d{6}\.png$/)
  })
})
