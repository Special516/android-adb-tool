import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.funtal.adbtool',
  appName: 'ADB工具箱',
  webDir: 'dist',
  // 前端在 web/，原生工程在同级 android/
  android: { path: '../android' }
};

export default config;
