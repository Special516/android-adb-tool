<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { TIP_FADE_MS, TIP_GAP_PX, tipMarquee } from '../composables/tips'

/**
 * 说明只占一行：放得下就原样显示，放不下就用两份文字无缝向左滚动。
 * 换说明时先淡出旧文字，换完再淡入新文字；两者都不改变卡片高度。
 */
const props = defineProps<{ text: string }>()

const viewport = ref<HTMLElement | null>(null)
const track = ref<HTMLElement | null>(null)
const content = ref<HTMLElement | null>(null)
const display = ref(props.text)
const fading = ref(false)
// 只有一行放不下、真的要滚动时才渲染第二份文字，短说明不该在后面露出重复内容
const scrolling = ref(false)

let marquee: Animation | undefined
let resizeObserver: ResizeObserver | undefined
let fadeTimer: ReturnType<typeof setTimeout> | undefined
let generation = 0

function reduceMotion() {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function stop() {
  if (!marquee) return
  marquee.cancel()
  marquee = undefined
}

function measure() {
  stop()
  const box = viewport.value
  const text = content.value
  const rail = track.value
  if (!box || !text || !rail) {
    scrolling.value = false
    return
  }

  const plan = tipMarquee(text.scrollWidth, box.clientWidth, TIP_GAP_PX)
  // 没有 animate 的老 WebView 就只显示前半段，至少不会撑高卡片
  if (!plan || typeof rail.animate !== 'function' || reduceMotion()) {
    scrolling.value = false
    return
  }

  scrolling.value = true
  marquee = rail.animate(
    [
      { transform: 'translateX(0px)', offset: 0 },
      { transform: `translateX(-${plan.distance}px)`, offset: 1 },
    ],
    { duration: plan.durationMs, iterations: Infinity, easing: 'linear' },
  )
}

function fadeTo(next: string) {
  const token = ++generation
  if (fadeTimer !== undefined) clearTimeout(fadeTimer)
  fadeTimer = undefined
  stop()

  if (!viewport.value || reduceMotion()) {
    display.value = next
    fading.value = false
    void nextTick(measure)
    return
  }

  fading.value = true
  fadeTimer = setTimeout(() => {
    if (token !== generation) return
    fadeTimer = undefined
    display.value = next
    void nextTick(() => {
      fading.value = false
      measure()
    })
  }, TIP_FADE_MS)
}

// post：等新文字进了 DOM 再量宽度；淡出期间先不量，换完再量
watch(() => props.text, (next) => {
  if (next === display.value) return
  fadeTo(next)
})

onMounted(() => {
  measure()
  window.addEventListener('resize', measure)
  if (typeof ResizeObserver !== 'undefined' && viewport.value) {
    resizeObserver = new ResizeObserver(measure)
    resizeObserver.observe(viewport.value)
  }
})

onBeforeUnmount(() => {
  generation++
  if (fadeTimer !== undefined) clearTimeout(fadeTimer)
  fadeTimer = undefined
  stop()
  window.removeEventListener('resize', measure)
  resizeObserver?.disconnect()
  resizeObserver = undefined
})
</script>

<template>
  <span ref="viewport" class="tip-viewport" :class="{ 'is-fading': fading }">
    <span ref="track" class="tip-track">
      <span ref="content" class="tip-text">{{ display }}</span>
      <span v-if="scrolling" class="tip-text tip-copy" aria-hidden="true">{{ display }}</span>
    </span>
  </span>
</template>
