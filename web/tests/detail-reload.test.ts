import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import DeviceDetail from '../src/pages/DeviceDetail.vue'

const { adb, state } = vi.hoisted(() => ({
  state: {
    fail: true,
    infoCalls: 0,
    appsCalls: 0,
    metaCalls: 0,
    slowMeta: false,
    device: {
      serial: 'test-serial',
      state: 'device',
      model: 'Test Phone',
      product: 'test-device',
      usable: true,
      wireless: true,
    },
  },
  adb: {
    devices: async () => [state.device],
    info: async () => {
      state.infoCalls += 1
      if (state.fail) throw new Error('连接失败')
      return { brand: 'TestBrand', model: 'Test Phone', serialno: 'test-serial' }
    },
    apps: async () => {
      state.appsCalls += 1
      if (state.fail) throw new Error('连接失败')
      return ['com.test.app']
    },
    appMeta: async (_serial: string, pkg: string) => {
      state.metaCalls += 1
      if (state.slowMeta) await new Promise((resolve) => setTimeout(resolve, 80))
      return {
        packageName: pkg,
        label: '测试应用',
        icon: 'data:image/png;base64,ICON',
        versionName: '1.0',
        versionCode: '1',
        apkPath: '/data/app/test.apk',
      }
    },
    appMetaBatch: async (_serial: string, packages: string[]) =>
      packages.map((pkg) => ({
        packageName: pkg,
        label: '测试应用',
        icon: null,
        versionName: '1.0',
        versionCode: '1',
        apkPath: '/data/app/test.apk',
      })),
  },
}))

vi.mock('../src/native/adb', () => ({ adb }))

async function mountDetail() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: { template: '<div />' } }],
  })
  router.push('/')
  await router.isReady()

  const wrapper = mount(DeviceDetail, {
    props: { serial: 'test-serial' },
    global: { plugins: [createPinia(), router] },
  })
  await flushPromises()
  await flushPromises()
  return wrapper
}

describe('详情页重新读取', () => {
  beforeEach(() => {
    state.fail = true
    state.infoCalls = 0
    state.appsCalls = 0
    state.metaCalls = 0
    state.slowMeta = false
  })

  it('连接失败后点“重新读取”，设备信息和已安装应用都会重试', async () => {
    const wrapper = await mountDetail()

    // 首次加载两边都失败，页面上同时出现两条错误
    expect(state.infoCalls).toBe(1)
    expect(state.appsCalls).toBe(1)
    expect(wrapper.text()).toContain('连接失败')

    // 设备端恢复授权后，用户只点同一个按钮
    state.fail = false
    const reload = wrapper.findAll('button').find((button) => button.text() === '重新读取')
    expect(reload).toBeTruthy()
    await reload!.trigger('click')
    await flushPromises()
    await flushPromises()

    expect(state.infoCalls).toBe(2)
    expect(state.appsCalls).toBe(2)
    expect(wrapper.text()).not.toContain('连接失败')
    expect(wrapper.text()).toContain('测试应用')

    wrapper.unmount()
  })

  it('已安装应用标题旁的刷新图标只重新读取应用列表', async () => {
    state.fail = false
    const wrapper = await mountDetail()

    expect(state.infoCalls).toBe(1)
    expect(state.appsCalls).toBe(1)

    await wrapper.find('[data-action="reload-apps"]').trigger('click')
    await flushPromises()
    await flushPromises()

    expect(state.infoCalls).toBe(1)
    expect(state.appsCalls).toBe(2)
    expect(wrapper.find('[data-action="reload-apps"]').attributes('aria-label')).toBe('刷新已安装应用列表')

    wrapper.unmount()
  })

  it('应用列表正常时，顶部重新读取不会重复加载应用列表', async () => {
    state.fail = false
    const wrapper = await mountDetail()

    expect(state.infoCalls).toBe(1)
    expect(state.appsCalls).toBe(1)

    const reload = wrapper.findAll('button').find((button) => button.text() === '重新读取')
    await reload!.trigger('click')
    await flushPromises()
    await flushPromises()

    expect(state.infoCalls).toBe(2)
    expect(state.appsCalls).toBe(1)
    wrapper.unmount()
  })

  it('后台批量读取名称不会清掉已经加载好的图标', async () => {
    state.fail = false
    const wrapper = await mountDetail()

    await new Promise((resolve) => setTimeout(resolve, 180))
    await flushPromises()

    expect(wrapper.find('img.app-icon').attributes('src')).toBe('data:image/png;base64,ICON')
    wrapper.unmount()
  })

  it('刷新应用列表时会重新接管上一轮尚未完成的应用读取', async () => {
    state.fail = false
    state.slowMeta = true
    const wrapper = await mountDetail()

    // 图标还在读取时按钮虽然禁用，但事件仍可能从原生 DOM 进来（快速连点）。
    wrapper.find('[data-action="reload-apps"]').element.dispatchEvent(new Event('click'))
    await new Promise((resolve) => setTimeout(resolve, 220))
    await flushPromises()

    expect(state.metaCalls).toBeGreaterThanOrEqual(2)
    expect(wrapper.find('.app-name').text()).toContain('测试应用')
    wrapper.unmount()
  })

})
