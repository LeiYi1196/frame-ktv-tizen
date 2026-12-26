import { backgroundTheme } from '~/modules/elements/layout-with-background';
import { ClientSubscriptionManager } from '~/modules/network/rpc/subscription-manager';
import { PlayerNumber } from '~/modules/players/player-number';
import type { QueueSnapshot } from '~/modules/songs/song-queue';
import type { MixState } from '~/modules/audio/mix';
import type { VoiceState } from '~/modules/voice/voice-protocol';
import type { StageLineMessage, StagePhase } from '~/routes/tv/stage/stage-renderer';
import { HelpEntry } from '~/routes/keyboard-help/context';

/**
 * A playlist as mirrored to the remote mic. The host's `display` is JSX (flags, logos, tooltips),
 * none of which crosses the wire — so a plain `label` is sent instead (`remoteLabel ?? name`).
 */
export interface RemotePlaylistEntry {
  name: string;
  label: string;
}

/**
 * A song group as mirrored to the remote mic, carrying the same two highlight states the on-screen
 * group nav row shows, so the phone can render them identically without recomputing anything.
 */
export interface RemoteSongGroupEntry {
  name: string;
  label: string;
  /** The group's header is currently scrolled into view in the song list — full highlight. */
  visible: boolean;
  /** The currently selected song lives in this group — subtle highlight, unless already `visible`. */
  containsSelectedSong: boolean;
}

/** Everything the phone needs to mirror the song selection screen's toolbar and group nav row. */
export interface RemoteSongSelectionState {
  playlists: RemotePlaylistEntry[];
  selectedPlaylist: string | null;
  groups: RemoteSongGroupEntry[];
}

/** Typed subscription channels and the data type pushed for each channel.
 * A type alias (not interface) so it satisfies the RPC core's AnySubscriptionChannels constraint. */
export type SubscriptionChannels = {
  'remote-mics': Array<{ id: string; name: string; number: PlayerNumber | null }>;
  'keyboard-layout': HelpEntry | undefined;
  // 播放状态独立于菜单，前奏提示和调音菜单不会被误判为暂停。
  'playback-state': { id?: string; title: string; artist: string; paused: boolean; phase?: StagePhase; pitch?: number; pitchAvailable?: boolean } | undefined;
  // 新播放页：现在唱到哪一行（换行 / 暂停 / 跳转时发一次，手机自己按时间擦亮）
  'stage-lines': StageLineMessage[] | undefined;
  // Published only while the song selection screen is mounted; `undefined` once it unmounts, so a
  // phone that reconnects onto another screen never renders a stale playlist/group row.
  'song-selection': RemoteSongSelectionState | undefined;
  // TVLab：点歌队列（电视权威，变化即推送；新订阅的手机会立刻收到最新值）
  'song-queue': QueueSnapshot | undefined;
  // TVLab：手机人声回放的总开关 / 音量 / 谁在出声（电视权威）
  'voice-state': VoiceState | undefined;
  // TVLab：混音面板（伴奏音量 / 人声比例 / 当前歌有无音轨 / 模式）
  'mix-state': MixState | undefined;
  style: backgroundTheme;
};

export type ChannelName = keyof SubscriptionChannels;
export type ChannelData<C extends ChannelName> = SubscriptionChannels[C];

/** Singleton used by remote-mic hooks and NetworkClient. */
export const subscriptionManager = new ClientSubscriptionManager<SubscriptionChannels>();
