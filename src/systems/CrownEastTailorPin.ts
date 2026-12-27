import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

// Crown Heights east kerb - the turn is the pin: a garment only pins while
// the mannequin turns toward the tailor, so you pin on the turn, not on a
// hem list. Pavement west of street x = 164 at (152, -428), ground y 0.
// Auto-starts every 6 real minutes at 09:00-19:00 for 60-90 s; 6 on-turn
// pins pay PAY.job, a flat pin costs 10 s. At rest only a TAILOR sign and one
// ring. The fitting stand, lamp and car appear only while a fitting runs; lanes stay free.
const CX = 152, CZ = -428;
const NEAR = 300;
const NEED = 6;
const TURN_SPEED = 0.75; // rad/s: a full turn every ~8.4 s
const WINDOW = 0.6; // rad: mannequin must face the tailor within this
const CHECK_PERIOD = 0.1; // 10 Hz turn check, only while live
const _pos = new THREE.Vector3();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  _c.set(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class CrownEastTailorPin implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private live = new THREE.Group();
  private restRing!: InstHandle;
  private liveRing!: InstHandle;
  private pinDots: InstHandle[] = [];
  private glowMat: THREE.MeshStandardMaterial;
  private frontGeo: THREE.BufferGeometry | null = null;
  private mannequinGeo: THREE.BufferGeometry | null = null;
  private turntableGeo: THREE.BufferGeometry | null = null;
  private pivot = new THREE.Group();
  private tailor: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private yaw = 0;
  private inWindow = false;
  private checkAcc = 0;
  private hits = 0;
  private flat = 0;
  private cool = 0;
  private nextAuto = 360; // first auto-start 6 real minutes after boot
  private secAcc = 0;

  constructor(private game: Game) {
    (game as any).crownEastTailorPin = this;
    this.group.name = 'crown-east-tailor-pin';
    this.live.name = 'crown-east-tailor-pin-live';
    this.live.visible = false;
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.live);
    this.glowMat = mats.unique({ color: 0x333333, roughness: 0.4, emissive: 0xffd23f, emissiveIntensity: 0.6 });
    this.buildRest();
    this.buildFront();
    this.buildMannequin();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildRest() {
    // At rest: only the TAILOR sign and one ring of 3 m. Front, stand and car are run-only.
    props.add(this.group, 'neon', { x: CX, y: 3.2, z: CZ, rotY: -Math.PI / 2, text: 'TAILOR', color: 0xffd23f });
    this.restRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
  }

  private buildFront() {
    // One merged stone shop front facing the street (+x), on the pavement.
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = tint(new THREE.BoxGeometry(w, h, d).toNonIndexed(), hex);
      g.translate(x, y, z); parts.push(g);
    };
    const wx = CX - 3.2; // wall face
    box(0.5, 4.6, 11, wx, 2.3, CZ, 0x9a938a); // stone wall
    box(0.7, 4.6, 0.7, wx + 0.1, 2.3, CZ - 5.2, 0x7d766d); // pilasters
    box(0.7, 4.6, 0.7, wx + 0.1, 2.3, CZ + 5.2, 0x7d766d);
    box(0.7, 4.6, 0.7, wx + 0.1, 2.3, CZ, 0x7d766d);
    box(0.9, 0.4, 11.8, wx + 0.1, 4.8, CZ, 0x4a423a); // cornice
    box(0.3, 3.2, 1.4, wx + 0.25, 1.6, CZ - 3.4, 0x2a3038); // door
    box(0.32, 0.12, 1.6, wx + 0.25, 3.3, CZ - 3.4, 0xd8a832); // door trim
    box(0.25, 2.0, 2.4, wx + 0.2, 2.0, CZ + 2.6, 0x20303c); // window glass
    box(0.28, 2.2, 0.12, wx + 0.22, 2.0, CZ + 1.45, 0x4a423a); // window frame
    box(0.28, 2.2, 0.12, wx + 0.22, 2.0, CZ + 3.75, 0x4a423a);
    box(0.28, 0.12, 2.5, wx + 0.22, 3.1, CZ + 2.6, 0x4a423a);
    // Striped awning over the window.
    for (let i = 0; i < 5; i++) box(1.5, 0.08, 0.55, wx + 0.85, 3.55 - i * 0.03, CZ + 1.45 + i * 0.52, i % 2 ? 0x8a2a3a : 0xe8ddc4);
    box(0.6, 0.12, 3.2, wx + 1.45, 3.38, CZ + 2.6, 0x4a423a); // awning edge
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    this.frontGeo = geo;
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.live.add(mesh);
    }
    props.add(this.live, 'lamp', { x: CX - 2, z: CZ + 4.6 });
    props.add(this.live, 'sign', { x: CX - 1, z: CZ - 4.6, rotY: -Math.PI / 2, text: 'TAILOR', color: 0xff3b8d });
    this.liveRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.2, color: 0xffd23f, owner: this.live });
    // Six pin dots on the turntable, lit one per good pin.
    for (let i = 0; i < NEED; i++) {
      const a = (i / NEED) * Math.PI * 2;
      const h = inst.add('orb', { x: CX + Math.cos(a) * 0.85, y: 0.95, z: CZ + Math.sin(a) * 0.85, scale: 0.09, color: 0xff3b8d, owner: this.live, visible: false });
      this.pinDots.push(h);
    }
  }

  private buildMannequin() {
    // Turntable disc (static) + rotating mannequin on a pole.
    const disc = tint(new THREE.CylinderGeometry(1.05, 1.15, 0.14, 20).toNonIndexed(), 0x4a423a);
    disc.translate(CX, 0.07, CZ);
    const skirt = tint(new THREE.CylinderGeometry(0.3, 1.05, 0.14, 20).toNonIndexed(), 0x6a6258);
    skirt.translate(CX, 0.14, CZ);
    this.turntableGeo = mergeGeometries([disc, skirt], false);
    disc.dispose(); skirt.dispose();
    if (this.turntableGeo) {
      const m = new THREE.Mesh(this.turntableGeo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.4 }));
      m.castShadow = false; m.receiveShadow = true;
      m.matrixAutoUpdate = false; m.updateMatrix();
      this.live.add(m);
    }
    const p: THREE.BufferGeometry[] = [];
    const cyl = (rt: number, rb: number, h: number, x: number, y: number, z: number, rx = 0, rz = 0, hex = 0xd8cbb2) => {
      const g = tint(new THREE.CylinderGeometry(rt, rb, h, 12).toNonIndexed(), hex);
      if (rx) g.rotateX(rx); if (rz) g.rotateZ(rz);
      g.translate(x, y, z); p.push(g);
    };
    const sph = (r: number, x: number, y: number, z: number, hex: number) => {
      const g = tint(new THREE.SphereGeometry(r, 14, 10).toNonIndexed(), hex);
      g.translate(x, y, z); p.push(g);
    };
    cyl(0.05, 0.05, 0.9, 0, 0.45, 0, 0, 0, 0x8a8f96); // pole
    cyl(0.34, 0.42, 0.85, 0, 1.35, 0, 0, 0, 0x8a2a3a); // garment torso
    cyl(0.16, 0.2, 0.35, 0, 1.95, 0, 0, 0, 0xd8cbb2); // neck / chest
    sph(0.19, 0, 2.28, 0, 0xd8cbb2); // head
    sph(0.06, 0.05, 2.34, 0.16, 0x111111); // face mark
    cyl(0.045, 0.045, 0.85, -0.48, 1.55, 0, 0, 0.5, 0xd8cbb2); // arms
    cyl(0.045, 0.045, 0.85, 0.48, 1.55, 0, 0, -0.5, 0xd8cbb2);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    this.mannequinGeo = geo;
    if (geo) {
      const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
      m.castShadow = false;
      this.pivot.add(m);
    }
    this.pivot.position.set(CX, 0.21, CZ);
    this.live.add(this.pivot);
    // Glowing pin orb on the breast: bright while the turn faces the tailor.
    const orbGeo = new THREE.SphereGeometry(0.11, 10, 8);
    const orb = new THREE.Mesh(orbGeo, this.glowMat);
    orb.position.set(0, 1.35, 0.42); orb.castShadow = false;
    this.pivot.add(orb);
    this.myGeos.push(orbGeo);
  }

  private myGeos: THREE.BufferGeometry[] = [];

  start() {
    if (this.running || this.disposed || this.game.dead) return;
    this.running = true;
    this.live.visible = true;
    this.timeLeft = 60 + Math.floor(Math.random() * 31);
    this.yaw = 0; this.inWindow = false; this.checkAcc = 0;
    this.hits = 0; this.flat = 0; this.cool = 0;
    for (const h of this.pinDots) h.setVisible(false);
    this.spawnTailor();
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-east-tailor-pin', text: 'Pin on the turn' });
    this.game.hud.toast('TAILOR FITTING', 'Pin only while the mannequin turns to the tailor');
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.live.visible = false;
    this.inWindow = false;
    this.clearTailor();
    this.clearCar();
    this.setHud('');
  }

  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy(): boolean { return this.running; }

  private spawnTailor() {
    this.clearTailor();
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('business', false, () => 0.31));
      const px = CX + 2.2, pz = CZ + 1.8;
      m.object.position.set(px, 0, pz);
      m.object.rotation.y = Math.atan2(CX - px, CZ - pz); // face the mannequin
      m.object.name = 'crown-east-tailor';
      m.whenReady.then(() => { if (!this.disposed && this.running) m.play('idle', 0); }).catch(() => {});
      this.live.add(m.object);
      this.tailor = m;
    } catch { this.tailor = null; }
  }

  private clearTailor() {
    if (this.tailor) { this.live.remove(this.tailor.object); this.tailor = null; }
  }

  private spawnCar() {
    this.clearCar();
    try {
      // Parked at the kerb bay, 6.5 m from the street centre line.
      this.car = this.game.spawnVehicle('sedan', _pos.set(CX + 5.5, 0.9, CZ), Math.PI / 2, 0x2a6fd8);
      if (this.car) this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private clearCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  private onPin() {
    if (!this.running || this.cool > 0) return;
    this.cool = 0.8;
    if (!this.inWindow) {
      this.flat++;
      this.timeLeft -= 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _pos.set(CX, 1.2, CZ) });
      this.game.hud.toast('FLAT -10s', 'Wait for the turn toward the tailor');
      return;
    }
    this.hits++;
    this.pinDots[this.hits - 1]?.setVisible(true);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.55, position: _pos.set(CX, 1.2, CZ) });
    this.game.hud.toast(`PINNED ${this.hits}/${NEED}`, this.hits >= NEED ? 'The fitting is finished' : 'On the turn - clean pin');
    if (this.hits >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'tailor fitting' });
      this.game.hud.toast('FITTING BANKED', `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-east-tailor-pin' });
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
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.live.visible = near && this.running;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    // Auto-start: once a second, every 6 real minutes inside 09:00-19:00.
    this.secAcc += dt;
    if (this.secAcc >= 1) {
      this.secAcc = 0;
      if (!this.running && this.game.time >= this.nextAuto) {
        const h = this.game.gfx.timeOfDay;
        if (h >= 9 && h < 19) this.start();
        else this.nextAuto = this.game.time + 60;
      }
    }
    if (!this.running) {
      this.game.frameBlips.push(this.blip);
      if (!this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
          this.setHud('TAILOR PIN - fitting on the turn');
          (this.game as any).interact?.offer({
            id: 'crown-east-tailor-pin-join', x: CX, y: 1, z: CZ, r: 7, priority: 3,
            label: 'Start the fitting - pin on the turn',
            act: () => this.start(),
          });
        } else this.setHud('');
      } else this.setHud('');
      return;
    }
    this.nextAuto = Math.max(this.nextAuto, this.game.time + 360);
    // The mannequin turns every frame; the facing check runs at 10 Hz.
    this.yaw += TURN_SPEED * d;
    this.pivot.rotation.y = this.yaw;
    this.checkAcc += d;
    if (this.checkAcc >= CHECK_PERIOD) {
      this.checkAcc = 0;
      const want = Math.atan2((CX + 2.2) - CX, (CZ + 1.8) - CZ);
      const diff = Math.atan2(Math.sin(this.yaw - want), Math.cos(this.yaw - want));
      this.inWindow = Math.abs(diff) < WINDOW;
      this.glowMat.emissiveIntensity = this.inWindow ? 2.4 : 0.5;
      this.liveRing.setColor(this.inWindow ? 0xffffff : 0xffd23f);
    }
    this.tailor?.update(d);
    this.cool = Math.max(0, this.cool - d);
    this.timeLeft -= d;
    this.game.frameBlips.push(this.blip);
    if (this.timeLeft <= 0) {
      this.game.hud.toast('THE FITTING ENDS', 'The tailor packs the pins away');
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-east-tailor-pin' });
      this.stop();
      return;
    }
    if (!this.game.player.vehicle && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'crown-east-tailor-pin-pin', x: CX, y: 1, z: CZ, r: 8, priority: 4,
          label: this.inWindow ? 'Pin - on the turn!' : 'Pin (wait for the turn)',
          act: () => this.onPin(),
        });
      }
    }
    this.setHud(`PIN ${this.hits}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${this.inWindow ? 'TURNING TO TAILOR' : 'wait for the turn'}`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, hits: this.hits, flat: this.flat, inWindow: this.inWindow, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), tailor: !!this.tailor, car: !!this.car };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.live);
    for (const g of this.myGeos) g.dispose();
    this.frontGeo?.dispose();
    this.mannequinGeo?.dispose();
    this.turntableGeo?.dispose();
    this.glowMat.dispose();
    this.restRing?.remove();
    this.liveRing?.remove();
    for (const h of this.pinDots) h.remove();
    this.hud?.remove();
    delete (this.game as any).crownEastTailorPin;
  }
}
