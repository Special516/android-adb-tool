# ADB 工具箱

一个同时能在**电脑浏览器**和**Android 手机 App**里运行的 ADB 管理工具。两端共用同一套 Vue 界面和 TypeScript 业务逻辑，只在最底层切换 ADB 通道：电脑走本地 Node 服务 + `adb` 二进制，手机走 Capacitor 原生插件 + dadb 的 TCP 连接。

## 功能

- **设备连接**：扫描同网段无线调试设备、手动连接 `IP:端口`、查看在线 / 未授权 / 离线状态；未授权时可重新拉起授权弹窗。
- **设备信息**：品牌、型号、系统版本、ABI、分辨率、存储占用、应用数量等。
- **应用管理**：第三方 / 系统应用列表，读取应用名与图标，搜索、查看详情、安装、卸载、停用 / 启用、强制停止、清除数据、拉取安装包。
- **快捷操作**：截图（可预览并保存到相册）、发送文件到目标设备的 `Download` 目录、正常 / Recovery / Fastboot 重启。
- **自定义 Shell**：在设备上执行命令并查看输出。
- **手机端原生体验**：系统文件选择器、顶部图标返回、状态栏与页面同色、弹窗背景锁滚动、长按不弹复制菜单。

> 手机 App 只能连接**已经开启网络 ADB 调试**的设备（通常是 `5555` 端口）。受 Android WebView 限制，App 本身不能作为 USB 宿主连接其他设备。

## 目录结构

```
.
├── README.md
├── android/                 # Capacitor 原生工程（Kotlin + dadb）
├── docs/                    # 本地开发记录，已加入 .gitignore
└── web/                     # 前端工程，可独立 npm install
    ├── src/                 # Vue 3 页面与组件
    ├── shared/              # Node 与手机端共用的业务逻辑（ADB 语义、APK 元数据解析、PNG 处理等）
    ├── server/              # 电脑端 Express 服务与 adb 封装
    ├── tests/               # Vitest 测试
    ├── scripts/             # 开发期辅助脚本和 PostCSS 插件
    ├── scripts/postcss/     # flex gap 降级插件（兼容 Chrome 83 WebView）
    ├── vendor/              # 可选的内置 platform-tools
    ├── dist/                # 前端构建产物
    ├── capacitor.config.ts  # webDir=dist，android.path=../android
    ├── vite.config.ts
    ├── vitest.config.ts
    └── package.json
```

**分层原则**：原生层只提供「连接 / 执行命令 / 读写文件」这类原语，设备信息解析、包管理、错误翻译全部留在 `web/shared/`，所以两端行为一致。运行时通过 `src/native/adb.ts` 选择 `HttpAdbClient` 或 Capacitor 客户端。

## 准备

### 电脑端

- Node.js 18+
- `adb` 可执行程序。优先使用 `web/vendor/platform-tools/adb`，也可用 `ADB_PATH` 指定，或放入 `PATH`。
- 目标设备已开启「开发者选项 → USB 调试」，首次连接需在设备上确认授权。

### 打包 Android App

- JDK **17**（AGP 8.2.1 与 Gradle 8.2.1 需要；系统默认 JDK 21 会导致 Kotlin / Java 目标版本不一致）
- Android SDK 34 + build-tools 34.0.0（项目内的 `.android-sdk/` 是本地工具链，未纳入版本管理）

## 快速开始

所有前端命令都在 `web/` 目录下执行。

```bash
cd web
npm install
```

### 电脑浏览器

```bash
npm run dev        # Vite :5173 + Express :3001，带 /api 代理
```

打开 <http://127.0.0.1:5173>。生产模式：

```bash
npm run build      # 生成 web/dist
npm start          # Express 同时提供 /api 与静态页面，默认 :3001
```

### Android App

```bash
# 如果系统默认不是 JDK 17，先指定：
export JAVA_HOME=/path/to/jdk-17

npm run app:apk    # vite build → cap sync android → gradlew assembleDebug
```

产物在 `android/app/build/outputs/apk/debug/app-debug.apk`。安装后先在 App 内手动输入已开启无线调试的设备地址，例如 `192.0.2.10:5555`。

小米 / 红米等 MIUI 设备若要静默安装 APK，需要在开发者选项里打开「USB 安装」和「USB 调试（安全设置）」；否则 App 会退化为拉起系统安装器，由用户在设备上确认。

## 发布与隐私

- 本项目仅通过 GitHub 开源发布，不上传任何应用商店。
- 手机 App 是纯本地工具：不访问互联网、不收集或上传数据，只在局域网内连接你手动填写的 ADB 设备地址。
- 因为不提供互联网信息服务、也不在应用商店分发，本项目不办理 APP 备案。MIUI 上「未查询到此应用的 ICP 备案信息」属于备案库未命中，不是病毒告警。
- App 顶栏的「说明」入口可以查看同样的内容。

## 验证

```bash
cd web
npm run typecheck  # vue-tsc
npm test           # Vitest，含 ADB 语义解析、应用元数据解析、UI 能力分支等用例
```

构建面向 Chrome 83 WebView（`vite.config.ts` 中的 `build.target`），因为手机端实测 WebView 不支持默认目标里的新语法；PostCSS 插件会把 flex 的 `gap` 降级成相邻元素外边距。

## 说明

- `docs/` 里是开发过程中的实施记录和踩坑笔记，不打算随开源仓库发布。
- `.android-sdk/`、`web/node_modules/`、`web/dist/`、`web/downloads/`、`.cache/` 等均为本地生成内容，已忽略。
- 本项目采用 MIT 协议开源，详见 [LICENSE](LICENSE)。
