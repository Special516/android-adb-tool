import { zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { parseAxml } from '../shared/appmeta/axml'
import { readZipEntry, zipEntryNames } from '../shared/appmeta/zip'
import { createArscResolver, inspectResource, scoreLocale } from '../shared/appmeta/arsc'
import { buildAppMeta, bytesToBase64, META_LOGIC_VERSION, mimeOf, pickIconEntry } from '../shared/appmeta/meta'
import { readStringPool, u32 } from '../shared/appmeta/string-pool'
import type { AdbTransport } from '../shared/transport'

/**
 * 手工搭的 APK 内部文件。
 *
 * 不用真 APK 当样本：几 MB 的二进制没法放进仓库，也看不出它在考什么。
 * 这里每个字节都按 Android 资源格式写出来，结构一目了然，改解析器时就知道哪里会碎。
 */

class Bytes {
  private data = new Uint8Array(64)
  length = 0

  private reserve(extra: number): void {
    if (this.length + extra <= this.data.length) return
    const grown = new Uint8Array(Math.max(this.data.length * 2, this.length + extra))
    grown.set(this.data)
    this.data = grown
  }

  u8(value: number): this {
    this.reserve(1)
    this.data[this.length++] = value & 0xff
    return this
  }

  u16(value: number): this {
    this.reserve(2)
    this.data[this.length++] = value & 0xff
    this.data[this.length++] = (value >> 8) & 0xff
    return this
  }

  u32(value: number): this {
    this.reserve(4)
    this.u16(value & 0xffff).u16(Math.floor(value / 0x10000))
    return this
  }

  put(bytes: Uint8Array): this {
    this.reserve(bytes.length)
    this.data.set(bytes, this.length)
    this.length += bytes.length
    return this
  }

  pad4(): this {
    while (this.length % 4) this.u8(0)
    return this
  }

  /** 在指定位置回写一个 4 字节的数，用来填块的长度 */
  patch32(offset: number, value: number): this {
    new DataView(this.data.buffer, offset, 4).setUint32(0, value, true)
    return this
  }

  take(): Uint8Array {
    return this.data.slice(0, this.length)
  }
}

/** 手写 UTF-16 小端：测试环境的 TextEncoder 不一定认 utf-16le，不指望它 */
function utf16le(text: string): Uint8Array {
  const out = new Bytes()
  for (let index = 0; index < text.length; index += 1) out.u16(text.charCodeAt(index))
  return out.take()
}

const CHUNK_STRING_POOL = 0x0001
const FLAG_UTF8 = 0x100

/** 资源字符串池。aapt2 打出来的 APK 用的是 UTF-8 编码，这里默认也用它 */
function stringPool(strings: string[], options: { utf8?: boolean } = {}): Uint8Array {
  const utf8 = options.utf8 ?? true
  const offsets: number[] = []
  const data = new Bytes()

  for (const text of strings) {
    offsets.push(data.length)
    if (utf8) {
      const encoded = new TextEncoder().encode(text)
      data.u8(text.length).u8(encoded.length).put(encoded).u8(0)
    } else {
      data.u16(text.length).put(utf16le(text)).u16(0)
    }
  }

  const headerSize = 28
  const stringsStart = headerSize + strings.length * 4
  const out = new Bytes()
  out.u16(CHUNK_STRING_POOL).u16(headerSize).u32(0)
  out.u32(strings.length).u32(0)
  out.u32(utf8 ? FLAG_UTF8 : 0).u32(stringsStart).u32(0)
  // 每条字符串的位置是相对数据区起点算的
  for (const offset of offsets) out.u32(offset)
  out.put(data.take())
  out.pad4()
  return out.patch32(4, out.length).take()
}

describe('字符串池', () => {
  it('UTF-8 与 UTF-16 两种编码都能读出中文', () => {
    for (const pool of [stringPool(['微信', 'com.example.demo', 'a']), stringPool(['微信', 'com.example.demo', 'a'], { utf8: false })]) {
      const strings = readStringPool(pool, 0)
      expect(strings.length).toBe(3)
      expect(strings.get(0)).toBe('微信')
      expect(strings.get(1)).toBe('com.example.demo')
      expect(strings.get(2)).toBe('a')
    }
  })

  it('越界的下标返回空串而不是崩掉——半截文件里的下标可能是任意值', () => {
    const strings = readStringPool(stringPool(['x']), 0)
    expect(strings.get(99)).toBe('')
    expect(strings.get(-1)).toBe('')
    expect(readStringPool(new Uint8Array(3), 0).get(0)).toBe('')
  })

  it('u32 不把最高位当符号位', () => {
    const bytes = new Uint8Array([0xff, 0xff, 0xff, 0xff])
    expect(u32(bytes, 0)).toBe(0xffffffff)
  })
})

// ---------- AXML ----------

const TYPE_REFERENCE = 0x01
const TYPE_STRING = 0x03
const TYPE_INT_DEC = 0x10
const NO_INDEX = 0xffffffff

type Attr =
  | { name: string; string: string }
  | { name: string; ref: number }
  | { name: string; int: number }

interface Element {
  name: string
  attrs: Attr[]
}

/** 按编译后的 AndroidManifest.xml 的格式写一个元素块 */
function startElement(strings: string[], element: Element): Uint8Array {
  const index = (text: string) => Math.max(strings.indexOf(text), 0)
  const attrs = new Bytes()

  for (const attr of element.attrs) {
    attrs.u32(NO_INDEX).u32(index(attr.name))
    if ('string' in attr) {
      attrs.u32(index(attr.string)).u16(8).u8(0).u8(TYPE_STRING).u32(index(attr.string))
    } else if ('ref' in attr) {
      attrs.u32(NO_INDEX).u16(8).u8(0).u8(TYPE_REFERENCE).u32(attr.ref)
    } else {
      attrs.u32(NO_INDEX).u16(8).u8(0).u8(TYPE_INT_DEC).u32(attr.int)
    }
  }

  const headerSize = 36
  const out = new Bytes()
  out.u16(0x0102).u16(headerSize).u32(0)
  out.u32(0).u32(NO_INDEX).u32(NO_INDEX).u32(index(element.name))
  out.u16(20).u16(20).u16(element.attrs.length)
  out.u16(0).u16(0).u16(0)
  out.put(attrs.take())
  return out.patch32(4, out.length).take()
}

function axml(elements: Element[], extraStrings: string[] = []): Uint8Array {
  const names = ['manifest', 'application', 'package', 'versionCode', 'versionName', 'label', 'icon', ...extraStrings]
  const values = [...new Set([...names, ...elements.flatMap((el) => el.attrs.flatMap((attr) => ('string' in attr ? [attr.string] : [])))])]

  const out = new Bytes()
  out.u16(0x0003).u16(8).u32(0)
  out.put(stringPool(values))
  for (const element of elements) out.put(startElement(values, element))
  return out.patch32(4, out.length).take()
}

const DEMO_MANIFEST = axml([
  {
    name: 'manifest',
    attrs: [
      { name: 'package', string: 'com.example.demo' },
      { name: 'versionCode', int: 42 },
      { name: 'versionName', string: '1.2.3' },
    ],
  },
  { name: 'application', attrs: [{ name: 'label', ref: 0x7f0f0001 }, { name: 'icon', ref: 0x7f0d0002 }] },
])

describe('二进制清单', () => {
  it('读出包名、版本号、应用名与图标的引用', () => {
    expect(parseAxml(DEMO_MANIFEST)).toEqual({
      packageName: 'com.example.demo',
      versionName: '1.2.3',
      versionCode: '42',
      label: { type: 'ref', id: 0x7f0f0001 },
      icon: { type: 'ref', id: 0x7f0d0002 },
    })
  })

  it('应用名和图标直接写成文字时原样返回；都没写时为 null', () => {
    const manifest = parseAxml(
      axml([{ name: 'application', attrs: [{ name: 'label', string: '计算器' }] }]),
    )
    expect(manifest.label).toEqual({ type: 'string', value: '计算器' })
    expect(manifest.icon).toBeNull()
    expect(manifest.packageName).toBe('')
  })

  it('不是编译后的清单（比如读到的是文本 XML）时明确报错', () => {
    expect(() => parseAxml(new TextEncoder().encode('<manifest/>'))).toThrow('不是有效的 AndroidManifest.xml')
    expect(() => parseAxml(new Uint8Array(2))).toThrow('不是有效的 AndroidManifest.xml')
  })
})

// ---------- ARSC ----------

const APP_NAME_ID = 0x7f0f0001
const APP_ICON_ID = 0x7f0d0002
const ALIAS_ID = 0x7f0f0005
const TYPE_STRING_ID = 0x0f
const TYPE_DRAWABLE_ID = 0x0d

interface Variant {
  language: string
  country: string
  /** 条目号 → 全局字符串池里的下标。缺某个条目就不写它 */
  entries: Record<number, number | { ref: number } | null>
}

/**
 * 一个 resources.arsc：一个包，里面「字符串」和「图标」两个类型，
 * 每个类型可以有多个语言/地区配置块。
 */
function arsc(strings: string[], variants: Array<Variant & { typeId: number }>, options: { sparse?: boolean } = {}): Uint8Array {
  const globalStrings = stringPool(strings)

  const typePool = stringPool(['string', 'drawable'])
  const keyPool = stringPool(['lib_name', 'app_name', 'app_icon', 'other', 'spare', 'alias'])

  const byType = new Map<number, Variant[]>()
  for (const variant of variants) {
    byType.set(variant.typeId, [...(byType.get(variant.typeId) ?? []), variant])
  }

  const body = new Bytes()
  for (const typeId of [...byType.keys()].sort()) {
    const chunks = byType.get(typeId) ?? []
    // 条目号后面再留两个空位，考的是「偏移表里有空洞」
    const entryCount = Math.max(...chunks.flatMap((chunk) => Object.keys(chunk.entries).map(Number))) + 3
    for (const { language, country, entries } of chunks) {
      body.put(typeChunk(typeId, entryCount, language, country, entries, Boolean(options.sparse)))
    }
  }

  // 包头固定 288 字节：id、256 字节的包名、再跟五个表的位置
  const headerSize = 288
  const typeStrings = headerSize
  const keyStrings = typeStrings + typePool.length

  const name = new Bytes().put(utf16le('com.example.demo'))
  while (name.length < 256) name.u8(0)

  const out = new Bytes()
  out.u16(0x0200).u16(headerSize).u32(0).u32(0x7f)
  out.put(name.take())
  out.u32(typeStrings).u32(2).u32(keyStrings).u32(3).u32(0)
  if (out.length !== headerSize) throw new Error(`包头长度不对：${out.length}`)
  out.put(typePool).put(keyPool).put(body.take())
  const packageChunk = out.patch32(4, out.length).take()

  const table = new Bytes()
  table.u16(0x0002).u16(12).u32(0).u32(1)
  table.put(globalStrings).put(packageChunk)
  return table.patch32(4, table.length).take()
}

function typeChunk(
  typeId: number,
  entryCount: number,
  language: string,
  country: string,
  entries: Variant['entries'],
  sparse: boolean,
): Uint8Array {
  const configSize = 64
  const headerSize = 20 + configSize
  const offsetsStart = headerSize
  const present = Object.keys(entries)
    .map(Number)
    .filter((id) => entries[id] !== null && id < entryCount)
    .sort((a, b) => a - b)
  // 条目紧挨着排在偏移表后面，每个 16 字节。
  // 普通的 32 位偏移表记的是字节偏移；稀疏表和 16 位表记的是「除以 4 之后」的数
  const byteOffsetOf = new Map(present.map((id, k) => [id, k * 16]))
  const unitOffsetOf = new Map(present.map((id, k) => [id, k * 4]))
  const entriesStart = offsetsStart + (sparse ? present.length * 4 : entryCount * 4)

  const out = new Bytes()
  out.u16(0x0201).u16(headerSize).u32(0)
  out.u8(typeId).u8(sparse ? 0x01 : 0x00).u16(0)
  out.u32(entryCount).u32(entriesStart)

  // 配置块：语言和地区各占两个字节，其余填零补到 64 字节
  out.u32(configSize).u16(0).u16(0)
  out.u8(language.charCodeAt(0) || 0).u8(language.charCodeAt(1) || 0)
  out.u8(country.charCodeAt(0) || 0).u8(country.charCodeAt(1) || 0)
  while (out.length < headerSize) out.u8(0)

  // 偏移表：普通表一个条目一格，没有的写 -1；稀疏表只记有的条目，成对写「条目号、偏移」
  if (sparse) {
    for (const id of present) out.u16(id).u16(unitOffsetOf.get(id) ?? 0)
  } else {
    for (let id = 0; id < entryCount; id += 1) out.u32(byteOffsetOf.has(id) ? (byteOffsetOf.get(id) ?? 0) : 0xffffffff)
  }

  // 条目：8 字节头（长度、标志、键名下标）+ 8 字节的值
  for (const id of present) {
    out.u16(8).u16(0).u32(id)
    const value = entries[id]
    if (typeof value === 'number') {
      out.u16(8).u8(0).u8(TYPE_STRING).u32(value)
    } else if (value && 'ref' in value) {
      out.u16(8).u8(0).u8(TYPE_REFERENCE).u32(value.ref)
    }
  }
  out.pad4()
  return out.patch32(4, out.length).take()
}

/** 三种写法的应用名：默认（简体写在默认值里）、简体、繁体 */
const STRINGS = ['示例应用', '示範應用', 'Demo App', 'res/mipmap-xxhdpi/ic_launcher.png']

const LOCALES: Array<Variant & { typeId: number }> = [
  {
    typeId: TYPE_STRING_ID,
    language: '',
    country: '',
    entries: { 1: 0, 5: { ref: 0x7f0f0001 } },
  },
  {
    typeId: TYPE_STRING_ID,
    language: 'zh',
    country: 'CN',
    entries: { 1: 0 },
  },
  {
    typeId: TYPE_STRING_ID,
    language: 'zh',
    country: 'TW',
    entries: { 1: 2 },
  },
]

const DRAWABLES: Array<Variant & { typeId: number }> = [
  {
    typeId: TYPE_DRAWABLE_ID,
    language: '',
    country: '',
    entries: { 2: 3 },
  },
]

function table(options: { sparse?: boolean } = {}): Uint8Array {
  return arsc(STRINGS, [...LOCALES, ...DRAWABLES], options)
}

describe('语言与地区的优先级', () => {
  const score = (language: string, country: string) => scoreLocale({ language, country })

  it('简体 > 仅中文 > 默认 > 其他中文地区 > 其他语言', () => {
    expect(score('zh', 'CN')).toBe(5)
    expect(score('zh', '')).toBe(4)
    expect(score('', '')).toBe(3)
    expect(score('zh', 'TW')).toBe(2)
    expect(score('zh', 'HK')).toBe(2)
    expect(score('en', 'US')).toBe(1)
  })

  it('同语言不同地区排在默认后面，与其他中文地区同级', () => {
    expect(score('zh', 'SG')).toBe(2)
    expect(score('zh', 'SG')).toBeLessThan(score('', ''))
    expect(score('zh', 'SG')).toBe(score('zh', 'TW'))
  })

  it('与设备语言完全一致时最高，不分大小写', () => {
    expect(scoreLocale({ language: 'zh', country: 'TW' }, { language: 'ZH', country: 'tw' })).toBe(6)
    expect(score('ZH', 'cn')).toBe(5)
  })
})

describe('资源表', () => {
  it('简体资源排在默认和繁体之前', () => {
    expect(createArscResolver(table())(APP_NAME_ID)).toBe('示例应用')
  })

  it('应用只有默认和繁体时取默认值——简体就写在默认里，不能显示成繁体', () => {
    const strings = ['讯飞输入法小米版', '訊飛輸入法小米版', 'res/a.png']
    const bytes = arsc(
      strings,
      [
        { typeId: TYPE_STRING_ID, language: '', country: '', entries: { 1: 0 } },
        { typeId: TYPE_STRING_ID, language: 'zh', country: 'TW', entries: { 1: 1 } },
      ],
    )

    expect(createArscResolver(bytes)(APP_NAME_ID)).toBe('讯飞输入法小米版')
    expect(inspectResource(bytes, APP_NAME_ID).map((row) => [row.language, row.country, row.score, row.value])).toEqual([
      ['', '', 3, '讯飞输入法小米版'],
      ['zh', 'TW', 2, '訊飛輸入法小米版'],
    ])
  })

  it('优先的配置里没有这个条目时，接着往后找，不能直接放弃', () => {
    const bytes = arsc(STRINGS, [
      { typeId: TYPE_STRING_ID, language: '', country: '', entries: { 1: 2, 5: 0 } },
      { typeId: TYPE_STRING_ID, language: 'zh', country: 'TW', entries: { 1: 1 } },
    ])
    expect(createArscResolver(bytes)(APP_NAME_ID)).toBe('Demo App')
  })

  it('值是另一个资源的引用时顺着找下去', () => {
    expect(createArscResolver(table())(ALIAS_ID)).toBe('示例应用')
  })

  it('不存在的资源返回 null，不抛出', () => {
    const resolve = createArscResolver(table())
    expect(resolve(0x7f0f00ff)).toBeNull()
    expect(resolve(0x7f990001)).toBeNull()
    expect(resolve(0x01010000)).toBeNull()
  })

  it('图标解析成一条文件路径', () => {
    expect(createArscResolver(table())(APP_ICON_ID)).toBe('res/mipmap-xxhdpi/ic_launcher.png')
  })

  it('不是资源表时报错', () => {
    expect(() => createArscResolver(new Uint8Array([2, 0, 0, 0]))).toThrow('不是有效的 resources.arsc')
  })
})

// ---------- 组合：APK → 应用名、图标、版本 ----------

const APK = '/data/app/~~abc/com.example.demo-def==/com.example.demo-1/base.apk'

/** 一台只认得几个固定命令的假设备，安装包里的文件按名字给 */
function apkDevice(files: Record<string, Uint8Array>, listing = ''): AdbTransport & { commands: string[] } {
  const commands: string[] = []
  const entryOf = (command: string) => /^unzip -p '.*' '(.*?)' 2>\/dev\/null$/.exec(command)?.[1]

  return {
    commands,
    async shell(command) {
      commands.push(command)
      if (command.startsWith('pm path ')) return { stdout: `package:${APK}`, stderr: '', code: 0 }
      if (command.startsWith('unzip -l')) return { stdout: listing, stderr: '', code: 0 }
      return { stdout: '', stderr: '', code: 0 }
    },
    async binary(command) {
      commands.push(command)
      const entry = entryOf(command)
      return entry ? (files[entry] ?? new Uint8Array()) : new Uint8Array()
    },
  }
}

function unzipListing(entries: string[]): string {
  return ['Archive: x', '  Length      Date    Time    Name', '---------  ---------- -----   ----', ...entries.map((e) => `     1000  2026-01-01 00:00   ${e}`), ' ---------                     -------'].join('\n')
}

const ICON = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])

describe('从安装包里解出应用信息', () => {
  it('应用名走资源表、图标走文件，版本来自清单', async () => {
    const device = apkDevice({
      'AndroidManifest.xml': DEMO_MANIFEST,
      'resources.arsc': table(),
      'res/mipmap-xxhdpi/ic_launcher.png': ICON,
    })

    const meta = await buildAppMeta(device, 'com.example.demo')

    expect(meta).toEqual({
      packageName: 'com.example.demo',
      label: '示例应用',
      icon: `data:image/png;base64,${bytesToBase64(ICON)}`,
      versionName: '1.2.3',
      versionCode: '42',
      apkPath: APK,
    })
    // 路径里带波浪号和等号，必须加引号；只抽三个文件，不把整个 APK 拉回来
    expect(device.commands[1]).toBe(`unzip -p '${APK}' 'AndroidManifest.xml' 2>/dev/null`)
    expect(device.commands).toHaveLength(4)
  })

  it('应用名直接写在清单里时不读资源表，图标按清单给的路径取', async () => {
    const manifest = axml([
      {
        name: 'application',
        attrs: [{ name: 'label', string: '计算器' }, { name: 'icon', string: 'res/mipmap-hdpi/ic_launcher.png' }],
      },
    ])
    const device = apkDevice(
      { 'AndroidManifest.xml': manifest, 'res/mipmap-hdpi/ic_launcher.png': ICON },
      unzipListing(['res/mipmap-hdpi/ic_launcher.png', 'AndroidManifest.xml']),
    )

    const meta = await buildAppMeta(device, 'com.calculator')

    expect(meta.label).toBe('计算器')
    expect(meta.icon).toContain('data:image/png;base64,')
    // 名字和图标都是现成的：不碰资源表，也不翻文件清单
    expect(device.commands).toHaveLength(3)
    expect(device.commands.some((c) => c.includes('resources.arsc') || c.startsWith('unzip -l'))).toBe(false)
  })

  it('图标指向自适应图标的 xml 时，翻文件清单挑密度最高的位图', async () => {
    const manifest = axml([
      { name: 'manifest', attrs: [{ name: 'package', string: 'com.example.demo' }] },
      {
        name: 'application',
        attrs: [{ name: 'label', string: '演示' }, { name: 'icon', string: 'res/mipmap-anydpi-v26/ic_launcher.xml' }],
      },
    ])
    const files = ['res/mipmap-mdpi/ic_launcher.png', 'res/mipmap-xxhdpi/ic_launcher.png', 'res/mipmap-xhdpi/ic_launcher.png']
    const device = apkDevice({ 'AndroidManifest.xml': manifest, 'res/mipmap-xxhdpi/ic_launcher.png': ICON }, unzipListing(files))

    const meta = await buildAppMeta(device, 'com.example.demo')

    expect(meta.label).toBe('演示')
    expect(meta.icon).toContain('data:image/png;base64,')
    expect(device.commands.at(-1)).toContain("'res/mipmap-xxhdpi/ic_launcher.png'")
  })

  it('找不到安装包、读不到清单时明确报错', async () => {
    const noApk: AdbTransport = { shell: async () => ({ stdout: '', stderr: '', code: 0 }), binary: async () => new Uint8Array() }
    await expect(buildAppMeta(noApk, 'com.gone')).rejects.toThrow('找不到这个应用的安装包')

    const device = apkDevice({})
    await expect(buildAppMeta(device, 'com.example.demo')).rejects.toThrow(/读不到 AndroidManifest\.xml|不是有效的安装包/)
  })

  it('资源表读不到时退回用包名当应用名，图标退回翻清单', async () => {
    const device = apkDevice(
      { 'AndroidManifest.xml': DEMO_MANIFEST, 'res/drawable/app_icon.png': ICON },
      unzipListing(['res/drawable/app_icon.png', 'classes.dex']),
    )
    const meta = await buildAppMeta(device, 'com.example.demo')

    expect(meta.label).toBe('com.example.demo')
    expect(meta.icon).toContain('data:image/png;base64,')
    // 版本号来自清单，不受资源表影响
    expect(meta.versionCode).toBe('42')
  })
})

describe('挑图标', () => {
  it('密度越高越优先；只认 mipmap 目录下带 launcher / icon 字样的位图', () => {
    expect(pickIconEntry(['res/mipmap-mdpi/ic_launcher.png', 'res/mipmap-xxhdpi/ic_launcher.png', 'res/x.png'], null)).toBe(
      'res/mipmap-xxhdpi/ic_launcher.png',
    )
    expect(pickIconEntry(['res/drawable/app_icon.png', 'res/drawable/photo.png'], null)).toBe('res/drawable/app_icon.png')
    expect(pickIconEntry(['res/drawable/photo.png'], null)).toBeNull()
    expect(pickIconEntry([], null)).toBeNull()
  })

  it('清单里给的位图路径如果真实存在，直接用它', () => {
    expect(pickIconEntry(['res/drawable/abc.png'], 'res/drawable/abc.png')).toBe('res/drawable/abc.png')
    // 清单给的是 xml，不认识，照旧翻清单
    expect(pickIconEntry(['res/mipmap-xhdpi/ic_launcher.png'], 'res/mipmap-anydpi-v26/ic_launcher.xml')).toBe(
      'res/mipmap-xhdpi/ic_launcher.png',
    )
  })

  it('按扩展名判断图片类型，认不出的一律当 PNG', () => {
    expect(mimeOf('a.webp')).toBe('image/webp')
    expect(mimeOf('a.JPG')).toBe('image/jpeg')
    expect(mimeOf('a.png')).toBe('image/png')
  })
})

describe('base64', () => {
  it('超过一个分块（32 KB）的字节数组也能转对', () => {
    const size = 0x8000 + 17
    const bytes = new Uint8Array(size)
    for (let index = 0; index < size; index += 1) bytes[index] = index % 251
    expect(Buffer.from(bytesToBase64(bytes), 'base64').equals(Buffer.from(bytes))).toBe(true)
  })

  it('空数组转出空串', () => {
    expect(bytesToBase64(new Uint8Array())).toBe('')
  })

  it('解析逻辑改了要递增版本号，电脑端的磁盘缓存靠它作废旧结果', () => {
    expect(META_LOGIC_VERSION).toBeGreaterThanOrEqual(6)
  })
})

// ---------- 电视：系统里没有 unzip，整包拉回来本地解 ----------

describe('电视设备没有 unzip 时从本地解包', () => {
  /** 一台 unzip 命令不存在的设备：pm path 正常，但 tail/head 能按字节取 ZIP 的任意片段 */
  function tvDevice(bytes: Uint8Array): AdbTransport & { commands: string[] } {
    const commands: string[] = []
    return {
      commands,
      async shell(command) {
        commands.push(command)
        if (command.startsWith('pm path ')) return { stdout: `package:${APK}`, stderr: '', code: 0 }
        return { stdout: '', stderr: 'unzip: not found', code: 127 }
      },
      async binary(command) {
        commands.push(command)
        const tail = /^tail -c (\d+) '.*'$/.exec(command)
        if (tail) return bytes.subarray(Math.max(0, bytes.length - Number(tail[1])))
        const range = /^tail -c \+(\d+) '.*' \| head -c (\d+)$/.exec(command)
        if (range) {
          const start = Number(range[1]) - 1
          return bytes.subarray(start, start + Number(range[2]))
        }
        return new Uint8Array()
      },
    }
  }

  it('应用名和图标照常解析，不依赖设备上的 unzip', async () => {
    const device = tvDevice(
      zipSync({
        'AndroidManifest.xml': DEMO_MANIFEST,
        'resources.arsc': table(),
        'res/mipmap-xxhdpi/ic_launcher.png': ICON,
      }),
    )

    const meta = await buildAppMeta(device, 'com.example.demo')

    expect(meta.label).toBe('示例应用')
    expect(meta.icon).toBe(`data:image/png;base64,${bytesToBase64(ICON)}`)
    expect(device.commands.some((command) => command.startsWith('tail -c '))).toBe(true)
    // 整包不会被拉回来，ZIP 目录也只读一次
    expect(device.commands.some((command) => command.startsWith('cat '))).toBe(false)
    expect(device.commands.filter((command) => command === `tail -c 65558 '${APK}'`)).toHaveLength(1)
  })

  it('自适应图标也从本地文件清单挑位图', async () => {
    const manifest = axml([
      { name: 'manifest', attrs: [{ name: 'package', string: 'com.tv.demo' }] },
      {
        name: 'application',
        attrs: [
          { name: 'label', string: '电视应用' },
          { name: 'icon', string: 'res/mipmap-anydpi-v26/ic_launcher.xml' },
        ],
      },
    ])
    const device = tvDevice(
      zipSync({
        'AndroidManifest.xml': manifest,
        'res/mipmap-xxhdpi/ic_launcher.png': ICON,
      }),
    )

    const meta = await buildAppMeta(device, 'com.tv.demo')

    expect(meta.label).toBe('电视应用')
    expect(meta.icon).toContain('data:image/png;base64,')
    expect(device.commands.filter((command) => command === `tail -c 65558 '${APK}'`)).toHaveLength(1)
  })

  it('本地 ZIP 只读指定条目，条目名从中央目录拿', () => {
    const apk = zipSync({
      'AndroidManifest.xml': DEMO_MANIFEST,
      'res/drawable/ic_tv.png': ICON,
    })

    expect(zipEntryNames(apk)).toContain('res/drawable/ic_tv.png')
    expect(readZipEntry(apk, 'res/drawable/ic_tv.png')).toEqual(ICON)
    expect(() => readZipEntry(apk, 'missing.png')).toThrow('安装包里读不到')
  })
})
