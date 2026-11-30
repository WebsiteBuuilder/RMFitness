import type { GameEvent, LoggedEvent } from './events';
import { AdapterBase, SyncAdapter } from './types';
import { cloudHome, cloudState, denied, onlineDb, roomOpened, type Db } from './cloud';
import { screenProposal } from '../eds/session';

export const NET_NO_ROOM = 'No room with that code. Check the 4 letters, or create a room.';
export const NET_UNREACHABLE = "Can't reach the online server. Check your Wi-Fi or mobile data.";
export const NET_HOST_LEFT = 'Your opponent left the room.';
export const NET_TAKEN = 'That room code is already in use. Create a new room.';
export const NET_FULL = 'That room already has two duelists. If one of them was you on another phone or browser, start a new room.';

export const NET_THEY_QUIT = 'Your opponent left the duel. The win is yours.';
export const NET_TOOK_WIN = 'Your opponent took the win. You were gone over two minutes, so the duel went to them.';
/** How long a guest looks for a room (the host may still be opening it) before saying it doesn't exist. */
export const FIND_MS = 12_000;
const LOOK_MS = 1_500;
/** How long the first connection gets before the room counts as unreachable. */
const OPEN_MS = 20_000;
/** The other phone gone this long mid-duel: leaving wins it (until then, coming back carries on). */
export const ABANDON_MS = 120_000;
/** A dropped room tries again by itself this often. */
const REJOIN_MS = 3_000;
/** Each phone in a room says "still here, with this many moves" this often (a tiny write). */
export const BEAT_MS = 3_000;
/** A beat the server hasn't taken in this long: the connection only looks alive (a phone back from sleep). Open it again. */
export const ACK_MS = 12_000;
/** ...after the game comes back to the screen it gets this long */
const WAKE_ACK_MS = 3_500;
/** Behind the host's count of moves this long: fetch the room's log again (a move went missing on the way). */
const BEHIND_MS = 1_500;
/** The other phone behind on moves this long: the host writes them again (one of its writes was lost). */
const REPAIR_MS = 3_500;

declare const __BUILD_ID__: string;
/** This build of the game: both phones say theirs, so an out-of-date one can be told to update. */
export const BUILD = typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : 'dev';

type Beat = { n?: number; ep?: number; v?: string } | null;

type Meta = { host?: string; at?: number } | null;

/**
 * A duel room on the online service, under net/rooms/<CODE>:
 *   meta      who hosts it        hostOn / guestOn  there right now (the server clears them)
 *   ep        rematch number      log/<ep>/<n>      the duel's moves, numbered by the host
 *   in/<key>  moves the guest proposes; the host numbers them into the log
 * Same shape as the phone-to-phone room: the host holds the log, the guest mirrors it. Both
 * phones only ever talk to the server, so it works from any network, and a phone that drops
 * off picks the duel up where it was.
 */
export class FirebaseAdapter extends AdapterBase implements SyncAdapter {
  readonly kind = 'firebase' as const;
  readonly isHost: boolean;
  readonly roomCode: string;
  private db: Db | null = null;
  private unsubs: (() => void)[] = [];
  private logUnsub: (() => void) | null = null;
  private pending: GameEvent[] = [];
  private closed = false;
  private ep = 0;
  private otherHere = false;
  private everLinked = false;
  private online = true;
  private run = 0;
  private timers: ReturnType<typeof setTimeout>[] = [];
  /** the guest's recent chat lines (the host caps them) */
  private chatAt: number[] = [];
  /** the room is set up: moves go straight out */
  private ready = false;

  constructor(
    roomCode: string,
    isHost: boolean,
    private getDb: () => Promise<Db> = onlineDb,
  ) {
    super();
    this.roomCode = roomCode.toUpperCase();
    this.isHost = isHost;
    this.setStatus('connecting', 'Connecting…');
    roomOpened(true);
    void this.start();
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.onWake);
    if (typeof window !== 'undefined') window.addEventListener('online', this.onNetwork);
  }

  private hiddenAt = 0;

  /**
   * The phone comes back to the game (screen on, app switched back): rejoin at once if it lost the
   * room, and otherwise check the connection really works (after a sleep it can look connected
   * while nothing gets through, which used to need a refresh).
   */
  private onWake = () => {
    if (this.closed) return;
    if (document.visibilityState !== 'visible') {
      this.hiddenAt = Date.now();
      return;
    }
    const away = this.hiddenAt ? Date.now() - this.hiddenAt : 0;
    this.hiddenAt = 0;
    if (!this.everLinked) return;
    if (!this.online) this.rejoin();
    else if (away >= 1500) this.beat(WAKE_ACK_MS, true);
  };

  /** The network came back (Wi-Fi to mobile data and so on): check the connection at once. */
  private onNetwork = () => {
    if (this.closed || !this.everLinked) return;
    if (!this.online) this.rejoin();
    else this.beat(WAKE_ACK_MS, true);
  };

  /** Rooms go through the service once this phone has checked it can use it (src/sync/cloud.ts). */
  static available(): boolean {
    return cloudState() === 'on';
  }

  private get base() {
    return `net/rooms/${this.roomCode}`;
  }

  private later(ms: number, fn: () => void) {
    const run = this.run;
    const t = setTimeout(() => {
      this.timers = this.timers.filter((x) => x !== t);
      if (run === this.run && !this.closed) fn();
    }, ms);
    this.timers.push(t);
  }

  private stopAll() {
    this.run++;
    if (this.beatTimer) clearInterval(this.beatTimer);
    this.beatTimer = null;
    this.ackWait = null;
    this.behindSince = 0;
    this.repairSince = 0;
    this.other = null;
    if (this.goneTimer) clearInterval(this.goneTimer);
    this.goneTimer = null;
    this.ready = false;
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    for (const u of this.unsubs) u();
    this.unsubs = [];
    this.logUnsub?.();
    this.logUnsub = null;
  }

  private fail(detail: string) {
    this.stopAll();
    // a duel already under way never ends on a bad connection: it keeps rejoining by itself
    if (detail === NET_UNREACHABLE && this.everLinked && !this.closed) {
      this.setStatus('connecting', 'Connection lost. Rejoining…');
      this.later(REJOIN_MS, () => this.retry());
      return;
    }
    this.setStatus('error', detail);
  }

  /** Rejoin now: wakes the connection and opens the room again (the duel carries on where it was). */
  rejoin() {
    if (this.closed) return;
    this.db?.kick?.();
    this.retry();
  }

  retry() {
    if (this.closed) return;
    this.stopAll();
    this.setStatus('connecting', this.everLinked ? 'Rejoining the duel…' : 'Connecting…');
    void this.start();
  }

  private async start() {
    const run = this.run;
    // the whole open (or a guest's search for the room) must finish in time
    this.later(OPEN_MS, () => !this.ready && this.fail(NET_UNREACHABLE));
    let db: Db;
    try {
      db = await this.getDb();
    } catch {
      if (run === this.run) this.fail(NET_UNREACHABLE);
      return;
    }
    if (run !== this.run || this.closed) return;
    this.db = db;
    try {
      if (this.isHost) await this.openAsHost(db);
      else await this.joinAsGuest(db, Date.now());
    } catch (e) {
      if (run !== this.run || this.closed) return;
      this.fail(denied(e) ? (this.isHost ? NET_TAKEN : NET_NO_ROOM) : NET_UNREACHABLE);
    }
  }

  /** Re-announces this phone after the connection comes back. */
  private watchConnection(db: Db, here: string, value: unknown) {
    let first = true;
    this.unsubs.push(
      db.connected((on) => {
        if (this.closed) return;
        this.online = on;
        if (!on) {
          if (!first) this.showLost();
          return;
        }
        first = false;
        this.lostAt = 0;
        if (this.lostTimer) clearInterval(this.lostTimer);
        this.lostTimer = null;
        void db
          .set(`${this.base}/${here}`, value)
          .then(() => db.onDisconnectRemove(`${this.base}/${here}`))
          .catch(() => {});
        this.showLink();
      }),
    );
  }

  private goneSince = 0;

  /** when this phone lost the server mid-room: it has as long to get back as the other phone waits */
  private lostAt = 0;
  private lostTimer: ReturnType<typeof setInterval> | null = null;

  private showLost() {
    if (!this.lostAt) this.lostAt = Date.now();
    const say = () => {
      const left = Math.max(0, Math.ceil((ABANDON_MS - (Date.now() - this.lostAt)) / 1000));
      const clock = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
      this.setStatus('connecting', left > 0 ? `Connection lost. Rejoining… ${clock} left to get back.` : 'Connection lost. Rejoining… Your opponent may have taken the win.');
    };
    say();
    this.lostTimer ??= setInterval(() => (this.closed || this.online ? undefined : say()), 1000);
  }

  /** the other phone already took this duel's win by leaving after waiting */
  private otherWon = false;

  /** the other phone gave this duel up while it couldn't reach this one */
  private otherQuit = false;
  private forfeited = false;

  private onQuit(v: unknown, me: string) {
    this.otherQuit = !!v && v !== me;
    if (this.otherQuit && !this.closed) {
      this.stopAll();
      this.setStatus('waiting', NET_THEY_QUIT);
    }
  }

  forfeit() {
    this.forfeited = true;
    void this.db?.set(`${this.base}/quit`, this.db.uid).catch(() => {});
  }

  /** the other phone waited out this one and took the win: say so, the duel is over */
  private onLeft(v: unknown, me: string) {
    this.otherWon = !!v && v !== me;
    // (a beat first, so a phone just back has the duel's moves to show the result with)
    if (this.otherWon && !this.closed) this.later(1500, () => this.fail(NET_TOOK_WIN));
  }

  gaveUp(): boolean {
    return this.otherQuit && !this.otherWon;
  }

  abandoned(): boolean {
    if (this.otherQuit && !this.otherWon) return true;
    return this.everLinked && !this.otherHere && this.online && !this.otherWon && this.status !== 'error' && this.goneSince > 0 && Date.now() - this.goneSince >= ABANDON_MS;
  }

  private goneTimer: ReturnType<typeof setInterval> | null = null;

  private showLink() {
    if (!this.online) return;
    if (this.otherHere) {
      this.everLinked = true;
      this.goneSince = 0;
      if (this.goneTimer) clearInterval(this.goneTimer);
      this.goneTimer = null;
      this.setStatus('connected', this.isHost ? 'Opponent connected' : 'Connected to host');
      return;
    }
    if (!this.everLinked) {
      if (this.isHost) this.setStatus('waiting', `Room ${this.roomCode}. Waiting for your opponent…`);
      else this.setStatus('connecting', `Looking for room ${this.roomCode}…`);
      return;
    }
    // the other phone dropped off mid-room: count the time, so nobody waits blind
    if (!this.goneSince) this.goneSince = Date.now();
    const say = () => {
      const s = Math.floor((Date.now() - this.goneSince) / 1000);
      const left = Math.max(0, Math.ceil(ABANDON_MS / 1000) - s);
      const clock = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
      const who = this.isHost ? 'Opponent disconnected' : 'The host disconnected';
      const msg = left > 0 ? `${who}. They have ${clock} to rejoin.` : `${who} and didn't come back in time. The win is yours.`;
      this.setStatus(this.isHost ? 'waiting' : 'connecting', msg);
    };
    say();
    this.goneTimer ??= setInterval(() => (this.closed || this.otherHere || !this.online ? undefined : say()), 1000);
  }

  private beatTimer: ReturnType<typeof setInterval> | null = null;
  /** the beat the server hasn't taken yet (null: none waiting) */
  private ackWait: { run: number; at: number } | null = null;
  private behindSince = 0;
  private repairSince = 0;
  private versionSaid = false;
  private healing = false;

  private get role() {
    return this.isHost ? 'h' : 'g';
  }

  /** Starts the room's beat: this phone's own, and following the other phone's. */
  private startBeat(db: Db) {
    this.unsubs.push(db.onValue(`${this.base}/beat/${this.isHost ? 'g' : 'h'}`, (v) => this.otherBeat(db, v as Beat)));
    this.beat(ACK_MS);
    this.beatTimer = setInterval(() => this.beat(ACK_MS), BEAT_MS);
  }

  /**
   * One beat: this phone's count of moves, for the other phone to compare. If the server doesn't
   * take it within `wait`, the connection is dead however it looks: open it again (the duel carries on).
   */
  private beat(wait: number, fresh = false) {
    const db = this.db;
    if (!db || this.closed || !this.ready || !this.online) return;
    // (a hidden game's timers are slowed down by the phone: it checks again when it comes back)
    if (!fresh && typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    // after each forced reconnect a slow connection gets longer (12 s, 24 s, 48 s): it isn't kicked over and over
    const limit = wait * 2 ** Math.min(this.kicks, 2);
    const run = this.run;
    if (!fresh && this.ackWait && this.ackWait.run === run) {
      // one is already on its way (it has its own countdown)
      if (Date.now() - this.ackWait.at > limit) this.dead();
      return;
    }
    // (back from the background: the beat from before the screen went off doesn't count, a new one does)
    const mark = { run, at: Date.now() };
    this.ackWait = mark;
    const done = () => {
      if (this.ackWait === mark) this.ackWait = null;
    };
    db.set(`${this.base}/beat/${this.role}`, { n: this.events.length, ep: this.ep, v: BUILD }).then(() => {
      this.kicks = 0;
      done();
    }, done);
    this.later(limit, () => {
      if (this.ackWait === mark && this.online) this.dead();
    });
    this.compare(db);
  }

  /** forced reconnects in a row with no beat answered in between */
  private kicks = 0;

  /** The connection stopped carrying anything: drop it and open the room again. */
  private dead() {
    if (this.closed) return;
    console.warn('online room: no answer from the server, reconnecting');
    this.ackWait = null;
    this.kicks++;
    this.rejoin();
  }

  /** The other phone's beat: its build, and how many moves it has. */
  private otherBeat(db: Db, b: Beat) {
    if (!b || typeof b !== 'object' || this.closed) return;
    if (typeof b.v === 'string' && b.v !== BUILD && !this.versionSaid && BUILD !== 'dev' && b.v !== 'dev') {
      this.versionSaid = true;
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('eds-other-version', { detail: b.v }));
    }
    if (b.n !== this.other?.n || b.ep !== this.other?.ep) this.otherMovedAt = Date.now();
    this.other = b;
    this.compare(db);
  }

  /** the other phone's latest beat, and when its count of moves last changed */
  private other: Beat = null;
  private otherMovedAt = 0;

  /** Compares move counts with the other phone (on each of its beats, and each of this phone's). */
  private compare(db: Db) {
    const b = this.other;
    if (!b || b.ep !== this.ep || typeof b.n !== 'number' || this.closed) return;
    const now = Date.now();
    if (this.isHost) {
      // the guest is missing moves this phone has: one of its writes got lost on the way, write them again
      // (only when its count has stood still a while, behind moves logged well before that: a busy
      // exchange, where its beat is simply a few seconds old, writes nothing again)
      if (this.otherHere && b.n < this.events.length && now - this.otherMovedAt >= REPAIR_MS && now - (this.events[b.n]?.ts ?? now) >= REPAIR_MS) {
        if (now - this.repairSince >= REPAIR_MS) {
          this.repairSince = now;
          for (const ev of this.events.slice(b.n, b.n + 60)) this.write(`${this.base}/log/${this.ep}/${ev.seq}`, JSON.stringify(ev));
        }
      }
      return;
    }
    // the host has moves this phone never got: fetch the log again if it doesn't catch up by itself
    if (b.n > this.events.length) {
      this.behindSince ||= now;
      if (now - this.behindSince >= BEHIND_MS) void this.heal(db);
    } else this.behindSince = 0;
  }

  /** The guest reads the room's whole log again and picks up whatever it missed. */
  private async heal(db: Db) {
    if (this.healing || this.isHost) return;
    this.healing = true;
    const run = this.run;
    const ep = this.ep;
    try {
      const log = (await db.get(`${this.base}/log/${ep}`)) as Record<string, string> | string[] | null;
      if (run !== this.run || ep !== this.ep || this.closed) return;
      const got = parseLog(log);
      // only the unbroken run from the start, and only if it agrees with what this phone has
      if (got.length > this.events.length && this.events.every((e, i) => got[i].seq === e.seq && got[i].type === e.type)) {
        this.events = got;
        this.emit();
      }
    } catch {
      /* the next beat tries again */
    } finally {
      this.healing = false;
    }
  }

  /** A write that tries again a few times if it fails (a lost move would stall the duel). */
  private write(path: string, value: unknown, tries = 0) {
    const db = this.db;
    if (!db || this.closed) return;
    db.set(path, value).catch((e) => {
      if (this.closed || denied(e) || tries >= 4) {
        console.warn('online room: a write failed', e);
        return;
      }
      this.later(800 * 2 ** tries, () => this.write(path, value, tries + 1));
    });
  }

  /** the guest's proposals already taken into the log (by their keys): kept on the phone, so a reload remembers them */
  private taken = new Set<string>(this.loadTaken());

  private loadTaken(): string[] {
    try {
      const v = JSON.parse(localStorage.getItem(`eds.taken.${this.roomCode}`) ?? '[]');
      return Array.isArray(v) ? v.filter((k) => typeof k === 'string') : [];
    } catch {
      return [];
    }
  }

  private keepTaken() {
    try {
      localStorage.setItem(`eds.taken.${this.roomCode}`, JSON.stringify([...this.taken].slice(-300)));
    } catch {
      /* no storage: this session still remembers */
    }
  }

  /** the duel itself has begun (the room's lobby is over) */
  private started() {
    return this.events.some((e) => (e as { type?: string }).type === 'START');
  }

  private async openAsHost(db: Db) {
    const run = this.run;
    let mine = false;
    // a room code is free when nobody hosts it, it's ours, or it's an old one
    const before = (await db.get(`${this.base}/meta`)) as Meta;
    if (run !== this.run) return;
    const free = !before?.host || (typeof before.at === 'number' && db.serverNow() - before.at >= 6 * 3600_000);
    // someone else's old room: cleared out first, so a guest can't arrive between taking it and tidying it
    if (free && before?.host !== db.uid) await db.remove(this.base).catch(() => {});
    if (run !== this.run) return;
    const got = await db.transaction(`${this.base}/meta`, (cur) => {
      const m = cur as Meta;
      mine = m?.host === db.uid;
      if (m?.host && !mine && typeof m.at === 'number' && db.serverNow() - m.at < 6 * 3600_000) return undefined;
      return { host: db.uid, at: db.now };
    });
    if (!got) throw Object.assign(new Error('taken'), { code: 'PERMISSION_DENIED' });
    if (!mine) void this.sweep(db);
    if (run !== this.run) return;
    if (mine && this.events.length === 0) {
      // this phone's own room (it dropped off or reloaded): pick the duel up where it was
      this.ep = Number(await db.get(`${this.base}/ep`)) || 0;
      const log = (await db.get(`${this.base}/log/${this.ep}`)) as Record<string, string> | string[] | null;
      this.events = parseLog(log);
      // a duel already under way: the opponent was here, so their absence gets the clock
      if (this.events.length > 0) this.everLinked = true;
      this.emit();
    } else if (!mine) {
      // (a fresh room: emptied above, before it was taken)
      await db.set(`${this.base}/ep`, this.ep);
    }
    if (run !== this.run) return;
    // events sent before the room was open
    this.ready = true;
    for (const ev of this.pending) this.append(ev);
    this.pending = [];
    this.unsubs.push(
      db.onValue(`${this.base}/guestOn`, (v) => {
        this.otherHere = !!v;
        this.showLink();
        // a guest who goes before the duel starts frees the second seat (for the friend who meant to come)
        if (!v && !this.started()) this.later(5000, () => !this.otherHere && !this.started() && void db.remove(`${this.base}/guest`).catch(() => {}));
      }),
      db.onValue(`${this.base}/left`, (v) => this.onLeft(v, db.uid)),
      db.onValue(`${this.base}/quit`, (v) => this.onQuit(v, db.uid)),
      db.onChildAdded(`${this.base}/in`, (key, v) => {
        void db.remove(`${this.base}/in/${key}`).catch(() => {});
        // (a move the guest sent again after a reconnect, when the first one had got here after all: taken once)
        if (this.taken.has(key)) return;
        this.taken.add(key);
        this.keepTaken();
        if (typeof v !== 'string') return;
        try {
          const m = JSON.parse(v) as { ep?: number; ev?: GameEvent };
          // a move sent during the last duel doesn't land in the rematch (a chat line does: "GG" as it starts)
          if (m && typeof m === 'object' && m.ev && (m.ep === this.ep || ((m.ev as { type?: string }).type === 'CHAT' && m.ep === this.ep - 1))) {
            const ev = screenProposal(m.ev, 1, this.chatAt);
            if (ev && (!this.vet || this.vet(ev))) this.append(ev);
          }
        } catch {
          /* not a move */
        }
      }),
    );
    this.watchConnection(db, 'hostOn', true);
    this.startBeat(db);
  }

  /** Clears rooms left behind by phones that never came back (older than 6 hours). */
  private async sweep(db: Db) {
    // (it reads every room there is: once an hour per phone is plenty)
    try {
      const last = Number(localStorage.getItem('eds.roomSweep')) || 0;
      if (Date.now() - last < 3600_000) return;
      localStorage.setItem('eds.roomSweep', String(Date.now()));
    } catch {
      /* no storage: sweep */
    }
    try {
      // (the service's index hands over only the old rooms; the older shared account has none, so it reads them all)
      // (the rules only hand out rooms over 6 hours old, 20 at a time: live rooms can't be listed)
      const old = db.serverNow() - 6 * 3600_000 - 60_000;
      const rooms = ((cloudHome() === 'root' && db.upTo ? await db.upTo('net/rooms', 'meta/at', old, 20) : await db.get('net/rooms')) ?? {}) as Record<string, { meta?: Meta }>;
      for (const [code, r] of Object.entries(rooms)) {
        const at = r?.meta?.at;
        if (code !== this.roomCode && (typeof at !== 'number' || db.serverNow() - at > 6 * 3600_000)) void db.remove(`net/rooms/${code}`).catch(() => {});
      }
    } catch {
      /* next time */
    }
  }

  private async joinAsGuest(db: Db, since: number) {
    const run = this.run;
    const meta = (await db.get(`${this.base}/meta`)) as Meta;
    if (run !== this.run) return;
    if (!meta?.host) {
      if (Date.now() - since >= FIND_MS) return this.fail(NET_NO_ROOM);
      this.setStatus('connecting', `Looking for room ${this.roomCode}…`);
      this.later(LOOK_MS, () => void this.joinAsGuest(db, since).catch(() => this.fail(NET_UNREACHABLE)));
      return;
    }
    // the room's second seat: this phone's from now on (the rules let only its holder move for the guest)
    const me = db.uid;
    const seated = await db.transaction(`${this.base}/guest`, (cur) => (cur === null || cur === me ? me : undefined));
    if (run !== this.run) return;
    if (!seated) return this.fail(NET_FULL);
    // a room whose host never shows up is an old one
    this.later(FIND_MS, () => !this.everLinked && this.fail(NET_NO_ROOM));
    this.unsubs.push(
      db.onValue(`${this.base}/hostOn`, (v) => {
        this.otherHere = !!v;
        this.showLink();
      }),
      db.onValue(`${this.base}/ep`, (v) => v !== null && this.followLog(db, Number(v) || 0)),
      db.onValue(`${this.base}/left`, (v) => this.onLeft(v, db.uid)),
      db.onValue(`${this.base}/quit`, (v) => this.onQuit(v, db.uid)),
      // the host closed the room: the board stays as it was, with a plain message
      db.onValue(`${this.base}/meta`, (v) => {
        if (!v && this.everLinked) this.fail(NET_HOST_LEFT);
      }),
    );
    this.watchConnection(db, 'guestOn', db.uid);
    this.ready = true;
    for (const ev of this.pending) this.propose(ev);
    this.pending = [];
    this.startBeat(db);
  }

  /** The guest mirrors the host's log (a new rematch number starts it over). */
  private followLog(db: Db, ep: number) {
    if (ep === this.ep && this.logUnsub) return;
    this.logUnsub?.();
    // a rematch starts the log over; the same duel followed again (a rejoin) keeps what it has
    if (ep !== this.ep) {
      this.ep = ep;
      this.events = [];
      this.emit();
    }
    this.logUnsub = db.onChildAdded(`${this.base}/log/${ep}`, (_k, v) => {
      if (typeof v !== 'string' || ep !== this.ep) return;
      try {
        const ev = JSON.parse(v) as LoggedEvent;
        if (ev.seq !== this.events.length) {
          // a move came before one this phone is still missing: fetch the log again
          if (ev.seq > this.events.length) void this.heal(db);
          return;
        }
        this.events = [...this.events, ev];
        this.emit();
        // a guest back after a reload: moves mean the duel was linked, so a missing host gets the clock
        if (!this.everLinked) {
          this.everLinked = true;
          this.showLink();
        }
      } catch {
        /* not a move */
      }
    });
  }

  private append(ev: GameEvent) {
    const logged: LoggedEvent = { ...ev, seq: this.events.length, ts: Date.now() };
    this.events = [...this.events, logged];
    this.emit();
    this.write(`${this.base}/log/${this.ep}/${logged.seq}`, JSON.stringify(logged));
  }

  private propose(ev: GameEvent) {
    const db = this.db!;
    const path = `${this.base}/in`;
    this.write(`${path}/${db.pushKey(path)}`, JSON.stringify({ ep: this.ep, ev }));
  }

  /** Rematch: the host starts a new log and the guest's phone follows. */
  restart() {
    if (!this.isHost || this.closed || !this.db) return;
    const old = this.ep;
    this.ep++;
    this.events = [];
    this.emit();
    this.write(`${this.base}/ep`, this.ep);
    void this.db.remove(`${this.base}/log/${old}`).catch(() => {});
  }

  send(ev: GameEvent) {
    if (!this.ready) this.pending.push(ev);
    else if (this.isHost) this.append(ev);
    else this.propose(ev);
  }

  close() {
    if (this.closed) return;
    const tookWin = this.abandoned();
    this.closed = true;
    roomOpened(false);
    if (this.isHost) {
      try {
        localStorage.removeItem(`eds.taken.${this.roomCode}`);
      } catch {
        /* no storage */
      }
    }
    // a guest leaving before the duel starts gives the seat back
    if (!this.isHost && this.db && !this.started()) void this.db.remove(`${this.base}/guest`).catch(() => {});
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onWake);
    if (typeof window !== 'undefined') window.removeEventListener('online', this.onNetwork);
    if (this.lostTimer) clearInterval(this.lostTimer);
    if (this.goneTimer) clearInterval(this.goneTimer);
    this.stopAll();
    const db = this.db;
    if (db && (tookWin || this.forfeited)) {
      // this phone took the win from an opponent who walked out: say so in the room, so their
      // phone (if it ever comes back) doesn't claim the same duel; the room is swept later
      if (tookWin) void db.set(`${this.base}/left`, db.uid).catch(() => {});
      void db.cancelOnDisconnect(`${this.base}/${this.isHost ? 'hostOn' : 'guestOn'}`).catch(() => {});
      void db.remove(`${this.base}/${this.isHost ? 'hostOn' : 'guestOn'}`).catch(() => {});
    } else if (db) {
      const here = `${this.base}/${this.isHost ? 'hostOn' : 'guestOn'}`;
      void db.cancelOnDisconnect(here).catch(() => {});
      // the host leaving ends the room (the guest sees the host gone, as before)
      void db.remove(this.isHost ? this.base : here).catch(() => {});
    }
    this.listeners.clear();
    this.statusListeners.clear();
  }
}

/** A room's log as the server holds it: the moves in order, up to the first one missing. */
export function parseLog(log: Record<string, string> | string[] | null): LoggedEvent[] {
  if (!log) return [];
  const out: LoggedEvent[] = [];
  const entries = Object.entries(log).sort((a, b) => Number(a[0]) - Number(b[0]));
  for (const [, v] of entries) {
    if (typeof v !== 'string') continue;
    try {
      const ev = JSON.parse(v) as LoggedEvent;
      if (ev.seq !== out.length) break;
      out.push(ev);
    } catch {
      break;
    }
  }
  return out;
}
