package com.funtal.adbtool

import android.app.Activity
import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.OpenableColumns
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import dadb.AdbKeyPair
import dadb.Dadb
import dadb.InstallResult
import dadb.orThrow
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.util.Collections
import java.net.SocketTimeoutException
import java.security.MessageDigest
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit

/**
 * ADB 桥。
 *
 * 这一层只负责「开 socket + 跑命令 + 把二进制落到文件」。所有业务语义
 * （设备信息怎么解析、应用名怎么解、错误怎么翻译）都在 TypeScript 的 shared/ 里，
 * 电脑端和手机端跑的是同一份。
 *
 * 为什么二进制一律落盘而不是走桥：截图 3MB、资源表最大 10MB，
 * 转成 base64 塞进 JSON 再穿过 WebView 桥又慢又占内存。
 * 落到缓存目录后，网页这边用 fetch 直接读，走的是 WebView 自己的本地服务。
 */
@CapacitorPlugin(name = "AdbBridge")
class AdbBridgePlugin : Plugin() {

    private class Session(val host: String, val port: Int) {
        // 为 null 表示连接已断（比如设备重启了），正等待重连
        @Volatile var connection: Dadb? = null
        @Volatile var reconnecting = false
        @Volatile var lastAttempt = 0L
        @Volatile var model = ""
        @Volatile var product = ""
        /** 会话被断开或被新连接替换后置位；迟到的重连结果要直接关掉，不能再挂回来 */
        @Volatile var closed = false

        /**
         * 每台设备自己的命令线程。dadb 一条连接支持多路并发 stream（每个 stream 独立队列，写入有锁），
         * 所以同一台设备也给几个线程：helper 读应用的同时，设备信息、图标读取不用排队。
         */
        val executor: ExecutorService = Executors.newFixedThreadPool(SESSION_THREADS)
    }

    companion object {
        /** 首次连接时等用户在目标设备上点「允许」的最长时间 */
        private const val AUTH_WAIT_MS = 15000L
        /** 未授权提示 */
        private const val UNAUTH_HINT = "设备未授权：请在目标设备屏幕上点「允许调试」，然后重新连接"
        /** 握手探针的超时。未授权时要卡到这里才报错，别设太长堵住重连线程 */
        private const val HANDSHAKE_PROBE_MS = 6000
        /**
         * 前端点卡片时传 waitAuthMs=0，只要知道「还没授权」就够，不必等满 6 秒。
         * 弹层会在 JS 端立刻显示，这里越快返回，文案就能越早从「正在连接」切到「等待授权」。
         */
        private const val FAST_HANDSHAKE_PROBE_MS = 1200
        /** 等待用户点允许的轮询间隔 */
        private const val AUTH_RETRY_INTERVAL_MS = 1200L
        /** 断线后两次重连尝试之间的最小间隔 */
        private const val RECONNECT_INTERVAL_MS = 5000L
        /** 发出重启这类命令后，等它多久就不再等了 */
        private const val DETACHED_GRACE_MS = 1500L
        /** 临时截图超过这个时长就清掉 */
        private const val SHOT_TTL_MS = 24 * 3600_000L
        private val SAFE_NAME = Regex("^[A-Za-z0-9_./-]{1,80}$")
        /** 文件名里只留这些字符，避免 ../../ 之类的名字落到 Download 外面 */
        private val UNSAFE_NAME = Regex("[^A-Za-z0-9_.-]")
        private val DROPPED_WORDS = Regex("(?i)closed|reset|\\beof\\b|broken pipe|end of stream")
        /** 每台设备的并发命令数 */
        private const val SESSION_THREADS = 4
        /**
         * 命令连接的读超时。超时会让 dadb 整条连接失效，所以不能太短：
         * 大 APK 安装校验、pm clear 大应用时设备可能一两分钟不吐任何字节。
         */
        private const val SOCKET_TIMEOUT_MS = 120_000
        private val HELPER_SCOPES = setOf("all", "third", "system")
    }

    // 命令在各自设备的 Session.executor 上执行；下面几个线程只做和具体命令无关的事，
    // 互不阻塞：扫描网段要等十几秒，不能堵住连接和命令。
    private val control = Executors.newSingleThreadExecutor()
    private val scanner = Executors.newSingleThreadExecutor()
    private val io = Executors.newSingleThreadExecutor()
    private val reconnector = Executors.newSingleThreadExecutor()
    /** 打包进 App 的 helper 的 SHA-1，首次用到时算一次 */
    @Volatile private var helperSha1: String? = null
    private val sessions = LinkedHashMap<String, Session>()

    private val cacheRoot: File get() = context.cacheDir

    override fun load() {
        // 上次留下的截图占地方，启动时在后台清一遍
        Thread { cleanOldShots() }.start()
    }

    // ---------- 密钥 ----------

    private fun keyPair(): AdbKeyPair {
        // dadb 默认读 ~/.android/adbkey，Android 上 user.home 不可写，
        // 必须显式指向 App 私有目录
        val dir = File(context.filesDir, "adb-keys")
        if (!dir.exists()) dir.mkdirs()

        val privateKey = File(dir, "adbkey")
        val publicKey = File(dir, "adbkey.pub")
        if (!privateKey.exists()) {
            AdbKeyPair.generate(privateKey, publicKey)
        }
        return AdbKeyPair.read(privateKey, publicKey)
    }

    // ---------- 环境与扫描 ----------

    @PluginMethod
    fun getEnv(call: PluginCall) {
        val adb = JSObject()
        adb.put("available", true)
        adb.put("path", "dadb")
        adb.put("version", "dadb 2.0.0")

        val result = JSObject()
        result.put("platform", "android")
        result.put("adb", adb)
        result.put("deviceCount", synchronized(sessions) { sessions.count { it.value.connection != null } })
        call.resolve(result)
    }

    /**
     * 扫描局域网内开放 ADB 端口的主机。手机端没有 adb server，只能主动探活。
     *
     * 刻意不扫 127.0.0.1：那是手机自己。它多半开着无线调试（我们平时就是连着它调试的），
     * 扫出来会让人以为发现了别的设备，点进去其实连的是本机。
     */
    @PluginMethod
    fun scan(call: PluginCall) {
        val port = call.getInt("port") ?: 5555
        val timeoutMs = call.getInt("timeoutMs") ?: 300
        val candidates = lanCandidates()

        scanner.execute {
            try {
                val found = Collections.synchronizedSet(LinkedHashSet<String>())
                if (candidates.isNotEmpty()) {
                    val pool = Executors.newFixedThreadPool(64)
                    val latch = CountDownLatch(candidates.size)

                    for (ip in candidates) {
                        pool.execute {
                            try {
                                if (probe(ip, port, timeoutMs)) found.add(ip)
                            } finally {
                                latch.countDown()
                            }
                        }
                    }

                    latch.await(25, TimeUnit.SECONDS)
                    pool.shutdownNow()
                }

                val array = JSArray()
                // 按数字大小排（192.0.2.9 排在 192.0.2.10 前面），纯字符串排序做不到
                found.sortedWith(Comparator { a, b -> compareIp(ipKey(a), ipKey(b)) }).forEach { array.put(it) }

                val result = JSObject()
                result.put("hosts", array)
                result.put("port", port)
                call.resolve(result)
            } catch (error: Exception) {
                call.reject(error.message ?: "扫描失败")
            }
        }
    }

    // ---------- 会话管理 ----------

    @PluginMethod
    fun connections(call: PluginCall) {
        val stale = mutableListOf<Session>()
        val list = JSArray()

        synchronized(sessions) {
            for ((serial, session) in sessions) {
                val live = session.connection != null
                val item = JSObject()
                item.put("serial", serial)
                item.put("state", if (live) "device" else "offline")
                // 连上的那一刻读好了型号，列表里就不用再跑一趟命令
                item.put("model", session.model)
                item.put("product", session.product)
                item.put("usable", live)
                item.put("wireless", true)
                list.put(item)

                if (!live && !session.reconnecting) stale.add(session)
            }
        }

        // 每次轮询都顺手推一把断掉的会话，设备重启完会自己回到列表里
        stale.forEach { reconnect(it) }

        val result = JSObject()
        result.put("devices", list)
        call.resolve(result)
    }

    /** 推送并通过 app_process 启动临时 PackageManager helper，不安装 APK。 */
    @PluginMethod
    fun helperApps(call: PluginCall) {
        val serial = call.getString("serial")?.trim()
        val scope = call.getString("scope")?.trim() ?: "all"
        if (scope !in HELPER_SCOPES) {
            call.reject("不支持的应用范围：$scope")
            return
        }
        if (serial.isNullOrEmpty()) {
            call.reject("缺少设备标识")
            return
        }
        val session = sessionOf(serial)
        if (session == null) {
            call.reject("设备未连接：$serial")
            return
        }
        runOn(session, call) {
            val dadb = session.connection
            if (dadb == null) {
                call.reject("设备连接已断开")
                return@runOn
            }
            val root = "/data/local/tmp/adbtool"
            val remote = "$root/adbhelper-server.apk"
            // 同一台设备的命令线程有好几个，部署和运行 helper 必须串行，免得两次刷新同时往一个文件里推
            synchronized(session) {
                try {
                    val local = helperApk()
                    val expected = helperSha1 ?: sha1(local).also { helperSha1 = it }
                    // 设备端 helper 的哈希与 App 内置的一致才跳过推送。只比大小会漏掉「改了代码但大小没变」。
                    // 设备没有 sha1sum 时输出为空，按需要推送处理。文件损坏也会被哈希发现，不必失败后再重推。
                    val probe = dadb.shell("sha1sum $remote 2>/dev/null").output.trim().split(Regex("\\s+")).firstOrNull().orEmpty()
                    if (!probe.equals(expected, ignoreCase = true)) {
                        dadb.shell("mkdir -p $root")
                        dadb.push(local, remote, 420, System.currentTimeMillis() / 1000).orThrow()
                    }
                    val output = dadb.shell("CLASSPATH=$remote app_process / com.funtal.adbtool.helper.Server root=$root scope=$scope")
                    if (output.exitCode != 0 || output.errorOutput.contains("helper-error")) {
                        call.reject(output.errorOutput.ifBlank { "helper 读取应用失败" })
                    } else {
                        call.resolve(JSObject().put("output", output.output))
                    }
                } catch (error: Exception) {
                    fail(call, session, error)
                }
            }
        }
    }

    /**
     * App 内置的 helper 拷到缓存目录给 dadb push 用。每个进程只拷一次：
     * App 升级会换掉 assets 并重启进程，届时重新拷贝、重新算哈希。
     */
    @Volatile private var helperCopied = false

    private fun helperApk(): File {
        val local = File(cacheRoot, "adbhelper-server.apk")
        if (!helperCopied || !local.exists()) {
            context.assets.open("adbhelper-server.apk").use { input ->
                FileOutputStream(local).use { input.copyTo(it) }
            }
            helperSha1 = null
            helperCopied = true
        }
        return local
    }

    private fun sha1(file: File): String {
        val digest = MessageDigest.getInstance("SHA-1")
        FileInputStream(file).use { input ->
            val buffer = ByteArray(8192)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    @PluginMethod
    fun connect(call: PluginCall) {
        val host = call.getString("host")?.trim()
        if (host.isNullOrEmpty()) {
            call.reject("请填写设备 IP 地址")
            return
        }
        val port = call.getInt("port") ?: 5555
        val serial = serialOf(host, port)
        // 前端可以传 0 让握手失败立刻返回，由前端统一显示等待弹层、倒计时和取消按钮。
        // 不传时仍沿用原生内部的 15 秒等待，保持其他调用方行为不变。
        val waitAuthMs = (call.getInt("waitAuthMs")?.toLong() ?: AUTH_WAIT_MS).coerceAtLeast(0)

        control.execute {
            try {
                // 重连同一台设备：先把旧连接标成已断。新连接失败时，旧会话留在列表里显示离线、
                // 由后台继续重连；不能让它带着一个已关闭的连接继续显示「在线」。
                sessionOf(serial)?.let { markDropped(it) }

                val dadb = open(host, port, waitAuthMs)
                val session = Session(host, port)
                session.connection = dadb
                readIdentity(session)

                val previous = synchronized(sessions) { sessions.put(serial, session) }
                previous?.let { retire(it) }

                val label = session.model.ifEmpty { serial }
                val result = JSObject()
                result.put("ok", true)
                result.put("serial", serial)
                result.put("model", session.model)
                result.put("message", "已连接 $label（$serial）")
                call.resolve(result)
            } catch (error: Exception) {
                call.reject(describe(error))
            }
        }
    }

    @PluginMethod
    fun disconnect(call: PluginCall) {
        val serial = call.getString("serial")
        if (serial.isNullOrEmpty()) {
            call.reject("缺少设备标识")
            return
        }

        control.execute {
            val session = synchronized(sessions) { sessions.remove(serial) }
            session?.let { retire(it) }
            val result = JSObject()
            result.put("ok", true)
            result.put("message", "已断开 $serial")
            call.resolve(result)
        }
    }

    private fun serialOf(host: String, port: Int) = "$host:$port"

    private fun sessionOf(serial: String): Session? = synchronized(sessions) { sessions[serial] }

    /**
     * 确认目标设备已授权本机的 adb key。
     *
     * dadb 2.0.0 的 create() 只建立 TCP 连接，认证握手推迟到第一条 shell：
     * 未授权时 create 照样返回成功，shell 却要卡满 socketTimeout 才抛
     * AdbConnectException("Connection handshake failed")。这就是「列表显示在线、
     * 点进详情一直读取中」的根源。这里用一条短超时的探针把握手逼出来，
     * 失败就当作未授权重试，绝不把没握手成功的连接存进会话。
     */
    private fun ensureAuthorized(host: String, port: Int, connectTimeoutMs: Int, probeTimeoutMs: Int = HANDSHAKE_PROBE_MS) {
        val probe = Dadb.create(host, port, keyPair(), connectTimeout = connectTimeoutMs, socketTimeout = probeTimeoutMs)
        try {
            probe.shell("echo ok")
        } catch (error: dadb.AdbConnectException) {
            throw IllegalStateException(UNAUTH_HINT, error)
        } catch (error: dadb.AdbAuthException) {
            throw IllegalStateException(UNAUTH_HINT, error)
        } catch (error: dadb.AdbTimeoutException) {
            // 短探针下慢响应也会超时；对调用方来说同样是「还没确认授权」。
            throw IllegalStateException(UNAUTH_HINT, error)
        } finally {
            probe.closeQuietly()
        }
    }

    private fun Dadb.closeQuietly() {
        try {
            close()
        } catch (_: Exception) {
        }
    }

    /** 建立连接。目标设备还没点「允许」时授权框一直弹在那儿，这里等一等再试，免去用户反复点连接 */
    private fun open(host: String, port: Int, waitAuthMs: Long, connectTimeoutMs: Int = 5000): Dadb {
        val deadline = System.currentTimeMillis() + waitAuthMs
        // 前端自己倒计时、自己显示弹层时，只需要一句「还没授权」，不必用 6 秒去确认。
        val probeTimeoutMs = if (waitAuthMs <= 0) FAST_HANDSHAKE_PROBE_MS else HANDSHAKE_PROBE_MS
        while (true) {
            try {
                ensureAuthorized(host, port, connectTimeoutMs, probeTimeoutMs)
                // 探针用的是短超时连接，握手通过后另建一条正常超时的连接给后续命令用，
                // 免得截图这种耗时命令被 6 秒的探针超时误伤
                return Dadb.create(host, port, keyPair(), connectTimeout = connectTimeoutMs, socketTimeout = SOCKET_TIMEOUT_MS)
            } catch (error: dadb.AdbAuthException) {
                if (System.currentTimeMillis() >= deadline) throw IllegalStateException(UNAUTH_HINT, error)
                Thread.sleep(AUTH_RETRY_INTERVAL_MS)
            } catch (error: dadb.AdbConnectException) {
                // 探针会把握手失败转成 IllegalStateException，走到这里说明是网络层真连不上
                throw IllegalStateException("连接失败：确认目标设备已开启网络调试，且和本机在同一个网络", error)
            } catch (error: IllegalStateException) {
                // 未授权（握手失败）：授权框弹出后等用户点「允许」，期间反复重试
                if (System.currentTimeMillis() >= deadline) throw error
                Thread.sleep(AUTH_RETRY_INTERVAL_MS)
            }
        }
    }

    /** 读型号，给设备列表显示用。读不到不影响连接，只是显示成 IP */
    private fun readIdentity(session: Session) {
        val dadb = session.connection ?: return
        try {
            val output = dadb.shell("echo @@model; getprop ro.product.model; echo @@product; getprop ro.product.name").output
            var current = ""
            for (raw in output.split('\n')) {
                val line = raw.trim()
                if (line.startsWith("@@")) {
                    current = line.substring(2)
                } else if (current == "model" && session.model.isEmpty()) {
                    session.model = line
                } else if (current == "product" && session.product.isEmpty()) {
                    session.product = line
                }
            }
        } catch (_: Exception) {
            // 读不到型号不算失败
        }
    }

    /** 连接断了。后台开始尝试重连，期间列表里这台设备显示为离线 */
    private fun markDropped(session: Session) {
        val dead = session.connection
        session.connection = null
        try {
            dead?.close()
        } catch (_: Exception) {
        }
    }

    /** 会话不再使用（用户断开或被新连接替换）：关连接、停线程，排队中的命令会因连接为空被拒绝 */
    private fun retire(session: Session) {
        session.closed = true
        markDropped(session)
        session.executor.shutdown()
    }

    /**
     * 把命令放到设备自己的线程上。会话刚被替换或断开时线程池已关闭，直接告诉前端连接已断。
     */
    private fun runOn(session: Session, call: PluginCall, task: () -> Unit) {
        try {
            session.executor.execute(task)
        } catch (_: RejectedExecutionException) {
            call.reject("设备连接已断开")
        }
    }

    /** 命令执行出错的统一处理：连接层断了就标离线并重连，否则如实报告命令的错误 */
    private fun fail(call: PluginCall, session: Session, error: Throwable) {
        if (isDropped(error)) {
            markDropped(session)
            reconnect(session)
            call.reject(
                if (isTimeout(error)) "设备超过 ${SOCKET_TIMEOUT_MS / 1000} 秒没有响应，连接已重置，正在重连"
                else "设备连接已断开"
            )
        } else {
            call.reject(describe(error))
        }
    }

    private fun isTimeout(error: Throwable): Boolean {
        var cause: Throwable? = error
        var depth = 0
        while (cause != null && depth < 5) {
            if (cause is SocketTimeoutException || cause is dadb.AdbTimeoutException) return true
            cause = cause.cause
            depth += 1
        }
        return false
    }

    private fun reconnect(session: Session) {
        reconnector.execute {
            val now = System.currentTimeMillis()
            if (session.connection != null || session.reconnecting || now - session.lastAttempt < RECONNECT_INTERVAL_MS) return@execute
            session.reconnecting = true
            session.lastAttempt = now
            try {
                if (session.closed) return@execute
                val dadb = open(session.host, session.port, 0, connectTimeoutMs = 2000)
                if (session.closed) {
                    // 重连期间会话已被断开或替换，这条连接没人用了
                    dadb.closeQuietly()
                    return@execute
                }
                session.connection = dadb
                readIdentity(session)
            } catch (_: Exception) {
                // 还没回来，下次轮询再试
            } finally {
                session.reconnecting = false
            }
        }
    }

    // ---------- 执行命令 ----------

    @PluginMethod
    fun exec(call: PluginCall) {
        val serial = call.getString("serial")
        val command = call.getString("command")
        if (serial.isNullOrEmpty() || command.isNullOrEmpty()) {
            call.reject("缺少设备标识或命令")
            return
        }
        val session = sessionOf(serial)
        if (session == null) {
            call.reject("设备未连接：$serial")
            return
        }

        runOn(session, call) {
            val dadb = session.connection
            if (dadb == null) {
                reconnect(session)
                call.reject("设备连接已断开，正在尝试重连")
                return@runOn
            }
            try {
                val response = dadb.shell(command)
                val result = JSObject()
                result.put("stdout", response.output)
                // pm clear 这类命令把错误写到 stderr；丢掉它就只剩「操作失败，且没有返回任何信息」
                result.put("stderr", response.errorOutput)
                result.put("code", response.exitCode)
                call.resolve(result)
            } catch (error: Exception) {
                fail(call, session, error)
            }
        }
    }

    /**
     * 发出命令后不等它跑完就返回。用于重启：设备一重启连接就断，
     * 等下去只会等到「连接关闭」，但命令其实已经生效。
     *
     * 还是留了一小段宽限期：如果命令立刻就被拒绝（没权限、命令不存在），
     * 这段时间足够把拒绝理由拿回来，免得把失败报成成功。
     */
    @PluginMethod
    fun execDetached(call: PluginCall) {
        val serial = call.getString("serial")
        val command = call.getString("command")
        if (serial.isNullOrEmpty() || command.isNullOrEmpty()) {
            call.reject("缺少设备标识或命令")
            return
        }
        val session = sessionOf(serial)
        if (session == null) {
            call.reject("设备未连接：$serial")
            return
        }

        runOn(session, call) {
            val dadb = session.connection
            if (dadb == null) {
                call.reject("设备连接已断开")
                return@runOn
            }
            try {
                val stream = dadb.open("shell:$command")
                var output: String? = null
                val reader = Thread {
                    output = try {
                        stream.source.readByteArray().toString(Charsets.UTF_8)
                    } catch (_: Exception) {
                        null
                    }
                }
                reader.start()
                reader.join(DETACHED_GRACE_MS)
                try {
                    stream.close()
                } catch (_: Exception) {
                }

                val text = output ?: ""
                if (Regex("(?i)not found|permission denied|inaccessible|not executable").containsMatchIn(text)) {
                    call.reject("设备拒绝了这条命令：${text.trim().take(120)}")
                } else {
                    val result = JSObject()
                    result.put("ok", true)
                    call.resolve(result)
                }
            } catch (error: Exception) {
                if (isDropped(error)) {
                    markDropped(session)
                    reconnect(session)
                    // 命令已经发出去了才断的，这正是预期结果
                    val result = JSObject()
                    result.put("ok", true)
                    call.resolve(result)
                } else {
                    call.reject(describe(error))
                }
            }
        }
    }

    /** 把二进制输出写到缓存目录下的文件，只回传路径和字节数 */
    @PluginMethod
    fun execOutToFile(call: PluginCall) {
        val serial = call.getString("serial")
        val command = call.getString("command")
        val name = call.getString("name")
        if (serial.isNullOrEmpty() || command.isNullOrEmpty()) {
            call.reject("缺少设备标识或命令")
            return
        }
        if (name.isNullOrEmpty() || !SAFE_NAME.matches(name) || name.contains("..")) {
            call.reject("文件名不合法")
            return
        }
        val session = sessionOf(serial)
        if (session == null) {
            call.reject("设备未连接：$serial")
            return
        }

        runOn(session, call) {
            val dadb = session.connection
            if (dadb == null) {
                reconnect(session)
                call.reject("设备连接已断开，正在尝试重连")
                return@runOn
            }
            val target = File(cacheRoot, name)
            try {
                target.parentFile?.mkdirs()
                val bytes = dadb.open("exec:$command").use { it.source.readByteArray() }
                target.writeBytes(bytes)
                target.deleteOnExit()

                val result = JSObject()
                result.put("path", target.absolutePath)
                result.put("size", bytes.size)
                call.resolve(result)
            } catch (error: Exception) {
                target.delete()
                fail(call, session, error)
            }
        }
    }

    /** 删掉缓存目录里的一个临时文件。只允许删本 App 缓存目录下的 */
    @PluginMethod
    fun deleteFile(call: PluginCall) {
        val path = call.getString("path")
        if (path.isNullOrEmpty() || !isInsideCache(File(path))) {
            call.reject("只能删除本工具的缓存文件")
            return
        }
        Thread { File(path).delete() }.start()
        val result = JSObject()
        result.put("ok", true)
        call.resolve(result)
    }

    /**
     * 打开系统文件选择器。Android 不给普通应用直接列全盘文件，
     * 所以用 ACTION_OPEN_DOCUMENT 让用户自己选，再把内容复制进 App 缓存。
     */
    @PluginMethod
    fun pickFile(call: PluginCall) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        startActivityForResult(call, intent, "onFilePicked")
    }

    @ActivityCallback
    fun onFilePicked(call: PluginCall, result: ActivityResult) {
        if (result.resultCode != Activity.RESULT_OK || result.data?.data == null) {
            call.resolve(JSObject().put("cancelled", true))
            return
        }

        val uri = result.data!!.data!!
        val name = displayName(uri) ?: "file"
        io.execute {
            try {
                val target = File(cacheRoot, "push-${System.currentTimeMillis()}-${(Math.random() * 1000).toInt()}")
                val input = context.contentResolver.openInputStream(uri) ?: throw IOException("读不到选中的文件")
                input.use { source ->
                    FileOutputStream(target).use { source.copyTo(it) }
                }
                call.resolve(
                    JSObject()
                        .put("cancelled", false)
                        .put("path", target.absolutePath)
                        .put("name", safeDownloadName(name)),
                )
            } catch (error: Exception) {
                call.reject(describe(error))
            }
        }
    }

    /** 把选中的文件直推到目标设备的 Download 目录，走 dadb 的 sync 协议 */
    @PluginMethod
    fun pushFile(call: PluginCall) {
        val serial = call.getString("serial")?.trim()
        val path = call.getString("path")?.trim()
        val name = call.getString("name")?.trim()
        if (serial.isNullOrEmpty() || path.isNullOrEmpty() || name.isNullOrEmpty()) {
            call.reject("缺少设备标识或文件信息")
            return
        }

        val source = File(path)
        if (!isInsideCache(source) || !source.isFile) {
            call.reject("文件不存在或不在本工具的缓存目录里")
            return
        }
        val session = sessionOf(serial)
        if (session == null) {
            call.reject("设备未连接：$serial")
            return
        }

        runOn(session, call) {
            val dadb = session.connection
            if (dadb == null) {
                reconnect(session)
                call.reject("设备连接已断开，正在尝试重连")
                return@runOn
            }
            val remote = "/sdcard/Download/${safeDownloadName(name)}"
            try {
                dadb.push(source, remote, 420, System.currentTimeMillis() / 1000).orThrow()
                call.resolve(
                    JSObject()
                        .put("ok", true)
                        .put("message", "已发送到手机：$remote")
                        .put("raw", remote),
                )
            } catch (error: Exception) {
                fail(call, session, error)
            }
        }
    }

    /**
     * 把选择器缓存的 APK 装到目标设备。先走 dadb install；
     * MIUI 之类会拦静默安装，那种情况退回到「推到 Download + 拉起系统安装器」。
     */
    @PluginMethod
    fun installFile(call: PluginCall) {
        val serial = call.getString("serial")?.trim()
        val path = call.getString("path")?.trim()
        val name = call.getString("name")?.trim()
        if (serial.isNullOrEmpty() || path.isNullOrEmpty() || name.isNullOrEmpty()) {
            call.reject("缺少设备标识或安装包信息")
            return
        }

        val source = File(path)
        if (!isInsideCache(source) || !source.isFile) {
            call.reject("安装包不存在或不在本工具的缓存目录里")
            return
        }
        val session = sessionOf(serial)
        if (session == null) {
            call.reject("设备未连接：$serial")
            return
        }

        runOn(session, call) {
            val dadb = session.connection
            if (dadb == null) {
                reconnect(session)
                call.reject("设备连接已断开，正在尝试重连")
                return@runOn
            }
            try {
                val result = dadb.install(source, "-r", "-d")
                if (result is InstallResult.Success) {
                    call.resolve(JSObject()
                        .put("ok", true)
                        .put("message", "安装成功"))
                    return@runOn
                }

                val reason = (result as? InstallResult.Failure)?.reason.orEmpty()
                if (reason.contains("USER_RESTRICTED", ignoreCase = true)) {
                    // MIUI 不让 adb 静默装，把包推过去后调它自己的安装器，让用户在设备上点确认
                    val remote = "/sdcard/Download/${safeDownloadName(name)}"
                    dadb.push(source, remote, 420, System.currentTimeMillis() / 1000).orThrow()
                    val command = "am start -n com.miui.packageinstaller/com.miui.packageInstaller.InstallStart " +
                        "-a android.intent.action.INSTALL_PACKAGE -d file://$remote " +
                        "-t application/vnd.android.package-archive"
                    val response = dadb.shell(command)
                    val ok = response.exitCode == 0
                    call.resolve(JSObject()
                        .put("ok", ok)
                        .put("message", if (ok) "已拉起系统安装器，请在目标设备上确认" else "拉起系统安装器失败：${response.output}"))
                } else {
                    call.resolve(JSObject()
                        .put("ok", false)
                        .put("message", installFailure(reason)))
                }
            } catch (error: Exception) {
                fail(call, session, error)
            }
        }
    }

    private fun installFailure(reason: String): String = when {
        reason.contains("ALREADY_EXISTS", ignoreCase = true) -> "应用已存在，请先卸载"
        reason.contains("SIGNATURE", ignoreCase = true) -> "签名冲突，请先卸载旧版本"
        reason.contains("INSUFFICIENT_STORAGE", ignoreCase = true) -> "设备存储空间不足"
        reason.contains("VERSION_DOWNGRADE", ignoreCase = true) -> "安装版本比现有版本旧"
        reason.contains("INVALID_APK", ignoreCase = true) -> "安装包无效或已损坏"
        else -> "安装失败：$reason"
    }

    /** 保存到系统相册。走 MediaStore，不需要存储权限（Android 10 起） */
    @PluginMethod
    fun saveToAlbum(call: PluginCall) {
        val source = File(call.getString("path") ?: return call.reject("缺少文件路径"))
        val name = call.getString("name") ?: source.name
        val mime = call.getString("mime") ?: "image/png"
        if (!isInsideCache(source)) {
            call.reject("只能保存本工具生成的文件")
            return
        }
        if (!source.exists()) {
            call.reject("文件已不存在，请重新截图")
            return
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            call.reject("Android 9 及以下写入相册需要额外申请存储权限，这个版本暂不支持")
            return
        }

        val folder = "ADB截图"
        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, name)
            put(MediaStore.Images.Media.MIME_TYPE, mime)
            put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/$folder")
            put(MediaStore.Images.Media.IS_PENDING, 1)
        }

        try {
            val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                ?: throw IllegalStateException("系统拒绝了写入相册")
            resolver.openOutputStream(uri)?.use { out ->
                FileInputStream(source).use { it.copyTo(out) }
            } ?: throw IllegalStateException("打不开相册的写入通道")

            values.clear()
            values.put(MediaStore.Images.Media.IS_PENDING, 0)
            resolver.update(uri, values, null, null)

            val result = JSObject()
            result.put("ok", true)
            result.put("path", "图片/$folder/$name")
            result.put("message", "已保存到相册：图片/$folder/$name")
            call.resolve(result)
        } catch (error: Exception) {
            call.reject("保存到相册失败：${error.message ?: "未知原因"}")
        }
    }

    // ---------- 内部工具 ----------

    private fun ipKey(ip: String): List<Int> =
        ip.split('.').map { part -> part.toIntOrNull() ?: -1 }

    /** 逐段比较 IP：192.0.2.9 排在 192.0.2.10 前面 */
    private fun compareIp(left: List<Int>, right: List<Int>): Int {
        for (index in 0 until minOf(left.size, right.size)) {
            val diff = left[index].compareTo(right[index])
            if (diff != 0) return diff
        }
        return left.size.compareTo(right.size)
    }

    /** 从系统文件选择器返回的 Uri 里读出用户看到的文件名 */
    private fun displayName(uri: Uri): String? {
        val cursor = context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null) ?: return null
        return cursor.use {
            val column = it.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            if (column >= 0 && it.moveToFirst()) it.getString(column) else null
        }
    }

    private fun safeDownloadName(raw: String): String =
        UNSAFE_NAME.replace(raw, "_").take(80).ifEmpty { "file" }

    private fun isInsideCache(file: File): Boolean {
        val root = cacheRoot.canonicalPath
        val target = runCatching { file.canonicalPath }.getOrNull() ?: return false
        return target.startsWith("$root/")
    }

    private fun cleanOldShots() {
        try {
            val dir = File(cacheRoot, "shots")
            val deadline = System.currentTimeMillis() - SHOT_TTL_MS
            dir.listFiles()?.forEach { if (it.lastModified() < deadline) it.delete() }
        } catch (_: Exception) {
        }
    }

    /** 连接是对端掐断的，而不是命令本身出错 */
    private fun isDropped(error: Throwable): Boolean {
        var cause: Throwable? = error
        var depth = 0
        while (cause != null && depth < 5) {
            if (cause is dadb.AdbConnectionClosedException || cause is IOException) return true
            if (isHandshakeFailure(cause)) return true
            if (DROPPED_WORDS.containsMatchIn(cause.message ?: "")) return true
            cause = cause.cause
            depth += 1
        }
        return false
    }

    /**
     * 没握手成功的连接，第一条命令会抛 AdbConnectException("Connection handshake failed")。
     * 这类连接必须判成掉线并触发重连，否则界面会一直停在「读取中」。
     */
    private fun isHandshakeFailure(error: Throwable): Boolean {
        var cause: Throwable? = error
        var depth = 0
        while (cause != null && depth < 5) {
            val message = cause.message ?: ""
            if (message.contains("handshake", ignoreCase = true)) return true
            if (cause is dadb.AdbAuthException) return true
            cause = cause.cause
            depth += 1
        }
        return false
    }

    private fun describe(error: Throwable): String = when {
        error is dadb.AdbTimeoutException -> "命令执行超时，设备可能正忙或网络不稳"
        error is dadb.AdbAuthException -> UNAUTH_HINT
        isHandshakeFailure(error) -> UNAUTH_HINT
        error is dadb.AdbConnectException -> "连接失败：确认目标设备已开启网络调试，且和本机在同一个网络"
        else -> error.message?.takeIf { it.isNotBlank() } ?: "操作失败"
    }

    /** 本机所在网段的所有候选地址（通常只有一个 /24，最多扫 300 个） */
    private fun lanCandidates(): List<String> {
        val prefixes = LinkedHashSet<String>()

        try {
            for (network in NetworkInterface.getNetworkInterfaces()) {
                if (!network.isUp || network.isLoopback) continue
                for (address in network.inetAddresses) {
                    if (address is Inet4Address && address.isSiteLocalAddress) {
                        val bytes = address.address
                        prefixes.add(
                            "${bytes[0].toInt() and 0xff}.${bytes[1].toInt() and 0xff}.${bytes[2].toInt() and 0xff}"
                        )
                    }
                }
            }
        } catch (_: Exception) {
            // 拿不到网段就不扫
        }

        val candidates = mutableListOf<String>()
        for (prefix in prefixes) {
            for (index in 1..254) {
                if (candidates.size >= 300) return candidates
                candidates.add("$prefix.$index")
            }
        }
        return candidates
    }

    private fun probe(ip: String, port: Int, timeoutMs: Int): Boolean {
        return try {
            Socket().use { socket ->
                socket.connect(InetSocketAddress(ip, port), timeoutMs)
                true
            }
        } catch (_: Exception) {
            false
        }
    }
}
