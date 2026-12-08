import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { applyFlexGap } from '../scripts/postcss/flex-gap'

/**
 * 手机 WebView 是 Chrome 83，不认 flex 的 gap。
 * 这个转换是所有间距在手机上不塌的唯一保障，所以每条规则都钉死。
 */
describe('flex gap 构建期回退', () => {
  it('横向 flex：gap 换成相邻子元素的左外边距', async () => {
    const { css, report } = await applyFlexGap('.actions { display: flex; gap: 8px; color: red; }')

    expect(report.converted).toBe(1)
    expect(report.skipped).toEqual([])
    // 原规则里的 gap 必须被拿掉，否则新浏览器上会出现「间距 + 外边距」的双倍空隙
    expect(css).not.toContain('gap')
    expect(css).toContain('.actions > * + *')
    expect(css).toContain('margin-left: 8px')
    expect(css).toContain('margin-top: 0')
  })

  it('纵向 flex：换成上外边距，并把左外边距归零', async () => {
    const { css } = await applyFlexGap('.col { display: flex; flex-direction: column; gap: 4px 12px; }')

    expect(css).toContain('margin-top: 4px')
    expect(css).toContain('margin-left: 0')
  })

  it('媒体查询里只改方向的覆盖规则也能转换，且排在基础规则之后才能覆盖它', async () => {
    const { css } = await applyFlexGap(
      '@media (max-width: 720px) { .head { flex-direction: column; gap: 10px; } }',
    )

    expect(css).toMatch(/@media[^{]*\{[^@]*\.head > \* \+ \* \{[^}]*margin-top: 10px/)
  })

  it('grid 的 gap 原样保留——旧 WebView 原生支持', async () => {
    const { css, report } = await applyFlexGap('.grid { display: grid; gap: 12px; }')

    expect(report.converted).toBe(0)
    expect(css).toContain('gap: 12px')
    expect(css).not.toContain('> * + *')
  })

  it('同一规则里没有 display 也没有 flex-direction：不动并报告', async () => {
    const { css, report } = await applyFlexGap('.mystery { gap: 8px; }')

    expect(report.skipped).toEqual(['.mystery'])
    expect(css).toContain('gap: 8px')
  })

  it('原规则的其他声明原样保留，回退规则紧跟其后', async () => {
    const { css } = await applyFlexGap('.row { display: flex; align-items: center; gap: 6px; }')

    expect(css).toContain('.row { display: flex; align-items: center; }')
    // 紧跟其后很重要：后写的子元素样式才能覆盖这里给的默认外边距
    expect(css).toMatch(/\.row \{[^}]*\}\s*\.row > \* \+ \*/)
  })

  it('逗号分隔的选择器逐个展开', async () => {
    const { css } = await applyFlexGap('.a, .b { display: flex; gap: 4px; }')

    expect(css).toContain('.a > * + *')
    expect(css).toContain('.b > * + *')
  })

  it('项目的样式表里不再残留 flex gap', async () => {
    const source = readFileSync('src/style.css', 'utf8')
    const { css, report } = await applyFlexGap(source)

    expect(report.skipped).toEqual([])
    expect(report.converted).toBeGreaterThan(10)

    // 转换后的每一条 gap，所在规则都必须是 grid
    const lines = css.split('\n')
    lines.forEach((line, index) => {
      if (!/^\s*(gap|row-gap|column-gap)\s*:/.test(line)) return
      const before = lines.slice(Math.max(0, index - 12), index).join('\n')
      const display = /display:\s*([\w-]+)/.exec(before.slice(before.lastIndexOf('{')))
      expect(display?.[1], `第 ${index + 1} 行的 gap 所在规则必须是 grid`).toBe('grid')
    })
  })

  it('换行的按钮区用外边距撑出行距，不受 flex gap 回退影响', async () => {
    const source = readFileSync('src/style.css', 'utf8')
    const { css } = await applyFlexGap(source)
    const container = /\.quick-tools\s*\{([\s\S]*?)\}/.exec(css)?.[1] ?? ''
    const children = /\.quick-tools > \*\s*\{([\s\S]*?)\}/.exec(css)?.[1] ?? ''

    expect(container).toMatch(/flex-wrap:\s*wrap/)
    expect(container).toMatch(/margin-top:\s*-8px/)
    expect(children).toMatch(/margin-top:\s*8px/)
    expect(children).toMatch(/margin-left:\s*0/)
    expect(children).toMatch(/margin-right:\s*8px/)
    // 覆盖规则必须排在 .tool-row 的回退规则之后，否则换行首项还是会被右移
    expect(css.indexOf('.quick-tools > *')).toBeGreaterThan(css.indexOf('.tool-row > * + *'))

    // 命令页的快捷命令也是同样的换行结构
    const chips = /\.cmd-chips\s*\{([\s\S]*?)\}/.exec(css)?.[1] ?? ''
    const chipItems = /\.cmd-chips > \*\s*\{([\s\S]*?)\}/.exec(css)?.[1] ?? ''
    expect(chips).toMatch(/flex-wrap:\s*wrap/)
    expect(chips).not.toMatch(/gap\s*:/)
    expect(chipItems).toMatch(/margin-top:\s*8px/)
    expect(chipItems).toMatch(/margin-left:\s*0/)
  })

  it('已知 Chrome 83 不支持的写法没有回流到样式表', () => {
    const source = readFileSync('src/style.css', 'utf8')
    // inset 简写是 Chrome 87 才有的
    expect(source).not.toMatch(/^\s*inset\s*:/m)
    // 伪元素选不中 `> * + *`，圆点和文字的间距只能手写
    expect(source).toMatch(/\.pill::before\s*\{[^}]*margin-right:\s*6px/)
    expect(source).not.toMatch(/\.pill\s*\{[^}]*gap:/)
  })
})
