import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import App from '../src/App.vue'
import { router } from '../src/router'

const serial = '192.168.1.5:5555'
const detailPath = `/device/${encodeURIComponent(serial)}`

const { adb, state } = vi.hoisted(() => {
  const ok = async () => ({ ok: true, message: '完成' })
  return {
    state: { appsCalls: 0 },
    adb: {
      env: async () => ({ platform: 'android', adb: { available: true, path: '', version: '' }, deviceCount: 1 }),
      devices: async () => [
        { serial: '192.168.1.5:5555', state: 'device', model: 'TEST', product: 'test-device', usable: true, wireless: true },
      ],
      info: async () => ({ brand: 'TestBrand', model: 'TEST', serialno: '192.168.1.5:5555' }),
      apps: async () => {
        state.appsCalls += 1
        return ['com.example.demo']
      },
      appMeta: async (_serial: string, pkg: string) => ({
        packageName: pkg,
        label: '示例应用',
        icon: null,
        versionName: '1.0',
        versionCode: '1',
        apkPath: '',
      }),
      appDetail: async () => ({
        packageName: 'com.example.demo',
        versionName: '1.0',
        targetSdk: '33',
        uid: '10032',
        codePath: '/data/app/demo.apk',
        dataDir: '/data/user/0/com.example.demo',
        firstInstallTime: '2026-01-01',
        lastUpdateTime: '2026-01-02',
        enabled: '1',
      }),
      appAction: ok,
      reboot: ok,
      shell: async () => ({ stdout: '', stderr: '', code: 0 }),
      listFiles: async () => [],
      renameFile: ok,
      deleteFile: ok,
      createDirectory: ok,
      screenshot: async () => ({ url: 'x.png', path: '/x.png', width: 1, height: 1, size: 1, capturedAt: 0 }),
      saveShot: ok,
    } as unknown as Record<string, unknown>,
  }
})

vi.mock('../src/native/adb', () => ({ adb }))

beforeEach(async () => {
  state.appsCalls = 0
  await router.push('/')
  await router.isReady()
})

describe('子页面返回详情页', () => {
  it('从文件管理返回时复用详情页缓存，不重新读取应用列表', async () => {
    await router.push(detailPath)
    await router.isReady()

    const wrapper = mount(App, { global: { plugins: [createPinia(), router] } })
    await flushPromises()
    expect(state.appsCalls).toBe(1)

    await wrapper.find('[data-action="files"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe(`/files/${encodeURIComponent(serial)}`)

    await wrapper.find('.back-brand').trigger('click')
    await flushPromises()

    expect(state.appsCalls).toBe(1)
    expect(router.currentRoute.value.path).toBe(detailPath)
    expect(wrapper.text()).toContain('示例应用')
    wrapper.unmount()
  })

  it('从 ADB 命令页返回时复用详情页缓存，不重新读取应用列表', async () => {
    await router.push(detailPath)
    await router.isReady()

    const wrapper = mount(App, { global: { plugins: [createPinia(), router] } })
    await flushPromises()
    expect(state.appsCalls).toBe(1)

    await wrapper.find('[data-action="shell"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe(`/shell/${encodeURIComponent(serial)}`)

    await wrapper.find('.back-brand').trigger('click')
    await flushPromises()

    expect(state.appsCalls).toBe(1)
    expect(router.currentRoute.value.path).toBe(detailPath)
    expect(wrapper.text()).toContain('示例应用')
    wrapper.unmount()
  })
})
