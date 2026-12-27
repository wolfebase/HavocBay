/**
 * S1196 - Moon Garden Bloom Run: pick the moon blooms before dawn.
 * The real Moon Garden (src/world/MoonGarden.ts) is the cemetery at (-199, 545),
 * so this run uses its own merged garden kit at the fallback (-254, 545),
 * reachable only through game.moonGarden?.debug() as a courtesy check, never
 * required. On foot, 21:00-04:00: hold 1.5 s at each of 4 moon blooms in
 * order to cut the stem for PAY.petty each (double when the pick lands under
 * 30 s), PAY.big for all 4 in 4 minutes. The moon sets every 25 s - a pick
 * mid-set costs 10 s - and a night gardener ped patrols the beds: getting
 * caught within 3 m costs 10 s. One merged kit, one inst bloom batch, one
 * ped, one ring and one blip. Moon-set check runs at 1 Hz.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -254, CZ = 545;
const NEAR = 350;
const DURATION = 240;
const SET_EVERY = 25;
const SET_LEN = 4;
const HOLD = 1.5;
const DOUBLE_UNDER = 30;
const BLOOMS: { x: number; z: number; label: string }[] = [
  { x: -262, z: 533, label: 'pale moonflower' },
  { x: -246, z: 537, label: 'silver bell bloom' },
  { x: -262, z: 557, label: 'lunar orchid' },
  { x: -246, z: 561, label: 'dawnless rose' },
];
// 8 decorative moonflowers filling the beds, drawn in the same batch as the 4 targets.
const FILLERS: { x: number; z: number }[] = [
  { x: -258, z: 537 }, { x: -250, z: 533 }, { x: -258, z: 553 }, { x: -250, z: 557 },
  { x: -266, z: 545 }, { x: -242, z: 545 }, { x: -254, z: 529 }, { x: -254, z: 569 },
];
const WAYPOINTS: { x: number; z: number }[] = [
  { x: -266, z: 529 }, { x: -242, z: 529 }, { x: -242, z: 569 },
  { x: -266, z: 569 }, { x: -266, z: 549 }, { x: -242, z: 549 },
];

export class MoonGardenBloomRun implements System {
  static anchor = { x: CX, z: CZ, r: 100 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private blooms!: InstBatch;
  private signMat = mats.unique({ color: 0x1c2a26, emissive: 0xbfe8ff, emissiveIntensity: 0.8, roughness: 0.6 });
  private gardener: CharacterModel;
  private gardenerWp = 0;
  private gardenerCd = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#bfe8ff', size: 10 };
  private active = false;
  private idx = 0;
  private picks = 0;
  private sets = 0;
  private endsAt = 0;
  private nextSetAt = 0;
  private setUntil = 0;
  private bloomAt = 0;
  private nextAt = 0;
  private acc = 0;
  private disposed = false;
  private gardenFound = false;
  private gy = 0;
  private plinthH = 0;
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).moonGardenBloomRun = this;
    this.group.name = 'moon-garden-bloom-run';
    game.gfx.scene.add(this.group);
    this.gardenFound = this.gardenKnown();
    try {
      const pts: [number, number][] = [[CX, CZ], [CX - 17, CZ - 22], [CX + 17, CZ - 22], [CX - 17, CZ + 22], [CX + 17, CZ + 22]];
      const hs = pts.map(([x, z]) => this.game.city.heightAt(x, z)).filter(Number.isFinite);
      if (hs.length) { this.gy = Math.max(...hs); const spread = this.gy - Math.min(...hs); if (spread > 0.6) this.plinthH = spread + 0.4; }
    } catch { /* flat fallback */ }
    this.buildKit();
    this.buildBlooms();
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 3, color: 0xbfe8ff, owner: this.group });
    this.gardener = new CharacterModel(MODELS.man);
    this.gardener.applyLook(randomLook('worker', false, () => 0.35));
    this.gardener.object.position.set(WAYPOINTS[0].x, this.gy, WAYPOINTS[0].z);
    this.gardener.object.visible = false;
    this.gardener.whenReady.then(() => this.gardener.play('walk', 0)).catch(() => {});
    this.group.add(this.gardener.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#d8f2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'moongardenbloom', name: 'MOON GARDEN', glyph: 'M', bg: '#1c2a26',
        rows: () => [
          { t: 'Bloom Run', s: this.active ? `${this.picks}/4 cut - ${Math.max(0, Math.ceil(this.endsAt - this.game.time))}s left` : `Night beds 21:00-04:00 at -254, 545`, c: '#bfe8ff' },
          { t: this.active ? 'Run live' : 'Start the bloom run', s: this.active ? `4 blooms, finish ${PAY.big} dollars` : `4 blooms, each ${PAY.petty} dollars (double under 30 s)`, act: () => this.start() },
        ],
      });
    }
  }

  busy() { return this.active; }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 21 || h < 4;
  }

  private gardenKnown(): boolean {
    const g = (this.game as any).moonGarden;
    if (!g || typeof g.debug !== 'function') return false;
    try { return g.debug() != null; } catch { return false; }
  }

  private box(list: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, ry = 0) {
    const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    list.push(g);
  }

  private buildKit() {
    const stone: THREE.BufferGeometry[] = [];
    const wood: THREE.BufferGeometry[] = [];
    const leaf: THREE.BufferGeometry[] = [];
    const gy = this.gy;
    if (this.plinthH > 0) this.box(stone, CX, gy - this.plinthH / 2, CZ, 36, this.plinthH, 46);
    // Low stone wall around the beds, with a gate gap on the south face.
    for (let x = -271; x <= -237; x += 4.25) {
      this.box(stone, x, gy + 0.6, 527, 4.3, 1.2, 0.5);
      this.box(stone, x, gy + 0.6, 571, 4.3, 1.2, 0.5);
    }
    for (let z = 527; z <= 571; z += 5.5) {
      this.box(stone, -271, gy + 0.6, z, 0.5, 1.2, 5.6);
      this.box(stone, -237, gy + 0.6, z, 0.5, 1.2, 5.6);
    }
    // Four raised beds, one per target bloom, with stone borders and soil tops.
    for (const b of BLOOMS) {
      this.box(stone, b.x, gy + 0.25, b.z, 5, 0.5, 5);
      this.box(leaf, b.x, gy + 0.56, b.z, 4.4, 0.14, 4.4);
      this.box(stone, b.x - 2.5, gy + 0.35, b.z, 0.3, 0.7, 5);
      this.box(stone, b.x + 2.5, gy + 0.35, b.z, 0.3, 0.7, 5);
      this.box(stone, b.x, gy + 0.35, b.z - 2.5, 5, 0.7, 0.3);
      this.box(stone, b.x, gy + 0.35, b.z + 2.5, 5, 0.7, 0.3);
    }
    // Filler planting rows: low shrubs between the beds.
    for (let i = 0; i < 8; i++) {
      this.box(leaf, -268 + i * 4.2, gy + 0.45, 545, 2.6, 0.9, 2.2, 0.12 * i);
      this.box(leaf, -268 + i * 4.2, gy + 0.4, 549, 2.2, 0.8, 1.8, -0.1 * i);
    }
    // Lantern posts on the centre walk, plus a caretaker hut on the west edge.
    for (const z of [535, 545, 555]) {
      const g = new THREE.CylinderGeometry(0.09, 0.12, 2.4, 8).toNonIndexed();
      g.translate(-254, gy + 1.2, z);
      wood.push(g);
      this.box(wood, -254, gy + 2.65, z, 0.55, 0.55, 0.55);
    }
    this.box(wood, -267, gy + 1.4, 571, 7, 2.8, 4.5);
    this.box(wood, -267, gy + 3.15, 571, 8, 0.25, 5.5);
    this.box(wood, -267, gy + 1.0, 568.7, 1.3, 2, 0.15);
    this.box(leaf, -254, gy + 0.06, 545, 34, 0.12, 44);
    const parts: [THREE.BufferGeometry[], THREE.Material][] = [
      [stone, mats.std({ color: 0x8d949e, roughness: 0.9 })],
      [wood, mats.std({ color: 0x7a5230, roughness: 0.85 })],
      [leaf, mats.std({ color: 0x2e5a3c, roughness: 0.9 })],
    ];
    for (const [list, mat] of parts) {
      const geo = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.1), this.signMat);
    sign.position.set(-267, this.gy + 3.6, 568.6);
    sign.castShadow = false;
    this.group.add(sign);
  }

  private buildBlooms() {
    this.blooms = inst.batch('orb', BLOOMS.length + FILLERS.length, {
      owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.55, 0.55),
    });
    this.refreshBlooms();
  }

  private refreshBlooms() {
    for (let i = 0; i < BLOOMS.length; i++) {
      const b = BLOOMS[i];
      if (i < this.idx) {
        this._m.makeScale(0.001, 0.001, 0.001).setPosition(b.x, this.gy + 1, b.z);
        this.blooms.setMatrixAt(i, this._m);
        this.blooms.setColorAt(i, this._c.setHex(0x3a4a3a));
      } else {
        this._m.makeTranslation(b.x, this.gy + 1, b.z);
        this.blooms.setMatrixAt(i, this._m);
        this.blooms.setColorAt(i, this._c.setHex(i === this.idx ? 0xfff2a8 : 0x9ad9c0));
      }
    }
    for (let i = 0; i < FILLERS.length; i++) {
      const f = FILLERS[i];
      this._m.makeTranslation(f.x, this.gy + 0.9, f.z);
      this.blooms.setMatrixAt(BLOOMS.length + i, this._m);
      this.blooms.setColorAt(BLOOMS.length + i, this._c.setHex(0x6fbfa8));
    }
  }

  private start() {
    if (this.disposed || this.active) return;
    if (!this.open()) { this.game.bus.emit('toast', { big: 'GARDEN ASLEEP', small: 'The bloom run runs 21:00-04:00' }); return; }
    if (this.game.time < this.nextAt) { this.game.bus.emit('toast', { big: 'GARDEN', small: 'The beds reset in a moment' }); return; }
    this.active = true;
    this.idx = 0; this.picks = 0; this.sets = 0;
    this.endsAt = this.game.time + DURATION;
    this.nextSetAt = this.game.time + SET_EVERY;
    this.setUntil = 0;
    this.bloomAt = this.game.time;
    this.gardenerCd = 0;
    this.acc = 0;
    this.gardener.object.visible = true;
    this.refreshBlooms();
    this.game.bus.emit('crime', { kind: 'moon-garden-bloom-run', heat: 25, position: this.game.player.position.clone() });
    this.game.bus.emit('mission', { kind: 'start', id: 'moon-garden-bloom-run', text: 'Cut 4 moon blooms in 4 minutes - mind the setting moon and the gardener' });
    this.game.bus.emit('toast', { big: 'BLOOM RUN LIVE', small: `4 minutes - hold ${HOLD} s per bloom, finish pays ${PAY.big} dollars` });
    this.playSound();
  }

  private pick(i: number) {
    if (!this.active || i !== this.idx) return;
    const fast = this.game.time - this.bloomAt < DOUBLE_UNDER;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    if (this.game.time < this.setUntil) {
      this.endsAt -= 10;
      this.game.bus.emit('toast', { big: 'PICKED MID-SET', small: 'The moon was setting - 10 s off the clock' });
    }
    this.picks++;
    this.game.bus.emit('cash', { amount: pay, reason: 'moon bloom cut' });
    this.game.bus.emit('toast', { big: `BLOOM ${i + 1}/4 CUT`, small: `+${pay} dollars${fast ? ' (under 30 s - double!)' : ''} - ${BLOOMS[i].label}` });
    this.playSound();
    this.idx++;
    this.bloomAt = this.game.time;
    this.refreshBlooms();
    if (this.idx >= BLOOMS.length) this.finish(true);
  }

  private finish(won: boolean) {
    if (!this.active) return;
    this.active = false;
    this.nextAt = this.game.time + 20;
    this.gardener.object.visible = false;
    this.ring.setVisible(false);
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'moon garden bloom run complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'moon-garden-bloom-run' });
      this.game.bus.emit('toast', { big: 'BLOOMS BANKED', small: `All 4 blooms - bonus +${PAY.big} dollars` });
      this.playSound();
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'moon-garden-bloom-run' });
      this.game.bus.emit('toast', { big: 'THE MOON SET', small: `Only ${this.picks} of 4 blooms cut` });
    }
  }

  private playSound() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.signMat.emissiveIntensity = 0.65 + Math.sin(this.game.time * 2.4) * 0.3;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (!this.active) {
      this.setHud(this.open() ? '' : 'MOON GARDEN BLOOMS - run starts 21:00-04:00');
      if (this.open() && onFoot && this.game.time >= this.nextAt && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'moon-garden-bloom-start', x: CX, y: this.gy + 1, z: CZ, r: 7, priority: 4,
          label: `Pick the moon blooms - 4 blooms, finish ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }

    if (this.game.time >= this.endsAt) { this.finish(false); return; }

    // 1 Hz moon-set check: the moon sets for SET_LEN s every SET_EVERY s.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.game.time >= this.nextSetAt) {
        this.sets++;
        this.nextSetAt = this.game.time + SET_EVERY;
        this.setUntil = this.game.time + SET_LEN;
        this.game.bus.emit('toast', { big: 'THE MOON SETS', small: `Set #${this.sets} - a pick for ${SET_LEN} s costs 10 s` });
        this.playSound();
      }
    }

    const cur = BLOOMS[this.idx];
    this.blip.x = cur.x; this.blip.z = cur.z;
    this.game.frameBlips.push(this.blip);
    const setting = this.game.time < this.setUntil;
    this.ring.setVisible(true);
    this.ring.setColor(setting ? 0xff6b6b : 0xbfe8ff);
    this.ring.set(cur.x, this.gy + 0.06, cur.z, 3 + Math.sin(this.game.time * 3) * 0.3);
    const left = Math.ceil(this.endsAt - this.game.time);
    const fastLeft = Math.max(0, Math.ceil(DOUBLE_UNDER - (this.game.time - this.bloomAt)));
    this.setHud(`BLOOMS - ${left}s - bloom ${this.idx + 1}/4 (${cur.label}) - sets ${this.sets}${setting ? ' - MOON SETTING!' : ''}${fastLeft > 0 ? ` - double in ${fastLeft}s` : ''}`);

    if (onFoot && (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 < 12.25) {
      const fast = this.game.time - this.bloomAt < DOUBLE_UNDER;
      (this.game as any).interact?.offer({
        id: `moon-bloom-${this.idx}`, x: cur.x, y: this.gy + 1, z: cur.z, r: 3.5, priority: 5, hold: HOLD,
        label: `Cut ${cur.label} ${this.idx + 1}/4 - ${fast ? PAY.petty * 2 : PAY.petty} dollars${fast ? ' (double!)' : ''}${setting ? ' (moon setting!)' : ''}`,
        act: () => this.pick(this.idx),
      });
    }

    // Night gardener patrols the bed loop; close contact costs 10 s, once per 6 s.
    const o = this.gardener.object;
    const wp = WAYPOINTS[this.gardenerWp % WAYPOINTS.length];
    const dx = wp.x - o.position.x, dz = wp.z - o.position.z;
    const d2 = dx * dx + dz * dz;
    if (d2 > 1.5) {
      const d = Math.sqrt(d2);
      o.position.x += (dx / d) * dt * 1.9;
      o.position.z += (dz / d) * dt * 1.9;
      o.rotation.y = Math.atan2(dx, dz);
    } else {
      this.gardenerWp++;
      o.rotation.y += dt * 0.7;
    }
    this.gardener.update(dt);
    const px = p.x - o.position.x, pz = p.z - o.position.z;
    if (px * px + pz * pz < 9 && this.game.time >= this.gardenerCd) {
      this.gardenerCd = this.game.time + 6;
      this.endsAt -= 10;
      this.game.bus.emit('toast', { big: 'GARDENER SPOTTED YOU', small: 'Caught within 3 m - 10 s off the clock' });
      this.playSound();
    }
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.active, visible: this.group.visible, open: this.open(),
      gardenKnown: this.gardenFound, idx: this.idx, picks: this.picks, sets: this.sets,
      blooms: BLOOMS.length,
      gardenerDist: +Math.hypot(p.x - this.gardener.object.position.x, p.z - this.gardener.object.position.z).toFixed(1),
      left: this.active ? Math.max(0, Math.ceil(this.endsAt - this.game.time)) : 0,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.hud = null;
    try { this.ring.remove(); this.blooms.dispose(); } catch { /* already gone */ }
    if (this.gardener.object.parent) this.gardener.object.parent.remove(this.gardener.object);
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.geometry?.dispose(); if (m.material === this.signMat) this.signMat.dispose(); }
    });
    delete (this.game as any).moonGardenBloomRun;
  }
}
