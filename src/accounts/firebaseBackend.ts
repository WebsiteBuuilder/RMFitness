// Shared accounts in Firebase (Google's free plan): Authentication signs duelists in,
// the Realtime Database keeps their progress. Layout (rules in database.rules.json):
//   duelists/<uid>   name, color, sign-in id: anyone can read the list, only its owner writes
//   saves/<uid>      the profile's progress: only its owner reads or writes
//   backups/<phone>/<profile id>  copies of profiles not moved yet: only that phone writes
// Loaded only when a config exists, so the game stays light without it.
import type { FirebaseApp, FirebaseOptions } from 'firebase/app';
import type { Auth } from 'firebase/auth';
import type { Database } from 'firebase/database';
import { CloudFail, type BackupEntry, type CloudBackend, type CloudDuelist, type CloudSave, type DuelistMeta } from './backend';
import { RELAY_LOGIN, phoneApp, phoneUid } from '../sync/cloud';

/** what the sign-in screen needs of each duelist in the list */
const LIST_FIELDS = ['alias', 'login', 'name', 'color', 'created'] as const;

function fail(e: unknown): CloudFail {
  const code = (e as { code?: string })?.code ?? '';
  if (code === 'auth/email-already-in-use') return new CloudFail('taken');
  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found' || code === 'auth/invalid-login-credentials') return new CloudFail('wrong');
  if (code === 'auth/too-many-requests') return new CloudFail('busy');
  if (code === 'auth/network-request-failed' || code === 'unavailable') return new CloudFail('offline');
  return new CloudFail('other', e instanceof Error ? e.message : String(e));
}

export class FirebaseBackend implements CloudBackend {
  private ready: Promise<{ app: FirebaseApp; auth: Auth; db: Database }> | null = null;
  private backupReady: Promise<{ db: Database; uid: string }> | null = null;
  private user: string | null = null;

  constructor(private config: FirebaseOptions) {}

  private init() {
    this.ready ??= (async () => {
      const { initializeApp, getApps } = await import('firebase/app');
      const { getAuth, onAuthStateChanged } = await import('firebase/auth');
      const { getDatabase } = await import('firebase/database');
      const old = getApps().find((a) => a.name === '[DEFAULT]');
      const app = old ?? initializeApp(this.config);
      const auth = getAuth(app);
      const db = getDatabase(app);
      // `?emu=host`: the Firebase emulators instead of the real service (tests)
      const emu = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('emu') : null;
      if (emu && !old) {
        const { connectAuthEmulator } = await import('firebase/auth');
        const { connectDatabaseEmulator } = await import('firebase/database');
        connectAuthEmulator(auth, `http://${emu}:9099`, { disableWarnings: true });
        connectDatabaseEmulator(db, emu, 9000);
      }
      onAuthStateChanged(auth, (u) => (this.user = u?.uid ?? null));
      await auth.authStateReady();
      this.user = auth.currentUser?.uid ?? null;
      return { app, auth, db };
    })();
    return this.ready;
  }

  async list(): Promise<CloudDuelist[]> {
    const { db } = await this.init();
    const { ref, get } = await import('firebase/database');
    try {
      const emu = typeof location !== 'undefined' && new URLSearchParams(location.search).has('emu');
      let v: Record<string, Partial<Omit<CloudDuelist, 'uid'>>>;
      if (emu || !this.config.databaseURL) {
        v = (await get(ref(db, 'duelists'))).val() ?? {};
      } else {
        // Only each duelist's few name fields: the list also holds the shared online account's
        // entry with every room and chat under it, which a sign-in must never download.
        const res = await fetch(`${this.config.databaseURL}/duelists.json?shallow=true`);
        if (!res.ok) throw Object.assign(new Error(`duelist list ${res.status}`), { code: 'unavailable' });
        const uids = Object.keys(((await res.json()) as Record<string, unknown> | null) ?? {});
        const rows = await Promise.all(
          uids.map(async (uid) => {
            const vals = await Promise.all(LIST_FIELDS.map((f) => get(ref(db, `duelists/${uid}/${f}`)).then((s) => s.val())));
            return [uid, Object.fromEntries(LIST_FIELDS.map((f, i) => [f, vals[i]]))] as const;
          }),
        );
        v = Object.fromEntries(rows);
      }
      return Object.entries(v)
        .filter(([, d]) => d && typeof d.login === 'string' && typeof d.alias === 'string' && d.login !== RELAY_LOGIN)
        .map(([uid, d]) => ({ uid, alias: d.alias!, name: d.name ?? d.alias!, color: d.color ?? '#2f7fe0', login: d.login!, created: d.created ?? 0 }));
    } catch (e) {
      if (e instanceof TypeError) throw new CloudFail('offline'); // fetch with no connection
      throw fail(e);
    }
  }

  async create(login: string, password: string, meta: DuelistMeta): Promise<string> {
    const { auth, db } = await this.init();
    const { createUserWithEmailAndPassword } = await import('firebase/auth');
    const { ref, set } = await import('firebase/database');
    try {
      const cred = await createUserWithEmailAndPassword(auth, login, password);
      this.user = cred.user.uid;
      // The account exists now; if listing it fails, the next login lists it (see migrate).
      await set(ref(db, `duelists/${cred.user.uid}`), { ...meta, login }).catch(() => {});
      return cred.user.uid;
    } catch (e) {
      throw fail(e);
    }
  }

  async restore(): Promise<string | null> {
    await this.init();
    return this.user;
  }

  async signIn(login: string, password: string): Promise<string> {
    const { auth } = await this.init();
    const { signInWithEmailAndPassword } = await import('firebase/auth');
    try {
      const cred = await signInWithEmailAndPassword(auth, login, password);
      this.user = cred.user.uid;
      return cred.user.uid;
    } catch (e) {
      throw fail(e);
    }
  }

  current(): string | null {
    return this.user;
  }

  async signOut() {
    const { auth } = await this.init();
    const { signOut } = await import('firebase/auth');
    await signOut(auth);
    this.user = null;
  }

  async getSave(uid: string): Promise<CloudSave | null> {
    const { db } = await this.init();
    const { ref, get } = await import('firebase/database');
    try {
      const snap = await get(ref(db, `saves/${uid}`));
      const v = snap.val() as CloudSave | null;
      return v && typeof v.at === 'number' ? { at: v.at, bundle: v.bundle ?? {}, by: v.by } : null;
    } catch (e) {
      throw fail(e);
    }
  }

  async putSave(uid: string, s: CloudSave) {
    const { db } = await this.init();
    const { ref, set } = await import('firebase/database');
    try {
      await set(ref(db, `saves/${uid}`), s);
    } catch (e) {
      throw fail(e);
    }
  }

  async putMeta(uid: string, meta: Partial<DuelistMeta & { login: string }>) {
    const { db } = await this.init();
    const { ref, update } = await import('firebase/database');
    try {
      await update(ref(db, `duelists/${uid}`), meta);
    } catch (e) {
      throw fail(e);
    }
  }

  async changePassword(password: string) {
    const { auth } = await this.init();
    const { updatePassword } = await import('firebase/auth');
    if (!auth.currentUser) throw new CloudFail('other', 'Not logged in');
    try {
      await updatePassword(auth.currentUser, password);
    } catch (e) {
      throw fail(e);
    }
  }

  /** Backups sign in as this phone (an anonymous account in a second app), apart from the duelist. */
  private backupInit() {
    this.backupReady ??= (async () => {
      const { db } = await phoneApp();
      return { db, uid: await phoneUid() };
    })().catch((e) => {
      this.backupReady = null;
      throw fail(e);
    });
    return this.backupReady;
  }

  async backup(profileId: string, entry: BackupEntry) {
    const { db, uid } = await this.backupInit();
    const { ref, set } = await import('firebase/database');
    try {
      await set(ref(db, `backups/${uid}/${profileId}`), entry);
    } catch (e) {
      throw fail(e);
    }
  }
}
