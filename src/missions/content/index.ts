import type { MissionDef } from '../types';
import { VEX_MISSIONS } from './vex';
import { BRISK_MISSIONS } from './brisk';
import { DOC_MISSIONS } from './doc';
import { LUX_MISSIONS } from './lux';
import { ACE_MISSIONS } from './ace';
import { TRIALS } from './trials';
import { COUNTRY_MISSIONS, COUNTRY_TRIALS } from './country';
import { ISLA_MISSIONS, ISLA_TRIALS } from './isla';
import { ISLA_MISSIONS_2 } from './isla2';
import { FERRY_TRIALS } from './ferryJob';
import { FAIR_TRIALS } from './fairNight';
import { LINE_TRIALS } from './lineCrew';
import { ROOF_TRIALS } from './rooftops';
import { ACT1_MISSIONS } from './act1';
import { TOLLHOUSE_MISSIONS } from './heistTollhouse';
import { CASHVAN_MISSIONS } from './heistCashVan';
import { VAULT_MISSIONS } from './heistVault';
import { ACT2_MISSIONS } from './act2';
import { ACT3_MISSIONS } from './act3';
import { WREN_FILES_MISSIONS } from './wrenFiles';
import { ACT1_ERRANDS } from './act1Errands';
import { LAUNDROMAT_MISSIONS } from './heistLaundromat';

/**
 * All story missions. Unlock graph (requires):
 *   test-drive ─┬─ tail-light ── air-mail ── hot-list ───────────────┐
 *               └─ scrap-metal ─┬─ special-delivery ── loose-lips ── party-favors ─┤
 *                               └─ golden-hour ── bad-medicine ──────────────────┤
 *   tail-light + golden-hour ── quick-exit ───────────────────────────────────────┴─ big-score
 *   air-mail ── flight-school ── low-and-fast ── special-airdrop ── bay-runner ── jet-heist   (ACE)
 *   tail-light ── summit-meet ── moonshine-run   (HOLLIS, countryside)
 *   flight-school ── guest-arrival ─┬ radar-sabotage / tide-runner / checkout-time   (MARISOL, Isla Fortuna)
 * Side jobs (trials, medal times + checkpoints): live-wire (HOLLIS) + duck-shoot (BRISK, 19:00–01:00) after test-drive; last-sailing (MARISOL ferry) after guest-arrival.
 * Rooftops (on-foot trials over RoofRoutes.ts): roof-runner (VEX), cat-burglar (LUX), house-calls (DOC) after test-drive.
 * Trials (repeatable, medals): hill-climb, downhill, ring-rush, dam-jump (HOLLIS) after test-drive; bridge-sprint, pier-slalom, fort-cannon, spire-drop (MARISOL) after test-drive; skydive-*, race-*, heli-tour after test-drive; stunt-* after flight-school / low-and-fast.
 */
export const MISSIONS: MissionDef[] = [...VEX_MISSIONS, ...BRISK_MISSIONS, ...DOC_MISSIONS, ...LUX_MISSIONS, ...ACE_MISSIONS, ...TRIALS, ...COUNTRY_MISSIONS, ...COUNTRY_TRIALS, ...ISLA_MISSIONS, ...ISLA_MISSIONS_2, ...ISLA_TRIALS, ...FERRY_TRIALS, ...FAIR_TRIALS, ...LINE_TRIALS, ...ROOF_TRIALS, ...ACT1_MISSIONS, ...TOLLHOUSE_MISSIONS, ...CASHVAN_MISSIONS, ...VAULT_MISSIONS, ...ACT2_MISSIONS, ...ACT3_MISSIONS, ...WREN_FILES_MISSIONS, ...ACT1_ERRANDS, ...LAUNDROMAT_MISSIONS];

/** Par times (seconds) for the gold medal / under-par bonus (MissionDef.par overrides). Rough first-pass estimates. */
export const PAR: Record<string, number> = {
  'test-drive': 150, 'tail-light': 240, 'air-mail': 200, 'hot-list': 360,
  'scrap-metal': 240, 'special-delivery': 300, 'loose-lips': 240, 'party-favors': 300,
  'golden-hour': 240, 'bad-medicine': 300, 'quick-exit': 300, 'big-score': 600,
};
