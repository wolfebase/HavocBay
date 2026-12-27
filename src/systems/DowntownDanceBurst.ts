import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = -152, CZ = -452;
const NEAR = 300;
const GOAL = 6, AUTO_EVERY = 360, CYCLE = 2.8, DROP_LEN = 0.9;
const DANCERS: ReadonlyArray<readonly [number, number]> = [
  [-153.6, -451.2], [-152.4, -450.4], [-151.2, -450.6], [-150.6, -451.8],
  [-151.0, -452.8], [-152.4, -453.0],
];

function tinted(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx || ry || rz) g.rotateY(ry), g.rotateX(rx), g.rotateZ(rz);
  g.translate(x, y, z);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export class DowntownDanceBurst implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private stackGroup = new THREE.Group();
  private crewGroup = new THREE.Group();
  private ring: InstHandle;
  private geos: THREE.BufferGeometry[] = [];
  private lightMat = mats.unique({ color: 0x222222, emissive: 0xff2f8f, emissiveIntensity: 1.2 });
  private peds: CharacterModel[] = [];
  private dj: CharacterModel | null = null;
  private lampProp: THREE.Object3D | null = null;
  private floodProp: THREE.Object3D | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private disposed = false;
  private live = false;
  private timeLeft = 0;
  private hits = 0;
  private burstT = 0;
  private tickAcc = 0;
  private dropping = false;
  private dropUsed = false;
  private ringHot = false;
  private autoAcc = 0;
  private lastAuto = -AUTO_EVERY;

  constructor(private game: Game) {
    (game as any).downtownDanceBurst = this;
    this.group.name = 'downtown-dance-burst';
    game.gfx.scene.add(this.group);
    this.buildStack();
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 3.2, text: 'BURST', color: 0xff2f8f });
    this.lampProp = props.add(this.group, 'lamp', { x: CX + 1.6, z: CZ - 3.4, color: 0xffd9a0 });
    this.floodProp = props.add(this.group, 'floodlight', { x: CX - 1.4, z: CZ - 3.4, rotY: Math.PI, color: 0x35e0ff });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff2f8f, owner: this.group });
    this.buildCrew();
    this.group.add(this.stackGroup);
    this.group.add(this.crewGroup);
    this.setRestVisible();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.live; }

  start() {
    if (this.live || this.disposed) return;
    this.live = true; this.hits = 0; this.burstT = 0; this.tickAcc = 0;
    this.dropping = false; this.dropUsed = false;
    this.timeLeft = 60 + Math.random() * 30;
    this.stackGroup.visible = true;
    this.crewGroup.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-dance-burst', text: 'Burst only while the bass drops' });
    this.game.hud.toast('KERB DANCE BURST', 'Burst only while the bass drops');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.end(false); }

  private setRestVisible() {
    this.stackGroup.visible = false;
    this.crewGroup.visible = false;
    if (this.lampProp) this.lampProp.visible = false;
    if (this.floodProp) this.floodProp.visible = false;
  }

  private buildStack() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(tinted(new THREE.BoxGeometry(0.9, 0.3, 1.1), 0x1c2026, CX - 4.6, 0.15, CZ - 3.4));
    parts.push(tinted(new THREE.BoxGeometry(0.85, 2.6, 0.85), 0x2b3138, CX - 4.6, 1.45, CZ - 3.4));
    parts.push(tinted(new THREE.BoxGeometry(0.88, 0.5, 0.88), 0xff2f8f, CX - 4.6, 2.85, CZ - 3.4));
    parts.push(tinted(new THREE.BoxGeometry(0.6, 0.6, 0.1), 0x111111, CX - 4.15, 2.2, CZ - 3.4));
    parts.push(tinted(new THREE.BoxGeometry(0.6, 0.6, 0.1), 0x111111, CX - 4.15, 1.4, CZ - 3.4));
    parts.push(tinted(new THREE.BoxGeometry(0.85, 1.2, 0.85), 0x232a32, CX - 4.6, 0.85, CZ - 2.3));
    parts.push(tinted(new THREE.BoxGeometry(0.6, 0.6, 0.1), 0x111111, CX - 4.15, 0.85, CZ - 2.3));
    parts.push(tinted(new THREE.BoxGeometry(0.85, 0.25, 0.85), 0x8a6a3f, CX - 4.6, 3.22, CZ - 3.4));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.4 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.stackGroup.add(mesh);
    }
    const stripGeo = new THREE.BoxGeometry(0.12, 0.16, 0.9); this.geos.push(stripGeo);
    const strip = new THREE.Mesh(stripGeo, this.lightMat);
    strip.position.set(CX - 4.12, 2.85, CZ - 3.4); strip.matrixAutoUpdate = false; strip.updateMatrix();
    this.stackGroup.add(strip);
  }

  private buildCrew() {
    for (let i = 0; i < DANCERS.length; i++) {
      try {
        const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
        m.applyLook(randomLook('casual', i % 2 === 1, () => 0.17 + i * 0.11));
        m.object.position.set(DANCERS[i][0], 0, DANCERS[i][1]);
        m.object.rotation.y = Math.atan2(CX - DANCERS[i][0], CZ - DANCERS[i][1]);
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.crewGroup.add(m.object);
        this.peds.push(m);
      } catch { /* crew member missing */ }
    }
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('gang', false, () => 0.53));
      m.object.position.set(CX - 3.6, 0, CZ - 2.2);
      m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.crewGroup.add(m.object);
      this.dj = m;
    } catch { this.dj = null; }
  }

  private setDropState(drop: boolean) {
    if (drop === this.dropping) return;
    this.dropping = drop;
    if (!drop) this.dropUsed = false;
    const clip: 'dance' | 'idle' = drop ? 'dance' : 'idle';
    for (const p of this.peds) { try { p.play(clip, 0.1); } catch { /* not ready */ } }
    if (this.dj) { try { this.dj.play(clip, 0.1); } catch { /* not ready */ } }
    if (drop) (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.ringHot !== drop) {
      this.ringHot = drop;
      this.ring.setColor(drop ? 0xffd23f : 0xff2f8f);
    }
  }

  private tick(step: number) {
    this.timeLeft -= step;
    if (this.timeLeft <= 0) { this.end(false); return; }
    const phase = ((this.burstT % CYCLE) + CYCLE) % CYCLE;
    this.setDropState(phase < DROP_LEN);
    this.lightMat.emissiveIntensity = this.dropping ? 2.6 : 1.0;
    this.setHud(this.dropping
      ? `BURST ${this.hits}/${GOAL} - BASS DROPPING - BURST NOW`
      : `BURST ${this.hits}/${GOAL} - wait for the bass drop`);
  }

  private burst() {
    if (!this.live) return;
    if (!this.dropping || this.dropUsed) {
      this.timeLeft -= 10;
      this.game.hud.toast('OFF THE DROP', 'Off-drop burst costs 10 seconds');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.timeLeft <= 0) this.end(false);
      return;
    }
    this.dropUsed = true;
    this.hits++;
    this.game.hud.toast('BURST ON THE DROP', `${this.hits} of ${GOAL}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.55, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.hits >= GOAL) this.end(true);
  }

  private end(success: boolean) {
    if (!this.live) { this.setRestVisible(); this.setHud(''); return; }
    this.live = false; this.dropping = false; this.burstT = 0;
    this.ringHot = false; this.ring.setColor(0xff2f8f);
    this.lightMat.emissiveIntensity = 1.0;
    this.setRestVisible(); this.setHud('');
    if (success) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'kerb dance burst' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-dance-burst' });
      this.game.hud.toast('BURST CREW', `${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
    } else if (this.hits > 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-dance-burst' });
      this.game.hud.toast('BURST OVER', `${this.hits} of ${GOAL} on the drop`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    if (this.live) {
      if (this.lampProp && !this.lampProp.visible) this.lampProp.visible = true;
      if (this.floodProp && !this.floodProp.visible) this.floodProp.visible = true;
      this.burstT += dt;
      if (dx * dx + dz * dz < 14400) {
        for (const p of this.peds) p.update(dt);
        if (this.dj) this.dj.update(dt);
      }
      this.tickAcc += dt;
      if (this.tickAcc >= 0.1) { const step = this.tickAcc; this.tickAcc = 0; this.tick(step); }
      if (this.live) this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'downtown-dance-burst', x: CX, y: 1, z: CZ, r: 6, priority: 4,
          label: this.dropping && !this.dropUsed ? `Burst on the drop - ${this.hits}/${GOAL}` : `Dance burst - wait for the drop`,
          act: () => this.burst(),
        });
      }
    } else {
      this.setRestVisible();
      this.autoAcc += dt;
      if (this.autoAcc >= 1) {
        this.autoAcc = 0;
        const h = this.game.gfx.timeOfDay;
        if (h >= 18 && h < 23 && this.game.time - this.lastAuto >= AUTO_EVERY) { this.lastAuto = this.game.time; this.start(); }
      }
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, hits: this.hits, dropping: this.dropping, timeLeft: Math.max(0, Math.round(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.end(false);
    for (const p of this.peds) this.crewGroup.remove(p.object);
    this.peds.length = 0;
    if (this.dj) { this.crewGroup.remove(this.dj.object); this.dj = null; }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.lightMat.dispose();
    this.ring.remove();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).downtownDanceBurst;
  }
}
