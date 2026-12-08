import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import Devices from '../src/pages/Devices.vue'
import { router } from '../src/router'

const PENDING = {
  ok: false,
  message: '已发起授权请求，请在设备屏幕上点「允许 USB 调试」',
  raw: 'failed to authenticate to 192.0.2.40:5555',
  authPending: true,
}

const { adb, state } = vi.hoisted(() => ({
  state: {
    devices: [] as Array<Record<string, unknown>>,
    connectCalls: 0,
    pairCalls: [] as Array<[string, number, string]>,
    grantAfterMs: 0,
    rejectAfterMs: 0,
    networkFail: false,
    connectDelayMs: 0,
  },
  adb: {
    env: async () => ({ platform: 'darwin', adb: { available: true, path: '', version: '' }, deviceCount: 0 }),
    devices: async () => state.devices,
    scan: async () => ['192.0.2.40'],
    connect: async (_host: string, _port: number, _waitAuthMs?: number) => {
      state.connectCalls += 1
      if (state.connectDelayMs) await new Promise((resolve) => setTimeout(resolve, state.connectDelayMs))
      if (state.networkFail) {
        return {
          ok: false,
          message: '连接失败：确认设备已开启网络调试，且地址填写正确',
          raw: "failed to connect to '192.0.2.40:5555': No route to host",
        }
      }
      if (state.rejectAfterMs && state.connectCalls > 1) {
        return {
          ok: false,
          message: '连接失败：failed to authenticate to 192.0.2.40:5555',
          raw: 'failed to authenticate to 192.0.2.40:5555',
        }
      }
      if (state.grantAfterMs && state.connectCalls > 1) {
        state.devices = [
          { serial: '192.0.2.40:5555', state: 'device', model: 'Test Phone', usable: true, wireless: true },
        ]
        return { ok: true, message: '已连接到 192.0.2.40:5555' }
      }
      return {
        ok: false,
        message: '已发起授权请求，请在设备屏幕上点「允许 USB 调试」',
        raw: 'failed to authenticate to 192.0.2.40:5555',
        authPending: true,
      }
    },
    disconnect: async () => ({ ok: true, message: '已断开' }),
    reauthorize: async () => ({ ok: true, message: '已发起授权请求', authPending: true }),
    pair: async (host: string, port: number, code: string) => {
      state.pairCalls.push([host, port, code])
      state.devices = [
        { serial: '192.0.2.40:5555', state: 'device', model: 'Test Phone', usable: true, wireless: true },
      ]
      return { ok: true, message: '配对成功' }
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
  const scanButton = wrapper.findAll('button').find((button) => button.text() === '扫描')
  await scanButton!.trigger('click')
  await flushPromises()
  await flushPromises()
  return wrapper
}

describe('扫描到设备后的授权等待', () => {
  beforeEach(() => {
    state.devices = []
    state.connectCalls = 0
    state.pairCalls = []
    state.grantAfterMs = 0
    state.rejectAfterMs = 0
    state.networkFail = false
    state.connectDelayMs = 0
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('点卡片立即弹出等待层，不等原生握手返回', async () => {
    state.connectDelayMs = 600
    const wrapper = await mountHome()

    await wrapper.find('[data-action="device-card"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('.auth-overlay').exists()).toBe(true)
    expect(wrapper.text()).toContain('正在连接设备并请求授权')

    await new Promise((resolve) => setTimeout(resolve, 700))
    await flushPromises()
    expect(wrapper.text()).toContain('请在设备屏幕上点')
    wrapper.unmount()
  })

  it('首次握手返回 failed to authenticate 时继续等待，设备在手机上点允许后自动进详情页', async () => {
    state.grantAfterMs = 2500
    const wrapper = await mountHome()

    await wrapper.find('[data-action="device-card"]').trigger('click')
    await flushPromises()
    await flushPromises()

    // 第一次 failed to authenticate 表示授权框已弹出，不能当成用户拒绝
    expect(wrapper.find('.auth-overlay').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('设备拒绝了这台电脑的 ADB 密钥')
    expect(router.currentRoute.value.path).toBe('/')

    await new Promise((resolve) => setTimeout(resolve, 2600))
    await flushPromises()
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/device/192.0.2.40%3A5555')
    expect(wrapper.find('.auth-overlay').exists()).toBe(false)
    wrapper.unmount()
  })

  it('等待中握手仍失败时不误判为用户点了取消，继续等待到超时', async () => {
    state.rejectAfterMs = 2000
    const wrapper = await mountHome()

    await wrapper.find('[data-action="device-card"]').trigger('click')
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('.auth-overlay').exists()).toBe(true)

    await new Promise((resolve) => setTimeout(resolve, 2300))
    await flushPromises()
    await flushPromises()

    // failed to authenticate 在授权框等待时也会出现，本机无法区分取消/拒绝/未响应。
    expect(wrapper.find('.auth-overlay').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('设备拒绝了这台电脑的 ADB 密钥')
    expect(wrapper.text()).toContain('无法判断设备端是否点了「取消」')
    expect(router.currentRoute.value.path).toBe('/')
    wrapper.unmount()
  })

  it('网络不可达时直接报错，不闪一下等待授权弹层', async () => {
    state.networkFail = true
    const wrapper = await mountHome()

    await wrapper.find('[data-action="device-card"]').trigger('click')
    await flushPromises()
    await flushPromises()

    expect(wrapper.find('.auth-overlay').exists()).toBe(false)
    expect(wrapper.text()).toContain('确认设备已开启网络调试')
    expect(router.currentRoute.value.path).toBe('/')
    wrapper.unmount()
  })

  it('没有弹出授权框时可以用配对码配对，成功后自动进入详情页', async () => {
    const wrapper = await mountHome()
    await wrapper.find('[data-action="device-card"]').trigger('click')
    await flushPromises()
    await flushPromises()

    expect(wrapper.find('[data-action="show-pair"]').exists()).toBe(true)
    await wrapper.find('[data-action="show-pair"]').trigger('click')
    await wrapper.find('[data-action="pair-port"]').setValue('37685')
    await wrapper.find('[data-action="pair-code"]').setValue('123456')
    await wrapper.find('[data-action="submit-pair"]').trigger('click')
    await flushPromises()
    await flushPromises()

    expect(state.pairCalls).toEqual([['192.0.2.40', 37685, '123456']])
    await new Promise((resolve) => setTimeout(resolve, 1100))
    await flushPromises()
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/device/192.0.2.40%3A5555')
    wrapper.unmount()
  })
})
