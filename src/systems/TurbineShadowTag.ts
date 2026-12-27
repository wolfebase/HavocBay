/**
 * Turbine Shadow Tag - the shadow moves before the body does.
 * Turbine Ridge (800, -1288), stall 12 m off the Ridge Track, 16:00-19:00,
 * on foot. The tagger's shadow steps a beat early under the turbines: the
 * shadow shows the next landing 0.9 s before the body follows. Read the
 * shadow and get out of its zone (or tap Sidestep) to dodge; a body landing
 * on you costs 10 s, sidestepping an empty shadow costs 10 s. Dodge 4
 * shadow steps, then tag the tired tagger in 3 minutes for PAY.gig.
 * 1 tagger ped, 1 shadow mesh, 1 blip, shadow check 10 Hz near the ridge.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 800, CZ = -1288;
const STALL_X = 812, STALL_Z = -1288; // 12 m east of the ridge track centre
const NEAR = 300;
const RUN_TIME = 180;
const NEED = 4;
const SHADOW_R = 2.6; // danger radius around the shadow's landing
const ARENA_R = 20;

const _v = new THREE.Vector3();

function angDiff(a: number, b: number): number { return Math.atan2(Math.sin(a - b), Math.cos(a - b)); }

export class TurbineShadowTag implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private base = 35;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private tagger: CharacterModel | null = null;
  private taggerReady = false;
  private ring: InstHandle | null = null;
  private shadowRing: InstHandle | null = null;
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private rotors: THREE.Group[] = [];

  private shadowMat = mats.uniqueBasic({ color: 0x14141e, transparent: true, opacity: 0.55, depthWrite: false });
  private shadowMesh: THREE.Mesh;

  private active = false;
  private timeLeft = 0;
  private dodges = 0;
  private wins = 0;
  // tagger body
  private bx = CX - 4;
  private bz = CZ;
  private byaw = Math.PI / 2;
  // shadow step state
  private phase: 'idle' | 'preview' | 'stepping' | 'tired' = 'idle';
  private sx = CX - 4;
  private sz = CZ; // shadow landing
  private phaseT = 0;
  private fromX = CX - 4;
  private fromZ = CZ;
  private threatened = false; // player was inside the shadow zone during preview
  private dodged = false; // player used Sidestep on this preview
  private hitCool = 0;
  private checkT = 0;
  private ringX = 0;
  private ringZ = 0;

  constructor(private game: Game) {
    (game as any).turbineShadowTag = this;
    void this.game.player?.position; void (this.game as any).pedestrians?.peds; void this.game.gfx?.camera;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* show-spot fallback */ }
    this.group.name = 'turbine-shadow-tag';
    game.gfx.scene.add(this.group);
    this.myMats.push(this.shadowMat);
    const sGeo = new THREE.CircleGeometry(1.1, 20).rotateX(-Math.PI / 2);
    this.myGeos.push(sGeo);
    this.shadowMesh = new THREE.Mesh(sGeo, this.shadowMat);
    this.shadowMesh.renderOrder = 2;
    this.shadowMesh.position.set(this.bx, this.base + 0.08, this.bz);
    this.group.add(this.shadowMesh);
    this.buildSet();
    this.buildTagger();
    this.ring = inst.add('ring', { x: STALL_X, y: this.base + 0.08, z: STALL_Z, scale: 3, color: 0xffd23f, owner: this.group });
    this.shadowRing = inst.add('ringThin', { x: this.sx, y: this.base + 0.09, z: this.sz, scale: 2.6, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe08a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-shadow-tag') ?? '{}').wins) || 0; } catch { /* first run */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down on the ridge'); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return this.base;
  }

  private buildSet() {
    const tint = (geo: THREE.BufferGeometry, color: number) => {
      const c = new THREE.Color(color);
      const n = geo.attributes.position.count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      return geo;
    };
    const parts: THREE.BufferGeometry[] = [];
    // Gravel pad under the stall, east of the track.
    const pad = new THREE.BoxGeometry(10, 1, 10); pad.translate(STALL_X, this.base - 0.5, STALL_Z);
    parts.push(tint(pad, 0x7a7466));
    // Three turbine poles and nacelles (rotors are separate, spinning groups).
    const turbines: [number, number][] = [[786, -1302], [818, -1302], [800, -1318]];
    for (const [x, z] of turbines) {
      const gy = this.ground(x, z);
      const pole = new THREE.CylinderGeometry(0.55, 0.9, 16, 8); pole.translate(x, gy + 8, z);
      parts.push(tint(pole, 0xd8dde2));
      const nac = new THREE.BoxGeometry(1.6, 1.4, 3.4); nac.translate(x, gy + 16.2, z + 0.6);
      parts.push(tint(nac, 0xb8bfc8));
      // Rotor: 3 blades in one geometry, spinning about z, facing +z.
      const bladeParts: THREE.BufferGeometry[] = [];
      for (let b = 0; b < 3; b++) {
        const blade = new THREE.BoxGeometry(0.35, 6.5, 0.12);
        blade.translate(0, 3.4, 0);
        const holder = new THREE.Group(); holder.rotation.z = (b * Math.PI * 2) / 3;
        // Bake rotation into geometry instead of nesting groups.
        const m = new THREE.Matrix4().makeRotationZ((b * Math.PI * 2) / 3);
        blade.applyMatrix4(m);
        bladeParts.push(blade);
        void holder;
      }
      const hub = new THREE.CylinderGeometry(0.45, 0.45, 0.5, 10); hub.rotateX(Math.PI / 2);
      bladeParts.push(hub);
      const rotorGeo = mergeGeometries(bladeParts.map((p) => p.toNonIndexed()), false);
      bladeParts.forEach((p) => p.dispose());
      if (rotorGeo) {
        this.myGeos.push(rotorGeo);
        const rotor = new THREE.Group();
        rotor.position.set(x, gy + 16.2, z + 2.4);
        const mesh = new THREE.Mesh(rotorGeo, mats.std({ color: 0xe8ecf0, roughness: 0.5, metalness: 0.3 }));
        mesh.castShadow = false;
        rotor.add(mesh);
        this.rotors.push(rotor);
        this.group.add(rotor);
      }
    }
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (merged) {
      this.myGeos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Marker boulders ringing the arena, off the track.
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.4;
      const x = CX + Math.cos(a) * 24, z = CZ + Math.sin(a) * 24;
      const rock = new THREE.DodecahedronGeometry(1.1 + (i % 3) * 0.3, 0);
      rock.rotateY(i * 1.1); rock.translate(x, this.ground(x, z) + 0.5, z);
      const rGeo = mergeGeometries([rock.toNonIndexed()], false);
      if (rGeo) { this.myGeos.push(rGeo); const rMesh = new THREE.Mesh(rGeo, mats.std({ color: 0x8a8478, roughness: 1 })); rMesh.castShadow = false; this.group.add(rMesh); }
    }
    props.add(this.group, 'stall', { x: STALL_X, y: this.base, z: STALL_Z, rotY: -Math.PI / 2, text: 'SHADOW TAG', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: STALL_X + 4, y: this.base, z: STALL_Z + 4 });
    props.add(this.group, 'lamp', { x: STALL_X - 2, y: this.base, z: STALL_Z - 5 });
    props.add(this.group, 'neon', { x: STALL_X + 1, y: this.base + 4.2, z: STALL_Z + 2.4, rotY: -Math.PI / 2, text: 'SHADOW', color: 0xffd23f });
    props.add(this.group, 'crates', { x: STALL_X + 4, y: this.base, z: STALL_Z - 3, rotY: 0.25, color: 0xd8a832 });
    props.add(this.group, 'bench', { x: STALL_X - 3, y: this.base, z: STALL_Z + 4, rotY: 0.3 });
  }

  private buildTagger() {
    try {
      const m = new CharacterModel(MODELS.man ?? MODELS[Object.keys(MODELS)[0]]);
      m.applyLook(randomLook('gang', false, () => 0.31));
      m.object.position.set(this.bx, this.ground(this.bx, this.bz), this.bz);
      m.object.rotation.y = this.byaw;
      m.whenReady.then(() => { this.taggerReady = true; m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.tagger = m;
    } catch { this.tagger = null; /* shadow + stall still play vs a fixed post */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 16 && h < 19; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: _v.set(this.bx, this.base + 1, this.bz) }); } catch { /* optional */ }
  }

  start() { this.startRound(true); }
  stop() { if (this.active) this.end(false, 'Round called off'); }

  private startRound(force = false) {
    if (this.active || (!force && !this.open())) return;
    const p = this.game.player.position;
    this.active = true; this.dodges = 0; this.timeLeft = RUN_TIME;
    this.bx = CX - 4; this.bz = CZ; this.byaw = Math.atan2(p.x - this.bx, p.z - this.bz);
    this.phase = 'preview'; this.phaseT = 0.9;
    this.sx = this.bx; this.sz = this.bz; this.threatened = false; this.dodged = false; this.hitCool = 0;
    this.planStep();
    this.game.bus.emit('mission', { kind: 'start', id: 'turbine-shadow-tag', text: 'Dodge 4 shadow steps, then tag the tagger' });
    this.game.hud.toast('SHADOW TAG', `Dodge 4 shadow steps, then tag - ${PAY.gig} dollars`);
    this.sound();
  }

  private end(won: boolean, msg: string) {
    if (!this.active && !won) return;
    this.active = false; this.phase = 'idle';
    if (won) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'turbine-shadow-tag' });
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'turbine shadow tag' });
      this.game.hud.toast('TAGGED!', `4 shadows read - +${PAY.gig} dollars`);
      try { this.wins++; localStorage.setItem('havocbay-shadow-tag', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
      this.sound();
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'turbine-shadow-tag' });
      this.game.hud.toast('SHADOW TAG LOST', msg);
    }
    this.setHud('');
  }

  private planStep() {
    const p = this.game.player.position;
    // Step mostly toward the player, with a sideways jink so the shadow matters.
    let want = Math.atan2(p.x - this.bx, p.z - this.bz);
    want += (Math.random() < 0.5 ? -1 : 1) * (0.45 + Math.random() * 0.55);
    const dist = 3.5 + Math.random() * 2;
    let nx = this.bx + Math.sin(want) * dist, nz = this.bz + Math.cos(want) * dist;
    const ox = nx - CX, oz = nz - CZ, len = Math.hypot(ox, oz);
    if (len > ARENA_R) { nx = CX + (ox / len) * ARENA_R; nz = CZ + (oz / len) * ARENA_R; }
    if (Math.hypot(nx - this.bx, nz - this.bz) < 2) { nx = this.bx - Math.sin(want) * 3; nz = this.bz - Math.cos(want) * 3; }
    this.sx = nx; this.sz = nz;
    this.byaw = want;
    this.threatened = false; this.dodged = false;
    this.phase = 'preview'; this.phaseT = 0.9;
  }

  private penalise(sec: number, big: string, small: string) {
    this.timeLeft = Math.max(0, this.timeLeft - sec);
    this.game.hud.toast(big, small);
    this.sound();
  }

  private resolveStep() {
    const p = this.game.player.position;
    const inZone = Math.hypot(p.x - this.sx, p.z - this.sz) < SHADOW_R;
    if (inZone && !this.dodged) {
      this.penalise(10, 'BODY HIT', 'The shadow landed on you - -10 s');
    } else if (this.dodged && !this.threatened && !inZone) {
      // Sidestepped an empty shadow: wasted a dodge.
      this.penalise(10, 'SHADOW MISREAD', 'That shadow was never on you - -10 s');
    } else if (this.dodged || this.threatened) {
      this.dodges++;
      this.game.hud.toast(`SHADOW READ ${this.dodges}/${NEED}`, this.dodges >= NEED ? 'He is tired - tag him now' : 'You read the shadow - dodge again');
      if (this.dodges >= NEED) { this.phase = 'tired'; this.phaseT = 30; this.sound(); return; }
    }
    this.planStep();
  }

  private sidestep() {
    if (!this.active || this.phase !== 'preview') return;
    const p = this.game.player;
    if (p.vehicle || this.game.dead) return;
    // Step 3.2 m perpendicular to the line from the shadow to the player.
    const dx = p.position.x - this.sx, dz = p.position.z - this.sz;
    const len = Math.hypot(dx, dz) || 1;
    const px = (-dz / len) * 3.2, pz = (dx / len) * 3.2;
    p.position.x += px; p.position.z += pz;
    p.position.y = this.ground(p.position.x, p.position.z);
    this.dodged = true;
    this.game.hud.toast('SIDESTEP', 'Out of the shadow - hold it until he lands');
    this.sound();
  }

  private tagTagger() {
    if (!this.active || this.phase !== 'tired') return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - this.bx, p.z - this.bz) > 3.5) return;
    this.end(true, '');
  }

  private syncShadow() {
    const preview = this.phase === 'preview';
    const stepping = this.phase === 'stepping';
    const tx = preview || stepping ? this.sx : this.bx;
    const tz = preview || stepping ? this.sz : this.bz;
    this.shadowMesh.position.set(tx, this.ground(tx, tz) + 0.08, tz);
    this.shadowMesh.rotation.y = this.byaw;
    const pulse = preview ? 1 + Math.sin(this.game.time * 14) * 0.12 : 1;
    this.shadowMesh.scale.set(1.8 * pulse, 1, 1.15);
    if (preview) { this.shadowMat.color.setHex(0xffd23f); this.shadowMat.opacity = 0.75; }
    else if (stepping) { this.shadowMat.color.setHex(0xff4433); this.shadowMat.opacity = 0.65; }
    else { this.shadowMat.color.setHex(0x14141e); this.shadowMat.opacity = 0.55; }
    if (Math.abs(tx - this.ringX) > 0.05 || Math.abs(tz - this.ringZ) > 0.05) {
      this.ringX = tx; this.ringZ = tz;
      this.shadowRing?.set(tx, this.ground(tx, tz) + 0.09, tz, SHADOW_R);
      this.shadowRing?.setColor(preview ? 0xffd23f : stepping ? 0xff4433 : 0x666677);
    }
  }

  private stepCheck() {
    // 10 Hz only: body contact, threatened tracking.
    const p = this.game.player.position;
    if (this.phase === 'preview') {
      if (Math.hypot(p.x - this.sx, p.z - this.sz) < SHADOW_R) this.threatened = true;
    }
    if (this.active && this.phase !== 'tired' && this.hitCool <= 0) {
      if (Math.hypot(p.x - this.bx, p.z - this.bz) < 1.5) {
        this.hitCool = 1.5;
        this.penalise(10, 'BODY HIT', 'You ran into the man, not the shadow - -10 s');
      }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    for (let i = 0; i < this.rotors.length; i++) this.rotors[i].rotation.z += d * 1.1;
    const p = this.game.player;
    const onFoot = !this.game.dead && !p.vehicle;
    const nearRidge = Math.hypot(p.position.x - CX, p.position.z - CZ) < 120;
    const atStall = onFoot && Math.hypot(p.position.x - STALL_X, p.position.z - STALL_Z) < 5.5;

    if (!this.active) {
      if (atStall && this.open()) {
        (this.game as any).interact?.offer({
          id: 'shadow-tag-start', x: STALL_X, y: this.base + 1, z: STALL_Z, r: 5, priority: 4,
          label: `Read the shadow - dodge 4, then tag, ${PAY.gig} dollars`,
          act: () => this.startRound(),
        });
        this.blip.x = STALL_X; this.blip.z = STALL_Z; this.blip.color = '#ffd23f';
        this.game.frameBlips.push(this.blip);
        this.setHud(`SHADOW TAG - dodge 4 shadows, then tag - ${PAY.gig} dollars - wins: ${this.wins}`);
      } else if (!this.open()) {
        this.setHud(nearRidge ? 'SHADOW TAG runs 16:00-19:00' : '');
      } else this.setHud('');
      // Idle tagger paces a short arc; shadow tracks the body.
      this.bx = CX - 4 + Math.sin(this.game.time * 0.3) * 2.5;
      this.bz = CZ + Math.cos(this.game.time * 0.23) * 1.5;
      if (this.tagger) {
        this.tagger.object.position.set(this.bx, this.ground(this.bx, this.bz), this.bz);
        this.tagger.object.rotation.y = Math.cos(this.game.time * 0.3) > 0 ? Math.PI / 2 : -Math.PI / 2;
        if (this.taggerReady && Math.hypot(cam.x - this.bx, cam.z - this.bz) < 120) { this.tagger.locomote(0.8); this.tagger.update(d); }
      }
      this.syncShadow();
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(false, 'Three minutes up - the shadow wins'); return; }
    if (this.hitCool > 0) this.hitCool -= d;
    if (this.phase === 'preview') {
      this.phaseT -= d;
      if (this.phaseT <= 0) {
        this.fromX = this.bx; this.fromZ = this.bz;
        this.phase = 'stepping'; this.phaseT = 0.35;
      }
    } else if (this.phase === 'stepping') {
      this.phaseT -= d;
      const k = Math.min(1, 1 - this.phaseT / 0.35);
      this.bx = this.fromX + (this.sx - this.fromX) * k;
      this.bz = this.fromZ + (this.sz - this.fromZ) * k;
      if (this.phaseT <= 0) { this.bx = this.sx; this.bz = this.sz; this.resolveStep(); }
    } else if (this.phase === 'tired') {
      this.phaseT -= d;
      if (this.phaseT <= 0) { this.end(false, 'He steadied himself - no tag'); return; }
      if (onFoot && Math.hypot(p.position.x - this.bx, p.position.z - this.bz) < 3.5) {
        (this.game as any).interact?.offer({
          id: 'shadow-tag-tag', x: this.bx, y: this.base + 1, z: this.bz, r: 3.5, priority: 8,
          label: `Tag the tagger - ${PAY.gig} dollars`,
          act: () => this.tagTagger(),
        });
      }
    }
    if (this.tagger) {
      this.tagger.object.position.set(this.bx, this.ground(this.bx, this.bz), this.bz);
      this.tagger.object.rotation.y = this.byaw;
      if (this.taggerReady && Math.hypot(cam.x - this.bx, cam.z - this.bz) < 120) {
        this.tagger.locomote(this.phase === 'stepping' ? 4 : 0.5); this.tagger.update(d);
      }
    }
    if (nearRidge) {
      this.checkT -= d;
      if (this.checkT <= 0) { this.checkT = 0.1; this.stepCheck(); }
      if (this.phase === 'preview' && onFoot) {
        (this.game as any).interact?.offer({
          id: 'shadow-tag-dodge', x: p.position.x, y: p.position.y + 1, z: p.position.z, r: 3.5, priority: 7,
          label: 'Sidestep from the shadow',
          act: () => this.sidestep(),
        });
      }
    }
    this.blip.x = this.bx; this.blip.z = this.bz; this.blip.color = this.phase === 'tired' ? '#3cdc5a' : '#ffd23f';
    this.game.frameBlips.push(this.blip);
    this.syncShadow();
    const mm = Math.floor(Math.max(0, this.timeLeft) / 60);
    const ss = String(Math.floor(Math.max(0, this.timeLeft) % 60)).padStart(2, '0');
    this.setHud(`SHADOW TAG ${this.dodges}/${NEED} - ${mm}:${ss} - ${this.phase === 'tired' ? 'TAG HIM NOW' : this.phase === 'preview' ? 'SHADOW MOVED - GET OUT' : 'Watch the shadow'}`);
  }

  busy() { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.open(),
      dodges: this.dodges, phase: this.phase,
      timeLeft: Math.max(0, Math.round(this.timeLeft)),
      tagger: this.tagger !== null, wins: this.wins,
      bx: Math.round(this.bx), bz: Math.round(this.bz), sx: Math.round(this.sx), sz: Math.round(this.sz),
    };
  }

  dispose() {
    this.disposed = true;
    this.ring?.remove(); this.ring = null;
    this.shadowRing?.remove(); this.shadowRing = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.myGeos.length = 0; this.myMats.length = 0;
    this.rotors.length = 0;
    this.tagger = null;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).turbineShadowTag;
  }
}
