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

  it('helper 图标改为一次命令批量读取，不再逐个走原生桥', () => {
    const client = read('src/native/capacitorClient.ts')

    expect(client).toMatch(/preloadHelperIcons/)
    expect(client).toMatch(/ADBTOOL-ICON-/)
    expect(client).toMatch(/base64 \$\{shellQuote\(entry\.iconPath\)\}/)
    // 图标整批读取放到后台，不挡住列表先显示；后续 appMeta 会等这个任务。
    expect(client).toMatch(/const iconTask = preloadHelperIcons\(serial, packages, generation\)/)
    expect(client).toMatch(/await helperIconLoading\.get\(serial\)/)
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

describe('helper 在 MIUI 上的兼容性', () => {
  it('不创建 system context，直接拿 package binder 并从 APK 资源读名称图标', () => {
    const server = read('../android/adbhelper-server/src/main/java/com/funtal/adbtool/helper/Server.java')
    expect(server).toMatch(/IPackageManager\$Stub/)
    expect(server).toMatch(/getInstalledPackages/)
    expect(server).toMatch(/addAssetPath/)
    // MIUI 会把自适应图标降级成纯色背景，用原生 ResourcesImpl 绕开主题化。
    expect(server).toMatch(/ResourcesImpl/)
    expect(server).toMatch(/plainResources/)
    expect(server).not.toMatch(/systemMain\(\)/)
    expect(server).not.toMatch(/createSystemContext/)
  })
})

describe('手机端连接握手', () => {
  const plugin = readFileSync(
    resolve(process.cwd(), '../android/app/src/main/java/com/funtal/adbtool/AdbBridgePlugin.kt'),
    'utf8',
  )

  it('create 之后主动跑探针，不把没握手的连接当成在线', () => {
    // dadb 2.0.0 的 create() 只建 TCP，未授权时也返回成功，
    // 必须马上跑一条 shell 把握手失败逼出来，否则详情页会一直「读取中」
    expect(plugin).toMatch(/fun ensureAuthorized\(/)
    expect(plugin).toMatch(/probe\.shell\("echo ok"\)/)
    expect(plugin).toMatch(/ensureAuthorized\(host, port, connectTimeoutMs, probeTimeoutMs\)/)
    // 前端传 waitAuthMs=0 时只做一次短探针，避免弹层出现前空等 6 秒
    expect(plugin).toMatch(/FAST_HANDSHAKE_PROBE_MS/)
    expect(plugin).toMatch(/if \(waitAuthMs <= 0\) FAST_HANDSHAKE_PROBE_MS/)
    // 探针连接必须关掉，握手通过后另建正常超时的连接
    expect(plugin).toMatch(/probe\.closeQuietly\(\)/)
    expect(plugin).toMatch(/socketTimeout = SOCKET_TIMEOUT_MS/)
    expect(plugin).toMatch(/SOCKET_TIMEOUT_MS = 120_000/)
  })

  it('每台设备有自己的命令线程，扫描和连接不占用命令线程', () => {
    expect(plugin).not.toMatch(/worker\.execute/)
    expect(plugin).toMatch(/val executor: ExecutorService = Executors\.newFixedThreadPool\(SESSION_THREADS\)/)
    expect(plugin).toMatch(/scanner\.execute \{/)
    expect(plugin).toMatch(/control\.execute \{/)
  })

  it('重连同一台设备时先把旧连接标成已断，失败后不会继续显示在线', () => {
    expect(plugin).toMatch(/sessionOf\(serial\)\?\.let \{ markDropped\(it\) \}/)
    expect(plugin).toMatch(/previous\?\.let \{ retire\(it\) \}/)
    // 迟到的重连结果不能挂回已被替换的会话
    expect(plugin).toMatch(/if \(session\.closed\) \{\s*\/\/[^\n]*\n\s*dadb\.closeQuietly\(\)/)
  })

  it('helper 用 SHA-1 判断是否需要重推，并校验 scope', () => {
    expect(plugin).toMatch(/sha1sum \$remote/)
    expect(plugin).not.toMatch(/stat -c %s/)
    expect(plugin).toMatch(/if \(scope !in HELPER_SCOPES\)/)
  })

  it('握手失败当作未授权，等用户点允许后重试而不是判成网络失败', () => {
    expect(plugin).toMatch(/isHandshakeFailure\(/)
    expect(plugin).toMatch(/message\.contains\("handshake", ignoreCase = true\)/)
    expect(plugin).toMatch(/if \(isHandshakeFailure\(cause\)\) return true/)
    expect(plugin).toMatch(/catch \(error: IllegalStateException\)/)
    expect(plugin).toMatch(/AUTH_RETRY_INTERVAL_MS/)
    // 未授权提示要写清楚是「允许调试」
    expect(plugin).toMatch(/UNAUTH_HINT = "设备未授权：请在目标设备屏幕上点「允许调试」/)
  })

  it('握手失败的设备判成掉线，触发后台重连', () => {
    // exec 里 isDropped 为真才会 markDropped + reconnect
    expect(plugin).toMatch(/if \(isHandshakeFailure\(cause\)\) return true/)
    expect(plugin).toMatch(/markDropped\(session\)/)
    expect(plugin).toMatch(/reconnect\(session\)/)
  })
})
