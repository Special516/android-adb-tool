<script setup lang="ts">
import { computed } from 'vue'
import { useBackLayer } from '../composables/back'
import { useConfirm } from '../composables/confirm'
import { useScrollLock } from '../composables/scroll-lock'

const { state, settle } = useConfirm()
const current = computed(() => state.current)

// 安卓返回键 = 取消
useBackLayer(() => settle(false))
// 确认框出现时锁住底下的页面，关掉后恢复
useScrollLock(computed(() => !!current.value))
</script>

<template>
  <div v-if="current" class="overlay confirm-overlay" @click.self="settle(false)">
    <div class="confirm" role="alertdialog" aria-modal="true" :aria-label="current.title">
      <h3>{{ current.title }}</h3>
      <p class="confirm-message">{{ current.message }}</p>
      <div class="confirm-actions">
        <button class="btn" data-action="confirm-cancel" @click="settle(false)">{{ current.cancelText }}</button>
        <button class="btn" :class="current.danger ? 'danger' : 'primary'" data-action="confirm-ok" @click="settle(true)">
          {{ current.confirmText }}
        </button>
      </div>
    </div>
  </div>
</template>
