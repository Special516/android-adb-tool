import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { Device, EnvInfo } from '../../shared/types'
import { adb } from '../native/adb'

export const useDeviceStore = defineStore('devices', () => {
  const env = ref<EnvInfo | null>(null)
  const devices = ref<Device[]>([])
  const loading = ref(false)
  const error = ref('')

  let timer: number | null = null
  let subscribers = 0

  async function loadEnv() {
    try {
      env.value = await adb.env()
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
    }
  }

  /** 两次列表内容是否一致。一致就不要替换数组，否则整个列表会被重建并闪烁 */
  function sameDevices(a: Device[], b: Device[]): boolean {
    if (a.length !== b.length) return false
    return a.every((item, index) => {
      const next = b[index]
      return (
        item.serial === next.serial &&
        item.state === next.state &&
        item.model === next.model &&
        item.wireless === next.wireless
      )
    })
  }

  async function refresh(options: { silent?: boolean } = {}) {
    if (!options.silent) loading.value = true
    error.value = ''

    try {
      const next = await adb.devices()
      if (!sameDevices(devices.value, next)) devices.value = next
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
      if (devices.value.length) devices.value = []
    } finally {
      if (!options.silent) loading.value = false
    }
  }

  let booted = false

  async function boot() {
    // 已有数据时只刷新，避免 App 与页面同时挂载造成的重复请求
    if (booted) {
      await refresh()
      return
    }
    booted = true
    // 必须在第一次 await 之前置位，否则界面会先闪一下空状态
    loading.value = true
    await loadEnv()
    await refresh()
  }

  /**
   * 设备状态轮询。属于 store 而不是某个页面，
   * 这样列表页和详情页都能拿到最新的授权 / 在线状态。
   * 用引用计数，避免多个页面重复起定时器。
   */
  function startPolling(interval = 3000) {
    subscribers += 1
    if (timer === null) {
      timer = window.setInterval(() => {
        // 后台轮询不显示 loading，避免每 3 秒闪一下
        refresh({ silent: true })
      }, interval)
    }
  }

  function stopPolling() {
    subscribers = Math.max(0, subscribers - 1)
    if (subscribers === 0 && timer !== null) {
      window.clearInterval(timer)
      timer = null
    }
  }

  return { env, devices, loading, error, boot, refresh, loadEnv, startPolling, stopPolling }
})
