// S470 [M1] Mobile Tier: phones load the core game, not all 430 features.
// Decides 'full' (desktop, the stream) vs 'mobile' (phones / small devices) ONCE at module load, and owns the
// MOBILE_KEEP allowlist that Game.addSystem consults through tierAllows(name). The production build also ships a
// separate mobile Game chunk (vite.deploy.config.ts strips every addSystem line whose name is not in MOBILE_KEEP), so a
// phone neither downloads nor parses the ~430 feature modules. Keep this file free of heavy imports: main.ts loads it
// before the Game chunk is chosen.
import type { Game, System } from './Game';
import { applyAssetDiet } from '../render/AssetDiet';

export type TierName = 'full' | 'mobile';

const Q = (() => { try { return new URLSearchParams(location.search); } catch { return new URLSearchParams(); } })();
const coarse = (() => { try { return matchMedia('(pointer: coarse)').matches; } catch { return false; } })();

/** A real touch device (or `?touch=1` to emulate one on desktop). */
export const IS_TOUCH: boolean = Q.get('touch') === '1' || (Q.get('touch') !== '0' && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0 && coarse);

const DEVICE_MEMORY: number | undefined = (navigator as any).deviceMemory;

function decide(): TierName {
  const t = Q.get('tier');
  if (t === 'mobile' || t === 'full') return t;
  if (Q.has('auto')) return 'full'; // the live stream is always the full game
  if (IS_TOUCH) return 'mobile';
  if (typeof DEVICE_MEMORY === 'number' && DEVICE_MEMORY <= 4) return 'mobile';
  return 'full';
}

export const TIER: TierName = decide();
export const IS_MOBILE = TIER === 'mobile';

/**
 * Systems registered through Game.addSystem that a phone still builds. Everything else (the world set-pieces, heists,
 * fleets, sky shows, venues) is skipped. Names that do not exist yet are harmless. Every net or mobile class goes here.
 * The network engineer's list lives in docs/MOBILE_KEEP_NET.txt.
 */
export const MOBILE_KEEP = new Set<string>([
  // core helpers that are registered through addSystem
  'Tier', 'Profile', 'Interact', 'Bank', 'Dialogue', 'CharCull', 'FeatureCull', 'LightBudget',
  // net + social
  'Net', 'ProtocolCheck', 'NetStorage', 'RemotePlayers', 'Nameplates', 'ChatUI', 'ChatBubbles', 'WsTransport', 'JoinScreen',
  'WorldSync', 'RemoteVehicles', 'NetQuality', 'PlayerMenu', 'Emotes', 'NetRides', 'NetCombat', 'PvpRules', 'NetWallet',
  // MostWanted + NetPursuers stay off phones (net review 2026-12-20: remote cops are kinematic Rapier bodies that shove
  // your car, and bounty banners/denied payouts fire for 4+ stars)
  'Social', 'SharedSpawn', 'UpdateCheck', 'NetChip', 'NetHud', 'PlayerList', 'NetEvents', 'VenueRegistry',
  'Hangouts', // hears the server from the start: loaded by distance it missed every friend's open place
  // phone
  'TouchControls', 'MobileGfx', 'AssetDiet', 'MobileLayout',
  // phone content (round 2): jobs with no keyboard need (Rampage = walk into a skull) or a TouchControls chip for their key
  'ChaseCam', // the camera behind the car
  'StartView', // the sign and flower beds a new player sees first: one mesh
  'Rampage', 'TaxiJob', 'OddJobs', 'StreetRace',
  'SideJobs', // police / ambulance / fire truck shifts: they start wherever the vehicle is, not at a place (TouchControls has the button)
  'FeatureStreamer', 'CleanPlay',
  'Witnesses', 'WitnessBribes', // a crime nobody from the police saw needs a phone call first
  // Radio phone app (SAFARI QA): touch-driven through the phone pad; MusicBus fetches nothing until a station is tapped
  'RadioApp',
]);

const kept: string[] = [];
const skipped: string[] = [];

/** Game.addSystem asks this before building a system. Full tier: everything. Mobile tier: MOBILE_KEEP only. */
export function tierAllows(name: string): boolean {
  if (TIER === 'full') return true;
  const ok = MOBILE_KEEP.has(name);
  (ok ? kept : skipped).push(name);
  return ok;
}

// The asset diet must be in place before any system constructor asks for a file.
if (IS_MOBILE) { try { applyAssetDiet(); } catch (e) { console.error('[tier] asset diet failed', e); } }

/** game.tier: tags <body> with the tier classes and reports what was built. Zero per-frame work. */
export class Tier implements System {
  readonly tier = TIER;
  readonly touch = IS_TOUCH;
  constructor(private game: Game) {
    (game as any).tier = this;
    const b = document.body.classList;
    b.add(IS_MOBILE ? 'hb-mobile' : 'hb-full');
    if (IS_TOUCH) b.add('hb-touch');
    if (Q.has('auto')) b.add('hb-auto');
    if (IS_MOBILE) console.info(`[tier] mobile: kept ${kept.length}, skipped ${skipped.length}, systems ${game.systems.length}`);
  }
  update(): void { /* nothing per frame */ }
  debug() {
    const mem = (performance as any).memory;
    return {
      active: true, visible: false, tier: TIER, touch: IS_TOUCH, deviceMemory: DEVICE_MEMORY ?? null,
      kept: kept.length, skipped: skipped.length, systems: this.game.systems.length, keptNames: kept.slice(),
      heapMb: mem ? Math.round(mem.usedJSHeapSize / 1048576) : -1,
    };
  }
}
