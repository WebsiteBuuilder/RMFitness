// The Speed Duel home screen, laid out like Master Duel: a slim top bar, one calm page per tab
// (Duel, Solo, Deck, Shop, Duelist) and a tab bar along the bottom. Every screen the old
// one-long-list menu reached is still one or two taps away; Speed.tsx owns those screens.
import { MateArt } from '../mates/MateArt';
import { chosenMate, hasMate, mateDef, MATES } from '../mates/roster';
import '../mates/mates.css';
import { aceOf, bondTitle, nextBond } from '../ace/ace';
import '../ace/ace.css';
import { chosenSleeve, hasSleeve, sleeveDef, SLEEVES } from '../sleeves/sleeves';
import '../sleeves/sleeves.css';
import { chosenJingle, hasJingle, jingleDef, JINGLES } from '../jingles/jingles';
import { THEME_PREFS, useMusicThemePref } from './music';
import { chosenPlaymat, hasPlaymat, playmatDef, PLAYMATS } from '../playmats/playmats';
import { matUrl } from '../playmats/art';
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { card, imageUrl } from '../eds/db';
import { LESSONS, lessonsDone, nextLesson } from '../eds/tutorial';
import { CONTROL_NAMES, type ControlStyle, type Profile } from '../eds/save';
import type { SpeedDeck, SpeedSave } from '../eds/speedSave';
import type { SealedCard } from '../art/shadow';
import { CardImg } from './CardImg';
import { Avatar } from './Profiles';
import { Menu, Overlay, Win } from './Window';
import { DeckMenu } from './DeckPick';
import { fullscreenItem, installedApp, toggleFullscreen, useFullscreen } from './fullscreen';
import { playBlip, setMusicEnabled, setSoundEnabled, useMusicEnabled, useSoundEnabled } from './sound';
import { ChipBar } from '../collection/Shop';
import { chipsOf, packsOf, type Rival } from '../collection/economy';
import { stampsToClaim } from '../collection/stamps';
import { online } from '../online/controller';
import { chatBadge } from '../online/GlobalChatUi';
import { loadSolo } from '../eds/speedCampaign/save';
import { TOP, ladderClock, pharaohLevel, rankName, rankedProgress, seasonOf, stepName } from '../eds/speedCampaign/ranked';
import { todayString } from '../eds/speedCampaign/labyrinth';
import { RankEmblem, rankedNote } from './RankBadge';
import { DuelistRoom, type RoomPass } from './room/DuelistRoom';
import { homeLook, onHomeLook, roomSupported, setHomeLook } from './room/roomData';
import './speedhome.css';
import { passSeasonName, shownTrack, TIER_XP, TIERS, tierAt, tierProgress, toClaim, worn } from '../pass/pass';
import { Framed, NameBadge } from '../pass/ui';
import '../pass/pass.css';

export type HomeTab = 'duel' | 'solo' | 'deck' | 'shop' | 'me';

/** The screens a home tile opens (the hub's sub-screens, plus the modes App runs). */
export type HomeGo = 'decks' | 'cpu' | 'record' | 'replays' | 'rankings' | 'link' | 'shadow' | 'art' | 'levels' | 'shop' | 'requests' | 'stamps' | 'mates' | 'ace' | 'sleeves' | 'music' | 'playmats' | 'pass';

/** The tab the player was on, kept across duels so they come back where they left. */
let lastTab: HomeTab = 'duel';
export function rememberedTab(): HomeTab {
  return lastTab;
}

/** The deck's strongest monster: its picture fronts the deck on the home screen. */
export function deckAce(deck: SpeedDeck | null | undefined): string | null {
  if (!deck) return null;
  let best: string | null = null;
  let atk = -1;
  for (const n of [...deck.main, ...deck.extra]) {
    const a = card(n)?.atk;
    if (a !== undefined && a > atk) (best = n), (atk = a);
  }
  return best ?? deck.main[0] ?? null;
}

const TABS: { id: HomeTab; label: string; icon: ComponentChildren }[] = [
  {
    id: 'duel',
    label: 'Duel',
    icon: (
      <svg viewBox="0 0 24 24">
        <path d="M4 3l7.5 7.5M3.5 3H7v.5M20 3l-7.5 7.5M20.5 3H17v.5M6.5 14.5l-3 3 3 3 3-3M17.5 14.5l3 3-3 3-3-3M8 13l8-8M16 13L8 5" />
      </svg>
    ),
  },
  {
    id: 'solo',
    label: 'Solo',
    icon: (
      <svg viewBox="0 0 24 24">
        <path d="M12 6c-2-1.5-5-2-8-1.5v14c3-.5 6 0 8 1.5 2-1.5 5-2 8-1.5v-14c-3-.5-6 0-8 1.5zM12 6v14" />
      </svg>
    ),
  },
  {
    id: 'deck',
    label: 'Deck',
    icon: (
      <svg viewBox="0 0 24 24">
        <rect x="8" y="3" width="11" height="15" rx="1.5" />
        <path d="M5.5 6.5V20a1 1 0 001 1H16" />
      </svg>
    ),
  },
  {
    id: 'shop',
    label: 'Shop',
    icon: (
      <svg viewBox="0 0 24 24">
        <path d="M5 8h14l-1 12H6L5 8zM9 8V6a3 3 0 016 0v2" />
      </svg>
    ),
  },
  {
    id: 'me',
    label: 'Duelist',
    icon: (
      <svg viewBox="0 0 24 24">
        <circle cx="12" cy="8" r="4" />
        <path d="M4 21c1-4.5 4-6.5 8-6.5s7 2 8 6.5" />
      </svg>
    ),
  },
];

/** A big picture button: card art behind a title, like Master Duel's mode banners. */
function Tile({ art, title, sub, badge, hot, size = 'big', fy, icon, onPick }: { art: string; title: string; sub?: string; badge?: string | number | null; hot?: boolean; size?: 'hero' | 'big' | 'half'; fy?: number; icon?: ComponentChildren; onPick: () => void }) {
  const url = imageUrl(art);
  return (
    <button class={`sdh-tile ${size} ${hot ? 'hot' : ''}`} onClick={() => (playBlip(), onPick())}>
      <span class="sdh-tile-art" style={url ? { backgroundImage: `url("${url}")`, backgroundPositionY: `${fy ?? 36}%` } : undefined} />
      {icon && <span class="sdh-tile-ic">{icon}</span>}
      <span class="sdh-tile-txt">
        <b>{title}</b>
        {sub && <small>{sub}</small>}
      </span>
      {badge !== undefined && badge !== null && badge !== 0 && badge !== '' && <i class="sdh-badge">{badge}</i>}
      <span class="sdh-tile-go">›</span>
    </button>
  );
}

/** Global chat in the top bar (stands in for the floating Chat button on this screen), with what's new. */
function ChatTop() {
  const [, bump] = useState(0);
  useEffect(() => online.subscribe(() => bump((n) => n + 1)), []);
  const b = chatBadge();
  return (
    <button class={`sdh-gear sdh-chat ${b.dm ? 'dm' : ''}`} onClick={() => (playBlip(), online.openChat(b.dm ? { tab: 'dms' } : { tab: 'all' }))} aria-label={b.n ? `Chat, ${b.n} new` : 'Chat with anyone online'}>
      <svg viewBox="0 0 24 24">
        <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.2 3.6c-.5.4-1.3.1-1.3-.6V16A2.5 2.5 0 0 1 4 13.5z" />
      </svg>
      {b.n > 0 && <i class="sdh-badge">{b.n > 9 ? '9+' : b.n}</i>}
    </button>
  );
}

/** Friends, with how many are online: stands in for the floating Friends button on this screen. */
function FriendsRow() {
  const [, bump] = useState(0);
  useEffect(() => online.subscribe(() => bump((n) => n + 1)), []);
  const pr = online.presence;
  const count = pr?.onlineCount() ?? 0;
  const requests = pr?.data.friends.filter((f) => f.status === 'request').length ?? 0;
  return (
    <button class={`sdh-friends ${count > 0 ? 'live' : ''}`} onClick={() => (playBlip(), online.openPanel())}>
      <span class="sdh-friends-ic">👥</span>
      <b>Friends</b>
      <span>{count > 0 ? `${count} online now` : "see who's online and invite them"}</span>
      {requests > 0 && <i class="sdh-badge inline">{requests}</i>}
      <span class="sdh-row-go">›</span>
    </button>
  );
}

/** Find a Match: the big button that queues for a duel against whoever else is searching. */
function MatchTile() {
  const [, bump] = useState(0);
  useEffect(() => online.subscribe(() => bump((n) => n + 1)), []);
  const mm = online.mm;
  // the search clock ticks while it's up
  useEffect(() => {
    if (!mm.searching) return;
    const t = setInterval(() => bump((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [mm.searching]);
  if (mm.searching) {
    const s = Math.max(0, Math.floor((Date.now() - mm.since) / 1000));
    return (
      <Tile
        size="hero"
        art="Black Luster Soldier"
        fy={26}
        hot
        title="Searching…"
        sub={mm.state === 'offline' ? "Can't reach the online service, retrying · tap to cancel" : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} · tap to cancel`}
        onPick={() => online.cancelMatch()}
      />
    );
  }
  return (
    <Tile
      size="hero"
      art="Black Luster Soldier"
      fy={26}
      title="Find a Match"
      sub="Duel whoever else is searching right now"
      onPick={() => {
        const err = online.findMatch('speed');
        if (err) online.say(err);
      }}
    />
  );
}

/** Ranked Duel: your rank's emblem, stars and days left; glows while today's bonus star waits. */
function RankedTile({ profileId, onPick }: { profileId: string; onPick: () => void }) {
  const rp = rankedProgress(loadSolo(profileId));
  // a new month: the old rank is about to roll over, so show a fresh start
  const now = ladderClock(rp);
  const fresh = rp.season < seasonOf(now);
  const bonus = rp.bonusDay !== todayString(now);
  return <Tile art="Gaia The Fierce Knight" fy={30} title="Ranked Duel" sub={fresh ? 'A new season has started!' : rankedNote(rp)} icon={<RankEmblem step={fresh ? 0 : rp.step} size="m" asc={fresh ? 0 : (rp.asc ?? 0)} level={!fresh && rp.step === TOP ? pharaohLevel(rp.kp) : 0} />} badge={fresh ? 'NEW' : bonus ? '★' : null} hot={fresh || bonus} onPick={onPick} />;
}

/** The Duelist page's Ranked line: this season's rank and the best past season. */
function RankedRow({ profileId, onPick }: { profileId: string; onPick: () => void }) {
  const rp = rankedProgress(loadSolo(profileId));
  const best = rp.history.reduce((a, h) => Math.max(a, h.peak), -1);
  return <Row label="Ranked" note={`${rankName(rp)}${rp.asc ? ` ${"★".repeat(Math.min(3, rp.asc))}` : ""} this season${best >= 0 ? ` · best ever ${stepName(Math.max(best, rp.peak))}` : ''}`} onPick={onPick} />;
}

/** Your Ranked tier's shield beside your name, once you've played Ranked this season: something to show off. */
function TopRank({ profileId }: { profileId: string }) {
  const rp = rankedProgress(loadSolo(profileId));
  if (rp.season !== seasonOf(ladderClock(rp)) || rp.w + rp.l === 0) return null;
  return (
    <span class="sdh-toprank">
      <RankEmblem step={rp.step} size="s" asc={rp.asc ?? 0} level={rp.step === TOP ? pharaohLevel(rp.kp) : 0} />
    </span>
  );
}

/** Duel School: the beginner lessons, and how far you've got. */
function SchoolTile({ save, onPick }: { save: SpeedSave; onPick: () => void }) {
  const done = lessonsDone(save).length;
  const all = LESSONS.length;
  const sub = done === 0 ? 'Never played? Learn everything step by step, with prizes' : done < all ? `${done}/${all} lessons done · next: ${nextLesson(save)?.title}` : 'All lessons done · play any again';
  return <Tile art="Dark Magician" fy={26} title="Duel School" sub={sub} badge={done < all ? `${done}/${all}` : null} hot={done === 0} onPick={onPick} />;
}

/** The Duel Pass on its own tile: the season, your tier and how far to the next. */
function PassTile({ save, ready, onPick }: { save: SpeedSave; ready: number; onPick: () => void }) {
  const t = shownTrack(save);
  const tier = tierAt(t.xp);
  const [have] = tierProgress(t.xp);
  return (
    <button class={`dp-tile ${ready ? 'hot' : ''} ${t.prem ? 'prem' : ''}`} onClick={() => (playBlip(), onPick())}>
      <i class="dp-tile-rays" aria-hidden="true" />
      <span class="dp-medal small" aria-hidden="true">
        <small>Tier</small>
        <b>{tier}</b>
      </span>
      <span class="dp-tile-txt">
        <b>Duel Pass</b>
        <small>{ready ? `${ready} reward${ready === 1 ? '' : 's'} to claim!` : tier >= TIERS ? 'Top tier! Every reward reached' : `${passSeasonName()} · ${TIER_XP - have} XP to tier ${tier + 1}`}</small>
        <i class="dp-bar">
          <i style={{ transform: `scaleX(${tier >= TIERS ? 1 : have / TIER_XP})` }} />
        </i>
      </span>
      {ready > 0 && <i class="sdh-badge">{ready}</i>}
      <span class="sdh-tile-go">›</span>
    </button>
  );
}

/** A plain list row for things that don't need a picture. */
/** Your Mate on its own tile: the little companion beside your field in duels. */
function MatesTile({ save, onPick }: { save: SpeedSave; onPick: () => void }) {
  const id = chosenMate(save);
  const got = MATES.filter((m) => hasMate(save, m.id)).length;
  return (
    <button class="sdh-mates" onClick={() => (playBlip(), onPick())}>
      <span class="sdh-mates-pic">
        <MateArt id={id} />
      </span>
      <span class="sdh-mates-txt">
        <b>Mates</b>
        <span>
          {mateDef(id)!.name} stands by your field · {got}/{MATES.length} yours
        </span>
      </span>
      <span class="sdh-tile-go">›</span>
    </button>
  );
}

function AceTile({ save, onPick }: { save: SpeedSave; onPick: () => void }) {
  const a = aceOf(save);
  const nx = a ? nextBond(a.wins) : null;
  return (
    <button class="sdh-ace" onClick={() => (playBlip(), onPick())}>
      <span class="sdh-ace-pic">{a ? <CardImg name={a.name} /> : <CardImg name="Blue-Eyes White Dragon" back />}</span>
      <span class="sdh-ace-txt">
        <b>Ace Monster</b>
        <span>{a ? `${a.name} · ★ ${bondTitle(a.lv)}${nx ? ` · ${nx.need} win${nx.need === 1 ? '' : 's'} → Bond ${nx.lv}` : ''}` : 'Pick a monster: its own entrance, grander with every win'}</span>
      </span>
      <span class="sdh-tile-go">›</span>
    </button>
  );
}

/** Your card sleeve on its own tile: the back your deck, Set cards and hand wear in duels. */
function SleevesTile({ save, profileId, onPick }: { save: SpeedSave; profileId: string; onPick: () => void }) {
  const solo = useMemo(() => loadSolo(profileId), [profileId, save]);
  const id = chosenSleeve(save, solo);
  const d = sleeveDef(id)!;
  const got = SLEEVES.filter((s) => hasSleeve(save, s.id, solo)).length;
  return (
    <button class="sdh-sleeves" style={{ '--sleeve-glow': d.glow } as Record<string, string>} onClick={() => (playBlip(), onPick())}>
      <span class="sdh-sleeves-pic">
        <CardImg name="" back sleeve={id} />
        <CardImg name="" back sleeve={id} />
      </span>
      <span class="sdh-sleeves-txt">
        <b>Sleeves</b>
        <span>
          {d.name} on your cards · {got}/{SLEEVES.length} yours
        </span>
      </span>
      <span class="sdh-tile-go">›</span>
    </button>
  );
}

/** Your entrance jingle and the soundtrack's theme on one tile. */
function MusicTile({ save, profileId, onPick }: { save: SpeedSave; profileId: string; onPick: () => void }) {
  const solo = useMemo(() => loadSolo(profileId), [profileId, save]);
  const d = jingleDef(chosenJingle(save, solo))!;
  const got = JINGLES.filter((j) => hasJingle(save, j.id, solo)).length;
  const pref = useMusicThemePref();
  const theme = THEME_PREFS.find((p) => p.id === pref)?.name ?? '';
  return (
    <button class="sdh-music" style={{ '--jgl-hue': d.hue } as Record<string, string>} onClick={() => (playBlip(), onPick())}>
      <span class="sdh-music-ic" aria-hidden="true">
        ♪
      </span>
      <span class="sdh-music-txt">
        <b>Duel Music</b>
        <span>
          Entrance: {d.name} · {got}/{JINGLES.length} yours · Theme: {theme}
        </span>
      </span>
      <span class="sdh-tile-go">›</span>
    </button>
  );
}

/** Your playmat on its own tile: the field your half of every Speed Duel lies on. */
function PlaymatsTile({ save, profileId, onPick }: { save: SpeedSave; profileId: string; onPick: () => void }) {
  const solo = useMemo(() => loadSolo(profileId), [profileId, save]);
  const id = chosenPlaymat(save, solo);
  const d = playmatDef(id)!;
  const got = PLAYMATS.filter((m) => hasPlaymat(save, m.id, solo)).length;
  return (
    <button class="sdh-sleeves sdh-mats" style={{ '--sleeve-glow': d.glow, '--pm-glow': d.glow } as Record<string, string>} onClick={() => (playBlip(), onPick())}>
      <span class="sdh-mat-pic" style={{ backgroundImage: matUrl(id) }} />
      <span class="sdh-sleeves-txt">
        <b>Playmats</b>
        <span>
          {d.name} · {got}/{PLAYMATS.length} yours
        </span>
      </span>
      <span class="sdh-tile-go">›</span>
    </button>
  );
}

function Row({ label, note, badge, onPick }: { label: string; note?: string; badge?: string | number | null; onPick: () => void }) {
  return (
    <button class="sdh-row" onClick={() => (playBlip(), onPick())}>
      <span class="sdh-row-l">{label}</span>
      {note && <span class="sdh-row-n">{note}</span>}
      {badge ? <i class="sdh-badge inline">{badge}</i> : null}
      <span class="sdh-row-go">›</span>
    </button>
  );
}

export function SpeedHome({
  tab,
  onTab,
  profile,
  save,
  deck,
  problems,
  sealed,
  headline,
  crown,
  requestsNote,
  controls,
  onControls,
  onSolo,
  onSchool,
  onTag,
  onRaid,
  onEds,
  onSwitch,
  go,
  cpus,
  onPickDeck,
  problemsOf,
  pass,
}: {
  tab: HomeTab;
  onTab: (t: HomeTab) => void;
  profile: Profile;
  save: SpeedSave;
  deck: SpeedDeck | null | undefined;
  problems: string[];
  sealed: SealedCard[];
  headline: string | null;
  crown: { rival: string; rec: Rival } | null;
  requestsNote: string;
  controls: ControlStyle;
  onControls: () => void;
  onSolo: (mode: 'campaign' | 'labyrinth' | 'practice' | 'legends' | 'ranked') => void;
  /** Duel School: the beginner tutorial */
  onSchool?: () => void;
  onTag?: () => void;
  onRaid?: () => void;
  /** Eternal Duelist Soul, kept as an extra */
  onEds: () => void;
  /** signs out, back to the sign-in screen */
  onSwitch: () => void;
  go: (to: HomeGo) => void;
  /** computer duelists' record names, for the chip help's "still to win today" */
  cpus: string[];
  /** makes another deck the one you duel with */
  onPickDeck: (d: SpeedDeck) => void;
  problemsOf: (d: SpeedDeck) => string[];
  /** the Duel Pass's spot in the Duelist Room (a poster on the wall), once the pass exists */
  pass?: RoomPass;
}) {
  const [deckMenu, setDeckMenu] = useState(false);
  const [settings, setSettings] = useState(false);
  const fullOn = useFullscreen();
  const soundOn = useSoundEnabled();
  const musicOn = useMusicEnabled();
  const [rules, setRules] = useState(false);
  const [look, setLook] = useState(homeLook);
  useEffect(() => onHomeLook(() => setLook(homeLook())), []);
  const canRoom = useMemo(roomSupported, []);
  const room = canRoom && look === 'room';
  lastTab = tab;
  // Lift the floating Friends button above the tab bar while the home screen is up.
  useEffect(() => {
    document.documentElement.classList.add('sd-home');
    return () => document.documentElement.classList.remove('sd-home');
  }, []);

  const packs = packsOf(save);
  const stamps = stampsToClaim(save);
  const ace = deckAce(deck);
  const passReady = toClaim(save);
  const shopBadge = packs + stamps + passReady || null;
  const badges: Partial<Record<HomeTab, string | number | null>> = {
    deck: problems.length ? '!' : null,
    shop: shopBadge,
    me: sealed.length || null,
  };
  const pick = (t: HomeTab) => {
    if (t === tab) return;
    playBlip();
    onTab(t);
  };

  return (
    <div class="sdh">
      <header class="sdh-top">
        <button class="sdh-who" onClick={() => (playBlip(), onTab('me'))} aria-label="Your duelist page">
          <Framed frame={worn(save).frame} size="small">
            <Avatar p={profile} size="small" />
          </Framed>
          <span class="sdh-who-txt">
            <b>
              {profile.alias}
              {crown && <span class={`crown ${crown.rec.streak >= 3 ? 'hot' : ''}`}> 👑</span>}
              <TopRank profileId={profile.id} />
            </b>
            <small>
              {save.wins}W · {save.losses}L{save.draws ? ` · ${save.draws}D` : ''}
            </small>
          </span>
        </button>
        <div class="sdh-cash">
          <ChipBar save={save} cpus={cpus} compact />
        </div>
        <ChatTop />
        {!installedApp() && (
          <button class={`sdh-gear sdh-fs ${fullOn ? 'on' : ''}`} onClick={() => (playBlip(), void toggleFullscreen())} aria-label="Full screen" title={fullOn ? 'Leave full screen' : 'Full screen'} aria-pressed={fullOn}>
            <svg viewBox="0 0 24 24">
              <path d={fullOn ? 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5' : 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5'} />
            </svg>
          </button>
        )}
        <button class="sdh-gear" onClick={() => (playBlip(), setSettings(true))} aria-label="Settings">
          <svg viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 110-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z" />
          </svg>
        </button>
      </header>

      <main class="sdh-page" key={tab}>
        {tab === 'duel' && (
          <>
            {room && <DuelistRoom profile={profile} save={save} deck={deck} deckAce={ace} pass={pass} go={go} onDeck={() => (save.decks.length > 1 ? setDeckMenu(true) : go('decks'))} />}
            {!room && <button class="sdh-deck" onClick={() => (playBlip(), save.decks.length > 1 ? setDeckMenu(true) : go('decks'))}>
              <span class="sdh-deck-pic">{ace ? <CardImg name={ace} /> : <span class="cimg cback" />}</span>
              <span class="sdh-deck-txt">
                <small>Active deck{save.decks.length > 1 ? ' · tap to switch' : ''}</small>
                <b>{deck ? deck.name : 'No deck yet'}</b>
                <span>
                  {deck ? `${deck.main.length} cards` : 'Pick a deck to duel'}
                  {deck?.skill ? ` · ${deck.skill}` : ''}
                </span>
                {crown && (
                  <span class="sdh-crown">
                    👑 King of Games over {crown.rival} ({crown.rec.w}-{crown.rec.l})
                  </span>
                )}
              </span>
              <span class="sdh-tile-go">›</span>
            </button>}

            {problems.length > 0 && (
              <button class="sdh-note bad" onClick={() => (playBlip(), go('decks'))}>
                <span>Deck not ready: {problems[0]}</span>
                <b>Fix ›</b>
              </button>
            )}
            {sealed.length > 0 && (
              <div class="sdh-note bad">
                <span>
                  <b>{sealed.map((x) => x.name).join(', ')}</b> {sealed.length === 1 ? 'is' : 'are'} sealed in the Shadow Realm. Win to free {sealed.length === 1 ? 'it' : 'one'}, or
                </span>
                <button class="chip" onClick={() => (playBlip(), go('shadow'))}>
                  beg for {sealed.length === 1 ? 'it' : 'them'} back
                </button>
              </div>
            )}
            {headline && (
              <button class="sdh-note gold" onClick={() => (playBlip(), go('levels'))}>
                <span>★ {headline}</span>
                <b>See ›</b>
              </button>
            )}

            {onSchool && save.wins + save.losses + save.draws === 0 && lessonsDone(save).length < LESSONS.length && (
              <button class="sdh-note gold" onClick={() => (playBlip(), onSchool())}>
                <span>🎓 New to Yu-Gi-Oh!? Learn to duel from zero in Duel School</span>
                <b>Learn ›</b>
              </button>
            )}
            <MatchTile />
            <RankedTile profileId={profile.id} onPick={() => onSolo('ranked')} />
            <div class="sdh-pair">
              <Tile size="half" art="Dark Magician" fy={22} title="Link Battle" sub="Rooms, friends or one phone" onPick={() => go('link')} />
              <Tile size="half" art="Blue-Eyes White Dragon" title="VS Computer" sub="Counts for your record" onPick={() => go('cpu')} />
            </div>
            {onRaid && <Tile art="Raviel, Lord of Phantasms" fy={24} title="Boss Raid" sub="Team up with your brother: two boards, one boss" onPick={onRaid} />}
            <FriendsRow />
            {onTag && <Row label="Tag Duel" note="2v2 and the Tag Road" onPick={onTag} />}
          </>
        )}

        {tab === 'solo' && (
          <>
            <h2 class="sdh-h">Solo</h2>
            {onSchool && <SchoolTile save={save} onPick={onSchool} />}
            <Tile art="Obelisk the Tormentor" fy={30} title="The Millennium Road" sub="Story campaign: earn cards, beat the bosses" onPick={() => onSolo('campaign')} />
            <Tile art="Dark Magician Girl" fy={30} title="Card Legends" sub="Stories told by the cards: earn Duel Chips" onPick={() => onSolo('legends')} />
            <Tile art="Labyrinth Wall" title="Duel Labyrinth" sub="Roguelite runs, a new map every time" onPick={() => onSolo('labyrinth')} />
            <Tile art="Kuriboh" title="Practice Duel" sub="Any deck vs any duelist, no record" onPick={() => onSolo('practice')} />
            <h2 class="sdh-h">Extras</h2>
            <Tile art="Exodia the Forbidden One" fy={22} title="Eternal Duelist Soul" sub="Minigame: the 2002 GBA classic, its own cards and saves" onPick={onEds} />
          </>
        )}

        {tab === 'deck' && (
          <>
            <h2 class="sdh-h">Deck</h2>
            <Tile art={ace ?? 'Celtic Guardian'} fy={30} title="Decks" sub={`${save.decks.length} deck${save.decks.length === 1 ? '' : 's'} · build and edit`} badge={problems.length ? '!' : null} onPick={() => go('decks')} />
            <Tile art="Cyber Dragon" title="Card Levels" sub="Cards rank up N → R → SR → UR as you duel" onPick={() => go('levels')} />
            <Tile art="Summoned Skull" fy={30} title="3D Card Viewer" sub="Watch any card's summon and attack" onPick={() => go('art')} />
          </>
        )}

        {tab === 'shop' && (
          <>
            <h2 class="sdh-h">Shop</h2>
            <PassTile save={save} ready={passReady} onPick={() => go('pass')} />
            <Tile art="Jar of Greed" title="Card Shop" sub={packs ? `${packs} pack${packs === 1 ? '' : 's'} to open!` : `Packs, your cards, crafting · ${chipsOf(save)} Duel Chips`} badge={packs || null} hot={packs > 0} onPick={() => go('shop')} />
            <div class="sdh-pair">
              <Tile size="half" art="Time Wizard" title="Requests" sub={requestsNote} onPick={() => go('requests')} />
              <Tile size="half" art="Monster Reborn" title="Set Stamps" sub={stamps ? `${stamps} to claim!` : 'Collect a set, earn its rewards'} badge={stamps || null} hot={stamps > 0} onPick={() => go('stamps')} />
            </div>
            <div class="sdh-list">
              <Row label="Mates" note="companions for your field" onPick={() => go('mates')} />
              <Row label="Sleeves" note="the backs of your cards" onPick={() => go('sleeves')} />
              <Row label="Entrance jingles" note="your fanfare as a duel begins" onPick={() => go('music')} />
              <Row label="Playmats" note="the field under your cards" onPick={() => go('playmats')} />
            </div>
          </>
        )}

        {tab === 'me' && (
          <>
            <div class="sdh-card">
              <Framed frame={worn(save).frame} size="big">
                <Avatar p={profile} size="big" />
              </Framed>
              <div>
                {worn(save).title || worn(save).plate ? <NameBadge name={profile.alias} title={worn(save).title} plate={worn(save).plate} small /> : <b>{profile.alias}</b>}
                <span>
                  {save.wins} {save.wins === 1 ? 'win' : 'wins'} · {save.losses} {save.losses === 1 ? 'loss' : 'losses'} · {save.draws} {save.draws === 1 ? 'draw' : 'draws'}
                </span>
                {crown && <span class="sdh-crown">👑 King of Games over {crown.rival}</span>}
              </div>
            </div>
            <MatesTile save={save} onPick={() => go('mates')} />
            <AceTile save={save} onPick={() => go('ace')} />
            <SleevesTile save={save} profileId={profile.id} onPick={() => go('sleeves')} />
            <MusicTile save={save} profileId={profile.id} onPick={() => go('music')} />
            <PlaymatsTile save={save} profileId={profile.id} onPick={() => go('playmats')} />
            <Tile art="Slifer the Sky Dragon" fy={28} title="Duelist Rankings" sub="Leaderboard, rivals and titles" onPick={() => go('rankings')} />
            <Tile art="Relinquished" title="Shadow Realm" sub={sealed.length ? `${sealed.length} of your cards sealed` : 'Who got sent there'} badge={sealed.length || null} hot={sealed.length > 0} onPick={() => go('shadow')} />
            <div class="sdh-list">
              <Row label="Record" note="wins and losses by opponent" onPick={() => go('record')} />
              <Row label="Replays" note="watch your last 10 duels again" onPick={() => go('replays')} />
              <RankedRow profileId={profile.id} onPick={() => onSolo('ranked')} />
            </div>
          </>
        )}
      </main>

      <nav class="sdh-tabs">
        {TABS.map((t) => (
          <button key={t.id} class={`sdh-tab ${tab === t.id ? 'on' : ''}`} onClick={() => pick(t.id)} aria-label={t.label}>
            {t.icon}
            <span>{t.label}</span>
            {badges[t.id] ? <i class={`sdh-dot ${t.id === 'shop' ? 'gold' : ''}`}>{badges[t.id]}</i> : null}
          </button>
        ))}
      </nav>

      {deckMenu && <DeckMenu decks={save.decks} current={deck ?? null} problemsOf={problemsOf} onPick={(d) => (onPickDeck(d), setDeckMenu(false))} onManage={() => go('decks')} onClose={() => setDeckMenu(false)} />}
      {settings && (
        <Overlay onClose={() => setSettings(false)}>
          <Win title="Settings" onClose={() => setSettings(false)}>
            <Menu
              items={[
                { label: `Controls: ${CONTROL_NAMES[controls]}`, note: controls === 'touch' ? 'tap and drag, like Master Duel' : 'menu window, like the GBA game', onPick: onControls },
                { label: `Sound: ${soundOn ? 'On' : 'Off'}`, note: 'duel sound effects', onPick: () => setSoundEnabled(!soundOn) },
                { label: `Music: ${musicOn ? 'On' : 'Off'}`, note: 'the duel soundtrack', onPick: () => setMusicEnabled(!musicOn) },
                ...(canRoom ? [{ label: `Home: ${room ? 'Duelist Room' : 'Plain menu'}`, note: room ? 'your Ace, Mate, trophies and deck in a room' : 'just the tiles, no room', onPick: () => setHomeLook(room ? 'plain' : 'room') }] : []),
                ...fullscreenItem(fullOn),
                { label: 'Speed Duel rules', onPick: () => (setSettings(false), setRules(true)) },
                { label: 'Switch duelist', note: 'sign out, back to the sign-in screen', onPick: onSwitch },
              ]}
            />
          </Win>
        </Overlay>
      )}
      {rules && (
        <Overlay onClose={() => setRules(false)}>
          <Win title="Speed Duel rules" onClose={() => setRules(false)}>
            <p>Speed Duel cards only. 4000 LP, 4-card hands, 3 Monster and 3 Spell/Trap Zones, no Main Phase 2, and one Skill per Duel.</p>
            <Menu items={[{ label: 'OK', onPick: () => setRules(false) }]} />
          </Win>
        </Overlay>
      )}
    </div>
  );
}
