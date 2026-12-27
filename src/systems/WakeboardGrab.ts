/**
 * S3711 - Wakeboard Grab, rebuilt: a rusted wake jetty on the quay at (-630, 45).
 * The wake is the window - a grab only locks while the teal wake crest passes
 * under the board. Grab on the crest top and it locks; grab on the drop and
 * you wipe out (-10 s). 4 crest grabs in 5 minutes pay PAY.gig, 10:00-18:00.
 * The crest and the jetty wake-lamp share one unique emissive material, so
 * the lamp pulses exactly when the crest is ripe. Boat works the real sea
 * off the quay (x -747..-677, z 45); no fake water disc.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -630, CZ = 45; // quay stall / jetty centre
const BX = -700, BZ = 45; // sea line the boat works
const NEAR = 300, RUN_S = 300, GOAL = 4;
const X_MIN = -747, X_MAX = -677, TRAIL = 9;
const CREST_DUR = 2.6, WIN_LO = 0.45, WIN_HI = 0.78;
const CREST_W = 2.4;
const _m = new THREE.Matrix4();

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry { return g.index ? g.toNonIndexed() : g; }
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const p = g.attributes.position as THREE.BufferAttribute, c = new THREE.Color(hex), a = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}

export class WakeboardGrab implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // jetty / boat / crest / rider / board: run only, BOARD sign + ring stay at rest
  private boat!: THREE.Mesh;
  private rider!: THREE.Group;
  private board!: THREE.Mesh;
  private crestMesh!: THREE.Mesh;
  private lampHead!: THREE.Mesh;
  private wakeMat!: THREE.MeshStandardMaterial;
  private startRing: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private gy = 0;
  private waterY = -0.6;
  private geos: THREE.BufferGeometry[] = [];
  private boatX = BX - 20;
  private dir = 1;
  private heading = Math.PI / 2;
  private lat = 0;
  private crestLat = 0;
  private runT = 0;
  private timeLeft = RUN_S;
  private grabs = 0;
  private crestT = 3;
  private crestPhase = -1;
  private missed = false;
  private lockedT = 0;
  private wipeT = 0;
  private sway = 0;
  private windS = 2;
  private windA = 0.6;

  constructor(private game: Game) {
    (game as any).wakeboardGrab = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat */ }
    try { const w = game.city.waterLevel(BX, BZ); if (typeof w === 'number' && Number.isFinite(w)) this.waterY = w; } catch { /* sea level stands */ }
    this.group.name = 'wakeboard-grab';
    this.group.userData.hero = true;
    this.group.add(this.runGroup);
    this.runGroup.visible = false;
    this.build();
    this.startRing = inst.add('ring', { x: CX, y: this.gy + 0.08, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.game.gfx.scene.add(this.group);
    try {
      const hud = document.createElement('div');
      hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(hud);
      this.hud = hud;
    } catch { /* hud optional */ }
    this.registerPhone();
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }
  busy(): boolean { return this.active; }
  private inWindow(): boolean { return this.crestPhase >= WIN_LO && this.crestPhase <= WIN_HI; }
  private onCrest(): boolean { const w = this.rainOn() ? CREST_W - 0.5 : CREST_W; return Math.abs(this.lat - this.crestLat) <= w; }
  private rainOn(): boolean { try { return ((this.game as any).weather?.cur?.rain ?? 0) > 0.4; } catch { return false; } }

  private build() {
    // Exactly 6 PropKit props, all on the quay strip (x -645..-620).
    props.add(this.group, 'sign', { x: CX - 3, y: this.gy, z: CZ + 4, rotY: Math.PI / 2, text: 'BOARD', color: 0x2fd8c8 });
    props.add(this.runGroup, 'stall', { x: CX + 9, y: this.gy, z: CZ - 4, rotY: -Math.PI / 2, text: 'WAKE GRAB', color: 0x2fd8c8 });
    props.add(this.runGroup, 'lamp', { x: CX + 6, y: this.gy, z: CZ + 6 });
    props.add(this.runGroup, 'crates', { x: CX + 11, y: this.gy, z: CZ + 5, rotY: 0.3 });
    props.add(this.runGroup, 'cones', { x: CX + 4, y: this.gy, z: CZ - 8, rotY: Math.PI / 2 });
    props.add(this.runGroup, 'floodlight', { x: CX - 12, y: this.gy, z: CZ + 6, rotY: Math.PI / 2, color: 0x2fd8c8 });

    // Rusted jetty: one merged, vertex-coloured mesh - deck, posts, rails,
    // weathered ramp up to the quay, rust trim and the wake-lamp pole.
    const parts: THREE.BufferGeometry[] = [];
    const deck = flat(new THREE.BoxGeometry(14, 0.25, 3.2)); deck.translate(-641, 0.55, CZ); parts.push(tint(deck, 0x6b4f33));
    for (let i = 0; i < 6; i++) { // plank seams, darker
      const seam = flat(new THREE.BoxGeometry(0.12, 0.27, 3.2)); seam.translate(-647.5 + i * 2.5, 0.55, CZ); parts.push(tint(seam, 0x4a3620));
    }
    for (let i = 0; i < 4; i++) for (const sz of [-1.4, 1.4]) { // posts into the water
      const post = flat(new THREE.BoxGeometry(0.35, 1.6, 0.35)); post.translate(-646.5 + i * 3.6, -0.25, CZ + sz); parts.push(tint(post, 0x3d2c1c));
    }
    for (const sz of [-1.55, 1.55]) { // rails
      const rail = flat(new THREE.BoxGeometry(14, 0.12, 0.12)); rail.translate(-641, 1.25, CZ + sz); parts.push(tint(rail, 0x59391f));
      for (let i = 0; i < 5; i++) { const leg = flat(new THREE.BoxGeometry(0.12, 0.7, 0.12)); leg.translate(-647 + i * 3, 0.9, CZ + sz); parts.push(tint(leg, 0x59391f)); }
    }
    const ramp = flat(new THREE.BoxGeometry(3.6, 0.18, 2.6)); ramp.rotateZ(0.16); ramp.translate(-632.6, 0.35, CZ); parts.push(tint(ramp, 0x8a6a42)); // weathered ramp
    const trim = flat(new THREE.BoxGeometry(14.2, 0.12, 3.4)); trim.translate(-641, 0.44, CZ); parts.push(tint(trim, 0x9a5a28)); // rust trim
    const pole = flat(new THREE.CylinderGeometry(0.07, 0.09, 2.4, 8)); pole.translate(-647, 1.75, CZ); parts.push(tint(pole, 0x2e3a42));
    const jGeo = mergeGeometries(parts, false); parts.forEach((p) => p.dispose());
    if (jGeo) {
      this.geos.push(jGeo);
      const jetty = new THREE.Mesh(jGeo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.1 }));
      jetty.castShadow = false; jetty.userData.hero = true; this.runGroup.add(jetty);
    }
    // Wake lamp head + crest wave share ONE unique emissive teal material.
    this.wakeMat = mats.unique({ color: 0x0d3a38, emissive: 0x2fd8c8, emissiveIntensity: 0.5, roughness: 0.35 });
    const lampGeo = flat(new THREE.SphereGeometry(0.28, 10, 8)); this.geos.push(lampGeo);
    this.lampHead = new THREE.Mesh(lampGeo, this.wakeMat);
    this.lampHead.position.set(-647, 3.05, CZ); this.lampHead.castShadow = false; this.lampHead.userData.hero = true;
    this.runGroup.add(this.lampHead);

    // Crest wave: spine + two fins, one mesh, same wake material.
    const cp: THREE.BufferGeometry[] = [];
    const spine = flat(new THREE.BoxGeometry(0.55, 0.5, 9)); spine.translate(0, 0.25, -4.5); cp.push(spine);
    const finL = flat(new THREE.BoxGeometry(0.4, 0.42, 5)); finL.rotateY(0.5); finL.translate(1.6, 0.2, -5); cp.push(finL);
    const finR = flat(new THREE.BoxGeometry(0.4, 0.42, 5)); finR.rotateY(-0.5); finR.translate(-1.6, 0.2, -5); cp.push(finR);
    const cGeo = mergeGeometries(cp, false); cp.forEach((p) => p.dispose());
    if (cGeo) {
      this.geos.push(cGeo);
      this.crestMesh = new THREE.Mesh(cGeo, this.wakeMat);
      this.crestMesh.castShadow = false; this.crestMesh.userData.hero = true; this.runGroup.add(this.crestMesh);
    }

    // Boat: hull, bow, deck, cabin, windshield - one merged mesh.
    const bp: THREE.BufferGeometry[] = [];
    const hull = flat(new THREE.BoxGeometry(2.2, 0.7, 7)); hull.translate(0, 0.35, 0); bp.push(tint(hull, 0x1f7a5a));
    const bow = flat(new THREE.ConeGeometry(1.1, 1.8, 4)); bow.rotateX(Math.PI / 2); bow.translate(0, 0.35, 4.2); bp.push(tint(bow, 0x1f7a5a));
    const deckB = flat(new THREE.BoxGeometry(1.9, 0.18, 5.6)); deckB.translate(0, 0.78, -0.4); bp.push(tint(deckB, 0xf2f2ea));
    const cabin = flat(new THREE.BoxGeometry(1.4, 0.9, 1.8)); cabin.translate(0, 1.35, -1.2); bp.push(tint(cabin, 0xffffff));
    const shield = flat(new THREE.BoxGeometry(1.3, 0.5, 0.1)); shield.translate(0, 1.45, -0.28); bp.push(tint(shield, 0x2fd8c8));
    const bGeo = mergeGeometries(bp, false); bp.forEach((p) => p.dispose());
    if (bGeo) {
      this.geos.push(bGeo);
      this.boat = new THREE.Mesh(bGeo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.15 }));
      this.boat.castShadow = false; this.boat.userData.hero = true; this.runGroup.add(this.boat);
    }

    // Rider: body, head, helmet, legs - merged. Board separate so a grab can tilt it.
    const rp: THREE.BufferGeometry[] = [];
    const torso = flat(new THREE.BoxGeometry(0.55, 0.8, 0.35)); torso.translate(0, 1.15, 0); rp.push(tint(torso, 0xff9f2f));
    const head = flat(new THREE.SphereGeometry(0.22, 10, 8)); head.translate(0, 1.75, 0); rp.push(tint(head, 0xe8b58a));
    const helm = flat(new THREE.SphereGeometry(0.26, 10, 6, 0, Math.PI * 2, 0, 1.2)); helm.translate(0, 1.78, 0); rp.push(tint(helm, 0xffd23f));
    const legL = flat(new THREE.BoxGeometry(0.16, 0.8, 0.16)); legL.translate(-0.14, 0.4, 0); rp.push(tint(legL, 0x24344d));
    const legR = flat(new THREE.BoxGeometry(0.16, 0.8, 0.16)); legR.translate(0.14, 0.4, 0); rp.push(tint(legR, 0x24344d));
    const rGeo = mergeGeometries(rp, false); rp.forEach((p) => p.dispose());
    this.rider = new THREE.Group(); this.rider.userData.hero = true; this.rider.visible = false;
    if (rGeo) {
      this.geos.push(rGeo);
      const mesh = new THREE.Mesh(rGeo, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.castShadow = false; this.rider.add(mesh);
    }
    const bGeo2 = flat(new THREE.BoxGeometry(0.22, 0.06, 2.6)); this.geos.push(bGeo2);
    this.board = new THREE.Mesh(bGeo2, mats.std({ color: 0xff5a2a, roughness: 0.4, metalness: 0.2 }));
    this.board.position.y = 0.03; this.board.castShadow = false;
    this.rider.add(this.board);
    this.runGroup.add(this.rider);
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'wakeboard-grab', name: 'WAKE GRAB', glyph: 'W', bg: '#ff9f2f',
      rows: () => [
        { t: 'Wakeboard Grab', s: this.active ? `Grab ${this.grabs}/${GOAL} - ${Math.ceil(Math.max(0, this.timeLeft))}s left` : this.open() ? `Open 10:00-18:00 - 4 crest grabs pays ${PAY.gig} dollars` : 'Closed - opens 10:00', c: '#ffd23f' },
        { t: 'Start a run', s: this.active ? 'Already riding' : `${PAY.gig} dollars`, act: () => this.start() },
      ],
    });
  }

  private windSample() {
    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    if (w) { const s = Math.hypot(w.x, w.z); if (s > 0.05) { this.windA = Math.atan2(w.z, w.x); this.windS = Math.min(7, Math.max(1, s)); } }
    else this.windS = 2.5 + Math.sin(this.game.time * 0.05) * 1.2;
  }

  start() {
    if (this.disposed || this.active || !this.open() || this.game.dead) return;
    this.active = true; this.runGroup.visible = true; this.runT = 0; this.timeLeft = RUN_S; this.grabs = 0;
    this.lat = 0; this.crestT = 2.5; this.crestPhase = -1; this.missed = false; this.lockedT = 0; this.wipeT = 0;
    this.windSample();
    this.game.bus.emit('mission', { kind: 'start', id: 'wakeboard-grab', text: 'Grab 4 wakeboard crests' });
    this.game.hud.toast('WAKEBOARD GRAB', `Grab on the crest top - ${PAY.gig} dollars for 4`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 1, CZ) }); } catch { /* no audio */ }
  }
  stop() { if (this.active) this.finish(false, 'Run called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private finish(win: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.crestPhase = -1; this.lockedT = 0; this.runGroup.visible = false;
    if (this.rider) this.rider.visible = false;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'wakeboard grab' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'wakeboard-grab' });
      this.game.hud.toast('ALL 4 GRABS LANDED', `+${PAY.gig} dollars`);
    } else {
      const pay = this.grabs * 50;
      if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'wakeboard grabs' });
      this.game.bus.emit('mission', { kind: 'fail', id: 'wakeboard-grab' });
      this.game.hud.toast('RUN OVER', `${why} - ${this.grabs}/${GOAL} grabs${pay ? `, +${pay} dollars` : ''}`);
    }
    this.setHud('');
  }

  private grab() {
    if (!this.active || this.lockedT > 0 || this.wipeT > 0) return;
    if (this.crestPhase < 0) { this.game.hud.toast('NO CREST', 'Wait for the crest to rise'); return; }
    if (this.crestPhase < WIN_LO) { this.game.hud.toast('TOO EARLY', 'Wait for the crest top'); return; }
    if (this.crestPhase > WIN_HI) {
      this.wipeT = 2; this.timeLeft -= 10; this.crestPhase = -1;
      this.game.hud.toast('LATE GRAB - WIPEOUT', '-10 s - grab on the crest, not the drop');
      try { this.game.bus.emit('splash', { position: new THREE.Vector3(this.boatX, this.waterY, BZ), speed: -3 }); } catch { /* no splash */ }
      return;
    }
    if (!this.onCrest()) {
      this.wipeT = 1.5; this.timeLeft -= 10; this.crestPhase = -1;
      this.game.hud.toast('MISSED THE CREST', '-10 s - steer onto the crest line');
      return;
    }
    this.grabs++; this.lockedT = 1.2; this.crestPhase = -1;
    this.game.hud.toast(`GRAB ${this.grabs}/${GOAL} LOCKED`, this.grabs < GOAL ? 'Clean landing - next crest!' : 'All four - board clean!');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(this.boatX, this.waterY + 1, BZ) }); } catch { /* no audio */ }
    if (this.grabs >= GOAL) this.finish(true, 'All grabs landed');
  }

  private placeCrestAndBoat(speed: number, dt: number) {
    this.boatX += this.dir * speed * dt;
    if (this.boatX > X_MAX) { this.boatX = X_MAX; this.dir = -1; }
    if (this.boatX < X_MIN) { this.boatX = X_MIN; this.dir = 1; }
    this.heading = this.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
    const fx = Math.sin(this.heading), fz = Math.cos(this.heading);
    const px = fz, pz = -fx;
    if (this.boat) {
      this.boat.position.set(this.boatX, this.waterY + 0.1 + Math.sin(this.sway * 2.1) * 0.06, BZ);
      this.boat.rotation.y = this.heading;
    }
    let air = 0.15, crestGlow = 0.45, crestScale = 0.65;
    if (this.crestPhase >= 0) {
      air = 0.15 + Math.sin(Math.min(1, this.crestPhase * 1.2) * Math.PI) * 1.5;
      crestScale = 0.8 + Math.sin(Math.min(1, this.crestPhase * 1.2) * Math.PI) * 0.5;
      crestGlow = this.inWindow() ? (this.onCrest() ? 2.4 : 1.4) : 1.0;
      if (this.crestPhase > WIN_HI) crestGlow = 0.35; // the drop: lamp dims, crest flattens
    }
    if (this.lockedT > 0) air = 1.1;
    if (this.wipeT > 0) air = 0;
    if (this.rider) {
      this.rider.position.set(this.boatX - fx * TRAIL + px * this.lat, this.waterY + air + Math.sin(this.sway * 3.1) * 0.05, BZ - fz * TRAIL + pz * this.lat);
      this.rider.rotation.y = this.heading;
      this.rider.rotation.z = (this.lat - this.crestLat) * 0.04 + (this.lockedT > 0 ? 0.35 : 0);
      this.board.rotation.z = this.lockedT > 0 ? -0.5 : 0;
    }
    if (this.crestMesh) {
      this.crestMesh.position.set(this.boatX - fx * TRAIL + px * this.crestLat, this.waterY + 0.1 + air * 0.25, BZ - fz * TRAIL + pz * this.crestLat);
      this.crestMesh.rotation.y = this.heading;
      this.crestMesh.scale.set(crestScale, crestScale, crestScale);
      if (this.lampHead) this.lampHead.scale.setScalar(1 + (crestGlow - 0.45) * 0.12);
    }
    if (this.wakeMat) this.wakeMat.emissiveIntensity = crestGlow + Math.sin(this.sway * 3) * 0.08;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (!this.active && camFar) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.sway += d;
    if (this.active) {
      this.runT += d; this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
      this.windSample();
      this.wipeT -= d; this.lockedT -= d;
      if (this.rider) this.rider.visible = true;
      this.crestLat = Math.sin(this.runT * (0.5 + (this.windS / 7) * 0.35) + this.windA) * 4.2;
      const inp = this.game.input;
      const ax = typeof inp?.axis === 'function' ? inp.axis('KeyA', 'KeyD') : 0;
      this.lat = Math.max(-6, Math.min(6, this.lat + ax * 6 * d));
      if (this.crestPhase < 0) {
        this.crestT -= d;
        if (this.crestT <= 0) { this.crestPhase = 0; this.missed = false; }
      } else {
        this.crestPhase += d / CREST_DUR;
        if (this.crestPhase > WIN_HI && !this.missed) { this.missed = true; this.timeLeft -= 10; this.game.hud.toast('CREST MISS', '-10 s - grab on the top next time'); }
        if (this.crestPhase >= 1) { this.crestPhase = -1; this.crestT = 4 + Math.random() * 2; }
      }
      this.placeCrestAndBoat(8, d);
      const p = this.game.player;
      const inter = (this.game as any).interact;
      if (inter && p && !this.game.dead && !camFar) {
        const label = this.lockedT > 0 ? 'GRAB LOCKED!' : this.crestPhase >= 0 && this.inWindow() ? 'GRAB THE CREST!' : this.crestPhase >= 0 && this.crestPhase > WIN_HI ? 'Too late - wipeout!' : 'Grab on the crest top';
        inter.offer({ id: 'wakeboard-grab', x: p.position.x, y: 1, z: p.position.z, r: 8, priority: 10, label, vehicleOk: true, act: () => this.grab() });
      }
      this.setHud(`WAKE GRAB ${this.grabs}/${GOAL} - ${Math.ceil(this.timeLeft)}s${this.crestPhase >= 0 && this.inWindow() ? ' - GRAB NOW!' : this.crestPhase >= 0 ? ' - crest rising...' : ''}`);
      this.game.frameBlips.push(this.blip);
    } else {
      if (this.rider) this.rider.visible = false;
      const p = this.game.player;
      const nearStall = !!p && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 49;
      const inter = (this.game as any).interact;
      if (nearStall && !this.game.dead && inter && !camFar) {
        inter.offer({ id: 'wakeboard-grab-start', x: CX, y: 1, z: CZ, r: 7, priority: 5, label: this.open() ? `Start wakeboard grab - 4 grabs, ${PAY.gig} dollars` : 'Wakeboard grab 10:00-18:00', vehicleOk: true, act: () => this.start() });
      }
      this.setHud(nearStall && !camFar ? (this.open() ? `WAKE GRAB - grab 4 crest tops, ${PAY.gig} dollars` : 'WAKE GRAB - opens 10:00') : '');
      if (!camFar) this.game.frameBlips.push(this.blip);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, grabs: this.grabs, timeLeft: Math.max(0, Math.round(this.timeLeft)), crestPhase: +this.crestPhase.toFixed(2), inWindow: this.inWindow(), lat: +this.lat.toFixed(2), crestLat: +this.crestLat.toFixed(2), onCrest: this.onCrest(), open: this.open(), waterY: +this.waterY.toFixed(2), boatX: +this.boatX.toFixed(1) };
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    if (this.wakeMat) this.wakeMat.dispose();
    this.startRing?.remove(); this.startRing = null;
    this.setHud(''); this.hud?.remove(); this.hud = null;
    delete (this.game as any).wakeboardGrab;
  }
}
