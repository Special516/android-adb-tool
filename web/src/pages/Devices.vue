<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import SpinnerIcon from '../components/SpinnerIcon.vue'
import { registerLayer } from '../composables/back'
import { adb } from '../native/adb'
import { useDeviceStore } from '../stores/devices'
import type { OpResult } from '../../shared/types'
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

const AUTH_TIMEOUT_MS = 60_000
const AUTH_POLL_MS = 1000
const AUTH_PENDING_TEXT = '已发起授权请求，请在设备屏幕上点「允许 USB 调试」'
const AUTH_TIMEOUT_TEXT = '等待设备授权超时；本机无法区分设备端点了「取消」还是一直没点，请重新发起授权（Android 11+ 无线调试需重新配对）后重试'

const openingSerial = ref('')
const notice = ref('')
let noticeTimer: number | undefined

const authorizing = ref(false)
const authorizingSerial = ref('')
const authRemaining = ref(Math.ceil(AUTH_TIMEOUT_MS / 1000))
// 点卡片先把弹层亮出来，握手结果回来后再切换文案。
const authRequested = ref(false)
const showPairForm = ref(false)
const pairPort = ref('')
const pairCode = ref('')
const pairing = ref(false)
const pairMsg = ref('')
let authToken = 0
let authDeadline = 0
let authTimeoutTimer: number | undefined
let unregisterAuthLayer: (() => void) | undefined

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

/** 首次握手返回 failed to authenticate 只说明授权框已弹出，不是用户点了拒绝。 */
function isAuthPending(result: OpResult): boolean {
  const text = `${result.raw ?? ''} ${result.message}`
  return Boolean(result.authPending) || /unauthor|未授权|尚未授权|failed to authenticate|authentication failure|允许 USB 调试|授权请求/i.test(text)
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
  if (canScan) window.setTimeout(() => void scanLan(true), 0)
})

onBeforeUnmount(() => {
  store.stopPolling()
  if (noticeTimer) window.clearTimeout(noticeTimer)
  authToken++
  clearAuthWait()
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

async function scanLan(silent = false) {
  if (!adb.scan || scanning.value) return
  scanning.value = true
  found.value = []
  connectMsg.value = ''

  try {
    const hosts = await adb.scan(5555)
    found.value = Array.isArray(hosts) ? hosts : []
    if (!found.value.length && !silent) {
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

function clearAuthWait() {
  if (authTimeoutTimer) window.clearTimeout(authTimeoutTimer)
  authTimeoutTimer = undefined
  authorizing.value = false
  authorizingSerial.value = ''
  authRemaining.value = 0
  authRequested.value = false
  showPairForm.value = false
  pairPort.value = ''
  pairCode.value = ''
  pairMsg.value = ''
  pairing.value = false
  unregisterAuthLayer?.()
  unregisterAuthLayer = undefined
}

function expireAuthorization() {
  if (!authorizing.value) return
  authToken++
  clearAuthWait()
  openingSerial.value = ''
  notify(AUTH_TIMEOUT_TEXT)
}

/** 明确失败（网络不通、地址错误）时立刻收起弹层，别让用户对着等待框空等 */
function abortOpening(message: string) {
  authToken++
  clearAuthWait()
  openingSerial.value = ''
  notify(message)
}

/** 60 秒从用户点卡片那一刻开始算，取消键和安卓返回键都能中断 */
function startAuthWait(serial: string, token: number) {
  if (token !== authToken) return
  authorizingSerial.value = serial
  if (!authDeadline) authDeadline = Date.now() + AUTH_TIMEOUT_MS
  authRemaining.value = Math.max(0, Math.ceil((authDeadline - Date.now()) / 1000))
  authorizing.value = true
  authTimeoutTimer = window.setTimeout(expireAuthorization, AUTH_TIMEOUT_MS)
  unregisterAuthLayer?.()
  unregisterAuthLayer = registerLayer(cancelAuthorization)
}

function cancelAuthorization() {
  authToken++
  clearAuthWait()
  openingSerial.value = ''
  notify('已取消等待授权')
}

/** Android 11+ 撤销授权后不会弹 USB 调试框，只能靠设备上的配对码重新建立信任。 */
async function submitPair() {
  if (!adb.pair || pairing.value || !authorizingSerial.value) return
  const token = authToken
  const port = Number(pairPort.value.trim())
  const code = pairCode.value.trim()
  if (!Number.isInteger(port) || port <= 0 || port > 65535 || !/^\d{6,}$/.test(code)) {
    pairMsg.value = '请填写手机上显示的配对端口和 6 位配对码'
    return
  }

  pairing.value = true
  pairMsg.value = ''
  try {
    const { host } = splitSerial(authorizingSerial.value)
    const result = await adb.pair(host, port, code)
    if (token !== authToken) return
    pairMsg.value = result.message
    if (!result.ok) return

    // 配对成功后等设备状态自动变成 device；等待循环会负责进入详情页。
    await store.refresh({ silent: true })
    if (token !== authToken) return
    showPairForm.value = false
  } catch (err) {
    if (token === authToken) pairMsg.value = err instanceof Error ? err.message : String(err)
  } finally {
    if (token === authToken) pairing.value = false
  }
}

/**
 * 等目标设备点完「允许」。
 *
 * adb 只能告诉本机设备最终是 device / unauthorized，不会区分「还没点」、
 * 「点了取消」和「拒绝了本机密钥」；failed to authenticate 在授权框刚弹出时
 * 也会出现。因此这里只根据设备状态判断是否成功，其余情况一直等到超时。
 */
async function waitForDevice(serial: string, token: number): Promise<'authorized' | 'canceled' | 'timeout'> {
  const waitStarted = Date.now()
  let probeDone = false
  while (token === authToken && Date.now() < authDeadline) {
    await new Promise((resolve) => window.setTimeout(resolve, AUTH_POLL_MS))
    if (token !== authToken) return 'canceled'

    authRemaining.value = Math.max(0, Math.ceil((authDeadline - Date.now()) / 1000))
    await store.refresh({ silent: true })
    if (token !== authToken) return 'canceled'

    const target = store.devices.find((item) => item.serial === serial)
    if (target?.state === 'device') return 'authorized'

    // 个别无线 adb server 不会主动刷新 transport，延迟补一次握手即可。
    // 握手失败不能推断用户取消了授权：弹框还在等待时也会返回同样的错误。
    if (serial.includes(':') && !probeDone && Date.now() - waitStarted >= 2000) {
      probeDone = true
      const { host, port } = splitSerial(serial)
      const probe = await adb.connect(host, port, 0)
      if (token !== authToken) return 'canceled'
      if (probe.ok) {
        await store.refresh({ silent: true })
        if (token !== authToken) return 'canceled'
        if (store.devices.find((item) => item.serial === serial)?.state === 'device') return 'authorized'
      }
    }
  }

  if (token !== authToken) return 'canceled'
  notify(AUTH_TIMEOUT_TEXT)
  return 'timeout'
}

async function openDevice(card: DeviceCard) {
  if (openingSerial.value) return
  const token = ++authToken
  openingSerial.value = card.serial
  connectMsg.value = ''
  authDeadline = Date.now() + AUTH_TIMEOUT_MS

  let target = store.devices.find((item) => item.serial === card.serial)
  if (target?.state === 'device') {
    openingSerial.value = ''
    await router.push(`/device/${encodeURIComponent(card.serial)}`)
    return
  }

  try {
    if (target && !['unauthorized', 'no permissions', 'offline'].includes(target.state)) {
      notify(`设备当前状态：${stateLabel(target.state)}`)
      return
    }

    // 点卡片就亮出等待弹层：原生握手的授权探测可能要等好几秒，不能让它挡住反馈。
    // 明确的网络错误会在下面立刻收掉弹层，不会一直挂在那里。
    if (!authorizing.value) startAuthWait(card.serial, token)

    // 先验证授权状态；未授权时立即发起一次授权请求，然后进入等待。
    if (!target) {
      const result = await adb.connect(card.host, card.port, 0)
      if (token !== authToken) return
      connectMsg.value = result.message
      connectOk.value = result.ok
      if (!result.ok && !isAuthPending(result)) {
        abortOpening(result.message)
        return
      }
    } else if (adb.reauthorize) {
      // 电脑端：重置这台设备的传输并重新握手，让设备屏幕弹出授权框。
      const request = await adb.reauthorize(card.serial)
      if (token !== authToken) return
      connectMsg.value = request.message
      connectOk.value = request.ok
      if (!request.ok && !isAuthPending(request)) {
        abortOpening(request.message)
        return
      }
    } else {
      // 手机端没有 reauthorize：直接握手就会让设备弹授权框。
      const result = await adb.connect(card.host, card.port, 0)
      if (token !== authToken) return
      connectMsg.value = result.message
      connectOk.value = result.ok
      if (!result.ok && !isAuthPending(result)) {
        abortOpening(result.message)
        return
      }
    }

    authRequested.value = true
    // 请求可能已经完成授权（例如设备之前只是 offline），先确认一次。
    await store.refresh({ silent: true })
    if (token !== authToken) return
    if (store.devices.find((item) => item.serial === card.serial)?.state === 'device') {
      await router.push(`/device/${encodeURIComponent(card.serial)}`)
      return
    }

    if ((await waitForDevice(card.serial, token)) !== 'authorized') return
    await store.refresh({ silent: true })
    if (token !== authToken) return
    target = store.devices.find((item) => item.serial === card.serial)
    if (!target || target.state !== 'device') {
      notify(target ? `设备当前状态：${stateLabel(target.state)}` : '没有找到这台设备，请重新扫描')
      return
    }

    if (token === authToken) await router.push(`/device/${encodeURIComponent(target.serial)}`)
  } catch (err) {
    if (token === authToken) abortOpening(err instanceof Error ? err.message : String(err))
  } finally {
    if (token === authToken) {
      openingSerial.value = ''
      clearAuthWait()
    }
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
      <button v-if="canScan" class="btn" :disabled="scanning" @click="scanLan()">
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
    <span>正在扫描已连接设备…</span>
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
    <h3>还没有检测到设备</h3>
    <p>需要目标设备开放 ADB 调试端口，并与本机处于同一局域网；也可以通过 USB 调试连接</p>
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

  <div v-if="authorizing" class="overlay auth-overlay" role="alertdialog" aria-modal="true" @click.self="cancelAuthorization">
    <div class="sheet auth-sheet">
      <div class="sheet-head">
        <div class="sheet-title">
          <h3>等待设备授权</h3>
          <p class="mono">{{ authorizingSerial }}</p>
        </div>
      </div>
      <div class="sheet-body">
        <div class="loading-block">
          <SpinnerIcon />
          <span>{{ authRequested ? AUTH_PENDING_TEXT : '正在连接设备并请求授权…' }}</span>
        </div>
        <p class="hint auth-countdown">剩余 {{ authRemaining }} 秒，超时后会自动提示。</p>
        <p class="hint">本机只能看到设备最终是否授权，无法判断设备端是否点了「取消」；点取消后请重新点卡片发起授权。</p>
        <p class="hint">
          Android 11+ 撤销授权后可能不会再弹这个框。若手机上没有提示，请在「开发者选项 → 无线调试 → 使用配对码配对设备」里查看端口和配对码，然后在下方重新配对。
        </p>
        <div v-if="adb.pair && showPairForm" class="connect-form">
          <input v-model="pairPort" placeholder="配对端口，如 37685" data-action="pair-port" />
          <input v-model="pairCode" placeholder="6 位配对码" data-action="pair-code" />
          <button class="btn primary" data-action="submit-pair" :disabled="pairing" @click="submitPair">
            <SpinnerIcon v-if="pairing" size="sm" />
            <span>{{ pairing ? '配对中…' : '配对并连接' }}</span>
          </button>
        </div>
        <p v-if="pairMsg" class="hint" data-action="pair-msg">{{ pairMsg }}</p>
      </div>
      <div class="sheet-actions">
        <button v-if="adb.pair" class="btn" data-action="show-pair" @click="showPairForm = !showPairForm">
          {{ showPairForm ? '收起配对' : '改用配对码配对' }}
        </button>
        <button class="btn" data-action="cancel-auth" @click="cancelAuthorization">取消等待</button>
      </div>
    </div>
  </div>

  <p v-if="notice" class="toast">{{ notice }}</p>
</template>
