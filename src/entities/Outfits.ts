import { LOOKS, type Look } from './CharacterModel';

/** Player wardrobe data: 12 original outfits + head / eyes / face accessories, built only from the existing character
 *  model's palette zones and layer props (no external assets). State persists in localStorage. */
export interface OutfitDef { id: string; name: string; price: number; blurb: string; look: Partial<Look>; }
export interface AccessoryDef { id: string; slot: 'head' | 'eyes' | 'face'; name: string; price: number; apply: Partial<Look>; }

const DARK_SHOE = 0x1c1c20;

export const OUTFITS: OutfitDef[] = [
  { id: 'street', name: 'STREET', price: 0, blurb: 'jacket, tee, jeans', look: { top: 0xcfd2d6, sleeves: 'short', jacket: 0x23262d, bottom: 0x232d42, shoes: DARK_SHOE } },
  { id: 'suit', name: 'SUIT & TIE', price: 900, blurb: 'charcoal two-piece', look: { top: 0xf2f2f2, sleeves: 'long', jacket: 0x59606e, bottom: 0x16181d, shoes: 0x120f0e, shirt: true, tie: 'tie', accColor: 0x7a1f2b } },
  { id: 'leather', name: 'LEATHER JACKET', price: 600, blurb: 'black leather, white tee', look: { top: 0xe9e9ea, sleeves: 'short', jacket: 0x121214, bottom: 0x232d42, shoes: 0x15151a, shirt: true } },
  { id: 'track', name: 'TRACKSUIT', price: 250, blurb: 'cobalt zip-up set', look: { top: 0xd9d9d9, sleeves: 'short', jacket: 0x1f4aa0, bottom: 0x1f4aa0, shoes: 0xeeeeee, shirt: true } },
  { id: 'beach', name: 'BEACH', price: 180, blurb: 'shorts, loud shirt, no shoes', look: { top: 0xff7a59, sleeves: 'short', jacket: null, bottom: 0x35c1c9, legs: 'shorts', shoes: null }, },
  { id: 'hoodie', name: 'HOODIE', price: 220, blurb: 'grey hoodie, hood down', look: { top: 0x3a3a40, sleeves: 'long', jacket: 0x5b5f66, hood: true, bottom: 0x232b3a, shoes: 0xeeeeee } },
  { id: 'biker', name: 'BIKER', price: 750, blurb: 'black leather, red bandana', look: { top: 0x3a3a40, sleeves: 'short', jacket: 0x0e0e10, bottom: 0x15151a, shoes: 0x15151a, shirt: true } },
  { id: 'pilot', name: 'PILOT', price: 650, blurb: 'brown flight jacket, khakis', look: { top: 0xf1e3c4, sleeves: 'short', jacket: 0x6b4a2b, bottom: 0x7d7258, shoes: 0x4a3426, shirt: true } },
  { id: 'tux', name: 'TUXEDO', price: 1500, blurb: 'black tie, formal', look: { top: 0xffffff, sleeves: 'long', jacket: 0x16181f, bottom: 0x16181f, shoes: 0x0a0a0a, shirt: true, tie: 'bow', accColor: 0x0a0a0a } },
  { id: 'hivis', name: 'HI-VIS WORKER', price: 300, blurb: 'hi-vis vest over a work shirt + hard hat', look: { top: 0x3a3a40, sleeves: 'long', jacket: 0xd6f01a, sleeveColor: 0x30343c, bandColor: 0xdfe6ea, bottom: 0x2a2a2e, shoes: 0x4a3426 } },
  { id: 'chef', name: 'CHEF WHITES', price: 280, blurb: 'whites and a tall hat', look: { top: 0xf4f4f2, sleeves: 'long', jacket: 0xf4f4f2, bottom: 0x3b3f48, shoes: 0x15151a } },
  { id: 'heist', name: 'ALL-BLACK HEIST', price: 1100, blurb: 'blacked out, ski mask', look: { top: 0x0b0b0d, sleeves: 'long', jacket: 0x0b0b0d, bottom: 0x0b0b0d, shoes: 0x0b0b0d, accColor: 0x0b0b0d } },
];

/** accessories an outfit wears by default (no purchase needed while it is the outfit's own default) */
const DEFAULTS: Record<string, { head?: string; eyes?: string; face?: string }> = {
  beach: { eyes: 'shades' }, biker: { eyes: 'shades', face: 'bandana' }, pilot: { eyes: 'shades' },
  hivis: { head: 'hardhat' }, chef: { head: 'chef' }, heist: { face: 'mask' },
};

export const ACCESSORIES: AccessoryDef[] = [
  { id: 'cap', slot: 'head', name: 'BASEBALL CAP', price: 60, apply: { hat: 'cap', hatColor: 0x141a2a } },
  { id: 'beanie', slot: 'head', name: 'BEANIE', price: 40, apply: { hat: 'beanie', hatColor: 0x3a3a3a } },
  { id: 'hardhat', slot: 'head', name: 'HARD HAT', price: 80, apply: { hat: 'hardhat', hatColor: 0xf2c100 } },
  { id: 'chef', slot: 'head', name: 'CHEF HAT', price: 90, apply: { hat: 'chef', hatColor: 0xffffff } },
  { id: 'shades', slot: 'eyes', name: 'SUNGLASSES', price: 80, apply: { shades: true } },
  { id: 'bandana', slot: 'face', name: 'BANDANA', price: 50, apply: { face: 'bandana', accColor: 0x8a1c1c } },
  { id: 'mask', slot: 'face', name: 'SKI MASK', price: 120, apply: { face: 'mask', accColor: 0x0b0b0d } },
];

export interface OutfitState {
  owned: string[];
  outfit: string;
  /** per-slot choice: undefined = the outfit's default, 'none' = nothing, otherwise an accessory id */
  head?: string; eyes?: string; face?: string;
}

const KEY = 'havocbay-outfit-v1';
const fresh = (): OutfitState => ({ owned: ['street'], outfit: 'street' });

export const Outfits = {
  load(): OutfitState {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) {
        const s = JSON.parse(raw) as OutfitState;
        if (s && typeof s.outfit === 'string' && Array.isArray(s.owned) && OUTFITS.some((o) => o.id === s.outfit)) {
          if (!s.owned.includes('street')) s.owned.push('street');
          return s;
        }
      }
    } catch { /* storage unavailable / corrupt */ }
    return fresh();
  },
  save(s: OutfitState) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* ignore */ } },
  outfit(id: string): OutfitDef | undefined { return OUTFITS.find((o) => o.id === id); },
  accessory(id: string | undefined): AccessoryDef | undefined { return id ? ACCESSORIES.find((a) => a.id === id) : undefined; },
  /** the accessory id actually worn in a slot */
  slot(s: OutfitState, slot: 'head' | 'eyes' | 'face'): string | undefined {
    const v = s[slot];
    if (v === 'none') return undefined;
    return v ?? DEFAULTS[s.outfit]?.[slot];
  },
  /** full Look for a state (base player look + outfit + accessories) */
  look(s: OutfitState): Look {
    const o = Outfits.outfit(s.outfit) ?? OUTFITS[0];
    const look: Look = { ...LOOKS.player, hat: null, shades: false, face: null, tie: null, shirt: false, hood: false, hatColor: undefined, accColor: undefined, ...o.look };
    for (const slot of ['head', 'eyes', 'face'] as const) {
      const a = Outfits.accessory(Outfits.slot(s, slot));
      if (a) Object.assign(look, a.apply);
    }
    // outfits that carry their own default colour for bandana / mask keep it
    if (o.look.accColor !== undefined && look.face === undefined) look.accColor = o.look.accColor;
    return look;
  },
  /** 0..1 how much the worn look hides the player's identity (mask 0.4, bandana 0.2) */
  disguise(s: OutfitState): number {
    const f = Outfits.slot(s, 'face');
    return f === 'mask' ? 0.4 : f === 'bandana' ? 0.2 : 0;
  },
};
