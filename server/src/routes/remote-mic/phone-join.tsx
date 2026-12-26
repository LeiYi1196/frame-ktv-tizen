// TVLab 本地新增（2026-11-08）：手机扫码后的「确认加入」页。
// 手机扫电视上的二维码 → 打开这一页 → 点「确认」才真正连上电视（并申请麦克风权限）→ 电视进入点歌页。
// 支持多部手机同时扫码：每部手机各自确认，电视按确认顺序依次分配成玩家。
import { useState } from 'react';

import RemoteMicClient from '~/modules/remote-mic/network/client';
import userMediaService from '~/modules/user-media/user-media-service';
import useRemoteMicName from '~/routes/remote-mic/hooks/use-remote-mic-name';

interface Props {
  roomId: string;
  onJoined: () => void;
}

export default function PhoneJoin({ roomId, onJoined }: Props) {
  const { name, setName } = useRemoteMicName();
  const [busy, setBusy] = useState(false);
  const [micDenied, setMicDenied] = useState(false);

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    // 清掉上次残留的搜索词，进点歌页就是完整列表
    localStorage.removeItem('remote-mic-song-list-search');
    // 麦克风权限必须在点击手势里申请；拒绝也先连上（还能点歌），唱歌时再提示
    try {
      const stream = await userMediaService.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
    } catch (e) {
      console.warn('mic permission denied', e);
      setMicDenied(true);
    }
    const finalName = name.trim() || name;
    setName(finalName);
    RemoteMicClient.connect(roomId, finalName, false);
    onJoined();
  };

  return (
    <div className="fixed inset-0 z-20 flex flex-col items-center justify-center gap-8 bg-[#0b0b0d] px-8 text-white">
      <div className="flex items-center gap-3 text-lg font-bold tracking-widest text-[#ff375f]">
        <img src="/apple-touch-icon.png" alt="" className="h-10 w-10 rounded-xl" />
        Frame KTV
      </div>
      <div className="text-center">
        <div className="text-3xl font-extrabold">连接电视</div>
        <div className="mt-3 text-lg text-white/60">
          房间 <span className="font-bold tracking-widest text-white">{roomId.toUpperCase()}</span>
        </div>
      </div>
      <label className="flex w-full max-w-xs flex-col gap-2">
        <span className="text-sm text-white/50">你的名字（电视上显示）</span>
        <input
          className="rounded-2xl bg-white/10 px-5 py-4 text-xl text-white outline-none"
          value={name}
          maxLength={12}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <button
        type="button"
        disabled={busy}
        onClick={confirm}
        className="w-full max-w-xs rounded-full bg-[#ff375f] py-5 text-2xl font-bold text-white active:opacity-80 disabled:opacity-50"
        data-test="join-confirm">
        {busy ? '连接中…' : '确认'}
      </button>
      {micDenied && <div className="text-sm text-[#ffd479]">没有麦克风权限也能点歌，唱歌前请在浏览器里允许麦克风</div>}
    </div>
  );
}
