import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CX = 205, CZ = -624;
const SKY = { x: CX, z: CZ + 8 };
const NEAR = 260;
const OPEN_H = 19, CLOSE_H = 24;
const HEIST_TIME = 180;
const GUARD_SPOT = 4;

interface Artwork { x: number; z: number; yaw: number; color: number; name: string; mesh: THREE.Group; taken: boolean; }

export class MuseumAlarmRacer implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private disposed = false;
  private state: 'idle' | 'active' = 'idle';
  private artworks: Artwork[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private targetRing!: InstHandle;
  private skyRing!: InstHandle;
  private skyMat!: THREE.MeshBasicMaterial;
  private guard: CharacterModel | null = null;
  private guardWp = 0;
  private guardCd = 0;
  private taken = 0;
  private alarmOn = false;
  private timeLeft = HEIST_TIME;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private best = 0;
  private getaway: Getaway;

  private static WAYPOINTS: readonly (readonly [number, number])[] = [
    [CX - 18, CZ - 12], [CX + 18, CZ - 12], [CX + 18, CZ + 12], [CX - 18, CZ + 12],
  ];

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[175, -546, 'the coal hatch'], [93, -546, 'the laundry door'], [136, -503, 'the ice cellar']], 120, 'museum pieces');
    (game as any).museumAlarmRacer = this;
    this.group.name = 'museum-alarm-racer';
    this.game.gfx.scene.add(this.group);
    this.load();
    this.buildHall();
    this.buildArtworks();
    this.buildGuard();
    this.targetRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xffd23f, owner: this.group, visible: false });
    this.skyRing = inst.add('ring', { x: SKY.x, y: 0.06, z: SKY.z, scale: 3, color: 0x3cdc5a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.fail('Busted - the alarm brought the cavalry'); });
  }

  private load() {
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-museum-alarm') ?? '{}').best) || 0; } catch { this.best = 0; }
  }
  private save() {
    try { localStorage.setItem('havocbay-museum-alarm', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (yaw) g.rotateY(yaw);
    g.translate(x, y, z);
    parts.push(g.toNonIndexed());
  }

  private buildHall() {
    const parts: THREE.BufferGeometry[] = [];
    // floor slab, perimeter walls, roof slab and skylight frame (one merged mesh)
    this.box(parts, 48, 0.3, 36, CX, -0.15, CZ);
    this.box(parts, 48, 5, 1.2, CX, 2.5, CZ - 18.6);
    this.box(parts, 48, 5, 1.2, CX, 2.5, CZ + 18.6);
    this.box(parts, 1.2, 5, 36, CX - 24.6, 2.5, CZ);
    this.box(parts, 1.2, 5, 36, CX + 24.6, 2.5, CZ);
    this.box(parts, 48, 0.4, 36, CX, 5.2, CZ);
    // skylight opening frame north side, above the escape point
    this.box(parts, 7, 0.6, 1.2, SKY.x, 5.4, SKY.z - 2.2);
    this.box(parts, 7, 0.6, 1.2, SKY.x, 5.4, SKY.z + 2.2);
    this.box(parts, 1.2, 0.6, 5.6, SKY.x - 3.4, 5.4, SKY.z);
    this.box(parts, 1.2, 0.6, 5.6, SKY.x + 3.4, 5.4, SKY.z);
    // entrance canopy + columns near the start point
    this.box(parts, 8, 0.5, 4, CX, 3.4, CZ + 19.5);
    this.box(parts, 0.7, 3.4, 0.7, CX - 3.4, 1.7, CZ + 19.5);
    this.box(parts, 0.7, 3.4, 0.7, CX + 3.4, 1.7, CZ + 19.5);
    // alarm kit on free ground south of the hall (205, -600): 13 m clear of
    // the south wall, 2 m+ walkway between it and the entrance canopy,
    // off every street lane (nearest road line 26 m away)
    this.box(parts, 1.2, 1.8, 0.6, CX, 0.9, CZ + 24);
    this.box(parts, 0.9, 0.5, 0.4, CX, 2.05, CZ + 24);
    this.box(parts, 0.25, 2.4, 0.25, CX + 1.1, 1.2, CZ + 24);
    // pedestals under the artworks
    const defs: readonly (readonly [number, number])[] = [[-16, -12], [-5, 8], [10, -6], [16, 12]];
    for (const [dx, dz] of defs) this.box(parts, 2.2, 1.1, 0.8, CX + dx, 0.55, CZ + dz);
    const merged = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const hall = new THREE.Mesh(merged, mats.std({ color: 0x9aa0a8, roughness: 0.85 }));
    hall.receiveShadow = true;
    hall.matrixAutoUpdate = false; hall.updateMatrix();
    this.group.add(hall);
    // skylight glass pane (unique material: pulses while the alarm runs)
    this.skyMat = mats.uniqueBasic({ color: 0x9fd8ff, transparent: true, opacity: 0.55 });
    this.myMats.push(this.skyMat);
    const paneGeo = new THREE.PlaneGeometry(5.6, 3.2);
    paneGeo.rotateX(-Math.PI / 2);
    this.myGeos.push(paneGeo);
    const pane = new THREE.Mesh(paneGeo, this.skyMat);
    pane.position.set(SKY.x, 5.25, SKY.z);
    this.group.add(pane);
  }

  private buildArtworks() {
    const defs: Array<{ dx: number; dz: number; yaw: number; color: number; name: string }> = [
      { dx: -16, dz: -12, yaw: Math.PI, color: 0xd84a3a, name: 'Crimson Tide' },
      { dx: -5, dz: 8, yaw: Math.PI, color: 0x2a8fd8, name: 'Blue Hour' },
      { dx: 10, dz: -6, yaw: Math.PI, color: 0xe8b93a, name: 'Gold Field' },
      { dx: 16, dz: 12, yaw: Math.PI, color: 0x3ac97a, name: 'Verdant' },
    ];
    for (const d of defs) {
      const g = new THREE.Group();
      const frameGeo = new THREE.BoxGeometry(2.4, 1.8, 0.14);
      this.myGeos.push(frameGeo);
      const frame = new THREE.Mesh(frameGeo, mats.std({ color: 0x6b4a1f, roughness: 0.5, metalness: 0.4 }));
      frame.position.y = 1.9;
      g.add(frame);
      const artMat = mats.uniqueBasic({ color: d.color });
      this.myMats.push(artMat);
      const canvasGeo = new THREE.PlaneGeometry(2.0, 1.5);
      this.myGeos.push(canvasGeo);
      const canvas = new THREE.Mesh(canvasGeo, artMat);
      canvas.position.set(0, 1.9, 0.09);
      g.add(canvas);
      const spotGeo = new THREE.BoxGeometry(0.18, 0.18, 0.18);
      this.myGeos.push(spotGeo);
      const spot = new THREE.Mesh(spotGeo, mats.basic({ color: 0xfff2b0 }));
      spot.position.set(0, 2.95, 0.1);
      g.add(spot);
      g.position.set(CX + d.dx, 0, CZ + d.dz);
      g.rotation.y = d.yaw;
      this.group.add(g);
      this.artworks.push({ x: CX + d.dx, z: CZ + d.dz, yaw: d.yaw, color: d.color, name: d.name, mesh: g, taken: false });
    }
  }

  private buildGuard() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('police', false, () => 0.37));
    const wp = MuseumAlarmRacer.WAYPOINTS[0];
    m.object.position.set(wp[0], 0, wp[1]);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.guard = m;
  }

  private start() {
    if (this.state === 'active' || !this.open()) return;
    this.state = 'active';
    this.taken = 0;
    this.alarmOn = false;
    this.timeLeft = HEIST_TIME;
    this.guardCd = 0;
    for (const a of this.artworks) { a.taken = false; a.mesh.visible = true; }
    this.skyRing.setVisible(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'museum-alarm-racer', text: 'Steal 4 artworks, then reach the skylight, then get away' });
    this.game.hud.toast('MUSEUM HEIST', 'Take 4 artworks, then get away - alarm arms on the first take');
  }

  private take(a: Artwork) {
    if (a.taken || this.state !== 'active') return;
    a.taken = true;
    a.mesh.visible = false;
    this.taken++;
    if (!this.alarmOn) {
      this.alarmOn = true;
      this.timeLeft = HEIST_TIME;
      this.game.hud.toast('ALARM ARMED', '3 minutes to the skylight');
    }
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'museum artwork' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    if (this.taken >= this.artworks.length) {
      this.game.hud.toast('ALL 4 TAKEN', 'Reach the skylight now');
    } else {
      this.game.hud.toast(a.name, `Taken ${this.taken} of 4 - +${PAY.petty} dollars`);
    }
  }

  private escape() {
    this.getaway.stop();
    this.state = 'idle';
    this.alarmOn = false;
    this.skyRing.setVisible(false);
    this.targetRing.setVisible(false);
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'museum skylight escape' });
    this.game.wanted.addHeat(100);
    this.game.bus.emit('mission', { kind: 'pass', id: 'museum-alarm-racer' });
    this.game.hud.toast('SKYLIGHT ESCAPE', `+${PAY.big} dollars - heat rising`);
    if (this.taken > this.best) { this.best = this.taken; this.save(); }
  }

  private fail(why: string) {
    this.getaway.stop();
    this.state = 'idle';
    this.alarmOn = false;
    this.skyRing.setVisible(false);
    this.targetRing.setVisible(false);
    for (const a of this.artworks) { a.taken = false; a.mesh.visible = true; }
    this.game.bus.emit('mission', { kind: 'fail', id: 'museum-alarm-racer' });
    this.game.hud.toast('HEIST FAILED', why);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private updateGuard(dt: number) {
    const g = this.guard;
    if (!g) return;
    const wp = MuseumAlarmRacer.WAYPOINTS[this.guardWp];
    const dx = wp[0] - g.object.position.x, dz = wp[1] - g.object.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) {
      this.guardWp = (this.guardWp + 1) % MuseumAlarmRacer.WAYPOINTS.length;
      g.play('idle', 0.2);
      return;
    }
    const speed = this.state === 'active' ? 2.8 : 1.6;
    g.object.position.x += (dx / dist) * speed * dt;
    g.object.position.z += (dz / dist) * speed * dt;
    g.object.rotation.y = Math.atan2(dx, dz);
    g.play('walk', 0.15);
    g.update(dt);
    if (this.state !== 'active' || this.guardCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - g.object.position.x, p.z - g.object.position.z) < GUARD_SPOT) {
      this.guardCd = 6;
      if (this.alarmOn) {
        this.timeLeft = Math.min(HEIST_TIME + 30, this.timeLeft + 10);
        this.game.hud.toast('GUARD SPOTTED YOU', 'Alarm +10 seconds');
      } else {
        this.game.hud.toast('GUARD CLOSE', 'Keep clear until the alarm runs');
      }
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    const open = this.open();
    this.group.visible = near && open;
    if (!near) { this.setHud(''); return; }
    if (!open) {
      this.setHud('MUSEUM HEIST - open 19:00 to 24:00');
      if (this.state === 'active') this.fail('The museum closed');
      this.targetRing.setVisible(false);
      this.skyRing.setVisible(false);
      return;
    }
    if (this.guardCd > 0) this.guardCd -= dt;
    this.updateGuard(dt);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (this.state === 'idle') {
      this.setHud(this.best > 0 ? `MUSEUM HEIST - ${this.best} of 4 best take` : 'MUSEUM HEIST - 19:00 to 24:00');
      if (onFoot && interact && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        interact.offer({ id: 'museum-alarm-racer-start', x: CX, y: 1, z: CZ, r: 4, priority: 5, hold: 1, label: 'Start museum heist', act: () => this.start() });
      }
      return;
    }
    // active
    const allTaken = this.taken >= this.artworks.length;
    if (allTaken) {
      this.blip.x = SKY.x; this.blip.z = SKY.z; this.blip.color = '#3cdc5a';
      this.game.frameBlips.push(this.blip);
      this.skyRing.set(SKY.x, 0.06, SKY.z, 3 + Math.sin(this.game.time * 4) * 0.35);
      this.skyRing.setVisible(true);
      this.targetRing.setVisible(false);
      const left = Math.max(0, Math.ceil(this.timeLeft));
      this.setHud(this.alarmOn ? `SKYLIGHT! ${left}s left - all 4 taken` : 'Reach the skylight');
      if (onFoot && (p.x - SKY.x) ** 2 + (p.z - SKY.z) ** 2 < 9) {
        if (!this.getaway.on) {
          this.skyRing.setVisible(false);
          this.targetRing.setVisible(false);
          this.setHud('');
          this.getaway.start(() => this.escape(), () => this.fail('The getaway failed'));
        }
        return;
      }
    } else {
      const next = this.artworks.find((a) => !a.taken);
      if (next) {
        this.blip.x = next.x; this.blip.z = next.z; this.blip.color = '#ffd23f';
        this.game.frameBlips.push(this.blip);
        this.targetRing.set(next.x, 0.06, next.z, 2 + Math.sin(this.game.time * 4) * 0.3);
        this.targetRing.setVisible(true);
        this.skyRing.setVisible(false);
        if (onFoot && interact && (p.x - next.x) ** 2 + (p.z - next.z) ** 2 < 16) {
          interact.offer({ id: `museum-alarm-racer-${next.name}`, x: next.x, y: 1, z: next.z, r: 3, priority: 6, hold: 1, label: `Take ${next.name} - ${PAY.petty} dollars`, act: () => this.take(next) });
        }
      }
      this.setHud(this.alarmOn ? `ARTWORK ${this.taken}/4 - alarm ${Math.max(0, Math.ceil(this.timeLeft))}s` : `ARTWORK ${this.taken}/4 - alarm arms on first take`);
    }
    if (this.skyMat) this.skyMat.opacity = this.alarmOn ? 0.35 + 0.25 * Math.sin(this.game.time * 6) : 0.55;
    if (this.alarmOn) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) this.fail('The alarm ran out - guards sealed the hall');
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible,
      taken: this.taken,
      alarmOn: this.alarmOn,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      artworks: this.artworks.length,
      hasGuard: !!this.guard,
    };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.targetRing?.remove();
    this.skyRing?.remove();
    this.hud?.remove();
    delete (this.game as any).museumAlarmRacer;
  }
}
