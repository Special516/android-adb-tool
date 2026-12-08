import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import App from '../src/App.vue'
import { router } from '../src/router'
import type { AdbClient } from '../src/native/adb'

/**
 * 界面按「方法在不在」决定显不显示入口，不按平台判断。
 * 这里给一台「只有基本能力」的客户端，再逐个把能力补上，看入口有没有跟着出现。
 */

const { adb } = vi.hoisted(() => {
  const ok = async () => ({ ok: true, message: '完成' })
  return {
    adb: {
      env: async () => ({ platform: 'android', adb: { available: true, path: '', version: '' }, deviceCount: 1 }),
      devices: async () => [
        { serial: 'PHONE', state: 'device', model: 'TEST-MODEL', product: 'test-device', usable: true, wireless: true },
      ],
      connect: ok,
      disconnect: ok,
      info: async () => ({
        model: 'TEST-MODEL',
        brand: 'TestBrand',
        manufacturer: 'TestBrand',
        device: 'test-device',
        androidVersion: '12',
        sdk: 31,
        buildId: 'TEST',
        abi: 'arm64-v8a',
        serialno: 'PHONE',
        resolution: '1080×2340',
        storage: { totalBytes: 1024, usedBytes: 512, freeBytes: 512 },
        appCount: { third: 1, system: 0 },
      }),
      apps: async () => ['com.example.demo'],
      appMeta: async () => ({
        packageName: 'com.example.demo',
        label: '示例应用',
        icon: null,
        versionName: '1.0',
        versionCode: '1',
        apkPath: '',
      }),
      appDetail: async () => ({
        packageName: 'com.example.demo',
        versionName: '1.0',
        versionCode: '1',
        targetSdk: '31',
        minSdk: '21',
        uid: '10177',
        codePath: '/data/app/x',
        dataDir: '/data/user/0/com.example.demo',
        firstInstallTime: '2026-01-01',
        lastUpdateTime: '2026-01-02',
        enabled: '0',
      }),
      appAction: ok,
      reboot: ok,
      shell: ok,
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

const has = (name: keyof AdbClient) => typeof (adb as Record<string, unknown>)[name] === 'function'

/** 恢复成「只有基本能力」 */
function reset(...names: Array<keyof AdbClient>) {
  for (const name of ['scan', 'enableWireless', 'reauthorize', 'install', 'pushFile', 'pickFile', 'startPull', 'pullStatus'] as const) {
    if (names.includes(name)) continue
    delete (adb as Record<string, unknown>)[name]
  }
}

async function mountDetail() {
  router.push('/device/PHONE')
  await router.isReady()

  const wrapper = mount(App, { global: { plugins: [createPinia(), router] } })
  await flushPromises()
  await flushPromises()
  await flushPromises()
  return wrapper
}

describe('入口跟着能力走', () => {
  beforeEach(async () => {
    reset()
    // 每个用例都从同一台在线设备开始，避免前面的用例把状态改成未授权后串味
    adb.devices = (async () => [
      { serial: 'PHONE', state: 'device', model: 'TEST-MODEL', product: 'test-device', usable: true, wireless: true },
    ]) as never
    router.push('/')
    await router.isReady()
  })

  it('什么附加能力都没有（手机的第一个版本）：不出现安装面板、下载按钮和切换无线按钮', async () => {
    const wrapper = await mountDetail()

    expect(wrapper.text()).toContain('示例应用')
    expect(wrapper.findAll('h2').some((h) => h.text() === '安装应用')).toBe(false)

    await wrapper.find('.app-row').trigger('click')
    await flushPromises()
    const sheet = wrapper.find('.sheet')
    expect(sheet.exists()).toBe(true)
    expect(sheet.findAll('button').some((b) => b.text().includes('下载安装包'))).toBe(false)

    wrapper.unmount()
  })

  it('没有 enableWireless 时，顶部的「有线」只是个标签，不是按钮', async () => {
    adb.devices = (async () => [
      { serial: 'PHONE', state: 'device', model: 'M', product: 'p', usable: true, wireless: false },
    ]) as never

    const wrapper = await mountDetail()
    const pills = wrapper.find('.head-pills')
    expect(pills.text()).toContain('有线')
    expect(pills.findAll('button')).toHaveLength(0)

    wrapper.unmount()
  })

  it('未授权且没有 reauthorize 能力时，只提示不显示按钮', async () => {
    adb.devices = (async () => [
      { serial: 'PHONE', state: 'unauthorized', usable: false, wireless: false },
    ]) as never

    const wrapper = await mountDetail()
    expect(wrapper.text()).toContain('还没授权')
    expect(wrapper.find('[data-action="reauthorize"]').exists()).toBe(false)

    wrapper.unmount()
  })

  it('电脑端未授权时，按钮能重新拉起授权', async () => {
    const reauthorize = vi.fn(async () => ({ ok: true, message: '已重新发起连接' }))
    adb.reauthorize = reauthorize as never
    adb.devices = (async () => [
      { serial: 'PHONE', state: 'unauthorized', usable: false, wireless: false },
    ]) as never

    const wrapper = await mountDetail()
    const button = wrapper.find('[data-action="reauthorize"]')
    expect(button.exists()).toBe(true)

    await button.trigger('click')
    expect(reauthorize).toHaveBeenCalledWith('PHONE')

    wrapper.unmount()
  })

  it('手机端有安装能力时，直接显示选择 APK 安装按钮', async () => {
    const install = vi.fn(async () => ({ ok: true, message: '安装成功' }))
    adb.install = install as never
    adb.pickFile = vi.fn(async () => {}) as never

    const wrapper = await mountDetail()
    expect(wrapper.findAll('h2').some((h) => h.text() === '安装应用')).toBe(true)

    const button = wrapper.find('[data-action="install-apk"]')
    expect(button.text()).toContain('选择 APK 安装')
    // 手机端用系统选择器，不渲染网页的 file input
    expect(wrapper.find('input[type="file"]').exists()).toBe(false)

    await button.trigger('click')
    await flushPromises()
    expect(install).toHaveBeenCalledWith('PHONE', undefined, expect.any(Function))

    wrapper.unmount()
  })

  it('没有 pushFile 能力时不显示「发送文件」', async () => {
    const wrapper = await mountDetail()

    expect(wrapper.find('[data-action="push-file"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('手机上的 Download 目录')

    wrapper.unmount()
  })

  it('快捷操作每个按钮各有一条说明，但不显示轮播指示器', async () => {
    adb.pushFile = vi.fn(async () => ({ ok: true, message: '已发送' })) as never

    const wrapper = await mountDetail()
    const tip = wrapper.find('[data-action="quick-tip"]')

    expect(tip.exists()).toBe(true)
    expect(tip.attributes('data-tips')).toBe('screenshot,files,shell,push-file,reboot')
    expect(tip.attributes('data-tip')).toBe('screenshot')
    expect(tip.text()).toContain('截图')
    expect(wrapper.find('.tip-dot').exists()).toBe(false)
    expect(wrapper.find('.tip-dots').exists()).toBe(false)

    wrapper.unmount()
  })

  it('文件管理按钮进入当前设备的文件页', async () => {
    const wrapper = await mountDetail()

    await wrapper.find('[data-action="files"]').trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/files/PHONE')
    expect(wrapper.text()).toContain('设备目录')

    wrapper.unmount()
  })

  it('文件管理页顶栏返回回到设备详情页，而不是首页', async () => {
    const wrapper = await mountDetail()

    await wrapper.find('[data-action="files"]').trigger('click')
    await flushPromises()
    await wrapper.find('.back-brand').trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/device/PHONE')
    wrapper.unmount()
  })

  it('ADB 命令按钮进入当前设备的命令页', async () => {
    const wrapper = await mountDetail()

    await wrapper.find('[data-action="shell"]').trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/shell/PHONE')
    expect(wrapper.text()).toContain('执行命令')
    wrapper.unmount()
  })

  it('ADB 命令页顶栏返回回到设备详情页，而不是首页', async () => {
    const wrapper = await mountDetail()

    await wrapper.find('[data-action="shell"]').trigger('click')
    await flushPromises()
    await wrapper.find('.back-brand').trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/device/PHONE')
    wrapper.unmount()
  })

  it('快捷操作的按钮区独立于标题行，说明文字另起一行', async () => {
    const wrapper = await mountDetail()

    expect(wrapper.find('.panel-head .tool-row').exists()).toBe(false)
    expect(wrapper.find('.quick-tools').exists()).toBe(true)
    expect(wrapper.find('.quick-tip').exists()).toBe(true)
    wrapper.unmount()
  })

  it('有 pushFile 能力时，选中文件就发送给当前设备', async () => {
    const pushFile = vi.fn(async () => ({ ok: true, message: '已发送到手机：/sdcard/Download/a.txt' }))
    adb.pushFile = pushFile as never

    const wrapper = await mountDetail()
    const button = wrapper.find('[data-action="push-file"]')
    expect(button.exists()).toBe(true)

    const input = wrapper.find('input[type="file"]')
    const file = new File(['hello'], 'a.txt', { type: 'application/octet-stream' })
    Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
    await input.trigger('change')

    expect(pushFile).toHaveBeenCalledWith('PHONE', file, expect.any(Function))
    expect(wrapper.text()).toContain('已发送到手机：/sdcard/Download/a.txt')

    wrapper.unmount()
  })

  it('手机端有自己的文件选择器时，点按钮直接走原生选择，不弹网页 input', async () => {
    const pushFile = vi.fn(async () => ({ ok: true, message: '已发送到手机：/sdcard/Download/a.txt' }))
    adb.pickFile = (async () => {}) as never
    adb.pushFile = pushFile as never

    const wrapper = await mountDetail()
    await wrapper.find('[data-action="push-file"]').trigger('click')

    expect(wrapper.find('input[type="file"]').exists()).toBe(false)
    expect(pushFile).toHaveBeenCalledWith('PHONE', undefined, expect.any(Function))

    wrapper.unmount()
  })

  it('能扫描的手机端，重启确认时告诉用户设备会自动连回来', async () => {
    adb.scan = (async () => []) as never

    const wrapper = await mountDetail()
    await wrapper.find('[data-action="reboot"]').trigger('click')
    await wrapper.findAll('.menu-item')[0].trigger('click')
    await flushPromises()

    expect(wrapper.find('.confirm').text()).toContain('设备开机会自动连回来')
    await wrapper.find('[data-action="confirm-cancel"]').trigger('click')

    wrapper.unmount()
  })

  it('不能自动重连的电脑端，重启确认提醒连接会短暂断开', async () => {
    const wrapper = await mountDetail()
    await wrapper.find('[data-action="reboot"]').trigger('click')
    await wrapper.findAll('.menu-item')[0].trigger('click')
    await flushPromises()

    expect(wrapper.find('.confirm').text()).toContain('设备会短暂断开连接')

    wrapper.unmount()
  })

  it('补上能力后，对应的入口就出现', async () => {
    reset('install', 'startPull', 'pullStatus', 'enableWireless')
    adb.install = (async () => ({ ok: true, message: 'ok' })) as never
    adb.startPull = (async () => ({ jobId: 'j', total: 1 })) as never
    adb.pullStatus = (async () => ({ id: 'j', status: 'done' as const, received: 1, total: 1, message: '' })) as never
    adb.enableWireless = (async () => ({ ok: true, message: 'ok' })) as never

    expect(has('install')).toBe(true)

    const wrapper = await mountDetail()
    expect(wrapper.findAll('h2').some((h) => h.text() === '安装应用')).toBe(true)

    await wrapper.find('.app-row').trigger('click')
    await flushPromises()
    expect(wrapper.find('.sheet').findAll('button').some((b) => b.text().includes('下载安装包'))).toBe(true)

    wrapper.unmount()
  })
})
