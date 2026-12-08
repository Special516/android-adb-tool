<script setup lang="ts">
/**
 * 应用内说明：写清发布范围、联网边界和备案判断，
 * 免得用户在 MIUI 看到「未查询到 ICP 备案」时误以为装到了恶意软件。
 */
const REPO_URL = 'https://github.com/Special516/android-adb-tool'

const sections = [
  {
    title: '纯本地工具，不联网',
    lines: [
      'App 不访问互联网，也不上传设备信息、文件、账号或统计数据。',
      '只在局域网内连接你手动填写的 ADB 设备地址，例如 192.0.2.10:5555；数据只在本机和目标设备之间传输。',
      '电脑端使用本地服务与 adb 命令行，同样不连接外部服务。',
    ],
  }
]
</script>

<template>
  <section class="about-page">
    <div class="about-hero">
      <span class="logo">A</span>
      <div>
        <h2>ADB工具箱 · 应用说明</h2>
        <p>本地 ADB 管理工具，数据只留在你的设备和电脑之间。</p>
      </div>
    </div>

    <div v-for="section in sections" :key="section.title" class="about-card">
      <h3>{{ section.title }}</h3>
      <p v-for="line in section.lines" :key="line">{{ line }}</p>
    </div>

    <p class="about-foot">
      源码、更新记录与问题反馈都在
      <a :href="REPO_URL" target="_blank" rel="noopener noreferrer">GitHub 仓库</a>。
    </p>
  </section>
</template>
