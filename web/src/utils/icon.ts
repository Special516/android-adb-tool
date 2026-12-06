/**
 * 应用列表里读不到图标时的占位图。
 * 造型按参考图：两侧连成闭合轮廓的机器人头、两根与圆顶相连的天线、
 * 眼睛下方一条分隔线；颜色沿用原来的深灰机器人 + 深色眼睛。
 */
export const FALLBACK_ICON =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
      // 圆顶 + 直边 + 圆角底，两侧连成一整块闭合轮廓
      '<path d="M3,12 A9,9 0 0 1 21,12 L21,19 A2,2 0 0 1 19,21 L5,21 A2,2 0 0 1 3,19 Z" fill="#6b7686"/>' +
      // 天线从圆顶两侧伸出去，和头是连着的
      '<path d="M6.6,4.8 L5.3,2.6 M17.4,4.8 L18.7,2.6" stroke="#6b7686" stroke-width="1.4" stroke-linecap="round" fill="none"/>' +
      // 眼睛下方的分隔线，把脸和下巴分开
      '<path d="M3.8,12.6 H20.2" stroke="#151a21" stroke-opacity="0.38" stroke-width="1.1" stroke-linecap="round" fill="none"/>' +
      // 眼睛
      '<circle cx="8.6" cy="8.8" r="1.3" fill="#151a21"/>' +
      '<circle cx="15.4" cy="8.8" r="1.3" fill="#151a21"/>' +
      '</svg>',
  )
