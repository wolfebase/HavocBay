import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 93, CZ = 205;
const NEAR = 300;
const NEED_HITS = 8;
const MAX_CROWD = 20;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const CROWD_COLS = [0xff5a7a, 0xffd23f, 0x35e0ff, 0x7dff6a, 0xff8a3d, 0xc58aff, 0xffffff, 0xff3d7e];

interface DancerSpot { x: number; z: number; female: boolean }

export class MidlineDanceCrew implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private dancers: CharacterModel[] = [];
  private ring: InstHandle;
  private crowd;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private performing = false;
  private joined = false;
  private hits = 0;
  private misses = 0;
  private paid = false;
  private setEnds = 0;
  private idleT = 20;
  private acc = 0;
  private beatOpen = false;
  private hitThisBeat = false;
  private lastBeatAt = -10;
  private crowdTarget = 0;
  private crowdShown = -1;
  private pulse = 0;
  private blip = { x: CX, z: CZ, color: '#ff5a7a', size: 9 };
  private myGeo: THREE.BufferGeometry | null = null;
  private crowdPos: { x: number; z: number }[] = [];

  constructor(private game: Game) {
    (game as any).midlineDanceCrew = this;
    this.group.name = 'midline-dance-crew';
    this.group.userData.hero = true;
    this.liveGroup.name = 'midline-dance-crew-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.game.gfx.scene.add(this.group);
    this.buildStage();
    this.buildDancers();
    for (let i = 0; i < MAX_CROWD; i++) {
      const side = i % 2 ? 1 : -1;
      const row = Math.floor(i / 2);
      this.crowdPos.push({ x: 90.4 + (i % 5) * 0.7, z: CZ + side * (3.4 + row * 1.5 + (i % 3) * 0.35) });
    }
    this.crowd = inst.batch('sphere', MAX_CROWD, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(0.42, 0.55, 0.42) });
    this.crowd.visible = false;
    // Rest: only the DANCE neon (buildStage) and this ring, at most 3 m.
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.7, color: 0xff5a7a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private buildStage() {
    // Rest front: only the DANCE neon below. Stage, lamps, bench and the
    // speaker stacks live in liveGroup, shown only while a set is live.
    props.add(this.group, 'neon', { x: 92.1, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'DANCE', color: 0xff5a7a });
    props.add(this.liveGroup, 'stage', { x: 97, z: CZ, rotY: -Math.PI / 2, text: 'DANCE', color: 0xff5a7a });
    props.add(this.liveGroup, 'lamp', { x: 93, z: CZ + 10.5, rotY: Math.PI });
    props.add(this.liveGroup, 'bench', { x: 99, z: CZ - 8.5, rotY: -Math.PI / 2 });
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(g);
    };
    for (const sx of [89.9, 104.1]) {
      box(0.7, 1.5, 0.7, sx, 0.75, CZ - 4.4);
      box(0.55, 1.5, 0.55, sx, 2.25, CZ - 4.4);
      box(0.7, 1.5, 0.7, sx, 0.75, CZ + 4.4);
      box(0.55, 1.5, 0.55, sx, 2.25, CZ + 4.4);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x23262e, roughness: 0.55, metalness: 0.4 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh);
  }

  private buildDancers() {
    const spots: DancerSpot[] = [
      { x: 95.6, z: CZ - 1.6, female: false },
      { x: 95.6, z: CZ + 1.6, female: true },
      { x: 98.4, z: CZ - 1.6, female: true },
      { x: 98.4, z: CZ + 1.6, female: false },
    ];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[spots[i].female ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', spots[i].female, () => 0.15 + i * 0.17));
      m.object.position.set(spots[i].x, 0, spots[i].z);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      m.object.visible = false;
      this.dancers.push(m);
      this.liveGroup.add(m.object);
    }
  }

  start() {
    if (this.performing || this.disposed) return;
    this.performing = true;
    this.liveGroup.visible = true;
    for (const d of this.dancers) d.object.visible = true;
    this.joined = false;
    this.hits = 0; this.misses = 0; this.paid = false;
    this.setEnds = this.game.time + 60 + Math.random() * 30;
    this.crowdTarget = 4;
    this.beatOpen = false;
    for (let i = 0; i < this.dancers.length; i++) this.dancers[i].dance(2 + (i % 3), 60);
    this.game.hud.toast('DANCE CREW LIVE', 'Join on the beat - 8 hits pays the set');
  }

  stop() { this.endSet(false); }

  private endSet(early: boolean) {
    if (!this.performing) return;
    this.performing = false;
    this.liveGroup.visible = false;
    for (const d of this.dancers) d.object.visible = false;
    this.joined = false;
    this.beatOpen = false;
    this.crowdTarget = 0;
    this.idleT = 90 + Math.random() * 60;
    for (const d of this.dancers) d.dance(0);
    if (early) this.game.hud.toast('SET CROWDED OUT', 'Three missed beats - the crowd drifts off');
    else if (!this.paid && this.hits > 0) this.game.hud.toast('SET OVER', `${this.hits}/${NEED_HITS} hits - no payout`);
    this.setHud('');
  }

  private join() {
    if (!this.performing || this.joined) return;
    this.joined = true;
    this.hits = 0; this.misses = 0; this.paid = false;
    this.game.hud.toast('YOU ARE THE HYPE PED', 'Tap on the beat - 8 hits, crowd grows');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private hypeTap() {
    if (!this.performing || !this.joined || this.hitThisBeat) return;
    if (!this.beatOpen || this.game.time - this.lastBeatAt > 0.45) return;
    this.hitThisBeat = true;
    this.beatOpen = false;
    this.hits++;
    this.crowdTarget = Math.min(MAX_CROWD, 4 + this.hits);
    if (this.hits === NEED_HITS && !this.paid) {
      this.paid = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'dance crew hype' });
      this.game.hud.toast('CROWD IS YOURS', `+${PAY.job} dollars - keep the beat`);
    } else if (this.hits < NEED_HITS) {
      this.game.hud.toast(`HYPE ${this.hits}/${NEED_HITS}`, `Crowd ${this.crowdTarget} - next beat!`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private tickBeat() {
    if (!this.performing) return;
    if (this.joined && this.beatOpen && !this.hitThisBeat) {
      this.misses++;
      if (this.misses >= 3) { this.endSet(true); return; }
    }
    this.beatOpen = true;
    this.hitThisBeat = false;
    this.lastBeatAt = this.game.time;
    this.pulse = 1;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.25, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.performing; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    if (this.performing && this.game.time >= this.setEnds) this.endSet(false);
    this.acc += d;
    if (this.acc >= 1) {
      this.acc -= 1;
      if (this.performing) this.tickBeat();
      else {
        this.idleT -= 1;
        const h = this.game.gfx.timeOfDay;
        if (this.idleT <= 0) { if (h >= 17 && h < 23) this.start(); else this.idleT = 15; }
      }
    }
    if (this.performing) {
      this.game.frameBlips.push(this.blip);
      if (this.crowdShown !== this.crowdTarget) {
        this.crowdShown = this.crowdTarget;
        this.crowd.visible = this.crowdTarget > 0;
        for (let i = 0; i < this.crowdTarget; i++) {
          _m.makeTranslation(this.crowdPos[i].x, 0.95, this.crowdPos[i].z);
          this.crowd.setMatrixAt(i, _m);
          this.crowd.setColorAt(i, _c.setHex(CROWD_COLS[i % CROWD_COLS.length]));
        }
        this.crowd.count = this.crowdTarget;
      }
      this.pulse = Math.max(0, this.pulse - d * 2.4);
      this.ring.set(CX, 0.06, CZ, 2.7 + (this.beatOpen ? 0.5 * this.pulse : 0), 0);
      this.ring.setVisible(true);
      const p = this.game.player.position;
      const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 196;
      if (!this.game.player.vehicle && !this.game.dead && nearPlayer) {
        (this.game as any).interact?.offer({
          id: 'midline-dance-hype', x: CX, y: 1, z: CZ, r: 8, priority: 4,
          label: this.joined ? `Hype on the beat - ${this.hits}/${NEED_HITS}` : `Join the hype - ${PAY.job} dollars for 8 beats`,
          act: () => { if (this.joined) this.hypeTap(); else this.join(); },
        });
      }
      if (nearPlayer && this.joined) this.setHud(this.beatOpen ? `BEAT! Tap now - ${this.hits}/${NEED_HITS}, crowd ${this.crowdTarget}` : `DANCE - wait for the beat - ${this.hits}/${NEED_HITS}, crowd ${this.crowdTarget}`);
      else if (nearPlayer) this.setHud(`DANCE CREW - join on the beat - ${PAY.job} dollars`);
      else this.setHud('');
    } else {
      if (this.crowdShown !== 0) { this.crowdShown = 0; this.crowd.visible = false; this.crowd.count = 0; }
      this.ring.setVisible(true);
      this.ring.set(CX, 0.06, CZ, 2.7);
    }
    if (this.performing && dx * dx + dz * dz < 120 * 120) for (const dancer of this.dancers) dancer.update(d);
  }

  debug() {
    return { active: this.performing, visible: this.group.visible, hits: this.hits, misses: this.misses, crowd: this.crowdTarget, joined: this.joined, beatOpen: this.beatOpen };
  }

  dispose() {
    this.disposed = true;
    this.performing = false;
    for (const d of this.dancers) d.dance(0);
    this.crowd.dispose();
    this.ring.remove();
    this.myGeo?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).midlineDanceCrew;
  }
}
