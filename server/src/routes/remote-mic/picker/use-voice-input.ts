// TVLab 本地新增（2026-11-12）：手机端语音输入。
// 用浏览器自带的语音识别（iPhone Safari 的 webkitSpeechRecognition，识别在苹果服务器上，需要 HTTPS 和「听写」已开启）。
// 说话 → 实时显示识别中的文字 → 说完自动把整句话清洗成搜索词（「我想听周杰伦的青花瓷」→「周杰伦 青花瓷」）。
import { useCallback, useEffect, useRef, useState } from 'react';

import { cleanVoiceQuery } from '~/modules/songs/search-songs';

/* eslint-disable @typescript-eslint/no-explicit-any */
const getRecognition = (): any =>
  typeof window === 'undefined' ? undefined : (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

const ERROR_TEXT: Record<string, string> = {
  'not-allowed': '没有语音权限：请在 设置 → Safari / 隐私 里允许麦克风和语音识别，并打开「听写」',
  'service-not-allowed': '语音识别被系统关闭：请到 设置 → 通用 → 键盘 打开「启用听写」',
  'no-speech': '没听到声音，再试一次',
  'audio-capture': '找不到麦克风',
  network: '语音识别需要联网',
};

export type VoiceState = 'idle' | 'listening';

export default function useVoiceInput(onResult: (text: string) => void) {
  const supported = !!getRecognition();
  const [state, setState] = useState<VoiceState>('idle');
  const [interim, setInterim] = useState('');
  const [error, setError] = useState('');
  const recRef = useRef<any>(null);
  const cbRef = useRef(onResult);
  cbRef.current = onResult;

  const stop = useCallback(() => recRef.current?.stop(), []);

  const start = useCallback(() => {
    const SR = getRecognition();
    if (!SR) {
      setError('这个浏览器不支持语音识别：点输入框后用键盘上的麦克风 🎤 说话');
      return;
    }
    recRef.current?.abort();
    const rec = new SR();
    rec.lang = 'zh-CN';
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    let finalText = '';
    let lastText = '';
    rec.onstart = () => {
      setError('');
      setInterim('');
      setState('listening');
    };
    rec.onresult = (ev: any) => {
      let text = '';
      for (let i = 0; i < ev.results.length; i++) {
        text += ev.results[i][0].transcript;
        if (ev.results[i].isFinal) finalText = text;
      }
      lastText = text;
      setInterim(text);
    };
    rec.onerror = (ev: any) => setError(ERROR_TEXT[ev.error] ?? `语音识别出错（${ev.error}）`);
    rec.onend = () => {
      setState('idle');
      setInterim('');
      // 没等到 isFinal 就结束时（Safari 偶尔）用最后一次识别中的文字
      const text = (finalText || lastText).trim();
      recRef.current = null;
      if (text) cbRef.current(cleanVoiceQuery(text));
    };
    recRef.current = rec;
    try {
      rec.start();
    } catch (e) {
      setError(`无法开始语音识别：${(e as Error).message}`);
    }
  }, []);

  useEffect(() => () => recRef.current?.abort(), []);

  return { supported, state, interim, error, clearError: () => setError(''), start, stop };
}
