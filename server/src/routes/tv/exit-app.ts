// 退出 Frame KTV（2026-12-08，修「点歌页按返回键退不出」）。
// 电视上 Frame KTV 只是跳转壳：widget 的 index.html 用 location.replace 整页跳到 NAS 上的这个网页，
// 所以这里能不能拿到 Tizen 的 tizen 对象要看 WRT 是否给托管页注入（未在真电视上确认）。按顺序试：
// ① tizen.application.getCurrentApplication().exit()（Tizen 应用 API，最干净）；
// ② 浏览器历史还有上一页时 history.back()（壳以后若改用 location.href 跳转，可回到壳页由壳退出）；
// ③ window.close()。都不行返回 false，由调用方提示用户按 Home 键离开。

type TizenLike = { application?: { getCurrentApplication?: () => { exit?: () => void } } };

export type ExitResult = 'tizen' | 'history' | 'close' | 'none';

export function exitKtvApp(win: Window = window): ExitResult {
  // ① Tizen 应用 API
  try {
    const app = (win as unknown as { tizen?: TizenLike }).tizen?.application?.getCurrentApplication?.();
    if (app && typeof app.exit === 'function') {
      app.exit();
      return 'tizen';
    }
  } catch {
    // 托管页没权限时会抛异常，继续试下一种
  }
  // 不是电视（Mac 上调试的浏览器）就不往下试，免得按两下 Esc 把开发页面后退掉
  if (!/Tizen/i.test(win.navigator.userAgent)) return 'none';
  // ② 历史记录里还有上一页
  if (win.history.length > 1) {
    win.history.back();
    return 'history';
  }
  // ③ 关窗口（普通浏览器里通常无效，保底）
  try {
    win.close();
    if (win.closed) return 'close';
  } catch {
    // 忽略
  }
  return 'none';
}
