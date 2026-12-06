<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { AppDetail, AppMeta } from '../../shared/types'
import { adb } from '../native/adb'
import { FALLBACK_ICON } from '../utils/icon'
import { formatBytes } from '../utils/format'
import { useBackLayer } from '../composables/back'
import { confirmDialog } from '../composables/confirm'
import { useScrollLock } from '../composables/scroll-lock'
import SpinnerIcon from './SpinnerIcon.vue'

const props = defineProps<{
  serial: string
  pkg: string
  meta?: AppMeta | null
  isSystem?: boolean
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'changed', message: string): void
}>()

const detail = ref<AppDetail | null>(null)
const loadingDetail = ref(true)
const busy = ref('')
const message = ref('')
const ok = ref(true)

const label = computed(() => props.meta?.label || props.pkg)

// 下载安装包只有电脑端能做：手机端把几百 MB 读进内存再找地方存，不现实
const canPull = typeof adb.startPull === 'function'

// 安卓返回键 = 关闭面板
useBackLayer(() => emit('close'))
// 面板打开时，手指在面板外滑动不该把底下的页面滚走
useScrollLock()

const isDisabled = computed(() => {
  const value = detail.value?.enabled ?? ''
  return value === '2' || value === '3' || value === 'disabled'
})

const detailRows = computed<Array<[string, string]>>(() => {
  const value = detail.value
  if (!value) return []
  return [
    ['版本', value.versionName ? `${value.versionName}（${value.versionCode}）` : '—'],
    ['targetSdk', value.targetSdk || '—'],
    ['UID', value.uid || '—'],
    ['安装包路径', value.codePath || '—'],
    ['数据目录', value.dataDir || '—'],
    ['首次安装', value.firstInstallTime || '—'],
    ['最近更新', value.lastUpdateTime || '—'],
  ]
})

async function loadDetail() {
  loadingDetail.value = true
  try {
    detail.value = await adb.appDetail(props.serial, props.pkg)
  } catch {
    detail.value = null
  } finally {
    loadingDetail.value = false
  }
}

const pull = ref<{ jobId: string; received: number; total: number } | null>(null)
let pollTimer: number | undefined

const pullPercent = computed(() => {
  const current = pull.value
  if (!current || !current.total) return 0
  return Math.min(100, Math.round((current.received / current.total) * 100))
})

function stopPolling() {
  if (pollTimer) {
    window.clearInterval(pollTimer)
    pollTimer = undefined
  }
}

async function pollJob() {
  const current = pull.value
  if (!current || !adb.pullStatus) return

  try {
    const job = await adb.pullStatus(current.jobId)
    current.received = job.received
    if (job.total) current.total = job.total
    if (job.status === 'running') return

    stopPolling()
    busy.value = ''
    ok.value = job.status === 'done'
    message.value = job.path ? `${job.message} → ${job.path}` : job.message
    if (job.status === 'done') emit('changed', '安装包已下载')
  } catch (err) {
    stopPolling()
    busy.value = ''
    ok.value = false
    message.value = err instanceof Error ? err.message : String(err)
  }
}

function report(result: { ok: boolean; message: string }) {
  ok.value = result.ok
  message.value = result.message
  if (result.ok) emit('changed', result.message)
}

async function run(action: 'start' | 'clear' | 'disable' | 'enable' | 'uninstall', confirm?: { title: string; message: string }) {
  // 危险操作用应用内的确认框，不用 window.confirm
  if (confirm && !(await confirmDialog({ ...confirm, danger: true }))) return
  busy.value = action
  message.value = ''
  try {
    const mode = action === 'uninstall' && props.isSystem ? 'user0' : 'normal'
    const result = await adb.appAction(props.serial, props.pkg, action, mode)
    report(result)
    if (result.ok && action === 'uninstall') emit('close')
    if (result.ok && (action === 'disable' || action === 'enable')) await loadDetail()
  } catch (err) {
    ok.value = false
    message.value = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = ''
  }
}

async function download() {
  if (busy.value || !adb.startPull) return
  busy.value = 'pull'
  message.value = ''
  try {
    const started = await adb.startPull(props.serial, props.pkg)
    pull.value = { jobId: started.jobId, received: 0, total: started.total }
    stopPolling()
    pollTimer = window.setInterval(pollJob, 300)
  } catch (err) {
    busy.value = ''
    ok.value = false
    message.value = err instanceof Error ? err.message : String(err)
  }
}

onMounted(loadDetail)
onBeforeUnmount(stopPolling)
</script>

<template>
  <div class="overlay" @click.self="emit('close')">
    <div class="sheet">
      <header class="sheet-head">
        <img :src="meta?.icon || FALLBACK_ICON" class="app-icon lg" alt="" />

        <div class="sheet-title">
          <h3>{{ label }}</h3>
          <p class="mono">{{ pkg }}</p>
        </div>

        <button class="icon-btn" title="关闭" @click="emit('close')">✕</button>
      </header>

      <div class="sheet-body">
        <div v-if="loadingDetail" class="loading-block" style="min-height: 96px">
          <SpinnerIcon />
          <span>正在读取应用详情…</span>
        </div>
        <div v-else-if="detailRows.length" class="detail-list">
          <div v-for="row in detailRows" :key="row[0]" class="info-row">
            <span class="k">{{ row[0] }}</span>
            <span class="v">{{ row[1] }}</span>
          </div>
        </div>
        <p v-else class="hint">读不到详情，可能应用已被卸载或设备已断开。</p>

        <div v-if="pull" class="pull-block">
          <div class="bar"><i :style="{ width: `${pullPercent}%` }" /></div>
          <div class="pull-meta">
            <span>{{ pullPercent }}%</span>
            <span class="mono">
              {{ formatBytes(pull.received) }} / {{ pull.total ? formatBytes(pull.total) : '—' }}
            </span>
          </div>
        </div>

        <p v-if="message" class="alert" :class="ok ? 'ok' : 'danger'" style="margin-top: 12px">{{ message }}</p>
      </div>

      <footer class="sheet-actions">
        <button class="btn" :disabled="!!busy" @click="run('start')">
          <SpinnerIcon v-if="busy === 'start'" size="sm" />
          <span>{{ busy === 'start' ? '启动中…' : '在设备上启动' }}</span>
        </button>
        <button class="btn" :disabled="!!busy" @click="run(isDisabled ? 'enable' : 'disable')">
          <SpinnerIcon v-if="busy === 'enable' || busy === 'disable'" size="sm" />
          <span>{{ busy === 'enable' ? '启用中…' : busy === 'disable' ? '停用中…' : isDisabled ? '启用' : '停用' }}</span>
        </button>
        <button
          class="btn"
          :disabled="!!busy"
          @click="run('clear', { title: '清除全部数据？', message: `「${label}」的账号、设置、缓存都会被清空，此操作不可撤销。` })"
        >
          <SpinnerIcon v-if="busy === 'clear'" size="sm" />
          <span>{{ busy === 'clear' ? '清除中…' : '清除数据' }}</span>
        </button>
        <button v-if="canPull" class="btn" :disabled="!!busy" @click="download">
          <SpinnerIcon v-if="busy === 'pull'" size="sm" />
          <span>{{ busy === 'pull' ? `下载中 ${pullPercent}%` : '下载安装包' }}</span>
        </button>
        <button
          class="btn danger"
          :disabled="!!busy"
          @click="run('uninstall', { title: '卸载这个应用？', message: `确定卸载「${label}」？卸载后它的数据也会一并删除。` })"
        >
          <SpinnerIcon v-if="busy === 'uninstall'" size="sm" />
          <span>{{ busy === 'uninstall' ? '卸载中…' : '卸载' }}</span>
        </button>
      </footer>
    </div>
  </div>
</template>
