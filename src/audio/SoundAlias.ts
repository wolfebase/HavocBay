/**
 * Sound names that features use although no such file was ever in public/assets/audio (about 700 calls, all silent until 2026-12-25), and
 * what plays instead. AudioEngine.load() asks here first. New code should use a real file name: `node tools/sound-check.mjs` lists the ones
 * that are missing. '#splash' and '#whoosh' are made here from noise (no recording of either is in the packs).
 */
const I = 'kenney-interface-sounds/', H = 'kenney-impact-sounds/', D = 'kenney-digital-audio/', O = 'oga/';
/** wrong name without its number -> real files, picked by the number */
const NAMES: Record<string, string[]> = {
  success: [I + 'confirmation_001', I + 'confirmation_002', I + 'confirmation_003'], confirm: [I + 'confirmation_004'], positive: [I + 'confirmation_003'], confirmation: [I + 'confirmation_001'],
  negative: [I + 'error_004'], failure: [I + 'error_005'], erro: [I + 'error_001'], cancel: [I + 'back_002'], warning: [I + 'error_007'], alert: [I + 'question_003'], buzz: [I + 'error_006'],
  thud: [H + 'impactSoft_heavy_001', H + 'impactSoft_heavy_003'], bump: [H + 'impactSoft_medium_001', H + 'impactSoft_medium_002'], bonk: [H + 'impactWood_medium_001'], slam: [H + 'impactPlank_medium_001'],
  hit: [H + 'impactPunch_medium_001'], hitLow: [H + 'impactPunch_heavy_001'], impact: [H + 'impactGeneric_light_001'], collision: [H + 'impactPlate_heavy_001'], crash: [O + 'impacts/bfh1_metal_hit_01'],
  explosion: [O + 'impacts/bfh1_metal_falling_01'], fall: [O + 'impacts/bfh1_metal_falling_03'], snap: [H + 'impactWood_light_002'], slash: ['#whoosh'], slide: [I + 'scratch_003'],
  impactMetal: [H + 'impactMetal_medium_001', H + 'impactMetal_medium_002', H + 'impactMetal_medium_003'], impactSoft: [H + 'impactSoft_medium_001'], impactHeavy: [H + 'impactPlate_heavy_002'],
  impactPunch_light: [H + 'impactPunch_medium_003'], impactWood_small: [H + 'impactWood_light_001'], impactGeneric_heavy: [H + 'impactPlate_heavy_003'], impactGeneric_medium: [H + 'impactGeneric_light_003'],
  impactBell_medium: [H + 'impactBell_heavy_002'], click: [I + 'click_001'], blip: [I + 'tick_001'], pop: [I + 'drop_002'], bong: [I + 'bong_001'], coin: [O + 'sfx/coin_pickup'], jump: [H + 'footstep_wood_002'],
  powerDown: [D + 'phaserDown2'], splash: ['#splash'], whoosh: ['#whoosh'], whoosh_short: ['#whoosh'],
};
/** real files whose name (without number) is also a key above */
const REAL = /(kenney-interface-sounds\/(confirmation_00[1-4]|click_00[1-5]|bong_001)|kenney-impact-sounds\/impact(Metal|Soft|Wood|Punch|Bell|Generic|Plate)_(heavy|medium|light)_00[0-4])\.ogg$/;
const memo = new Map<string, string>();

/** the url to load for `url`: the same one when it is a real file name */
export function resolveSound(url: string): string {
  let r = memo.get(url);
  if (r !== undefined) return r;
  r = url;
  if (/car_pack\/Car_Horn\.ogg$/.test(url)) r = '/assets/audio/oga/vehicle/car_pack/Car_Horn.ogg';
  else if (!/kenney-sci-fi-sounds|kenney-ui-audio|\/oga\//.test(url)) {
    const m = /^(.*?)(?:kenney-(?:interface-sounds|impact-sounds|digital-audio|music-jingles)\/)?([A-Za-z_]+?)_(\d{3})\.ogg$/.exec(url), to = m && NAMES[m[2]];
    if (m && to && !(REAL.test(url) && !/impactGeneric_(heavy|medium)|impactPunch_light|impactBell_medium/.test(url))) {
      const f = to[Math.max(0, Number(m[3]) - 1) % to.length];
      r = f[0] === '#' ? f : `/assets/audio/${f}.ogg`;
    }
  }
  memo.set(url, r);
  return r;
}

/** '#splash' (0.7 s: a slap, then bubbles) and '#whoosh' (0.35 s of moving air) */
export function madeSound(ctx: BaseAudioContext, name: string): AudioBuffer {
  const sr = ctx.sampleRate, splash = name === '#splash', dur = splash ? 0.7 : 0.35, n = Math.round(sr * dur), b = ctx.createBuffer(1, n, sr), d = b.getChannelData(0);
  let lo = 0, band = 0, peak = 0.01;
  for (let i = 0; i < n; i++) {
    const t = i / n, w = Math.random() * 2 - 1;
    const fc = splash ? 2600 * Math.pow(1 - t, 1.6) + 350 : 500 + 1900 * Math.sin(Math.PI * t); // state-variable filter, centre glides
    const f = 2 * Math.sin(Math.PI * Math.min(0.2, fc / sr)), q = splash ? 1.1 : 0.7;
    const hi = w - lo - q * band; band += f * hi; lo += f * band;
    const env = splash ? Math.min(1, t * 60) * Math.pow(1 - t, 2.2) * (1 + 0.35 * Math.sin(t * 90) * (1 - t)) : Math.pow(Math.sin(Math.PI * t), 1.5);
    d[i] = (splash ? band * 0.7 + lo * 0.5 : band) * env; peak = Math.max(peak, Math.abs(d[i]));
  }
  for (let i = 0; i < n; i++) d[i] *= 0.6 / peak;
  return b;
}
