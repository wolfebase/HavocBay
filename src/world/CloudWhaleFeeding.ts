/**
 * S676 — Cloud Whale Feeding: plankton at 400 metres.
 * Lunch only (12:00-14:00) the Cloud Kitchen's plankton cart on the
 * pavement at (-57, -94.5), 12.5 m off street z=-82, the whale pad
 * (-225, 264) and the Cloud Kitchen itself (resolved via its
 * debug(), falling back to the cart) offer a 4-minute feeding shift. Five
 * plankton points ring the live Cloud Whale (game.cloudWhale.position, never
 * rebuilt here); hold to work 1 s at a ground station to launch the single
 * bucket mesh on an arc to the current point. Each landed bucket pays
 * PAY.petty; a gust (40% per bucket) blows it away for a 10 s penalty.
 * Finishing all five pays PAY.gig, sets calm music, then hands the old
 * station back after 20 s. At rest a visitor sees only one sign and one
 * 3 m ring; the wood-and-canvas cart, bucket and 5 rings appear only
 * while feeding. One blip, one bucket, one 5-ring batch.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { props } from '../render/PropKit';
import type { MusicBus } from '../audio/MusicBus';

const CX = -57, CZ = -94.5; // pavement plankton cart, 12.5 m off street z=-82
const PAD_X = -225, PAD_Z = 264; // whale pad (CloudWhale.ts)
const START_H = 12, END_H = 14;
const FEED_SECS = 240, TARGETS = 5, RING_R = 48;
const FLIGHT_SECS = 2.6, GUST_CHANCE = 0.4, GUST_PENALTY = 10;
const NEAR = 600, CALM_HOLD = 20;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => tint(flat(new THREE.BoxGeometry(w, h, d).translate(x, y, z)), hex);
const cyl = (rt: number, rb: number, h: number, seg: number, x: number, y: number, z: number, hex: number) => tint(flat(new THREE.CylinderGeometry(rt, rb, h, seg).translate(x, y, z)), hex);
const ball = (r: number, x: number, y: number, z: number, hex: number, sy = 1) => { const g = new THREE.SphereGeometry(r, 12, 9); g.scale(1, sy, 1); return tint(flat(g.translate(x, y, z)), hex); };

interface Station { key: string; x: number; z: number; }

export class CloudWhaleFeeding implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private cartGroup = new THREE.Group(); // wood-and-canvas cart + bucket: run only
  private cartRing!: InstHandle;
  private rings!: InstBatch;
  private bucket: THREE.Mesh;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private stations: Station[] = [
    { key: 'cart', x: CX, z: CZ },
    { key: 'pad', x: PAD_X, z: PAD_Z },
    { key: 'kitchen', x: CX, z: CZ }, // replaced from cloudKitchen.debug() when present
  ];
  private hasKitchen = false;
  private kitchenAcc = 0;
  private feeding = false;
  private left = 0;
  private fed = 0;
  private targetIdx = 0;
  private flight: { t: number; from: THREE.Vector3 } | null = null;
  private blown: { t: number; pos: THREE.Vector3; vel: THREE.Vector3 } | null = null;
  private gustUntil = 0;
  private savedStation: string | null = null;
  private musicTouched = false;
  private restoreAt = -1;
  private blip = { x: CX, z: CZ, color: '#7be8ff', size: 10 };
  private tmp = new THREE.Vector3();
  private tmp2 = new THREE.Vector3();
  private whalePos = new THREE.Vector3(350, 125, 0);
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private scl = new THREE.Vector3();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).cloudWhaleFeeding = this;
    this.group.name = 'cloud-whale-feeding';
    this.cartGroup.name = 'cloud-whale-feeding-cart-run';
    this.cartGroup.visible = false;
    this.group.add(this.cartGroup);
    this.game.gfx.scene.add(this.group);
    this.buildCart();
    props.add(this.group, 'sign', { x: CX + 4.2, z: CZ + 1.8, rotY: -Math.PI / 4, text: 'WHALE FEEDING', color: 0x2f8f9a }); // the one sign at rest
    this.bucket = new THREE.Mesh(this.bucketGeometry(), mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.2 }));
    this.bucket.name = 'cloud-whale-feeding-bucket';
    this.bucket.castShadow = false;
    this.bucket.visible = false; // run only
    this.bucket.position.set(CX + 1.4, 1.05, CZ + 0.6);
    this.cartGroup.add(this.bucket);
    this.rings = inst.batch('ring', TARGETS, { owner: this.group, base: new THREE.Matrix4().makeScale(4, 4, 4) });
    this.rings.visible = false; // run only: shown while feeding, hidden again on end
    this.cartRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x7be8ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bdefff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private bucketGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [
      cyl(0.34, 0.26, 0.62, 12, 0, 0.31, 0, 0x1f8a8a),
      cyl(0.38, 0.38, 0.09, 12, 0, 0.64, 0, 0xd8a838),
      ball(0.3, 0, 0.66, 0, 0xffe98a, 0.45),
      tint(flat(new THREE.TorusGeometry(0.32, 0.04, 6, 14).rotateX(Math.PI / 2).translate(0, 0.62, 0)), 0x5a4632),
    ];
    return mergeGeometries(parts, false)!;
  }

  private buildCart() {
    const parts: THREE.BufferGeometry[] = [
      box(3.4, 0.18, 1.6, CX, 0.95, CZ, 0x8a5a2e),
      box(3.4, 0.5, 1.6, CX, 0.62, CZ, 0x9a6a34),
      box(0.9, 0.9, 0.9, CX - 1.2, 1.5, CZ, 0x9a6a34),
      box(0.9, 0.9, 0.9, CX + 0.1, 1.5, CZ, 0x7a5a36),
      box(0.9, 0.9, 0.9, CX + 1.4, 1.5, CZ, 0x8a5a2e),
      box(0.16, 2.6, 0.16, CX - 2.1, 1.3, CZ - 1.1, 0x5a4632),
      box(0.16, 2.6, 0.16, CX + 2.1, 1.3, CZ - 1.1, 0x5a4632),
      box(4.6, 0.16, 0.16, CX, 2.62, CZ - 1.1, 0x5a4632),
      box(4.4, 0.08, 2.0, CX, 2.62, CZ - 0.1, 0xf2e8d0), // canvas awning
      box(1.7, 0.9, 0.12, CX, 2.15, CZ - 1.16, 0xf2e8d0), // canvas back panel
      box(1.5, 0.1, 0.16, CX, 2.62, CZ - 1.24, 0x8a5a2e),
    ];
    for (const sx of [-1.4, 1.4]) for (const sz of [-0.6, 0.6]) parts.push(cyl(0.09, 0.09, 0.9, 6, CX + sx, 0.45, CZ + sz, 0x3a3f47));
    for (const s of [-1, 1]) parts.push(cyl(0.36, 0.36, 0.8, 12, CX + s * 2.5, 0.4, CZ + 1.2, s < 0 ? 0x5a4632 : 0x6b5a44)); // plain wooden barrels, no ball decoration
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.name = 'cloud-whale-feeding-cart';
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.cartGroup.add(mesh); // run only
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= START_H && h < END_H; }
  private music(): MusicBus | undefined { return (this.game as any).music as MusicBus | undefined; }
  private toast(big: string, small = '') { this.game.bus.emit('toast', { big, small }); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }
  private audio(path: string, x: number, z: number) {
    (this.game as any).audio?.play(path, { volume: 0.45, position: new THREE.Vector3(x, 2, z) });
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private refreshKitchen() {
    try {
      const d = (this.game as any).cloudKitchen?.debug?.() as { x?: unknown; z?: unknown } | undefined;
      if (d && typeof d.x === 'number' && typeof d.z === 'number') {
        const s = this.stations[2];
        if (s.x !== d.x || s.z !== d.z) { s.x = d.x; s.z = d.z; }
        this.hasKitchen = true;
      }
    } catch { /* kitchen not up yet: cart + pad still work */ }
  }

  private whale() {
    const w = (this.game as any).cloudWhale;
    const p = w?.position as THREE.Vector3 | undefined;
    if (p && Number.isFinite(p.x) && Number.isFinite(p.z)) { this.whalePos.copy(p); return; }
    const d = w?.debug?.() as { x?: unknown; z?: unknown } | undefined;
    if (d && typeof d.x === 'number' && typeof d.z === 'number') { this.whalePos.set(d.x, 125, d.z); return; }
    const a = (this.game.time / 360) * Math.PI * 2; // CloudWhale loop, 360 s, radius 350
    this.whalePos.set(Math.cos(a) * 350, 125 + Math.sin(a * 2 + 0.7) * 14, Math.sin(a) * 350);
  }

  private targetPos(i: number, out: THREE.Vector3): THREE.Vector3 {
    const a = (i / TARGETS) * Math.PI * 2 + this.game.time * 0.04;
    this.whale();
    return out.set(this.whalePos.x + Math.cos(a) * RING_R, this.whalePos.y - 14, this.whalePos.z + Math.sin(a) * RING_R);
  }

  private startFeeding() {
    if (this.feeding || this.game.player.vehicle || this.game.dead) return;
    this.feeding = true; this.left = FEED_SECS; this.fed = 0; this.targetIdx = 0;
    this.flight = null; this.blown = null; this.gustUntil = 0;
    const m = this.music();
    if (m?.available) { this.savedStation = m.station; this.musicTouched = true; m.setMood('calm'); }
    this.game.bus.emit('mission', { kind: 'start', id: 'cloud-whale-feeding', text: 'Feed the cloud whale - 5 plankton buckets' });
    this.toast('WHALE FEEDING', `5 plankton buckets for the whale - ${PAY.petty} dollars each, ${PAY.gig} dollars for all five`);
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', CX, CZ);
  }

  private dropBucket() {
    if (!this.feeding || this.flight || this.game.time < this.gustUntil) return;
    this.flight = { t: 0, from: this.tmp2.set(this.game.player.position.x, this.game.player.position.y + 1.5, this.game.player.position.z).clone() };
    this.audio('/assets/audio/kenney-interface-sounds/impact_001.ogg', this.flight.from.x, this.flight.from.z);
  }

  private restoreMusic() {
    if (!this.musicTouched) return;
    if (this.restoreAt > 0 && this.game.time < this.restoreAt) return;
    const m = this.music();
    if (m?.available) {
      if (this.savedStation) m.play(this.savedStation);
      else m.stop(1.5);
    }
    this.musicTouched = false; this.savedStation = null; this.restoreAt = -1;
  }

  private endFeeding(ok: boolean) {
    if (!this.feeding) return;
    this.feeding = false; this.flight = null; this.blown = null; this.gustUntil = 0;
    this.rings.visible = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'cloud-whale-feeding' });
    if (ok) {
      this.pay(PAY.gig, 'cloud whale feeding - all five buckets');
      const m = this.music();
      if (m?.available) { if (!this.musicTouched) this.savedStation = m.station; this.musicTouched = true; m.setMood('calm'); }
      this.restoreAt = this.game.time + CALM_HOLD;
      this.toast('WHALE FED', `All five buckets landed - ${PAY.gig} dollars and calm music for a while`);
    } else {
      this.restoreAt = -1;
      this.toast('FEEDING OVER', this.fed > 0 ? `Only ${this.fed} of 5 buckets landed - no gig payout` : 'The whale drifts on - no payout this time');
    }
    this.restoreMusic(); // no-op while restoreAt is in the future on a win
    this.setHud('');
  }

  busy(): boolean { return this.feeding; }

  update(dt: number) {
    this.restoreMusic();
    const cam = this.game.gfx.camera.position;
    const camCart = Math.hypot(cam.x - CX, cam.z - CZ);
    this.group.visible = camCart <= NEAR;
    this.cartRing.setVisible(camCart <= NEAR); // at rest: one sign + one 3 m ring
    this.cartGroup.visible = this.feeding && camCart <= NEAR; // cart + bucket run only
    this.bucket.visible = this.feeding;
    if (camCart > NEAR && !this.feeding) { this.rings.visible = false; this.setHud(''); return; }

    this.kitchenAcc += dt;
    if (this.kitchenAcc >= 1) { this.kitchenAcc = 0; this.refreshKitchen(); }

    const p = this.game.player.position;
    const open = this.inHours();
    const usable = (s: Station) => s.key !== 'kitchen' || this.hasKitchen;

    if (this.feeding) {
      this.left -= dt;
      if (this.left <= 0 || !open || this.game.dead) { this.endFeeding(false); return; }
      if (this.game.time < this.gustUntil) this.setHud(`GUST! Bucket blown away - ${Math.ceil(this.gustUntil - this.game.time)} s before the next drop - ${this.fed}/5 fed`);
      else if (this.flight) this.setHud(`Bucket on its way - ${this.fed}/5 fed - ${Math.ceil(this.left)} s left`);
      else this.setHud(`Feed the whale - hold to drop bucket ${this.fed + 1}/5 - +${PAY.petty} dollars - ${Math.ceil(this.left)} s left`);
      this.updateRingsAndBucket(dt);
      if (!this.feeding) return; // finishing the last bucket ends the shift inside
      if (this.game.time >= this.gustUntil && !this.flight && !this.game.player.vehicle && !this.game.dead) {
        for (const s of this.stations) {
          if (!usable(s)) continue;
          if (Math.hypot(p.x - s.x, p.z - s.z) < 5) {
            (this.game as any).interact?.offer({ id: `whale-bucket-${s.key}`, x: s.x, y: 1, z: s.z, r: 5, priority: 3, hold: 1,
              label: `Drop plankton bucket ${this.fed + 1}/5 - +${PAY.petty} dollars`, act: () => this.dropBucket() });
          }
        }
      }
      return;
    }

    // Idle: one blip at the cart, offers at every station in lunch hours.
    this.rings.visible = false; // run only
    if (camCart <= 150) { this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip); }
    if (!open) {
      this.setHud(Math.hypot(p.x - CX, p.z - CZ) < 8 ? `Plankton cart - whale feeding ${START_H}:00-${END_H}:00` : '');
      return;
    }
    this.setHud(Math.hypot(p.x - CX, p.z - CZ) < 8 ? `Whale feeding - 5 buckets, ${PAY.petty} dollars each, ${PAY.gig} dollars for all` : '');
    if (!this.game.player.vehicle && !this.game.dead) {
      for (const s of this.stations) {
        if (!usable(s)) continue;
        if (Math.hypot(p.x - s.x, p.z - s.z) < 5) {
          (this.game as any).interact?.offer({ id: `whale-feed-${s.key}`, x: s.x, y: 1, z: s.z, r: 5, priority: 3,
            label: `Start whale feeding - 5 buckets, finish ${PAY.gig} dollars`, act: () => this.startFeeding() });
        }
      }
    }
  }

  private updateRingsAndBucket(dt: number) {
    this.whale();
    const cam = this.game.gfx.camera.position;
    const nearWhale = Math.hypot(cam.x - this.whalePos.x, cam.z - this.whalePos.z) <= NEAR;
    this.rings.visible = nearWhale || Math.hypot(cam.x - CX, cam.z - CZ) <= NEAR;
    this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
    for (let i = 0; i < TARGETS; i++) {
      this.targetPos(i, this.tmp);
      this.scl.set(i === this.targetIdx ? 1.4 : 1, 1, 1);
      this.mat.compose(this.tmp, this.quat, this.scl);
      this.rings.setMatrixAt(i, this.mat);
      this.rings.setColorAt(i, this.col.setHex(i === this.targetIdx ? 0x7be8ff : i < this.fed ? 0x3cdc5a : 0x33617a));
    }
    // One blip: the current plankton point, ground-projected.
    this.targetPos(this.targetIdx, this.tmp);
    this.blip.x = this.tmp.x; this.blip.z = this.tmp.z;
    this.game.frameBlips.push(this.blip);

    if (this.flight) {
      const f = this.flight;
      f.t += dt / FLIGHT_SECS;
      this.targetPos(this.targetIdx, this.tmp);
      const k = Math.min(1, f.t);
      this.bucket.position.lerpVectors(f.from, this.tmp, k);
      this.bucket.position.y += Math.sin(k * Math.PI) * 18;
      this.bucket.rotation.x += dt * 6; this.bucket.rotation.z += dt * 3;
      this.bucket.visible = true;
      if (f.t >= 1) {
        this.flight = null;
        this.bucket.rotation.set(0, 0, 0);
        if (Math.random() < GUST_CHANCE) {
          const a = Math.random() * Math.PI * 2;
          this.blown = { t: 0, pos: this.tmp.clone(), vel: new THREE.Vector3(Math.cos(a) * 22, 5, Math.sin(a) * 22) };
          this.gustUntil = this.game.time + GUST_PENALTY;
          this.toast('GUST!', `Wind blew the bucket away - ${GUST_PENALTY} s before the next drop`);
        } else {
          this.fed++;
          this.targetIdx = Math.min(TARGETS - 1, this.fed);
          this.pay(PAY.petty, `cloud whale plankton bucket ${this.fed}`);
          this.toast(`BUCKET ${this.fed}/5`, `Plankton landed - +${PAY.petty} dollars`);
          this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', this.tmp.x, this.tmp.z);
          this.bucket.position.set(CX + 1.4, 1.05, CZ + 0.6);
          if (this.fed >= TARGETS) this.endFeeding(true);
        }
      }
      return;
    }
    if (this.blown) {
      const b = this.blown;
      b.t += dt;
      b.vel.y -= 9 * dt;
      b.pos.addScaledVector(b.vel, dt);
      this.bucket.position.copy(b.pos);
      this.bucket.rotation.x += dt * 9;
      if (b.t > 1.4 || b.pos.y < 0.4) { this.blown = null; this.bucket.position.set(CX + 1.4, 1.05, CZ + 0.6); this.bucket.rotation.set(0, 0, 0); }
    }
  }

  debug() {
    return {
      active: this.feeding || this.inHours(), visible: this.group.visible,
      feeding: this.feeding, fed: this.fed, target: this.targetIdx,
      left: this.feeding ? Math.ceil(this.left) : 0,
      gust: this.feeding ? Math.max(0, this.gustUntil - this.game.time) : 0,
      inFlight: !!this.flight, kitchen: this.hasKitchen,
      whaleX: +this.whalePos.x.toFixed(1), whaleY: +this.whalePos.y.toFixed(1), whaleZ: +this.whalePos.z.toFixed(1),
      x: CX, z: CZ, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  dispose() {
    this.disposed = true;
    if (this.feeding) { this.feeding = false; this.flight = null; this.blown = null; }
    this.restoreAt = -1; this.restoreMusic();
    this.setHud(''); this.hud?.remove(); this.hud = null;
    this.cartRing.remove(); this.rings.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).cloudWhaleFeeding;
  }
}
