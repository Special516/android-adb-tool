<script setup lang="ts">
import { ref } from 'vue'
import { adb } from '../native/adb'

const props = defineProps<{ serial: string }>()

const command = ref('getprop ro.product.model')
const output = ref('')
const errorOutput = ref('')
const exitCode = ref<number | null>(null)
const running = ref(false)
const message = ref('')

const EXAMPLES = ['getprop ro.product.model', 'pm list packages -3', 'df -h /data', 'wm size']

async function execute() {
  const cmd = command.value.trim()
  if (!cmd || running.value) return
  running.value = true
  message.value = ''
  output.value = ''
  errorOutput.value = ''
  exitCode.value = null
  try {
    const result = await adb.shell(props.serial, cmd)
    output.value = result.stdout ?? ''
    errorOutput.value = result.stderr ?? ''
    exitCode.value = result.code ?? 0
  } catch (err) {
    message.value = err instanceof Error ? err.message : String(err)
  } finally {
    running.value = false
  }
}

function clearCommand() {
  command.value = ''
  output.value = ''
  errorOutput.value = ''
  exitCode.value = null
  message.value = ''
}
</script>

<template>
  <header class="device-head">
    <div>
      <h1>ADB 命令</h1>
      <p class="sub mono">{{ props.serial }}</p>
    </div>
  </header>

  <section class="panel">
    <div class="panel-head">
      <h2>执行命令</h2>
    </div>
    <textarea
      v-model="command"
      class="cmd-input mono"
      rows="3"
      data-action="shell-input"
      placeholder="输入 shell 命令"
      @keyup.ctrl.enter="execute"
      @keyup.meta.enter="execute"
    />
    <div class="cmd-chips">
      <button v-for="example in EXAMPLES" :key="example" class="cmd-chip" @click="command = example">
        {{ example }}
      </button>
    </div>
    <div class="cmd-actions">
      <button class="btn primary" data-action="shell-run" :disabled="running || !command.trim()" @click="execute">
        {{ running ? '执行中…' : '执行' }}
      </button>
      <button class="btn ghost" data-action="shell-clear" :disabled="running" @click="clearCommand">清空</button>
    </div>
    <p class="hint cmd-hint">命令在目标设备上以 shell 权限执行，Ctrl+Enter 可快速执行。</p>
  </section>

  <section v-if="exitCode !== null || message" class="panel">
    <div class="panel-head">
      <h2>执行结果</h2>
      <span v-if="exitCode !== null" class="pill" :class="exitCode === 0 ? 'ok' : 'danger'">
        退出码 {{ exitCode }}
      </span>
    </div>
    <p v-if="message" class="alert danger" data-action="shell-message">{{ message }}</p>
    <template v-else>
      <pre class="cmd-output mono" data-action="shell-output">{{ output || '（无输出）' }}</pre>
      <pre v-if="errorOutput" class="cmd-output cmd-error mono" data-action="shell-error">{{ errorOutput }}</pre>
    </template>
  </section>
</template>
