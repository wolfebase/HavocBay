import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Boat, BOAT_DEFS } from '../entities/Boat';

const CX = -630, CZ = -160;
const NEAR = 300;
const POST_X = -632, POST_Z = -158;
const WALL_X = -626;
const TUG_X = -662, TUG_Z = -160;
const _c = new THREE.Color();
const _pos = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = _c.setHex(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}

export class RustDocksTugHorn implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // horn post, echo wall, lookout, lamps: run only, HORN sign + ring stay at rest
  private ringH!: InstHandle;
  private glowMat: THREE.MeshBasicMaterial | null = null;
  private glow: THREE.Mesh | null = null;
  private lookout: CharacterModel | null = null;
  private tug: Boat | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private left = 0;
  private echoes = 0;
  private bonusPaid = false;
  private phase: 'gap' | 'blast' | 'echoWait' | 'echo' = 'gap';
  private phaseT = 0;
  private echoUsed = false;
  private tickAcc = 0;
  private nextAuto = 0;
  private lastPhase: string = '';
  private lastRingScale = -1;
  private myGeos: THREE.BufferGeometry[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ff8a3c', size: 9, job: true };

  constructor(private game: Game) {
    (game as any).rustDocksTugHorn = this;
    this.nextAuto = game.time + 20;
    this.group.name = 'rust-docks-tug-horn';
    this.group.add(this.runGroup);
    this.runGroup.visible = false;
    game.gfx.scene.add(this.group);
    this.build();
    this.ringH = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xff8a3c, owner: this.group });
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.31));
    m.object.position.set(-634, 0, -153.5);
    m.object.rotation.y = -Math.PI / 2;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.runGroup.add(m.object);
    this.lookout = m;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Horn post: base, pole, crossarm, two west-facing horns, ladder rungs.
    part(parts, new THREE.BoxGeometry(1.4, 0.4, 1.4), 0x3a3f45, POST_X, 0.2, POST_Z);
    part(parts, new THREE.CylinderGeometry(0.1, 0.12, 4.3, 8), 0x8a5a2e, POST_X, 2.15, POST_Z);
    part(parts, new THREE.BoxGeometry(2.3, 0.18, 0.18), 0x8a5a2e, POST_X, 4.15, POST_Z);
    for (const dz of [-0.55, 0.55]) {
      part(parts, new THREE.CylinderGeometry(0.12, 0.36, 0.8, 10), 0xd8c84a, POST_X - 0.65, 4.15, POST_Z + dz, 0, 0, Math.PI / 2);
      part(parts, new THREE.CylinderGeometry(0.07, 0.07, 0.5, 6), 0x3a3f45, POST_X - 0.15, 4.15, POST_Z + dz, 0, 0, Math.PI / 2);
    }
    for (let i = 0; i < 4; i++) part(parts, new THREE.BoxGeometry(0.5, 0.06, 0.06), 0x6a6f74, POST_X + 0.35, 0.8 + i * 0.85, POST_Z);
    // Echo wall: two stacked rust containers with west-face ribs and a trim strip.
    part(parts, new THREE.BoxGeometry(2.4, 2.6, 11), 0x9a3d2a, WALL_X, 1.3, CZ);
    part(parts, new THREE.BoxGeometry(2.4, 2.6, 11), 0x2f6f8a, WALL_X, 3.9, CZ - 0.6);
    part(parts, new THREE.BoxGeometry(0.12, 5.2, 0.12), 0x5a2320, WALL_X - 1.28, 2.6, CZ - 5.4);
    part(parts, new THREE.BoxGeometry(0.12, 5.2, 0.12), 0x5a2320, WALL_X - 1.28, 2.6, CZ + 5.4);
    for (let i = 0; i < 8; i++) part(parts, new THREE.BoxGeometry(0.1, 5.1, 0.18), 0x6e2c22, WALL_X - 1.24, 2.55, CZ - 4.6 + i * 1.32);
    part(parts, new THREE.BoxGeometry(0.1, 0.25, 11.1), 0xffd23f, WALL_X - 1.24, 5.28, CZ - 0.3);
    // Bollards flanking the post.
    part(parts, new THREE.CylinderGeometry(0.16, 0.2, 0.8, 8), 0x22262b, POST_X + 1.6, 0.4, POST_Z - 1.2);
    part(parts, new THREE.CylinderGeometry(0.16, 0.2, 0.8, 8), 0x22262b, POST_X + 1.6, 0.4, POST_Z + 1.2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    this.glowMat = mats.uniqueBasic({ color: 0xff8a3c });
    const glowGeo = new THREE.SphereGeometry(0.22, 10, 8);
    this.myGeos.push(glowGeo);
    this.glow = new THREE.Mesh(glowGeo, this.glowMat);
    this.glow.position.set(POST_X - 1.05, 4.15, POST_Z);
    this.glow.castShadow = false;
    this.runGroup.add(this.glow);
    props.add(this.group, 'sign', { x: CX, y: 0, z: CZ, rotY: Math.PI / 2, text: 'HORN', color: 0xff8a3c });
    props.add(this.runGroup, 'lamp', { x: -635, y: 0, z: -154.5 });
    props.add(this.runGroup, 'floodlight', { x: -635, y: 0, z: -165.5, rotY: Math.PI / 2, color: 0xffd23f });
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.runGroup.visible = true;
    this.left = 60 + Math.random() * 30;
    this.echoes = 0;
    this.bonusPaid = false;
    this.phase = 'gap';
    this.phaseT = 1.2;
    this.echoUsed = false;
    this.tickAcc = 0;
    this.lastPhase = '';
    this.spawnTug();
    this.game.bus.emit('mission', { kind: 'start', id: 'rust-docks-tug-horn', text: 'Horn duet - answer in the echo' });
    this.game.hud.toast('HORN DUET', 'The tug blows - answer only in the echo');
  }

  stop() { if (this.live) this.endDuet(false); }

  busy(): boolean { return this.live; }

  private spawnTug() {
    if (this.tug) return;
    const def = BOAT_DEFS.find((d) => d.id === 'tug-a');
    if (!def) return;
    try {
      const tug = new Boat(this.game, def, new THREE.Vector3(TUG_X, 0, TUG_Z), Math.PI / 2);
      tug.moored = true;
      const boatsSys = (this.game as any).boats;
      if (Array.isArray(boatsSys?.boats)) boatsSys.boats.push(tug);
      this.tug = tug;
    } catch { this.tug = null; }
  }

  private removeTug() {
    const tug = this.tug; this.tug = null;
    if (!tug) return;
    const boatsSys = (this.game as any).boats;
    if (Array.isArray(boatsSys?.boats)) {
      const i = boatsSys.boats.indexOf(tug);
      if (i >= 0) boatsSys.boats.splice(i, 1);
    }
    if ((this.game as any).boats?.active === tug) return;
    try { tug.dispose(); } catch { /* already gone */ }
  }

  private endDuet(pass: boolean) {
    if (!this.live) return;
    this.live = false;
    this.runGroup.visible = false;
    this.removeTug();
    this.setHud('');
    this.nextAuto = this.game.time + 300;
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'rust-docks-tug-horn' });
  }

  private hornSound(rate: number, volume: number, x: number, z: number) {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume, rate, position: _pos.set(x, 1.5, z) }); } catch { /* audio optional */ }
  }

  private answer() {
    if (!this.live || this.disposed) return;
    if (this.phase === 'echo' && !this.echoUsed) {
      this.echoUsed = true;
      this.echoes++;
      this.hornSound(0.85, 0.5, POST_X, POST_Z);
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'horn echo answer' });
      this.game.hud.toast(`ECHO ${this.echoes}/6`, `+${PAY.petty} dollars - the wall answers back`);
      if (this.echoes >= 6 && !this.bonusPaid) {
        this.bonusPaid = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'horn duet complete' });
        this.game.hud.toast('DUET COMPLETE', `6 echoes - +${PAY.job} dollars`);
      }
    } else {
      this.left = Math.max(0, this.left - 10);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: _pos.set(POST_X, 1.5, POST_Z) }); } catch { /* optional */ }
      this.game.hud.toast('SILENT ANSWER', 'Too early - 10 seconds gone');
    }
  }

  private tick(dt: number) {
    this.left -= dt;
    if (this.left <= 0) {
      this.game.hud.toast('DUET OVER', `${this.echoes}/6 echoes answered`);
      this.endDuet(this.echoes >= 6);
      return;
    }
    this.phaseT -= dt;
    if (this.phaseT > 0) return;
    if (this.phase === 'gap') {
      this.phase = 'blast';
      this.phaseT = 0.9;
      this.hornSound(0.5, 0.7, TUG_X, TUG_Z);
    } else if (this.phase === 'blast') {
      this.phase = 'echoWait';
      this.phaseT = 1.4;
    } else if (this.phase === 'echoWait') {
      this.phase = 'echo';
      this.phaseT = 3.2;
      this.echoUsed = false;
      this.hornSound(0.68, 0.38, WALL_X, CZ);
    } else {
      this.phase = 'gap';
      this.phaseT = 6 + Math.random() * 3;
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    if (this.lookout && dx * dx + dz * dz < 14400) {
      try { this.lookout.update(d); } catch { /* anim optional */ }
    }
    if (this.live) {
      this.tickAcc += d;
      while (this.tickAcc >= 0.1) { this.tickAcc -= 0.1; this.tick(0.1); if (!this.live) break; }
      if (this.phase !== this.lastPhase) {
        this.lastPhase = this.phase;
        if (this.glow) this.glow.visible = this.phase === 'blast' || this.phase === 'echo';
        if (this.phase === 'echo') this.ringH.setColor(0x35e0ff);
        else if (this.phase === 'blast') this.ringH.setColor(0xff8a3c);
        else this.ringH.setColor(0x8a6a3a);
      }
      const pulse = this.phase === 'echo' ? 2.5 + Math.sin(this.game.time * 6) * 0.35 : 2.5;
      const q = Math.round(pulse * 10) / 10;
      if (q !== this.lastRingScale) { this.lastRingScale = q; this.ringH.set(CX, 0.06, CZ, q); }
    } else {
      if (this.nextAuto > 0 && this.game.time >= this.nextAuto) { this.nextAuto = 0; this.start(); }
      if (this.lastRingScale !== 2.5) { this.lastRingScale = 2.5; this.ringH.set(CX, 0.06, CZ, 2.5); }
      if (this.lastPhase !== 'rest') { this.lastPhase = 'rest'; this.ringH.setColor(0xff8a3c); if (this.glow) this.glow.visible = false; }
    }
    const p = this.game.player.position;
    const nearPost = !this.game.player.vehicle && !this.game.dead && (p.x - POST_X) ** 2 + (p.z - POST_Z) ** 2 < 64;
    if (nearPost) {
      const interact = (this.game as any).interact;
      if (!this.live) {
        interact?.offer({ id: 'rust-docks-tug-horn-join', x: POST_X, y: 1, z: POST_Z, r: 4, priority: 5, hold: 1,
          label: `Join the horn duet - 6 echoes pays ${PAY.job} dollars`, act: () => this.start() });
        this.setHud('HORN - join the duet at the post');
      } else if (this.phase === 'echo' && !this.echoUsed) {
        interact?.offer({ id: 'rust-docks-tug-horn-answer', x: POST_X, y: 1, z: POST_Z, r: 4, priority: 6, hold: 1,
          label: `Answer the echo - +${PAY.petty} dollars (${this.echoes}/6)`, act: () => this.answer() });
        this.setHud(`ECHO RINGING - answer now! ${this.echoes}/6 - ${Math.ceil(this.left)}s`);
      } else if (this.phase !== 'echo') {
        interact?.offer({ id: 'rust-docks-tug-horn-answer', x: POST_X, y: 1, z: POST_Z, r: 4, priority: 6, hold: 1,
          label: `Answer now - silent costs 10 s (${this.echoes}/6)`, act: () => this.answer() });
        this.setHud(`LISTEN FOR THE ECHO - ${this.echoes}/6 - ${Math.ceil(this.left)}s`);
      } else {
        this.setHud(`ECHO ANSWERED - ${this.echoes}/6 - ${Math.ceil(this.left)}s`);
      }
    } else if (this.live) {
      this.setHud(this.phase === 'echo' && !this.echoUsed ? `ECHO RINGING - ${this.echoes}/6 - ${Math.ceil(this.left)}s` : `HORN DUET - ${this.echoes}/6 - ${Math.ceil(this.left)}s`);
    } else this.setHud('');
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, phase: this.phase, echoes: this.echoes, left: Math.max(0, Math.ceil(this.left)), tug: !!this.tug };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.removeTug();
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.glowMat?.dispose();
    this.ringH?.remove();
    this.hud?.remove();
    delete (this.game as any).rustDocksTugHorn;
  }
}
