import type { Look, LookKind } from '../entities/CharacterModel';

/** Role-appropriate outfits on top of randomLook(): shop uniforms (consistent per shop), suits at lunch, hi-vis at the docks, club wear. */
const pick = <T,>(a: readonly T[]): T => a[(Math.random() * a.length) | 0];

/** shop / room name (or interior id) -> uniform */
const SHOP: Record<string, Partial<Look>> = {
  pantry: { top: 0x2a6ad8, bottom: 0x1b1f27, shoes: 0x15151a, sleeves: 'short', legs: 'long', jacket: null, hat: 'cap', hatColor: 0x2a6ad8, shades: false, dress: false },
  diner: { top: 0xf2f2f2, bottom: 0x1a1c22, shoes: 0x15151a, sleeves: 'short', legs: 'long', jacket: null, tie: 'bow', accColor: 0xc8283a, hat: null, dress: false },
  chef: { top: 0xffffff, bottom: 0x3a3a40, shoes: 0x15151a, sleeves: 'long', legs: 'long', jacket: 0xffffff, hat: 'chef', hatColor: 0xffffff, dress: false },
  lobby: { top: 0xf2f2f2, bottom: 0x20283a, shoes: 0x0e0e10, sleeves: 'long', legs: 'long', jacket: 0x20283a, tie: 'tie', accColor: 0xb89a4a, shirt: true, hat: null, dress: false },
  threads: { top: 0x15151a, bottom: 0x15151a, shoes: 0xeeeeee, sleeves: 'long', legs: 'long', jacket: 0x3a3a40, shirt: true, hat: null, dress: false },
  guns: { top: 0x6a5a3a, bottom: 0x3d4733, shoes: 0x3a2a1c, sleeves: 'long', legs: 'long', jacket: 0x4a5a2e, hat: 'cap', hatColor: 0x3a2a1c, dress: false },
  club: { top: 0x15151a, bottom: 0x15151a, shoes: 0x15151a, sleeves: 'long', legs: 'long', jacket: null, tie: 'bow', accColor: 0xff3aa8, shirt: false, hat: null, dress: false },
};

export function roleLook(look: Look, role: string): Look {
  const u = SHOP[role];
  if (u || role === 'hivis' || role === 'clubwear') { look.coat = false; look.hood = false; if (role !== 'clubwear') { look.skirt = undefined; look.bag = null; look.shirt = false; } } // no street extras over a uniform
  if (u) { look.street = false; Object.assign(look, u); if (look.hat && look.hair && look.hair !== 'Hair_Buzzed' && look.hair !== 'Hair_BuzzedFemale') look.hair = null; if (role === 'guns' && Math.random() < 0.6) look.beard = true; return look; }
  switch (role) {
    case 'suit': // downtown lunch
      look.tie = Math.random() < 0.55 ? 'tie' : null; look.accColor = pick([0xb02a2a, 0x2a4a9a, 0x1f6a4a, 0x7a2a8a]); look.shirt = !!look.jacket; if (look.coat || look.skirt) look.tie = null;
      break;
    case 'hivis': // docks
      look.top = pick([0xff8a1a, 0xe8e82a]); look.jacket = Math.random() < 0.5 ? look.top : null; look.bottom = 0x232d42; look.shoes = 0x3a2a1c; look.sleeves = 'long';
      look.hat = Math.random() < 0.75 ? 'hardhat' : null; look.hatColor = pick([0xe8c32a, 0xffffff, 0xff8a1a]);
      if (look.hat) look.hair = null;
      break;
    case 'clubwear': // night out
      look.top = pick([0x15151a, 0xff3aa8, 0x36d8ff, 0x8a3ae8, 0xe8e0d0]); look.bottom = pick([0x15151a, 0x232d42]); look.sleeves = Math.random() < 0.5 ? 'none' : 'short';
      look.jacket = Math.random() < 0.3 ? 0x15151a : null; look.shades = Math.random() < 0.25; look.accColor = pick([0xff3aa8, 0x36d8ff]);
      break;
  }
  return look;
}

/** role for an ordinary spawn from its look kind / district / hour (empty string = plain) */
export function autoRole(kind: LookKind, district: string, h: number): string {
  if (kind === 'business') return (h >= 11.5 && h < 14.5) || district === 'downtown' ? 'suit' : '';
  if (kind === 'worker' && (district === 'docks' || Math.random() < 0.4)) return 'hivis';
  if (kind === 'casual' && (h >= 21 || h < 4) && (district === 'neon') && Math.random() < 0.6) return 'clubwear';
  return '';
}
