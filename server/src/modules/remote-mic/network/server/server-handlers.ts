import { MAX_NAME_LENGTH } from '~/consts';
import events from '~/modules/game-events/game-events';
import { defineMutation, defineQuery } from '~/modules/network/rpc/define';
import { RpcContext } from '~/modules/network/rpc/types';
import { PlayerNumber } from '~/modules/players/player-number';
import { keyStrokes } from '~/modules/remote-mic/network/messages';
import { readStageClock } from '~/modules/recording/stage-clock';
import RemoteMicManager from '~/modules/remote-mic/remote-mic-manager';
import { sanitizePlan } from '~/modules/songs/sing-mode';
import { addSong, moveSong, removeSong, shiftItemPitch, topSong } from '~/modules/songs/song-queue';
import SongDao from '~/modules/songs/songs-service';
import voiceReceiver from '~/modules/voice/voice-receiver';
import { setMix } from '~/modules/audio/mix';
import { InputLagSetting, UnassignOnSongFinishedSetting } from '~/routes/settings/settings-state';

// All server-side RPC handlers, organized by namespace.
// Permission key:
//   defineQuery  → defaults to 'read'  (any connected client)
//   defineMutation → defaults to 'write' (only clients with write permission)
// Override with { permission: 'read' | 'write' } to change the default.
export const serverHandlers = {
  songs: {
    getSongList: defineQuery(async (_ctx: RpcContext) => {
      const [custom, deleted] = await Promise.all([SongDao.getLocalIndex(), SongDao.getDeletedSongsList()]);
      return {
        custom: custom.map((song) => ({
          artist: song.artist,
          title: song.title,
          video: song.video,
          language: song.language,
          search: song.search,
        })),
        deleted,
      };
    }),

    search: defineMutation((_ctx: RpcContext, search: string) => {
      events.remoteSongSearch.dispatch(search);
    }),

    select: defineMutation((_ctx: RpcContext, id: string) => {
      events.remoteSongSelected.dispatch(id);
    }),

    // Switch the song selection screen's playlist from the phone's mirrored toolbar.
    setPlaylist: defineMutation((_ctx: RpcContext, name: string) => {
      events.remotePlaylistSelected.dispatch(name);
    }),

    // Jump the song list to a group from the phone's mirrored group nav row.
    scrollToGroup: defineMutation((_ctx: RpcContext, name: string) => {
      events.remoteSongGroupSelected.dispatch(name);
    }),

    // Any connected mic can update its own favourites list
    sendMyList: defineMutation(
      (_ctx: RpcContext, delta: { added?: string[]; deleted?: string[] }) => {
        events.remoteMicSongListUpdated.dispatch(_ctx.senderId, delta);
      },
      { permission: 'read' },
    ),
  },

  // TVLab（2026-11-09）：点歌队列。权限（谁能改谁的歌）在 song-queue.ts 里按 senderId 判断
  queue: {
    add: defineMutation((ctx: RpcContext, song: { id: string; title: string; artist: string }, plan?: unknown) => {
      const name = RemoteMicManager.getRemoteMicById(ctx.senderId)?.name ?? '手机';
      // 开唱模式 + 人员（独唱 / 合唱 / 对唱）；名字以电视端当前的为准，不信手机发来的
      const clean = sanitizePlan(plan);
      if (clean)
        clean.singers = clean.singers.map((s) => ({
          id: s.id,
          name: RemoteMicManager.getRemoteMicById(s.id)?.name ?? s.name,
        }));
      addSong(song, ctx.senderId, name, clean);
    }),
    remove: defineMutation((ctx: RpcContext, qid: string) => void removeSong(qid, ctx.senderId)),
    top: defineMutation((ctx: RpcContext, qid: string) => void topSong(qid, ctx.senderId)),
    move: defineMutation(
      (ctx: RpcContext, qid: string, delta: number) => void moveSong(qid, delta < 0 ? -1 : 1, ctx.senderId),
    ),
    // 升降调（半音）：改这一项轮到时用的调
    pitch: defineMutation(
      (ctx: RpcContext, qid: string, delta: number) => void shiftItemPitch(qid, delta, ctx.senderId),
    ),
  },

  // TVLab（2026-11-09）：手机人声回放的总音量 / 总开关。任何已连接的手机都能调（派对场景），
  // 音量上限在 voice-receiver 里卡死。
  voice: {
    setVolume: defineMutation((_ctx: RpcContext, volume: number) => voiceReceiver.setVolume(volume), {
      permission: 'read',
    }),
    setEnabled: defineMutation((_ctx: RpcContext, enabled: boolean) => voiceReceiver.setEnabled(enabled), {
      permission: 'read',
    }),
    // 拍手测延迟时用：暂停中也放出人声 9 秒
    openForTest: defineMutation((_ctx: RpcContext) => voiceReceiver.openForTest(), { permission: 'read' }),
  },

  // TVLab（2026-11-09）：混音面板。伴奏音量 / 人声比例是电视全局的（任何已连接手机都能调，权限 read，同 voice.*）；
  // setMyVoice 只改「自己」(ctx.senderId) 的人声通道音量，互不影响。
  mix: {
    set: defineMutation((_ctx: RpcContext, patch: { accomp?: number; vocalRatio?: number }) => setMix(patch ?? {}), {
      permission: 'read',
    }),
    setMyVoice: defineMutation((ctx: RpcContext, pct: number) => voiceReceiver.setMicVolume(ctx.senderId, pct), {
      permission: 'read',
    }),
  },

  // TVLab（2026-12-22）：手机录音对时。没在唱返回 null
  recording: {
    clock: defineQuery(async (ctx: RpcContext) => {
      const clock = await readStageClock();
      if (!clock) return null;
      // 演唱者名单由播放页给：这里引用 PlayersManager 会循环引用，电视刷新时整页崩
      const { singers, ...rest } = clock;
      return { ...rest, singing: singers.includes(ctx.senderId) };
    }),
  },

  settings: {
    // Game-level input lag (requires write — controls global game setting)
    getInputLag: defineQuery((_ctx: RpcContext) => InputLagSetting.get(), { permission: 'write' }),

    setInputLag: defineMutation((_ctx: RpcContext, value: number) => {
      InputLagSetting.set(value);
      return InputLagSetting.get();
    }),

    // Per-microphone input lag (read permission — each mic controls its own lag)
    getMicrophoneLag: defineQuery((ctx: RpcContext) => {
      const microphone = RemoteMicManager.getRemoteMicById(ctx.senderId);
      if (!microphone) throw new Error('Microphone not found');
      return microphone.getInput().getInputLag();
    }),

    setMicrophoneLag: defineMutation(
      (ctx: RpcContext, value: number) => {
        const microphone = RemoteMicManager.getRemoteMicById(ctx.senderId);
        if (!microphone) throw new Error('Microphone not found');
        microphone.getInput().setInputLag(value);
        return microphone.getInput().getInputLag();
      },
      { permission: 'read' },
    ),

    getUnassignAfterSong: defineQuery((_ctx: RpcContext) => UnassignOnSongFinishedSetting.get(), {
      permission: 'write',
    }),

    setUnassignAfterSong: defineMutation((_ctx: RpcContext, state: boolean) => {
      UnassignOnSongFinishedSetting.set(state);
      return UnassignOnSongFinishedSetting.get();
    }),
  },

  input: {
    keystroke: defineMutation((_ctx: RpcContext, key: keyStrokes) => {
      events.remoteKeyboardPressed.dispatch(key);
    }),

    // Directly activate a mirrored control by its register() name (mirror mode). Same write
    // permission as keystroke, since it drives the same on-screen actions.
    activateControl: defineMutation((_ctx: RpcContext, name: string) => {
      events.remoteControlActivated.dispatch(name);
    }),

    // Push a new value for a mirrored value control (e.g. a text field) edited on the remote. Same
    // write permission as activateControl, since it drives the same on-screen state.
    setControlValue: defineMutation((_ctx: RpcContext, name: string, value: string) => {
      events.remoteControlValueChanged.dispatch(name, value);
    }),

    // Any connected mic can confirm its readiness (no write permission required)
    confirmReadiness: defineMutation(
      (ctx: RpcContext) => {
        events.readinessConfirmed.dispatch(ctx.senderId);
      },
      { permission: 'read' },
    ),
  },

  players: {
    requestMicSelect: defineMutation((_ctx: RpcContext, id: string, playerNumber: PlayerNumber | null) => {
      events.playerChangeRequested.dispatch(id, playerNumber);
    }),

    removePlayer: defineMutation((ctx: RpcContext, id: string) => {
      // Players can remove other players (this is intentional)
      ctx.removePlayer(id);
    }),

    // Any connected mic can rename itself (no write permission required)
    setName: defineMutation(
      (ctx: RpcContext, name: string) => {
        const trimmedName = typeof name === 'string' ? name.trim().slice(0, MAX_NAME_LENGTH) : '';
        if (!trimmedName) throw new Error('Invalid name');

        const remoteMic = RemoteMicManager.getRemoteMicById(ctx.senderId);
        if (!remoteMic) throw new Error('Microphone not found');
        remoteMic.name = trimmedName;
        events.remoteMicRenamed.dispatch({ id: ctx.senderId, name: trimmedName });
      },
      { permission: 'read' },
    ),
  },
} as const;

export type ServerHandlers = typeof serverHandlers;
