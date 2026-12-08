import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import Devices from '../src/pages/Devices.vue'
import { router } from '../src/router'

const { adb, state } = vi.hoisted(() => ({
  state: {
    devices: [] as Array<Record<string, unknown>>,
    scanHosts: [] as string[],
    connectCalls: [] as Array<[string, number, number?]>,
    reauthorizeCalls: [] as string[],
    connectUnauthorized: false,
    authorizeOnReauthorize: true,
  },
  adb: {
    env: async () => ({ platform: 'android', adb: { available: true, path: '', version: '' }, deviceCount: 0 }),
    devices: async () => state.devices,
    scan: async () => state.scanHosts,
    connect: async (host: string, port: number, waitAuthMs?: number) => {
      state.connectCalls.push([host, port, waitAuthMs])
      if (state.connectUnauthorized) return { ok: false, message: '设备未授权：请在设备屏幕上点「允许」' }
      state.devices = [
        { serial: `${host}:${port}`, state: 'device', model: 'Test Phone', product: 'test-phone', usable: true, wireless: true },
      ]
      return { ok: true, message: '已连接' }
    },
    disconnect: async () => ({ ok: true, message: '已断开' }),
    reauthorize: async (serial: string) => {
      state.reauthorizeCalls.push(serial)
      if (state.authorizeOnReauthorize) {
        state.devices = [
          { serial, state: 'device', model: 'Test Phone', product: 'test-phone', usable: true, wireless: true },
        ]
      }
      return { ok: true, message: '已重新发起连接' }
    },
  },
}))

vi.mock('../src/native/adb', () => ({ adb }))

async function mountHome() {
  router.push('/')
  await router.isReady()
  const wrapper = mount(Devices, { global: { plugins: [createPinia(), router] } })
  await flushPromises()
  await flushPromises()
  return wrapper
}

describe('首页设备卡片', () => {
  beforeEach(() => {
    state.devices = []
    state.scanHosts = []
    state.connectCalls = []
    state.reauthorizeCalls = []
    state.connectUnauthorized = false
    state.authorizeOnReauthorize = true
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('卡片是带 tabindex 的 div，点击后不画焦点框；hover 态只在鼠标设备生效', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/style.css'), 'utf8')

    expect(css).toMatch(/\[role='button'\]:focus\s*\{\s*outline:\s*none/)
    expect(css).toMatch(/\[role='button'\]:focus-visible\s*\{/)
    expect(css).toMatch(/@media \(hover: hover\)\s*\{[\s\S]*?\.device-card:hover/)
  })

  it('扫描到的地址直接变成卡片，点击卡片连接并进入详情页', async () => {
    state.scanHosts = ['192.0.2.29']
    const wrapper = await mountHome()

    const scanButton = wrapper.findAll('button').find((button) => button.text() === '扫描')
    await scanButton!.trigger('click')
    await flushPromises()
    await flushPromises()

    const cards = wrapper.findAll('[data-action="device-card"]')
    expect(cards).toHaveLength(1)
    expect(cards[0].text()).toContain('192.0.2.29:5555')
    expect(cards[0].text()).toContain('待连接')
    expect(wrapper.text()).not.toContain('发现 1 台设备')

    await cards[0].trigger('click')
    await flushPromises()
    await flushPromises()

    // 点扫描到的卡片时让原生快速握手，等待和取消交给前端弹层
    expect(state.connectCalls).toEqual([['192.0.2.29', 5555, 0]])
    expect(router.currentRoute.value.path).toBe('/device/192.0.2.29%3A5555')

    wrapper.unmount()
  })

  it('未授权卡片显示状态，点击时重新拉起授权，同意后才进详情页', async () => {
    state.devices = [
      { serial: '192.0.2.30:5555', state: 'unauthorized', usable: false, wireless: true },
    ]
    const wrapper = await mountHome()

    const card = wrapper.find('[data-action="device-card"]')
    expect(card.text()).toContain('未授权')

    await card.trigger('click')
    expect(state.reauthorizeCalls).toEqual(['192.0.2.30:5555'])
    expect(router.currentRoute.value.path).toBe('/')

    // waitForDevice 每秒轮询一次，等它看到状态变成 device
    await new Promise((resolve) => setTimeout(resolve, 1100))
    await flushPromises()
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/device/192.0.2.30%3A5555')

    wrapper.unmount()
  })

  it('等待授权期间可以取消，取消后不再进入详情页', async () => {
    state.connectUnauthorized = true
    state.authorizeOnReauthorize = false
    state.devices = [
      { serial: '192.0.2.31:5555', state: 'unauthorized', usable: false, wireless: true },
    ]
    const wrapper = await mountHome()

    await wrapper.find('[data-action="device-card"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.auth-overlay').exists()).toBe(true)
    expect(wrapper.text()).toContain('剩余 60 秒')

    await wrapper.find('[data-action="cancel-auth"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.auth-overlay').exists()).toBe(false)
    expect(wrapper.text()).toContain('已取消等待授权')

    // 即便之前的等待循环还在跑，也不会再把用户带进详情页
    await new Promise((resolve) => setTimeout(resolve, 1100))
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/')

    wrapper.unmount()
  })

  it('60 秒没有点授权时提示等待超时且无法判断设备端是否取消', async () => {
    vi.useFakeTimers()
    state.connectUnauthorized = true
    state.authorizeOnReauthorize = false
    state.devices = [
      { serial: '192.0.2.32:5555', state: 'unauthorized', usable: false, wireless: true },
    ]
    const wrapper = await mountHome()

    await wrapper.find('[data-action="device-card"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.auth-overlay').exists()).toBe(true)

    await vi.advanceTimersByTimeAsync(60_000 + 1500)
    await flushPromises()

    expect(wrapper.find('.auth-overlay').exists()).toBe(false)
    expect(wrapper.text()).toContain('等待设备授权超时')
    expect(wrapper.text()).toContain('无法区分设备端点了「取消」')

    wrapper.unmount()
  })
})
