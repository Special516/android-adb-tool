<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { App as NativeApp } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { useRouter } from 'vue-router'
import ConfirmDialog from './components/ConfirmDialog.vue'
import { dismissTopLayer } from './composables/back'
import { useDeviceStore } from './stores/devices'

const store = useDeviceStore()
const router = useRouter()
onMounted(() => store.boot())

/** 详情页和说明页顶部不再显示 Logo，换成返回首页的按钮 */
const onSubPage = computed(() => ['device', 'about'].includes(String(router.currentRoute.value.name)))
const showAboutLink = computed(() => router.currentRoute.value.name !== 'about')

const status = computed(() => {
  if (!store.env) return { text: '检测中…', tone: '' }
  if (!store.env.adb.available) return { text: 'adb 未就绪', tone: 'danger' }
  // 手机端内置 dadb，不显示「adb dadb 2.0.0」这种对用户无意义的版本号
  if (Capacitor.isNativePlatform()) return { text: '就绪', tone: 'ok' }
  return { text: `adb ${store.env.adb.version}`, tone: 'ok' }
})

// ---------- 安卓返回键 ----------
// 不处理的话，返回键会直接把应用退到后台，哪怕用户只是想从详情页回列表。
// 顺序：先关最上层弹层 → 再页面后退 → 到首页了才把应用退到后台
let removeBackListener: (() => Promise<void>) | undefined

async function installBackButton() {
  const listener = await NativeApp.addListener('backButton', () => {
    if (dismissTopLayer()) return

    if (router.currentRoute.value.path !== '/') {
      // 有上一页就后退；没有（比如刷新后直接落在详情页）就回首页，别把用户卡死
      if (window.history.state?.back) router.back()
      else router.replace('/')
      return
    }

    void NativeApp.minimizeApp()
  })
  removeBackListener = () => listener.remove()
}

onMounted(() => {
  if (Capacitor.isNativePlatform()) void installBackButton()
})

onBeforeUnmount(() => {
  void removeBackListener?.()
})
</script>

<template>
  <div class="app">
    <header class="topbar">
      <router-link v-if="!onSubPage" to="/" class="brand">
        <span class="logo">A</span>
        <span>ADB工具箱</span>
      </router-link>
      <button v-else class="brand back-brand" aria-label="返回设备列表" @click="router.push('/')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
          <path d="M14.5 5.5 8 12l6.5 6.5" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <span>返回</span>
      </button>
      <div class="top-actions">
        <router-link v-if="showAboutLink" to="/about" class="pill action" data-action="about-link">说明</router-link>
        <span class="pill" :class="status.tone">{{ status.text }}</span>
      </div>
    </header>
    <main class="container">
      <router-view />
    </main>
    <ConfirmDialog />
  </div>
</template>
