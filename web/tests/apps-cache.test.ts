import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import DeviceDetail from '../src/pages/DeviceDetail.vue'

// 手机端有 scan，走 helper 方案：一次读取所有应用，缓存给两个分类共用。
const { adb, state } = vi.hoisted(() => ({
  state: {
    appCalls: [] as string[],
    batchCalls: 0,
    batchPackages: [] as string[],
    slowBatch: false,
    batchDelayMs: 0,
  },
  adb: {
    devices: async () => [
      { serial: 'phone', state: 'device', model: 'Test Phone', product: 'test-device', usable: true, wireless: true },
    ],
    info: async () => ({ brand: 'TestBrand', model: 'Test Phone', serialno: 'phone' }),
    scan: async () => [],
    apps: async (_serial: string, scope: string) => {
      state.appCalls.push(scope)
      return scope === 'third' ? ['com.third.app'] : ['com.system.app']
    },
    appMeta: async (_serial: string, pkg: string) => ({
      packageName: pkg,
      label: pkg === 'com.third.app' ? '第三方应用' : '系统应用',
      icon: 'data:image/png;base64,ICON',
      versionName: '1.0',
      versionCode: '1',
      apkPath: '/data/app/test.apk',
    }),
    appDetail: async (_serial: string, pkg: string) => ({
      packageName: pkg,
      versionName: '1.0',
      versionCode: '1',
      targetSdk: '33',
      uid: '10032',
      codePath: '/data/app/test.apk',
      dataDir: '/data/user/0/test',
      firstInstallTime: '2023-08-27 11:25:36',
      lastUpdateTime: '2023-08-27 11:25:36',
      enabled: '1',
    }),
    appMetaBatch: async (_serial: string, packages: string[]) => {
      state.batchCalls += 1
      state.batchPackages = [...packages]
      if (state.slowBatch) await new Promise((resolve) => setTimeout(resolve, 80))
      if (state.batchDelayMs) await new Promise((resolve) => setTimeout(resolve, state.batchDelayMs))
      return packages.map((pkg) => ({
        packageName: pkg,
        label: pkg === 'com.third.app' ? '第三方应用' : '系统应用',
        icon: 'data:image/png;base64,ICON',
        versionName: '1.0',
        versionCode: '1',
        apkPath: '/data/app/test.apk',
      }))
    },
  },
}))

vi.mock('../src/native/adb', () => ({ adb }))

async function mountDetailWithoutFlush() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: { template: '<div />' } }],
  })
  router.push('/')
  await router.isReady()

  return mount(DeviceDetail, {
    props: { serial: 'phone' },
    global: { plugins: [createPinia(), router] },
  })
}

async function mountDetail() {
  const wrapper = await mountDetailWithoutFlush()
  await flushPromises()
  await flushPromises()
  return wrapper
}

describe('helper 方案应用列表缓存', () => {
  beforeEach(() => {
    state.appCalls = []
    state.batchCalls = 0
    state.batchPackages = []
    state.slowBatch = false
    state.batchDelayMs = 0
  })

  it('包名一到就渲染应用行，不等 helper 元数据全部返回', async () => {
    state.batchDelayMs = 250
    const wrapper = await mountDetailWithoutFlush()
    await flushPromises()

    // helper 还在跑，当前分类的包名已经先显示出来，页面不再是整块加载态。
    expect(wrapper.findAll('.app-row')).toHaveLength(1)
    expect(wrapper.text()).toContain('com.third.app')
    expect(wrapper.find('.list-state').exists()).toBe(false)

    await new Promise((resolve) => setTimeout(resolve, 300))
    await flushPromises()
    expect(wrapper.text()).toContain('第三方应用')
    wrapper.unmount()
  })

  it('首次读取两个分类共用一次 helper，切换分类不再读取', async () => {
    const wrapper = await mountDetail()

    // helper 一次拿全部应用：两个分类的包名各读一次，元数据只读一次。
    expect(state.appCalls).toEqual(['third', 'system'])
    expect(state.batchCalls).toBe(1)
    expect(state.batchPackages).toEqual(['com.third.app', 'com.system.app'])
    expect(wrapper.text()).toContain('第三方应用')

    const tabs = wrapper.findAll('.tabs button')
    const systemTab = tabs.find((button) => button.text() === '系统')!
    const thirdTab = tabs.find((button) => button.text() === '第三方')!

    await systemTab.trigger('click')
    await flushPromises()
    expect(state.appCalls).toEqual(['third', 'system'])
    expect(state.batchCalls).toBe(1)
    expect(wrapper.text()).toContain('系统应用')

    await thirdTab.trigger('click')
    await flushPromises()
    expect(state.appCalls).toEqual(['third', 'system'])
    expect(state.batchCalls).toBe(1)
    expect(wrapper.text()).toContain('第三方应用')

    wrapper.unmount()
  })

  it('点刷新按钮才重新读取并更新缓存', async () => {
    const wrapper = await mountDetail()
    expect(state.batchCalls).toBe(1)

    await wrapper.find('[data-action="reload-apps"]').trigger('click')
    await flushPromises()
    await flushPromises()

    expect(state.appCalls).toEqual(['third', 'system', 'third', 'system'])
    expect(state.batchCalls).toBe(2)
    expect(wrapper.text()).toContain('第三方应用')

    const systemTab = wrapper.findAll('.tabs button').find((button) => button.text() === '系统')!
    await systemTab.trigger('click')
    await flushPromises()
    expect(state.appCalls).toHaveLength(4)
    expect(state.batchCalls).toBe(2)
    expect(wrapper.text()).toContain('系统应用')

    wrapper.unmount()
  })
})

describe('详情弹窗与应用列表', () => {
  beforeEach(() => {
    state.appCalls = []
    state.batchCalls = 0
    state.batchPackages = []
    state.slowBatch = false
    state.batchDelayMs = 0
  })

  it('刷新期间保留已显示的应用，打开详情弹窗不会让列表消失', async () => {
    const wrapper = await mountDetail()
    expect(wrapper.findAll('.app-row')).toHaveLength(1)

    // 刷新还没回来时，原来的应用行仍留在页面上。
    state.slowBatch = true
    await wrapper.find('[data-action="reload-apps"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.app-row')).toHaveLength(1)
    expect(wrapper.find('.list-state').exists()).toBe(false)
    expect(wrapper.find('[data-action="reload-apps"]').attributes('disabled')).toBeDefined()

    await new Promise((resolve) => setTimeout(resolve, 100))
    await flushPromises()

    await wrapper.find('.app-row').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.app-row')).toHaveLength(1)
    // 弹窗只锁滚动，不改 body 定位，背后的页面不发生偏移。
    expect(document.body.style.position).not.toBe('fixed')

    wrapper.unmount()
  })
})
