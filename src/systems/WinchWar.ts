import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = -280, CZ = 60;         // load / show spot: docks yard, clear of every road
const PX = -296, RX = -264;       // player tug west, rival tug east (load between them)
const NEAR = 300;
const GREEN_LO = 38, GREEN_HI = 68, SNAP_AT = 86;
const WAR_LEN = 180, HOLD_GOAL = 60, SNAP_COST = 10;

function box(w: number, h: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return g.toNonIndexed();
}

export class WinchWar implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ringStart!: InstHandle;
  private ringRival!: InstHandle;
  private ringLoad!: InstHandle;
  private playerTug = new THREE.Group();
  private rivalTug = new THREE.Group();
  private loadMesh = new THREE.Group();
  private beaconMat = mats.unique({ color: 0x221100, emissive: 0xffcc33, emissiveIntensity: 1 });
  private cableMat = mats.uniqueBasic({ color: 0xcccccc });
  private cableGeo: THREE.BufferGeometry;
  private cable: THREE.Line;
  private cablePos: Float32Array;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };

  private state: 'idle' | 'war' = 'idle';
  private tension = 30;
  private warT = 0;
  private held = 0;
  private earned = 0;
  private lean = 0;
  private snapT = 0;
  private restT = 0;
  private rivalT = 2;
  private pullAnim = 0;
  private acc = 0;
  private band = -1;
  private broken = false;

  constructor(private game: Game) {
    (game as any).winchWar = this;
    this.group.name = 'winch-war';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.cablePos = new Float32Array(21 * 3);
    this.cableGeo = new THREE.BufferGeometry();
    this.cableGeo.setAttribute('position', new THREE.BufferAttribute(this.cablePos, 3));
    this.cable = new THREE.Line(this.cableGeo, this.cableMat);
    this.cable.frustumCulled = false;
    this.cable.renderOrder = 2;
    this.group.add(this.cable);
    this.ringStart = inst.add('ring', { x: PX, y: 0.06, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.ringRival = inst.add('ring', { x: RX, y: 0.06, z: CZ, scale: 2.4, color: 0xff5533, owner: this.group });
    this.ringLoad = inst.add('ringThin', { x: CX, y: 0.06, z: CZ, scale: 4.5, color: 0x3cdc5a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'war') this.end(false); });
    this.updateCable();
  }

  private build() {
    this.playerTug.position.set(PX, 0, CZ);
    this.rivalTug.position.set(RX, 0, CZ);
    this.playerTug.add(this.makeTug(0x2a6fd8, 0xffd23f));
    this.rivalTug.add(this.makeTug(0xb03030, 0xff5533));
    this.group.add(this.playerTug, this.rivalTug);
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.32, 10, 8), this.beaconMat);
    beacon.position.set(PX, 2.6, CZ);
    beacon.castShadow = false;
    this.group.add(beacon);
    this.loadMesh.position.set(CX, 0, CZ);
    this.loadMesh.add(this.makeLoad());
    this.group.add(this.loadMesh);
    const signParts: THREE.BufferGeometry[] = [
      box(0.25, 3.2, 0.25, CX - 6, 1.6, CZ + 4.5),
      box(0.25, 3.2, 0.25, CX + 6, 3.0, CZ + 4.5),
      box(13, 1.1, 0.2, CX, 3.3, CZ + 4.5),
    ];
    const signGeo = mergeGeometries(signParts, false);
    signParts.forEach((g) => g.dispose());
    if (signGeo) {
      const sign = new THREE.Mesh(signGeo, mats.std({ color: 0x1c2b3a, roughness: 0.7, emissive: 0x223a55, emissiveIntensity: 0.4 }));
      sign.castShadow = false;
      this.group.add(sign);
    }
  }

  private makeTug(bodyColor: number, trimColor: number): THREE.Group {
    const g = new THREE.Group();
    const chassis = mergeGeometries([
      box(4.4, 0.8, 2.2, 0, 0.7, 0),
      box(1.4, 1.1, 2.0, -1.2, 1.5, 0),
      box(2.2, 0.9, 2.1, 1.0, 1.35, 0),
      box(0.9, 0.9, 2.0, 1.9, 1.9, 0),
    ], false);
    if (chassis) {
      const m = new THREE.Mesh(chassis, mats.std({ color: bodyColor, roughness: 0.45, metalness: 0.5 }));
      m.castShadow = false;
      g.add(m);
    }
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 1.6, 12).rotateZ(Math.PI / 2),
      mats.std({ color: trimColor, roughness: 0.4, metalness: 0.7 }));
    drum.position.set(1.9, 1.25, 0);
    drum.castShadow = false;
    g.add(drum);
    const wheelGeo = new THREE.CylinderGeometry(0.55, 0.55, 0.4, 12).rotateX(Math.PI / 2);
    const wheelMat = mats.std({ color: 0x111111, roughness: 0.9 });
    for (const [wx, wz] of [[-1.5, 1.15], [-1.5, -1.15], [1.5, 1.15], [1.5, -1.15]] as const) {
      const w = new THREE.Mesh(wheelGeo, wheelMat);
      w.position.set(wx, 0.55, wz);
      w.castShadow = false;
      g.add(w);
    }
    return g;
  }

  private makeLoad(): THREE.Group {
    const g = new THREE.Group();
    const body = mergeGeometries([
      box(3.4, 1.6, 2.4, 0, 1.1, 0),
      box(3.6, 0.3, 2.6, 0, 0.25, 0),
      box(3.6, 0.3, 2.6, 0, 2.05, 0),
    ], false);
    if (body) {
      const m = new THREE.Mesh(body, mats.std({ color: 0xc87a2e, roughness: 0.6, metalness: 0.3 }));
      m.castShadow = false;
      g.add(m);
    }
    const hook = new THREE.Mesh(new THREE.BoxGeometry(0.3, 1.1, 0.3), mats.std({ color: 0x888888, roughness: 0.35, metalness: 0.85 }));
    hook.position.set(0, 2.6, 0);
    hook.castShadow = false;
    g.add(hook);
    return g;
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 12 && h < 20;
  }

  private sound(path: string) {
    (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  start() {
    if (this.state === 'war' || this.restT > 0 || this.disposed) return;
    this.state = 'war';
    this.tension = 34;
    this.warT = WAR_LEN;
    this.held = 0;
    this.earned = 0;
    this.lean = 0;
    this.snapT = 0;
    this.broken = false;
    this.rivalT = 2.2;
    this.acc = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'winch-war', text: 'Hold the cable in the green band for 60 seconds' });
    this.game.hud.toast('WINCH WAR', 'Hold tension in the green - pull, do not yank');
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  stop() { if (this.state === 'war') this.end(false); }

  private pull() {
    if (this.state !== 'war' || this.snapT > 0) return;
    this.tension = Math.min(100, this.tension + 13 + Math.random() * 4);
    this.lean -= 0.16;
    this.pullAnim = 0.35;
    this.sound('/assets/audio/kenney-interface-sounds/click_002.ogg');
  }

  private rivalPull() {
    if (this.state !== 'war' || this.snapT > 0) return;
    this.tension = Math.min(100, this.tension + 9 + Math.random() * 5);
    this.lean += 0.2;
  }

  private snap() {
    this.tension = 12;
    this.snapT = SNAP_COST;
    this.broken = true;
    this.game.hud.toast('CABLE SNAPPED', `Over-tension - 10 seconds to re-rig`);
    this.sound('/assets/audio/kenney-interface-sounds/drop_001.ogg');
  }

  private end(win: boolean) {
    if (this.state !== 'war') return;
    this.state = 'idle';
    this.broken = false;
    this.restT = 6;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'winch war hold' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'winch-war' });
      this.game.hud.toast('LOAD HELD', `+${PAY.gig} dollars gig paid`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'winch-war' });
      this.game.hud.toast('WAR OVER', `Held ${this.held} of ${HOLD_GOAL} seconds`);
    }
    this.setHud('');
  }

  busy(): boolean { return this.state === 'war'; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private updateCable() {
    const x0 = PX + 2.2, x1 = RX - 2.2;
    const sag = this.broken ? 2.1 : (1 - this.tension / 100) * 1.25 + 0.12;
    const hookX = CX + this.lean * 3;
    for (let i = 0; i <= 20; i++) {
      const t = i / 20;
      const x = x0 + (x1 - x0) * t;
      let y = 1.35 - Math.sin(t * Math.PI) * sag;
      if (Math.abs(x - hookX) < 1.6) y = Math.max(y, 3.05 - Math.abs(x - hookX) * 0.2);
      this.cablePos[i * 3] = x;
      this.cablePos[i * 3 + 1] = y;
      this.cablePos[i * 3 + 2] = CZ;
    }
    this.cableGeo.attributes.position.needsUpdate = true;
    const b = this.tension < GREEN_LO ? 0 : this.tension <= GREEN_HI ? 1 : this.tension >= SNAP_AT ? 3 : 2;
    if (b !== this.band) {
      this.band = b;
      this.cableMat.color.setHex(b === 1 ? 0x3cdc5a : b === 2 ? 0xffc833 : b === 3 ? 0xff2211 : 0xffaa33);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.restT > 0) this.restT -= d;
    if (this.pullAnim > 0) this.pullAnim -= d;
    const p = this.game.player.position;
    const pdx = p.x - CX, pdz = p.z - CZ;
    const playerNear = pdx * pdx + pdz * pdz < 120 * 120;

    if (this.state === 'war') {
      if (this.snapT > 0) {
        this.snapT -= d;
        if (this.snapT <= 0) { this.snapT = 0; this.broken = false; this.tension = 22; }
      } else {
        this.warT -= d;
        this.tension = Math.max(0, this.tension - 3.4 * d);
        this.lean *= Math.max(0, 1 - d * 1.4);
        this.rivalT -= d;
        if (this.rivalT <= 0) { this.rivalT = 1.8 + Math.random() * 2.2; this.rivalPull(); }
        if (this.tension >= SNAP_AT) this.snap();
        this.acc += d;
        if (this.acc >= 1) {
          this.acc -= 1;
          if (this.tension >= GREEN_LO && this.tension <= GREEN_HI) {
            this.held++;
            this.earned += PAY.petty;
            this.game.bus.emit('cash', { amount: PAY.petty, reason: 'winch war green second' });
            if (this.held >= HOLD_GOAL) { this.end(true); }
          }
        }
        if (this.state === 'war' && this.warT <= 0) this.end(false);
      }
      this.game.frameBlips.push(this.blip);
      if (playerNear) {
        const pd = (p.x - PX) * (p.x - PX) + (p.z - CZ) * (p.z - CZ);
        if (pd < 42.25 && !this.game.dead) {
          (this.game as any).interact?.offer({
            id: 'winch-war-pull', x: PX, y: 1, z: CZ, r: 6.5, priority: 4, vehicleOk: true,
            label: this.snapT > 0 ? `Re-rigging - ${Math.ceil(this.snapT)}s` : `PULL the cable - tension ${Math.round(this.tension)}`,
            act: () => this.pull(),
          });
        }
        this.setHud(this.snapT > 0
          ? `WINCH WAR - cable snapped, re-rigging ${Math.ceil(this.snapT)}s`
          : `WINCH WAR  tension ${Math.round(this.tension)}  green ${GREEN_LO}-${GREEN_HI}  held ${this.held}/${HOLD_GOAL}  ${Math.max(0, Math.ceil(this.warT))}s`);
      } else this.setHud('');
    } else {
      this.tension = Math.max(0, this.tension - 2 * d);
      if (this.open() && this.restT <= 0 && !this.game.dead && playerNear) {
        const pd = (p.x - PX) * (p.x - PX) + (p.z - CZ) * (p.z - CZ);
        if (pd < 42.25) {
          (this.game as any).interact?.offer({
            id: 'winch-war-start', x: PX, y: 1, z: CZ, r: 6.5, priority: 4, vehicleOk: true,
            label: `Start a winch war - hold 60 green seconds for ${PAY.gig} dollars`,
            act: () => this.start(),
          });
        }
        this.setHud(this.open() ? 'WINCH WAR - tug the load, hold the green band' : 'WINCH WAR opens 12:00-20:00');
        this.game.frameBlips.push(this.blip);
      } else this.setHud('');
    }
    // idle animation only when it can be seen; load slides with the pull lean
    const t = this.game.time;
    this.loadMesh.position.x = CX + this.lean * 3;
    this.loadMesh.rotation.z = this.lean * 0.04;
    this.playerTug.position.x = PX + (this.pullAnim > 0 ? -0.12 : 0) - Math.sin(t * 1.1) * 0.02;
    this.rivalTug.position.x = RX + Math.sin(t * 0.9 + 1) * 0.03;
    this.beaconMat.emissiveIntensity = 0.7 + Math.sin(t * 3.2) * 0.5;
    this.ringStart.setVisible(this.state !== 'war');
    this.ringLoad.setVisible(this.state === 'war');
    this.updateCable();
  }

  debug() {
    return {
      active: this.state === 'war',
      visible: this.group.visible,
      tension: Math.round(this.tension),
      held: this.held,
      earned: this.earned,
      open: this.open(),
      warLeft: Math.max(0, Math.round(this.warT)),
    };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.cableGeo.dispose();
    this.beaconMat.dispose();
    this.cableMat.dispose();
    this.ringStart.remove(); this.ringRival.remove(); this.ringLoad.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).winchWar;
  }
}
