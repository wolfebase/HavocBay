import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

// Crown Heights east row - the bell is the beat: the choir only harmonises
// while a bell tolls, so you join on the toll, not on a song list.
// Pavement north of street z = -492 at (216, -480), ground y 0. Auto-starts
// every 6 real minutes at 10:00-20:00 for 60-90 s; 6 on-toll harmonies pay
// PAY.job, a flat harmony costs 10 s. At rest only a CHOIR sign and one ring.
const CX = 216, CZ = -480;
const NEAR = 300;
const NEED = 6;
const TOLL_PERIOD = 3.2; // seconds between tolls
const TOLL_WINDOW = 1.6; // seconds the bell tolls (and the choir harmonises)
const _pos = new THREE.Vector3();
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function boxPart(w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); return tint(g, hex);
}
function cylPart(rt: number, rb: number, h: number, seg: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg).toNonIndexed(); g.translate(x, y, z); return tint(g, hex);
}

export class CrownEastChoirBell implements System {
  static anchor = { x: CX, z: -480, r: 40 };
  private group = new THREE.Group();
  private live = new THREE.Group();
  private restRing!: InstHandle;
  private tollRing!: InstHandle;
  private glowMat: THREE.MeshStandardMaterial;
  private signMat: THREE.MeshBasicMaterial;
  private bellPivot = new THREE.Group();
  private bellMesh: THREE.Mesh | null = null;
  private shownGroup: boolean | null = null;
  private shownLive: boolean | null = null;
  private lastSwingRot = 0;
  private tollRingWhite = false;
  private myGeos: THREE.BufferGeometry[] = [];
  private myGeo(g: THREE.BufferGeometry) { this.myGeos.push(g); }
  private choir: CharacterModel[] = [];
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private tollT = 0; // counts down to next toll
  private tolling = false;
  private swing = 0;
  private hits = 0;
  private flat = 0;
  private cool = 0;
  private nextAuto = 360; // first auto-start 6 real minutes after boot
  private secAcc = 0;
  private dancing = false;

  constructor(private game: Game) {
    (game as any).crownEastChoirBell = this;
    this.group.name = 'crown-east-choir-bell';
    this.live.name = 'crown-east-choir-bell-live';
    this.live.visible = false;
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.live);
    this.glowMat = mats.unique({ color: 0x333333, roughness: 0.4, emissive: 0xffd23f, emissiveIntensity: 0.6 });
    this.signMat = mats.uniqueBasic({ color: 0xffd23f });
    this.buildRest();
    this.buildBell();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildRest() {
    // Standing kit: posts, beams, pavement props and sign backing merged into
    // ONE vertex-colour mesh. Glow heads merge into a second mesh, the sign
    // face is a third mesh, and the swinging bell stays one mesh on kitMat.
    const kit: THREE.BufferGeometry[] = [];
    kit.push(boxPart(4.4, 0.18, 4.0, CX, 0.09, CZ, 0x7d7a72));
    for (const sx of [-1.5, 1.5]) for (const sz of [-1.2, 1.2]) {
      kit.push(boxPart(0.32, 3.4, 0.32, CX + sx, 1.7, CZ + sz, 0x3a4a55));
      kit.push(boxPart(0.8, 0.18, 0.8, CX + sx, 0.09, CZ + sz, 0x2e3136));
    }
    kit.push(boxPart(3.8, 0.3, 0.3, CX, 3.5, CZ - 1.2, 0x3a4a55));
    kit.push(boxPart(3.8, 0.3, 0.3, CX, 3.5, CZ + 1.2, 0x3a4a55));
    kit.push(boxPart(0.3, 0.3, 2.7, CX - 1.5, 3.5, CZ, 0x3a4a55));
    kit.push(boxPart(0.3, 0.3, 2.7, CX + 1.5, 3.5, CZ, 0x3a4a55));
    kit.push(boxPart(0.14, 0.7, 0.14, CX - 1.3, 3.95, CZ, 0x3a4a55));
    kit.push(boxPart(0.14, 0.7, 0.14, CX + 1.3, 3.95, CZ, 0x3a4a55));
    kit.push(boxPart(3.4, 0.8, 0.14, CX, 4.25, CZ, 0x222831));
    for (const sx of [-3.2, 3.2]) {
      kit.push(boxPart(1.2, 0.55, 0.7, CX + sx, 0.28, CZ + 2.8, 0x6b4a2e));
      kit.push(boxPart(1.05, 0.08, 0.55, CX + sx, 0.56, CZ + 2.8, 0x3b2a1c));
      kit.push(boxPart(0.7, 0.5, 0.5, CX + sx, 0.8, CZ + 2.8, 0x4f7a32));
    }
    for (const sx of [-2.6, 2.6]) kit.push(cylPart(0.12, 0.14, 0.9, 10, CX + sx, 0.45, CZ - 2.6, 0x5a5e64));
    kit.push(cylPart(0.07, 0.09, 3.4, 8, CX - 4, 1.7, CZ + 3.2, 0x2e3136));
    kit.push(cylPart(0.07, 0.09, 3.4, 8, CX + 4, 1.7, CZ + 3.2, 0x2e3136));
    const kitGeo = mergeGeometries(kit, false);
    kit.forEach((g) => g.dispose());
    if (kitGeo) {
      const mesh = new THREE.Mesh(kitGeo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.45 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh); this.myGeo(kitGeo);
    }
    const glow: THREE.BufferGeometry[] = [];
    glow.push(boxPart(0.35, 0.18, 0.35, CX - 4, 3.45, CZ + 3.2, 0xffd23f));
    glow.push(boxPart(0.5, 0.3, 0.15, CX + 4, 3.45, CZ + 3.2, 0xffd23f));
    const glowGeo = mergeGeometries(glow, false);
    glow.forEach((g) => g.dispose());
    if (glowGeo) {
      const mesh = new THREE.Mesh(glowGeo, this.glowMat);
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh); this.myGeo(glowGeo);
    }
    const signGeo = new THREE.PlaneGeometry(3.1, 0.6).rotateY(Math.PI).translate(CX, 4.25, CZ - 0.09);
    const sign = new THREE.Mesh(signGeo, this.signMat);
    sign.castShadow = false; sign.matrixAutoUpdate = false; sign.updateMatrix();
    this.group.add(sign); this.myGeo(signGeo);
    this.restRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
  }

  private buildBell() {
    // Brass bell: flared body + crown + lip merged into one swinging mesh.
    const bp: THREE.BufferGeometry[] = [];
    bp.push(tint(new THREE.CylinderGeometry(0.42, 0.95, 1.1, 14).toNonIndexed().translate(0, -0.55, 0), 0xd8a832));
    bp.push(tint(new THREE.CylinderGeometry(0.3, 0.48, 0.35, 14).toNonIndexed().translate(0, -0.1, 0), 0xb8862e));
    bp.push(tint(new THREE.TorusGeometry(0.95, 0.07, 8, 20).toNonIndexed().rotateX(Math.PI / 2).translate(0, -1.1, 0), 0xe8c84a));
    const bellGeo = mergeGeometries(bp, false);
    bp.forEach((g) => g.dispose());
    if (bellGeo) {
      this.bellMesh = new THREE.Mesh(bellGeo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.45 }));
      this.bellMesh.castShadow = false;
      this.bellPivot.add(this.bellMesh); this.myGeo(bellGeo);
    }
    this.bellPivot.position.set(CX, 3.35, CZ);
    this.live.add(this.bellPivot);
    const orbGeo = new THREE.SphereGeometry(0.16, 10, 8);
    const orb = new THREE.Mesh(orbGeo, this.glowMat);
    orb.position.y = -1.15; orb.castShadow = false;
    this.bellPivot.add(orb);
    this.myGeo(orbGeo);
    this.tollRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.live });
  }

  start() {
    if (this.running || this.disposed || this.game.dead) return;
    this.running = true; // update() shows live only if visibility changes
    this.timeLeft = 60 + Math.floor(Math.random() * 31);
    this.tollT = 0.2; this.tolling = false; this.swing = 0;
    this.hits = 0; this.flat = 0; this.cool = 0; this.dancing = false;
    this.spawnChoir();
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-east-choir-bell', text: 'Harmonise on the toll' });
    this.game.hud.toast('CHOIR BELL', 'Join on the toll - not between tolls');
  }

  stop() {
    if (!this.running) return;
    this.running = false; // update() hides live only if visibility changes
    this.tolling = false; this.dancing = false;
    this.clearChoir();
    this.clearCar();
    this.setHud('');
  }

  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy(): boolean { return this.running; }

  private spawnChoir() {
    this.clearChoir();
    const spots: [number, number][] = [[-2.2, 1.6], [-0.8, 2.4], [0.8, 2.4], [2.2, 1.6]];
    for (let i = 0; i < 4; i++) {
      try {
        const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
        m.applyLook(randomLook('casual', i % 2 === 1, () => 0.23 + i * 0.11));
        m.object.position.set(CX + spots[i][0], 0, CZ + spots[i][1]);
        m.object.rotation.y = Math.PI; // face the street, south
        m.object.name = 'crown-east-choir-singer';
        m.whenReady.then(() => { if (!this.disposed && this.running) m.play('idle', 0); }).catch(() => {});
        this.live.add(m.object);
        this.choir.push(m);
      } catch { /* choir short-handed, still playable */ }
    }
  }

  private clearChoir() {
    for (const m of this.choir) this.live.remove(m.object);
    this.choir.length = 0;
  }

  private spawnCar() {
    this.clearCar();
    try {
      // Parked at the kerb bay, 6.5 m from the street centre line.
      this.car = this.game.spawnVehicle('sedan', _pos.set(CX + 6, 0.9, -485.5), Math.PI / 2, 0x2a6fd8);
      if (this.car) this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private clearCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  private toll() {
    this.tolling = true;
    this.swing = 1;
    if (this.glowMat.emissiveIntensity !== 2.2) this.glowMat.emissiveIntensity = 2.2;
    if (!this.tollRingWhite) { this.tollRingWhite = true; this.tollRing.setColor(0xffffff); }
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', {
      volume: 0.65, position: _pos.set(CX, 3.2, CZ),
    });
  }

  private onHarmonise() {
    if (!this.running || this.cool > 0) return;
    this.cool = 0.8;
    if (!this.tolling) {
      this.flat++;
      this.timeLeft -= 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _pos.set(CX, 1.2, CZ) });
      this.game.hud.toast('FLAT -10s', 'Wait for the bell, then harmonise');
      return;
    }
    this.hits++;
    this.swing = 1;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.55, position: _pos.set(CX, 1.2, CZ) });
    this.game.hud.toast(`HARMONISING ${this.hits}/${NEED}`, this.hits >= NEED ? 'The choir carries you' : 'On the toll - beautiful');
    if (this.hits >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'choir harmony' });
      this.game.hud.toast('HARMONY BANKED', `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-east-choir-bell' });
      this.stop();
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if ((this.game.gfx.camera.position.x - CX) ** 2 + (this.game.gfx.camera.position.z - CZ) ** 2 > NEAR * NEAR) return;
    if (this.shownGroup !== true) { this.shownGroup = true; this.group.visible = true; }
    const wantLive = this.running;
    if (this.shownLive !== wantLive) { this.shownLive = wantLive; this.live.visible = wantLive; }
    const d = Math.min(dt, 0.05);
    // Auto-start: once a second, every 6 real minutes inside 10:00-20:00.
    this.secAcc += dt;
    if (this.secAcc >= 1) {
      this.secAcc = 0;
      if (!this.running && this.game.time >= this.nextAuto) {
        const h = this.game.gfx.timeOfDay;
        if (h >= 10 && h < 20) this.start();
        else this.nextAuto = this.game.time + 60;
      }
    }
    if (!this.running) {
      this.game.frameBlips.push(this.blip);
      if (!this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
          this.setHud('CHOIR BELL - join on the toll');
          (this.game as any).interact?.offer({
            id: 'crown-east-choir-bell-join', x: CX, y: 1, z: CZ, r: 7, priority: 3,
            label: 'Join the choir - harmonise on the toll',
            act: () => this.start(),
          });
        } else this.setHud('');
      } else this.setHud('');
      return;
    }
    this.nextAuto = Math.max(this.nextAuto, this.game.time + 360);
    // Toll check at 10 Hz only while live.
    this.tollT -= d;
    if (this.tollT <= 0) {
      this.tollT = TOLL_PERIOD;
      this.toll();
    }
    if (this.tolling && this.tollT < TOLL_PERIOD - TOLL_WINDOW) {
      this.tolling = false;
      if (this.glowMat.emissiveIntensity !== 0.6) this.glowMat.emissiveIntensity = 0.6;
      if (this.tollRingWhite) { this.tollRingWhite = false; this.tollRing.setColor(0xffd23f); }
    }
    if (this.swing > 0.01) {
      this.swing = Math.max(0, this.swing - d * 1.6);
      const r = Math.sin(this.game.time * 11) * 0.14 * this.swing;
      if (r !== this.lastSwingRot) { this.lastSwingRot = r; this.bellPivot.rotation.z = r; }
    } else if (this.lastSwingRot !== 0) { this.lastSwingRot = 0; this.bellPivot.rotation.z = 0; }
    const wantDance = this.tolling;
    if (wantDance !== this.dancing) {
      this.dancing = wantDance;
      for (const m of this.choir) { try { m.play(wantDance ? 'dance' : 'idle', 0.2); } catch { /* not ready */ } }
    }
    for (const m of this.choir) m.update(d);
    this.cool = Math.max(0, this.cool - d);
    this.timeLeft -= d;
    this.game.frameBlips.push(this.blip);
    if (this.timeLeft <= 0) {
      this.game.hud.toast('THE BELL FALLS SILENT', 'The choir rests');
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-east-choir-bell' });
      this.stop();
      return;
    }
    if (!this.game.player.vehicle && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'crown-east-choir-bell-harmonise', x: CX, y: 1, z: CZ, r: 8, priority: 4,
          label: this.tolling ? 'Harmonise - on the toll!' : 'Harmonise (wait for the bell)',
          act: () => this.onHarmonise(),
        });
      }
    }
    this.setHud(`CHOIR ${this.hits}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${this.tolling ? 'TOLL NOW' : 'wait for the bell'}`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, hits: this.hits, flat: this.flat, tolling: this.tolling, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), choir: this.choir.length, car: !!this.car };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.live);
    for (const g of this.myGeos) g.dispose();
    this.glowMat.dispose();
    this.signMat.dispose();
    this.restRing?.remove();
    this.tollRing?.remove();
    this.hud?.remove();
    delete (this.game as any).crownEastChoirBell;
  }
}
