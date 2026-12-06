<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ScreenshotResult } from '../../shared/types'
import { useBackLayer } from '../composables/back'
import { useScrollLock } from '../composables/scroll-lock'
import { adb } from '../native/adb'
import { formatBytes } from '../utils/format'
import SpinnerIcon from './SpinnerIcon.vue'

const props = defineProps<{
  shot: ScreenshotResult
  deviceLabel?: string
}>()

const emit = defineEmits<{
  (e: 'close'): void
}>()

const saving = ref(false)
const savedPath = ref('')
const message = ref('')
const ok = ref(true)
const imgLoaded = ref(false)

// 安卓返回键 = 关闭弹窗
useBackLayer(() => emit('close'))
useScrollLock()

const capturedText = computed(() => new Date(props.shot.capturedAt).toLocaleString('zh-CN'))

const rows = computed<Array<[string, string]>>(() => [
  ['设备', props.deviceLabel || '—'],
  ['分辨率', props.shot.width ? `${props.shot.width} × ${props.shot.height}` : '—'],
  ['文件大小', formatBytes(props.shot.size)],
  ['截图时间', capturedText.value],
  ['文件路径', props.shot.path],
])

async function saveToAlbum() {
  saving.value = true
  message.value = ''
  try {
    const result = await adb.saveShot(props.shot.path)
    ok.value = result.ok
    message.value = result.message
    if (result.ok && result.path) savedPath.value = result.path
  } catch (err) {
    ok.value = false
    message.value = err instanceof Error ? err.message : String(err)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="overlay" @click.self="emit('close')">
    <div class="shot-modal">
      <header class="sheet-head">
        <div class="sheet-title">
          <h3>屏幕截图</h3>
          <p>{{ capturedText }}</p>
        </div>
        <button class="icon-btn" title="关闭" @click="emit('close')">✕</button>
      </header>

      <div class="shot-stage">
        <SpinnerIcon v-if="!imgLoaded" />
        <img
          :src="shot.url"
          alt="设备屏幕截图"
          :class="{ ready: imgLoaded }"
          @load="imgLoaded = true"
          @error="imgLoaded = true"
        />
      </div>

      <div class="sheet-body">
        <div class="detail-list">
          <div v-for="row in rows" :key="row[0]" class="info-row">
            <span class="k">{{ row[0] }}</span>
            <span class="v mono" :class="{ 'path-cell': row[0] === '文件路径' }">{{ row[1] }}</span>
          </div>
        </div>

        <p v-if="message" class="alert" :class="ok ? 'ok' : 'danger'" style="margin-top: 12px">{{ message }}</p>
      </div>

      <footer class="sheet-actions two">
        <button class="btn primary" :disabled="saving || !!savedPath" @click="saveToAlbum">
          <SpinnerIcon v-if="saving" size="sm" />
          <span>{{ saving ? '保存中…' : savedPath ? '已保存到相册' : '保存到相册' }}</span>
        </button>
        <button class="btn" @click="emit('close')">关闭</button>
      </footer>
    </div>
  </div>
</template>
