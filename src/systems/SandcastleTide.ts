import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { keyHint } from '../ui/KeyHint';

const CX = -780, CZ = 1820;            // shore / anchor
const STALL_X = -765, STALL_Z = 1820;  // dry-side stall, 15 m east of the water line (water to the west)
const NEAR = 300;
const SESSION = 240;                   // 4 minutes
const WAVE_EVERY = 20;                 // a wave hits the foam-marked castle every 20 s
const REINFORCE_HOLD = 2;              // hold E / hold the prompt
const RESPAWN = 8;                     // a washed castle rebuilds itself
const SAND = 0xd9b67c, SAND_D = 0xcfb078, GOLD = 0xffc94d;

const _m = new THREE.Matrix4();
const _col = new THREE.Color();

// Sandcastle Tide: the foam shows which castle the next wave will hit, so you
// reinforce that one and ignore the rest. 4 castles in one inst batch, a foam
// ring on the target, A/D to pick, hold E to reinforce. Reinforced hit banks
// PAY.petty; 4 waves survived pays PAY.job; a clean session pays PAY.score.
export class SandcastleTide implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private castles: { x: number; z: number; y: number; alive: boolean; reinforced: boolean; respawn: number }[] = [];
  private batch!: InstBatch;
  private foam!: InstHandle;
  private selRing!: InstHandle;
  private waveRing!: InstHandle;
  private builders: CharacterModel[] = [];
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };

  private running = false;
  private timeLeft = 0;
  private waveIn = WAVE_EVERY;
  private target = 0;                  // foam-marked castle
  private sel = 0;                      // castle the player is picking
  private switchT = 0;                  // A/D hold-to-switch timer
  private waveAnim = 0;
  private survived = 0;
  private lost = 0;
  private jobPaid = false;

  constructor(private game: Game) {
    (game as any).sandcastleTide = this;
    this.group.name = 'sandcastle-tide';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.refreshCastles();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.running; }
  start(): void { if (!this.running && this.open()) this.startSession(); }
  stop(): void { this.endSession(); }

  private open(): boolean {
    const h = this.game.gfx?.timeOfDay ?? 12;
    return h >= 8 && h < 17;
  }

  private gy(x: number, z: number): number {
    try { const y = this.game.city?.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 1.1;
  }

  private build() {
    // PropKit dressing: stall on the dry side, lamp + floodlight, helpers.
    props.add(this.group, 'stall', { x: STALL_X, y: this.gy(STALL_X, STALL_Z), z: STALL_Z, rotY: -Math.PI / 2, text: 'CASTLE TIDE', color: 0xf2c14e });
    props.add(this.group, 'lamp', { x: STALL_X - 3, y: this.gy(STALL_X - 3, STALL_Z + 4), z: STALL_Z + 4 });
    props.add(this.group, 'floodlight', { x: STALL_X + 3, y: this.gy(STALL_X + 3, STALL_Z - 4), z: STALL_Z - 4, rotY: -Math.PI });
    props.add(this.group, 'crates', { x: STALL_X + 2.5, y: this.gy(STALL_X + 2.5, STALL_Z + 3), z: STALL_Z + 3, rotY: 0.4, color: 0xc98d4b });
    props.add(this.group, 'barrels', { x: STALL_X - 4, y: this.gy(STALL_X - 4, STALL_Z - 3), z: STALL_Z - 3, rotY: -0.3, color: 0x2f8f5b });

    // merged damp-sand skirt toward the water (west) + dry apron east of the stall
    const parts: THREE.BufferGeometry[] = [];
    const slab = (w: number, h: number, d: number, x: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, this.gy(x, z) + h / 2 - 0.15, z);
      parts.push(g);
    };
    slab(10, 0.3, 30, -788, CZ);
    slab(8, 0.3, 8, STALL_X, STALL_Z);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0xc9a86e, roughness: 1 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }

    // 4 castles along the shore, one inst batch: 5 boxes each (base, 2 towers, back wall, pole)
    for (let i = 0; i < 4; i++) {
      const x = -783, z = CZ - 16 + i * 8.5;
      this.castles.push({ x, z, y: this.gy(x, z), alive: true, reinforced: false, respawn: 0 });
    }
    this.batch = inst.batch('box', 20, { owner: this.group, color: SAND });

    this.foam = inst.add('ring', { x: -783, y: 1.2, z: CZ - 16, scale: 2.4, color: 0x7fe8ff, owner: this.group });
    this.selRing = inst.add('ringThin', { x: -783, y: 1.2, z: CZ - 16, scale: 3.2, color: 0xffd23f, owner: this.group });
    this.waveRing = inst.add('ring', { x: -796, y: 1.2, z: CZ, scale: 3, color: 0xbfeaff, owner: this.group });
    this.waveRing.setVisible(false);

    // 4 builders, standing at the stall and the castles
    const spots: [number, number][] = [[STALL_X - 2, STALL_Z + 1.5], [-779, CZ - 16], [-779, CZ + 8.5], [STALL_X - 2, STALL_Z - 2.5]];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.17));
      m.object.position.set(spots[i][0], this.gy(spots[i][0], spots[i][1]), spots[i][1]);
      m.object.rotation.y = i % 2 ? -Math.PI / 2 : Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.builders.push(m);
      this.group.add(m.object);
    }
  }

  // rebuild the 20 castle boxes only when alive / reinforced state changed
  private refreshCastles() {
    let i = 0;
    for (const c of this.castles) {
      const put = (sx: number, sy: number, sz: number, dx: number, dy: number, dz: number, hex: number) => {
        _m.makeScale(sx, sy, sz);
        _m.setPosition(c.x + dx, c.y + dy, c.z + dz);
        this.batch.setMatrixAt(i, _m);
        this.batch.setColorAt(i, _col.setHex(c.alive ? hex : 0x000000));
        i++;
      };
      if (!c.alive) {
        for (let k = 0; k < 5; k++) put(0.01, 0.01, 0.01, 0, 0.01, 0, SAND);
        continue;
      }
      const th = c.reinforced ? 2.2 : 1.5;                    // reinforced towers stand taller
      put(3, 0.8, 3, 0, 0.4, 0, SAND);                        // base
      put(0.9, th, 0.9, -0.9, 0.8 + th / 2, 0, c.reinforced ? GOLD : SAND_D);
      put(0.9, th, 0.9, 0.9, 0.8 + th / 2, 0, c.reinforced ? GOLD : SAND_D);
      put(2.6, 0.7, 0.5, 0, 1.15, -1.1, c.reinforced ? GOLD : SAND);
      put(0.14, 2.4, 0.14, 0, 0.8 + 1.2, 0, 0x8a5a3a);          // flag pole
    }
    this.batch.count = 20;
    if (this.batch.instanceMatrix) this.batch.instanceMatrix.needsUpdate = true;
    if (this.batch.instanceColor) this.batch.instanceColor.needsUpdate = true;
  }

  private startSession() {
    if (!charge(this.game, PAY.petty, 'sandcastle tide entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to enter`);
      return;
    }
    this.running = true;
    this.timeLeft = SESSION;
    this.waveIn = WAVE_EVERY;
    this.survived = 0; this.lost = 0; this.jobPaid = false;
    this.sel = 0;
    for (const c of this.castles) { c.alive = true; c.reinforced = false; c.respawn = 0; }
    this.pickTarget(-1);
    this.refreshCastles();
    this.game.hud.toast('CASTLE TIDE', `Foam marks the next wave - ${keyHint('E', true)} to reinforce, ${SESSION / 60} minutes`);
  }

  private pickTarget(except: number) {
    const alive = this.castles.map((c, i) => c.alive ? i : -1).filter((i) => i >= 0 && i !== except);
    this.target = alive.length ? alive[Math.floor(Math.random() * alive.length)] : except;
  }

  private reinforce(i: number) {
    const c = this.castles[i];
    if (!this.running || !c || !c.alive || c.reinforced) return;
    c.reinforced = true;
    this.sel = i;
    this.refreshCastles();
    this.game.hud.toast(`CASTLE ${i + 1} REINFORCED`, c === this.castles[this.target] ? 'Foam-marked - this one will hold' : 'Safe for now - watch the foam');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactPunch_medium_001.ogg', { volume: 0.4, position: new THREE.Vector3(c.x, c.y + 1, c.z) });
  }

  private hitWave() {
    const c = this.castles[this.target];
    this.waveAnim = 1.2;
    this.waveRing.setVisible(true);
    if (c && c.alive) {
      if (c.reinforced) {
        c.reinforced = false;
        this.survived++;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'reinforced castle held' });
        this.game.hud.toast(`CASTLE ${this.target + 1} HELD`, `+${PAY.petty} dollars - ${this.survived}/4 waves survived`);
        if (this.survived >= 4 && !this.jobPaid) {
          this.jobPaid = true;
          this.game.bus.emit('cash', { amount: PAY.job, reason: 'four waves survived' });
          this.game.hud.toast('FOUR WAVES SURVIVED', `+${PAY.job} dollars`);
        }
      } else {
        const took = takeUpTo(this.game, PAY.petty, 'castle washed away');
        c.alive = false; c.reinforced = false; c.respawn = RESPAWN; this.lost++;
        this.game.hud.toast(`CASTLE ${this.target + 1} WASHED AWAY`, took > 0 ? `-${took} dollars - it rebuilds in ${RESPAWN}s` : 'It rebuilds - watch the foam');
      }
      this.refreshCastles();
    }
    this.waveIn = WAVE_EVERY;
    this.pickTarget(this.target);
  }

  private endSession() {
    if (!this.running) return;
    this.running = false;
    this.waveAnim = 0;
    this.waveRing.setVisible(false);
    this.foam.setVisible(false);
    this.selRing.setVisible(false);
    if (this.lost === 0 && this.survived >= 4) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'no castle lost' });
      this.game.hud.toast('PERFECT TIDE', `+${PAY.score} dollars - no castle lost`);
    }
    this.setHud('');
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
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    if (this.game.frameBlips) this.game.frameBlips.push(this.blip);

    const p = this.game.player?.position;
    const onFoot = !this.game.player?.vehicle && !this.game.dead && !!p;

    if (onFoot && p) {
      if (!this.running && this.open() && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'sandcastle-tide', x: STALL_X, y: this.gy(STALL_X, STALL_Z) + 1, z: STALL_Z, r: 5, priority: 3,
          label: `Start the tide - ${PAY.petty} dollars entry, ${SESSION / 60} minutes`,
          act: () => this.startSession(),
        });
      } else if (this.running) {
        // nearest castle within reach, else the picked castle
        let nearIdx = -1;
        for (let i = 0; i < this.castles.length; i++) {
          const c = this.castles[i];
          if (c.alive && (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 25) nearIdx = i;
        }
        const idx = nearIdx >= 0 ? nearIdx : this.sel;
        const c = this.castles[idx];
        if (c && c.alive && !c.reinforced) {
          (this.game as any).interact?.offer({
            id: 'sandcastle-tide-reinforce', x: c.x, y: c.y + 1, z: c.z, r: 4, priority: 4, hold: REINFORCE_HOLD,
            label: `Hold to reinforce castle ${idx + 1}${idx === this.target ? ' - FOAM MARKED!' : ''}`,
            act: () => this.reinforce(idx),
          });
        }
      }
    }

    if (this.running) {
      // A/D (or stick axis) picks a castle; hold to switch so taps do not jitter
      const ax = this.game.input?.axis('KeyA', 'KeyD') ?? 0;
      if (ax !== 0) {
        this.switchT += d;
        if (this.switchT >= 0.22) {
          this.switchT = 0;
          this.sel = ((this.sel + ax) % 4 + 4) % 4;
          if (!this.castles[this.sel].alive) { this.sel = (this.sel + ax + 4) % 4; }
        }
      } else this.switchT = 0;

      for (const c of this.castles) {
        if (!c.alive && c.respawn > 0) {
          c.respawn -= d;
          if (c.respawn <= 0) { c.alive = true; this.refreshCastles(); }
        }
      }
      this.timeLeft -= d;
      this.waveIn -= d;
      if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', `${this.survived}/4 waves survived`); this.endSession(); }
      else if (this.waveIn <= 0) this.hitWave();

      const t = this.castles[this.target];
      if (t) {
        this.foam.setVisible(true);
        this.foam.set(t.x, t.y + 0.15, t.z, 2.3 + Math.sin(this.game.time * 4) * 0.35);
        this.foam.setColor(0x7fe8ff);
      }
      const s = this.castles[this.sel];
      if (s) { this.selRing.setVisible(true); this.selRing.set(s.x, s.y + 0.12, s.z, 3.2); }
      this.setHud(`Wave in ${Math.max(0, Math.ceil(this.waveIn))}s - foam on castle ${this.target + 1} - ${this.survived}/4 survived - ${Math.ceil(this.timeLeft)}s`);
    } else {
      this.foam.setVisible(false);
      this.selRing.setVisible(false);
      this.setHud(onFoot && p && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 144
        ? (this.open() ? 'Start the tide at the stall' : 'Castles open 08:00-17:00') : '');
    }

    if (this.waveAnim > 0) {
      this.waveAnim -= d;
      const t = 1 - Math.max(0, this.waveAnim) / 1.2;
      this.waveRing.set(-796 + t * 18, 1.2, CZ, 3 + t * 5);
      if (this.waveAnim <= 0) this.waveRing.setVisible(false);
    }

    if (dx * dx + dz * dz < 120 * 120) for (const b of this.builders) b.update(d);
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      target: this.target, sel: this.sel, survived: this.survived, lost: this.lost,
      waveIn: Math.round(this.waveIn), timeLeft: Math.ceil(this.timeLeft), open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.batch?.dispose();
    this.foam?.remove();
    this.selRing?.remove();
    this.waveRing?.remove();
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).sandcastleTide;
  }
}
