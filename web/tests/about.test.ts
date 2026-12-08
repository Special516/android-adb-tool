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

  it('设备详情、文件管理和命令页都不显示说明入口', async () => {
    for (const path of ['/device/TEST', '/files/TEST', '/shell/TEST']) {
      await router.push(path)
      await router.isReady()

      // 这里只验证顶栏，不需要真的挂载详情页（它有自己独立的测试）
      const wrapper = mount(App, {
        global: { plugins: [createPinia(), router], stubs: { RouterView: { template: '<div />' } } },
      })
      await flushPromises()

      expect(wrapper.find('[data-action="about-link"]').exists()).toBe(false)
      expect(wrapper.find('.back-brand').exists()).toBe(true)
      wrapper.unmount()
    }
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
    const repo = wrapper.find('.about-foot a')
    expect(repo.text()).toBe('GitHub 仓库')
    expect(repo.attributes('href')).toBe('https://github.com/Special516/android-adb-tool')
    expect(repo.attributes('target')).toBe('_blank')
    expect(repo.attributes('rel')).toBe('noopener noreferrer')
    expect(wrapper.find('.back-brand').exists()).toBe(true)
    expect(wrapper.find('[data-action="about-link"]').exists()).toBe(false)

    wrapper.unmount()
  })
})
