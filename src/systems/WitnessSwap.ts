import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook, type Look } from '../entities/CharacterModel';

const CX = -132, CZ = -69; // 13 m north of the z=-82 street: pavement, not a lane
const NEAR = 280;
const COST = 100;
const RUN_S = 240;
const OPEN_H = 12, CLOSE_H = 22;
const ALIASES = ['Milo Rook', 'Sable Quinn', 'Rook Dalton', 'Vera Lindt', 'Cass Mercer', 'Otto Baylor', 'June Calloway', 'Rhea Voss'];
const SAVE_KEY = 'havocbay-witness-swap';

type State = 'idle' | 'talking' | 'fleeing' | 'cooldown';

interface Saved { swaps: number; kept: number; alias: string; keepFace: boolean; face: Look | null; oldLook: Look | null; }

const _v = new THREE.Vector3();

function cloneLook(l: Look | null): Look | null {
  if (!l) return null;
  try { return JSON.parse(JSON.stringify(l)) as Look; } catch { return null; }
}

export class WitnessSwap implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private ped: CharacterModel | null = null;
  private pedFemale = false;
  private ring: InstHandle;
  private beam: InstHandle;
  private mirrorMat = mats.unique({ color: 0x1a2433, roughness: 0.15, metalness: 0.9, emissive: 0x22d3ee, emissiveIntensity: 0.35 });
  private blip: Blip = { x: CX, z: CZ, color: '#22d3ee', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private state: State = 'idle';
  private alias = '';
  private newLook: Look | null = null;
  private oldLook: Look | null = null;
  private lx = CX; private lz = CZ; private dir = 0; private fleeSpeed = 0;
  private runT = 0; private acc = 0; private closeT = 0; private spotT = 0; private coolT = 0;
  private saved: Saved = { swaps: 0, kept: 0, alias: '', keepFace: false, face: null, oldLook: null };

  constructor(private game: Game) {
    (game as any).witnessSwap = this;
    this.group.name = 'witness-swap';
    this.game.gfx.scene.add(this.group);
    this.load();
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.2, color: 0x22d3ee, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.6, sy: 26, sz: 1.6, color: 0x22d3ee, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#8ef6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.spawnPed();
    if (this.saved.keepFace && this.saved.face) {
      try { this.game.player.applyLook(cloneLook(this.saved.face)!); } catch { /* wardrobe owns the player */ }
    }
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'faceswap', name: 'FACE SWAP', glyph: 'F', bg: '#0e7490',
        rows: () => [
          { t: 'Witness Swap', s: this.state === 'fleeing' ? `Lookalike on the run - ${Math.ceil(RUN_S - this.runT)}s left` : this.state === 'idle' ? `Open ${OPEN_H}:00-${CLOSE_H}:00 - swap costs ${COST} dollars` : 'Negotiating...', c: '#22d3ee' },
          { t: 'Swaps kept', s: `${this.saved.kept} kept / ${this.saved.swaps} total${this.saved.alias ? ` - now ${this.saved.alias}` : ''}`, c: '#ffd98a' },
          { t: 'Find the booth', s: `Booth at ${CX}, ${CZ} - finish pays ${PAY.gig} dollars`, act: () => { this.game.hud.toast('WITNESS SWAP', `Head to ${CX}, ${CZ} - bring ${COST} dollars`); } },
        ],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'fleeing') this.failRun('caught', true); });
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}') as Partial<Saved>;
      if (typeof s.swaps === 'number') this.saved.swaps = s.swaps;
      if (typeof s.kept === 'number') this.saved.kept = s.kept;
      if (typeof s.alias === 'string') this.saved.alias = s.alias;
      this.saved.keepFace = s.keepFace === true;
      this.saved.face = cloneLook((s.face as Look) ?? null);
      this.saved.oldLook = cloneLook((s.oldLook as Look) ?? null);
    } catch { /* first run */ }
  }

  private save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(this.saved)); } catch { /* private mode */ }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      parts.push(g);
    };
    add(5.4, 0.25, 2.6, CX, 0.13, CZ - 2.2);            // counter
    add(0.3, 2.6, 2.6, CX - 2.6, 1.3, CZ - 2.2);          // posts
    add(0.3, 2.6, 2.6, CX + 2.6, 1.3, CZ - 2.2);
    add(5.8, 0.18, 3.0, CX, 2.7, CZ - 2.2);               // canopy
    add(2.4, 1.3, 0.12, CX, 1.35, CZ - 0.8);               // mirror panel (replaced below by unique mat mesh)
    add(0.9, 0.45, 0.9, CX - 1.4, 0.23, CZ + 0.6, 0.3);    // stools
    add(0.9, 0.45, 0.9, CX + 1.4, 0.23, CZ + 0.6, -0.3);
    add(0.45, 1.1, 0.45, CX - 2.2, 0.55, CZ + 1.8);       // sign post
    add(0.45, 1.1, 0.45, CX + 2.2, 0.55, CZ + 1.8);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x31556b, roughness: 0.75 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const mirror = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.3, 0.14), this.mirrorMat);
    mirror.position.set(CX, 1.35, CZ - 0.8);
    mirror.castShadow = false;
    this.group.add(mirror);
  }

  private spawnPed() {
    this.removePed();
    this.pedFemale = !this.pedFemale;
    const m = new CharacterModel(this.pedFemale ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', this.pedFemale, () => 0.31 + Math.random() * 0.4));
    m.object.position.set(CX, 0, CZ + 1.2);
    m.object.rotation.y = Math.PI;
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
    this.ped = m;
    this.ring.set(CX, 0.06, CZ + 1.2, 2.2);
  }

  private removePed() {
    if (!this.ped) return;
    this.group.remove(this.ped.object);
    this.ped = null;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  start() { void this.talk(); }
  stop() { this.cancel(); }
  cancel() {
    if (this.state !== 'fleeing' && this.state !== 'talking') return;
    this.state = 'cooldown'; this.coolT = 20;
    this.restoreFace();
    this.runT = 0;
    this.spawnPed();
    this.setHud('');
  }
  busy(): boolean { return this.state === 'fleeing' || this.state === 'talking'; }

  private async talk() {
    if (this.state !== 'idle' || this.disposed) return;
    if (this.game.player.vehicle || this.game.dead) return;
    if (this.game.player.cash < COST) {
      this.game.hud.toast('NOT ENOUGH CASH', `${COST} dollars needed for a face swap`);
      return;
    }
    const dlg = (this.game as any).dialogue;
    this.state = 'talking';
    let pick: string | null = null;
    if (dlg && typeof dlg.play === 'function') {
      pick = await dlg.play([
        { who: 'Lookalike', text: 'You have the look, friend. I have the life. Want to trade faces for a while?' },
        { who: 'player', text: 'What does it cost, and what happens to the heat?', choice: [
          { label: `Swap faces - ${COST} dollars, heat moves to me`, value: 'swap' },
          { label: 'Not today', value: 'no' },
        ] },
        { who: 'Lookalike', text: 'One star rides with me. Keep your new face four minutes and it is yours. Get me caught, and it comes back doubled.' },
      ], { at: { x: CX, y: 1.4, z: CZ + 1.2 }, lookAt: { x: CX, y: 1.4, z: CZ + 6 } });
    }
    if (this.disposed || this.state !== 'talking') return;
    if (pick !== 'swap' && dlg) { this.state = 'idle'; return; }
    this.doSwap();
  }

  private doSwap() {
    if (this.game.player.cash < COST) { this.state = 'idle'; this.game.hud.toast('NOT ENOUGH CASH', `${COST} dollars needed`); return; }
    this.game.bus.emit('cash', { amount: -COST, reason: 'witness swap' });
    this.game.bus.emit('mission', { kind: 'start', id: 'witness-swap', text: 'Face swapped - lookalike on the run' });
    // Capture the old face, give the player the lookalike's new face, dress the ped as the old face.
    try { this.oldLook = cloneLook(this.game.player.character.look); } catch { this.oldLook = null; }
    this.newLook = randomLook('casual', this.pedFemale, () => 0.13 + Math.random() * 0.5);
    this.alias = ALIASES[(this.saved.swaps + (this.pedFemale ? 3 : 1)) % ALIASES.length];
    const nl = cloneLook(this.newLook);
    if (nl) { try { this.game.player.applyLook(nl); } catch { /* player model not ready */ } }
    if (this.ped && this.oldLook) {
      const ol = cloneLook(this.oldLook);
      if (ol) { try { this.ped.applyLook(ol); } catch { /* ped not ready */ } }
    }
    this.saved.swaps++;
    this.saved.alias = this.alias;
    this.saved.face = cloneLook(this.newLook);
    this.saved.oldLook = cloneLook(this.oldLook);
    this.save();
    try { this.game.wanted.addHeat(-100); } catch { /* wanted optional */ }
    // Lookalike bolts away from the player, out of the booth.
    const p = this.game.player.position;
    this.dir = Math.atan2(this.lx - p.x, this.lz - p.z) + (Math.random() - 0.5) * 1.2;
    if (!isFinite(this.dir)) this.dir = Math.PI;
    this.lx = CX; this.lz = CZ + 1.2;
    this.fleeSpeed = 4.4;
    this.runT = 0; this.acc = 0; this.closeT = 0; this.spotT = 0;
    this.state = 'fleeing';
    this.game.hud.toast('FACE SWAPPED', `You are ${this.alias} now - the heat rides with the lookalike`);
    (this.game as any).missions?.bark('wren', `New identity registered: ${this.alias}. The old face is on the run - keep it that way for four minutes.`);
    this.game.bus.emit('mission', { kind: 'objective', id: 'witness-swap', text: `Lookalike on the run - stay clean ${RUN_S / 60} minutes` });
  }

  private restoreFace() {
    if (!this.saved.oldLook && !this.oldLook) return;
    const rl = cloneLook(this.oldLook ?? this.saved.oldLook);
    if (rl) { try { this.game.player.applyLook(rl); } catch { /* ignore */ } }
    this.saved.keepFace = false;
    this.save();
  }

  private succeed() {
    this.state = 'cooldown'; this.coolT = 30;
    this.saved.kept++;
    this.saved.keepFace = true;
    this.saved.face = cloneLook(this.newLook);
    this.save();
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'witness swap kept' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'witness-swap', text: `New face kept - +${PAY.gig} dollars` });
    this.game.hud.toast('NEW FACE KEPT', `+${PAY.gig} dollars - you stay ${this.alias}`);
    (this.game as any).missions?.bark('wren', `${this.alias} holds. The swap is on the books - no going back clean.`);
    this.spawnPed();
    this.setHud('');
  }

  private failRun(kind: 'caught' | 'betrayed' | 'respotted', died = false) {
    if (this.state !== 'fleeing') return;
    const doubled = kind === 'caught' || kind === 'betrayed';
    this.state = 'cooldown'; this.coolT = 30;
    try { this.game.wanted.addHeat(doubled ? 200 : 100); } catch { /* wanted optional */ }
    this.game.bus.emit('mission', { kind: 'fail', id: 'witness-swap', text: kind === 'caught' ? 'Lookalike caught - heat doubled' : kind === 'betrayed' ? 'Lookalike talked - heat doubled' : 'Old face re-spotted - heat returns' });
    this.game.hud.toast(kind === 'caught' ? 'LOOKALIKE CAUGHT' : kind === 'betrayed' ? 'LOOKALIKE BETRAYED YOU' : 'RE-SPOTTED',
      died ? 'The old face is wanted again' : doubled ? 'Heat returns doubled on your old face' : 'Heat returns on your old face');
    (this.game as any).missions?.bark('wren', kind === 'betrayed' ? 'The lookalike talked. Your old face is wanted again - doubled.' : 'Heat is back on your old face.');
    this.restoreFace();
    this.spawnPed();
    this.setHud('');
  }

  private tick1Hz() {
    if (this.state !== 'fleeing') return;
    const p = this.game.player.position;
    const dx = p.x - this.lx, dz = p.z - this.lz;
    const d2 = dx * dx + dz * dz;
    if (d2 < 16) { this.closeT++; if (this.closeT >= 2) { this.failRun('caught'); return; } }
    else this.closeT = 0;
    if (d2 < 100) this.spotT += 1; else this.spotT = 0;
    if (this.spotT >= 5) { this.failRun('respotted'); return; }
    // Betrayal: the lookalike gets nervous the longer they run.
    if (this.runT > 60 && Math.random() < 0.008) { this.failRun('betrayed'); return; }
    // Re-spotted by patrols if the player loiters near the booth.
    if (this.runT > 120 && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64 && Math.random() < 0.05) { this.failRun('respotted'); return; }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = nearCam;
    this.mirrorMat.emissiveIntensity = 0.3 + Math.sin(this.game.time * 2.4) * 0.18;
    if (!nearCam) { this.setHud(''); return; }
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 9;

    if (this.state === 'cooldown') {
      this.coolT -= dt;
      if (this.coolT <= 0) this.state = 'idle';
      else this.setHud(`WITNESS SWAP - next face in ${Math.ceil(this.coolT)}s`);
    } else if (this.state === 'idle') {
      if (this.ped) {
        this.ped.locomote(0);
        this.ped.update(dt);
      }
      if (!this.game.player.vehicle && !this.game.dead && nearPlayer) {
        if (this.openHours()) {
          (this.game as any).interact?.offer({
            id: 'witness-swap', x: CX, y: 1, z: CZ + 1.2, r: 4, priority: 4,
            label: `Trade faces - ${COST} dollars, clears 1 star, finish pays ${PAY.gig} dollars`,
            act: () => void this.talk(),
          });
          this.setHud(`WITNESS SWAP - trade faces for ${COST} dollars - you are ${this.saved.alias || 'yourself'}`);
        } else {
          this.setHud(`WITNESS SWAP - open ${OPEN_H}:00-${CLOSE_H}:00 - bring ${COST} dollars`);
        }
      } else this.setHud('');
      this.game.frameBlips.push(this.blip);
    } else if (this.state === 'fleeing') {
      this.runT += dt;
      // Flee: keep heading, steer away from the anchor centre once far out.
      const ax = this.lx - CX, az = this.lz - CZ;
      if (ax * ax + az * az > 60 * 60) {
        const want = Math.atan2(-ax, -az) + Math.PI;
        const off = Math.atan2(Math.sin(want - this.dir), Math.cos(want - this.dir));
        this.dir += off * Math.min(1, dt * 1.2);
      }
      const slow = Math.max(0.85, this.fleeSpeed - this.runT * 0.002);
      this.lx += Math.sin(this.dir) * slow * dt;
      this.lz += Math.cos(this.dir) * slow * dt;
      if (this.ped) {
        this.ped.object.position.set(this.lx, 0, this.lz);
        this.ped.object.rotation.y = this.dir;
        this.ped.locomote(slow);
        this.ped.update(dt);
      }
      this.ring.set(this.lx, 0.06, this.lz, 2.2);
      this.acc += dt;
      if (this.acc >= 1) { this.acc = 0; this.tick1Hz(); if (this.state !== 'fleeing') return; }
      this.blip.x = this.lx; this.blip.z = this.lz;
      this.game.frameBlips.push(this.blip);
      const left = Math.max(0, RUN_S - this.runT);
      const mins = Math.floor(left / 60), secs = Math.floor(left % 60);
      this.setHud(`LOOKALIKE ON THE RUN - ${mins}:${String(secs).padStart(2, '0')} left - do not corner them - ${Math.round(Math.hypot(p.x - this.lx, p.z - this.lz))}m away`);
      if (this.runT >= RUN_S) this.succeed();
    } else {
      // talking: keep the ped visible, no offer spam
      if (this.ped) { this.ped.locomote(0); this.ped.update(dt); }
      this.setHud('');
    }
  }

  debug() {
    return {
      active: this.state !== 'idle',
      visible: this.group.visible && !!this.ped,
      state: this.state,
      alias: this.alias || this.saved.alias,
      swaps: this.saved.swaps,
      kept: this.saved.kept,
      runLeft: this.state === 'fleeing' ? Math.max(0, RUN_S - this.runT) : 0,
      ped: this.ped ? { x: Math.round(this.lx * 10) / 10, z: Math.round(this.lz * 10) / 10 } : null,
    };
  }

  dispose() {
    this.disposed = true;
    this.cancel();
    this.removePed();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry) m.geometry.dispose();
    });
    this.mirrorMat.dispose();
    this.ring.remove();
    this.beam.remove();
    this.hud?.remove();
    delete (this.game as any).witnessSwap;
  }
}
