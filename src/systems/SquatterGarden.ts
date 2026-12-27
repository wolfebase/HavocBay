import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = -430, CZ = 146; // 9 x 9 m garden in the south-east corner of the (-451, 123) dock yard, free of the container stacks
const NEAR = 280;
const ROWS = 6, PER = 5;
const CLAIM_COST = 20;
const RUN_S = 300;
const RIVAL_PERIOD = 40;
const OPEN_H = 8, CLOSE_H = 20;
const SAVE_KEY = 'havocbay-squatter-garden';

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();

function rowZ(i: number) { return CZ - 3.5 + i * 1.4; } // 6 rows inside the 9 m fence
function rowX(j: number) { return CX - 3.2 + j * 1.6; } // 5 plants per row

interface Saved { claimed: boolean; rows: number[]; gigs: number; completed: boolean; }

export class SquatterGarden implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private plants: InstBatch;
  private soil: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#7a9a4a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private claimed = false;
  private complete = false;
  private gigPaid = false;
  private rows: number[] = [0, 0, 0, 0, 0, 0];
  private gigs = 0;
  private claimT = 0;
  private rivalTimer = RIVAL_PERIOD;
  private acc = 0;
  private rival: CharacterModel | null = null;
  private visitor: CharacterModel | null = null;
  private rivalPhase: 'seek' | 'leave' | 'flee' = 'seek';
  private rx = CX; private rz = CZ; private rdir = 0; private rTarget = 0; private rAge = 0; private rTrampled = false;
  private vx = CX + 4; private vz = CZ + 6; private vDir = 0; private vWander = 0;

  constructor(private game: Game) {
    (game as any).squatterGarden = this;
    this.group.name = 'squatter-garden';
    this.game.gfx.scene.add(this.group);
    this.load();
    this.build();
    // At rest: only the lettered GARDEN sign (south of the fence, posts 2.24 m
    // apart) and one 2.8 m ring over the 9 x 9 m weathered garden. Plants and
    // soil beds appear only once the lot is claimed (a live run).
    props.add(this.group, 'sign', { x: CX, z: CZ + 5.2, rotY: 0, text: 'GARDEN', color: 0x7a9a4a });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.8, color: 0x7a9a4a, owner: this.group });
    this.plants = inst.batch('cone', ROWS * PER, { owner: this.group });
    this.soil = inst.batch('box', ROWS * PER, { owner: this.group });
    this.refreshPlants();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#8ef6a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.removeRival(); });
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}') as Partial<Saved>;
      this.claimed = s.claimed === true;
      if (Array.isArray(s.rows) && s.rows.length === ROWS) this.rows = s.rows.map((r) => (r === 1 || r === 2 ? r : 0));
      this.gigs = typeof s.gigs === 'number' ? s.gigs : 0;
      this.complete = s.completed === true && this.claimed && this.rows.every((r) => r === 2);
    } catch { /* first run */ }
  }

  private save() {
    try {
      const s: Saved = { claimed: this.claimed, rows: [...this.rows], gigs: this.gigs, completed: this.complete };
      localStorage.setItem(SAVE_KEY, JSON.stringify(s));
    } catch { /* private mode */ }
  }

  private build() {
    const wood: THREE.BufferGeometry[] = [];
    const add = (parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      parts.push(g);
    };
    // Weathered-wood fence, 9 x 9 m: posts every 2.25 m, two rails.
    for (let i = 0; i <= 4; i++) {
      const x = CX - 4.5 + i * 2.25;
      add(wood, 0.25, 1.1, 0.25, x, 0.55, CZ - 4.5);
      add(wood, 0.25, 1.1, 0.25, x, 0.55, CZ + 4.5);
    }
    for (let i = 0; i <= 3; i++) {
      const z = CZ - 4.5 + i * 3;
      add(wood, 0.25, 1.1, 0.25, CX - 4.5, 0.55, z);
      add(wood, 0.25, 1.1, 0.25, CX + 4.5, 0.55, z);
    }
    for (let i = 0; i < 2; i++) {
      const y = 0.55 + i * 0.45;
      add(wood, 9, 0.14, 0.14, CX, y, CZ - 4.5);
      add(wood, 9, 0.14, 0.14, CX, y, CZ + 4.5);
      add(wood, 0.14, 0.14, 9, CX - 4.5, y, CZ);
      add(wood, 0.14, 0.14, 9, CX + 4.5, y, CZ);
    }
    const woodGeo = mergeGeometries(wood, false);
    wood.forEach((g) => g.dispose());
    if (woodGeo) {
      const mesh = new THREE.Mesh(woodGeo, mats.look('wood'));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const dirt = new THREE.Mesh(new THREE.BoxGeometry(8.2, 0.12, 8.2), mats.std({ color: 0x6d5638, roughness: 1 }));
    dirt.position.set(CX, 0.06, CZ);
    dirt.receiveShadow = true; dirt.castShadow = false;
    this.group.add(dirt);
    const metal: THREE.BufferGeometry[] = [];
    for (const [bx, bz] of [[CX - 3.8, CZ - 3.8], [CX + 3.8, CZ - 3.8]] as const) {
      const c = new THREE.CylinderGeometry(0.45, 0.45, 1, 10).toNonIndexed();
      c.translate(bx, 0.5, bz);
      metal.push(c);
    }
    const metalGeo = mergeGeometries(metal, false);
    metal.forEach((g) => g.dispose());
    if (metalGeo) {
      const mesh = new THREE.Mesh(metalGeo, mats.std({ color: 0x5a7048, roughness: 0.55, metalness: 0.5 }));
      mesh.castShadow = false;
      this.group.add(mesh);
    }
  }

  private refreshPlants() {
    for (let i = 0; i < ROWS; i++) {
      for (let j = 0; j < PER; j++) {
        const idx = i * PER + j;
        const x = rowX(j), z = rowZ(i);
        if (this.claimed) {
          _m.compose(_v.set(x, 0.08, z), _q.identity(), _s.set(1.1, 0.14, 1.1));
          this.soil.setMatrixAt(idx, _m);
          this.soil.setColorAt(idx, new THREE.Color(0x4a3421));
        } else {
          _m.makeScale(0, 0, 0);
          this.soil.setMatrixAt(idx, _m);
        }
        if (!this.claimed || this.rows[i] === 0) {
          _m.makeScale(0, 0, 0);
        } else if (this.rows[i] === 1) {
          _m.compose(_v.set(x, 0.13, z), _q.identity(), _s.set(0.32, 0.36, 0.32));
          this.plants.setColorAt(idx, new THREE.Color(0xa8b06a));
        } else {
          _m.compose(_v.set(x, 0.13, z), _q.identity(), _s.set(0.42 + (j % 2) * 0.08, 0.75 + (i % 2) * 0.1, 0.42));
          this.plants.setColorAt(idx, new THREE.Color(j % 2 ? 0x5a8a3a : 0x6d9a44));
        }
        this.plants.setMatrixAt(idx, _m);
      }
    }
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private doneCount() { return this.rows.filter((r) => r === 2).length; }

  private nextRow() {
    for (let i = 0; i < ROWS; i++) if (this.rows[i] !== 2) return i;
    return -1;
  }

  claimLot(force = false) {
    if (this.claimed) return;
    if (!force && this.game.player.cash < CLAIM_COST) {
      this.game.hud.toast('NOT ENOUGH CASH', `${CLAIM_COST} dollars needed to claim the lot`);
      return;
    }
    if (!force) this.game.bus.emit('cash', { amount: -CLAIM_COST, reason: 'squatter garden claim' });
    this.claimed = true;
    this.complete = false;
    this.gigPaid = false;
    this.claimT = 0;
    this.rivalTimer = RIVAL_PERIOD;
    this.rows = [0, 0, 0, 0, 0, 0];
    this.refreshPlants();
    this.save();
    this.game.bus.emit('mission', { kind: 'start', id: 'squatter-garden', text: 'Claimed the empty lot - plant and water 6 rows' });
    this.game.hud.toast('LOT CLAIMED', `Plant 6 rows in ${RUN_S / 60} minutes for ${PAY.gig} dollars - each finished row pays ${PAY.petty} dollars`);
  }

  private plantRow(i: number) {
    if (!this.claimed || this.rows[i] !== 0) return;
    this.rows[i] = 1;
    this.refreshPlants();
    this.save();
    this.game.hud.toast(`ROW ${i + 1} PLANTED`, 'Now water it');
  }

  private waterRow(i: number) {
    if (!this.claimed || this.rows[i] !== 1) return;
    this.rows[i] = 2;
    this.refreshPlants();
    this.save();
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'garden row watered' });
    this.game.hud.toast(`ROW ${i + 1} DONE`, `+${PAY.petty} dollars - ${this.doneCount()}/${ROWS} rows grown`);
    if (this.doneCount() === ROWS) this.finishGarden();
  }

  private finishGarden() {
    this.complete = true;
    const fast = this.claimT <= RUN_S;
    if (fast && !this.gigPaid) {
      this.gigPaid = true;
      this.gigs++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'squatter garden complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'squatter-garden', text: `All 6 rows in ${Math.floor(this.claimT / 60)} minutes - +${PAY.gig} dollars` });
      this.game.hud.toast('GARDEN COMPLETE', `+${PAY.gig} dollars - your garden stays planted, sign and all`);
    } else {
      this.game.bus.emit('mission', { kind: 'pass', id: 'squatter-garden', text: 'All 6 rows grown - the garden stays' });
      this.game.hud.toast('GARDEN COMPLETE', 'All 6 rows grown - it stays planted for the rest of the session');
    }
    this.save();
    this.spawnVisitor();
  }

  abandon() {
    if (!this.claimed) return;
    this.claimed = false;
    this.complete = false;
    this.rows = [0, 0, 0, 0, 0, 0];
    this.removeRival();
    this.removeVisitor();
    this.refreshPlants();
    this.save();
    this.game.bus.emit('mission', { kind: 'abandon', id: 'squatter-garden', text: 'Garden abandoned - the lot is empty again' });
    this.game.hud.toast('GARDEN ABANDONED', 'The lot is empty again - claim it any day, 08:00-20:00');
    this.setHud('');
  }

  private spawnPed(female: boolean, x: number, z: number): CharacterModel | null {
    try {
      const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('casual', female, () => 0.2 + Math.random() * 0.5));
      m.object.position.set(x, 0, z);
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      return m;
    } catch { return null; }
  }

  private removeRival() {
    if (this.rival) { this.group.remove(this.rival.object); this.rival = null; }
  }

  private removeVisitor() {
    if (this.visitor) { this.group.remove(this.visitor.object); this.visitor = null; }
  }

  private spawnRival() {
    if (this.rival || this.complete || !this.claimed) return;
    const grown: number[] = [];
    for (let i = 0; i < ROWS; i++) if (this.rows[i] > 0) grown.push(i);
    if (!grown.length) return;
    this.rTarget = grown[Math.floor(Math.random() * grown.length)];
    const m = this.spawnPed(Math.random() < 0.5, CX - 8, CZ - 8);
    if (!m) return;
    this.rival = m;
    this.rivalPhase = 'seek';
    this.rAge = 0;
    this.rTrampled = false;
    this.rx = CX - 8; this.rz = CZ - 8;
    this.game.hud.toast('RIVAL SQUATTER', 'Someone is coming to trample your rows - chase them off within 3 metres');
  }

  private spawnVisitor() {
    if (this.visitor) return;
    this.visitor = this.spawnPed(true, CX + 4, CZ + 5.5);
    if (this.visitor) { this.vx = CX + 4; this.vz = CZ + 5.5; this.vWander = 0; }
  }

  private tick1Hz() {
    if (this.claimed && !this.complete) {
      this.claimT++;
      if (!this.gigPaid && this.claimT > RUN_S) this.gigPaid = true;
      this.rivalTimer--;
      if (this.rivalTimer <= 0) { this.rivalTimer = RIVAL_PERIOD; this.spawnRival(); }
    }
    if (this.rival) {
      const p = this.game.player.position;
      const dx = p.x - this.rx, dz = p.z - this.rz;
      if (this.rivalPhase !== 'flee' && dx * dx + dz * dz < 9) {
        this.rivalPhase = 'flee';
        this.rAge = 0;
        this.game.hud.toast('RIVAL CHASED OFF', 'Your rows are safe - for now');
      }
    }
  }

  private stepRival(dt: number) {
    if (!this.rival) return;
    this.rAge += dt;
    let speed = 0;
    if (this.rivalPhase === 'seek') {
      const tx = rowX(2), tz = rowZ(this.rTarget);
      const dx = tx - this.rx, dz = tz - this.rz;
      const d = Math.hypot(dx, dz);
      if (d < 2.2 && !this.rTrampled) {
        this.rTrampled = true;
        if (this.rows[this.rTarget] === 2) this.rows[this.rTarget] = 1;
        else if (this.rows[this.rTarget] === 1) this.rows[this.rTarget] = 0;
        this.refreshPlants();
        this.save();
        this.game.hud.toast(`ROW ${this.rTarget + 1} TRAMPLED`, 'The rival squashed a row - replant or water it again');
        this.rivalPhase = 'leave';
        this.rAge = 0;
      } else if (d > 0.01) { this.rdir = Math.atan2(dx, dz); speed = 2.6; }
    } else if (this.rivalPhase === 'leave') {
      const dx = this.rx - CX, dz = this.rz - CZ;
      if (Math.hypot(dx, dz) > 0.01) this.rdir = Math.atan2(dx, dz);
      speed = 3.2;
      if (this.rAge > 8) { this.removeRival(); return; }
    } else {
      const p = this.game.player.position;
      const dx = this.rx - p.x, dz = this.rz - p.z;
      if (Math.hypot(dx, dz) > 0.01) this.rdir = Math.atan2(dx, dz);
      speed = 6.2;
      if (this.rAge > 8 || Math.hypot(this.rx - CX, this.rz - CZ) > 16) { this.removeRival(); return; }
    }
    if (speed > 0) {
      this.rx += Math.sin(this.rdir) * speed * dt;
      this.rz += Math.cos(this.rdir) * speed * dt;
      this.rival.object.position.set(this.rx, 0, this.rz);
      this.rival.object.rotation.y = this.rdir;
      this.rival.locomote(speed);
      this.rival.update(dt);
    }
  }

  private stepVisitor(dt: number) {
    if (!this.visitor || !this.complete) return;
    this.vWander += dt;
    if (this.vWander > 3) { this.vWander = 0; this.vDir += (Math.random() - 0.5) * 1.2; }
    this.visitor.object.position.set(this.vx, 0, this.vz);
    this.visitor.object.rotation.y = this.vDir;
    this.visitor.locomote(0);
    this.visitor.update(dt);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  start() { if (!this.claimed) this.claimLot(true); }
  stop() { this.abandon(); }
  cancel() { this.abandon(); }
  busy(): boolean { return this.claimed && !this.complete; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = nearCam;
    this.ring.setVisible(nearCam);
    if (!nearCam) { this.setHud(''); return; }
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const open = this.openHours();

    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick1Hz(); }
    this.stepRival(dt);
    if (this.complete) this.stepVisitor(dt);
    else if (this.visitor) this.removeVisitor();

    if (!onFoot) { this.setHud(''); return; }

    if (!this.claimed) {
      if (nearPlayer) {
        if (open) {
          (this.game as any).interact?.offer({
            id: 'squatter-garden-claim', x: CX, y: 1, z: CZ, r: 5, priority: 4,
            label: `Claim this empty lot - ${CLAIM_COST} dollars, 6 rows, finish in ${RUN_S / 60} min for ${PAY.gig} dollars`,
            act: () => this.claimLot(),
          });
          this.setHud(`EMPTY LOT - claim it for ${CLAIM_COST} dollars - 6 rows, each finished row pays ${PAY.petty} dollars`);
        } else {
          this.setHud(`EMPTY LOT - squatters claim at ${OPEN_H}:00-${CLOSE_H}:00 - bring ${CLAIM_COST} dollars`);
        }
      } else this.setHud('');
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f';
      this.game.frameBlips.push(this.blip);
      return;
    }

    this.ring.setColor(this.complete ? 0x7a9a4a : 0xffd23f);
    if (this.complete) {
      if (nearPlayer) {
        (this.game as any).interact?.offer({
          id: 'squatter-garden-abandon', x: CX, y: 1, z: CZ, r: 5, priority: 3,
          label: 'Abandon the garden - the lot goes empty again',
          act: () => this.abandon(),
        });
        this.setHud('YOUR GARDEN - all 6 rows grown, sign up - it stays until you abandon it');
      } else this.setHud('');
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#7a9a4a';
      this.game.frameBlips.push(this.blip);
      return;
    }

    const next = this.nextRow();
    const left = Math.max(0, RUN_S - this.claimT);
    if (!open) {
      if (nearPlayer) this.setHud(`GARDEN - ${this.doneCount()}/${ROWS} rows - work resumes ${OPEN_H}:00-${CLOSE_H}:00`);
      else this.setHud('');
      return;
    }
    if (nearPlayer && next >= 0) {
      const isPlant = this.rows[next] === 0;
      (this.game as any).interact?.offer({
        id: `squatter-garden-row-${next}`, x: rowX(2), y: 1, z: rowZ(next), r: 4, priority: 4, hold: 1.2,
        label: isPlant ? `Hold to plant row ${next + 1} of ${ROWS}` : `Hold to water row ${next + 1} of ${ROWS} - +${PAY.petty} dollars`,
        act: () => { if (isPlant) this.plantRow(next); else this.waterRow(next); },
      });
    }
    if (nearPlayer && this.claimed) {
      (this.game as any).interact?.offer({
        id: 'squatter-garden-abandon', x: CX, y: 1, z: CZ, r: 5, priority: 2,
        label: 'Abandon the garden - the lot goes empty again',
        act: () => this.abandon(),
      });
    }
    if (next >= 0) {
      this.blip.x = rowX(2); this.blip.z = rowZ(next);
      this.blip.color = this.rows[next] === 0 ? '#ffd23f' : '#38b6ff';
      this.game.frameBlips.push(this.blip);
    }
    const mm = Math.floor(left / 60), ss = Math.floor(left % 60);
    this.setHud(`GARDEN ${this.doneCount()}/${ROWS} ROWS - ${this.gigPaid ? 'gig bonus missed - keep growing' : `${mm}:${String(ss).padStart(2, '0')} left for ${PAY.gig} dollars`} - chase rivals off within 3 m`);
  }

  debug() {
    const peds: { position: THREE.Vector3 }[] = (this.game as any).pedestrians?.peds ?? [];
    return {
      active: this.claimed,
      visible: this.group.visible,
      claimed: this.claimed,
      complete: this.complete,
      rows: this.rows.join(''),
      done: this.doneCount(),
      claimT: this.claimT,
      gigs: this.gigs,
      rival: !!this.rival,
      visitor: !!this.visitor,
      cityPeds: peds.length,
      busy: this.busy(),
    };
  }

  dispose() {
    this.disposed = true;
    this.removeRival();
    this.removeVisitor();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry) m.geometry.dispose();
    });
    this.plants.dispose();
    this.soil.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).squatterGarden;
  }
}
