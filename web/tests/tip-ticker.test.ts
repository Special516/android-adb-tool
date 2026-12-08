import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import TipTicker from '../src/components/TipTicker.vue'
import { TIP_FADE_MS, TIP_GAP_PX, TIP_INTERVAL_MS } from '../src/composables/tips'

const wrappers: Array<ReturnType<typeof mount>> = []

function setup(overflow: number, width = 80) {
  const wrapper = mount(TipTicker, { props: { text: '一条说明' } })
  wrappers.push(wrapper)

  const viewport = wrapper.find('.tip-viewport').element as HTMLElement
  const track = wrapper.find('.tip-track').element as HTMLElement
  const content = wrapper.find('.tip-text').element as HTMLElement
  Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: width })
  Object.defineProperty(content, 'scrollWidth', { configurable: true, value: width + overflow })

  const cancel = vi.fn()
  const animate = vi.fn(() => ({ cancel }))
  Object.defineProperty(track, 'animate', { configurable: true, value: animate })

  // 挂载时 jsdom 里宽度都是 0，改完尺寸后走真实的 resize 监听重测
  window.dispatchEvent(new Event('resize'))
  return { wrapper, viewport, track, content, animate, cancel }
}

afterEach(() => {
  vi.useRealTimers()
  while (wrappers.length) wrappers.pop()?.unmount()
})

describe('说明文字跑马灯', () => {
  it('一行放得下时不动，放不下时无缝循环且两段文字之间留间隔', async () => {
    const short = setup(0)
    await nextTick()
    expect(short.animate).not.toHaveBeenCalled()
    // 一行放得下时只渲染一份，别在末尾露出重复文字
    expect(short.wrapper.findAll('.tip-text')).toHaveLength(1)

    const long = setup(60)
    await nextTick()
    expect(long.wrapper.findAll('.tip-text')).toHaveLength(2)
    expect(long.animate).toHaveBeenCalledTimes(1)
    const [frames, options] = long.animate.mock.calls[0] as unknown as [
      Array<{ transform: string; offset: number }>,
      { duration: number; iterations: number; easing: string },
    ]
    expect(frames).toHaveLength(2)
    expect(frames[0].transform).toBe('translateX(0px)')
    expect(frames[0].offset).toBe(0)
    expect(frames[1].transform).toBe(`translateX(-${80 + 60 + TIP_GAP_PX}px)`)
    expect(frames[1].offset).toBe(1)
    expect(options.duration).toBeLessThan(TIP_INTERVAL_MS)
    expect(options.iterations).toBe(Infinity)
    expect(options.easing).toBe('linear')

    const css = readFileSync(resolve(process.cwd(), 'src/style.css'), 'utf8')
    expect(css).toMatch(/\.quick-tip\s*\{[^}]*height:\s*22px/s)
    expect(css).toMatch(/\.tip-viewport\s*\{[^}]*overflow:\s*hidden/s)
    expect(css).toMatch(/\.tip-track\s*\{[^}]*inline-flex/s)
    expect(css).toMatch(/\.tip-text\s*\{[^}]*white-space:\s*nowrap/s)
    expect(css).toMatch(/\.tip-copy\s*\{[^}]*margin-left:\s*48px/s)
  })

  it('切换说明时先淡出，再淡入并按新宽度重新开始循环', async () => {
    vi.useFakeTimers()
    const { wrapper, viewport, content, animate, cancel } = setup(60)
    Object.defineProperty(content, 'scrollWidth', { configurable: true, value: 200 })

    await wrapper.setProps({ text: '另一条更长的说明' })
    await nextTick()
    expect(viewport.classList.contains('is-fading')).toBe(true)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(animate).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(TIP_FADE_MS)
    await flushPromises()
    expect(viewport.classList.contains('is-fading')).toBe(false)
    expect(wrapper.findAll('.tip-text').map((item) => item.text())).toEqual([
      '另一条更长的说明',
      '另一条更长的说明',
    ])

    expect(animate).toHaveBeenCalledTimes(2)
    const frames = animate.mock.calls[1][0] as Array<{ transform: string }>
    expect(frames[frames.length - 1].transform).toBe(`translateX(-${200 + TIP_GAP_PX}px)`)
  })

  it('从长说明切到放得下的一条时，重复副本会被移除', async () => {
    vi.useFakeTimers()
    const { wrapper, content, animate } = setup(60)
    await nextTick()
    expect(wrapper.findAll('.tip-text')).toHaveLength(2)

    await wrapper.setProps({ text: '短说明' })
    await nextTick()
    vi.advanceTimersByTime(TIP_FADE_MS)
    await flushPromises()

    Object.defineProperty(content, 'scrollWidth', { configurable: true, value: 20 })
    window.dispatchEvent(new Event('resize'))
    await nextTick()

    expect(wrapper.findAll('.tip-text')).toHaveLength(1)
    expect(wrapper.find('.tip-text').text()).toBe('短说明')
    expect(animate).toHaveBeenCalledTimes(2)
  })

  it('淡出过程中再次切换时，只显示最后一条说明', async () => {
    vi.useFakeTimers()
    const { wrapper, viewport, animate } = setup(60)

    await wrapper.setProps({ text: '第二条' })
    await nextTick()
    await wrapper.setProps({ text: '第三条' })
    await nextTick()
    expect(viewport.classList.contains('is-fading')).toBe(true)

    vi.advanceTimersByTime(TIP_FADE_MS)
    await flushPromises()
    expect(viewport.classList.contains('is-fading')).toBe(false)
    expect(wrapper.find('.tip-text').text()).toBe('第三条')
    expect(animate).toHaveBeenCalledTimes(2)
  })

  it('组件卸载后解除 resize 监听，不再启动动画', () => {
    const { wrapper, animate } = setup(60)
    wrapper.unmount()
    const index = wrappers.indexOf(wrapper)
    if (index >= 0) wrappers.splice(index, 1)

    window.dispatchEvent(new Event('resize'))
    expect(animate).toHaveBeenCalledTimes(1)
  })
})
