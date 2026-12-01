// Voice between the two phones of an online room: one WebRTC audio call, phone to phone, found
// through the free PeerJS broker the rooms already use (no keys, nothing paid, nothing stored).
// Seat 1 answers under a name made from the room (voiceRules.answerIds); seat 0 calls it, and
// keeps trying quietly while the other player has voice off. Both phones join the call with a
// silent line at first, so you hear the other player before you ever press the mic; the mic
// itself is only asked for when you first talk (Hold to talk) or turn on Open mic, and then
// swaps in without a new call. One link per room: it carries on from the duel to the result
// screen, calls again as a rematch starts (the room's new log gives new names), and closes a few
// seconds after the room is left.
import Peer, { type MediaConnection } from 'peerjs';
import { peerOptions } from '../online/peerTransport';
import { answerIds, callerPrefix, isRoomCaller, MIC_IDLE_MS, micLive, retryDelay, RETRY_SLOW_AFTER, SPEAKING_LEVEL, type VoiceMode } from './voiceRules';

/** off: no voice; wait: on, the other phone isn't on voice yet; on: linked; blocked: this network won't carry it */
export type LinkState = 'wait' | 'on' | 'blocked';
/** none: not asked yet; asking: the phone's permission prompt is up; on; denied */
export type MicState = 'none' | 'asking' | 'on' | 'denied';

export interface VoiceInfo {
  state: LinkState;
  mic: MicState;
  /** this phone is sending its voice */
  live: boolean;
  /** the other player is talking */
  speaking: boolean;
}

/** One try at reaching the other phone (a call that never shows a stream) is given up after this. */
const CALL_TIMEOUT = 9000;
/** ICE failing this many times in a row: this network doesn't carry voice. */
const BLOCKED_AFTER = 2;
/** A call whose line went quiet ('disconnected') and hasn't come back after this is called again. */
const LOST_MS = 4000;
/** The caller stops trying after this many misses (the other player keeps voice off) until something happens in the room. */
const GIVE_UP_AFTER = 16;
const WAKE_MS = 60_000;
const IOS = typeof navigator !== 'undefined' && (/iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
/** The other player's talking mark stays this long after their voice drops. */
const SPEAKING_HOLD_MS = 700;

export class VoiceLink {
  info: VoiceInfo = { state: 'wait', mic: 'none', live: false, speaking: false };
  private peer: Peer | null = null;
  private call: MediaConnection | null = null;
  private mic: MediaStream | null = null;
  private silent: { ctx: AudioContext; stream: MediaStream } | null = null;
  private audio: HTMLAudioElement | null = null;
  private closed = false;
  private tries = 0;
  private slot = 0;
  private fails = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private callTimer: ReturnType<typeof setTimeout> | null = null;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private lostTimer: ReturnType<typeof setTimeout> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private subs = new Set<() => void>();
  private mode: VoiceMode = 'ptt';
  private pressed = false;
  private openMuted = false;
  private hear = true;
  private loudAt = 0;
  private hadMic = false;
  private gaveUp = false;
  private wokeAt = 0;
  private playOnTap: (() => void) | null = null;
  /** the screen's talking mark, whose bars follow the other player's voice */
  levelEl: HTMLElement | null = null;

  constructor(
    readonly key: string,
    readonly seat: 0 | 1,
  ) {
    this.open();
    document.addEventListener('visibilitychange', this.onVisible);
  }

  /** The game put away (another app, the screen off): the mic is let go, so nothing is sent from a pocket; Open mic takes it back on return. */
  private onVisible = () => {
    if (document.hidden) return this.dropMic();
    if (this.mode === 'open' && !this.openMuted) void this.getMic();
  };

  onChange(cb: () => void): () => void {
    this.subs.add(cb);
    return () => this.subs.delete(cb);
  }
  private set(p: Partial<VoiceInfo>) {
    const n = { ...this.info, ...p };
    if (n.state === this.info.state && n.mic === this.info.mic && n.live === this.info.live && n.speaking === this.info.speaking) return;
    this.info = n;
    for (const cb of this.subs) cb();
  }

  // ---------- the player's controls ----------
  setMode(m: VoiceMode) {
    this.mode = m;
    // (Open mic chosen: the mic comes on now; called straight from the choosing tap, which iPhones need)
    if (m === 'open' && !this.mic) void this.getMic();
    this.applyMic();
  }
  /** The mic button went down: the first time, ask for the mic now (iPhones only allow it from a touch); nothing is sent yet. */
  prime() {
    // (only once this phone has allowed the mic before: a first tap for the emotes doesn't light the mic up)
    if (!this.mic && this.mode === 'ptt' && this.hadMic) void this.getMic();
  }
  /** Something happened in the room: a caller that stopped trying (the other phone stayed quiet) tries again, at most once a minute. */
  wake() {
    if (this.seat !== 0 || !this.gaveUp || Date.now() - this.wokeAt < WAKE_MS) return;
    this.wokeAt = Date.now();
    this.gaveUp = false;
    this.tries = RETRY_SLOW_AFTER;
    // (the broker link down just now: start over, which dials once it's back)
    if (!this.peer || this.peer.destroyed) return this.reopen(0);
    this.dial();
  }
  /** The mic held: Hold to talk sends your voice, Open mic hushes it while held. */
  press() {
    this.pressed = true;
    if (!this.mic && this.mode === 'ptt') void this.getMic();
    this.applyMic();
  }
  release() {
    this.pressed = false;
    this.applyMic();
  }
  /** Open mic: mute or unmute yourself. */
  setOpenMuted(m: boolean) {
    this.openMuted = m;
    if (!m && !this.mic) void this.getMic();
    this.applyMic();
  }
  get muted() {
    return this.openMuted;
  }
  setHear(on: boolean) {
    this.hear = on;
    if (this.audio) this.audio.muted = !on;
    if (!on) this.set({ speaking: false });
  }
  /** Ask for the mic again (after a "blocked" answer, if the player has since allowed it). */
  retryMic() {
    void this.getMic();
  }

  private applyMic() {
    const live = !!this.mic && micLive(this.mode, this.pressed, this.openMuted);
    for (const t of this.mic?.getAudioTracks() ?? []) t.enabled = live;
    this.set({ live });
    // (Hold to talk, not held: the mic is let go after a while unused, so the phone's mic light goes off)
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    // (not on iPhones, which may ask permission again every time: there the mic goes only when the game is put away)
    if (this.mic && !live && this.mode !== 'open' && !IOS) this.idleTimer = setTimeout(() => this.dropMic(), MIC_IDLE_MS);
  }
  /** Lets go of the mic (the call stays up, sending nothing); the next hold or Open mic asks for it again. */
  private dropMic() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (!this.mic) return;
    this.mic.getTracks().forEach((t) => t.stop());
    this.mic = null;
    const sender = this.call?.peerConnection?.getSenders().find((s) => s.track?.kind === 'audio');
    sender?.replaceTrack(null).catch(() => {});
    this.set({ mic: this.info.mic === 'denied' ? 'denied' : 'none', live: false });
  }

  private async getMic() {
    if (this.mic || this.info.mic === 'asking' || !navigator.mediaDevices?.getUserMedia) {
      if (!navigator.mediaDevices?.getUserMedia) this.set({ mic: 'denied' });
      return;
    }
    this.set({ mic: 'asking' });
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
      // (left or put away while the phone was asking: not kept)
      if (this.closed || document.hidden) {
        s.getTracks().forEach((t) => t.stop());
        return this.set({ mic: 'none' });
      }
      this.mic = s;
      this.hadMic = true;
      // (the phone took the mic away, e.g. a phone call: let go of it, the next hold asks again)
      for (const t of s.getAudioTracks()) t.onended = () => this.mic === s && this.dropMic();
      this.set({ mic: 'on' });
      this.applyMic();
      // (the call already up: the mic takes the silent line's place, no new call needed)
      this.swapIn();
    } catch (e) {
      console.warn('[voice] mic not allowed:', e);
      this.set({ mic: 'denied' });
    }
  }

  /** What this phone sends into the call: the mic once it has it, a silent line until then. */
  private outStream(): MediaStream {
    if (this.mic) return this.mic;
    if (!this.silent) {
      const ctx = new AudioContext();
      const dest = ctx.createMediaStreamDestination();
      this.silent = { ctx, stream: dest.stream };
      // (nothing plays: it only needs to exist; suspended it costs nothing)
      void ctx.suspend().catch(() => {});
    }
    return this.silent.stream;
  }
  private swapIn() {
    const track = this.mic?.getAudioTracks()[0];
    const pc = this.call?.peerConnection;
    if (track && pc) {
      const sender = pc.getSenders().find((s) => !s.track || s.track.kind === 'audio');
      sender?.replaceTrack(track).catch((e) => console.warn('[voice] mic swap failed:', e));
    }
    this.dropSilent();
  }
  private dropSilent() {
    if (!this.silent || !this.mic) return;
    // (a call still starting may hold the silent line: let go of it once that call is settled)
    if (this.call && !this.call.open) return;
    this.silent.stream.getTracks().forEach((t) => t.stop());
    void this.silent.ctx.close().catch(() => {});
    this.silent = null;
  }

  // ---------- reaching the other phone ----------
  private open() {
    if (this.closed) return;
    const id = this.seat === 1 ? answerIds(this.key)[this.slot % answerIds(this.key).length] : `${callerPrefix(this.key)}${Math.random().toString(36).slice(2, 10)}`;
    const peer = new Peer(id, peerOptions(1));
    this.peer = peer;
    peer.on('open', () => {
      if (this.seat === 0) this.dial();
    });
    peer.on('call', (call) => {
      // (only the other seat of this room; a second call replaces the first: the other phone came back)
      if (!isRoomCaller(call.peer, this.key)) return call.close();
      this.call?.close();
      this.take(call);
      call.answer(this.outStream());
    });
    peer.on('disconnected', () => {
      if (!this.closed && !peer.destroyed) peer.reconnect();
    });
    peer.on('error', (e: Error & { type?: string }) => {
      if (this.closed || this.peer !== peer) return;
      if (e.type === 'unavailable-id' && this.seat === 1) {
        // (our own name from before the phone dropped, still held by the broker: the next spare one)
        // (every spare name taken: wait a while before going round again)
        this.slot++;
        return this.reopen(this.slot % answerIds(this.key).length === 0 ? retryDelay(++this.tries) : 300);
      }
      // (the other phone isn't under that name (yet): try the next one soon)
      if (e.type === 'peer-unavailable') return void (this.call && !this.call.open && e.message.includes(this.call.peer) && this.drop(this.call));
      console.warn('[voice] broker:', e.type, e.message);
      if (e.type === 'network' || e.type === 'server-error' || e.type === 'socket-error' || e.type === 'socket-closed') return this.reopen(retryDelay(++this.tries));
    });
  }
  private reopen(ms: number) {
    this.peer?.destroy();
    this.peer = null;
    this.later(() => this.open(), ms);
  }
  private later(f: () => void, ms: number) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => ((this.timer = null), f()), ms);
  }

  /** Seat 0: call the other phone under its next spare name. */
  private dial() {
    if (this.closed || !this.peer || this.peer.destroyed || this.call) return;
    const ids = answerIds(this.key);
    const to = ids[this.slot++ % ids.length];
    const call = this.peer.call(to, this.outStream());
    if (!call) return this.later(() => this.dial(), retryDelay(++this.tries));
    this.take(call);
  }

  private take(call: MediaConnection) {
    this.call = call;
    if (this.callTimer) clearTimeout(this.callTimer);
    this.callTimer = setTimeout(() => {
      if (this.call === call && !call.open) this.drop(call);
    }, CALL_TIMEOUT);
    call.on('stream', (remote) => {
      if (this.call !== call) return;
      this.tries = 0;
      this.fails = 0;
      // (lost later, the caller starts again from the first name: the one a phone coming back takes)
      if (this.seat === 0) this.slot = 0;
      this.play(remote);
      this.set({ state: 'on' });
      this.swapIn();
      this.watchLevel(call);
    });
    call.on('iceStateChanged', (s) => {
      if (this.call !== call) return;
      if (s === 'failed') {
        // (two phones that never get through: a network that blocks voice; the emotes still go)
        if (++this.fails >= BLOCKED_AFTER) this.set({ state: 'blocked' });
        this.drop(call);
      } else if (s === 'closed') this.drop(call);
      else if (s === 'disconnected') {
        // (often back by itself, e.g. a phone switching networks; still gone after a moment: the other
        // phone reloaded or left, so call again rather than wait half a minute for 'failed')
        if (this.lostTimer) clearTimeout(this.lostTimer);
        this.lostTimer = setTimeout(() => {
          if (this.call === call && call.peerConnection?.iceConnectionState === 'disconnected') this.drop(call);
        }, LOST_MS);
      }
    });
    call.on('close', () => this.drop(call));
    call.on('error', () => this.drop(call));
  }

  private drop(call: MediaConnection) {
    if (this.call !== call) return;
    this.call = null;
    if (this.callTimer) clearTimeout(this.callTimer);
    if (this.lostTimer) clearTimeout(this.lostTimer);
    try {
      call.close();
    } catch {
      /* already closed */
    }
    if (this.statsTimer) clearInterval(this.statsTimer);
    this.statsTimer = null;
    if (this.info.state === 'on') this.set({ state: 'wait' });
    this.set({ speaking: false });
    if (this.audio) this.audio.srcObject = null;
    // (seat 0 tries again; seat 1 waits for the next call)
    if (this.seat === 0 && !this.closed) {
      if (++this.tries >= GIVE_UP_AFTER) return void (this.gaveUp = true);
      this.later(() => this.dial(), retryDelay(this.tries));
    }
  }

  private play(remote: MediaStream) {
    if (!this.audio) {
      const a = document.createElement('audio');
      a.autoplay = true;
      a.setAttribute('playsinline', '');
      a.style.display = 'none';
      document.body.appendChild(a);
      this.audio = a;
    }
    this.audio.muted = !this.hear;
    this.audio.srcObject = remote;
    void this.audio.play().catch(() => {
      // (iPhones only start sound from a touch: the next touch anywhere starts their voice)
      if (this.playOnTap) return;
      this.playOnTap = () => {
        document.removeEventListener('pointerdown', this.playOnTap!, true);
        this.playOnTap = null;
        void this.audio?.play().catch((e) => console.warn('[voice] playback blocked:', e));
      };
      document.addEventListener('pointerdown', this.playOnTap, true);
    });
  }

  /** The other player talking: their voice level from the call's own stats, four times a second (no audio processing here). */
  private watchLevel(call: MediaConnection) {
    if (this.statsTimer) clearInterval(this.statsTimer);
    this.statsTimer = setInterval(async () => {
      if (this.call !== call || !this.hear) return;
      try {
        const stats = await call.peerConnection.getStats();
        let level = 0;
        stats.forEach((r: { type: string; kind?: string; audioLevel?: number }) => {
          if (r.type === 'inbound-rtp' && r.kind === 'audio' && typeof r.audioLevel === 'number') level = Math.max(level, r.audioLevel);
        });
        // (held a moment after they go quiet, so the mark doesn't flicker between words)
        const now = Date.now();
        if (level > SPEAKING_LEVEL) this.loudAt = now;
        this.set({ speaking: now - this.loudAt < SPEAKING_HOLD_MS });
        // (the talking mark's bars follow how loud they are: one style value on that mark, no re-render)
        this.levelEl?.style.setProperty('--lvl', Math.min(1, level * 6).toFixed(2));
      } catch {
        /* the call just closed */
      }
    }, 250);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    document.removeEventListener('visibilitychange', this.onVisible);
    if (this.playOnTap) document.removeEventListener('pointerdown', this.playOnTap, true);
    if (this.timer) clearTimeout(this.timer);
    if (this.lostTimer) clearTimeout(this.lostTimer);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.callTimer) clearTimeout(this.callTimer);
    if (this.statsTimer) clearInterval(this.statsTimer);
    try {
      this.call?.close();
    } catch {
      /* already closed */
    }
    this.call = null;
    this.peer?.destroy();
    this.peer = null;
    this.mic?.getTracks().forEach((t) => t.stop());
    this.mic = null;
    if (this.silent) {
      this.silent.stream.getTracks().forEach((t) => t.stop());
      void this.silent.ctx.close().catch(() => {});
      this.silent = null;
    }
    this.audio?.remove();
    this.audio = null;
    this.subs.clear();
  }
}

// One link per room, kept across the room's screens (the duel's chat and the result screen's are two
// separate buttons): it closes a few seconds after the last button for it goes away.
let current: { owner: object; link: VoiceLink; users: number; bye: ReturnType<typeof setTimeout> | null } | null = null;
const LINGER_MS = 4000;

export function holdLink(owner: object, key: string, seat: 0 | 1): VoiceLink {
  // (the same room on another screen keeps the link, whichever screen holds it)
  if (current && (current.link.key !== key || current.link.seat !== seat)) {
    if (current.bye) clearTimeout(current.bye);
    current.link.close();
    current = null;
  }
  if (current) current.owner = owner;
  if (!current) current = { owner, link: new VoiceLink(key, seat), users: 0, bye: null };
  if (current.bye) clearTimeout(current.bye);
  current.bye = null;
  current.users++;
  return current.link;
}
export function letGo(link: VoiceLink) {
  const c = current;
  if (!c || c.link !== link) return link.close();
  if (--c.users > 0) return;
  c.bye = setTimeout(() => {
    if (current === c && c.users <= 0) {
      c.link.close();
      current = null;
    }
  }, LINGER_MS);
}
