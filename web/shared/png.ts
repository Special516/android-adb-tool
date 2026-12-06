/**
 * 从 PNG 文件头读出宽高，用于在截图弹窗里显示规格。
 * 不额外调 wm size：截图的像素尺寸未必等于屏幕逻辑分辨率。
 *
 * 非 PNG 返回 null，不猜值。
 */
export function readPngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 24) return null
  // 签名 89 50 4E 47 0D 0A 1A 0A，看前四个字节足够排除掉「不是图片」的情况
  if (bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return null
  // 签名之后紧跟 IHDR 块：4 字节长度 + 4 字节类型
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) return null

  return {
    width: be32(bytes, 16),
    height: be32(bytes, 20),
  }
}

function be32(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] * 0x1000000) + (bytes[offset + 1] << 16) + (bytes[offset + 2] << 8) + bytes[offset + 3]) >>> 0
}

export function timestampName(ext = 'png'): string {
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `${date}-${time}.${ext}`
}
