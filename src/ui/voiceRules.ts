// Voice chat between the two players of an online room (voiceLink.ts, DuelChat.tsx): the player's
// choice of how to talk, and how the two phones find each other. Kept apart from the screen so
// tests can load it.
//   Hold to talk (the default): hold the mic button and speak; a quick tap brings up the emotes.
//   Open mic: the mic is on the whole duel (it can be muted from the emotes ring).
//   Off · text chat: no voice at all; the old chat with typed lines.
// The voice itself goes phone to phone (WebRTC over the same free PeerJS broker the rooms use):
// nothing to pay for, no keys, and nothing is recorded or stored anywhere.
import { useEffect, useState } from 'preact/hooks';

export type VoiceMode = 'ptt' | 'open' | 'text';
export const VOICE_NAMES: Record<VoiceMode, string> = { ptt: 'Hold to talk', open: 'Open mic', text: 'Voice off' };
const ORDER: VoiceMode[] = ['ptt', 'open', 'text'];
const KEY = 'eds.voiceMode';
const HEAR_KEY = 'eds.voiceHear';
const EVT = 'eds-voice';

const read = (k: string): string | null => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null; // storage blocked
  }
};
const write = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* storage blocked: the choice lasts until the page closes */
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVT));
};

export function getVoiceMode(): VoiceMode {
  const v = read(KEY);
  return v && (ORDER as string[]).includes(v) ? (v as VoiceMode) : 'ptt';
}
export const setVoiceMode = (m: VoiceMode) => write(KEY, m);
export const nextVoiceMode = (m: VoiceMode): VoiceMode => ORDER[(ORDER.indexOf(m) + 1) % ORDER.length];
/** Hear the other player (off: their voice is muted on this phone; they aren't told). */
export const getHear = (): boolean => read(HEAR_KEY) !== 'off';
export const setHear = (on: boolean) => write(HEAR_KEY, on ? 'on' : 'off');

function useStored<T>(get: () => T): T {
  const [v, setV] = useState(get);
  useEffect(() => {
    const on = () => setV(get);
    window.addEventListener(EVT, on);
    window.addEventListener('storage', on);
    return () => (window.removeEventListener(EVT, on), window.removeEventListener('storage', on));
  }, []);
  return v;
}
export const useVoiceMode = () => useStored(getVoiceMode);
export const useHear = () => useStored(getHear);

/** A press on the mic button shorter than this is a tap (the emotes come up); held past it, you're on the air
 * (nothing is sent before then, so a tap never sends a blip of sound). */
export const TAP_MS = 200;
/** The other player's voice louder than this (0..1, from the call's stats) shows them talking. */
export const SPEAKING_LEVEL = 0.025;
/** How often the caller tries the other phone again while they aren't on voice yet (it slows down after a while). */
export const RETRY_MS = 4000;
export const RETRY_SLOW_MS = 15_000;
export const RETRY_SLOW_AFTER = 8;
export const retryDelay = (tries: number) => (tries >= RETRY_SLOW_AFTER ? RETRY_SLOW_MS : RETRY_MS);

const PREFIX = 'eds-remake-v-';
/** Spare names for the answering phone: the broker keeps a name for about a minute after a phone drops. */
export const SLOTS = ['a', 'b', 'c'];

/**
 * The room's name for voice, the same on both phones: how it is reached, its code, and a fingerprint of
 * something only the two players' phones know (when the room's first entry was logged, to the millisecond).
 * The code alone is only 4 letters; with the fingerprint a stranger can't guess the names to listen in.
 */
export function roomKey(kind: string, code: string, secret: string): string {
  const k = kind.replace(/[^a-z]/gi, '').toLowerCase().slice(0, 8) || 'room';
  let h = 2166136261;
  let g = 5381;
  for (const ch of `${code}|${secret}`) {
    const c = ch.codePointAt(0)!;
    h = Math.imul(h ^ c, 16777619) >>> 0;
    g = (Math.imul(g, 33) + c) >>> 0;
  }
  return `${k}-${code.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 12)}-${h.toString(36)}${g.toString(36)}`;
}
/** The names the answering phone (seat 1) takes on the broker, in turn. */
export const answerIds = (key: string): string[] => SLOTS.map((s) => `${PREFIX}${key}-1${s}`);
/** The calling phone (seat 0) takes a fresh name each time: this, plus a random tail. */
export const callerPrefix = (key: string) => `${PREFIX}${key}-0`;
/** The answering phone only takes calls from the other seat of its own room. */
export const isRoomCaller = (peer: string, key: string): boolean => peer.startsWith(callerPrefix(key)) && /^[a-z0-9]{4,12}$/.test(peer.slice(callerPrefix(key).length));

/** Whether this phone sends its voice right now. Hold to talk: while the mic is held. Open mic: unless muted, or held (a quick hush, e.g. someone walks in). */
export function micLive(mode: VoiceMode, pressed: boolean, openMuted: boolean): boolean {
  return mode === 'ptt' ? pressed : mode === 'open' ? !openMuted && !pressed : false;
}
export const VOICE_MODES = ORDER;
/** Hold to talk lets go of the mic after this long unused (the phone's mic light goes off; the next hold asks for it again). */
export const MIC_IDLE_MS = 30_000;
/** The first duels with voice show how the mic works this many times. */
export const HINT_TIMES = 2;
/** (each way of talking has its own tip: Open mic's "hold to hush" shows the first times it's used too) */
const hintKey = (m: VoiceMode) => (m === 'open' ? 'eds.voiceHintOpen' : 'eds.voiceHint');
export const hintsLeft = (m: VoiceMode = 'ptt'): number => Math.max(0, HINT_TIMES - (Number(read(hintKey(m))) || 0));
export const hintShown = (m: VoiceMode = 'ptt') => {
  try {
    localStorage.setItem(hintKey(m), String(HINT_TIMES - hintsLeft(m) + 1));
  } catch {
    /* storage blocked */
  }
};
