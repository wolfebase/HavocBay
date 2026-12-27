import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CX = 41, CZ = -82;
const NEAR = 350;
const RUN_TIME = 240;
const HOLD = 1.5;
const RELIGHT = 25;
const LAMPS: { x: number; z: number }[] = [
  { x: 23, z: -82 }, { x: 41, z: -82 }, { x: 59, z: -82 }, { x: 77, z: -82 },
];
const PATROL: { x: number; z: number }[] = [
  { x: 23, z: -88 }, { x: 77, z: -88 }, { x: 77, z: -76 }, { x: 23, z: -76 },
];

function isNight(h: number) { return h >= 19 || h < 2; }

export class StreetlightSabotage implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private heads: THREE.Mesh[] = [];
  private headMats: THREE.MeshStandardMaterial[] = [];
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private lit = LAMPS.map(() => true);
  private relightIn = LAMPS.map(() => 0);
  private active = false;
  private timeLeft = 0;
  private index = 0;
  private kills = 0;
  private runs = 0;
  private disposed = false;
  private ped: CharacterModel | null = null;
  private pedWp = 0;
  private pedCd = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private geos: THREE.BufferGeometry[] = [];

  private getaway: Getaway;
  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[136, -110, 'the news stand'], [93, -205, 'the corner kiosk']], 90, 'fuses');
    (game as any).streetlightSabotage = this;
    this.group.name = 'streetlight-sabotage';
    game.gfx.scene.add(this.group);
    this.buildKit();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xffd23f, owner: this.group });
    this.ring.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'lamps', name: 'LAMPS', glyph: 'L', bg: '#7a4a00',
        rows: () => [
          { t: 'Streetlight Sabotage', s: this.active ? `Lamp ${this.index + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : `Night 19:00-02:00 - kill 4 lamps, finish pays ${PAY.big} dollars`, c: '#ffd23f' },
          { t: 'Start a run', s: this.active ? 'Run already live' : `Heat pre-loaded - ${PAY.big} dollars to finish`, act: () => this.startRun() },
        ],
      });
    }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (const L of LAMPS) {
      const pole = new THREE.CylinderGeometry(0.09, 0.13, 5.2, 8).toNonIndexed();
      pole.translate(L.x, 2.6, L.z);
      parts.push(pole);
      const arm = new THREE.BoxGeometry(1.6, 0.09, 0.09).toNonIndexed();
      arm.translate(L.x + 0.7, 5.15, L.z);
      parts.push(arm);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x2a2d31, roughness: 0.6, metalness: 0.7 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    for (const L of LAMPS) {
      const mat = mats.unique({ color: 0xfff2c0, emissive: 0xffd98a, emissiveIntensity: 1.4, roughness: 0.4 });
      const headGeo = new THREE.BoxGeometry(0.5, 0.22, 1.3).toNonIndexed();
      this.geos.push(headGeo);
      const head = new THREE.Mesh(headGeo, mat);
      head.position.set(L.x + 1.35, 5.05, L.z);
      head.castShadow = false;
      this.heads.push(head);
      this.headMats.push(mat);
      this.group.add(head);
    }
  }

  private spawnPed() {
    this.removePed();
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('police', false, () => 0.4));
      m.object.position.set(PATROL[0].x, 0, PATROL[0].z);
      m.whenReady.then(() => { if (!this.disposed && this.ped === m) m.play('walk', 0); }).catch(() => {});
      this.ped = m;
      this.group.add(m.object);
    } catch { this.ped = null; }
  }

  private removePed() {
    if (!this.ped) return;
    try { this.group.remove(this.ped.object); } catch { /* gone */ }
    this.ped = null;
  }

  private startRun() {
    if (this.active || this.disposed) return;
    if (!isNight(this.game.gfx.timeOfDay)) {
      this.game.hud.toast('LAMPS OFF', 'Streetlight sabotage runs 19:00 to 02:00');
      return;
    }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 8) return;
    this.active = true;
    this.timeLeft = RUN_TIME;
    this.index = 0;
    this.kills = 0;
    this.runs++;
    this.lit = LAMPS.map(() => true);
    this.relightIn = LAMPS.map(() => 0);
    this.pedWp = 0;
    this.pedCd = 0;
    this.game.wanted.addHeat(150);
    this.game.bus.emit('mission', { kind: 'start', id: 'streetlight-sabotage', text: 'Kill 4 streetlights in order - shed the heat' });
    this.game.hud.toast('SABOTAGE RUN', `Kill 4 lamps in ${RUN_TIME / 60} minutes - heat pre-loaded`);
    this.spawnPed();
  }

  private killLamp(i: number) {
    if (!this.active || i !== this.index || !this.lit[i]) return;
    const flickering = Math.sin(this.game.time * 1.7 + i * 2.3) > 0.88;
    this.lit[i] = false;
    this.relightIn[i] = RELIGHT;
    this.kills++;
    if (flickering) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('MID-LIGHT KILL', 'Flickering lamp - 10 seconds lost');
    }
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'streetlight sabotage' });
    this.game.wanted.addHeat(-50);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(LAMPS[i].x, 1, LAMPS[i].z) });
    this.game.hud.toast(`LAMP DOWN ${this.kills}/4`, `+${pay} dollars${wanted ? ' (wanted bonus +25%)' : ''} - 0.5 star shed`);
    if (this.kills >= LAMPS.length) {
{ this.removePed(); this.ring.setVisible(false); this.setHud(''); this.getaway.start(() => this.paid(), () => { this.endRun(); this.game.bus.emit('mission', { kind: 'fail', id: 'streetlight-sabotage' }); }); }      return;
    }
    this.index++;
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'streetlight-sabotage', text: `Lamp ${this.index + 1}/4` });
  }

  private paid() {
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'streetlight sabotage complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'streetlight-sabotage', text: `All 4 lamps dark - +${PAY.big} dollars` });
    this.game.hud.toast('BLOCK IN DARKNESS', `All 4 lamps dead - +${PAY.big} dollars`);
    this.endRun();
  }

  private endRun() {
    this.getaway.stop();
    this.active = false;
    this.timeLeft = 0;
    this.removePed();
    this.ring.setVisible(false);
    this.setHud('');
  }

  private updatePed(dt: number) {
    if (!this.ped) return;
    const target = PATROL[this.pedWp % PATROL.length];
    const o = this.ped.object;
    const dx = target.x - o.position.x, dz = target.z - o.position.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.8) { this.pedWp++; return; }
    o.position.x += (dx / d) * 1.6 * dt;
    o.position.z += (dz / d) * 1.6 * dt;
    o.rotation.y = Math.atan2(dx, dz);
    try { this.ped.update(dt); } catch { /* not ready */ }
    if (this.pedCd > 0) this.pedCd -= dt;
    const p = this.game.player.position;
    if (this.pedCd <= 0 && Math.hypot(p.x - o.position.x, p.z - o.position.z) < 3) {
      this.pedCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.wanted.addHeat(20);
      this.game.hud.toast('SPOTTED BY PATROL', 'The patrol caught you - 10 seconds lost');
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = near;
    if (!near) return;
    const hour = this.game.gfx.timeOfDay;
    const open = isNight(hour);
    const p = this.game.player.position;

    for (let i = 0; i < LAMPS.length; i++) {
      const mat = this.headMats[i];
      if (!mat) continue;
      if (this.lit[i]) {
        const flicker = Math.sin(this.game.time * 1.7 + i * 2.3) > 0.88;
        mat.emissiveIntensity = flicker ? 0.25 + Math.sin(this.game.time * 24) * 0.2 : 1.4;
      } else {
        mat.emissiveIntensity = 0.03;
        if (this.active) {
          this.relightIn[i] -= dt;
          if (this.relightIn[i] <= 0) {
            this.lit[i] = true;
            this.game.hud.toast('LAMP RE-LIT', `Lamp ${i + 1} came back on - kill it again if it is still ahead`);
          }
        }
      }
    }

    if (!this.active) {
      if (!open) {
        this.setHud('STREETLIGHT SABOTAGE - open 19:00 to 02:00 - stand at 41, -82 at night');
      } else {
        this.setHud(`STREETLIGHT SABOTAGE - kill 4 lamps, shed 2 stars, finish pays ${PAY.big} dollars - runs ${this.runs}`);
        this.blip.x = CX; this.blip.z = CZ;
        this.game.frameBlips.push(this.blip);
        if (!this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 6) {
          (this.game as any).interact?.offer({
            id: 'streetlight-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
            label: `Start sabotage run - 4 lamps, finish pays ${PAY.big} dollars`,
            act: () => this.startRun(),
          });
        }
      }
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'streetlight-sabotage', text: 'Out of time' });
      this.game.hud.toast('SABOTAGE OVER', `Out of time - ${this.kills}/4 lamps killed`);
      this.endRun();
      return;
    }
    if (this.game.dead) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'streetlight-sabotage', text: 'Busted' });
      this.endRun();
      return;
    }
    this.updatePed(dt);
    const cur = LAMPS[this.index];
    this.blip.x = cur.x; this.blip.z = cur.z; this.blip.color = '#ff5050';
    this.game.frameBlips.push(this.blip);
    this.ring.set(cur.x, 0.06, cur.z, 1.8 + Math.sin(this.game.time * 5) * 0.25);
    this.ring.setColor(0xff5050);
    this.ring.setVisible(true);
    if (!this.game.player.vehicle && this.lit[this.index] && Math.hypot(p.x - cur.x, p.z - cur.z) < 3.5) {
      const wanted = this.game.wanted.level > 0;
      (this.game as any).interact?.offer({
        id: `streetlight-kill-${this.index}`, x: cur.x, y: 1.2, z: cur.z, r: 3.5, priority: 7, hold: HOLD,
        label: `Kill lamp ${this.index + 1}/4 - hold to work - +${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars, shed 0.5 star`,
        act: () => this.killLamp(this.index),
      });
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`LAMP ${this.index + 1}/4 - ${this.kills} KILLED - ${mins}:${String(secs).padStart(2, '0')} LEFT - ${Math.round(Math.hypot(p.x - cur.x, p.z - cur.z))}m TO LAMP`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, kills: this.kills, index: this.index,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), runs: this.runs,
      lit: this.lit.filter(Boolean).length, hasPed: this.ped !== null, open: isNight(this.game.gfx.timeOfDay),
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.active = false;
    this.removePed();
    try { this.ring.remove(); } catch { /* already gone */ }
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const m of this.headMats) m.dispose();
    delete (this.game as any).streetlightSabotage;
  }
}
