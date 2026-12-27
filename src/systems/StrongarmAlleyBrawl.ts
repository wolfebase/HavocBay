import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const FX = -466, FZ = -101;
const NEAR = 260;
const BRAWL_SECS = 180;
const HITS_TO_CLEAR = 3;
const TAKEN_LIMIT = 3;
const PENALTY_SECS = 10;
const REACH = 3.4;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

interface Fighter {
  model: CharacterModel;
  homeX: number; homeZ: number;
  hp: number; cleared: boolean;
  cd: number; swing: number; hitDone: boolean; strafe: number;
}

export class StrongarmAlleyBrawl implements System {
  static anchor = { x: FX, z: FZ, r: 60 };
  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private rings: InstBatch | null = null;
  private fighters: Fighter[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: FX, z: FZ, color: '#ff3d6e', size: 10 };
  private disposed = false;
  private open = false;
  private active = false;
  private timeLeft = 0;
  private taken = 0;
  private takenTotal = 0;
  private strikeCd = 0;
  private awayT = 0;
  private cx = FX; private cz = FZ;
  private tmpM = new THREE.Matrix4();
  private tmpC = new THREE.Color();

  constructor(private game: Game) {
    (game as any).strongarmAlleyBrawl = this;
    this.group.name = 'strongarm-alley-brawl';
    this.game.gfx.scene.add(this.group);
    this.refreshCentre();
    this.buildAlley();
    this.buildCrew();
    this.rings = inst.batch('ring', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2) });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  /** Contested block from TurfWars when a war is live (its debug() reports the war block), else the fallback alley. */
  private refreshCentre() {
    let x = FX, z = FZ;
    try {
      const tw = this.game.feature<{ debug?: () => { war?: string | null } }>('TurfWars');
      const w = tw?.debug?.().war;
      if (typeof w === 'string') { const p = w.split(','); const px = Number(p[0]), pz = Number(p[1]); if (Number.isFinite(px) && Number.isFinite(pz)) { x = px; z = pz; } }
    } catch { /* fall back */ }
    this.cx = x; this.cz = z;
    this.blip.x = x; this.blip.z = z;
  }

  private buildAlley() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, ry = 0) => {
      if (ry) g.rotateY(ry);
      const t = tint(g, hex); t.translate(x, y, z); parts.push(t);
    };
    // dumpster, crates, barrels and a low fence box the crew defends.
    add(new THREE.BoxGeometry(3.2, 1.5, 1.5), this.cx - 7, 0.75, this.cz - 5, 0x2e6b4a);
    add(new THREE.BoxGeometry(3.4, 0.12, 1.7), this.cx - 7, 1.56, this.cz - 5, 0x1d4a33);
    add(new THREE.BoxGeometry(1.2, 1.2, 1.2), this.cx + 6, 0.6, this.cz - 4, 0x8a5a3a);
    add(new THREE.BoxGeometry(1.2, 1.2, 1.2), this.cx + 6.4, 1.8, this.cz - 4.2, 0x9c6a44, 0.4);
    add(new THREE.BoxGeometry(1.0, 1.0, 1.0), this.cx + 5, 0.5, this.cz - 5.5, 0x7a4e30);
    add(new THREE.CylinderGeometry(0.45, 0.45, 1.1, 10), this.cx - 5, 0.55, this.cz + 5, 0xb8572a);
    add(new THREE.CylinderGeometry(0.45, 0.45, 1.1, 10), this.cx - 3.8, 0.55, this.cz + 5.4, 0x3a6ea8);
    add(new THREE.CylinderGeometry(0.45, 0.45, 1.1, 10), this.cx - 4.4, 0.55, this.cz + 4, 0x565d66);
    add(new THREE.BoxGeometry(0.18, 2.6, 0.18), this.cx - 9, 1.3, this.cz, 0x39404d);
    add(new THREE.BoxGeometry(0.18, 2.6, 0.18), this.cx + 9, 1.3, this.cz, 0x39404d);
    add(new THREE.BoxGeometry(18.6, 0.14, 0.14), this.cx, 2.55, this.cz, 0xff3d6e);
    add(new THREE.BoxGeometry(2.4, 0.9, 0.15), this.cx, 3.3, this.cz, 0xff3d6e, 0.3);
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.15, emissive: 0xffffff, emissiveIntensity: 0.15 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private buildCrew() {
    const offs: Array<[number, number]> = [[-6, -3], [0, 4], [6, -2]];
    offs.forEach(([ox, oz], i) => {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('gang', false, () => 0.31 + i * 0.19));
      m.object.position.set(this.cx + ox, 0, this.cz + oz);
      m.object.rotation.y = Math.atan2(-ox, -oz);
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.fighters.push({ model: m, homeX: this.cx + ox, homeZ: this.cz + oz, hp: HITS_TO_CLEAR, cleared: false, cd: 1 + i * 0.5, swing: 0, hitDone: true, strafe: i % 2 ? -1 : 1 });
    });
  }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 3; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private play(f: Fighter, clip: 'idle' | 'punch' | 'hit' | 'die', once = false) {
    try { f.model.play(clip, 0.08, once); } catch { /* not ready */ }
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(this.cx, 1, this.cz) }); } catch { /* optional */ }
  }

  busy() { return this.active; }

  private startBrawl() {
    if (this.active || !this.open) return;
    // Melee has no scripted hit API for custom CharacterModels (it only punches
    // real pedestrians / scripted targets), so strikes are hold-to-work offers.
    this.game.feature('Melee');
    this.active = true; this.timeLeft = BRAWL_SECS; this.taken = 0; this.takenTotal = 0;
    this.strikeCd = 0; this.awayT = 0;
    for (const f of this.fighters) { f.hp = HITS_TO_CLEAR; f.cleared = false; f.cd = 1.2 + Math.random(); f.swing = 0; f.hitDone = true; f.model.object.position.set(f.homeX, 0, f.homeZ); this.play(f, 'idle'); }
    try { this.game.wanted?.addHeat(60); } catch { /* wanted optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'strongarm-alley-brawl', text: 'Clear the alley crew - 3 peds, 3 hits each' });
    this.game.hud.toast('STRONGARM ALLEY', `Clear 3 crew in ${BRAWL_SECS}s - each pays ${PAY.petty}, finish ${PAY.job} dollars, clean clear double`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
  }

  private strike(f: Fighter) {
    if (!this.active || f.cleared || this.strikeCd > 0) return;
    this.strikeCd = 0.7;
    this.game.player.notifyPunch();
    const p = this.game.player.position;
    if (Math.hypot(p.x - f.model.object.position.x, p.z - f.model.object.position.z) > REACH) return;
    f.hp--; f.swing = 0; f.cd = Math.max(f.cd, 0.9);
    this.play(f, 'hit', true);
    this.game.shake += 0.01;
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.5);
    if (f.hp <= 0) {
      f.cleared = true;
      this.play(f, 'die', true);
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'strongarm alley ped cleared' });
      this.game.hud.toast('CREW PED CLEARED', `+${PAY.petty} dollars - ${this.fighters.filter((q) => q.cleared).length}/3 cleared`);
      if (this.fighters.every((q) => q.cleared)) this.finish(true);
    }
  }

  private finish(won: boolean) {
    if (!this.active) return;
    this.active = false;
    const clean = won && this.takenTotal === 0;
    if (won) {
      const pay = clean ? PAY.job * 2 : PAY.job;
      this.game.bus.emit('cash', { amount: pay, reason: 'strongarm alley brawl complete' });
      this.game.hud.toast(clean ? 'ALLEY CLEARED - CLEAN!' : 'ALLEY CLEARED!', `+${pay} dollars${clean ? ' (clean double)' : ''}`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'strongarm-alley-brawl' });
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    } else {
      this.game.hud.toast('BRAWL LOST', this.timeLeft <= 0 ? 'Out of time - the crew keeps the alley' : 'You backed off - the crew keeps the alley');
      this.game.bus.emit('mission', { kind: 'fail', id: 'strongarm-alley-brawl' });
    }
    for (const f of this.fighters) {
      f.swing = 0; f.model.object.position.set(f.homeX, 0, f.homeZ);
      f.model.object.rotation.y = Math.atan2(this.cx - f.homeX, this.cz - f.homeZ);
      this.play(f, 'idle');
    }
  }

  private updateFighters(dt: number) {
    const p = this.game.player.position;
    for (const f of this.fighters) {
      if (f.cleared) continue;
      const o = f.model.object.position;
      const dx = p.x - o.x, dz = p.z - o.z;
      const d = Math.hypot(dx, dz) || 1;
      o.x += (dx / d) * (d > 2.0 ? 2.7 * dt : 0);
      o.z += (dz / d) * (d > 2.0 ? 2.7 * dt : 0);
      if (d < 1.3) { o.x -= (dx / d) * 1.4 * dt; o.z -= (dz / d) * 1.4 * dt; }
      if (Math.abs(d - 1.8) < 0.5) { o.x += (-dz / d) * f.strafe * 0.9 * dt; o.z += (dx / d) * f.strafe * 0.9 * dt; }
      f.model.object.rotation.y = Math.atan2(dx, dz);
      f.cd -= dt;
      if (f.swing > 0) {
        f.swing -= dt;
        if (!f.hitDone && f.swing < 0.2) {
          f.hitDone = true;
          if (d < 2.1 && !this.game.dead && !this.game.player.vehicle) {
            this.taken++; this.takenTotal++;
            this.game.hurtPlayer(5, 'beaten up');
            this.game.player.notifyHit();
            this.game.shake += 0.012;
            this.sound('/assets/audio/kenney-interface-sounds/click_002.ogg', 0.5);
            if (this.taken >= TAKEN_LIMIT) {
              this.taken = 0;
              this.timeLeft -= PENALTY_SECS;
              this.game.hud.toast('BEATEN UP', `3 hits taken - -${PENALTY_SECS} seconds`);
            }
          }
        }
        if (f.swing <= 0 && f.model.current !== 'idle') this.play(f, 'idle');
      } else if (f.cd <= 0 && d < 2.5) {
        f.cd = 1.6 + Math.random() * 0.9; f.swing = 0.45; f.hitDone = false;
        this.play(f, 'punch', true);
      } else if (d > 2.1) {
        try { if (f.model.current !== 'run') f.model.play('run', 0.1); } catch { /* not ready */ }
      } else {
        try { if (f.model.current !== 'idle') f.model.play('idle', 0.1); } catch { /* not ready */ }
      }
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - this.cx) * (cam.x - this.cx) + (cam.z - this.cz) * (cam.z - this.cz) < NEAR * NEAR;
    this.open = this.isOpen();
    this.group.visible = near && this.open;
    if (!near && !this.active) { this.setHud(''); return; }
    if (!this.open) {
      if (this.active) this.finish(false);
      this.setHud('Strongarm Alley - brawl runs 20:00-03:00');
      for (const f of this.fighters) f.model.object.visible = false;
      return;
    }
    for (const f of this.fighters) f.model.object.visible = true;
    const p = this.game.player;
    const onFoot = !p.vehicle && !this.game.dead;

    // Rings track each crew ped (red while fighting, amber when idle).
    if (this.rings) {
      this.rings.visible = this.open;
      for (let i = 0; i < this.fighters.length; i++) {
        const f = this.fighters[i];
        if (!f) continue;
        this.tmpM.makeTranslation(f.model.object.position.x, 0.06, f.model.object.position.z);
        this.rings.setMatrixAt(i, this.tmpM);
        this.rings.setColorAt(i, this.tmpC.setHex(f.cleared ? 0x3cdc5a : this.active ? 0xff3d6e : 0xffd23f));
      }
    }

    if (!this.active) {
      const pd2 = (p.position.x - this.cx) * (p.position.x - this.cx) + (p.position.z - this.cz) * (p.position.z - this.cz);
      if (onFoot && pd2 < 64) {
        (this.game as any).interact?.offer({
          id: 'strongarm-alley', x: this.cx, y: 1, z: this.cz, r: 8, priority: 4,
          label: `Clear the alley crew - 3 peds, finish pays ${PAY.job} dollars`,
          act: () => this.startBrawl(),
        });
        this.game.frameBlips.push(this.blip);
      }
      this.setHud(near ? `Strongarm Alley - 3 crew, 3 hits each, finish ${PAY.job} dollars (clean double)` : '');
      if (near && (cam.x - this.cx) ** 2 + (cam.z - this.cz) ** 2 < 140 * 140) {
        for (const f of this.fighters) { try { f.model.update(dt); } catch { /* not ready */ } if (f.model.current !== 'idle') this.play(f, 'idle'); }
      }
      return;
    }

    this.timeLeft -= dt; this.strikeCd -= dt;
    if (!onFoot) this.awayT += dt;
    else {
      const pd = Math.hypot(p.position.x - this.cx, p.position.z - this.cz);
      this.awayT = pd > 25 ? this.awayT + dt : 0;
    }
    if (this.timeLeft <= 0 || this.awayT > 4) { this.finish(false); return; }
    this.game.frameBlips.push(this.blip);
    this.updateFighters(dt);
    // Strike the nearest live ped in reach - hold 1 s to land a hit.
    let best: Fighter | null = null; let bd = REACH;
    for (const f of this.fighters) {
      if (f.cleared) continue;
      const d = Math.hypot(p.position.x - f.model.object.position.x, p.position.z - f.model.object.position.z);
      if (d < bd) { bd = d; best = f; }
    }
    if (best && onFoot && this.strikeCd <= 0) {
      (this.game as any).interact?.offer({
        id: 'strongarm-strike', x: best.model.object.position.x, y: 1, z: best.model.object.position.z, r: REACH, priority: 5,
        label: `Strike crew - hold, hit ${HITS_TO_CLEAR - best.hp + 1}/${HITS_TO_CLEAR}`, hold: 1, act: () => this.strike(best!),
      });
    }
    const alive = this.fighters.filter((f) => !f.cleared);
    this.setHud(`ALLEY BRAWL  ${Math.ceil(this.timeLeft)}s  Crew left ${alive.length}  Hits taken ${this.taken}/${TAKEN_LIMIT}${alive.length ? `  Target: ${HITS_TO_CLEAR - alive[0].hp + 1}/${HITS_TO_CLEAR} hits` : ''}`);
    if ((cam.x - this.cx) ** 2 + (cam.z - this.cz) ** 2 < 140 * 140) {
      for (const f of this.fighters) { try { f.model.update(dt); } catch { /* not ready */ } }
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.open,
      cx: this.cx, cz: this.cz, timeLeft: Math.ceil(this.timeLeft),
      cleared: this.fighters.filter((f) => f.cleared).length, taken: this.taken, takenTotal: this.takenTotal,
      peds: this.fighters.length,
    };
  }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.rings?.dispose(); this.rings = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.fighters.length = 0;
    delete (this.game as any).strongarmAlleyBrawl;
  }
}
