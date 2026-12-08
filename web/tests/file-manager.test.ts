import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import FileManager from '../src/pages/FileManager.vue'

vi.mock('../src/composables/confirm', () => ({ confirmDialog: vi.fn(async () => true) }))

const { adb, state } = vi.hoisted(() => ({
  state: {
    calls: [] as string[],
    entries: [
      {
        name: 'Folder A',
        path: '/sdcard/Download/Folder A',
        type: 'dir',
        permissions: 'drwxr-xr-x',
        size: 4096,
        modified: '2026-12-06 16:20',
        owner: 'shell',
        group: 'shell',
      },
      {
        name: 'note.txt',
        path: '/sdcard/Download/note.txt',
        type: 'file',
        permissions: '-rw-r--r--',
        size: 1234,
        modified: '2026-12-06 16:20',
        owner: 'shell',
        group: 'shell',
      },
    ],
  },
  adb: {
    listFiles: async (_serial: string, path: string) => {
      state.calls.push(`list:${path}`)
      return state.entries
    },
    renameFile: async (_serial: string, path: string, name: string) => {
      state.calls.push(`rename:${path}:${name}`)
      return { ok: true, message: '已重命名' }
    },
    deleteFile: async (_serial: string, path: string, recursive: boolean) => {
      state.calls.push(`delete:${path}:${recursive}`)
      return { ok: true, message: '已删除' }
    },
    createDirectory: async (_serial: string, dir: string, name: string) => {
      state.calls.push(`mkdir:${dir}:${name}`)
      return { ok: true, message: '已新建文件夹' }
    },
  },
}))

vi.mock('../src/native/adb', () => ({ adb }))

async function mountPage() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: { template: '<div />' } }],
  })
  router.push('/')
  await router.isReady()

  const wrapper = mount(FileManager, {
    props: { serial: 'test-serial' },
    global: { plugins: [router] },
  })
  await flushPromises()
  await flushPromises()
  return wrapper
}

describe('文件管理页', () => {
  beforeEach(() => {
    state.calls = []
  })

  it('默认列 Download，点目录进入，点文件看详情', async () => {
    const wrapper = await mountPage()

    expect(state.calls).toEqual(['list:/sdcard/Download'])
    expect(wrapper.findAll('[data-action="open-dir"]')).toHaveLength(1)
    expect(wrapper.findAll('[data-action="file-detail"]')).toHaveLength(1)

    await wrapper.find('[data-action="open-dir"]').trigger('click')
    await flushPromises()
    expect(state.calls[1]).toBe('list:/sdcard/Download/Folder A')

    await wrapper.find('[data-action="crumb-1"]').trigger('click')
    await flushPromises()
    expect(state.calls[2]).toBe('list:/sdcard')

    await wrapper.find('[data-action="file-detail"]').trigger('click')
    const detail = wrapper.find('[role="dialog"]')
    expect(detail.text()).toContain('note.txt')
    expect(detail.text()).toContain('权限')
    expect(detail.text()).toContain('1.2 KB')

    wrapper.unmount()
  })

  it('重命名、删除和新建文件夹都会调用对应操作并重新读取目录', async () => {
    const wrapper = await mountPage()

    await wrapper.find('[data-action="rename"]').trigger('click')
    await wrapper.find('[data-action="rename-input"]').setValue('renamed.txt')
    await wrapper.find('[data-action="rename-ok"]').trigger('click')
    await flushPromises()
    expect(state.calls).toContain('rename:/sdcard/Download/Folder A:renamed.txt')
    expect(state.calls.filter((call) => call.startsWith('list:'))).toHaveLength(2)

    await wrapper.find('[data-action="delete"]').trigger('click')
    await flushPromises()
    expect(state.calls).toContain('delete:/sdcard/Download/Folder A:true')

    await wrapper.find('[data-action="open-mkdir"]').trigger('click')
    await wrapper.find('[data-action="mkdir-input"]').setValue('New Folder')
    await wrapper.find('[data-action="mkdir-ok"]').trigger('click')
    await flushPromises()
    expect(state.calls).toContain('mkdir:/sdcard/Download:New Folder')

    wrapper.unmount()
  })
})
