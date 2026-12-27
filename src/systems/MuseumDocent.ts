import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const DESK = { x: 369, z: -46 };
const SHIFT_S = 180;
const BORED_S = 15;
const NEAR = 300;

interface Exhibit {
  id: string;
  name: string;
  x: number;
  z: number;
  line: string;
}

const FALLBACK: Exhibit[] = [
  { id: 'dino', name: 'Dinosaur Skeleton', x: 361, z: -41, line: 'A bay giant with a crest - every bone in this case is a real tide-marked fossil.' },
  { id: 'ship', name: 'Harbour Brig', x: 365, z: -41, line: 'Three masts, one harbour wall: this brig carried salt, spice and sugar into the bay.' },
  { id: 'coin', name: 'Coin Gallery', x: 369, z: -41, line: 'Forty-eight doubloons, one per tide - the eight-real paid for the first harbour wall.' },
  { id: 'doubloon', name: 'Golden Doubloon', x: 373, z: -41, line: 'Handle with two hands. This doubloon has outlasted three mayors and one flood.' },
  { id: 'tide', name: 'Tide Charts', x: 377, z: -41, line: 'Read the charts wrong and the bay reads you. The blue line is the one that bites.' },
];

export class MuseumDocent implements System {
  static anchor = { x: DESK.x, z: DESK.z, r: 30 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private blip: Blip = { x: DESK.x, z: DESK.z, color: '#d8a838', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private exhibits: Exhibit[] = FALLBACK;
  private disposed = false;
  private active = false;
  private idx = 0;
  private talks = 0;
  private lost = 0;
  private deadline = 0;
  private phase: 'await' | 'bored' = 'await';
  private boredUntil = 0;
  private ped: CharacterModel | null = null;
  private pedTarget = new THREE.Vector3(DESK.x, 0, DESK.z - 2);
  private pedBored = false;

  constructor(private game: Game) {
    (game as any).museumDocent = this;
    this.group.name = 'museum-docent';
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
    this.resolveExhibits();
    this.build();
    this.ring = inst.add('ring', { x: DESK.x, y: 0.06, z: DESK.z, scale: 2, color: 0xd8a838, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9b8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false); });
  }

  busy(): boolean { return this.active; }

  private resolveExhibits() {
    try {
      const m = (this.game as any).museum;
      const list: unknown = m?.exhibits;
      if (Array.isArray(list) && list.length >= 3) {
        const ids = (list as { id?: unknown }[]).slice(0, 3).map((e) => String(e.id ?? ''));
        const names: Record<string, string> = { dino: 'Dinosaur Skeleton', ship: 'Harbour Brig', coin: 'Coin Gallery' };
        this.exhibits = FALLBACK.map((e, i) => (i < 3 && ids[i] && names[ids[i]] ? { ...e, id: ids[i], name: names[ids[i]] } : e));
      }
    } catch { /* museum API optional: keep fallback layout */ }
  }

  private part(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, ry = 0) {
    const g = geo.toNonIndexed();
    const c = new THREE.Color(color);
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    g.rotateY(ry);
    g.translate(x, y, z);
    parts.push(g);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const WOOD = 0x6b4a2a, WOOD_D = 0x46301a, MARBLE = 0xd8d4cc, GOLD = 0xd8a838, CREAM = 0xece6d8, TEAL = 0x2a6a72, BONE = 0xe8e0cc;
    // desk (north end)
    this.part(parts, new THREE.BoxGeometry(4.2, 1.05, 0.9), 0x9a7434, DESK.x, 0.53, DESK.z);
    this.part(parts, new THREE.BoxGeometry(4.4, 0.06, 1.0), WOOD, DESK.x, 1.08, DESK.z);
    this.part(parts, new THREE.BoxGeometry(0.12, 2.6, 0.12), WOOD_D, DESK.x - 2.2, 1.3, DESK.z - 0.6);
    this.part(parts, new THREE.BoxGeometry(0.12, 2.6, 0.12), WOOD_D, DESK.x + 2.2, 1.3, DESK.z - 0.6);
    this.part(parts, new THREE.BoxGeometry(4.6, 0.5, 0.08), GOLD, DESK.x, 2.7, DESK.z - 0.6);
    for (const e of this.exhibits) {
      this.part(parts, new THREE.BoxGeometry(3.4, 0.5, 1.7), WOOD_D, e.x, 0.25, e.z);
      this.part(parts, new THREE.BoxGeometry(3.4, 1.1, 0.08), MARBLE, e.x, 1.05, e.z - 0.82);
      if (e.id === 'dino') {
        for (let i = 0; i < 5; i++) this.part(parts, new THREE.BoxGeometry(0.14, 1.5, 0.14), BONE, e.x - 1.2 + i * 0.6, 1.25, e.z);
        this.part(parts, new THREE.BoxGeometry(0.8, 0.3, 0.25), BONE, e.x - 1.6, 2.0, e.z);
        this.part(parts, new THREE.BoxGeometry(1.2, 0.18, 0.18), BONE, e.x + 1.4, 0.75, e.z);
      } else if (e.id === 'ship') {
        this.part(parts, new THREE.BoxGeometry(2.4, 0.4, 1.1), WOOD, e.x, 0.7, e.z);
        for (const dx of [-0.8, 0, 0.8]) {
          this.part(parts, new THREE.CylinderGeometry(0.05, 0.05, 2.2, 6), WOOD_D, e.x + dx, 1.6, e.z);
          this.part(parts, new THREE.BoxGeometry(0.9, 1.0, 0.04), CREAM, e.x + dx, 1.7, e.z);
        }
      } else if (e.id === 'coin') {
        for (let i = 0; i < 3; i++) this.part(parts, new THREE.CylinderGeometry(0.22, 0.22, 0.05, 14), GOLD, e.x - 0.9 + i * 0.9, 0.68, e.z);
        this.part(parts, new THREE.BoxGeometry(2.6, 0.06, 1.3), 0x2a343c, e.x, 0.55, e.z);
      } else if (e.id === 'doubloon') {
        this.part(parts, new THREE.CylinderGeometry(0.45, 0.45, 0.06, 20), GOLD, e.x, 0.75, e.z);
        this.part(parts, new THREE.BoxGeometry(1.4, 0.5, 1.1), 0x8a2a2a, e.x, 0.55, e.z);
      } else {
        this.part(parts, new THREE.BoxGeometry(2.2, 1.5, 0.06), TEAL, e.x, 1.2, e.z);
        this.part(parts, new THREE.BoxGeometry(1.9, 0.5, 0.03), CREAM, e.x, 1.35, e.z - 0.04);
        this.part(parts, new THREE.BoxGeometry(1.9, 0.12, 0.03), 0x2f4a6d, e.x, 1.15, e.z - 0.04);
      }
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.userData.noBatch = true;
    this.group.add(mesh);
  }

  private spawnPed() {
    if (this.ped) return;
    const female = Math.random() < 0.5;
    const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
    m.applyLook(randomLook('casual', female, () => Math.random()));
    m.object.position.set(DESK.x + 1.5, 0, DESK.z - 1.5);
    m.object.rotation.y = Math.PI;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.ped = m;
    this.pedBored = false;
    this.pedTarget.set(this.exhibits[0].x, 0, this.exhibits[0].z + 2.2);
  }

  private removePed() {
    if (!this.ped) return;
    this.group.remove(this.ped.object);
    this.ped = null;
  }

  private startShift() {
    if (this.active) return;
    this.active = true; this.idx = 0; this.talks = 0; this.lost = 0;
    this.phase = 'await'; this.deadline = this.game.time + SHIFT_S;
    this.spawnPed();
    this.game.bus.emit('mission', { kind: 'start', id: 'museum-docent', text: 'Docent shift: 5 talks, gallery order' });
    this.game.bus.emit('toast', { big: 'DOCENT SHIFT', small: `5 talks in ${SHIFT_S / 60} min - start at the dinosaur` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(DESK.x, 1, DESK.z) });
  }

  private completeTalk() {
    const ex = this.exhibits[this.idx];
    if (!ex) return;
    this.talks++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'museum talk' });
    this.game.bus.emit('toast', { big: `TALK ${this.talks}/5 - ${ex.name.toUpperCase()}`, small: `${ex.line} +${PAY.petty} dollars` });
    if (this.idx >= this.exhibits.length - 1) { this.endShift(true); return; }
    if (Math.random() < 0.3) {
      this.phase = 'bored'; this.boredUntil = this.game.time + BORED_S; this.pedBored = true;
      const next = this.exhibits[this.idx + 1];
      this.pedTarget.set(next.x + 9, 0, next.z - 6);
      this.game.bus.emit('toast', { big: 'VISITOR BORED', small: `Re-engage them before they wander off (${BORED_S} s)` });
    } else {
      this.idx++;
      this.pedTarget.set(this.exhibits[this.idx].x, 0, this.exhibits[this.idx].z + 2.2);
    }
  }

  private reengage() {
    if (this.phase !== 'bored') return;
    this.phase = 'await'; this.pedBored = false;
    this.idx++;
    this.pedTarget.set(this.exhibits[this.idx].x, 0, this.exhibits[this.idx].z + 2.2);
    this.game.bus.emit('toast', { big: 'BACK IN THE FOLD', small: `Now give the ${this.exhibits[this.idx].name} talk` });
  }

  private loseTalk() {
    this.lost++; this.phase = 'await'; this.pedBored = false;
    this.game.bus.emit('toast', { big: 'VISITOR LOST', small: 'The talk was skipped - no pay for that stop' });
    this.idx++;
    if (this.idx >= this.exhibits.length) this.endShift(true);
    else this.pedTarget.set(this.exhibits[this.idx].x, 0, this.exhibits[this.idx].z + 2.2);
  }

  private endShift(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    const perfect = ok && this.talks >= this.exhibits.length;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'docent shift' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'museum-docent' });
      this.game.bus.emit('toast', { big: perfect ? 'SHIFT COMPLETE' : 'SHIFT OVER', small: perfect ? `All 5 talks - job bonus +${PAY.job} dollars` : `${this.talks} talks, ${this.lost} lost - job bonus +${PAY.job} dollars` });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'museum-docent' });
      this.game.bus.emit('toast', { big: 'SHIFT ENDED', small: 'The museum thanks you for your time' });
    }
    this.removePed();
    this.ring.setVisible(false);
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - DESK.x) ** 2 + (cam.z - DESK.z) ** 2 < NEAR * NEAR;
    this.group.visible = near || this.active;
    if (!near && !this.active) { this.setHud(''); return; }
    if (this.active && this.game.time > this.deadline) { this.endShift(false); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    this.blip.x = this.active ? (this.exhibits[this.idx]?.x ?? DESK.x) : DESK.x;
    this.blip.z = this.active ? (this.exhibits[this.idx]?.z ?? DESK.z) : DESK.z;
    this.game.frameBlips.push(this.blip);
    if (!onFoot) { this.setHud(this.active ? 'DOCENT SHIFT - on foot only' : ''); return; }
    if (!this.active) {
      if ((p.x - DESK.x) ** 2 + (p.z - DESK.z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'museum-docent-start', x: DESK.x, y: 1, z: DESK.z, r: 5, priority: 3,
          label: `Start docent shift - 5 talks, ${PAY.job} dollars job bonus`,
          act: () => this.startShift(),
        });
      }
      this.setHud('');
      return;
    }
    const ex = this.exhibits[this.idx];
    if (!ex) { this.endShift(true); return; }
    const left = Math.max(0, Math.ceil(this.deadline - this.game.time));
    if (this.phase === 'bored') {
      if (this.game.time > this.boredUntil) { this.loseTalk(); return; }
      const pp = this.ped?.object.position;
      if (pp) {
        (this.game as any).interact?.offer({
          id: 'museum-docent-reengage', x: pp.x, y: 1, z: pp.z, r: 3.5, priority: 6, hold: 1,
          label: `Re-engage bored visitor - ${this.exhibits[this.idx + 1]?.name ?? 'next'} talk`,
          act: () => this.reengage(),
        });
      }
      this.setHud(`DOCENT ${this.talks}/5  ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}  - VISITOR BORED, re-engage now!`);
    } else {
      (this.game as any).interact?.offer({
        id: 'museum-docent-talk', x: ex.x, y: 1, z: ex.z, r: 4, priority: 5, hold: 2,
        label: `Give talk: ${ex.name} (+${PAY.petty} dollars)`,
        act: () => this.completeTalk(),
      });
      this.setHud(`DOCENT ${this.talks}/5  ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}  - ${ex.name} (stop ${this.idx + 1}/5)`);
    }
    this.ring.set(ex.x, 0.06, ex.z + 2.2, 2 + Math.sin(this.game.time * 4) * 0.25);
    this.ring.setColor(this.phase === 'bored' ? 0xff4444 : 0xffd23f);
    this.ring.setVisible(true);
    if (this.ped && near) {
      const o = this.ped.object;
      const dx = this.pedTarget.x - o.position.x, dz = this.pedTarget.z - o.position.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.25) {
        const step = Math.min(d, 2.1 * dt);
        o.position.x += (dx / d) * step; o.position.z += (dz / d) * step;
        o.rotation.y = Math.atan2(dx, dz);
        this.ped.play('walk', 0.1);
      } else if (!this.pedBored) {
        o.rotation.y = Math.atan2(ex.x - o.position.x, ex.z - o.position.z);
        this.ped.play('idle', 0.15);
      }
      this.ped.update(dt);
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      idx: this.idx, talks: this.talks, lost: this.lost,
      phase: this.phase, timeLeft: this.active ? Math.max(0, Math.ceil(this.deadline - this.game.time)) : 0,
      x: DESK.x, z: DESK.z,
    };
  }

  dispose() {
    this.disposed = true;
    this.removePed();
    this.ring.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).museumDocent;
  }
}
