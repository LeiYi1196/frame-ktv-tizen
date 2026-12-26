// TVLab（2026-11-12）：遥控器麦克风键语音搜歌 —— 电视点歌页接 NAS 中转的事件流
//
// 链路：电视上的 homegrab 在按住麦克风键期间把状态 / 识别文字 POST 给 NAS（stems-server.mjs 的 /voice/event），
// NAS 经 SSE（/stems/voice-events）广播；本模块在点歌页订阅，把识别文字交给现有的搜索入口 remoteSongSearch，
// 并给页面一个「正在听 / 识别到什么」的状态。事件类型：listening（按下麦克风键）/ text（识别结果）/ error / idle。
import { useEffect, useState } from 'react';

import events from '~/modules/game-events/game-events';

export type VoiceFeedState = { phase: 'idle' | 'listening' | 'done' | 'error'; text: string };

const IDLE: VoiceFeedState = { phase: 'idle', text: '' };
/** 识别结果 / 错误在页面上停留多久（毫秒） */
const SHOW_MS = 4000;

export const useVoiceSearchFeed = (enabled: boolean): VoiceFeedState => {
  const [state, setState] = useState<VoiceFeedState>(IDLE);

  useEffect(() => {
    // 测试环境（jsdom）和不支持 SSE 的浏览器没有 EventSource，直接不订阅
    if (!enabled || typeof EventSource === 'undefined') return;
    let hideTimer: ReturnType<typeof setTimeout> | undefined;
    const es = new EventSource('/stems/voice-events'); // 断线浏览器会自动重连（服务端给了 retry: 2000）
    es.onmessage = (m) => {
      let evt: { type?: string; text?: string };
      try {
        evt = JSON.parse(m.data);
      } catch {
        return;
      }
      clearTimeout(hideTimer);
      const text = typeof evt.text === 'string' ? evt.text.trim() : '';
      if (evt.type === 'listening') {
        setState({ phase: 'listening', text: '' });
      } else if (evt.type === 'text') {
        setState({ phase: 'done', text });
        if (text) events.remoteSongSearch.dispatch(text); // 整句话由点歌页清洗成搜索词
        hideTimer = setTimeout(() => setState(IDLE), SHOW_MS);
      } else if (evt.type === 'error') {
        setState({ phase: 'error', text });
        hideTimer = setTimeout(() => setState(IDLE), SHOW_MS);
      } else if (evt.type === 'idle') {
        setState(IDLE);
      }
    };
    return () => {
      clearTimeout(hideTimer);
      es.close();
    };
  }, [enabled]);

  return state;
};
