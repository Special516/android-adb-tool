import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import App from '../src/App.vue'
import { router } from '../src/router'

function jsonResponse(data: unknown, status = 200) {
  return {
    ok: status < 400,
    status,
    text: async () => JSON.stringify(data),
  } as Response
}

const ENV_OK = {
  platform: 'darwin',
  adb: { available: true, path: '/tmp/adb', version: '1.0.41' },
  deviceCount: 0,
}

function mockRoutes(handlers: Record<string, () => Response>) {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    for (const [fragment, handler] of Object.entries(handlers)) {
      if (url.includes(fragment)) return handler()
    }
    return jsonResponse({}, 404)
  }) as unknown as typeof fetch
}

describe('界面冒烟测试', () => {
  beforeEach(async () => {
    router.push('/')
    await router.isReady()
  })

  it('没有设备时，首页显示引导步骤和 adb 版本', async () => {
    mockRoutes({
      '/api/env': () => jsonResponse(ENV_OK),
      '/api/devices': () => jsonResponse({ devices: [] }),
    })

    const wrapper = mount(App, { global: { plugins: [createPinia(), router] } })
    await flushPromises()

    expect(wrapper.text()).toContain('ADB工具箱')
    expect(wrapper.text()).toContain('adb 1.0.41')
    expect(wrapper.text()).toContain('还没有检测到设备')
    expect(wrapper.text()).toContain('USB 调试')
  })

  it('有设备时，首页渲染设备卡片', async () => {
    mockRoutes({
      '/api/env': () => jsonResponse({ ...ENV_OK, deviceCount: 1 }),
      '/api/devices': () =>
        jsonResponse({
          devices: [
            {
              serial: 'R58M12345',
              state: 'device',
              model: 'TEST_MODEL',
              product: 'beyond1',
              usable: true,
              wireless: false,
            },
          ],
        }),
    })

    const wrapper = mount(App, { global: { plugins: [createPinia(), router] } })
    await flushPromises()

    expect(wrapper.text()).toContain('TEST_MODEL')
    expect(wrapper.text()).toContain('R58M12345')
    expect(wrapper.text()).toContain('在线')
    expect(wrapper.text()).not.toContain('还没有检测到设备')
  })

  it('首屏扫描设备时显示加载态，不闪空状态', async () => {
    globalThis.fetch = vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch

    router.push('/')
    await router.isReady()

    const wrapper = mount(App, { global: { plugins: [createPinia(), router] } })
    await flushPromises()

    expect(wrapper.text()).toContain('正在扫描已连接设备')
    expect(wrapper.find('.loading-block .spinner').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('还没有检测到设备')

    wrapper.unmount()
  })

  it('读取设备信息时显示加载态', async () => {
    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/info')) return new Promise<Response>(() => {})
      if (url.includes('/apps')) return Promise.resolve(jsonResponse({ packages: [] }))
      if (url.includes('/api/devices')) {
        return Promise.resolve(
          jsonResponse({
            devices: [{ serial: 'SLOW', state: 'device', model: 'TEST_PHONE', usable: true, wireless: false }],
          }),
        )
      }
      return Promise.resolve(jsonResponse(ENV_OK))
    }) as unknown as typeof fetch

    router.push('/device/SLOW')
    await router.isReady()

    const wrapper = mount(App, { global: { plugins: [createPinia(), router] } })
    await flushPromises()

    expect(wrapper.text()).toContain('正在读取设备信息')
    expect(wrapper.find('.loading-block .spinner').exists()).toBe(true)

    wrapper.unmount()
  })

  it('应用操作执行中，按钮显示加载态', async () => {
    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/action')) return new Promise<Response>(() => {})
      if (url.includes('/detail')) {
        return Promise.resolve(
          jsonResponse({
            packageName: 'com.example.demo',
            versionName: '1.0',
            versionCode: '1',
            targetSdk: '30',
            minSdk: '21',
            uid: '10001',
            codePath: '/data/app/x',
            dataDir: '/data/user/0/com.example.demo',
            firstInstallTime: '2026-01-01',
            lastUpdateTime: '2026-01-02',
            enabled: '0',
          }),
        )
      }
      if (url.includes('/meta')) {
        return Promise.resolve(
          jsonResponse({
            packageName: 'com.example.demo',
            label: '示例',
            icon: null,
            versionName: '1.0',
            versionCode: '1',
            apkPath: '',
          }),
        )
      }
      if (url.includes('/apps')) return Promise.resolve(jsonResponse({ packages: ['com.example.demo'] }))
      if (url.includes('/info')) {
        return Promise.resolve(
          jsonResponse({
            model: 'TEST_PHONE',
            brand: 'TestBrand',
            manufacturer: 'TestBrand',
            device: 'test-phone',
            androidVersion: '11',
            sdk: 30,
            buildId: 'RKQ1',
            abi: 'arm64-v8a',
            serialno: 'BUSY',
            resolution: '1080×2340',
            storage: { totalBytes: 1024, usedBytes: 512, freeBytes: 512 },
            appCount: { third: 1, system: 0 },
          }),
        )
      }
      if (url.includes('/api/devices')) {
        return Promise.resolve(
          jsonResponse({
            devices: [{ serial: 'BUSY', state: 'device', model: 'TEST_PHONE', usable: true, wireless: false }],
          }),
        )
      }
      return Promise.resolve(jsonResponse(ENV_OK))
    }) as unknown as typeof fetch

    router.push('/device/BUSY')
    await router.isReady()

    const wrapper = mount(App, { global: { plugins: [createPinia(), router] } })
    await flushPromises()
    await flushPromises()

    await wrapper.find('.app-row').trigger('click')
    await flushPromises()

    const sheet = wrapper.find('.sheet')
    expect(sheet.exists()).toBe(true)

    const startButton = sheet.findAll('button').find((item) => item.text().includes('在设备上启动'))
    expect(startButton).toBeTruthy()
    await startButton?.trigger('click')
    await flushPromises()

    expect(wrapper.find('.sheet-actions .spinner').exists()).toBe(true)

    wrapper.unmount()
  })

  it('下载安装包时显示按字节推进的进度条', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/pull/')) {
        return jsonResponse({ status: 'running', received: 500, total: 1000, message: '正在下载' })
      }
      if (url.includes('/pull')) {
        return jsonResponse({ jobId: 'job-1', total: 1000 })
      }
      if (url.includes('/detail')) {
        return jsonResponse({
          packageName: 'com.example.demo',
          versionName: '1.0',
          versionCode: '1',
          targetSdk: '30',
          minSdk: '21',
          uid: '10001',
          codePath: '/data/app/x',
          dataDir: '/data/user/0/com.example.demo',
          firstInstallTime: '2026-01-01',
          lastUpdateTime: '2026-01-02',
          enabled: '0',
        })
      }
      if (url.includes('/meta')) {
        return jsonResponse({
          packageName: 'com.example.demo',
          label: '示例',
          icon: null,
          versionName: '1.0',
          versionCode: '1',
          apkPath: '',
        })
      }
      if (url.includes('/apps')) return jsonResponse({ packages: ['com.example.demo'] })
      if (url.includes('/info')) {
        return jsonResponse({
          model: 'TEST_PHONE',
          brand: 'TestBrand',
          manufacturer: 'TestBrand',
          device: 'test-phone',
          androidVersion: '11',
          sdk: 30,
          buildId: 'RKQ1',
          abi: 'arm64-v8a',
          serialno: 'PULL',
          resolution: '1080×2340',
          storage: { totalBytes: 1024, usedBytes: 512, freeBytes: 512 },
          appCount: { third: 1, system: 0 },
        })
      }
      if (url.includes('/api/devices')) {
        return jsonResponse({
          devices: [{ serial: 'PULL', state: 'device', model: 'TEST_PHONE', usable: true, wireless: false }],
        })
      }
      return jsonResponse(ENV_OK)
    }) as unknown as typeof fetch

    router.push('/device/PULL')
    await router.isReady()

    const wrapper = mount(App, { global: { plugins: [createPinia(), router] } })
    await flushPromises()
    await flushPromises()

    await wrapper.find('.app-row').trigger('click')
    await flushPromises()

    const sheet = wrapper.find('.sheet')
    const pullButton = sheet.findAll('button').find((item) => item.text().includes('下载安装包'))
    expect(pullButton).toBeTruthy()

    await pullButton?.trigger('click')
    await flushPromises()

    await vi.advanceTimersByTimeAsync(400)
    await flushPromises()

    expect(wrapper.find('.pull-block').exists()).toBe(true)
    expect(wrapper.find('.pull-block').text()).toContain('50%')
    expect(wrapper.find('.pull-block .bar i').attributes('style')).toContain('width: 50%')

    wrapper.unmount()
    vi.useRealTimers()
  })

  it('截图在弹窗里显示，页面不展示图片，可保存到相册', async () => {
    const saveCalls: string[] = []

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/shot/save')) {
        saveCalls.push(String(init?.body ?? ''))
        return jsonResponse({ ok: true, message: '已保存到相册：/Users/me/Pictures/ADB截图/x.png', path: '/Users/me/Pictures/ADB截图/x.png' })
      }
      if (url.includes('/screenshot')) {
        return jsonResponse({
          url: '/shots/a.png',
          path: '/abs/shots/a.png',
          width: 1080,
          height: 2340,
          size: 3226018,
          capturedAt: Date.now(),
        })
      }
      if (url.includes('/apps')) return jsonResponse({ packages: [] })
      if (url.includes('/info')) {
        return jsonResponse({
          model: 'TEST_PHONE',
          brand: 'TestBrand',
          manufacturer: 'TestBrand',
          device: 'test-phone',
          androidVersion: '11',
          sdk: 30,
          buildId: 'RKQ1',
          abi: 'arm64-v8a',
          serialno: 'SHOT',
          resolution: '1080×2340',
          storage: { totalBytes: 1024, usedBytes: 512, freeBytes: 512 },
          appCount: { third: 0, system: 0 },
        })
      }
      if (url.includes('/api/devices')) {
        return jsonResponse({
          devices: [{ serial: 'SHOT', state: 'device', model: 'TEST_PHONE', usable: true, wireless: false }],
        })
      }
      return jsonResponse(ENV_OK)
    }) as unknown as typeof fetch

    router.push('/device/SHOT')
    await router.isReady()

    const wrapper = mount(App, { global: { plugins: [createPinia(), router] } })
    await flushPromises()

    // 抓图前：页面上没有图片
    expect(wrapper.find('img[alt="设备屏幕截图"]').exists()).toBe(false)

    await wrapper.find('[data-action="screenshot"]').trigger('click')
    await flushPromises()

    const modal = wrapper.find('.shot-modal')
    expect(modal.exists()).toBe(true)
    expect(modal.text()).toContain('1080 × 2340')
    expect(modal.text()).toContain('文件大小')
    expect(modal.find('img').attributes('src')).toBe('/shots/a.png')

    // 弹窗打开后，页面本身仍然没有截图图片
    expect(wrapper.find('.panel img').exists()).toBe(false)

    const saveButton = modal.findAll('button').find((item) => item.text().includes('保存到相册'))
    expect(saveButton).toBeTruthy()
    await saveButton?.trigger('click')
    await flushPromises()

    expect(saveCalls.length).toBe(1)
    expect(saveCalls[0]).toContain('/abs/shots/a.png')
    expect(wrapper.find('.shot-modal').text()).toContain('已保存到相册')

    wrapper.unmount()
  })

  it('快捷操作里的高级重启能选三种模式并调用接口', async () => {
    const rebootCalls: string[] = []

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/reboot')) {
        rebootCalls.push(String(init?.body ?? ''))
        return jsonResponse({ ok: true, message: '正在重启到 Recovery' })
      }
      if (url.includes('/apps')) return jsonResponse({ packages: [] })
      if (url.includes('/info')) {
        return jsonResponse({
          model: 'TEST_PHONE',
          brand: 'TestBrand',
          manufacturer: 'TestBrand',
          device: 'test-phone',
          androidVersion: '11',
          sdk: 30,
          buildId: 'RKQ1',
          abi: 'arm64-v8a',
          serialno: 'POWER',
          resolution: '1080×2340',
          storage: { totalBytes: 1024, usedBytes: 512, freeBytes: 512 },
          appCount: { third: 0, system: 0 },
        })
      }
      if (url.includes('/api/devices')) {
        return jsonResponse({
          devices: [{ serial: 'POWER', state: 'device', model: 'TEST_PHONE', usable: true, wireless: false }],
        })
      }
      return jsonResponse(ENV_OK)
    }) as unknown as typeof fetch

    // 反向断言：不许再出现安卓原生的确认弹窗
    const nativeConfirm = vi.spyOn(window, 'confirm')

    router.push('/device/POWER')
    await router.isReady()

    const wrapper = mount(App, { global: { plugins: [createPinia(), router] } })
    await flushPromises()

    const rebootCallsBefore = rebootCalls.length
    await wrapper.find('[data-action="reboot"]').trigger('click')

    const items = wrapper.findAll('.menu-item')
    expect(items.length).toBe(3)
    const menuText = wrapper.find('.menu').text()
    expect(menuText).toContain('正常重启')
    expect(menuText).toContain('Recovery')
    expect(menuText).toContain('Fastboot')

    // 选了模式只弹出确认框，不能直接发请求
    await items[1].trigger('click')
    await flushPromises()

    const dialog = wrapper.find('.confirm')
    expect(dialog.exists()).toBe(true)
    expect(dialog.text()).toContain('重启到 Recovery？')
    expect(rebootCalls.length).toBe(rebootCallsBefore)
    // 弹窗打开时，底下的页面不能跟着手指滚（不改 overflow，免得 WebView 把背景弹回顶部）
    const blocked = new Event('touchmove', { bubbles: true, cancelable: true })
    document.body.dispatchEvent(blocked)
    expect(blocked.defaultPrevented).toBe(true)

    // 取消：关掉弹窗，不重启
    await wrapper.find('[data-action="confirm-cancel"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.confirm').exists()).toBe(false)
    expect(rebootCalls.length).toBe(rebootCallsBefore)
    const released = new Event('touchmove', { bubbles: true, cancelable: true })
    document.body.dispatchEvent(released)
    expect(released.defaultPrevented).toBe(false)

    // 再来一次并确认
    await wrapper.find('[data-action="reboot"]').trigger('click')
    await wrapper.findAll('.menu-item')[1].trigger('click')
    await flushPromises()
    await wrapper.find('[data-action="confirm-ok"]').trigger('click')
    await flushPromises()

    expect(nativeConfirm).not.toHaveBeenCalled()
    expect(rebootCalls.some((body) => body.includes('"recovery"'))).toBe(true)

    nativeConfirm.mockRestore()
  })

  it('顶部标签区分有线与无线连接方式，不再单独占一块面板', async () => {
    const infoFixture = (serial: string) =>
      jsonResponse({
        model: 'TEST_PHONE',
        brand: 'TestBrand',
        manufacturer: 'TestBrand',
        device: 'test-phone',
        androidVersion: '11',
        sdk: 30,
        buildId: 'RKQ1',
        abi: 'arm64-v8a',
        serialno: serial,
        resolution: '1080×2340',
        storage: { totalBytes: 1024, usedBytes: 512, freeBytes: 512 },
        appCount: { third: 0, system: 0 },
      })

    const mountWith = async (serial: string, wireless: boolean) => {
      mockRoutes({
        '/apps': () => jsonResponse({ packages: [] }),
        '/info': () => infoFixture(serial),
        '/api/devices': () =>
          jsonResponse({
            devices: [{ serial, state: 'device', model: 'TEST_PHONE', usable: true, wireless }],
          }),
        '/api/env': () => jsonResponse(ENV_OK),
      })

      router.push(`/device/${serial}`)
      await router.isReady()

      const wrapper = mount(App, { global: { plugins: [createPinia(), router] } })
      await flushPromises()
      return wrapper
    }

    const wired = await mountWith('WIRED', false)
    expect(wired.find('.head-pills').exists()).toBe(true)
    expect(wired.find('.head-pills').text()).toContain('有线')
    expect(wired.text()).not.toContain('开启无线调试')
    wired.unmount()

    const wireless = await mountWith('WIRELESS', true)
    expect(wireless.find('.head-pills').text()).toContain('无线')
    wireless.unmount()
  })

  it('加载应用列表时保留固定高度容器并显示 loading 图标', async () => {
    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/apps')) return new Promise<Response>(() => {})
      if (url.includes('/info')) {
        return Promise.resolve(
          jsonResponse({
            model: 'TEST_PHONE',
            brand: 'TestBrand',
            manufacturer: 'TestBrand',
            device: 'test-phone',
            androidVersion: '11',
            sdk: 30,
            buildId: 'RKQ1',
            abi: 'arm64-v8a',
            serialno: 'LOADING',
            resolution: '1080×2340',
            storage: { totalBytes: 1024, usedBytes: 512, freeBytes: 512 },
            appCount: { third: 0, system: 0 },
          }),
        )
      }
      if (url.includes('/api/devices')) {
        return Promise.resolve(
          jsonResponse({
            devices: [{ serial: 'LOADING', state: 'device', model: 'TEST_PHONE', usable: true, wireless: false }],
          }),
        )
      }
      return Promise.resolve(jsonResponse(ENV_OK))
    }) as unknown as typeof fetch

    router.push('/device/LOADING')
    await router.isReady()

    const wrapper = mount(App, { global: { plugins: [createPinia(), router] } })
    await flushPromises()

    // 加载中：容器仍然占位，不会因为内容为空而塌陷导致页面抖动
    expect(wrapper.find('.app-list-wrap').exists()).toBe(true)
    expect(wrapper.find('.spinner').exists()).toBe(true)
    expect(wrapper.text()).toContain('正在读取应用列表')
  })

  it('应用列表显示应用名和包名，拿不到图标时用默认安卓图标', async () => {
    mockRoutes({
      '/apps/com.tencent.mm/meta': () =>
        jsonResponse({
          packageName: 'com.tencent.mm',
          label: '微信',
          icon: 'data:image/png;base64,AAAA',
          versionName: '8.0.80',
          versionCode: '3220',
          apkPath: '',
        }),
      '/apps/unknown.app/meta': () => jsonResponse({ ok: false, message: '找不到这个应用的安装包' }, 500),
      '/apps': () => jsonResponse({ packages: ['com.tencent.mm', 'unknown.app'] }),
      '/info': () =>
        jsonResponse({
          model: 'TEST_PHONE',
          brand: 'TestBrand',
          manufacturer: 'TestBrand',
          device: 'test-phone',
          androidVersion: '11',
          sdk: 30,
          buildId: 'RKQ1',
          abi: 'arm64-v8a',
          serialno: 'APPS',
          resolution: '1080×2340',
          storage: { totalBytes: 1024, usedBytes: 512, freeBytes: 512 },
          appCount: { third: 2, system: 0 },
        }),
      '/api/devices': () =>
        jsonResponse({
          devices: [{ serial: 'APPS', state: 'device', model: 'TEST_PHONE', usable: true, wireless: false }],
        }),
      '/api/env': () => jsonResponse(ENV_OK),
    })

    router.push('/device/APPS')
    await router.isReady()

    const wrapper = mount(App, { global: { plugins: [createPinia(), router] } })
    await flushPromises()
    await flushPromises()
    await flushPromises()

    const text = wrapper.text()
    expect(text).toContain('微信')
    expect(text).toContain('com.tencent.mm')
    // 解析失败时回退显示包名
    expect(text).toContain('unknown.app')

    const icons = wrapper.findAll('img.app-icon')
    expect(icons.length).toBe(2)
    expect(icons[0].attributes('src')).toContain('base64')
    expect(icons[1].attributes('src')).toContain('data:image/svg+xml')

    // 点正常的图标和点名称一样打开详情弹窗
    await icons[0].trigger('click')
    await flushPromises()
    expect(wrapper.find('.overlay').exists()).toBe(true)
    expect(wrapper.find('.overlay').text()).toContain('com.tencent.mm')
  })

  it('在手机上点授权后，顶部状态自动从「未授权」变成「在线」', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })

    let authorized = false

    mockRoutes({
      '/info': () =>
        authorized
          ? jsonResponse({
              model: 'TEST_PHONE',
              brand: 'TestBrand',
              manufacturer: 'TestBrand',
              device: 'test-phone',
              androidVersion: '11',
              sdk: 30,
              buildId: 'RKQ1',
              abi: 'arm64-v8a',
              serialno: 'SYNC',
              resolution: '1080×2340',
              storage: { totalBytes: 1024, usedBytes: 512, freeBytes: 512 },
              appCount: { third: 1, system: 2 },
            })
          : jsonResponse({ ok: false, message: '设备未授权' }, 500),
      '/apps': () => jsonResponse({ packages: authorized ? ['com.example.demo'] : [] }),
      '/api/devices': () =>
        jsonResponse({
          devices: [
            {
              serial: 'SYNC',
              state: authorized ? 'device' : 'unauthorized',
              model: 'TEST_PHONE',
              usable: authorized,
              wireless: false,
            },
          ],
        }),
      '/api/env': () => jsonResponse(ENV_OK),
    })

    router.push('/device/SYNC')
    await router.isReady()

    const wrapper = mount(App, { global: { plugins: [createPinia(), router] } })
    await flushPromises()

    expect(wrapper.text()).toContain('未授权')

    authorized = true
    await vi.advanceTimersByTimeAsync(3200)
    await flushPromises()

    expect(wrapper.text()).toContain('在线')
    expect(wrapper.text()).not.toContain('未授权')
    expect(wrapper.text()).toContain('com.example.demo')

    wrapper.unmount()
    vi.useRealTimers()
  })

  it('设备详情页在读取失败时显示中文错误，而不是白屏', async () => {
    mockRoutes({
      '/info': () => jsonResponse({ ok: false, message: '设备未连接：请检查数据线或网络连接' }, 500),
      '/apps': () => jsonResponse({ ok: false, message: '设备未连接' }, 500),
      '/api/devices': () =>
        jsonResponse({
          devices: [{ serial: 'FAKE', state: 'offline', model: null, usable: false, wireless: false }],
        }),
      '/api/env': () => jsonResponse(ENV_OK),
    })

    router.push('/device/FAKE')
    await router.isReady()

    const wrapper = mount(App, { global: { plugins: [createPinia(), router] } })
    await flushPromises()

    expect(wrapper.text()).toContain('FAKE')
    expect(wrapper.text()).toContain('设备信息')
    expect(wrapper.text()).toContain('已安装应用')
    expect(wrapper.text()).toContain('设备未连接')
  })
})
