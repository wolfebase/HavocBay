import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// Crown Heights x = 0 kerb: the coin is the foam. A stone fountain on the
// pavement west of the street foams only in bursts, so you drop your coin
// while the foam rises - a dry drop costs 10 s. 6 good drops bank PAY.job.
// Pavement at (-12, -424), ground y 0, lanes free. Auto-starts every 6 real
// minutes at 09:00-21:00 for 60-90 s. At rest only a COIN sign and one ring.
const CX = -12, CZ = -424;
const NEAR = 300;
const NEED = 6;
const FOAM_PERIOD = 3.2; // seconds between foam bursts
const FOAM_WINDOW = 1.6; // seconds the foam rises
const FOAM_N = 14;
const _pos = new THREE.Vector3();
const _m = new THREE.Matrix4();

export class CrownZeroCoinFoam implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private live = new THREE.Group();
  private restRing!: InstHandle;
  private foamRing!: InstHandle;
  private foamMat = mats.unique({ color: 0x88ccff, roughness: 0.4, emissive: 0x66ddff, emissiveIntensity: 0.5 });
  private foamLamp: THREE.Mesh | null = null;
  private foamGeo: THREE.BufferGeometry | null = null;
  private foam: ReturnType<typeof inst.batch> | null = null;
  private ped: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#66ddff', size: 8 };
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private foamT = 0; // counts down to next burst
  private foaming = false;
  private foamPhase = 0; // 0..1 progress through the current burst
  private hits = 0;
  private dry = 0;
  private cool = 0;
  private nextAuto = 360; // first auto-start 6 real minutes after boot
  private secAcc = 0;
  private tickAcc = 0;
  private pedCheering = false;

  constructor(private game: Game) {
    (game as any).crownZeroCoinFoam = this;
    this.group.name = 'crown-zero-coin-foam';
    this.live.name = 'crown-zero-coin-foam-live';
    this.live.visible = false;
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.live);
    this.buildRest();
    this.buildFountain();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aee8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildRest() {
    // At rest: only the COIN sign and one 3 m ring. Fountain and ped are run-only.
    props.add(this.group, 'neon', { x: CX, y: 3.2, z: CZ, rotY: Math.PI / 2, text: 'COIN', color: 0xffd23f });
    this.restRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
  }

  private tinted(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const g = geo.toNonIndexed();
    const n = g.attributes.position.count;
    const col = new Float32Array(n * 3);
    const c = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return g;
  }

  private buildFountain() {
    // One merged stone fountain front, facing the street (+x). Basin, rim,
    // back wall, columns, top bowl and foot - all one mesh, vertex-coloured.
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(this.tinted(g, hex));
    };
    const cyl = (rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.CylinderGeometry(rt, rb, h, 14); g.translate(x, y, z); parts.push(this.tinted(g, hex));
    };
    const STONE = 0x9aa0a8, DARK = 0x6e767f, TRIM = 0xd8c98a, WATER = 0x2f7fa8;
    box(3.4, 0.5, 2.2, CX, 0.25, CZ, DARK); // plinth
    box(3.2, 0.55, 1.9, CX, 0.75, CZ, STONE); // basin tub
    box(3.4, 0.18, 2.1, CX, 1.08, CZ, TRIM); // rim
    box(0.45, 1.5, 1.9, CX - 1.35, 1.85, CZ, STONE); // back wall
    box(0.5, 0.18, 2.0, CX - 1.35, 2.65, CZ, TRIM); // back cap
    box(0.35, 1.3, 0.35, CX - 0.9, 1.75, CZ - 0.7, DARK); // columns
    box(0.35, 1.3, 0.35, CX - 0.9, 1.75, CZ + 0.7, DARK);
    cyl(0.55, 0.4, 0.5, CX - 1.35, 2.85, CZ, STONE); // upper bowl
    cyl(0.55, 0.55, 0.1, CX - 1.35, 3.12, CZ, TRIM);
    cyl(0.12, 0.16, 0.5, CX - 1.35, 2.45, CZ, DARK); // spout stem
    cyl(0.34, 0.34, 0.12, CX - 1.05, 1.15, CZ, WATER); // water surface disc
    box(0.9, 0.12, 0.5, CX + 1.2, 0.06, CZ, TRIM); // coin slot step
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.live.add(mesh);
    }
    // Foam lamp: one small glowing orb on a pole beside the bowl.
    this.foamGeo = new THREE.SphereGeometry(0.22, 12, 10);
    this.foamLamp = new THREE.Mesh(this.foamGeo, this.foamMat);
    this.foamLamp.position.set(CX - 1.35, 3.65, CZ);
    this.foamLamp.castShadow = false;
    this.live.add(this.foamLamp);
    this.foam = inst.batch('sphere', FOAM_N, { owner: this.live, base: new THREE.Matrix4().makeScale(0.4, 0.4, 0.4), color: 0xe8fbff });
    if (this.foam) this.foam.visible = false;
    this.foamRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x66ddff, owner: this.live });
    this.foamRing.setVisible(false);
  }

  start() {
    if (this.running || this.disposed || this.game.dead) return;
    this.running = true;
    this.live.visible = true;
    this.timeLeft = 60 + Math.floor(Math.random() * 31);
    this.foamT = 0.2; this.foaming = false; this.foamPhase = 0;
    this.hits = 0; this.dry = 0; this.cool = 0; this.pedCheering = false;
    this.spawnPed();
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-zero-coin-foam', text: 'Drop a coin while the foam rises' });
    this.game.hud.toast('COIN FOAM', 'Drop while the foam rises - not between bursts');
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.live.visible = false;
    this.foaming = false; this.foamPhase = 0;
    if (this.foam) this.foam.visible = false;
    this.foamRing.setVisible(false);
    this.foamMat.emissiveIntensity = 0.5;
    this.clearPed();
    this.setHud('');
  }

  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy(): boolean { return this.running; }

  private spawnPed() {
    this.clearPed();
    try {
      const m = new CharacterModel(MODELS['k-male-a'] ?? MODELS.man);
      m.applyLook(randomLook('casual', false, () => 0.31));
      m.object.position.set(CX + 2.2, 0, CZ + 1.4);
      m.object.rotation.y = -Math.PI / 2; // face the fountain / street
      m.object.name = 'crown-zero-urchin';
      m.whenReady.then(() => { if (!this.disposed && this.running) m.play('idle', 0); }).catch(() => {});
      this.live.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }

  private clearPed() {
    if (this.ped) this.live.remove(this.ped.object);
    this.ped = null;
    this.pedCheering = false;
  }

  private onDrop() {
    if (!this.running || this.cool > 0) return;
    this.cool = 0.8;
    if (!this.foaming) {
      this.dry++;
      this.timeLeft -= 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _pos.set(CX, 1.2, CZ) });
      this.game.hud.toast('DRY DROP -10s', 'Wait for the foam, then drop');
      return;
    }
    this.hits++;
    this.foamMat.emissiveIntensity = 3;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: _pos.set(CX, 1.2, CZ) });
    this.game.hud.toast(`COIN IN FOAM ${this.hits}/${NEED}`, this.hits >= NEED ? 'The fountain keeps your coin' : 'Splash - in the foam!');
    if (this.hits >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'coin foam fountain' });
      this.game.hud.toast('FOUNTAIN BANKED', `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-zero-coin-foam' });
      this.stop();
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  // 10 Hz foam check, only while live: burst timing + foam sphere animation.
  private foamTick() {
    const raining = (this.game as any).weather?.raining === true;
    const window = raining ? FOAM_WINDOW + 0.3 : FOAM_WINDOW;
    if (!this.foaming) {
      this.foamT -= 0.1;
      if (this.foamT <= 0) {
        this.foaming = true;
        this.foamPhase = 0;
        this.foamT = window;
        if (this.foam) this.foam.visible = true;
        this.foamRing.setVisible(true);
        this.foamMat.emissiveIntensity = 2.2;
        (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/splash_001.ogg', { volume: 0.5, position: _pos.set(CX, 1.2, CZ) });
      }
    } else {
      this.foamT -= 0.1;
      this.foamPhase = 1 - Math.max(0, this.foamT) / window;
      if (this.foamT <= 0) {
        this.foaming = false;
        this.foamT = FOAM_PERIOD - window;
        this.foamPhase = 0;
        if (this.foam) this.foam.visible = false;
        this.foamRing.setVisible(false);
        this.foamMat.emissiveIntensity = 0.5;
      }
    }
    if (this.foaming && this.foam) {
      for (let i = 0; i < FOAM_N; i++) {
        const a = (i / FOAM_N) * Math.PI * 2 + this.foamPhase * 1.2;
        const r = 0.55 + (i % 4) * 0.22;
        const y = 1.25 + ((i * 0.37 + this.foamPhase * 0.9) % 1) * (1.1 + this.foamPhase * 0.5);
        const s = 0.7 + this.foamPhase * 0.5;
        _m.makeScale(s, s, s);
        _m.setPosition(CX - 1.1 + Math.cos(a) * r, y, CZ + Math.sin(a) * r);
        this.foam.setMatrixAt(i, _m);
      }
      this.foam.instanceMatrix.needsUpdate = true;
      this.foamRing.setColor(0xffffff);
    } else if (this.foamRing) {
      this.foamRing.setColor(0x66ddff);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.live.visible = near && this.running;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    this.secAcc += dt;
    if (this.secAcc >= 1) {
      this.secAcc = 0;
      if (!this.running && this.game.time >= this.nextAuto) {
        const h = this.game.gfx.timeOfDay;
        if (h >= 9 && h < 21) this.start();
        else this.nextAuto = this.game.time + 60;
      }
    }
    if (!this.running) {
      this.game.frameBlips.push(this.blip);
      if (!this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
          this.setHud('COIN FOAM - join on the foam');
          (this.game as any).interact?.offer({
            id: 'crown-zero-coin-foam-join', x: CX, y: 1, z: CZ, r: 7, priority: 3,
            label: 'Join the fountain - drop on the foam',
            act: () => this.start(),
          });
        } else this.setHud('');
      } else this.setHud('');
      return;
    }
    this.nextAuto = Math.max(this.nextAuto, this.game.time + 360);
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0;
      this.foamTick();
    }
    if (!this.foaming) this.foamMat.emissiveIntensity = Math.max(0.5, this.foamMat.emissiveIntensity - d * 3);
    const wantCheer = this.foaming;
    if (wantCheer !== this.pedCheering && this.ped) {
      this.pedCheering = wantCheer;
      try { this.ped.play(wantCheer ? 'dance' : 'idle', 0.2); } catch { /* not ready */ }
    }
    if (this.ped) this.ped.update(d);
    this.cool = Math.max(0, this.cool - d);
    this.timeLeft -= d;
    this.game.frameBlips.push(this.blip);
    if (this.timeLeft <= 0) {
      this.game.hud.toast('THE FOAM SETTLES', 'The fountain rests');
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-zero-coin-foam' });
      this.stop();
      return;
    }
    if (!this.game.player.vehicle && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'crown-zero-coin-foam-drop', x: CX, y: 1, z: CZ, r: 8, priority: 4,
          label: this.foaming ? 'Drop a coin - FOAM RISING!' : 'Drop a coin (wait for foam)',
          act: () => this.onDrop(),
        });
      }
    }
    this.setHud(`FOAM ${this.hits}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${this.foaming ? 'DROP NOW' : 'wait for foam'}`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, hits: this.hits, dry: this.dry, foaming: this.foaming, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), ped: !!this.ped };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.live);
    this.foamGeo?.dispose();
    this.foamMat.dispose();
    this.foam?.dispose();
    this.restRing?.remove();
    this.foamRing?.remove();
    this.hud?.remove();
    delete (this.game as any).crownZeroCoinFoam;
  }
}
