// Device selection only. Keep this independent from Three, asset loaders and the heavy game bundle.
export type TierName = 'full' | 'mobile';

export const Q = (() => { try { return new URLSearchParams(location.search); } catch { return new URLSearchParams(); } })();
const coarse = (() => { try { return matchMedia('(pointer: coarse)').matches; } catch { return false; } })();

/** A real touch device (or `?touch=1` to emulate one on desktop). */
export const IS_TOUCH: boolean = Q.get('touch') === '1' || (Q.get('touch') !== '0' && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0 && coarse);

export const DEVICE_MEMORY: number | undefined = (navigator as any).deviceMemory;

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
