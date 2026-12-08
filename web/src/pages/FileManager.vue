<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { FileEntry } from '../../shared/types'
import { registerLayer } from '../composables/back'
import { confirmDialog } from '../composables/confirm'
import { useScrollLock } from '../composables/scroll-lock'
import { adb } from '../native/adb'
import { formatBytes } from '../utils/format'

const props = defineProps<{ serial: string }>()

const DEFAULT_PATH = '/sdcard/Download'
const TYPE_LABEL: Record<FileEntry['type'], string> = {
  dir: '目录',
  file: '文件',
  link: '链接',
  other: '其他',
}

const path = ref(DEFAULT_PATH)
const entries = ref<FileEntry[]>([])
const loading = ref(false)
const error = ref('')
const busy = ref(false)

const detail = ref<FileEntry | null>(null)
const renameOpen = ref(false)
const renameTarget = ref<FileEntry | null>(null)
const renameValue = ref('')
const mkdirOpen = ref(false)
const mkdirValue = ref('')

const toast = ref('')
let toastTimer: number | undefined

const crumbs = computed(() => {
  const list: Array<{ name: string; path: string }> = [{ name: '/', path: '/' }]
  let current = ''
  for (const part of path.value.split('/').filter(Boolean)) {
    current += `/${part}`
    list.push({ name: part, path: current })
  }
  return list
})

function notify(message: string) {
  toast.value = message
  if (toastTimer) window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    toast.value = ''
  }, 3500)
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    entries.value = await adb.listFiles(props.serial, path.value)
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
    entries.value = []
  } finally {
    loading.value = false
  }
}

async function go(target: string) {
  path.value = target.replace(/\/{2,}/g, '/') || '/'
  await load()
}

function openEntry(entry: FileEntry) {
  if (entry.type === 'dir') void go(entry.path)
  else detail.value = entry
}

function openRename(entry: FileEntry) {
  renameTarget.value = entry
  renameValue.value = entry.name
  renameOpen.value = true
}

function closeRename() {
  renameOpen.value = false
  renameTarget.value = null
}

async function doRename() {
  const target = renameTarget.value
  const name = renameValue.value.trim()
  if (!target || !name || busy.value) return

  busy.value = true
  try {
    const result = await adb.renameFile(props.serial, target.path, name)
    notify(result.message)
    if (result.ok) {
      closeRename()
      detail.value = null
      await load()
    }
  } catch (err) {
    notify(err instanceof Error ? err.message : String(err))
  } finally {
    busy.value = false
  }
}

async function doDelete(entry: FileEntry) {
  if (busy.value) return
  const confirmed = await confirmDialog({
    title: `删除${entry.type === 'dir' ? '文件夹' : '文件'}？`,
    message: `将删除「${entry.name}」，此操作不可恢复。`,
    confirmText: '删除',
    danger: true,
  })
  if (!confirmed) return

  busy.value = true
  try {
    const result = await adb.deleteFile(props.serial, entry.path, entry.type === 'dir')
    notify(result.message)
    if (result.ok) {
      detail.value = null
      await load()
    }
  } catch (err) {
    notify(err instanceof Error ? err.message : String(err))
  } finally {
    busy.value = false
  }
}

function openMkdir() {
  mkdirValue.value = ''
  mkdirOpen.value = true
}

async function doMkdir() {
  const name = mkdirValue.value.trim()
  if (!name || busy.value) return

  busy.value = true
  try {
    const result = await adb.createDirectory(props.serial, path.value, name)
    notify(result.message)
    if (result.ok) {
      mkdirOpen.value = false
      await load()
    }
  } catch (err) {
    notify(err instanceof Error ? err.message : String(err))
  } finally {
    busy.value = false
  }
}

// 返回键先关最上层弹层，而不是直接离开页面
let unregisterDialog: (() => void) | undefined
function closeTopDialog() {
  if (renameOpen.value) closeRename()
  else if (mkdirOpen.value) mkdirOpen.value = false
  else detail.value = null
}
watch([renameOpen, mkdirOpen, detail], ([renaming, making, current]) => {
  unregisterDialog?.()
  unregisterDialog = renaming || making || current ? registerLayer(closeTopDialog) : undefined
})
useScrollLock(computed(() => renameOpen.value || mkdirOpen.value || !!detail.value))

onMounted(() => void load())

onBeforeUnmount(() => {
  unregisterDialog?.()
  if (toastTimer) window.clearTimeout(toastTimer)
})
</script>

<template>
  <header class="device-head">
    <div>
      <h1>文件管理</h1>
      <p class="sub mono">{{ props.serial }}</p>
    </div>
    <div class="head-pills">
      <button class="btn ghost sm" data-action="reload-files" :disabled="loading" @click="load">
        {{ loading ? '读取中…' : '重新读取' }}
      </button>
    </div>
  </header>

  <section class="panel">
    <div class="panel-head">
      <h2>设备目录</h2>
      <button class="btn primary sm" data-action="open-mkdir" @click="openMkdir">新建文件夹</button>
    </div>

    <nav class="breadcrumb" aria-label="目录路径">
      <template v-for="(crumb, index) in crumbs" :key="crumb.path">
        <span v-if="index" class="crumb-sep">/</span>
        <button
          class="crumb"
          :class="{ active: index === crumbs.length - 1 }"
          :data-action="'crumb-' + index"
          @click="go(crumb.path)"
        >
          {{ crumb.name }}
        </button>
      </template>
    </nav>
    <p class="path-line mono">{{ path }}</p>

    <p v-if="error" class="alert danger">{{ error }}</p>
    <div v-else-if="loading" class="list-state">
      <span class="spinner" aria-hidden="true" />
      <span>正在读取目录…</span>
    </div>
    <div v-else-if="!entries.length" class="list-state">这个目录是空的</div>
    <ul v-else class="file-list">
      <li
        v-for="entry in entries"
        :key="entry.path"
        class="file-row"
        :data-action="entry.type === 'dir' ? 'open-dir' : 'file-detail'"
        :data-name="entry.name"
        @click="openEntry(entry)"
      >
        <span class="file-type" :class="entry.type">{{ TYPE_LABEL[entry.type] }}</span>
        <div class="file-text">
          <div class="file-name">{{ entry.name }}</div>
          <div class="file-meta mono">
            {{ formatBytes(entry.size) }} · {{ entry.modified }} · {{ entry.permissions }}
          </div>
        </div>
        <div class="file-actions" @click.stop>
          <button class="btn ghost sm" data-action="rename" :disabled="busy" @click="openRename(entry)">
            重命名
          </button>
          <button class="btn danger sm" data-action="delete" :disabled="busy" @click="doDelete(entry)">
            删除
          </button>
        </div>
      </li>
    </ul>
  </section>

  <div v-if="detail" class="overlay" @click.self="detail = null">
    <div class="sheet file-sheet" role="dialog" aria-modal="true" :aria-label="detail.name">
      <div class="sheet-head">
        <div class="sheet-title">
          <h3>{{ detail.name }}</h3>
          <p>{{ TYPE_LABEL[detail.type] }}</p>
        </div>
        <button class="btn ghost sm" data-action="detail-close" @click="detail = null">关闭</button>
      </div>
      <div class="sheet-body detail-grid">
        <span>路径</span><span class="mono">{{ detail.path }}</span>
        <span>大小</span><span>{{ formatBytes(detail.size) }}</span>
        <span>修改时间</span><span>{{ detail.modified || '—' }}</span>
        <span>权限</span><span class="mono">{{ detail.permissions }}</span>
        <span>所有者</span><span>{{ detail.owner }} : {{ detail.group }}</span>
      </div>
      <div class="sheet-actions">
        <button class="btn ghost" data-action="detail-rename" @click="openRename(detail)">重命名</button>
        <button class="btn danger" data-action="detail-delete" @click="doDelete(detail)">删除</button>
      </div>
    </div>
  </div>

  <div v-if="renameOpen" class="overlay" @click.self="closeRename">
    <div class="sheet file-sheet" role="dialog" aria-modal="true" aria-label="重命名">
      <div class="sheet-head">
        <div class="sheet-title">
          <h3>重命名</h3>
          <p>{{ renameTarget?.name }}</p>
        </div>
      </div>
      <div class="sheet-body">
        <input v-model="renameValue" class="search" data-action="rename-input" placeholder="输入新名称" @keyup.enter="doRename" />
      </div>
      <div class="sheet-actions">
        <button class="btn" data-action="rename-cancel" @click="closeRename">取消</button>
        <button class="btn primary" data-action="rename-ok" :disabled="busy || !renameValue.trim()" @click="doRename">
          确定
        </button>
      </div>
    </div>
  </div>

  <div v-if="mkdirOpen" class="overlay" @click.self="mkdirOpen = false">
    <div class="sheet file-sheet" role="dialog" aria-modal="true" aria-label="新建文件夹">
      <div class="sheet-head">
        <div class="sheet-title">
          <h3>新建文件夹</h3>
          <p>创建在 {{ path }}</p>
        </div>
      </div>
      <div class="sheet-body">
        <input v-model="mkdirValue" class="search" data-action="mkdir-input" placeholder="输入文件夹名称" @keyup.enter="doMkdir" />
      </div>
      <div class="sheet-actions">
        <button class="btn" data-action="mkdir-cancel" @click="mkdirOpen = false">取消</button>
        <button class="btn primary" data-action="mkdir-ok" :disabled="busy || !mkdirValue.trim()" @click="doMkdir">
          创建
        </button>
      </div>
    </div>
  </div>

  <div v-if="toast" class="toast">{{ toast }}</div>
</template>
