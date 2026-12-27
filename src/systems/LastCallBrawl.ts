/**
 * S1050 - Last Call Brawl: bottles, boots and a very loud last call.
 * The fight club room lives at (-123, 287) (src/world/RoomFightClub.ts), so
 * this is the merged bar kit at (-41, 95.5), on the pavement south of the z=82 street, open 20:00-02:00. Hold to start a
 * 3-minute brawl: knock out 4 rivals at the bar stools in order (hold 1.5 s
 * each, PAY.petty each, +25% and +25 heat while wanted), finish for PAY.job.
 * A bouncer advances one stool per minute; caught within 3 m costs 10 s.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { canvasTex } from '../world/Materials';

const CX = -41, CZ = 95.5;
const NEAR = 300;
const STOOLS = [
  { x: CX - 6, z: CZ + 1.2 }, { x: CX - 2, z: CZ + 1.2 },
  { x: CX + 2, z: CZ + 1.2 }, { x: CX + 6, z: CZ + 1.2 },
];
const RIVAL_NAMES = ['Bruno', 'Deke', 'Marisol', 'Tank'];
const BRAWL_LEN = 180;
const HOLD = 1.5;

export class LastCallBrawl implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring!: InstHandle;
  private beam!: InstHandle;
  private bottles: InstHandle[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ff5030', size: 9 };
  private signMat: THREE.MeshStandardMaterial | null = null;
  private signTex: THREE.CanvasTexture | null = null;
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private catchCd = 0;
  private rivals: CharacterModel[] = [];
  private fallen = new Array<boolean>(4).fill(false);
  private bouncer: CharacterModel | null = null;
  private bx = CX - 11; private bz = CZ + 6;
  private onDied = () => { if (!this.disposed && this.active) this.fail('You hit the deck'); };

  constructor(private game: Game) {
    (game as any).lastCallBrawl = this;
    this.group.name = 'last-call-brawl';
    this.game.gfx.scene.add(this.group);
    this.buildBar();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff5030, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.6, sy: 26, sz: 1.6, color: 0xff5030, owner: this.group });
    for (let i = 0; i < 4; i++) {
      this.bottles.push(inst.add('pole', {
        x: CX - 4.5 + i * 1.1, y: 1.06, z: CZ - 1.6, sx: 0.09, sy: 0.34, sz: 0.09,
        color: [0x3a8a3a, 0xc82838, 0xd8a838, 0x2a6ad8][i], owner: this.group,
      }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb0a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', this.onDied);
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 2; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private snd(path: string, vol = 0.5) {
    (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 1.5, CZ) });
  }

  private addBox(parts: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number, color: number) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    const c = new THREE.Color(color);
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    g.translate(x, y, z);
    parts.push(g);
  }

  private buildBar() {
    const parts: THREE.BufferGeometry[] = [];
    // floor pad, back wall and bar counter
    this.addBox(parts, CX, 0.02, CZ - 1, 16, 0.04, 7, 0x4a3428);
    this.addBox(parts, CX, 1.8, CZ - 3.6, 16, 3.6, 0.2, 0x6a4a3a);
    this.addBox(parts, CX, 0.55, CZ - 1.5, 13, 1.1, 1.1, 0x7a4a28);
    this.addBox(parts, CX, 1.12, CZ - 1.5, 13.4, 0.08, 1.3, 0xd8a838);
    // shelves + bottles row on the back wall
    this.addBox(parts, CX, 2.1, CZ - 3.4, 10, 0.08, 0.4, 0x4a2c18);
    this.addBox(parts, CX, 2.7, CZ - 3.4, 10, 0.08, 0.4, 0x4a2c18);
    for (let i = 0; i < 8; i++) this.addBox(parts, CX - 4.2 + i * 1.2, 2.35, CZ - 3.4, 0.18, 0.42, 0.18, [0x3a8a3a, 0xc82838, 0xd8a838, 0x8a4ad8][i % 4]);
    // 4 stools (seat, post, base)
    for (const s of STOOLS) {
      this.addBox(parts, s.x, 0.62, s.z, 0.55, 0.09, 0.55, 0xc82838);
      this.addBox(parts, s.x, 0.31, s.z, 0.09, 0.55, 0.09, 0x8a8f96);
      this.addBox(parts, s.x, 0.05, s.z, 0.55, 0.1, 0.55, 0x4a4a4a);
    }
    // two side tables + neon rail
    for (const dx of [-8.6, 8.6]) {
      this.addBox(parts, CX + dx, 0.78, CZ + 1, 1.6, 0.06, 1.0, 0x7a4a28);
      this.addBox(parts, CX + dx, 0.39, CZ + 1, 0.09, 0.76, 0.09, 0x4a2c18);
      this.addBox(parts, CX + dx, 0.39, CZ + 1.45, 0.09, 0.76, 0.09, 0x4a2c18);
    }
    this.addBox(parts, CX, 3.25, CZ - 3.45, 12, 0.12, 0.12, 0xff3040);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // glowing LAST CALL sign
    this.signTex = canvasTex(720, 96, (g) => {
      g.fillStyle = '#1a0608'; g.fillRect(0, 0, 720, 96);
      g.font = 'bold 52px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff3040'; g.shadowBlur = 20; g.fillStyle = '#ffd8d0';
      g.fillText('LAST CALL', 360, 50);
    });
    this.signMat = mats.unique({ map: this.signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    this.signMat.emissiveMap = this.signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9, 1.2), this.signMat);
    sign.position.set(CX, 2.85, CZ - 3.45); sign.name = 'last-call-sign';
    this.group.add(sign);
  }

  private spawnPeople() {
    this.clearPeople();
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('gang', i % 2 === 1, () => 0.25 + i * 0.13));
      m.object.position.set(STOOLS[i].x, 0.68, STOOLS[i].z);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('sit', 0)).catch(() => {});
      this.group.add(m.object);
      this.rivals.push(m);
    }
    this.bouncer = new CharacterModel(MODELS.man);
    this.bouncer.applyLook(randomLook('gang', false, () => 0.55));
    this.bouncer.object.position.set(this.bx, 0, this.bz);
    this.bouncer.object.rotation.y = Math.PI;
    this.bouncer.whenReady.then(() => this.bouncer?.play('idle', 0)).catch(() => {});
    this.group.add(this.bouncer.object);
  }
  private clearPeople() {
    for (const r of this.rivals) this.group.remove(r.object);
    this.rivals.length = 0; this.fallen.fill(false);
    if (this.bouncer) { this.group.remove(this.bouncer.object); this.bouncer = null; }
    this.bx = CX - 11; this.bz = CZ + 6;
  }

  private start() {
    if (this.active || !this.open()) return;
    this.active = true; this.idx = 0; this.timeLeft = BRAWL_LEN; this.elapsed = 0; this.catchCd = 0;
    this.spawnPeople();
    this.game.bus.emit('mission', { kind: 'start', id: 'last-call-brawl', text: 'Knock out 4 rivals at the bar before last call' });
    this.snd('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    this.game.hud.toast('LAST CALL!', `4 rivals, ${BRAWL_LEN} seconds - work the stools in order`);
  }

  private knockOut() {
    if (!this.active || this.idx >= 4) return;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'last call brawl - rival down' });
    if (wanted) this.game.wanted.addHeat(25);
    const rival = this.rivals[this.idx];
    if (rival) {
      this.fallen[this.idx] = true;
      rival.play('die', 0.1, true);
      rival.object.position.y = 0.1;
      rival.object.rotation.z = 1.4;
    }
    this.game.shake += 0.06;
    this.snd('/assets/audio/kenney-impact-sounds/impactPunch_heavy_000.ogg', 0.7);
    this.idx++;
    if (this.idx >= 4) { this.finish(); return; }
    this.game.hud.toast('RIVAL DOWN', `${RIVAL_NAMES[this.idx - 1]} - +${pay} dollars${wanted ? ' (wanted, +heat)' : ''} - next stool`);
  }

  private finish() {
    this.active = false;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'last call brawl - bar cleared' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'last-call-brawl' });
    this.snd('/assets/audio/kenney-impact-sounds/impactBell_heavy_000.ogg', 0.7);
    this.game.hud.toast('BAR CLEARED!', `+${PAY.job} dollars - the bouncer lost, you won`);
    this.clearPeople();
    this.setHud('');
  }

  private fail(reason: string) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'last-call-brawl' });
    this.game.hud.toast('LAST CALL OVER', reason);
    this.clearPeople();
    this.setHud('');
  }

  private updateBouncer(dt: number) {
    if (!this.bouncer) return;
    const ti = Math.min(3, Math.floor(this.elapsed / 60));
    const tx = STOOLS[ti].x, tz = STOOLS[ti].z + 2.6;
    const dx = tx - this.bx, dz = tz - this.bz, d = Math.hypot(dx, dz);
    if (d > 0.4) {
      const sp = 2.3;
      this.bx += (dx / d) * sp * dt; this.bz += (dz / d) * sp * dt;
      this.bouncer.object.position.set(this.bx, 0, this.bz);
      this.bouncer.object.rotation.y = Math.atan2(dx, dz);
      this.bouncer.play('walk', 0.15);
    } else this.bouncer.play('idle', 0.2);
    this.bouncer.update(dt);
    const p = this.game.player.position;
    this.catchCd = Math.max(0, this.catchCd - dt);
    if (this.catchCd <= 0 && Math.hypot(p.x - this.bx, p.z - this.bz) < 3) {
      this.catchCd = 4;
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.game.shake += 0.1;
      this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.6);
      this.game.hud.toast('BOUNCER CAUGHT YOU', '-10 seconds - keep clear of the big one');
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !far;
    if (far) { this.setHud(''); return; }
    const p = this.game.player.position;
    const open = this.open();
    const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    for (const b of this.bottles) b.setVisible(open && near);

    if (!this.active) {
      this.ring.setVisible(open && near); this.beam.setVisible(false);
      if (open) {
        this.ring.set(CX, 0.06, CZ, 3 + Math.sin(this.game.time * 3) * 0.15);
        if (near && !this.game.player.vehicle && !this.game.dead) {
          (this.game as any).interact?.offer({
            id: 'last-call-start', x: CX, y: 1, z: CZ, r: 6, priority: 4, hold: 1,
            label: `Start the Last Call Brawl - 4 rivals, ${PAY.job} dollars`,
            act: () => this.start(),
          });
        }
        this.setHud(near ? 'Last Call Brawl - 20:00-02:00' : '');
      } else {
        this.setHud(near ? 'Last Call Brawl closed - 20:00-02:00' : '');
      }
      if (near) this.game.frameBlips.push(this.blip);
      return;
    }

    this.timeLeft -= dt; this.elapsed += dt;
    if (this.timeLeft <= 0) { this.fail('Last call - the bar turned you out'); return; }
    for (const r of this.rivals) r.update(dt);
    this.updateBouncer(dt);
    const s = STOOLS[this.idx];
    this.blip.x = s.x; this.blip.z = s.z;
    this.game.frameBlips.push(this.blip);
    const pulse = 2.2 + Math.sin(this.game.time * 5) * 0.2;
    this.ring.set(s.x, 0.06, s.z, pulse); this.ring.setColor(0xff5030); this.ring.setVisible(true);
    this.beam.setTRS(s.x, 0, s.z, 1.6, 26, 1.6); this.beam.setColor(0xff5030); this.beam.setVisible(true);
    if (!this.game.player.vehicle && !this.game.dead && (p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 16) {
      (this.game as any).interact?.offer({
        id: 'last-call-ko', x: s.x, y: 1, z: s.z, r: 4, priority: 5, hold: HOLD,
        label: `Knock out ${RIVAL_NAMES[this.idx]} - ${PAY.petty} dollars${this.game.wanted.level > 0 ? ' (+25% wanted)' : ''}`,
        act: () => this.knockOut(),
      });
    }
    const ti = Math.min(3, Math.floor(this.elapsed / 60));
    this.setHud(`LAST CALL ${this.idx}/4 - stool ${this.idx + 1} of 4 - ${Math.ceil(this.timeLeft)}s - bouncer at stool ${ti + 1}`);
  }

  busy() { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, knocked: this.idx,
      timeLeft: Math.ceil(this.timeLeft), open: this.open(),
      bouncer: !!this.bouncer, rivals: this.rivals.length,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  dispose() {
    this.disposed = true;
    this.clearPeople();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat?.dispose(); this.signMat = null;
    this.signTex?.dispose(); this.signTex = null;
    this.ring.remove(); this.beam.remove();
    for (const b of this.bottles) b.remove();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).lastCallBrawl;
  }
}
