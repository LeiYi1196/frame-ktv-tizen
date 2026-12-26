// 同一部手机只让最后加入的那一页连电视。
// 扫两次码会开出两个标签页，它们的手机编号相同，会抢同一个话筒位：旧页占着却不出声，新页怎么刷新都没人声（2026-12-23 真机遇到）。
import { useEffect, useState } from 'react';

import RemoteMicClient from '~/modules/remote-mic/network/client';
import storage from '~/modules/utils/storage';

const KEY = 'tvlab-phone-page';
const PAGE = `${Date.now()}-${Math.random()}`;
let claimed = false;

/** 这一页要连电视了：记下来，其他标签页看到就让位 */
export const claimPhone = () => {
  claimed = true;
  storage.local.setItem(KEY, PAGE);
};

/** 被另一个标签页顶掉了吗（顶掉时已断开电视、关掉麦克风） */
export const useReplaced = () => {
  const [replaced, setReplaced] = useState(false);
  useEffect(() => {
    const check = () => {
      if (!claimed || storage.local.getItem(KEY) === PAGE) return;
      claimed = false;
      RemoteMicClient.stepAside();
      setReplaced(true);
    };
    window.addEventListener('storage', check);
    // 在后台被系统冻住的页面收不到 storage 事件，回到前台时补查
    document.addEventListener('visibilitychange', check);
    return () => {
      window.removeEventListener('storage', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  return replaced;
};

/** 改用这一页：刷新并直接连回去 */
export const takeOver = () => {
  storage.session.setItem('reload-mic-request', '1');
  window.location.reload();
};
