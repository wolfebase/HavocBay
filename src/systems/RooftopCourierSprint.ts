import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CX = 260, CZ = -232;
const DURATION = 240;
const GUST_EVERY = 25;
const GUST_WINDOW = 4;
const HANDOVER_HOLD = 1;
const DOUBLE_WINDOW = 40;
const NEAR = 350;

const PADS: readonly (readonly [number, number])[] = [
  [266, -228], [308, -228], [266, -188], [308, -188], // shrunk to fit the park at (287, -205): 14 m off x=246 / z=-246 streets
];

export class RooftopCourierSprint implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private getaway: Getaway;
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = DURATION;
  private elapsed = 0;
  private padElapsed = 0;
  private gustT = GUST_EVERY;
  private gustWindow = 0;
  private caughtCd = 0;
  private cooldown = 0;
  private rings: InstHandle[] = [];
  private parcels: InstHandle[] = [];
  private beam: InstHandle | null = null;
  private blip: Blip = { x: PADS[0][0], z: PADS[0][1], color: '#ffd23f', size: 9 };
  private rival: CharacterModel | null = null;
  private rivalPos = new THREE.Vector3();
  private rivalTarget = 0;
  private rivalWait = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private geo: THREE.BufferGeometry | null = null;
  private pulse = 0;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[339, -192, 'the old phone box'], [382, -93, "the baker's cellar"]], 100, 'last parcel');
    (game as any).rooftopCourierSprint = this;
    this.group.name = 'rooftop-courier-sprint';
    this.game.gfx.scene.add(this.group);
    this.build();
    for (let i = 0; i < PADS.length; i++) {
      const [x, z] = PADS[i];
      this.rings.push(inst.add('ring', { x, y: 2.08, z, scale: 3, color: i === 0 ? 0xffd23f : 0x5a6a78, owner: this.group, visible: false }));
      this.parcels.push(inst.add('box', { x, y: 2.6, z, scale: 0.9, color: 0xd9a72e, owner: this.group, visible: false }));
    }
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 4, sy: 14, sz: 4, color: 0x7fd4ff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'Busted out'); });
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 11 && h < 19;
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (yaw) { g.rotateY(yaw); }
      g.translate(x, y, z);
      parts.push(g);
    };
    for (const [x, z] of PADS) {
      add(6, 2, 6, x, 1, z);
      add(6.8, 0.25, 6.8, x, 2.1, z);
      add(0.35, 2.2, 0.35, x - 2.6, 1.1, z - 2.6);
      add(0.35, 2.2, 0.35, x + 2.6, 1.1, z - 2.6);
      add(0.35, 2.2, 0.35, x - 2.6, 1.1, z + 2.6);
      add(0.35, 2.2, 0.35, x + 2.6, 1.1, z + 2.6);
      add(2, 0.3, 1, x - 4, 0.15, z + 1, 0.4);
      add(2, 0.3, 1, x + 4, 0.15, z - 1, -0.4);
    }
    add(4, 1.2, 3, CX, 0.6, CZ);
    add(4.4, 0.2, 3.4, CX, 1.3, CZ);
    add(0.3, 1.4, 0.3, CX - 1.6, 0.7, CZ - 1.2);
    add(0.3, 1.4, 0.3, CX + 1.6, 0.7, CZ - 1.2);
    const geos = parts.map((g) => g.toNonIndexed());
    parts.forEach((g) => g.dispose());
    const merged = mergeGeometries(geos, false);
    geos.forEach((g) => g.dispose());
    if (!merged) return;
    this.geo = merged;
    const mesh = new THREE.Mesh(merged, mats.std({ color: 0x8a5a3a, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    const lampParts: THREE.BufferGeometry[] = [];
    for (const [x, z] of PADS) {
      const g = new THREE.BoxGeometry(0.5, 0.5, 0.5);
      g.translate(x, 2.55, z - 2.2);
      lampParts.push(g);
    }
    const lampGeo = mergeGeometries(lampParts.map((g) => g.toNonIndexed()), false);
    if (lampGeo) {
      const lamp = new THREE.Mesh(lampGeo, mats.basic({ color: 0xffe28a }));
      lamp.castShadow = false; lamp.matrixAutoUpdate = false; lamp.updateMatrix();
      this.group.add(lamp);
    }
  }

  private start() {
    if (this.active || this.disposed) return;
    this.active = true; this.idx = 0; this.timeLeft = DURATION; this.elapsed = 0;
    this.padElapsed = 0; this.gustT = GUST_EVERY; this.gustWindow = 0; this.caughtCd = 0;
    this.rivalTarget = 0; this.rivalWait = 0;
    this.rivalPos.set(PADS[0][0], 0, PADS[0][1]);
    if (!this.rival) {
      this.rival = new CharacterModel(MODELS.woman);
      this.rival.applyLook(randomLook('casual', true));
      this.rival.whenReady.then(() => this.rival?.play('sprint', 0)).catch(() => {});
      this.group.add(this.rival.object);
    }
    this.rival.object.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'rooftop-courier-sprint', text: 'Rooftop Courier Sprint: 4 pads, then get away' });
    this.game.hud.toast('ROOFTOP SPRINT', '4 parcels - 4 minutes - beat the gusts and the rival');
    this.setHud('');
  }

  private end(ok: boolean, reason?: string) {
    if (!this.active) return;
    this.getaway.stop();
    this.active = false;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'rooftop courier finish' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'rooftop-courier-sprint' });
      this.game.hud.toast('SPRINT DONE', `+${PAY.big} dollars - all 4 parcels banked`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'rooftop-courier-sprint' });
      this.game.hud.toast('SPRINT FAILED', reason ?? 'Time is up');
    }
    if (this.rival) this.rival.object.visible = false;
    for (const r of this.rings) r.setVisible(false);
    for (const p of this.parcels) p.setVisible(false);
    if (this.beam) this.beam.setVisible(false);
    this.setHud('');
  }

  private handover() {
    if (!this.active || this.disposed) return;
    const pad = PADS[this.idx];
    const p = this.game.player.position;
    if ((p.x - pad[0]) ** 2 + (p.z - pad[1]) ** 2 > 25) return;
    let pay: number = PAY.petty;
    let note = '';
    if (this.padElapsed < DOUBLE_WINDOW) { pay *= 2; note = ' FAST - double!'; }
    if (this.gustWindow > 0) { this.timeLeft -= 10; note += ' GUST -10s'; }
    if ((this.game.wanted?.level ?? 0) > 0) { pay = Math.round(pay * 1.25); note += ' WANTED +25%'; }
    this.game.bus.emit('cash', { amount: pay, reason: 'rooftop handover' });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'rooftop-courier-sprint', text: `Parcel ${this.idx + 1} of 4` });
    this.game.hud.toast(`PARCEL ${this.idx + 1}/4`, `+${pay} dollars${note}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(pad[0], 2, pad[1]) });
    this.idx++;
    this.padElapsed = 0;
    if (this.idx >= PADS.length && !this.getaway.on) {
      if (this.beam) this.beam.setVisible(false);
      this.setHud('');
      this.getaway.start(() => this.end(true), () => this.end(false, 'The getaway failed'));
    }
  }

  private gust() {
    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    let dx = 1, dz = 0.4;
    if (w && w.lengthSq() > 0.01) { const l = Math.hypot(w.x, w.z) || 1; dx = w.x / l; dz = w.z / l; }
    else { const a = this.game.time * 0.05; dx = Math.cos(a); dz = Math.sin(a); }
    const p = this.game.player.position;
    p.x += dx * 3; p.z += dz * 3;
    this.gustWindow = GUST_WINDOW;
    this.game.hud.toast('GUST!', 'Wind shoved you 3 m - handovers in a gust cost 10 s');
    this.game.shake = Math.max(this.game.shake, 0.25);
    if (this.beam) { this.beam.setTRS(CX, 0, CZ, 4, 14, 4); this.beam.setVisible(true); }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impact_001.ogg', { volume: 0.4, position: p.clone() });
  }

  private updateRival(dt: number) {
    if (!this.rival) return;
    if (this.rivalWait > 0) {
      this.rivalWait -= dt;
      if (this.rivalWait <= 0) {
        this.rivalTarget = (this.rivalTarget + 1) % PADS.length;
        if (this.rival.ready) this.rival.play('sprint', 0.1);
      }
      return;
    }
    const [tx, tz] = PADS[this.rivalTarget];
    const dx = tx - this.rivalPos.x, dz = tz - this.rivalPos.z;
    const d = Math.hypot(dx, dz);
    if (d < 1) {
      this.rivalWait = 1;
      if (this.rival.ready) this.rival.play('idle', 0.1);
      return;
    }
    const sp = Math.min(d, 6 * dt);
    this.rivalPos.x += (dx / d) * sp;
    this.rivalPos.z += (dz / d) * sp;
    this.rival.object.position.copy(this.rivalPos);
    this.rival.object.rotation.y = Math.atan2(dx, dz);
    this.rival.update(dt);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (far && !this.active) { this.group.visible = false; this.setHud(''); return; }
    const open = this.inHours();
    if (!this.active && !open && !far) {
      this.group.visible = false;
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        this.setHud('Rooftop Courier Sprint - open 11:00-19:00');
      } else this.setHud('');
      return;
    }
    this.group.visible = true;
    this.pulse += dt;
    const interact = (this.game as any).interact;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (!this.active) {
      if (onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36 && interact?.offer) {
        interact.offer({
          id: 'rooftop-courier-start', x: CX, y: 1, z: CZ, r: 4, priority: 3,
          label: `Start rooftop sprint - 4 parcels, ${PAY.big} dollars finish, then get away`,
          act: () => this.start(),
        });
      }
      for (const r of this.rings) r.setVisible(false);
      for (const pr of this.parcels) pr.setVisible(false);
      return;
    }

    this.timeLeft -= dt; this.elapsed += dt; this.padElapsed += dt;
    this.gustT -= dt; if (this.gustWindow > 0) this.gustWindow -= dt;
    if (this.caughtCd > 0) this.caughtCd -= dt;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.gustT <= 0) { this.gustT = GUST_EVERY; this.gust(); }
    if (this.beam && this.gustWindow <= 0) this.beam.setVisible(false);
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.end(false, 'Time is up'); return; }

    const [px, pz] = PADS[this.idx];
    const activeRing = this.rings[this.idx];
    if (activeRing) { activeRing.setVisible(true); activeRing.set(px, 2.08, pz, 3 + Math.sin(this.pulse * 5) * 0.3); activeRing.setColor(this.gustWindow > 0 ? 0xff5555 : 0xffd23f); }
    for (let i = 0; i < PADS.length; i++) {
      if (i !== this.idx) this.rings[i].setVisible(false);
      this.parcels[i].setVisible(i >= this.idx);
    }
    this.blip.x = px; this.blip.z = pz;
    this.game.frameBlips.push(this.blip);

    if (onFoot && interact?.offer && (p.x - px) ** 2 + (p.z - pz) ** 2 < 25) {
      interact.offer({
        id: 'rooftop-handover', x: px, y: 2, z: pz, r: 4, priority: 4,
        hold: HANDOVER_HOLD,
        label: `Hold to hand over parcel ${this.idx + 1} - ${PAY.petty} dollars${this.padElapsed < DOUBLE_WINDOW ? ' (double if fast!)' : ''}`,
        act: () => this.handover(),
      });
    }

    this.updateRival(dt);
    if (this.rival && this.caughtCd <= 0 && this.rival.object.visible) {
      const rp = this.rivalPos;
      if ((p.x - rp.x) ** 2 + (p.z - rp.z) ** 2 < 9) {
        this.timeLeft -= 10; this.caughtCd = 6;
        this.game.hud.toast('RIVAL CAUGHT YOU', '-10 s - shake off the rival courier');
      }
    }
    const gustTxt = this.gustWindow > 0 ? ' GUST!' : ` gust in ${Math.ceil(this.gustT)}s`;
    this.setHud(`ROOFTOP ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s - ${Math.ceil(this.padElapsed)}s on pad${gustTxt}${(this.game.wanted?.level ?? 0) > 0 ? ' - wanted +25%' : ''}`);
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      idx: this.idx,
      timeLeft: Math.ceil(this.timeLeft),
      gust: this.gustWindow > 0,
      pads: PADS.length,
      rival: !!this.rival,
    };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.active = false;
    if (this.rival) { this.group.remove(this.rival.object); this.rival = null; }
    this.game.gfx.scene.remove(this.group);
    if (this.geo) this.geo.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.geo) m.geometry.dispose(); });
    for (const r of this.rings) r.remove();
    for (const pr of this.parcels) pr.remove();
    this.beam?.remove();
    this.hud?.remove();
    delete (this.game as any).rooftopCourierSprint;
  }
}
