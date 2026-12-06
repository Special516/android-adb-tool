<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import SpinnerIcon from '../components/SpinnerIcon.vue'
import { adb } from '../native/adb'
import { useDeviceStore } from '../stores/devices'
import { stateLabel, stateTone } from '../utils/format'

const store = useDeviceStore()
const router = useRouter()

const showConnect = ref(false)
const host = ref('')
const port = ref('5555')
const connecting = ref(false)
const connectMsg = ref('')
const connectOk = ref(false)

// 手机端没有 adb server，无法「自动发现」，只能主动扫端口
const canScan = typeof adb.scan === 'function'
const scanning = ref(false)
const found = ref<string[]>([])

const openingSerial = ref('')
const notice = ref('')
let noticeTimer: number | undefined

function notify(message: string) {
  notice.value = message
  if (noticeTimer) window.clearTimeout(noticeTimer)
  noticeTimer = window.setTimeout(() => {
    notice.value = ''
  }, 4000)
}

// 首次加载时给个明确的加载态，避免闪一下「还没检测到设备」误导人
const booting = computed(() => store.loading && store.devices.length === 0)

interface DeviceCard {
  serial: string
  host: string
  port: number
  name: string
  product?: string
  state: string
  wireless: boolean
  /** 扫描到了但还没建立连接 */
  discovered: boolean
}

function splitSerial(serial: string): { host: string; port: number } {
  const index = serial.lastIndexOf(':')
  if (index <= 0) return { host: serial, port: 5555 }
  return { host: serial.slice(0, index), port: Number(serial.slice(index + 1)) || 5555 }
}

/** 已连接的设备和刚扫描到的地址，统一渲染成卡片 */
const cards = computed<DeviceCard[]>(() => {
  const result: DeviceCard[] = store.devices.map((device) => ({
    serial: device.serial,
    ...splitSerial(device.serial),
    name: device.model || device.product || '未知设备',
    product: device.product,
    state: device.state,
    wireless: device.wireless,
    discovered: false,
  }))

  const known = new Set(result.map((card) => card.serial))
  for (const ip of found.value) {
    const serial = `${ip}:5555`
    if (known.has(serial)) continue
    result.push({
      serial,
      host: ip,
      port: 5555,
      name: '发现的设备',
      state: 'discovered',
      wireless: true,
      discovered: true,
    })
  }
  return result
})

onMounted(async () => {
  await store.boot()
  store.startPolling()
})

onBeforeUnmount(() => {
  store.stopPolling()
  if (noticeTimer) window.clearTimeout(noticeTimer)
})

async function doConnect() {
  if (!host.value.trim()) {
    connectMsg.value = '请填写设备 IP 地址'
    connectOk.value = false
    return
  }
  connecting.value = true
  connectMsg.value = ''
  try {
    const result = await adb.connect(host.value.trim(), Number(port.value) || 5555)
    connectOk.value = result.ok
    connectMsg.value = result.message
    if (result.ok) {
      await store.refresh()
      showConnect.value = false
      host.value = ''
    }
  } catch (err) {
    connectOk.value = false
    connectMsg.value = err instanceof Error ? err.message : String(err)
  } finally {
    connecting.value = false
  }
}

async function scanLan() {
  if (!adb.scan || scanning.value) return
  scanning.value = true
  found.value = []
  connectMsg.value = ''

  try {
    found.value = await adb.scan(5555)
    if (!found.value.length) {
      connectOk.value = false
      connectMsg.value = '没有发现开放 5555 端口的设备，可以手动输入 IP 试试'
      notify(connectMsg.value)
    }
  } catch (err) {
    connectOk.value = false
    connectMsg.value = err instanceof Error ? err.message : String(err)
    notify(connectMsg.value)
  } finally {
    scanning.value = false
  }
}

/**
 * 等目标设备点完「允许」，状态变成 device。
 * 电脑端靠重新拉起授权后再轮询，手机端原生连接本身也会等待并自动重连。
 */
async function waitForDevice(serial: string, timeoutMs = 18000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await new Promise((resolve) => window.setTimeout(resolve, 1000))
    await store.refresh({ silent: true })
    const target = store.devices.find((item) => item.serial === serial)
    if (target?.state === 'device') return true
  }
  notify('等待授权超时，请在设备上点「允许」后重试')
  return false
}

async function openDevice(card: DeviceCard) {
  if (openingSerial.value) return
  openingSerial.value = card.serial
  connectMsg.value = ''

  try {
    let target = store.devices.find((item) => item.serial === card.serial)

    if (!target) {
      const result = await adb.connect(card.host, card.port)
      connectMsg.value = result.message
      connectOk.value = result.ok

      if (!result.ok) {
        // 授权没点是最常见的失败原因：重新拉起一次，等用户点允许后再连
        const needsAuth = /unauthor|未授权|denied|权限/i.test(result.message)
        if (!needsAuth || !adb.reauthorize) {
          notify(result.message)
          return
        }
        notify('正在重新拉起授权，请在设备上点「允许」…')
        const retryAuth = await adb.reauthorize(card.serial)
        if (!retryAuth.ok) {
          notify(retryAuth.message)
          return
        }
        if (!(await waitForDevice(card.serial))) return

        const retry = await adb.connect(card.host, card.port)
        connectMsg.value = retry.message
        connectOk.value = retry.ok
        if (!retry.ok) {
          notify(retry.message)
          return
        }
      }

      await store.refresh()
      target = store.devices.find((item) => item.serial === card.serial)
    }

    if (!target) {
      notify('没有找到这台设备，请重新扫描')
      return
    }

    if (target.state !== 'device') {
      const retryable = ['unauthorized', 'no permissions', 'offline'].includes(target.state)
      if (!retryable || !adb.reauthorize) {
        notify(`设备当前状态：${stateLabel(target.state)}`)
        return
      }
      notify('设备未授权，正在重新拉起授权…')
      const retryAuth = await adb.reauthorize(target.serial)
      notify(retryAuth.message)
      if (!(await waitForDevice(target.serial))) return
    }

    await router.push(`/device/${encodeURIComponent(target.serial)}`)
  } catch (err) {
    notify(err instanceof Error ? err.message : String(err))
  } finally {
    openingSerial.value = ''
  }
}

async function disconnect(serial: string) {
  try {
    await adb.disconnect(serial)
    await store.refresh()
  } catch (err) {
    connectOk.value = false
    connectMsg.value = err instanceof Error ? err.message : String(err)
    notify(connectMsg.value)
  }
}
</script>

<template>
  <section class="page-head">
    <div>
      <h1>设备</h1>
      <p class="sub">
        {{ canScan ? '扫描局域网，或手动输入设备的 IP' : '插上数据线，或输入 IP 连接无线调试' }}
      </p>
    </div>
    <div class="actions">
      <button v-if="canScan" class="btn" :disabled="scanning" @click="scanLan">
        <SpinnerIcon v-if="scanning" size="sm" />
        <span>{{ scanning ? '扫描中…' : '扫描' }}</span>
      </button>
      <button v-else class="btn" :disabled="store.loading" @click="store.refresh()">
        <SpinnerIcon v-if="store.loading" size="sm" />
        <span>{{ store.loading ? '刷新中' : '刷新' }}</span>
      </button>
      <button class="btn primary" @click="showConnect = !showConnect">
        <span>{{ canScan ? '手动连接' : '无线连接' }}</span>
      </button>
    </div>
  </section>

  <section v-if="showConnect" class="panel">
    <div class="panel-head">
      <h2>连接无线调试设备</h2>
    </div>
    <div class="connect-form">
      <input v-model="host" placeholder="设备 IP，如 192.0.2.20" />
      <input v-model="port" placeholder="端口 5555" />
      <button class="btn primary" :disabled="connecting" @click="doConnect">
        <SpinnerIcon v-if="connecting" size="sm" />
        <span>{{ connecting ? '连接中…' : '连接' }}</span>
      </button>
    </div>
    <p v-if="connectMsg" class="hint" :style="{ marginTop: '10px', color: connectOk ? 'var(--ok)' : 'var(--danger)' }">
      {{ connectMsg }}
    </p>
    <p class="hint" style="margin-top: 10px">
      需要先在目标设备上开启「开发者选项 → 网络调试」，并在弹窗里点「允许」。
    </p>
  </section>

  <p v-if="store.env && !store.env.adb.available && !canScan" class="alert danger" style="margin-bottom: 16px">
    没有找到 adb 可执行文件。请确认 vendor/platform-tools/adb 存在，或设置环境变量 ADB_PATH 指向它。
  </p>

  <p v-if="store.error" class="alert danger" style="margin-bottom: 16px">{{ store.error }}</p>

  <div v-if="booting" class="panel loading-block">
    <SpinnerIcon />
    <!-- 电脑端确实是 adb 在扫描；手机端只是读一份已连接的会话列表，不能说成扫描 -->
    <span>{{ canScan ? '正在读取设备列表…' : '正在扫描已连接设备…' }}</span>
  </div>

  <div v-else-if="cards.length" class="grid">
    <div
      v-for="card in cards"
      :key="card.serial"
      class="device-card"
      :class="{ 'is-opening': openingSerial === card.serial }"
      role="button"
      tabindex="0"
      data-action="device-card"
      :data-serial="card.serial"
      @click="openDevice(card)"
      @keydown.enter.prevent="openDevice(card)"
      @keydown.space.prevent="openDevice(card)"
    >
      <div class="title">
        <span>{{ card.name }}</span>
        <span class="pill" :class="stateTone(card.state)">{{ stateLabel(card.state) }}</span>
      </div>
      <div class="serial mono">{{ card.serial }}</div>
      <div class="meta">
        <span v-if="card.wireless" class="tag">无线</span>
        <span v-else class="tag">USB</span>
        <span v-if="card.product" class="tag">{{ card.product }}</span>
      </div>
      <div class="device-card-foot">
        <span class="hint">
          {{
            openingSerial === card.serial
              ? '正在连接…'
              : card.discovered
                ? '点击连接并进入'
                : '点击进入'
          }}
        </span>
        <button v-if="!card.discovered" class="btn sm" @click.stop="disconnect(card.serial)">断开</button>
      </div>
    </div>
  </div>

  <div v-else-if="canScan" class="empty">
    <h3>还没有连接设备</h3>
    <p>手机端没法像电脑那样自动发现设备，需要目标设备先开放调试端口</p>
    <ol class="steps">
      <li>在目标设备上打开「开发者选项 → 网络调试」</li>
      <li>让它和手机连在同一个 WiFi 下</li>
      <li>点右上角「扫描」，或手动输入它的 IP 地址</li>
    </ol>
    <p class="hint" style="margin-top: 18px">
      有些设备（电视、车机）默认不开放网络调试，需要先用电脑插线执行一次 adb tcpip 5555。
    </p>
  </div>

  <div v-else class="empty">
    <h3>还没有检测到设备</h3>
    <p>按下面三步走，设备一般就能出现</p>
    <ol class="steps">
      <li>在手机上打开「设置 → 关于手机」，连续点 7 次「版本号」，解锁开发者选项</li>
      <li>进入「开发者选项」，打开「USB 调试」</li>
      <li>用数据线连上电脑，手机上弹出「允许 USB 调试吗」时点「允许」</li>
    </ol>
    <p class="hint" style="margin-top: 18px">这个页面每 3 秒自动刷新，插上就会自己出现，不用手动点。</p>
  </div>

  <p v-if="notice" class="toast">{{ notice }}</p>
</template>
