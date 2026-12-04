// Voice chat between the two players of an online room (voiceRules.ts, voiceLink.ts): the player's
// choice of how to talk, and the names the two phones find each other by.
// Run: npx tsx tests/voicechat.test.ts
import { answerIds, callerPrefix, getHear, getVoiceMode, isRoomCaller, micLive, nextVoiceMode, retryDelay, RETRY_MS, RETRY_SLOW_AFTER, RETRY_SLOW_MS, roomKey, setHear, setVoiceMode, SLOTS, TAP_MS, VOICE_NAMES } from '../src/ui/voiceRules';

let fails = 0;
const ok = (c: boolean, msg: string) => {
  if (!c) console.log(`FAIL: ${msg}`);
  else if (process.argv.includes('-v')) console.log(`ok  : ${msg}`);
  if (!c) fails++;
};

// a phone's storage, and the window the settings tell about changes
const store = new Map<string, string>();
(globalThis as Record<string, unknown>).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
let told = 0;
(globalThis as Record<string, unknown>).window = { dispatchEvent: () => void told++ };

// ---------- the player's choice ----------
{
  ok(getVoiceMode() === 'ptt', 'a new phone starts on Hold to talk (voice takes the place of the chat panel)');
  ok(nextVoiceMode('ptt') === 'open' && nextVoiceMode('open') === 'text' && nextVoiceMode('text') === 'ptt', 'the voice button goes Hold to talk → Open mic → Voice off → back');
  setVoiceMode('open');
  ok(getVoiceMode() === 'open' && told === 1, 'the choice is kept on the phone and the screens hear of it');
  setVoiceMode('text');
  ok(getVoiceMode() === 'text', 'Voice off (the typed chat) is kept too');
  store.set('eds.voiceMode', 'loud');
  ok(getVoiceMode() === 'ptt', 'a stored value this version doesn\'t know falls back to Hold to talk');
  ok(Object.keys(VOICE_NAMES).length === 3 && VOICE_NAMES.text === 'Voice off', 'three choices, each with a name on the button');
  ok(getHear(), 'you hear the other player unless you mute them');
  setHear(false);
  ok(!getHear(), 'muting them is kept');
  setHear(true);
  ok(getHear(), '...and undone');
}

// ---------- when this phone sends its voice ----------
{
  ok(!micLive('ptt', false, false) && micLive('ptt', true, false), 'Hold to talk: only while the mic button is held');
  ok(micLive('ptt', true, true), 'Hold to talk ignores the Open mic mute');
  ok(micLive('open', false, false) && !micLive('open', false, true), 'Open mic: always on unless you mute yourself');
  ok(!micLive('open', true, false), 'Open mic: holding the mic hushes it for a moment');
  ok(!micLive('text', true, false) && !micLive('text', false, false), 'Voice off: never');
  ok(TAP_MS >= 150 && TAP_MS <= 300, 'a quick tap (emotes) and a hold (talking) are told apart in about a quarter second');
}

// ---------- how the two phones find each other ----------
{
  const k = roomKey('peer', 'ab-cd', '1764550000123');
  ok(k.startsWith('peer-ABCD-') && k === roomKey('peer', 'ab-cd', '1764550000123'), 'the room\'s voice name: how it is reached, its code tidied, and a fingerprint (the same on both phones)');
  ok(roomKey('peer', 'ABCD', '1764550000123') !== roomKey('peer', 'ABCD', '1764550000124'), 'the fingerprint comes from what only the two phones know: a stranger with the 4-letter code can\'t work out the names');
  ok(roomKey('firebase', 'ABCD', 's') !== roomKey('peer', 'ABCD', 's'), 'a phone-to-phone room and an online-service room with the same code never meet');
  ok(roomKey('peer', 'x<>/ y'.repeat(9), 's').length <= 'peer-'.length + 12 + 1 + 14, 'odd characters are dropped and the name stays short');
  const ids = answerIds(k);
  ok(ids.length === SLOTS.length && new Set(ids).size === ids.length, 'the answering phone has spare names (the broker holds one for a minute after a phone drops)');
  ok(ids.every((id) => id.startsWith('eds-remake-v-') && /^[A-Za-z0-9-]+$/.test(id)), 'names the broker takes: letters, digits and dashes, apart from the rooms\' own');
  ok(!ids.some((id) => id.startsWith(callerPrefix(k))), 'the caller\'s names and the answerer\'s never clash');
  ok(isRoomCaller(`${callerPrefix(k)}x7k2p9qa`, k), 'the answering phone takes the call from its own room\'s other seat');
  ok(!isRoomCaller(`${callerPrefix(roomKey('peer', 'WXYZ', '1764550000123'))}x7k2p9qa`, k), '...not from another room');
  ok(!isRoomCaller(ids[1], k) && !isRoomCaller(`${callerPrefix(k)}`, k) && !isRoomCaller(`${callerPrefix(k)}x7k2p9qa-extra`, k), '...nor from a name that only looks like it');
  ok(retryDelay(0) === RETRY_MS && retryDelay(RETRY_SLOW_AFTER) === RETRY_SLOW_MS && RETRY_SLOW_MS > RETRY_MS, 'while the other player has voice off, the caller tries again now and then, slower after a while');
}

if (fails) {
  console.log(`${fails} voice chat check(s) failed`);
  process.exit(1);
}
console.log('voice chat: all checks passed');
