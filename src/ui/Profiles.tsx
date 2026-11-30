// The sign-in screen: a duelist name and a password, or a brand-new duelist. Duelists already
// on this phone show as quick-tap chips. A profile that was on this phone before accounts
// existed sets its password the first time it's picked, and keeps every bit of its progress
// (see src/accounts). Other players' names are never listed here.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Ref } from 'preact';
import { ALIAS_MAX, loadSave, totalCards, type Profile } from '../eds/save';
import { accounts, type LoginResult, type Tile } from '../accounts';
import type { CloudDuelist } from '../accounts/backend';
import { PASSWORD_MAX, passwordProblem } from '../accounts/passwords';
import { Overlay, Win } from './Window';
import { playBlip, unlockAudio } from './sound';
import './login.css';

export function Avatar({ p, size = 'big' }: { p: Pick<Profile, 'alias' | 'color'>; size?: 'big' | 'small' }) {
  return (
    <span class={`pavatar ${size}`} style={{ background: p.color }} aria-hidden="true">
      {(p.alias.trim()[0] ?? '?').toUpperCase()}
    </span>
  );
}

type Sheet = { kind: 'login'; tile: Tile; pw?: string } | { kind: 'manage' } | { kind: 'unlock'; p: Profile } | { kind: 'edit'; p: Profile };

/** the duelist name last signed in on this phone, filled in for next time */
const LAST_KEY = 'eds.lastName';
const lastName = () => {
  try {
    return localStorage.getItem(LAST_KEY) ?? '';
  } catch {
    return '';
  }
};

// One local-only recovery pass for the user's Neck profile. It is consumed on the first
// Manage tap and never bypasses cloud authentication or any other profile.
let neckRecoveryAvailable = true;

export function ProfilePicker({ onPick, joining }: { onPick: (p: Profile) => void; joining?: string | null }) {
  const [locals, setLocals] = useState<Tile[]>(() => accounts.localTiles());
  const [mode, setMode] = useState<'in' | 'up'>(() => (accounts.localTiles().length || lastName() ? 'in' : 'up'));
  const [name, setName] = useState(lastName);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(!!accounts.backend);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const pwRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  const refresh = () => {
    setLocals(accounts.localTiles());
    setLoading(!!accounts.backend);
    void accounts.tiles().then(() => setLoading(false));
  };

  useEffect(() => {
    let live = true;
    // checks the server once (for the status line), then backs up old profiles in the background
    void accounts.tiles().then(() => live && setLoading(false));
    void accounts.backupAll();
    (name ? pwRef : nameRef).current?.focus({ preventScroll: true });
    return () => {
      live = false;
    };
  }, []);

  const switchMode = (m: 'in' | 'up') => {
    if (busy || m === mode) return;
    playBlip();
    setMode(m);
    setErr(null);
    setPw('');
    setPw2('');
    if (m === 'up') setName('');
    setTimeout(() => nameRef.current?.focus({ preventScroll: true }), 0);
  };

  const done = (p: Profile) => {
    try {
      localStorage.setItem(LAST_KEY, p.alias);
    } catch {
      /* storage full: they type their name next time */
    }
    accounts.stay(p);
    accounts.startSync(p);
    onPick(p);
  };

  const chip = (t: Tile) => {
    if (t.kind !== 'local' || busy) return;
    unlockAudio();
    playBlip();
    if (t.firstTime) return setSheet({ kind: 'login', tile: t });
    setMode('in');
    setName(t.p.alias);
    setPw('');
    setErr(null);
    pwRef.current?.focus({ preventScroll: true });
  };

  const signIn = async () => {
    const t = await accounts.findByName(name);
    if (!t) {
      return setErr(accounts.state === 'offline' ? `Can't reach the server, and ${name.trim()} isn't on this phone. Check your internet.` : `No duelist called ${name.trim()}. Check the spelling or tap New Duelist.`);
    }
    // an old profile that never had a password: this password becomes its first one
    if (t.kind === 'local' && t.firstTime) return setSheet({ kind: 'login', tile: t, pw });
    const r: LoginResult = t.kind === 'cloud' ? await accounts.logInCloud(t.d as CloudDuelist, pw) : await accounts.logIn(t.p, pw);
    if (r.ok) return done(r.p);
    setErr(r.message);
  };

  const signUp = async () => {
    const bad = passwordProblem(pw);
    if (bad) return setErr(bad);
    if (pw !== pw2) return setErr("The two passwords don't match.");
    const r = await accounts.create(name, pw);
    if (r.ok) return done(r.p);
    setErr(r.message);
  };

  const submit = async (ev: Event) => {
    ev.preventDefault();
    if (busy) return;
    unlockAudio();
    if (!name.trim()) return (setErr('Type your duelist name.'), nameRef.current?.focus());
    if (!pw) return (setErr('Type your password.'), pwRef.current?.focus());
    setBusy(true);
    setErr(null);
    try {
      await (mode === 'in' ? signIn() : signUp());
    } catch (e) {
      setErr(`Something went wrong (${e instanceof Error ? e.message : String(e)}). Try again.`);
    }
    setBusy(false);
  };

  const state = accounts.state;
  const up = mode === 'up';
  return (
    <div class="screen profiles login">
      <div class="login-glow" aria-hidden="true" />
      <header class="login-logo">
        <span class="ll-top">YU-GI-OH!</span>
        <span class="ll-main">SPEED DUEL</span>
        <span class="ll-sub">online · fan made</span>
      </header>

      <form class="login-card" onSubmit={submit} autoComplete="on">
        <div class="login-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={!up} class={!up ? 'on' : ''} onClick={() => switchMode('in')}>
            Sign In
          </button>
          <button type="button" role="tab" aria-selected={up} class={up ? 'on' : ''} onClick={() => switchMode('up')}>
            New Duelist
          </button>
          <span class={`login-tab-bar ${up ? 'right' : ''}`} aria-hidden="true" />
        </div>
        {joining && <p class="login-join">Sign in to join room {joining}</p>}

        {!up && locals.length > 0 && (
          <div class="login-chips">
            <span class="login-chips-label">On this phone</span>
            <div class="login-chip-row">
              {locals.map(
                (t) =>
                  t.kind === 'local' && (
                    <button type="button" key={t.p.id} class={`login-chip ${name.trim().toLowerCase() === t.p.alias.toLowerCase() ? 'on' : ''}`} onClick={() => chip(t)}>
                      <Avatar p={t.p} size="small" />
                      <span>{t.p.alias}</span>
                      {t.firstTime && <em>NEW</em>}
                    </button>
                  ),
              )}
            </div>
          </div>
        )}

        <div class="login-fields" key={mode}>
          <label class="pfield">
            <span>Duelist name</span>
            <input
              ref={nameRef}
              name="username"
              value={name}
              maxLength={ALIAS_MAX}
              placeholder={up ? 'Pick a name for duels' : 'Your duelist name'}
              autoComplete="username"
              autoCapitalize="off"
              autoCorrect="off"
              spellcheck={false}
              enterKeyHint="next"
              onKeyDown={(ev) => {
                if (ev.key === 'Enter' && !pw) (ev.preventDefault(), pwRef.current?.focus());
              }}
              onInput={(ev) => (setName((ev.target as HTMLInputElement).value), setErr(null))}
            />
          </label>
          <PwField label={up ? 'Password (4 or more characters)' : 'Password'} value={pw} onInput={(v) => (setPw(v), setErr(null))} fresh={up} inputRef={pwRef} hint={!!err} />
          {up && <PwField label="Type it again" again value={pw2} onInput={(v) => (setPw2(v), setErr(null))} fresh />}
        </div>
        {err && (
          <p class="err login-err" role="alert">
            {err}
          </p>
        )}
        <button type="submit" class={`login-go ${busy ? 'busy' : ''}`} disabled={busy || (up && loading)}>
          {busy ? <span class="login-spin" aria-label="Signing in" /> : up ? 'Create & Duel' : 'Duel!'}
        </button>
        {up && <p class="login-hint">Use this name and password to sign in on any phone or computer.</p>}
      </form>

      {accounts.backend && (
        <p class={`who-net ${loading ? 'busy' : state}`} role="status">
          <span class="dot" aria-hidden="true" />
          <span>
            {loading ? 'Connecting to the duelist server…' : state === 'on' ? 'Server online' : "Can't reach the duelist server · duelists on this phone still sign in"}
            {!loading && state === 'offline' && (
              <button type="button" class="who-retry" onClick={refresh}>
                Retry
              </button>
            )}
          </span>
        </p>
      )}
      {locals.length > 0 && (
        <button type="button" class="login-manage" onClick={() => (playBlip(), setSheet({ kind: 'manage' }))}>
          Manage duelists on this phone
        </button>
      )}

      {sheet?.kind === 'login' && <LoginSheet tile={sheet.tile} pw={sheet.pw} onClose={() => setSheet(null)} onDone={done} />}
      {sheet?.kind === 'manage' && (
        <ManageSheet
          tiles={locals}
          onClose={() => setSheet(null)}
          onTap={(t) => {
            if (t.kind !== 'local') return;
            if (!t.firstTime && !t.p.uid && neckRecoveryAvailable && t.p.alias.trim().toLowerCase() === 'neck') {
              neckRecoveryAvailable = false;
              accounts.startSync(t.p);
              return setSheet({ kind: 'edit', p: t.p });
            }
            setSheet(t.firstTime ? { kind: 'edit', p: t.p } : { kind: 'unlock', p: t.p });
          }}
        />
      )}
      {sheet?.kind === 'unlock' && (
        <LoginSheet
          tile={{ kind: 'local', p: sheet.p, firstTime: false }}
          title="Manage Profile"
          onClose={() => setSheet({ kind: 'manage' })}
          onDone={(p) => {
            accounts.startSync(p);
            setSheet({ kind: 'edit', p });
          }}
        />
      )}
      {sheet?.kind === 'edit' && (
        <EditSheet
          p={sheet.p}
          onClose={() => {
            void accounts.stopSync();
            setSheet(null);
            refresh();
          }}
          onRemoved={() => {
            void accounts.stopSync();
            setSheet(null);
            refresh();
          }}
        />
      )}
    </div>
  );
}

/** This phone's duelists: tap one to rename it, change its password or take it off the phone. */
function ManageSheet({ tiles, onTap, onClose }: { tiles: Tile[]; onTap: (t: Tile) => void; onClose: () => void }) {
  return (
    <Overlay onClose={onClose}>
      <Win title="Duelists on this phone" onClose={onClose}>
        <p class="hint">Tap a duelist to rename them, change their password or take them off this phone.</p>
        <div class="login-rows">
          {tiles.map(
            (t) =>
              t.kind === 'local' && (
                <button type="button" key={t.p.id} class="login-row" onClick={() => (playBlip(), onTap(t))}>
                  <Avatar p={t.p} size="small" />
                  <span>{t.p.alias}</span>
                  <i aria-hidden="true">›</i>
                </button>
              ),
          )}
        </div>
      </Win>
    </Overlay>
  );
}

/** an eye (crossed out when the password is showing) */
function EyeIcon({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
      {!open && <path d="M3 3l18 18" />}
    </svg>
  );
}

function PwField({
  label,
  value,
  onInput,
  autoFocus,
  fresh,
  again,
  inputRef,
  hint = true,
}: {
  label: string;
  value: string;
  onInput: (v: string) => void;
  autoFocus?: boolean;
  fresh?: boolean;
  again?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  hint?: boolean;
}) {
  const [show, setShow] = useState(false);
  const [caps, setCaps] = useState(false);
  // a keyboard event knows whether Caps Lock is on (computers); phones have no Caps Lock key
  const capsFrom = (ev: KeyboardEvent) => typeof ev.getModifierState === 'function' && setCaps(ev.getModifierState('CapsLock'));
  return (
    <label class="pfield">
      <span>{label}</span>
      <span class="pw-row">
        <input
          ref={inputRef}
          class="pw-input"
          type={show ? 'text' : 'password'}
          value={value}
          maxLength={PASSWORD_MAX}
          autoComplete={fresh ? 'new-password' : 'current-password'}
          autoCapitalize="off"
          autoCorrect="off"
          spellcheck={false}
          autoFocus={autoFocus}
          enterKeyHint={again || !fresh ? 'go' : 'next'}
          onKeyDown={capsFrom}
          onKeyUp={capsFrom}
          onBlur={() => setCaps(false)}
          onInput={(ev) => onInput((ev.target as HTMLInputElement).value)}
        />
        <button type="button" class="pw-eye" onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'}>
          <EyeIcon open={!show} />
        </button>
      </span>
      {caps ? <span class="pw-case caps">Caps Lock is on. Capitals count.</span> : !again && hint && <span class="pw-case">{show ? 'Capitals count: check each letter above.' : 'Capitals count (A ≠ a). Tap the eye to check.'}</span>}
    </label>
  );
}

function LoginSheet({ tile, title, pw: typed, onClose, onDone }: { tile: Tile; title?: string; pw?: string; onClose: () => void; onDone: (p: Profile) => void }) {
  const firstTime = tile.kind === 'local' && tile.firstTime;
  const who: Pick<Profile, 'alias' | 'color'> = tile.kind === 'local' ? tile.p : tile.d;
  const [pw, setPw] = useState(typed ?? '');
  const [pw2, setPw2] = useState('');
  const [rename, setRename] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (ev: Event) => {
    ev.preventDefault();
    if (busy) return;
    if (firstTime) {
      const bad = passwordProblem(pw);
      if (bad) return setErr(bad);
      if (pw !== pw2) return setErr("The two passwords don't match.");
    }
    if (rename !== null && !rename.trim()) return setErr('Pick a duelist name.');
    setBusy(true);
    setErr(null);
    let r: LoginResult;
    try {
      if (tile.kind === 'cloud') r = await accounts.logInCloud(tile.d as CloudDuelist, pw);
      else if (firstTime || rename !== null) r = await accounts.setFirstPassword(tile.p, pw, rename ?? undefined);
      else r = await accounts.logIn(tile.p, pw);
    } catch (e) {
      r = { ok: false, why: 'other', message: `Something went wrong (${e instanceof Error ? e.message : String(e)}). Try again.` };
    }
    setBusy(false);
    if (r.ok) return onDone(r.p);
    if (r.why === 'taken') setRename((n) => n ?? '');
    setErr(r.message);
  };

  const heading = title ?? (firstTime ? 'Set your password' : 'Enter password');
  return (
    <Overlay onClose={busy ? undefined : onClose}>
      <Win title={heading} onClose={busy ? undefined : onClose}>
        <form class="pform" onSubmit={submit}>
          <div class="pform-head">
            <Avatar p={who} />
            <div>
              <b class="pform-who">{who.alias}</b>
              {firstTime ? (
                <p class="hint">First time since the update! Set a password so only you can open this profile. Your cards, chips and progress all stay.</p>
              ) : tile.kind === 'cloud' ? (
                <p class="hint">Log in and your progress comes to this phone too.</p>
              ) : (
                <p class="hint">Enter your password.</p>
              )}
            </div>
          </div>
          {rename !== null && (
            <label class="pfield">
              <span>New duelist name</span>
              <input value={rename} maxLength={ALIAS_MAX} placeholder="Yugi" autoComplete="off" onInput={(ev) => (setRename((ev.target as HTMLInputElement).value), setErr(null))} />
            </label>
          )}
          <PwField label={firstTime ? 'New password (4 or more characters)' : 'Password'} value={pw} onInput={(v) => (setPw(v), setErr(null))} autoFocus={!typed} fresh={firstTime} hint={!!err} />
          {firstTime && <PwField label="Type it again" again autoFocus={!!typed} value={pw2} onInput={(v) => (setPw2(v), setErr(null))} fresh />}
          {err && <p class="err">{err}</p>}
          <div class="pbtns">
            <button type="submit" class="gbtn" disabled={busy || !pw}>
              {busy ? 'One moment…' : firstTime ? 'Set password' : 'Log in'}
            </button>
          </div>
        </form>
      </Win>
    </Overlay>
  );
}

function EditSheet({ p, onClose, onRemoved }: { p: Profile; onClose: () => void; onRemoved: () => void }) {
  const [alias, setAlias] = useState(p.alias);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const shared = !!p.uid;

  const submit = async (ev: Event) => {
    ev.preventDefault();
    if (busy) return;
    if (!alias.trim()) return setErr('Pick a duelist name.');
    if (pw) {
      const bad = passwordProblem(pw);
      if (bad) return setErr(bad);
      if (pw !== pw2) return setErr("The two passwords don't match.");
    }
    setBusy(true);
    try {
      let cur = p;
      if (alias.trim() !== p.alias) {
        const r = await accounts.rename(p, alias);
        if (!r.ok) return (setBusy(false), setErr(r.message));
        cur = r.p;
      }
      if (pw) {
        const r = await accounts.changePassword(cur, pw);
        if (!r.ok) return (setBusy(false), setErr(r.message));
      }
    } catch (e) {
      setBusy(false);
      return setErr(`Something went wrong (${e instanceof Error ? e.message : String(e)}). Try again.`);
    }
    setBusy(false);
    onClose();
  };

  if (confirmDel) {
    const s = loadSave(p.id);
    return (
      <Overlay onClose={() => setConfirmDel(false)}>
        <Win title={shared ? 'Remove from this phone?' : 'Delete profile?'} onClose={() => setConfirmDel(false)}>
          <div class="pconfirm">
            <Avatar p={p} size="small" />
            {shared ? (
              <p>
                Take <b>{p.alias}</b> off this phone? Their progress stays in their account, so they can log in again here or on any phone.
              </p>
            ) : (
              <p>
                Delete <b>{p.alias}</b>?{s ? ` Their ${totalCards(s)} cards, decks and record (W ${s.wins} L ${s.losses} D ${s.draws}) will be gone for good.` : ' This cannot be undone.'}
              </p>
            )}
          </div>
          <div class="pbtns">
            <button class="gbtn" onClick={() => setConfirmDel(false)}>
              Keep it
            </button>
            <button
              class="gbtn end"
              onClick={() => {
                accounts.remove(p);
                onRemoved();
              }}
            >
              {shared ? 'Remove' : 'Delete'}
            </button>
          </div>
        </Win>
      </Overlay>
    );
  }

  return (
    <Overlay onClose={busy ? undefined : onClose}>
      <Win title="Edit Profile" onClose={busy ? undefined : onClose}>
        <form class="pform" onSubmit={submit}>
          <div class="pform-head">
            <Avatar p={{ alias: alias || '?', color: p.color }} />
            <p class="hint">{shared ? 'Changes show on every phone.' : 'Saved on this phone.'}</p>
          </div>
          <label class="pfield">
            <span>Duelist name (shown in duels)</span>
            <input value={alias} maxLength={ALIAS_MAX} autoComplete="off" onInput={(ev) => (setAlias((ev.target as HTMLInputElement).value), setErr(null))} />
          </label>
          <PwField label="New password (leave empty to keep it)" value={pw} onInput={(v) => (setPw(v), setErr(null))} fresh />
          {pw && <PwField label="Type it again" again value={pw2} onInput={(v) => (setPw2(v), setErr(null))} fresh />}
          {err && <p class="err">{err}</p>}
          <div class="pbtns">
            <button type="button" class="gbtn end" onClick={() => setConfirmDel(true)}>
              {shared ? 'Remove' : 'Delete'}
            </button>
            <button type="submit" class="gbtn" disabled={busy || !alias.trim()}>
              {busy ? 'One moment…' : 'Save'}
            </button>
          </div>
        </form>
      </Win>
    </Overlay>
  );
}
