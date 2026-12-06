import { describe, expect, it } from 'vitest'
import { FALLBACK_ICON } from '../src/utils/icon'

const svg = decodeURIComponent(FALLBACK_ICON.replace(/^data:image\/svg\+xml,/, ''))

describe('应用列表的占位图标', () => {
  it('沿用原来的颜色：深灰机器人、深色眼睛', () => {
    expect(svg).toContain('fill="#6b7686"')
    expect(svg).toContain('fill="#151a21"')
    // 参考图的绿色不该出现在这里
    expect(svg).not.toContain('#9AD257')
    expect(svg).not.toContain('#1B222B')
  })

  it('造型按参考图：闭合轮廓 + 连着的天线 + 眼睛下的分隔线', () => {
    // 一整块闭合的头：圆顶 + 直边 + 圆角底，没有分开的半圆和矩形
    expect(svg).toMatch(/<path d="M3,12 A9,9 0 0 1 21,12 L21,19 A2,2 0 0 1 19,21 L5,21 A2,2 0 0 1 3,19 Z"/)
    expect(svg).not.toContain('<rect')
    // 天线有圆头，和头顶是连着的
    expect(svg).toContain('stroke-linecap="round"')
    expect(svg).toContain('M6.6,4.8 L5.3,2.6')
    // 分隔线在眼睛下方（y=12.6 > 8.8），横贯整张脸
    expect(svg).toContain('M3.8,12.6 H20.2')
    expect(svg).toMatch(/<circle cx="8\.6" cy="8\.8"/)
    expect(svg).toMatch(/<circle cx="15\.4" cy="8\.8"/)
  })

  it('是可直接用在 img src 上的 data URL', () => {
    expect(FALLBACK_ICON.startsWith('data:image/svg+xml,')).toBe(true)
    expect(FALLBACK_ICON).not.toContain('<svg')
    expect(svg.startsWith('<svg')).toBe(true)
  })
})
