/**
 * S1061 - Escape Room Heist: lock in, loot out.
 * The escape room in src/world/RoomEscape.ts lives at (123, 287), not at this
 * anchor, so this heist uses merged lock panels at (-41, -263) instead
 * (game.escape is only consulted with ?. for debug). Open 10:00-22:00.
 * On-foot hold-to-crack 4 lock panels in order (1.5 s each, PAY.petty each,
 * +25% while wanted) in 4 minutes for PAY.big and the exit door.
 * The lock tightens every 30 s (a crack mid-tighten costs 10 s) and a
 * warden checks one panel a minute - caught within 3 m costs 10 s.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CX = -41, CZ = -263; // on the bank between street z -246 and the storm drain
const OPEN = 10, CLOSE = 22;
const TIME_LIMIT = 240, HOLD_S = 1.5, CATCH_R = 3, CATCH_COST = 10;
const TIGHTEN_EVERY = 30, TIGHTEN_LEN = 6, WARDEN_EVERY = 60, WARDEN_STAY = 8;
const PANELS = [
  { name: 'BRASS VAULT', x: -64, z: -268, color: 0xffd23f },
  { name: 'TIDE SAFE', x: -18, z: -262, color: 0xff3355 },
  { name: 'LAMP LOCKER', x: -62, z: -261, color: 0x2b9fd8 },
  { name: 'EXIT DOOR', x: -20, z: -268.5, color: 0x2fa84f },
];
const EXIT = { x: -26, z: -268.5 };

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}
function cyl(parts: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, h: number, hex: number, seg = 12) {
  const g = new THREE.CylinderGeometry(r, r, h, seg);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

export class EscapeRoomHeist implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private homeRing!: InstHandle;
  private panelRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private panels: THREE.Mesh[] = [];
  private panelMats: THREE.MeshStandardMaterial[] = [];
  private panelGeo = new THREE.BoxGeometry(1.5, 1.7, 0.25);
  private doorMat = mats.unique({ color: 0x5a3a1a, roughness: 0.6, metalness: 0.4, emissive: 0x220000, emissiveIntensity: 0.4 });
  private beaconMat = mats.unique({ color: 0x550000, emissive: 0xff2020, emissiveIntensity: 0.15 });
  private warden: CharacterModel | null = null;
  private wx = CX; private wz = CZ + 3; private wYaw = 0;
  private wardenTarget = 0; private wardenTimer = 0; private wardenState: 'walk' | 'check' = 'walk';
  private wardenStay = 0;
  private active = false;
  private idx = 0;
  private left = 0;
  private tightenT = 0; private tightenOn = false; private tightenCd = TIGHTEN_EVERY;
  private catchCd = 0;
  private cooldown = 0;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private getaway: Getaway;
  private lastHud = '';
  private wins = 0;
  private escapeRoom: { debug?: () => unknown } | null = null;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[71, -274, 'the laundry door'], [11, -192, 'the corner kiosk']], 100, 'loot');
    (game as any).escapeRoomHeist = this;
    this.escapeRoom = (game as any).escape ?? null;
    this.group.name = 'escape-room-heist';
    this.buildKit();
    this.buildPanels();
    this.homeRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xffd23f, owner: this.group });
    this.panelRing = inst.add('ring', { x: PANELS[0].x, y: 0.06, z: PANELS[0].z, scale: 3, color: 0xffd23f, owner: this.group });
    this.panelRing.setVisible(false);
    this.game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private hoursOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, CX, 0.1, CZ - 2.5, 54, 0.2, 11, 0x3a4450);
    box(parts, CX, 0.22, CZ - 2.5, 54, 0.05, 11, 0x4a5a6a);
    // entry hut at the anchor, exit door frame at the far end
    box(parts, CX, 1.5, CZ, 9, 3, 4.6, 0xf2e8d5);
    box(parts, CX, 3.15, CZ, 10, 0.25, 5.4, 0x8a4b2a);
    box(parts, CX, 2.3, CZ + 2.4, 3.6, 1.1, 0.2, 0x1e6a72);
    box(parts, CX - 3.4, 0.5, CZ + 2.4, 1.2, 1.0, 1.2, 0x8a5a2b);
    box(parts, CX + 3.4, 0.5, CZ + 2.4, 1.2, 1.0, 1.2, 0x8a5a2b);
    cyl(parts, CX - 4, 0.5, CZ + 2.4, 0.3, 1.0, 0x333333, 8);
    cyl(parts, CX + 4, 0.5, CZ + 2.4, 0.3, 1.0, 0x333333, 8);
    box(parts, EXIT.x, 1.5, EXIT.z, 4.4, 3, 0.4, 0x24303e);
    box(parts, EXIT.x - 1.5, 1.5, EXIT.z, 0.5, 3, 0.5, 0x8a5a2b);
    box(parts, EXIT.x + 1.5, 1.5, EXIT.z, 0.5, 3, 0.5, 0x8a5a2b);
    box(parts, EXIT.x, 3.1, EXIT.z, 4.4, 0.4, 0.5, 0x8a5a2b);
    // frame + beacon post for each panel, crates and barriers between them
    for (const p of PANELS) {
      box(parts, p.x, 0.9, p.z, 2.0, 1.8, 0.3, 0x24303e);
      box(parts, p.x, 2.15, p.z, 1.7, 0.25, 0.35, p.color);
      cyl(parts, p.x - 1.1, 0.6, p.z, 0.14, 1.2, 0x5e4426, 8);
      cyl(parts, p.x + 1.1, 0.6, p.z, 0.14, 1.2, 0x5e4426, 8);
      box(parts, p.x + 2.2, 0.5, p.z + 0.4, 1.0, 1.0, 1.0, 0x8a5a2b);
    }
    box(parts, -52, 0.5, -266, 3.0, 1.0, 1.0, 0x6a5a3a);
    box(parts, -31, 0.5, -264, 3.0, 1.0, 1.0, 0x6a5a3a);
    box(parts, -41, 0.5, -269.5, 3.0, 1.0, 1.0, 0x6a5a3a);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.02, side: THREE.DoubleSide }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    const beacon = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, 0.6), this.beaconMat);
    beacon.position.set(CX, 3.7, CZ);
    beacon.castShadow = false;
    this.group.add(beacon);
    const door = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.6, 0.18), this.doorMat);
    door.position.set(EXIT.x, 1.3, EXIT.z);
    door.castShadow = false;
    this.group.add(door);
  }

  private buildPanels() {
    for (const p of PANELS) {
      const m = mats.unique({ color: p.color, roughness: 0.35, metalness: 0.7, emissive: p.color, emissiveIntensity: 0.35 });
      const mesh = new THREE.Mesh(this.panelGeo, m);
      mesh.position.set(p.x, 1.05, p.z);
      mesh.castShadow = false;
      mesh.userData.noBatch = true;
      this.group.add(mesh);
      this.panels.push(mesh);
      this.panelMats.push(m);
    }
  }

  private resetPanels() {
    for (let i = 0; i < PANELS.length; i++) {
      this.panelMats[i].color.set(PANELS[i].color);
      this.panelMats[i].emissive.set(PANELS[i].color);
      this.panelMats[i].emissiveIntensity = 0.35;
      this.panels[i].visible = true;
    }
    this.doorMat.emissive.set(0x220000);
    this.doorMat.emissiveIntensity = 0.4;
  }

  private spawnWarden() {
    this.clearWarden();
    const m = new CharacterModel(MODELS.man ?? MODELS[Object.keys(MODELS)[0]]);
    m.applyLook(randomLook('police', false, () => 0.37));
    m.whenReady.then(() => { if (!this.disposed && this.warden === m) m.play('walk', 0); }).catch(() => {});
    this.wx = CX; this.wz = CZ + 3; this.wYaw = 0;
    m.object.position.set(this.wx, 0, this.wz);
    this.group.add(m.object);
    this.warden = m;
    this.wardenTarget = 0; this.wardenTimer = WARDEN_EVERY; this.wardenState = 'walk';
  }

  private clearWarden() {
    if (this.warden) { this.group.remove(this.warden.object); this.warden = null; }
  }

  private start() {
    if (this.active || this.cooldown > 0 || !this.hoursOpen()) return;
    this.active = true; this.idx = 0; this.left = TIME_LIMIT;
    this.tightenT = 0; this.tightenOn = false; this.tightenCd = TIGHTEN_EVERY;
    this.catchCd = 0;
    this.resetPanels();
    this.spawnWarden();
    this.game.wanted.addHeat(40);
    this.game.bus.emit('crime', { kind: 'escape-room-heist', heat: 40, position: this.game.player.position.clone() });
    this.game.bus.emit('mission', { kind: 'start', id: 'escape-room-heist', text: 'Crack 4 lock panels - loot out' });
    this.game.hud.toast('LOCKED IN', `4 lock panels in ${TIME_LIMIT / 60} minutes - ${PAY.big} dollars`);
  }

  private crack(i: number) {
    if (!this.active || i !== this.idx) return;
    if (this.tightenOn) {
      this.left -= CATCH_COST;
      this.game.hud.toast('LOCK TIGHTENED', `Crack mid-tighten - -${CATCH_COST}s`);
    }
    const wanted = this.game.wanted.level > 0;
    const pay = Math.round(PAY.petty * (wanted ? 1.25 : 1));
    this.game.bus.emit('cash', { amount: pay, reason: 'lock panel cracked' });
    this.game.hud.toast(`PANEL CRACKED ${i + 1}/4`, `+${pay} dollars${wanted ? ' (wanted +25%)' : ''}`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    this.panelMats[i].color.set(0x2fa84f);
    this.panelMats[i].emissive.set(0x2fa84f);
    this.panelMats[i].emissiveIntensity = 0.9;
    if (i === PANELS.length - 1) {
      this.doorMat.emissive.set(0x2fa84f);
      this.doorMat.emissiveIntensity = 1.2;
    }
    this.idx++;
    if (this.idx >= PANELS.length) { this.clearWarden(); this.setHud(''); this.panelRing.setVisible(false); this.getaway.start(() => this.finish(true), () => this.finish(false)); }
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'escape-room-heist' });
    if (ok) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'escape room heist complete' });
      this.game.hud.toast('LOOT OUT!', `+${PAY.big} dollars - door open, walk out`);
    } else {
      this.game.hud.toast('CAUGHT LOCKED IN', `Out of time - ${this.idx}/4 panels cracked`);
    }
    this.clearWarden();
    this.panelRing.setVisible(false);
    this.beaconMat.emissiveIntensity = 0.15;
    this.cooldown = 45;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private updateWarden(dt: number) {
    if (!this.warden) return;
    this.wardenTimer -= dt;
    if (this.wardenState === 'walk') {
      if (this.wardenTimer <= 0) {
        const p = PANELS[this.wardenTarget % PANELS.length];
        const dx = p.x - this.wx, dz = p.z - this.wz, d = Math.hypot(dx, dz);
        if (d < 1.4) { this.wardenState = 'check'; this.wardenStay = WARDEN_STAY; }
        else {
          const sp = 4.6;
          this.wx += (dx / d) * sp * dt; this.wz += (dz / d) * sp * dt;
          this.wYaw = Math.atan2(dx, dz);
        }
      }
    } else {
      this.wardenStay -= dt;
      this.wYaw += dt * 0.8;
      if (this.wardenStay <= 0) {
        this.wardenTarget++;
        this.wardenTimer = WARDEN_EVERY;
        this.wardenState = 'walk';
      }
    }
    this.warden.object.position.set(this.wx, 0, this.wz);
    this.warden.object.rotation.y = this.wYaw;
    this.warden.update(dt);
    const p = this.game.player.position;
    if (Math.hypot(p.x - this.wx, p.z - this.wz) <= CATCH_R && this.catchCd <= 0) {
      this.catchCd = 3;
      this.left -= CATCH_COST;
      this.game.hud.toast('WARDEN SPOTTED YOU', `-${CATCH_COST}s - break away`);
      this.game.wanted.addHeat(15);
      this.wx += (this.wx - p.x) * 0.7 + 4; this.wz += (this.wz - p.z) * 0.7 + 4;
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > 350;
    if (camFar && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = !camFar || this.active;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.catchCd = Math.max(0, this.catchCd - dt);

    if (!this.active) {
      this.beaconMat.emissiveIntensity = 0.15;
      if (this.hoursOpen() && this.cooldown <= 0) {
        this.setHud(`ESCAPE ROOM HEIST - 4 panels, each ${PAY.petty} dollars, finish ${PAY.big} dollars - wins ${this.wins}`);
        const inter = (this.game as any).interact;
        const p = this.game.player.position;
        if (inter && !this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - CX, p.z - CZ) < 6) {
          inter.offer({
            id: 'escape-room-heist-start', x: CX, y: 1, z: CZ, r: 6, priority: 6,
            label: `Lock in - crack 4 panels, ${PAY.big} dollars`,
            act: () => this.start(),
          });
        }
      } else {
        this.setHud(this.hoursOpen() ? '' : `Escape room heist ${OPEN}:00-${CLOSE}:00`);
      }
      return;
    }

    const p = this.game.player.position;
    if (this.game.player.vehicle || Math.hypot(p.x - CX, p.z - CZ) > 500) { this.finish(false); return; }
    this.left -= dt;
    if (this.left <= 0) { this.finish(false); return; }
    if (this.tightenOn) {
      this.tightenT += dt;
      if (this.tightenT >= TIGHTEN_LEN) { this.tightenOn = false; this.tightenT = 0; this.tightenCd = TIGHTEN_EVERY - TIGHTEN_LEN; }
    } else {
      this.tightenCd -= dt;
      if (this.tightenCd <= 0) { this.tightenOn = true; this.tightenT = 0; this.game.hud.toast('LOCK TIGHTENING!', 'Cracks cost 10s for 6s'); }
    }
    this.beaconMat.emissiveIntensity = this.tightenOn ? 1.6 + Math.sin(this.game.time * 12) * 0.7 : 0.15;

    const panel = PANELS[this.idx];
    this.blip.x = panel.x; this.blip.z = panel.z; this.blip.color = this.tightenOn ? '#ff3b30' : '#ffd23f';
    this.game.frameBlips.push(this.blip);
    this.panelRing.set(panel.x, 0.06, panel.z, 3);
    this.panelRing.setColor(this.tightenOn ? 0xff3b30 : panel.color);
    this.panelRing.setVisible(true);
    if (!this.tightenOn) this.panelMats[this.idx].emissiveIntensity = 0.5 + Math.sin(this.game.time * 5) * 0.25;

    if (!camFar) this.updateWarden(dt);

    const wanted = this.game.wanted.level > 0;
    const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.ceil(Math.max(0, this.left) % 60);
    this.setHud(`HEIST ${this.idx + 1}/4 ${panel.name} - ${mins}:${String(secs).padStart(2, '0')} LEFT - ${Math.round(Math.hypot(p.x - panel.x, p.z - panel.z))}m${this.tightenOn ? ' - TIGHTENING!' : ''}${wanted ? ' - wanted +25%' : ''}`);

    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - panel.x, p.z - panel.z) < 5) {
      inter.offer({
        id: `escape-room-heist-panel-${this.idx}`, x: panel.x, y: 1, z: panel.z, r: 5, priority: 8, hold: HOLD_S,
        label: `Hold to crack panel ${this.idx + 1}/4 ${panel.name} - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
        act: () => this.crack(this.idx),
      });
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    const cam = this.game.gfx.camera.position;
    return {
      active: this.active, visible: this.group.visible && Math.hypot(cam.x - CX, cam.z - CZ) < 350,
      idx: this.idx, left: Math.max(0, Math.ceil(this.left)), tightening: this.tightenOn,
      warden: !!this.warden, open: this.hoursOpen(), wins: this.wins,
      escapeRoom: !!this.escapeRoom,
    };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.active = false;
    this.clearWarden();
    this.homeRing.remove();
    this.panelRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.panelGeo) m.geometry.dispose(); });
    this.panelGeo.dispose();
    for (const m of this.panelMats) m.dispose();
    this.doorMat.dispose();
    this.beaconMat.dispose();
    this.hud?.remove();
    delete (this.game as any).escapeRoomHeist;
  }
}
