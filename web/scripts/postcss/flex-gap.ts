import type { Declaration, Plugin, Root, Rule } from 'postcss'

/**
 * flex `gap` 的构建期回退。
 *
 * 背景：测试机的 Android System WebView 是 Chrome 83，而 flex 容器的 `gap` 要到 Chrome 84
 * 才支持（grid 的 gap 早就支持了）。写法在现代桌面上一切正常，到了这类 WebView 上却被
 * 静默忽略——元素全部贴在一起，而且不会有任何报错。
 *
 * 更麻烦的是没法用 `@supports (gap: 1px)` 探测：Chrome 66~83 里 `gap` 对 grid 是合法的，
 * 所以这个判断恒为真。
 *
 * 做法：构建时把每个 flex 规则里的 `gap` 换成子元素外边距，并让所有浏览器统一使用外边距。
 * 这样桌面和手机渲染一致，在桌面上就能看出问题，不用等装到手机上才发现。
 *
 *   .actions { display: flex; gap: 8px }
 *   →
 *   .actions { display: flex }
 *   .actions > * + * { margin-top: 0; margin-left: 8px }
 *
 * 两个已知限制，新增样式时要留意：
 * 1. 伪元素不是元素，`> * + *` 选不中它（比如 `.pill::before` 那个圆点），要手动写外边距
 * 2. 需要换行的容器（flex-wrap）不要用这个回退——换行后的第二行会缩进一个间距。
 *    这类容器一律改用 grid，grid 的 gap 在 Chrome 66+ 原生支持
 */

export interface FlexGapReport {
  /** 已转换的规则数 */
  converted: number
  /** 写了 gap 但看不出是不是 flex 容器、因此没动的选择器 */
  skipped: string[]
}

const FLEX = /^(inline-)?flex$/
const GAP_PROPS = /^(gap|row-gap|column-gap)$/

function isGap(node: unknown): node is Declaration {
  const decl = node as Declaration
  return decl?.type === 'decl' && GAP_PROPS.test(decl.prop)
}

/** 读出两个方向的间距。`normal` 之类不是长度，返回 null 表示不处理 */
function axisLengths(decls: Declaration[]): { row: string; column: string } | null {
  let row = ''
  let column = ''

  for (const decl of decls) {
    if (decl.prop === 'gap') {
      const [first, second] = decl.value.trim().split(/\s+/)
      if (second) {
        row = first
        column = second
      } else {
        row = first
        column = first
      }
    } else if (decl.prop === 'row-gap') {
      row = decl.value.trim()
    } else if (decl.prop === 'column-gap') {
      column = decl.value.trim()
    }
  }

  if (!row || !column) return null
  return { row, column }
}

export type FlexGapPlugin = Plugin & { report(): FlexGapReport }

/** 创建一个插件实例。同一个实例只能处理一个文件，report() 取回这一次的转换情况 */
export function flexGapFallback(): FlexGapPlugin {
  let converted = 0
  const skipped = new Set<string>()

  const plugin: FlexGapPlugin = {
    postcssPlugin: 'flex-gap-fallback',
    report: () => ({ converted, skipped: [...skipped] }),

    Once(root: Root) {
      root.walkRules((rule: Rule) => {
        // 关键帧里的声明不涉及布局
        const parent = rule.parent
        if (parent?.type === 'atrule' && /keyframes$/.test(parent.name)) return

        const gapDecls = rule.nodes.filter(isGap)
        if (!gapDecls.length) return

        const decls = rule.nodes.filter((node): node is Declaration => node.type === 'decl')
        const display = decls.find((node) => node.prop === 'display')?.value.trim() ?? ''
        const direction = decls.find((node) => node.prop === 'flex-direction')?.value.trim()

        // grid 自己的 gap 在旧 WebView 上是原生支持的，不动
        if (display && !FLEX.test(display)) return
        // 同一条规则里既没有 display 也没有 flex-direction：无从判断，原样保留
        if (!display && !direction) {
          skipped.add(rule.selector)
          return
        }

        const axis = axisLengths(gapDecls)
        if (!axis) return

        const isColumn = (direction ?? 'row').startsWith('column')
        const fallback = rule.clone({
          selector: rule.selectors.map((item) => `${item} > * + *`).join(',\n'),
          nodes: [],
        })

        fallback.append(
          { prop: 'margin-top', value: isColumn ? axis.row : '0' },
          { prop: 'margin-left', value: isColumn ? '0' : axis.column },
        )

        gapDecls.forEach((decl) => decl.remove())
        // 原规则保留（里面还有 display / flex-direction），生成的回退规则紧跟在它后面，
        // 这样后写的子元素样式仍然能覆盖这里的默认外边距
        rule.after(fallback)

        converted += 1
      })
    },
  }

  return plugin
}

/** 跑一遍插件并取回结果。构建和单元测试都走这里，保证两边看到的是同一份输出 */
export async function applyFlexGap(css: string): Promise<{ css: string; report: FlexGapReport }> {
  const postcss = (await import('postcss')).default
  const plugin = flexGapFallback()
  const result = await postcss([plugin]).process(css, { from: undefined })
  return { css: result.css, report: plugin.report() }
}
