// 录音列表页：播放、存到手机、调人声快慢和大小、删除。录音全家共用
import { useEffect, useState } from 'react';

import { Icon } from '~/modules/elements/akui/icon';
import type { Recording } from '~/modules/recording/recorder';

import './recordings.css';

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
const day = (at: number) =>
  new Date(at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

function Detail({
  item,
  onChange,
  onDelete,
}: {
  item: Recording;
  onChange: (r: Recording) => void;
  onDelete: () => void;
}) {
  const [version, setVersion] = useState(() => Date.now());
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sure, setSure] = useState(false);
  const url = `/stems/rec/${item.id}.m4a`;

  // iOS 的分享必须在点按的瞬间调用，所以展开时就先把文件取回来
  useEffect(() => {
    let alive = true;
    setFile(null);
    void fetch(`${url}?v=${version}`)
      .then((r) => (r.ok ? r.blob() : Promise.reject()))
      .then((blob) => alive && setFile(new File([blob], `${item.title}.m4a`, { type: 'audio/mp4' })))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [url, version, item.title]);
  const canShare = !!file && !!navigator.canShare?.({ files: [file] });

  const adjust = async (patch: { offsetMs?: number; voice?: number }) => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch(`/stems/rec/${item.id}/adjust`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) throw new Error();
      onChange(await res.json());
      setVersion(Date.now());
    } catch {
      setError('没调成，再点一次');
    }
    setBusy(false);
  };
  const remove = async () => {
    if (!sure) return setSure(true);
    const res = await fetch(`/stems/rec/${item.id}`, { method: 'DELETE' }).catch(() => null);
    if (res?.ok) onDelete();
    else setError('没删掉，再点一次');
  };

  return (
    <div className="rec-detail">
      <audio controls playsInline preload="metadata" src={`${url}?v=${version}`} />
      {canShare ? (
        <button
          className="rec-save"
          onClick={() => void navigator.share({ files: [file] }).catch(() => undefined)}
          data-test="rec-save">
          存到手机
        </button>
      ) : (
        <a className="rec-save" href={`${url}?dl=1`} download={`${item.title}.m4a`} data-test="rec-save">
          存到手机
        </a>
      )}
      <div className="rec-pair">
        <button
          disabled={busy || item.offsetMs >= 800}
          onClick={() => void adjust({ offsetMs: clamp(item.offsetMs + 20, -500, 800) })}
          data-test="rec-earlier">
          人声早一点
        </button>
        <button
          disabled={busy || item.offsetMs <= -500}
          onClick={() => void adjust({ offsetMs: clamp(item.offsetMs - 20, -500, 800) })}
          data-test="rec-later">
          人声晚一点
        </button>
        <button
          disabled={busy || item.voice >= 3}
          onClick={() => void adjust({ voice: clamp(item.voice + 0.25, 0.3, 3) })}
          data-test="rec-louder">
          人声大一点
        </button>
        <button
          disabled={busy || item.voice <= 0.3}
          onClick={() => void adjust({ voice: clamp(item.voice - 0.25, 0.3, 3) })}
          data-test="rec-softer">
          人声小一点
        </button>
      </div>
      <p data-test="rec-status">
        {busy ? '重新合成中…' : error || `提前 ${item.offsetMs} 毫秒 · 人声 ${Math.round(item.voice * 100)}%`}
      </p>
      <button
        className={`rec-delete ${sure ? 'sure' : ''}`}
        disabled={busy}
        onClick={() => void remove()}
        data-test="rec-delete">
        {sure ? '再点一次：删除' : '删除'}
      </button>
    </div>
  );
}

export default function Recordings({ initialOpen, onClose }: { initialOpen?: string; onClose: () => void }) {
  const [items, setItems] = useState<Recording[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(initialOpen);
  useEffect(() => {
    void fetch('/stems/rec/list', { cache: 'no-cache' })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(setItems)
      .catch(() => setFailed(true));
  }, []);

  return (
    <div className="rec-page" data-test="phone-rec-page">
      <header>
        <h2>我的录音</h2>
        <button onClick={onClose} aria-label="关闭" data-test="rec-close">
          <Icon icon="ic:baseline-close" size={6} />
        </button>
      </header>
      <p>家里连着这台 K 歌的手机都能看到</p>
      {!items && <p>{failed ? '读不到录音列表' : '读取中…'}</p>}
      {items?.length === 0 && <p>还没有录音。在话筒页打开「录音」再唱一首</p>}
      {items?.map((item) => (
        <section key={item.id}>
          <button
            className="rec-row"
            onClick={() => setOpen(open === item.id ? undefined : item.id)}
            data-test="rec-row">
            <b>{item.title}</b>
            <span>
              {item.names.join('、')} · {day(item.at)} · {clock(item.sec)}
            </span>
          </button>
          {open === item.id && (
            <Detail
              item={item}
              onChange={(next) => setItems((all) => all!.map((r) => (r.id === next.id ? next : r)))}
              onDelete={() => setItems((all) => all!.filter((r) => r.id !== item.id))}
            />
          )}
        </section>
      ))}
    </div>
  );
}
