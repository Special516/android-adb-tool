import { readStringPool, u16, u32 } from './string-pool'

/**
 * AXML（二进制 AndroidManifest.xml）解析器。
 * 只取需要的字段：包名、版本、应用名、图标。不做通用 XML 还原。
 */

export type ManifestValue = { type: 'string'; value: string } | { type: 'ref'; id: number } | null

export interface ManifestInfo {
  packageName: string
  versionName: string
  versionCode: string
  label: ManifestValue
  icon: ManifestValue
}

const CHUNK_STRING_POOL = 0x0001
const CHUNK_START_ELEMENT = 0x0102

const TYPE_STRING = 0x03
const TYPE_REFERENCE = 0x01

function readValue(bytes: Uint8Array, attrStart: number, strings: { get(index: number): string }): ManifestValue {
  const dataType = bytes[attrStart + 15]
  const data = u32(bytes, attrStart + 16)

  if (dataType === TYPE_STRING) return { type: 'string', value: strings.get(data) }
  if (dataType === TYPE_REFERENCE) return { type: 'ref', id: data >>> 0 }
  return null
}

export function parseAxml(bytes: Uint8Array): ManifestInfo {
  if (bytes.length < 8 || u16(bytes, 0) !== 0x0003) {
    throw new Error('不是有效的 AndroidManifest.xml')
  }

  const result: ManifestInfo = {
    packageName: '',
    versionName: '',
    versionCode: '',
    label: null,
    icon: null,
  }

  let strings: { get(index: number): string } = { get: () => '' }
  let offset = u16(bytes, 2)

  while (offset + 8 <= bytes.length) {
    const chunkType = u16(bytes, offset)
    const chunkSize = u32(bytes, offset + 4)

    if (chunkSize <= 0 || offset + chunkSize > bytes.length) break

    if (chunkType === CHUNK_STRING_POOL) {
      strings = readStringPool(bytes, offset)
    } else if (chunkType === CHUNK_START_ELEMENT) {
      if (offset + 30 > bytes.length) break
      const elementName = strings.get(u32(bytes, offset + 20))

      const attributeStart = u16(bytes, offset + 24)
      const attributeSize = u16(bytes, offset + 26) || 20
      const attributeCount = u16(bytes, offset + 28)

      const attrsBase = offset + 16 + attributeStart

      for (let index = 0; index < attributeCount; index += 1) {
        const attrStart = attrsBase + index * attributeSize
        if (attrStart + 20 > bytes.length) break

        const attrName = strings.get(u32(bytes, attrStart + 4))
        const value = readValue(bytes, attrStart, strings)

        if (elementName === 'manifest') {
          if (attrName === 'versionCode') {
            // versionCode 是整型，不走字符串池
            result.versionCode = String(u32(bytes, attrStart + 16))
            continue
          }
          if (!value) continue
          if (attrName === 'versionName' && value.type === 'string') result.versionName = value.value
          if (attrName === 'package' && value.type === 'string') result.packageName = value.value
        }

        if (elementName === 'application' && value) {
          if (attrName === 'label') result.label = value
          if (attrName === 'icon') result.icon = value
        }
      }
    }

    offset += chunkSize
  }

  return result
}
