/**
 * S3410 - Crown Heights: a street race starts from the east pavement.
 * The lights are the rival: red, amber and green run on their own, so you
 * only launch on green. Hold the launch offer for 1 s while green for
 * PAY.petty; launching on amber or red costs 10 s. Six clean launches pay
 * PAY.job. A start auto-starts every 5 real minutes and lasts 60-90 s.
 * The rival car revs on street x = 164 only while a start is live; the
 * gantry and starter stand on the west pavement at 152, -368.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 152, CZ = -368;          // pavement of street x = 164
const NEAR = 300;
const RIVAL_X = 168.4, RIVAL_Z = CZ + 2; // east lane of x = 164
const JOIN_R = 4.5, JOIN_HOLD = 1, JOIN_CD = 2.5;
const NEED = 6;
const FIRST_DELAY = 8, REPEAT_DELAY = 300;
const PHASES: { name: string; secs: number }[] = [
  { name: 'RED', secs: 1.4 },
  { name: 'AMBER', secs: 0.9 },
  { name: 'GREEN', secs: 1.8 },
  { name: 'AMBER', secs: 0.9 },
];

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = g.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class CrownNorthRaceStart implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private frameMesh: THREE.Mesh | null = null;
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private rival: Vehicle | null = null;
  private starter: CharacterModel | null = null;

  private redMat = mats.uniqueBasic({ color: 0x3a0d0d });
  private amberMat = mats.uniqueBasic({ color: 0x3a2a08 });
  private greenMat = mats.uniqueBasic({ color: 0x0a3a14 });
  private lampMeshes: THREE.Mesh[] = [];

  private live = false;
  private left = 0;
  private nextIn = FIRST_DELAY;
  private phaseIdx = 0;
  private phaseT = 0;
  private lastPhase = -1;
  private tickAcc = 0;
  private tickN = 0;
  private joinCd = 0;
  private clean = 0;
  private banked = false;

  constructor(private game: Game) {
    (game as any).crownNorthRaceStart = this;
    this.group.name = 'crown-north-race-start';
    this.liveGroup.name = 'crown-north-race-start-live';
    this.liveGroup.visible = false;
    game.gfx.scene.add(this.group, this.liveGroup);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.setLights(0);
  }

  private build() {
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ + 0.6, rotY: Math.PI / 2, text: 'RACE', color: 0xffd23f });
    props.add(this.liveGroup, 'lamp', { x: CX - 4.5, z: CZ - 2, color: 0xffd98a });
    props.add(this.liveGroup, 'floodlight', { x: CX - 4.5, z: CZ - 2, rotY: Math.PI / 2, color: 0xffd23f });

    // One merged gantry frame on the pavement: pole, arm reaching east
    // toward the street, and a dark housing. Lights are separate meshes
    // (three unique materials) so their colours can switch by phase.
    const parts: THREE.BufferGeometry[] = [];
    parts.push(tint(new THREE.BoxGeometry(0.35, 5.2, 0.35), 0x2e3438).translate(CX - 1.2, 2.6, CZ));
    parts.push(tint(new THREE.BoxGeometry(3.4, 0.28, 0.28), 0x2e3438).translate(CX + 0.5, 5.0, CZ));
    parts.push(tint(new THREE.BoxGeometry(0.3, 1.35, 0.42), 0x14181c).translate(CX + 2.1, 4.25, CZ));
    parts.push(tint(new THREE.BoxGeometry(0.5, 0.12, 0.5), 0xd2a63a).translate(CX - 1.2, 5.25, CZ));
    parts.push(tint(new THREE.BoxGeometry(1.6, 0.45, 0.9), 0x6d7a68).translate(CX - 1.2, 0.23, CZ + 2.6));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.4 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.frameMesh = mesh;
      this.liveGroup.add(mesh);
    }
    const matsArr = [this.redMat, this.amberMat, this.greenMat];
    for (let i = 0; i < 3; i++) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.3), matsArr[i]);
      m.position.set(CX + 2.32, 4.85 - i * 0.36, CZ);
      m.rotation.y = Math.PI / 2;
      m.matrixAutoUpdate = false; m.updateMatrix();
      this.lampMeshes.push(m);
      this.liveGroup.add(m);
    }

    const starter = new CharacterModel(MODELS.man);
    starter.applyLook(randomLook('gang', true, () => 0.31));
    starter.object.position.set(CX - 0.4, 0, CZ + 2.2);
    starter.object.rotation.y = Math.PI / 2;
    starter.whenReady.then(() => starter.play('idle', 0)).catch(() => {});
    this.liveGroup.add(starter.object);
    this.starter = starter;
  }

  private setLights(idx: number) {
    if (idx === this.lastPhase) return;
    this.lastPhase = idx;
    const on = PHASES[idx].name;
    this.redMat.color.setHex(on === 'RED' ? 0xff2222 : 0x3a0d0d);
    this.amberMat.color.setHex(on === 'AMBER' ? 0xffb020 : 0x3a2a08);
    this.greenMat.color.setHex(on === 'GREEN' ? 0x2dff5a : 0x0a3a14);
  }

  start() { if (!this.disposed && !this.live) this.begin(); }
  stop() { this.end(); }
  busy(): boolean { return this.live; }

  private begin() {
    if (this.rival) this.end();
    try {
      const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
      this.rival = this.game.spawnVehicle(kind, new THREE.Vector3(RIVAL_X, 0.9, RIVAL_Z), 0, 0xd8121f);
    } catch { this.rival = null; return; }
    if (!this.rival) return;
    this.liveGroup.visible = true;
    this.rival.driver = 'ai';
    this.rival.input.steer = 0;
    this.rival.input.handbrake = true;
    this.rival.input.throttle = 0;
    this.rival.headlightsOn = true;
    this.live = true;
    this.left = 60 + Math.floor(Math.random() * 31);
    this.clean = 0;
    this.banked = false;
    this.joinCd = 0;
    this.tickAcc = 0;
    this.tickN = 0;
    this.phaseIdx = 0;
    this.phaseT = 0;
    this.lastPhase = -1;
    this.setLights(0);
    this.game.hud.toast('RACE START!', 'Launch on green only - hold when it turns green');
  }

  private end() {
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) {
      try { this.rival.input.throttle = 0; this.rival.input.handbrake = true; this.game.removeVehicle(this.rival); } catch { /* gone */ }
    }
    this.rival = null;
    this.liveGroup.visible = false;
    if (this.live) {
      this.live = false;
      this.nextIn = REPEAT_DELAY;
      this.setHud('');
    }
  }

  private launch() {
    if (!this.live || this.joinCd > 0) return;
    this.joinCd = JOIN_CD;
    if (PHASES[this.phaseIdx].name === 'GREEN') {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'crown north clean launch' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.clean >= NEED && !this.banked) {
        this.banked = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'crown north six clean launches' });
        try { this.game.wanted?.addHeat(30); } catch { /* heat optional */ }
        this.game.hud.toast('SIX CLEAN LAUNCHES!', `+${PAY.job} dollars - the rival crew takes notice`);
        return;
      }
      this.game.hud.toast('CLEAN LAUNCH!', `+${PAY.petty} dollars - ${this.clean}/${NEED} clean`);
    } else {
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('JUMPED THE LIGHT!', `${PHASES[this.phaseIdx].name} - 10 s off the start`);
      if (this.left <= 0) this.end();
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    const near = camD2 <= NEAR * NEAR;
    this.group.visible = near;
    this.liveGroup.visible = near && this.live;
    if (!near) return;
    if (this.live && camD2 < 120 * 120 && this.starter) this.starter.update(d);

    const p = this.game.player.position;
    const nearSpot = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < JOIN_R * JOIN_R;

    if (!this.live) {
      this.nextIn -= d;
      if (this.nextIn <= 0 && !this.game.dead) this.begin();
      this.setHud(nearSpot ? `NEXT RACE START - ${Math.ceil(Math.max(0, this.nextIn))} s` : '');
      return;
    }

    this.left -= d;
    this.joinCd = Math.max(0, this.joinCd - d);
    this.phaseT += d;
    if (this.phaseT >= PHASES[this.phaseIdx].secs) {
      this.phaseT = 0;
      this.phaseIdx = (this.phaseIdx + 1) % PHASES.length;
    }
    this.setLights(this.phaseIdx);
    this.game.frameBlips.push(this.blip);
    if (this.left <= 0) { this.end(); return; }

    // 10 Hz only while live: the rival revs (throttle pulses, handbrake held).
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0;
      this.tickN++;
      if (this.rival && !this.rival.destroyed) {
        this.rival.input.handbrake = true;
        this.rival.input.steer = 0;
        this.rival.input.throttle = this.tickN % 2 === 0 ? 0.85 : 0.25;
      }
    }

    if (nearSpot && !this.game.player.vehicle && !this.game.dead && this.joinCd <= 0) {
      const phase = PHASES[this.phaseIdx].name;
      (this.game as any).interact?.offer({
        id: 'crown-north-race-start-launch', x: CX, y: 1, z: CZ, r: JOIN_R, priority: 6, hold: JOIN_HOLD,
        label: phase === 'GREEN'
          ? `Launch on green - hold, +${PAY.petty} dollars (${this.clean}/${NEED} clean)`
          : `Launch - ${phase}, hold, -10 s. Wait for green`,
        act: () => this.launch(),
      });
    }
    if (nearSpot) {
      this.setHud(`${PHASES[this.phaseIdx].name} - ${Math.ceil(this.left)} s left, ${this.clean}/${NEED} clean launches`);
    } else {
      this.setHud(`RACE START - ${Math.ceil(this.left)} s, lights ${PHASES[this.phaseIdx].name}`);
    }
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      phase: this.live ? PHASES[this.phaseIdx].name : 'idle',
      left: Math.max(0, Math.round(this.left)),
      clean: this.clean, hasRival: !!this.rival,
    };
  }

  dispose() {
    this.disposed = true;
    this.end();
    this.hud?.remove();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group, this.liveGroup);
    this.frameMesh?.geometry.dispose();
    for (const m of this.lampMeshes) m.geometry.dispose();
    this.redMat.dispose(); this.amberMat.dispose(); this.greenMat.dispose();
    delete (this.game as any).crownNorthRaceStart;
  }
}
