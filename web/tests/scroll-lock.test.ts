import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { useScrollLock } from '../src/composables/scroll-lock'

afterEach(() => {
  document.body.style.overflow = ''
  document.documentElement.style.overflow = ''
})

describe('弹层滚动锁', () => {
  it('组件挂载时锁住，卸载后恢复', () => {
    const Component = defineComponent({
      setup() {
        useScrollLock()
        return () => h('div')
      },
    })

    const wrapper = mount(Component)
    expect(document.body.style.overflow).toBe('hidden')
    expect(document.documentElement.style.overflow).toBe('hidden')

    wrapper.unmount()
    expect(document.body.style.overflow).toBe('')
    expect(document.documentElement.style.overflow).toBe('')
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
    expect(document.body.style.overflow).toBe('hidden')

    showInner.value = false
    await nextTick()
    expect(document.body.style.overflow).toBe('hidden')

    wrapper.unmount()
    expect(document.body.style.overflow).toBe('')
  })

  it('按开关锁：关闭时恢复，再打开还能锁', async () => {
    const open = ref(false)
    const Component = defineComponent({
      setup() {
        useScrollLock(open)
        return () => h('div')
      },
    })

    const wrapper = mount(Component)
    expect(document.body.style.overflow).toBe('')

    open.value = true
    await nextTick()
    expect(document.body.style.overflow).toBe('hidden')

    open.value = false
    await nextTick()
    expect(document.body.style.overflow).toBe('')

    wrapper.unmount()
  })
})
