<script setup lang="ts">
import { computed, nextTick, onActivated, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { AppMeta, AppScope, DeviceInfo, ScreenshotResult } from '../../shared/types'
import { RebootMode } from '../../shared/types'
import AppSheet from '../components/AppSheet.vue'
import ShotModal from '../components/ShotModal.vue'
import SpinnerIcon from '../components/SpinnerIcon.vue'
import TipTicker from '../components/TipTicker.vue'
import { registerLayer } from '../composables/back'
import { confirmDialog } from '../composables/confirm'
import { createTipRotator } from '../composables/tips'
import { adb } from '../native/adb'
import { useDeviceStore } from '../stores/devices'
import { formatBytes, stateLabel, stateTone } from '../utils/format'
import { FALLBACK_ICON } from '../utils/icon'

const props = defineProps<{ serial: string }>()
const router = useRouter()
const store = useDeviceStore()

// 能力决定显示什么，而不是判断平台
/** 电脑端才有：手机端要接系统文件选择器 */
const canInstall = typeof adb.install === 'function'
// 切换无线调试只有电脑端能做：手机端连的本来就是网络，点了也不该是个没反应的按钮
const canEnableWireless = typeof adb.enableWireless === 'function'
// 只有电脑端能让 adb server 重新握手，把设备上的授权弹窗再弹一次
const canReauthorize = typeof adb.reauthorize === 'function'
// 发送电脑上的文件也是电脑端专属：手机端没有系统文件选择器
const canPushFile = typeof adb.pushFile === 'function'
// 手机端用系统文件选择器，不要再去点网页里的隐藏 input
const nativePicker = typeof adb.pickFile === 'function'
/** 手机端才有。手机端断线后原生层会自己重连，电脑端不会——提示文案不能说同一句话 */
const autoReconnects = typeof adb.scan === 'function'

const info = ref<DeviceInfo | null>(null)
const infoError = ref('')
const loadingInfo = ref(false)

const scope = ref<'third' | 'system'>('third')
const packages = ref<string[]>([])
const appsError = ref('')
const loadingApps = ref(false)
// 已有列表时刷新不切到加载态，避免弹窗背后的列表整块消失。
const refreshingApps = ref(false)
const keyword = ref('')

const metas = ref<Record<string, AppMeta>>({})
const iconStates = ref<Record<string, 'loading' | 'done' | 'failed'>>({})

// helper 读取一次要推送 APK 并跑 app_process，切分类时直接复用上次结果。
// 按分类各存一份，切回来时连包名、名称、图标一起还原；只有刷新或应用变更才重读。
type AppListCache = {
  packages: string[]
  metas: Record<string, AppMeta>
  iconStates: Record<string, 'loading' | 'done' | 'failed'>
}
const appsCache = new Map<AppScope, AppListCache>()

function saveAppsCache(target: AppScope, scopePackages: string[]) {
  const metasForScope: Record<string, AppMeta> = {}
  const statesForScope: Record<string, 'loading' | 'done' | 'failed'> = {}
  for (const pkg of scopePackages) {
    if (metas.value[pkg]) metasForScope[pkg] = metas.value[pkg]
    const state = iconStates.value[pkg]
    // 未完成的图标不进缓存，切回来时显示兜底图标而不是卡在 loading。
    if (state && state !== 'loading') statesForScope[pkg] = state
  }
  appsCache.set(target, { packages: [...scopePackages], metas: metasForScope, iconStates: statesForScope })
}

function applyAppsCache(entry: AppListCache) {
  packages.value = [...entry.packages]
  // 两个分类共用同一份名称/图标表，切回来时把对面的数据也带上，搜索不会漏。
  metas.value = { ...metas.value, ...entry.metas }
  iconStates.value = { ...iconStates.value, ...entry.iconStates }
  appsError.value = ''
  loadingApps.value = false
}

const sheetPkg = ref('')
let sheetScrollY = 0
const listRef = ref<HTMLElement | null>(null)

let activeLoads = 0
// 电脑端 adb 可并行处理多个图标；手机端原生桥会串行执行，保持较小队列避免堆积。
const helperMode = typeof adb.scan === 'function'
const MAX_LOADS = helperMode ? 2 : 6
const INITIAL_APP_COUNT = 10
const queue: string[] = []
let appsLoadToken = 0
let detailReady = false

const shot = ref<ScreenshotResult | null>(null)
const shooting = ref(false)
const shotOpen = ref(false)

const pushInput = ref<HTMLInputElement | null>(null)
const pushing = ref(false)
const pushPercent = ref(0)

const rebootOpen = ref(false)
const rebooting = ref('')

const REBOOT_OPTIONS: ReadonlyArray<{ mode: RebootMode; label: string; desc: string }> = [
  { mode: 'system', label: '正常重启', desc: '重启回到系统' },
  { mode: 'recovery', label: '重启到 Recovery', desc: '恢复模式，调试连接会断开' },
  { mode: 'bootloader', label: '重启到 Fastboot', desc: '刷机模式，调试连接会断开' },
]

/** 快捷操作一次只显示一条说明，隔几秒换下一条；每个按钮都有自己那条 */
type QuickTip = { action: 'screenshot' | 'files' | 'shell' | 'push-file' | 'reboot'; text: string }
const QUICK_TIPS: ReadonlyArray<QuickTip> = [
  { action: 'screenshot', text: '点「截图」抓一张当前屏幕，弹窗里可预览并保存到相册。' },
  { action: 'files', text: '点「文件管理」浏览设备目录，查看文件信息，还能重命名或删除。' },
  { action: 'shell', text: '点「ADB 命令」直接执行 shell 命令，查看输出和退出码。' },
  { action: 'push-file', text: '点「发送文件」把选中的文件放到目标设备的 Download 目录。' },
  { action: 'reboot', text: '点「重启」展开菜单，可选正常重启、Recovery 或 Fastboot。' },
]
const tips = computed(() => QUICK_TIPS.filter((tip) => tip.action !== 'push-file' || canPushFile))
const tipActions = computed(() => tips.value.map((item) => item.action).join(','))
const tip = createTipRotator(() => tips.value.length)
const currentTip = computed(() => tips.value[tip.index.value] ?? tips.value[0])

const enabling = ref(false)
const reauthorizing = ref(false)

const file = ref<File | null>(null)
const installing = ref(false)
const progress = ref(0)
const installMsg = ref('')

const toast = ref('')
let toastTimer: number | undefined

const device = computed(() => store.devices.find((item) => item.serial === props.serial))
const state = computed(() => device.value?.state ?? 'unknown')
const online = computed(() => state.value === 'device')
/** 未授权 / 没权限 / 掉线时都允许重试握手，弹窗只在设备上出现 */
const canRetryAuth = computed(
  () => canReauthorize && ['unauthorized', 'no permissions', 'offline'].includes(state.value),
)
/** 顶栏只反映设备信息读取；应用列表有自己的刷新按钮和 loading 状态 */
const reloading = computed(() => loadingInfo.value)

const infoRows = computed<Array<[string, string]>>(() => {
  const value = info.value
  if (!value) return []
  return [
    ['品牌', value.brand || '—'],
    ['型号', value.model || '—'],
    ['设备代号', value.device || '—'],
    ['Android 版本', value.androidVersion ? `${value.androidVersion}（API ${value.sdk ?? '?'}）` : '—'],
    ['系统构建', value.buildId || '—'],
    ['CPU 架构', value.abi || '—'],
    ['分辨率', value.resolution],
    ['序列号', value.serialno],
    ['存储占用', value.storage ? `${formatBytes(value.storage.usedBytes)} / ${formatBytes(value.storage.totalBytes)}` : '—'],
    ['剩余空间', value.storage ? formatBytes(value.storage.freeBytes) : '—'],
    ['应用数量', `第三方 ${value.appCount?.third ?? 0} · 系统 ${value.appCount?.system ?? 0}`],
  ]
})

const filtered = computed(() => {
  const key = keyword.value.trim().toLowerCase()
  if (!key) return packages.value
  return packages.value.filter((pkg) => {
    if (pkg.toLowerCase().includes(key)) return true
    const meta = metas.value[pkg]
    return meta ? meta.label.toLowerCase().includes(key) : false
  })
})

function notify(message: string) {
  toast.value = message
  if (toastTimer) window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    toast.value = ''
  }, 3500)
}

async function copyPkg(pkg: string) {
  try {
    await navigator.clipboard.writeText(pkg)
    notify(`已复制 ${pkg}`)
  } catch {
    const area = document.createElement('textarea')
    area.value = pkg
    document.body.appendChild(area)
    area.select()
    document.execCommand('copy')
    document.body.removeChild(area)
    notify('已复制包名')
  }
}

function enqueueMeta(pkg: string) {
  if (iconStates.value[pkg] || queue.includes(pkg)) return
  queue.push(pkg)
  void pump()
}

function mergeMeta(pkg: string, meta: AppMeta) {
  const current = metas.value[pkg]
  metas.value[pkg] = {
    ...current,
    ...meta,
    // 批量名称读取不带图标，不能把已经加载好的图标清掉。
    icon: meta.icon ?? current?.icon ?? null,
  }
}

async function pump() {
  while (activeLoads < MAX_LOADS && queue.length) {
    const pkg = queue.shift() as string
    activeLoads += 1
    readMeta(pkg, false)
      .finally(() => {
        activeLoads -= 1
        void pump()
      })
  }
}

async function readMeta(pkg: string, force: boolean, token = appsLoadToken) {
  iconStates.value[pkg] = 'loading'
  try {
    const meta = await adb.appMeta(props.serial, pkg, force)
    if (token !== appsLoadToken) return
    mergeMeta(pkg, meta)
    iconStates.value[pkg] = 'done'
  } catch {
    if (token !== appsLoadToken) return
    metas.value[pkg] ??= { packageName: pkg, label: pkg, icon: null, versionName: '', versionCode: '', apkPath: '' }
    iconStates.value[pkg] = 'failed'
  }
}

async function loadMetaBatch(token: number, packages: string[], force: boolean) {
  if (token !== appsLoadToken || !packages.length) return
  const todo = packages.filter((pkg) => !iconStates.value[pkg])
  todo.forEach((pkg) => { iconStates.value[pkg] = 'loading' })
  let cursor = 0
  const worker = async () => {
    while (cursor < todo.length && token === appsLoadToken) {
      const pkg = todo[cursor++]
      await readMeta(pkg, force, token)
    }
  }
  await Promise.all(Array.from({ length: Math.min(MAX_LOADS, todo.length) }, worker))
}

/** 图标读取失败时点图标是重试；其他时候点击冒泡到整行，和点名称一样打开详情 */
function onIconClick(event: MouseEvent, pkg: string) {
  if (iconStates.value[pkg] !== 'failed') return
  event.stopPropagation()
  retryIcon(pkg)
}

function retryIcon(pkg: string) {
  delete iconStates.value[pkg]
  enqueueMeta(pkg)
}

function openSheet(pkg: string) {
  sheetScrollY = window.scrollY || document.documentElement.scrollTop || 0
  sheetPkg.value = pkg
}

function closeSheet() {
  sheetPkg.value = ''
  const restore = () => window.scrollTo(0, sheetScrollY)
  if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(restore)
  else window.setTimeout(restore, 0)
}

async function loadInfo() {
  loadingInfo.value = true
  infoError.value = ''
  try {
    info.value = await adb.info(props.serial)
  } catch (err) {
    infoError.value = err instanceof Error ? err.message : String(err)
    info.value = null
  } finally {
    loadingInfo.value = false
  }
}

async function loadApps(force = false) {
  const token = ++appsLoadToken
  const target = scope.value
  queue.length = 0
  // 上一轮请求会因 token 失效而停止写入；未完成项必须重新放回本轮队列。
  for (const pkg of Object.keys(iconStates.value)) {
    if (iconStates.value[pkg] === 'loading') delete iconStates.value[pkg]
  }
  if (!force) {
    const cached = appsCache.get(target)
    if (cached) {
      applyAppsCache(cached)
      return
    }
  }
  // 手动刷新时列表还在，就保持显示，按钮转圈即可；只有首次读取才换成加载态。
  const keepList = force && packages.value.length > 0
  refreshingApps.value = keepList
  if (!keepList) loadingApps.value = true
  appsError.value = ''
  try {
    let batchPackages: string[]
    let thirdPackages: string[] | undefined
    let systemPackages: string[] | undefined
    if (helperMode) {
      // helper 一次就读全部应用：两个分类的包名都取回来，只跑一次读取，
      // 之后切换分类直接用缓存，不再反复推 APK 和起 app_process。
      const [third, system] = await Promise.all([
        adb.apps(props.serial, 'third'),
        adb.apps(props.serial, 'system'),
      ])
      if (token !== appsLoadToken) return
      thirdPackages = third
      systemPackages = system
      packages.value = target === 'third' ? third : system
      batchPackages = [...third, ...system]
    } else {
      packages.value = await adb.apps(props.serial, target)
      if (token !== appsLoadToken) return
      batchPackages = packages.value
    }
    // 包名一经拿到就把应用行渲染出来；名称、图标在后台补齐。
    // 原生桥是单线程的，等完整元数据（helper + 整批图标）再显示会让整页卡好几秒。
    loadingApps.value = false
    refreshingApps.value = true
    await nextTick()

    const active = new Set(batchPackages)
    for (const pkg of Object.keys(metas.value)) if (!active.has(pkg)) delete metas.value[pkg]
    for (const pkg of Object.keys(iconStates.value)) if (!active.has(pkg)) delete iconStates.value[pkg]
    if (force) {
      // 刷新只更新缺失项，保留已完成的名称和图标缓存。
      for (const pkg of batchPackages) {
        if (iconStates.value[pkg] === 'failed') delete iconStates.value[pkg]
      }
    }
    if (adb.appMetaBatch) {
      // helper 先返回名称，图标在后台整批读取；列表已经渲染，这里只是回填数据。
      const batch = await adb.appMetaBatch(props.serial, batchPackages, force)
      if (token !== appsLoadToken) return
      if (Array.isArray(batch)) {
        for (const meta of batch) {
          mergeMeta(meta.packageName, meta)
          if (meta.icon) iconStates.value[meta.packageName] = 'done'
        }
        // 兼容 helper 不返回图标或旧客户端批量接口只返回名称的情况。
        const missingIcons = batchPackages.filter((pkg) => !metas.value[pkg]?.icon)
        if (missingIcons.length) await loadMetaBatch(token, missingIcons, force)
      } else {
        await loadMetaBatch(token, batchPackages, force)
      }
    } else {
      const labelPackages = [...packages.value]
      const priorityPackages = labelPackages.slice(0, INITIAL_APP_COUNT)
      const remainingPackages = labelPackages.slice(INITIAL_APP_COUNT)
      void loadMetaBatch(token, priorityPackages, force).then(() => loadMetaBatch(token, remainingPackages, force))
    }
    refreshingApps.value = false
    if (token === appsLoadToken) {
      if (helperMode && thirdPackages && systemPackages) {
        saveAppsCache('third', thirdPackages)
        saveAppsCache('system', systemPackages)
      } else {
        saveAppsCache(target, packages.value)
      }
    }
    return
  } catch (err) {
    if (token !== appsLoadToken) return
    const message = err instanceof Error ? err.message : String(err)
    if (keepList) {
      // 刷新失败时保留已经显示的应用，不要因为一次失败把列表清空。
      notify(`刷新应用列表失败：${message}`)
    } else {
      appsError.value = message
      packages.value = []
    }
    // 失败的结果不缓存，下次切换分类时还能重新尝试。
    appsCache.delete(target)
  } finally {
    if (token !== appsLoadToken) return
    loadingApps.value = false
    refreshingApps.value = false
  }
}

/** 顶部重读主要用于设备信息；只有应用列表此前失败时才顺便重试列表。 */
async function reloadAll() {
  const retryApps = Boolean(appsError.value)
  await loadInfo()
  if (retryApps) await loadApps()
}

async function switchScope(next: 'third' | 'system') {
  if (scope.value === next) return
  scope.value = next
  keyword.value = ''
  await loadApps()
}

function closeRebootMenu() {
  rebootOpen.value = false
}

function openFiles() {
  router.push(`/files/${encodeURIComponent(props.serial)}`)
}

function openShell() {
  router.push(`/shell/${encodeURIComponent(props.serial)}`)
}

function onAppChanged(message: string) {
  notify(message)
  // 安装、卸载、停用都会改变两个分类的列表，旧缓存不能再给切换分类用。
  appsCache.clear()
  void loadApps(true)
}

// 菜单展开时登记为弹层：安卓返回键先收起菜单，而不是离开页面
let unregisterMenu: (() => void) | undefined
watch(rebootOpen, (open) => {
  unregisterMenu?.()
  unregisterMenu = open ? registerLayer(closeRebootMenu) : undefined
})

async function doReboot(option: (typeof REBOOT_OPTIONS)[number]) {
  rebootOpen.value = false
  // 用应用内的确认框，不用 window.confirm——在 WebView 里那是系统原生弹窗
  const confirmed = await confirmDialog({
    title: `${option.label}？`,
    message: `${option.desc}。${autoReconnects ? '设备开机会自动连回来。' : '设备会短暂断开连接。'}`,
    confirmText: option.mode === 'system' ? '重启' : '继续',
    danger: option.mode !== 'system',
  })
  if (!confirmed) return

  rebooting.value = option.mode
  try {
    const result = await adb.reboot(props.serial, option.mode)
    notify(result.message)
  } catch (err) {
    notify(err instanceof Error ? err.message : String(err))
  } finally {
    rebooting.value = ''
  }
}

async function takeShot() {
  shooting.value = true
  try {
    const result = await adb.screenshot(props.serial)
    shot.value = result
    shotOpen.value = true
  } catch (err) {
    notify(err instanceof Error ? err.message : String(err))
  } finally {
    shooting.value = false
  }
}

function pickPushFile() {
  if (!adb.pushFile || pushing.value) return
  if (nativePicker) {
    void runPush()
  } else {
    pushInput.value?.click()
  }
}

async function sendFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  // 先清空，同一个文件再选一次也会触发 change
  input.value = ''
  if (file) await runPush(file)
}

async function runPush(file?: File) {
  if (!adb.pushFile) return
  pushing.value = true
  pushPercent.value = 0
  try {
    const result = await adb.pushFile(props.serial, file, (percent) => {
      pushPercent.value = percent
    })
    notify(result.message)
  } catch (err) {
    notify(err instanceof Error ? err.message : String(err))
  } finally {
    pushing.value = false
    pushPercent.value = 0
  }
}

async function reauthorize() {
  if (!adb.reauthorize || reauthorizing.value) return
  reauthorizing.value = true
  try {
    const result = await adb.reauthorize(props.serial)
    notify(result.message)
    // 给设备一点时间弹框、完成握手，再刷新状态
    await new Promise((resolve) => setTimeout(resolve, 1200))
    await store.refresh({ silent: true })
  } catch (err) {
    notify(err instanceof Error ? err.message : String(err))
  } finally {
    reauthorizing.value = false
  }
}

async function enableWireless() {
  // 手机端没有这一步：它本来就连的网络
  if (!adb.enableWireless) return
  enabling.value = true
  try {
    const result = await adb.enableWireless(props.serial, 5555)
    if (!result.ok || !result.address) {
      notify(result.message)
      return
    }

    notify(result.message)
    await new Promise((resolve) => setTimeout(resolve, 1500))

    const [host, port] = result.address.split(':')
    const connected = await adb.connect(host, Number(port))
    notify(connected.message)

    await store.refresh()

    // 切成功后跳到无线那台设备，否则当前页绑的还是 USB 序列号，标签会一直是「有线」
    if (connected.ok) {
      const wirelessDevice = store.devices.find((item) => item.serial === result.address)
      if (wirelessDevice) {
        router.push(`/device/${encodeURIComponent(wirelessDevice.serial)}`)
      }
    }
  } catch (err) {
    notify(err instanceof Error ? err.message : String(err))
  } finally {
    enabling.value = false
  }
}

function pickFile(event: Event) {
  const input = event.target as HTMLInputElement
  file.value = input.files?.[0] ?? null
  installMsg.value = ''
  progress.value = 0
}

async function doInstall() {
  if (!adb.install || installing.value) return
  // 电脑端要先在网页里选好文件；手机端点按钮后由系统选择器给文件
  if (!nativePicker && !file.value) return
  const label = file.value?.name ?? 'APK'

  installing.value = true
  progress.value = 0
  installMsg.value = ''
  try {
    const result = await adb.install(props.serial, file.value ?? undefined, (percent) => {
      progress.value = percent
    })
    installMsg.value = result.message
    notify(result.ok ? `${result.message}：${label}` : result.message)
    if (result.ok) {
      file.value = null
      metas.value = {}
      iconStates.value = {}
      appsCache.clear()
      await loadApps(true)
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    installMsg.value = message
    notify(message)
  } finally {
    installing.value = false
  }
}

onMounted(async () => {
  await store.refresh()
  store.startPolling()
  document.addEventListener('click', closeRebootMenu)
  tip.start()
  // 设备信息读取也要走原生单线程队列；后台跑，优先把应用列表显示出来。
  void loadInfo()
  await loadApps()
  detailReady = true
})

// KeepAlive 页面重新显示时，后台做一次增量同步；已缓存的名称和图标不会被清空。
onActivated(() => {
  if (detailReady) void loadApps()
})

onBeforeUnmount(() => {
  detailReady = false
  appsLoadToken += 1
  tip.stop()
  store.stopPolling()
  document.removeEventListener('click', closeRebootMenu)
  unregisterMenu?.()
  queue.length = 0
})

// 设备从「未授权 / 离线」恢复成在线时自动补读，用户不用再点「重新读取」。
// 手机端重启后靠原生层自动重连恢复，走的也是这条路。
watch(state, async (next, prev) => {
  if (next === 'device' && (prev === 'unauthorized' || prev === 'offline')) {
    notify('设备已恢复连接，正在重新读取')
    // 重新连上后应用可能变过，清掉缓存让它重读；已有列表不会切成加载态。
    appsCache.clear()
    await Promise.all([loadInfo(), loadApps()])
  }
})
</script>

<template>
  <header class="device-head">
    <div>
      <h1>{{ info?.model || device?.model || props.serial }}</h1>
      <p class="sub mono">{{ props.serial }}</p>
    </div>
    <div class="head-pills">
      <button
        v-if="online && !device?.wireless && canEnableWireless"
        class="pill action"
        :disabled="enabling"
        title="当前通过 USB 连接。点击可切换到无线调试（需要保持插着线）"
        @click="enableWireless"
      >
        {{ enabling ? '切换中…' : '有线' }}
      </button>
      <span v-else class="pill" :class="device?.wireless ? 'info' : ''">
        {{ device?.wireless ? '无线' : '有线' }}
      </span>
      <span class="pill" :class="stateTone(state)">{{ stateLabel(state) }}</span>
    </div>
  </header>

  <div
    v-if="state === 'unauthorized'"
    class="alert warn reauth"
    style="margin-bottom: 16px"
  >
    <span>这台设备还没授权。请在设备屏幕上点「允许调试」，之后这里会自动恢复。</span>
    <button
      v-if="canRetryAuth"
      class="btn ghost sm"
      data-action="reauthorize"
      :disabled="reauthorizing"
      @click="reauthorize"
    >
      <SpinnerIcon v-if="reauthorizing" size="sm" />
      <span>{{ reauthorizing ? '重新拉起中…' : '重新拉起授权' }}</span>
    </button>
  </div>
  <div v-else-if="!online" class="alert danger reauth" style="margin-bottom: 16px">
    <template v-if="autoReconnects">
      设备连接已断开，正在自动重连。如果是刚重启过，等它开机后会自己连回来。
    </template>
    <template v-else>
      设备当前不可用（{{ stateLabel(state) }}）。请重新插拔数据线，或重新连接无线调试。
    </template>
    <button
      v-if="canRetryAuth"
      class="btn ghost sm"
      data-action="reauthorize"
      :disabled="reauthorizing"
      @click="reauthorize"
    >
      <SpinnerIcon v-if="reauthorizing" size="sm" />
      <span>{{ reauthorizing ? '重新拉起中…' : '重新拉起授权' }}</span>
    </button>
  </div>

  <section class="panel">
    <div class="panel-head">
      <h2>设备信息</h2>
      <button class="btn ghost sm" title="重新读取设备信息；应用列表失败时一并重试" :disabled="reloading" @click="reloadAll">
        <SpinnerIcon v-if="reloading" size="sm" />
        <span>{{ reloading ? '读取中…' : '重新读取' }}</span>
      </button>
    </div>
    <p v-if="infoError" class="alert danger">{{ infoError }}</p>
    <div v-else-if="!info" class="loading-block" style="min-height: 120px">
      <SpinnerIcon />
      <span>正在读取设备信息…</span>
    </div>
    <div v-else class="info-grid">
      <div v-for="row in infoRows" :key="row[0]" class="info-row">
        <span class="k">{{ row[0] }}</span>
        <span class="v">{{ row[1] }}</span>
      </div>
    </div>
  </section>

  <section class="panel">
    <div class="panel-head">
      <h2>快捷操作</h2>
    </div>

    <div class="tool-row quick-tools">
        <button class="tool" data-action="screenshot" :disabled="shooting || !online" @click="takeShot">
          <SpinnerIcon v-if="shooting" size="sm" />
          <svg v-else class="tool-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
            <rect x="3" y="6.5" width="18" height="13" rx="3" />
            <circle cx="12" cy="13" r="3.4" />
            <path d="M8.6 6.5 9.9 4h4.2l1.3 2.5" stroke-linejoin="round" />
          </svg>
          <span>{{ shooting ? '截图中…' : '截图' }}</span>
        </button>

        <button class="tool" data-action="files" @click="openFiles">
          <svg class="tool-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
            <path d="M3.5 6.5h6l1.8 2.2h9.2v9.3H3.5z" stroke-linejoin="round" />
          </svg>
          <span>文件管理</span>
        </button>

        <button class="tool" data-action="shell" :disabled="!online" @click="openShell">
          <svg class="tool-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
            <rect x="3" y="4.5" width="18" height="15" rx="3" />
            <path d="m7 9 3 3-3 3m6 0h4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <span>ADB 命令</span>
        </button>

        <template v-if="canPushFile">
          <button class="tool" data-action="push-file" :disabled="!online || pushing" @click="pickPushFile">
            <svg class="tool-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
              <path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5" stroke-linecap="round" stroke-linejoin="round" />
              <path d="M4.5 15v3a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-3" stroke-linecap="round" />
            </svg>
            <span>{{ pushing ? '发送中 ' + pushPercent + '%' : '发送文件' }}</span>
          </button>
          <input v-if="!nativePicker" ref="pushInput" type="file" hidden @change="sendFile" />
        </template>

        <div class="menu-wrap">
          <button class="tool" data-action="reboot" :disabled="!online" @click.stop="rebootOpen = !rebootOpen">
            <svg class="tool-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
              <path d="M12 3.6v7" stroke-linecap="round" />
              <path d="M7.2 6.7a7.5 7.5 0 1 0 9.6 0" stroke-linecap="round" />
            </svg>
            <span>重启</span>
          </button>

          <div v-if="rebootOpen" class="menu" @click.stop>
            <button
              v-for="option in REBOOT_OPTIONS"
              :key="option.mode"
              class="menu-item"
              :disabled="!!rebooting"
              @click="doReboot(option)"
            >
              <span class="menu-title">{{ option.label }}</span>
              <span class="menu-desc">{{ option.desc }}</span>
              <SpinnerIcon v-if="rebooting === option.mode" size="sm" />
            </button>
          </div>
        </div>
      </div>

    <div class="quick-tip" data-action="quick-tip" :data-tip="currentTip.action" :data-tips="tipActions">
      <TipTicker :text="currentTip.text" />
    </div>
  </section>

  <section v-if="canInstall" class="panel">
    <div class="panel-head">
      <h2>安装应用</h2>
    </div>
    <template v-if="nativePicker">
      <p class="hint install-hint">从手机里选一个 APK，直接装到目标设备。</p>
      <div class="install-row">
        <button class="btn primary" data-action="install-apk" :disabled="installing || !online" @click="doInstall">
          <SpinnerIcon v-if="installing" size="sm" />
          <span>{{ installing ? `安装中 ${progress}%` : '选择 APK 安装' }}</span>
        </button>
        <span v-if="installMsg" class="hint">{{ installMsg }}</span>
      </div>
    </template>
    <template v-else>
      <label class="dropzone">
        <input type="file" accept=".apk" hidden @change="pickFile" />
        <span v-if="!file">点击选择 APK 文件</span>
        <span v-else>{{ file.name }} · {{ formatBytes(file.size) }}</span>
      </label>
      <div class="install-row">
        <button class="btn primary" data-action="install-apk" :disabled="!file || installing || !online" @click="doInstall">
          <SpinnerIcon v-if="installing" size="sm" />
          <span>{{ installing ? `安装中 ${progress}%` : '开始安装' }}</span>
        </button>
        <span v-if="installMsg" class="hint">{{ installMsg }}</span>
      </div>
    </template>
    <div v-if="installing" class="bar"><i :style="{ width: `${progress}%` }" /></div>
  </section>

  <section class="panel">
    <div class="panel-head">
      <div class="installed-title">
        <h2>已安装应用</h2>
        <button
          class="icon-btn"
          data-action="reload-apps"
          type="button"
          title="刷新已安装应用列表"
          aria-label="刷新已安装应用列表"
          :disabled="loadingApps || refreshingApps"
          @click="loadApps(true)"
        >
          <SpinnerIcon v-if="loadingApps || refreshingApps" size="sm" />
          <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
            <path d="M20 11a8 8 0 0 0-14.9-3.9L4 9" stroke-linecap="round" stroke-linejoin="round" />
            <path d="M4 5v4h4M4 13a8 8 0 0 0 14.9 3.9L20 15" stroke-linecap="round" stroke-linejoin="round" />
            <path d="M20 19v-4h-4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
      </div>
      <div class="tabs">
        <button :class="{ active: scope === 'third' }" @click="switchScope('third')">第三方</button>
        <button :class="{ active: scope === 'system' }" @click="switchScope('system')">系统</button>
      </div>
    </div>

    <input v-model="keyword" class="search" placeholder="搜索应用名或包名…" />

    <div class="app-list-wrap">
      <div v-if="appsError" class="list-state">
        <p class="alert danger" style="margin: 0">{{ appsError }}</p>
      </div>

      <div v-else-if="loadingApps" class="list-state">
        <span class="spinner" aria-hidden="true" />
        <span>正在读取应用列表…</span>
      </div>

      <div v-else-if="!filtered.length" class="list-state">
        {{ keyword ? '没有匹配的应用' : '这个分类下没有应用' }}
      </div>

      <ul v-else ref="listRef" class="app-list">
        <li v-for="pkg in filtered" :key="pkg" :data-pkg="pkg" class="app-row" @click="openSheet(pkg)">
          <img
            :src="metas[pkg]?.icon || FALLBACK_ICON"
            class="app-icon"
            :class="{ pending: iconStates[pkg] === 'loading' }"
            alt=""
            loading="lazy"
            :title="iconStates[pkg] === 'failed' ? '图标读取失败，点击重试' : undefined"
            @click="onIconClick($event, pkg)"
          />
          <div class="app-text">
            <div class="app-name">{{ metas[pkg]?.label || pkg }}</div>
            <div class="app-pkg mono">{{ pkg }}</div>
          </div>
          <button class="copy-btn" title="复制包名" @click.stop="copyPkg(pkg)">复制</button>
        </li>
      </ul>
    </div>
  </section>

  <ShotModal
    v-if="shot && shotOpen"
    :shot="shot"
    :device-label="info?.model || device?.model || props.serial"
    @close="shotOpen = false"
  />

  <AppSheet
    v-if="sheetPkg"
    :serial="props.serial"
    :pkg="sheetPkg"
    :meta="metas[sheetPkg]"
    :is-system="scope === 'system'"
    @close="closeSheet"
    @changed="onAppChanged"
  />

  <div v-if="toast" class="toast">{{ toast }}</div>
</template>
