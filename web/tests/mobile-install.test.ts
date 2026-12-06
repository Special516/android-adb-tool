import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')

describe('手机端安装应用', () => {
  it('原生层走 dadb install，MIUI 拦静默安装时有系统安装器回退', () => {
    const plugin = read('../android/app/src/main/java/com/funtal/adbtool/AdbBridgePlugin.kt')

    expect(plugin).toMatch(/fun installFile\(/)
    expect(plugin).toMatch(/dadb\.install\(source, "-r", "-d"\)/)
    expect(plugin).toMatch(/USER_RESTRICTED/)
    expect(plugin).toMatch(/com\.miui\.packageinstaller/)
    expect(plugin).toMatch(/INSTALL_PACKAGE/)
  })

  it('手机端 client 把选择到的文件交给原生层，装完删缓存', () => {
    const client = read('src/native/capacitorClient.ts')

    expect(client).toMatch(/async install\(serial: string, file\?: File\)/)
    expect(client).toMatch(/AdbBridge\.pickFile\(\)/)
    expect(client).toMatch(/AdbBridge\.installFile\(/)
    expect(client).toMatch(/AdbBridge\.deleteFile/)
  })

  it('原生层把 dadb 的 stderr 也传回前端，不再吞掉 pm clear 的错误', () => {
    const plugin = read('../android/app/src/main/java/com/funtal/adbtool/AdbBridgePlugin.kt')

    expect(plugin).toMatch(/result\.put\("stdout", response\.output\)/)
    expect(plugin).toMatch(/result\.put\("stderr", response\.errorOutput\)/)
    expect(plugin).toMatch(/result\.put\("code", response\.exitCode\)/)
  })
})
