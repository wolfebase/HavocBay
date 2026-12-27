/**
 * The North Row: a paved lane between the two rows of rooms north of the ring road. The first row (z about -520) has
 * its doors on the north side, the second row (z -559) on the south side. Each part ends at a North Spur road.
 * One mesh per part on the shared material, and shared lamps. The lane is 6 cm high, so it needs no collider.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { DressKit, sharedDressMaterial } from './DressKit';
import { props } from '../render/PropKit';

const Z0 = -549, Z1 = -532, MID = (Z0 + Z1) / 2;
/** from x, to x, and the x of the doors in the first row (null: that door is on the other side) */
const PARTS: { a: number; b: number; doors: number[] }[] = [
  { a: -208, b: -87.6, doors: [-190, -153] },
  { a: 58, b: 158.4, doors: [102, 137] },
  { a: 169.6, b: 404.4, doors: [208, 244, 280, 316, 352, 386] },
];
const PAVE = 0x6d6a68, EDGE = 0xb7b0a2, LINE = 0xd8d2c0;

export class NorthRow implements System {
  private group = new THREE.Group();
  constructor(private game: Game) {
    this.group.name = 'north-row';
    for (const { a, b, doors } of PARTS) {
      const k = new DressKit(100000), w = b - a, cx = (a + b) / 2;
      k.box(cx, -0.1, MID, w, 0.16, Z1 - Z0 - 5, PAVE);
      for (const z of [Z0 + 1.25, Z1 - 1.25]) k.box(cx, -0.1, z, w, 0.2, 2.5, EDGE); // footways, 4 cm higher
      for (let x = a + 5; x < b - 3; x += 8) k.box(x, 0, MID, 3, 0.075, 0.14, LINE);
      for (const x of doors) for (let i = -2; i <= 2; i++) k.box(x + i * 0.9, 0, MID, 0.5, 0.078, Z1 - Z0 - 5.6, LINE); // a crossing at each door
      k.flush(this.group, 'north-row', sharedDressMaterial(), 420, false);
      for (let x = a + 12, i = 0; x < b - 6; x += 30, i++) props.add(this.group, 'lamp', { x, y: 0.1, z: i % 2 ? Z0 + 0.7 : Z1 - 0.7 });
    }
    game.gfx.scene.add(this.group);
  }
  update() { /* nothing moves here */ }
  dispose() { this.game.gfx.scene.remove(this.group); }
}
