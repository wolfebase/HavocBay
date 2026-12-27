import * as THREE from 'three';
import type { Game } from '../core/Game';
import { bridgeDeckAt } from '../world/IslandLayout';
import { beamCalm, IDLE_FAR, IDLE_H, IDLE_R, idleFade } from '../render/BeamCalm';

const CAP = 64;
export type MarkerKind = 'beam' | 'chevron' | 'ring';
/** ring: a vertical sky gate (torus) of `radius` facing `yaw` (0 = gate normal along +Z), centred at y */
export interface MarkerOpts { /** a start point nobody has taken yet: thin, short and only near the player (BeamCalm) */ idle?: boolean; color: string | number; height?: number; radius?: number; kind?: MarkerKind; y?: number; yaw?: number; follow?: () => { x: number; y: number; z: number } | null; }

interface Entry { x: number; y: number; z: number; color: THREE.Color; height: number; radius: number; kind: MarkerKind; yaw: number; follow?: MarkerOpts['follow']; phase: number; fade: number; idle: boolean; }

function gradientTex(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 4; c.height = 128;
  const x = c.getContext('2d')!;
  const g = x.createLinearGradient(0, 0, 0, 128);
  g.addColorStop(0, 'rgba(255,255,255,0)');
  g.addColorStop(0.55, 'rgba(255,255,255,0.22)');
  g.addColorStop(0.9, 'rgba(255,255,255,0.75)');
  g.addColorStop(1, 'rgba(255,255,255,1)');
  x.fillStyle = g; x.fillRect(0, 0, 4, 128);
  const t = new THREE.CanvasTexture(c);
  return t;
}

/**
 * Instanced world markers: tall additive light beams + pulsing ground rings (mission givers, checkpoints) and
 * bobbing chevrons over targets. Three draw calls total, no per-frame allocation.
 */
export class Markers {
  private beam: THREE.InstancedMesh;
  private core: THREE.InstancedMesh;
  private ring: THREE.InstancedMesh;
  private chev: THREE.InstancedMesh;
  private gate: THREE.InstancedMesh;
  private slots: (Entry | null)[] = new Array(CAP).fill(null);
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private s = new THREE.Vector3();
  private p = new THREE.Vector3();
  private zero = new THREE.Matrix4().makeScale(0, 0, 0);
  private up = new THREE.Vector3(0, 1, 0);
  private tc = new THREE.Color();

  constructor(private game: Game) {
    const beamGeo = new THREE.CylinderGeometry(1, 1, 1, 28, 1, true).translate(0, 0.5, 0);
    const alpha = gradientTex();
    const mk = (opacity: number, map?: THREE.Texture) => new THREE.MeshBasicMaterial({
      color: 0xffffff, alphaMap: map ?? alpha, transparent: true, opacity, blending: THREE.AdditiveBlending,
      depthWrite: false, side: THREE.DoubleSide, fog: false,
    });
    this.beam = new THREE.InstancedMesh(beamGeo, mk(0.5), CAP);
    this.core = new THREE.InstancedMesh(beamGeo, mk(0.9), CAP);
    // thin flat annulus (real geometry, no textured quad: reads as a ring from any angle, never as a solid pad)
    const ringGeo = new THREE.RingGeometry(0.88, 1, 48).rotateX(-Math.PI / 2);
    const ringMat = mk(0.55);
    ringMat.alphaMap = null;
    this.ring = new THREE.InstancedMesh(ringGeo, ringMat, CAP);
    const chevGeo = new THREE.ConeGeometry(0.55, 1.1, 4).rotateX(Math.PI);
    this.chev = new THREE.InstancedMesh(chevGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, fog: false }), CAP);
    this.gate = new THREE.InstancedMesh(new THREE.TorusGeometry(1, 0.075, 10, 56), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, fog: false, transparent: true, opacity: 0.92, blending: THREE.AdditiveBlending, depthWrite: false }), CAP);
    this.gate.userData.noLod = true;
    const white = new THREE.Color(1, 1, 1);
    for (const im of this.all) {
      for (let i = 0; i < CAP; i++) { im.setMatrixAt(i, this.zero); im.setColorAt(i, white); }
      im.frustumCulled = false; im.userData.ride = true; // a job's marker shows inside closed rooms too (InteriorCull.ts)
      im.renderOrder = 3;
      game.gfx.scene.add(im);
    }
  }

  add(x: number, z: number, o: MarkerOpts): number {
    const i = this.slots.indexOf(null);
    if (i < 0) return -1;
    const e: Entry = { x, y: o.y ?? this.ground(x, z), z, color: new THREE.Color(o.color), height: o.height ?? 60, radius: o.radius ?? 2.4, kind: o.kind ?? 'beam', yaw: o.yaw ?? 0, follow: o.follow, phase: Math.random() * 6, fade: 1, idle: beamCalm && !!o.idle };
    this.slots[i] = e;
    const c = e.color;
    if (e.kind === 'beam') {
      this.beam.setColorAt(i, c);
      this.core.setColorAt(i, this.tc.setRGB(c.r * 0.6 + 0.4, c.g * 0.6 + 0.4, c.b * 0.6 + 0.4));
      this.ring.setColorAt(i, c);
      for (const im of [this.beam, this.core, this.ring]) im.instanceColor!.needsUpdate = true;
    } else this.setColor(i, o.color);
    return i;
  }

  /** ground height for markers: flat city slab inside the grid, terrain / road height in the outskirts */
  private ground(x: number, z: number) { const deck = (this.game as any).boats?.active ? null : bridgeDeckAt(x, z); if (deck !== null) return deck + 0.08; return Math.max(Math.abs(x), Math.abs(z)) < 505 ? 0.08 : Math.max(0, this.game.city.heightAt(x, z)) + 0.08; }

  setRadius(id: number, radius: number) { const e = this.slots[id]; if (e) e.radius = radius; }

  /** recolour a chevron / ring (e.g. highlight the next sky gate) */
  setColor(id: number, color: string | number) {
    const e = this.slots[id];
    if (!e) return;
    e.color.set(color);
    const c = e.color, im = e.kind === 'ring' ? this.gate : e.kind === 'chevron' ? this.chev : null;
    if (!im) return;
    im.setColorAt(id, this.tc.setRGB(c.r * 1.6, c.g * 1.6, c.b * 1.6));
    im.instanceColor!.needsUpdate = true;
  }

  private get all() { return [this.beam, this.core, this.ring, this.chev, this.gate]; }

  move(id: number, x: number, z: number, y?: number) {
    const e = this.slots[id];
    if (!e) return;
    e.x = x; e.z = z;
    e.y = y ?? (e.kind === 'beam' ? this.ground(x, z) : e.y);
  }

  /** a start point becomes the one the player is sent to (full beam), or an ordinary one again */
  idle(id: number, on: boolean) { const e = this.slots[id]; if (e) e.idle = on; }

  remove(id: number) {
    if (id < 0 || !this.slots[id]) return;
    this.slots[id] = null;
    for (const im of this.all) { im.setMatrixAt(id, this.zero); im.instanceMatrix.needsUpdate = true; }
  }

  clear() { for (let i = 0; i < CAP; i++) if (this.slots[i]) this.remove(i); }

  /**
   * Near-camera fade for beams: additive, so dimming the instance colour fades it. 0 within 7 m of the beam column,
   * 1 beyond 16 m (the person who gives the job stands beside it); the ring on the ground 4 to 12 m. Stops a beam the camera sits inside (rooftop starts, following a target) from hazing the screen.
   */
  private beamFade(i: number, e: Entry, cam: THREE.Vector3) {
    const top = e.y + e.height;
    const d = cam.y < e.y ? Math.hypot(cam.x - e.x, cam.y - e.y, cam.z - e.z) : cam.y > top ? Math.hypot(cam.x - e.x, cam.y - top, cam.z - e.z) : Math.hypot(cam.x - e.x, cam.z - e.z);
    const f = e.idle ? idleFade(d) : Math.max(0, Math.min(1, (d - 4) / 12)), k = e.idle ? f : Math.max(0, f * 12 - 3) / 9;
    if (Math.abs(f - e.fade) < 0.02 && f !== 0 && f !== 1) return;
    if (f === e.fade) return;
    e.fade = f;
    const c = e.color;
    this.beam.setColorAt(i, this.tc.setRGB(c.r * k, c.g * k, c.b * k));
    this.core.setColorAt(i, this.tc.setRGB((c.r * 0.6 + 0.4) * k, (c.g * 0.6 + 0.4) * k, (c.b * 0.6 + 0.4) * k));
    const kr = e.idle ? Math.max(0, Math.min(0.4, (IDLE_FAR - d) / 15)) : Math.min(1, f * 1.5);
    this.ring.setColorAt(i, this.tc.setRGB(c.r * kr, c.g * kr, c.b * kr));
    for (const im of [this.beam, this.core, this.ring]) im.instanceColor!.needsUpdate = true;
  }

  update() {
    const t = this.game.time, cam = this.game.gfx.camera.position;
    const { m, q, s, p, zero } = this;
    let any = false;
    for (let i = 0; i < CAP; i++) {
      const e = this.slots[i];
      if (!e) continue;
      any = true;
      if (e.follow) { const f = e.follow(); if (f) { e.x = f.x; e.y = f.y; e.z = f.z; } }
      if (e.kind === 'beam') {
        this.beamFade(i, e, cam);
        // clamp the on-screen width: never wider than ~1/4 of the camera distance
        const dc = Math.hypot(cam.x - e.x, cam.z - e.z), rad = Math.min(e.radius, Math.max(0.3, dc * 0.25));
        const pulse = 1 + Math.sin(t * 3 + e.phase) * 0.08;
        m.compose(p.set(e.x, e.y, e.z), q.identity(), s.set(rad * 0.55 * pulse, e.height, rad * 0.55 * pulse));
        if (e.idle) m.compose(p, q, s.set(IDLE_R, Math.min(IDLE_H, e.height), IDLE_R));
        this.beam.setMatrixAt(i, e.idle && e.fade <= 0 ? zero : m);
        m.compose(p, q, s.set(rad * 0.16, e.height * 0.85, rad * 0.16));
        this.core.setMatrixAt(i, e.idle ? zero : m);
        const rp = e.idle ? Math.min(1, 1.2 / e.radius) : 1 + ((t * 0.7 + e.phase) % 1) * 0.35; // nobody has taken it yet: a small still ring
        m.compose(p.set(e.x, e.y + 0.05, e.z), q.setFromAxisAngle(this.up, t * 0.6), s.set(e.radius * rp, 1, e.radius * rp));
        this.ring.setMatrixAt(i, m);
        this.chev.setMatrixAt(i, zero); this.gate.setMatrixAt(i, zero);
      } else if (e.kind === 'ring') {
        const pulse = e.radius * (1 + Math.sin(t * 2.5 + e.phase) * 0.04);
        m.compose(p.set(e.x, e.y, e.z), q.setFromAxisAngle(this.up, e.yaw), s.setScalar(pulse));
        this.gate.setMatrixAt(i, m);
        this.beam.setMatrixAt(i, zero); this.core.setMatrixAt(i, zero); this.ring.setMatrixAt(i, zero); this.chev.setMatrixAt(i, zero);
      } else {
        // chevrons shrink away when the camera is right on top of them (opaque: can't fade)
        const dc = Math.hypot(cam.x - e.x, cam.y - e.y, cam.z - e.z), k = Math.max(0, Math.min(1, (dc - 2) / 6));
        m.compose(p.set(e.x, e.y + 0.35 * Math.sin(t * 4 + e.phase), e.z), q.setFromAxisAngle(this.up, t * 2.2), s.setScalar((e.radius / 2.4) * k));
        this.chev.setMatrixAt(i, m);
        this.beam.setMatrixAt(i, zero); this.core.setMatrixAt(i, zero); this.ring.setMatrixAt(i, zero); this.gate.setMatrixAt(i, zero);
      }
    }
    if (any) for (const im of this.all) im.instanceMatrix.needsUpdate = true;
  }
}
