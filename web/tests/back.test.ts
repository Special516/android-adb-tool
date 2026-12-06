import { describe, expect, it, vi } from 'vitest'
import { dismissTopLayer, registerLayer } from '../src/composables/back'

describe('弹层栈（安卓返回键）', () => {
  it('后登记的先关', () => {
    const order: string[] = []
    registerLayer(() => order.push('panel'))
    registerLayer(() => order.push('confirm'))

    expect(dismissTopLayer()).toBe(true)
    expect(order).toEqual(['confirm'])
    expect(dismissTopLayer()).toBe(true)
    expect(order).toEqual(['confirm', 'panel'])
  })

  it('栈空了返回 false，交给页面导航去处理', () => {
    expect(dismissTopLayer()).toBe(false)
  })

  it('弹层自己关掉后，返回键不会再去关它一次', () => {
    const close = vi.fn()
    const unregister = registerLayer(close)
    unregister()

    expect(dismissTopLayer()).toBe(false)
    expect(close).not.toHaveBeenCalled()
  })

  it('重复登记的同一个关闭函数各算一层', () => {
    const close = vi.fn()
    registerLayer(close)
    registerLayer(close)

    expect(dismissTopLayer()).toBe(true)
    expect(close).toHaveBeenCalledTimes(1)
    expect(dismissTopLayer()).toBe(true)
    expect(close).toHaveBeenCalledTimes(2)
  })
})
