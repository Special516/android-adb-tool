# GitHub Actions 自动发布配置指南

本项目已配置 GitHub Actions 自动化发布流程，可在推送 tag 时自动构建 Android APK 并创建 Release。

## 使用方法

### 1. 推送版本 Tag

```bash
# 创建并推送 tag
git tag -a v1.0.0 -m "Release v1.0.0"
git push origin v1.0.0
```

### 2. 自动构建

推送 tag 后，GitHub Actions 会自动：
- 构建 Web 应用
- 编译 Android APK
- 创建 GitHub Release
- 上传 APK 文件

查看构建进度：访问仓库的 **Actions** 标签页。

### 3. 发布完成

构建成功后，Release 会自动出现在仓库右侧的 **Releases** 区域。

## 配置签名密钥（可选）

如果需要发布已签名的 APK，需要在 GitHub 仓库中配置以下 Secrets：

### 步骤 1: 准备密钥文件

```bash
# 将 keystore 文件转换为 base64
base64 -i /path/to/your/release.keystore | pbcopy
```

### 步骤 2: 配置 GitHub Secrets

进入仓库设置：**Settings** → **Secrets and variables** → **Actions** → **New repository secret**

添加以下 4 个 secrets：

| Secret 名称 | 说明 | 示例 |
|------------|------|------|
| `KEYSTORE_BASE64` | keystore 文件的 base64 编码 | （上一步复制的内容） |
| `KEYSTORE_PASSWORD` | keystore 密码 | `your_store_password` |
| `KEY_ALIAS` | 密钥别名 | `your_key_alias` |
| `KEY_PASSWORD` | 密钥密码 | `your_key_password` |

### 步骤 3: 重新触发构建

配置完成后，推送新 tag 或在 Actions 页面手动重新运行工作流即可。

## 无签名模式

如果不配置签名密钥，GitHub Actions 会构建未签名的 APK（文件名带 `-unsigned` 后缀）。

你可以手动签名：

```bash
# 对齐 APK
zipalign -v -p 4 app-unsigned.apk app-aligned.apk

# 签名
apksigner sign --ks release.keystore \
  --out app-release.apk app-aligned.apk
```

## 版本号规范

推荐使用语义化版本号：`vX.Y.Z`

- `v1.0.0` - 正式版本
- `v1.0.0-beta.1` - Beta 测试版
- `v1.0.0-alpha.1` - Alpha 测试版

## 故障排查

### 构建失败

1. 查看 Actions 日志确定错误原因
2. 常见问题：
   - Gradle 构建错误：检查依赖配置
   - 签名错误：检查 Secrets 配置是否正确
   - Web 构建错误：检查 Node.js 版本和依赖

### APK 未上传

确保 APK 文件路径正确，查看 workflow 日志中的 "重命名 APK" 步骤输出。

## 自定义发布内容

编辑 `.github/workflows/release.yml` 中的 `body` 字段，可以自定义 Release 页面的说明内容。
