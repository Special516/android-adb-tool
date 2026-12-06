import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import App from '../src/App.vue'
import { router } from '../src/router'

function mockEnv() {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    const body = url.includes('/api/devices')
      ? { devices: [] }
      : { platform: 'darwin', adb: { available: true, path: '/tmp/adb', version: '1.0.41' }, deviceCount: 0 }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(body),
    } as Response
  }) as unknown as typeof fetch
}

beforeEach(async () => {
  mockEnv()
  router.push('/')
  await router.isReady()
})

describe('应用说明页', () => {
  it('首页顶栏提供说明入口', async () => {
    const wrapper = mount(App, { global: { plugins: [createPinia(), router] } })
    await flushPromises()

    const link = wrapper.find('[data-action="about-link"]')
    expect(link.exists()).toBe(true)
    expect(link.text()).toBe('说明')
    expect(link.attributes('href')).toBe('#/about')

    wrapper.unmount()
  })

  it('说明页写明本地不联网与 GitHub 仓库', async () => {
    await router.push('/about')
    await router.isReady()

    const wrapper = mount(App, { global: { plugins: [createPinia(), router] } })
    await flushPromises()

    const text = wrapper.text()
    expect(text).toContain('本地 ADB 管理工具')
    expect(text).toContain('不访问互联网')
    expect(text).toContain('GitHub 仓库')
    expect(wrapper.find('.back-brand').exists()).toBe(true)
    expect(wrapper.find('[data-action="about-link"]').exists()).toBe(false)

    wrapper.unmount()
  })
})
