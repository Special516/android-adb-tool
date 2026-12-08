import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import ShellCommand from '../src/pages/ShellCommand.vue'

const shell = vi.hoisted(() => vi.fn())
vi.mock('../src/native/adb', () => ({ adb: { shell } }))

describe('ADB 命令页', () => {
  it('输入命令执行后展示输出和退出码', async () => {
    shell.mockReset().mockResolvedValue({ stdout: '1920x1080', stderr: '', code: 0 })
    const wrapper = mount(ShellCommand, { props: { serial: 'TEST' } })

    await wrapper.find('[data-action="shell-input"]').setValue('wm size')
    await wrapper.find('[data-action="shell-run"]').trigger('click')
    await flushPromises()

    expect(shell).toHaveBeenCalledWith('TEST', 'wm size')
    expect(wrapper.find('[data-action="shell-output"]').text()).toBe('1920x1080')
    expect(wrapper.text()).toContain('退出码 0')
    wrapper.unmount()
  })

  it('命令写到 stderr 时也要显示出来', async () => {
    shell.mockReset().mockResolvedValue({ stdout: '', stderr: 'Permission denied', code: 1 })
    const wrapper = mount(ShellCommand, { props: { serial: 'TEST' } })

    await wrapper.find('[data-action="shell-run"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-action="shell-error"]').text()).toBe('Permission denied')
    expect(wrapper.text()).toContain('退出码 1')
    wrapper.unmount()
  })

  it('原生层直接报错时给出提示，不当成执行成功', async () => {
    shell.mockReset().mockRejectedValue(new Error('设备连接已断开'))
    const wrapper = mount(ShellCommand, { props: { serial: 'TEST' } })

    await wrapper.find('[data-action="shell-run"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-action="shell-message"]').text()).toContain('设备连接已断开')
    expect(wrapper.text()).not.toContain('退出码')
    wrapper.unmount()
  })
})
