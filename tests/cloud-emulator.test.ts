// Online play over the real Firebase code and the real database rules (shared online account), against the Firebase
// emulators (not part of npm test: it needs them running).
// Run: npx firebase emulators:start --only auth,database --project demo-eds   (firebase.json pointing at database.rules.json)
//      npx tsx tests/cloud-emulator.test.ts              (online play at the database's own net/ section, each phone signed in on its own)
//      EMU_MODE=relay npx tsx tests/cloud-emulator.test.ts (the older shared account's entry)
import { initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, signInAnonymously } from 'firebase/auth';
import { connectDatabaseEmulator, get, getDatabase, goOffline, goOnline, ref, set as fbSet } from 'firebase/database';
import { makeDb, relaySignIn, type Db } from '../src/sync/cloud';
import { CloudQueue, CloudTransport, Endpoint } from '../src/online/cloudNet';
import { Matchmaker, type Match } from '../src/online/matchmaking';
import { ACK_MS, BEAT_MS, FirebaseAdapter } from '../src/sync/firebase';
import type { Link, Wire } from '../src/online/protocol';
import type { LoggedEvent } from '../src/sync/events';

let failures = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'}: ${what}`);
  if (!ok) failures++;
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await wait(50);
  }
  return fn();
}

const RELAY = process.env.EMU_MODE === 'relay';
let n = 0;
let rawGet: (p: string) => Promise<unknown> = async () => null;
async function phone(): Promise<Db & { off(): void; on(): void }> {
  const app = initializeApp({ apiKey: 'demo-key', projectId: 'demo-eds', databaseURL: 'http://127.0.0.1:9000?ns=demo-eds-default-rtdb' }, `phone${++n}`);
  const auth = getAuth(app);
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  const database = getDatabase(app);
  connectDatabaseEmulator(database, '127.0.0.1', 9000);
  const relay = RELAY ? await relaySignIn(auth) : null;
  // (the net/ section: each phone's own sign-in id, which the rules check rooms against)
  const id = RELAY ? `phone${n}-${Math.random().toString(36).slice(2, 8)}` : (await signInAnonymously(auth)).user.uid;
  const db = await makeDb(database, id, relay);
  rawGet = async (p) => (await get(ref(database, p))).val();
  return Object.assign(db, { off: () => goOffline(database), on: () => goOnline(database) });
}

const code = () => Math.random().toString(36).slice(2, 8).toUpperCase();

async function main() {
  const a = await phone();
  const b = await phone();

  // ---------- the shared account's entry ----------
  console.log(RELAY ? '(shared account)' : '(net/ section, own sign-ins)');
  await a.set('net/who/x', 'hello');
  check((await b.get('net/who/x')) === 'hello', 'every phone works in the same shared space');
  await b.remove('net/who/x');
  const list = (await rawGet('duelists')) as Record<string, { alias?: unknown; login?: unknown }>;
  const shown = Object.values(list ?? {}).filter((d) => d && typeof d.login === 'string' && typeof d.alias === 'string');
  const relayEntries = Object.values(list ?? {}).filter((d) => d && d.alias === 0).length;
  check(shown.length === Object.values(list ?? {}).length - relayEntries && relayEntries <= 1, 'the shared entry stays off the "Which duelist are you?" list');
  if (!RELAY) {
    // the rules: nobody signed out gets in, nobody wipes a whole section, nothing oversized is kept
    const outsider = initializeApp({ apiKey: 'demo-key', projectId: 'demo-eds', databaseURL: 'http://127.0.0.1:9000?ns=demo-eds-default-rtdb' }, 'outsider');
    const odb = getDatabase(outsider);
    connectDatabaseEmulator(odb, '127.0.0.1', 9000);
    const no = (p: Promise<unknown>) => p.then(() => false, () => true);
    check(await no(get(ref(odb, 'net/rooms'))), 'a phone that is not signed in cannot read online play');
    check(await no(fbSet(ref(odb, 'net/who/z'), 1)), 'or write to it');
    goOffline(odb);
    check(await no(a.set('net', null)), 'nobody can wipe all of online play at once');
    check(await no(a.set('net/rooms', null)), 'or every room at once');
    check(await no(a.set('net/gc/all/x', { f: 'a', n: 'A', t: 'x'.repeat(500), at: 1 })), 'an oversized chat line is refused');
    check(await no(a.set('net/rooms/ABCD/log/0/0', 'x'.repeat(50000))), 'an oversized move is refused');
    const c3 = await phone();
    // rooms belong to their host: another phone can't write its moves, take it over or delete it
    const own = 'O' + code().slice(0, 3);
    await a.transaction(`net/rooms/${own}/meta`, () => ({ host: a.uid, at: a.now }));
    check(!(await no(a.set(`net/rooms/${own}/log/0/0`, '{}'))), 'the host writes its room\'s moves');
    check(await no(b.set(`net/rooms/${own}/log/0/1`, '{}')), 'another phone cannot write moves into it');
    check(await no(b.set(`net/rooms/${own}/meta`, { host: b.uid, at: 1 })), 'or take it over');
    check(await no(b.remove(`net/rooms/${own}`)), 'or delete it');
    check(await no(b.set(`net/rooms/${own}/left`, 'someone-else')), 'or claim a win in someone else\'s name');
    check(await no(b.set(`net/rooms/${own}/in/k1`, '{}')), 'a phone not seated in it cannot propose moves');
    check(!(await no(b.set(`net/rooms/${own}/guest`, b.uid))) && !(await no(b.set(`net/rooms/${own}/in/k1`, '{}'))), 'the guest takes the second seat and proposes moves');
    check(await no(c3.set(`net/rooms/${own}/guest`, c3.uid)), 'a third phone cannot take the seat');
    check(await no(c3.set(`net/rooms/${own}/quit`, c3.uid)), 'or end the duel for them');
    check(await no(c3.set(`net/rooms/${own}/beat/g`, { n: 0 })), 'or beat for the guest');
    check(await no(c3.get('net/rooms')), 'live rooms cannot be listed');
    check(await no(c3.get(`net/rooms/${own}/log`)), "a phone that isn't in a room can't watch its moves, even with the code");
    check(!(await no(b.get(`net/rooms/${own}/log`))), 'its guest can');
    await a.remove(`net/rooms/${own}`);
    check(await no(a.get('net')), 'nobody downloads all of online play in one go');
    // the names index: a name points at the duelist who claimed it, and only they can change it
    const nameApp = (k: string) => {
      const app = initializeApp({ apiKey: 'demo-key', projectId: 'demo-eds', databaseURL: 'http://127.0.0.1:9000?ns=demo-eds-default-rtdb' }, k);
      const au = getAuth(app);
      connectAuthEmulator(au, 'http://127.0.0.1:9099', { disableWarnings: true });
      const d = getDatabase(app);
      connectDatabaseEmulator(d, '127.0.0.1', 9000);
      return { au, d };
    };
    const n1 = nameApp('names1');
    const n2 = nameApp('names2');
    const u1 = (await signInAnonymously(n1.au)).user.uid;
    await signInAnonymously(n2.au);
    const nm = 'yugi' + code().toLowerCase();
    check(!(await no(fbSet(ref(n1.d, `names/${nm}`), u1))), 'a duelist claims their name');
    check(await no(fbSet(ref(n2.d, `names/${nm}`), 'someone-else')), 'nobody else can take it');
    check((await get(ref(n2.d, `names/${nm}`))).val() === u1, 'anyone can look a name up');
    goOffline(n1.d);
    goOffline(n2.d);
  }

  // ---------- friends links ----------
  const ca = code();
  const cb = code();
  const ta = new CloudTransport(async () => a);
  const tb = new CloudTransport(async () => b);
  const states: Record<string, string> = {};
  const incomingA: Link[] = [];
  const unavailable: string[] = [];
  ta.start(ca, { onState: (s) => (states.a = s), onIncoming: (l) => incomingA.push(l), onUnavailable: (c) => unavailable.push(c) });
  tb.start(cb, { onState: (s) => (states.b = s), onIncoming: () => {}, onUnavailable: (c) => unavailable.push(c) });
  check(await until(() => states.a === 'ready' && states.b === 'ready'), 'both phones go online under their friend codes');
  const ghost = code();
  const lg = tb.connect(ghost);
  let ghostClosed = false;
  lg.onClose(() => (ghostClosed = true));
  check(await until(() => ghostClosed && unavailable.includes(ghost)), 'calling a code nobody holds says unavailable');
  const lb = tb.connect(ca);
  let bOpen = false;
  const gotB: Wire[] = [];
  lb.onOpen(() => (bOpen = true));
  lb.onMessage((m) => gotB.push(m));
  check(await until(() => bOpen && incomingA.length === 1), 'a link opens and the other phone hears it');
  const la = incomingA[0];
  check(la.peer === cb, 'the incoming link names the caller');
  const gotA: Wire[] = [];
  la.onMessage((m) => gotA.push(m));
  lb.send({ t: 'activity', activity: { kind: 'menu' } });
  lb.send({ t: 'invite', id: 'i1', room: 'ABCD', game: 'speed' });
  la.send({ t: 'invite-reply', id: 'i1', answer: 'yes' });
  check(await until(() => gotA.length === 2 && gotB.length === 1), 'messages go both ways');
  check(gotA[0].t === 'activity' && gotA[1].t === 'invite', 'in the order sent');
  lb.send({ t: 'ping' });
  let aClosed = false;
  la.onClose(() => (aClosed = true));
  tb.stop();
  check(await until(() => aClosed), "the other phone's link ends when a phone goes offline");
  // name already held: another phone with the same code waits ("elsewhere" later)
  const c2 = await phone();
  const t2 = new CloudTransport(async () => c2);
  t2.start(ca, { onState: (s) => (states.c = s), onIncoming: () => {}, onUnavailable: () => {} });
  await wait(1500);
  check(states.c === 'connecting', 'a second phone with the same duelist waits while the first is online');
  ta.stop();
  check(await until(() => states.c === 'ready', 8000), 'and takes over once the first goes offline');
  t2.stop();

  // ---------- dropping off and coming back ----------
  const cd = code();
  const d = await phone();
  const td = new CloudTransport(async () => d);
  td.start(cd, { onState: (s) => (states.d = s), onIncoming: () => {}, onUnavailable: () => {} });
  await until(() => states.d === 'ready');
  d.off();
  check(await until(() => states.d === 'offline'), 'losing the connection shows offline');
  d.on();
  check(await until(() => states.d === 'ready'), 'and comes back by itself');
  td.stop();

  // ---------- Find a Match ----------
  const matches: Match[] = [];
  const mk = (db: Db, name: string, c: string) => {
    const m = new Matchmaker({ net: () => new CloudQueue(async () => db), me: () => ({ name, color: '#123456', code: c }) });
    m.onMatch = (x) => matches.push(x);
    if (process.env.DBG) m.subscribe(() => console.log(name, m.state, Date.now() % 100000));
    return m;
  };
  const game = `t${Date.now() % 100000}` as never;
  const m1 = mk(a, 'Jammy', code());
  const m2 = mk(b, 'Brother', code());
  m1.start(game);
  await wait(800);
  m2.start(game);
  check(await until(() => matches.length === 2, 15000), 'two phones pressing Find a Match are matched');
  if (matches.length === 2) {
    check(matches[0].room === matches[1].room, 'into the same room');
    check(new Set(matches.map((x) => x.role)).size === 2, 'one hosts, one joins');
    check(matches.some((x) => x.opponent.name === 'Jammy') && matches.some((x) => x.opponent.name === 'Brother'), 'each sees the other');
  }
  // a slot left behind is skipped: hold slot 0 with a phone that never answers
  const ghostEp = new Endpoint(c2, `q-${game}x-0`, (l) => void l);
  await ghostEp.claim();
  matches.length = 0;
  const m3 = mk(a, 'A', code());
  const m4 = mk(b, 'B', code());
  m3.start(`${game}x` as never);
  m4.start(`${game}x` as never);
  check(await until(() => matches.length === 2, 45000), 'a lobby slot held by a silent phone is skipped');
  ghostEp.release();

  // ---------- duel rooms ----------
  const room = 'Q' + code().slice(0, 3);
  const host = new FirebaseAdapter(room, true, async () => a);
  const guest = new FirebaseAdapter(room, false, async () => b);
  let hostLog: LoggedEvent[] = [];
  let guestLog: LoggedEvent[] = [];
  host.subscribe((e) => (hostLog = e));
  guest.subscribe((e) => (guestLog = e));
  check(await until(() => host.status === 'connected' && guest.status === 'connected'), 'host and guest are linked through the room');
  host.send({ type: 'JOIN', seat: 0, name: 'Host', deck: [] } as never);
  guest.send({ type: 'JOIN', seat: 1, name: 'Guest', deck: ['Dark Magician'], extra: [] } as never);
  host.send({ type: 'START' } as never);
  check(await until(() => hostLog.length === 3 && guestLog.length === 3), 'moves from both phones reach both logs');
  check(JSON.stringify(hostLog.map((e) => e.seq)) === '[0,1,2]' && JSON.stringify(guestLog) === JSON.stringify(hostLog), 'both phones see the same numbered log');
  check(Array.isArray((guestLog[0] as unknown as { deck: unknown }).deck), 'empty lists survive the trip');
  host.restart!();
  check(await until(() => guestLog.length === 0 && hostLog.length === 0), 'a rematch empties both logs');
  guest.send({ type: 'X', n: 1 } as never);
  check(await until(() => hostLog.length === 1 && guestLog.length === 1 && guestLog[0].seq === 0), 'and the next duel starts from move one');
  // the guest drops off and comes back: nothing lost
  b.off();
  check(await until(() => host.status === 'waiting', 70000), 'the host sees the guest drop off');
  host.send({ type: 'Y' } as never);
  b.on();
  check(await until(() => host.status === 'connected' && guestLog.length === 2), 'the guest comes back and catches up');
  // a room code that doesn't exist
  const lost = new FirebaseAdapter('ZZZ' + code().slice(0, 1), false, async () => b);
  check(await until(() => lost.status === 'error', 16000) && /No room/.test(lost.detail), "joining a code nobody hosts says there's no such room");
  // someone else's room code
  const clash = new FirebaseAdapter(room, true, async () => c2);
  check(await until(() => clash.status === 'error') && /already in use/.test(clash.detail), "can't host under a code someone is using");
  // the guest reloads while the host is away: the room is still there, with the clock running
  guest.close();
  a.off();
  const back = new FirebaseAdapter(room, false, async () => b);
  let backLog: LoggedEvent[] = [];
  back.subscribe((e) => (backLog = e));
  check(await until(() => backLog.length === 2), 'a guest back after a reload gets the moves');
  await wait(14000);
  check(back.status !== 'error' && /to rejoin/.test(back.detail), "and waits on the host's clock instead of \"no room\"");
  // the host took the abandoned win meanwhile: the guest is told
  a.on();
  await a.set(`net/rooms/${room}/left`, a.uid);
  check(await until(() => back.status === 'error') && /took the win/.test(back.detail), 'the phone that walked away hears the other took the win');
  back.close();
  a.on();
  // the host gives up while the guest is away: the guest comes back to the win
  const room2 = 'R' + code().slice(0, 3);
  const h2 = new FirebaseAdapter(room2, true, async () => a);
  const g2 = new FirebaseAdapter(room2, false, async () => b);
  check(await until(() => h2.status === 'connected' && g2.status === 'connected'), 'a second room links');
  h2.send({ type: 'JOIN', seat: 0 } as never);
  b.off();
  await wait(500);
  h2.forfeit();
  h2.close();
  b.on();
  check(await until(() => /left the duel/.test(g2.detail) && g2.abandoned()), 'a host who gives up while the guest is away hands the guest the win');
  g2.close();

  // ---------- healing by itself (no refresh) ----------
  const room3 = 'S' + code().slice(0, 3);
  const h3 = new FirebaseAdapter(room3, true, async () => a);
  const g3 = new FirebaseAdapter(room3, false, async () => b);
  let h3Log: LoggedEvent[] = [];
  let g3Log: LoggedEvent[] = [];
  h3.subscribe((e) => (h3Log = e));
  g3.subscribe((e) => (g3Log = e));
  check(await until(() => h3.status === 'connected' && g3.status === 'connected'), 'a third room links');
  for (let i = 0; i < 3; i++) h3.send({ type: 'M', i } as never);
  check(await until(() => g3Log.length === 3), 'moves arrive');
  // one of the host's writes never reaches the server: the guest is stuck on a hole in the log
  b.off();
  h3.send({ type: 'M', i: 3 } as never);
  h3.send({ type: 'M', i: 4 } as never);
  await wait(600);
  await a.remove(`net/rooms/${room3}/log/0/3`);
  b.on();
  check(await until(() => g3Log.length === 5 && h3Log.length === 5, 25000), 'a move lost on the way is written again and the guest catches up by itself');
  check(JSON.stringify(g3Log) === JSON.stringify(h3Log), 'and both phones agree on every move');
  // the guest's connection only looks alive (a phone back from sleep): its beats get no answer
  const dbB = b as unknown as { set: (p: string, v: unknown) => Promise<void>; kick?: () => void };
  const realSet = dbB.set;
  const realKick = dbB.kick;
  let kicked = 0;
  dbB.set = (p, v) => (p.includes('/beat/') ? new Promise(() => {}) : realSet(p, v));
  dbB.kick = () => {
    kicked++;
    dbB.set = realSet;
    realKick?.();
  };
  check(await until(() => kicked > 0, ACK_MS + BEAT_MS + 3000), 'a connection that stopped answering is opened again by itself');
  dbB.kick = realKick;
  h3.send({ type: 'M', i: 5 } as never);
  check(await until(() => g3Log.length === 6 && g3.status === 'connected', 20000), 'and the duel carries on');
  g3.send({ type: 'G' } as never);
  check(await until(() => h3Log.length === 7 && g3Log.length === 7), 'the guest\'s moves get through again');
  h3.close();
  g3.close();
  // a guest who leaves before the duel starts gives the second seat back
  const room4 = 'T' + code().slice(0, 3);
  const h4 = new FirebaseAdapter(room4, true, async () => a);
  const g4 = new FirebaseAdapter(room4, false, async () => b);
  check(await until(() => h4.status === 'connected' && g4.status === 'connected'), 'a fourth room links');
  g4.close();
  const c4 = await phone();
  const g5 = new FirebaseAdapter(room4, false, async () => c4);
  check(await until(() => h4.status === 'connected' && g5.status === 'connected', 15000), 'and a different duelist can take the seat');
  h4.close();
  g5.close();
  host.close();
  lost.close();
  clash.close();

  console.log(failures ? `\n${failures} FAILED` : '\nall cloud checks pass');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
