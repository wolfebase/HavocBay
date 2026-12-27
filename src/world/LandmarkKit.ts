import RAPIER from '@dimforge/rapier3d-compat';
import type { DressKit } from './DressKit';

/**
 * Tiny builder for landmark set-pieces: vertex-coloured boxes / prisms into the shared StreetDress chunk kits
 * (k: detail, no shadows; e: shadow casters; f: far kit for tall silhouettes) + matching cuboid / cylinder colliders.
 * Local frame: (a, b) offsets rotated by `yaw` around the origin (ox, oz); local +b = facing direction.
 */
export type KitSel = 'k' | 'e' | 'f';
export interface BoxOpt { kit?: KitSel; s?: boolean; glow?: number; pitch?: number; roll?: number }

export class LKit {
  ox = 0; oz = 0; oy = 0; yaw = 0; private cs = 1; private sn = 0;
  colliders = 0;
  constructor(public k: DressKit, public e: DressKit, public f: DressKit, public world: RAPIER.World) {}

  /** set the local frame (origin + yaw; +b axis points along (sin yaw, cos yaw)) */
  at(ox: number, oy: number, oz: number, yaw = 0) { this.ox = ox; this.oy = oy; this.oz = oz; this.yaw = yaw; this.cs = Math.cos(yaw); this.sn = Math.sin(yaw); return this; }
  /** local (a across, b forward) -> world xz */
  P(a: number, b: number): [number, number] { return [this.ox + a * this.cs + b * this.sn, this.oz - a * this.sn + b * this.cs]; }
  private kit(s?: KitSel) { return s === 'k' ? this.k : s === 'f' ? this.f : this.e; }

  /** box standing on local height y: w across (a), h, d forward (b); extra yaw dy; solid unless s === false */
  box(a: number, y: number, b: number, w: number, h: number, d: number, c: number, dy = 0, o: BoxOpt = {}) {
    const [x, z] = this.P(a, b), yaw = this.yaw + dy;
    this.kit(o.kit).boxC(x, this.oy + y + h / 2, z, w, h, d, c, yaw, o.pitch ?? 0, o.roll ?? 0, o.glow ?? 0);
    if (o.s !== false && !o.glow) this.col(x, this.oy + y + h / 2, z, w / 2, h / 2, d / 2, yaw, o.pitch ?? 0, o.roll ?? 0);
  }
  /** visual-only box */
  vis(a: number, y: number, b: number, w: number, h: number, d: number, c: number, dy = 0, o: BoxOpt = {}) { this.box(a, y, b, w, h, d, c, dy, { ...o, s: false }); }
  /** glowing (emissive at night) visual box */
  glow(a: number, y: number, b: number, w: number, h: number, d: number, c: number, g = 1, dy = 0, kit: KitSel = 'k') { this.box(a, y, b, w, h, d, c, dy, { kit, s: false, glow: g }); }
  /** vertical prism; collider cylinder when solid */
  cyl(a: number, y: number, b: number, r: number, h: number, c: number, segs = 10, o: BoxOpt = {}) {
    const [x, z] = this.P(a, b);
    this.kit(o.kit).prism(x, this.oy + y, z, r, h, c, segs, o.glow ?? 0);
    if (o.s !== false && !o.glow && r > 0.04) { this.world.createCollider(RAPIER.ColliderDesc.cylinder(h / 2, r).setTranslation(x, this.oy + y + h / 2, z)); this.colliders++; }
  }
  /** stepped cone (roofs, tank tops): n tiers from r0 to r1 over height h */
  cone(a: number, y: number, b: number, r0: number, r1: number, h: number, n: number, c: number, segs = 12, kit: KitSel = 'e') {
    for (let i = 0; i < n; i++) this.cyl(a, y + (h * i) / n, b, r0 + ((r1 - r0) * i) / Math.max(1, n - 1), h / n, c, segs, { kit, s: false });
  }
  lump(a: number, y: number, b: number, rx: number, ry: number, rz: number, c: number, kit: KitSel = 'k') { const [x, z] = this.P(a, b); this.kit(kit).lump(x, this.oy + y, z, rx, ry, rz, c, this.yaw); }
  /** collider only at local (a, b), centre height yc above the frame origin, extra yaw dy */
  colL(a: number, yc: number, b: number, hx: number, hy: number, hz: number, dy = 0) { const [x, z] = this.P(a, b); this.col(x, this.oy + yc, z, hx, hy, hz, this.yaw + dy); }
  /** collider only (centre y absolute) */
  col(x: number, y: number, z: number, hx: number, hy: number, hz: number, yaw = 0, pitch = 0, roll = 0) {
    const d = RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z);
    if (yaw || pitch || roll) {
      // Euler YXZ (yaw, pitch, roll) -> quaternion (matches DressKit.boxC)
      const c1 = Math.cos(yaw / 2), s1 = Math.sin(yaw / 2), c2 = Math.cos(pitch / 2), s2 = Math.sin(pitch / 2), c3 = Math.cos(roll / 2), s3 = Math.sin(roll / 2);
      d.setRotation({ x: s2 * c1 * c3 + c2 * s1 * s3, y: c2 * s1 * c3 - s2 * c1 * s3, z: c2 * c1 * s3 - s2 * s1 * c3, w: c2 * c1 * c3 + s2 * s1 * s3 });
    }
    this.world.createCollider(d); this.colliders++;
  }
}
