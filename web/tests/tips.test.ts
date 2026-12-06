import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTipRotator, TIP_FADE_MS, TIP_GAP_PX, TIP_INTERVAL_MS, tipMarquee } from '../src/composables/tips'

afterEach(() => {
  vi.useRealTimers()
})

describe('一行放不下的说明', () => {
  it('没有溢出时不滚动，溢出后按一段文字加间隔算循环距离', () => {
    expect(tipMarquee(80, 80)).toBeNull()
    expect(tipMarquee(78, 80)).toBeNull()
    expect(tipMarquee(82, 80)).toBeNull()
    expect(tipMarquee(Number.NaN, 80)).toBeNull()
    expect(tipMarquee(80, Number.NaN)).toBeNull()

    expect(TIP_GAP_PX).toBe(48)
    expect(tipMarquee(100, 80, 0)).toEqual({ distance: 100, durationMs: 3600 })
    expect(tipMarquee(100, 80)).toEqual({ distance: 148, durationMs: 5328 })
    // 再长也要在轮播间隔内滚完一轮
    expect(tipMarquee(2000, 80)?.durationMs).toBeLessThanOrEqual(TIP_INTERVAL_MS)
  })

  it('切换动画和轮播间隔都留出完整一轮的时间', () => {
    expect(TIP_FADE_MS).toBeGreaterThan(0)
    expect(TIP_FADE_MS * 2).toBeLessThan(TIP_INTERVAL_MS)
    expect(TIP_INTERVAL_MS).toBeGreaterThanOrEqual(6000)
  })

  it('默认间隔留够滚动时间', () => {
    expect(TIP_INTERVAL_MS).toBeGreaterThanOrEqual(6000)
    const rotator = createTipRotator(() => 2)
    vi.useFakeTimers()
    rotator.start()
    vi.advanceTimersByTime(TIP_INTERVAL_MS - 1)
    expect(rotator.index.value).toBe(0)
    vi.advanceTimersByTime(1)
    expect(rotator.index.value).toBe(1)
    rotator.stop()
  })
})

describe('快捷操作说明轮播', () => {
  it('定时换下一条，到末尾回到第一条', () => {
    vi.useFakeTimers()
    const rotator = createTipRotator(() => 3, 1000)

    rotator.start()
    expect(rotator.index.value).toBe(0)
    vi.advanceTimersByTime(1000)
    expect(rotator.index.value).toBe(1)
    vi.advanceTimersByTime(2000)
    expect(rotator.index.value).toBe(0)

    rotator.stop()
    vi.advanceTimersByTime(3000)
    expect(rotator.index.value).toBe(0)
  })

  it('手动切过之后，从新的一条继续往下轮', () => {
    vi.useFakeTimers()
    const rotator = createTipRotator(() => 2, 1000)

    rotator.start()
    vi.advanceTimersByTime(1000)
    expect(rotator.index.value).toBe(1)

    rotator.go(0)
    expect(rotator.index.value).toBe(0)
    vi.advanceTimersByTime(1000)
    expect(rotator.index.value).toBe(1)
    rotator.stop()
  })

  it('只剩一条说明时不越界，停下后不再计时', () => {
    vi.useFakeTimers()
    const rotator = createTipRotator(() => 1, 1000)

    rotator.start()
    vi.advanceTimersByTime(5000)
    expect(rotator.index.value).toBe(0)

    rotator.go(9)
    expect(rotator.index.value).toBe(0)
    rotator.stop()
    vi.advanceTimersByTime(5000)
    expect(rotator.index.value).toBe(0)
  })
})
