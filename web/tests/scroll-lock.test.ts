import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { useScrollLock } from '../src/composables/scroll-lock'

function touch(target: EventTarget = document.body): Event {
  const event = new Event('touchmove', { bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}

afterEach(() => {
  document.body.innerHTML = ''
  document.body.style.overflow = ''
  document.documentElement.style.overflow = ''
})

describe('弹层滚动锁', () => {
  it('锁住背景滚动但不改 overflow，避免手机 WebView 把页面弹回顶部', () => {
    const Component = defineComponent({
      setup() {
        useScrollLock()
        return () => h('div')
      },
    })

    const wrapper = mount(Component)
    // 关键：不能动 html/body 的滚动样式，否则背景滚动位置会被重置。
    expect(document.body.style.overflow).toBe('')
    expect(document.documentElement.style.overflow).toBe('')
    expect(touch().defaultPrevented).toBe(true)

    // 弹窗内容很长时，手指在弹窗内部仍然要能滚。
    const sheet = document.createElement('div')
    sheet.className = 'sheet'
    document.body.appendChild(sheet)
    expect(touch(sheet).defaultPrevented).toBe(false)

    wrapper.unmount()
    expect(touch().defaultPrevented).toBe(false)
  })

  it('两层弹层叠加时，关掉上层仍保持锁定', async () => {
    const showInner = ref(true)
    const Inner = defineComponent({
      setup() {
        useScrollLock()
        return () => h('div')
      },
    })
    const Outer = defineComponent({
      setup() {
        useScrollLock()
        return () => (showInner.value ? h(Inner) : null)
      },
    })

    const wrapper = mount(Outer)
    expect(touch().defaultPrevented).toBe(true)

    showInner.value = false
    await nextTick()
    expect(touch().defaultPrevented).toBe(true)

    wrapper.unmount()
    expect(touch().defaultPrevented).toBe(false)
  })

  it('按开关锁：关闭时放行，再打开还能锁', async () => {
    const open = ref(false)
    const Component = defineComponent({
      setup() {
        useScrollLock(open)
        return () => h('div')
      },
    })

    const wrapper = mount(Component)
    expect(touch().defaultPrevented).toBe(false)

    open.value = true
    await nextTick()
    expect(touch().defaultPrevented).toBe(true)

    open.value = false
    await nextTick()
    expect(touch().defaultPrevented).toBe(false)

    wrapper.unmount()
  })
})
