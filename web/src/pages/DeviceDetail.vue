<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { AppMeta, DeviceInfo, ScreenshotResult } from '../../shared/types'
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
const keyword = ref('')

const metas = ref<Record<string, AppMeta>>({})
const sheetPkg = ref('')
const listRef = ref<HTMLElement | null>(null)

let observer: IntersectionObserver | null = null
let activeLoads = 0
const MAX_LOADS = 4
const queue: string[] = []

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
type QuickTip = { action: 'screenshot' | 'push-file' | 'reboot'; text: string }
const QUICK_TIPS: ReadonlyArray<QuickTip> = [
  { action: 'screenshot', text: '点「截图」抓一张当前屏幕，弹窗里可预览并保存到相册。' },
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
  if (metas.value[pkg] || queue.includes(pkg)) return
  queue.push(pkg)
  void pump()
}

async function pump() {
  while (activeLoads < MAX_LOADS && queue.length) {
    const pkg = queue.shift() as string
    activeLoads += 1
    adb
      .appMeta(props.serial, pkg)
      .then((meta) => {
        metas.value[pkg] = meta
      })
      .catch(() => {
        metas.value[pkg] = {
          packageName: pkg,
          label: pkg,
          icon: null,
          versionName: '',
          versionCode: '',
          apkPath: '',
        }
      })
      .finally(() => {
        activeLoads -= 1
        void pump()
      })
  }
}

function observeRows() {
  if (!observer || !listRef.value) return
  listRef.value.querySelectorAll<HTMLElement>('[data-pkg]').forEach((row) => {
    if (row.dataset.observed) return
    row.dataset.observed = '1'
    observer?.observe(row)
  })
}

function openSheet(pkg: string) {
  sheetPkg.value = pkg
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

async function loadApps() {
  loadingApps.value = true
  appsError.value = ''
  try {
    packages.value = await adb.apps(props.serial, scope.value)
  } catch (err) {
    appsError.value = err instanceof Error ? err.message : String(err)
    packages.value = []
  } finally {
    loadingApps.value = false
    await nextTick()
    observeRows()
    // 没有 IntersectionObserver 时降级：直接全部排队
    if (!observer) packages.value.forEach(enqueueMeta)
  }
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
      await loadApps()
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    installMsg.value = message
    notify(message)
  } finally {
    installing.value = false
  }
}

watch(filtered, () => {
  void nextTick().then(observeRows)
})

onMounted(async () => {
  if (typeof IntersectionObserver !== 'undefined') {
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const pkg = (entry.target as HTMLElement).dataset.pkg
          if (pkg) enqueueMeta(pkg)
          observer?.unobserve(entry.target)
        }
      },
      { rootMargin: '240px' },
    )
  }

  await store.refresh()
  store.startPolling()
  document.addEventListener('click', closeRebootMenu)
  tip.start()
  await Promise.all([loadInfo(), loadApps()])
})

onBeforeUnmount(() => {
  tip.stop()
  store.stopPolling()
  document.removeEventListener('click', closeRebootMenu)
  unregisterMenu?.()
  observer?.disconnect()
  observer = null
  queue.length = 0
})

// 设备从「未授权 / 离线」恢复成在线时自动补读，用户不用再点「重新读取」。
// 手机端重启后靠原生层自动重连恢复，走的也是这条路。
watch(state, async (next, prev) => {
  if (next === 'device' && (prev === 'unauthorized' || prev === 'offline')) {
    notify('设备已恢复连接，正在重新读取')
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
      <button class="btn ghost sm" :disabled="loadingInfo" @click="loadInfo">
        <SpinnerIcon v-if="loadingInfo" size="sm" />
        <span>{{ loadingInfo ? '读取中…' : '重新读取' }}</span>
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
      <div class="tool-row">
        <button class="tool" data-action="screenshot" :disabled="shooting || !online" @click="takeShot">
          <SpinnerIcon v-if="shooting" size="sm" />
          <svg v-else class="tool-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
            <rect x="3" y="6.5" width="18" height="13" rx="3" />
            <circle cx="12" cy="13" r="3.4" />
            <path d="M8.6 6.5 9.9 4h4.2l1.3 2.5" stroke-linejoin="round" />
          </svg>
          <span>{{ shooting ? '截图中…' : '截图' }}</span>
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
      <p class="hint">从手机里选一个 APK，直接装到目标设备。</p>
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
      <h2>已安装应用</h2>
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
            :class="{ pending: !metas[pkg] }"
            alt=""
            loading="lazy"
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
    @close="sheetPkg = ''"
    @changed="(message) => notify(message)"
  />

  <div v-if="toast" class="toast">{{ toast }}</div>
</template>
