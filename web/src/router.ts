import { Capacitor } from '@capacitor/core'
import { createRouter, createWebHashHistory } from 'vue-router'
import Devices from './pages/Devices.vue'
import DeviceDetail from './pages/DeviceDetail.vue'
import FileManager from './pages/FileManager.vue'
import ShellCommand from './pages/ShellCommand.vue'
import About from './pages/About.vue'

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'devices', component: Devices },
    { path: '/device/:serial', name: 'device', component: DeviceDetail, props: true },
    { path: '/files/:serial', name: 'files', component: FileManager, props: true },
    { path: '/shell/:serial', name: 'shell', component: ShellCommand, props: true },
    { path: '/about', name: 'about', component: About },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
})

let firstNavigation = true

/**
 * 手机端 WebView 会记住上次的地址，重启后直接落在设备详情页。
 * 但设备会话是内存态的，重启后那个页面注定是空的，所以首次进入一律回首页。
 */
router.beforeEach((to) => {
  if (!firstNavigation) return true
  firstNavigation = false

  if (Capacitor.isNativePlatform() && ['device', 'files', 'shell'].includes(String(to.name))) {
    return { path: '/' }
  }
  return true
})
