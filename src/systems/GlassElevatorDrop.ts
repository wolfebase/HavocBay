import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

/**
 * The Glass Elevator Drop - the lift is the getaway. A glass shaft in the
 * dock yard at (-284, 16), 16 m north of the street z = 0, drops you 30 m
 * to the street in one ride: board the cage at the roof, ride down while
 * the cable hums, then clear the plaza before the cable stops. The drop,
 * not the drive, is the escape. Every part stands at least 13 m from a
 * road centre line (moved from (-284, 12), whose faces reached 9.4 m).
 * Cable windows run 19:00-02:00 every 2-3 in-game hours.
 * Moved from (-205, -41) (inside a block). Show spot: -269,2,16,20,-284,16,16.
 */
const CX = -284, CZ = 16;
const TOP_Y = 30;           // cage floor at the roof
const NEAR = 300;
const CLEAR_R = 14;         // leave the plaza by this radius to bank the payout
const DESCEND_SPEED = 2.6;  // m/s: 30 m in about 12 s, so a fast clear beats 30 s
const RETURN_SPEED = 4.5;

type Phase = 'idle' | 'window' | 'riding' | 'clearing' | 'returning';

function inHours(h: number) { return h >= 19 || h < 2; }

export class GlassElevatorDrop implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private dyn = new THREE.Group(); // cage + cable move; static group never gains children
  private geos: THREE.BufferGeometry[] = [];
  private glassMat = mats.unique({ color: 0x9fd4e8, roughness: 0.08, metalness: 0.1, transparent: true, opacity: 0.32, side: THREE.DoubleSide, depthWrite: false });
  private cage!: THREE.Mesh;
  private cable!: THREE.Mesh;
  private ring: InstHandle;
  private groundRing: InstHandle;
  private ped: CharacterModel;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private phase: Phase = 'idle';
  private windowLeft = 0;
  private nextAt = 0;        // game.time of the next cable check / window
  private acc = 0;            // 1 Hz cable clock
  private rideT = 0;          // seconds since boarding
  private cageY = TOP_Y;
  private pedT = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).glassElevatorDrop = this;
    this.group.name = 'glass-elevator-drop';
    this.dyn.name = 'glass-elevator-drop-dyn';
    this.group.add(this.dyn);
    this.game.gfx.scene.add(this.group);
    this.nextAt = this.game.time + 30;
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 5.2, color: 0x35e0ff, owner: this.group });
    this.groundRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 14, color: 0xffd23f, owner: this.group });
    this.groundRing.setVisible(false);
    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('worker', false, () => 0.37));
    this.ped.object.position.set(CX + 6.5, 0, CZ + 1.5);
    this.ped.object.rotation.y = Math.PI * 0.75;
    this.ped.whenReady.then(() => this.ped.play('idle', 0)).catch(() => {});
    this.group.add(this.ped.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private part(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
    const g = geo.toNonIndexed();
    if (rx || ry || rz) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
    g.translate(x, y, z);
    parts.push(g);
    return g;
  }

  private build() {
    // Plaza slab + border kerbs, one merged mesh on shared concrete.
    const plaza: THREE.BufferGeometry[] = [];
    this.part(plaza, new THREE.BoxGeometry(12, 0.18, 5), CX, 0.09, CZ);
    for (let i = -1; i <= 1; i++) {
      this.part(plaza, new THREE.BoxGeometry(0.5, 0.5, 5), CX + i * 3.4, 0.25, CZ + 2.3);
      this.part(plaza, new THREE.BoxGeometry(0.5, 0.5, 5), CX + i * 3.4, 0.25, CZ - 2.3);
    }
    const plazaGeo = mergeGeometries(plaza, false); plaza.forEach((g) => g.dispose());
    if (plazaGeo) { this.geos.push(plazaGeo); const m = new THREE.Mesh(plazaGeo, mats.std({ color: 0x8a8f96, roughness: 0.9 })); m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }

    // Steel frame: corner posts, horizontal bands and one diagonal brace per
    // face per storey, top machine room and roof platform. One merged mesh.
    const frame: THREE.BufferGeometry[] = [];
    const H = TOP_Y + 3;
    for (const [dx, dz] of [[-2.4, -2.4], [2.4, -2.4], [-2.4, 2.4], [2.4, 2.4]] as const) {
      this.part(frame, new THREE.BoxGeometry(0.45, H, 0.45), CX + dx, H / 2, CZ + dz);
      this.part(frame, new THREE.BoxGeometry(1.1, 0.5, 1.1), CX + dx, 0.25, CZ + dz);
    }
    for (let y = 6; y <= TOP_Y; y += 6) {
      this.part(frame, new THREE.BoxGeometry(5.3, 0.35, 0.3), CX, y, CZ - 2.5);
      this.part(frame, new THREE.BoxGeometry(5.3, 0.35, 0.3), CX, y, CZ + 2.5);
      this.part(frame, new THREE.BoxGeometry(0.3, 0.35, 5.3), CX - 2.5, y, CZ);
      this.part(frame, new THREE.BoxGeometry(0.3, 0.35, 5.3), CX + 2.5, y, CZ);
    }
    const diag = Math.hypot(4.8, 5);
    for (let s = 0; s < 6; s++) {
      const cy = s * 5 + 2.5; // centre of storey s (5 m storeys)
      this.part(frame, new THREE.BoxGeometry(0.18, diag, 0.18), CX, cy, CZ - 2.45, 0, 0, Math.PI / 4);
      this.part(frame, new THREE.BoxGeometry(0.18, diag, 0.18), CX, cy, CZ + 2.45, 0, 0, -Math.PI / 4);
      this.part(frame, new THREE.BoxGeometry(0.18, diag, 0.18), CX - 2.45, cy, CZ, Math.PI / 4);
      this.part(frame, new THREE.BoxGeometry(0.18, diag, 0.18), CX + 2.45, cy, CZ, -Math.PI / 4);
    }
    this.part(frame, new THREE.BoxGeometry(7, 3, 5), CX, TOP_Y + 2, CZ); // machine room
    this.part(frame, new THREE.BoxGeometry(1, 0.8, 1), CX + 2.2, TOP_Y + 4.1, CZ); // roof vent stack
    this.part(frame, new THREE.BoxGeometry(7.5, 0.4, 7.5), CX, TOP_Y + 0.2, CZ); // roof platform
    this.part(frame, new THREE.BoxGeometry(0.5, 0.5, 4), CX - 4, TOP_Y + 0.7, CZ);
    const frameGeo = mergeGeometries(frame, false); frame.forEach((g) => g.dispose());
    if (frameGeo) { this.geos.push(frameGeo); const m = new THREE.Mesh(frameGeo, mats.std({ color: 0x3a4a5a, roughness: 0.45, metalness: 0.7 })); m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }

    // Floor plate every storey (5 m pitch, ground floor to roof), one merged
    // mesh in pale steel so the shaft reads as built floors, not empty glass.
    const floors: THREE.BufferGeometry[] = [];
    for (let y = 0.35; y <= TOP_Y; y += 5) {
      this.part(floors, new THREE.BoxGeometry(5.0, 0.22, 5.0), CX, y, CZ);
      this.part(floors, new THREE.BoxGeometry(5.4, 0.12, 0.3), CX, y + 0.18, CZ - 2.55);
      this.part(floors, new THREE.BoxGeometry(5.4, 0.12, 0.3), CX, y + 0.18, CZ + 2.55);
    }
    const floorsGeo = mergeGeometries(floors, false); floors.forEach((g) => g.dispose());
    if (floorsGeo) { this.geos.push(floorsGeo); const m = new THREE.Mesh(floorsGeo, mats.std({ color: 0xb9c2cc, roughness: 0.55, metalness: 0.6 })); m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }

    // Base: plinth, low walls with a real door opening on the road-facing
    // (-z) side and a door panel, so the ground floor is an entrance, not
    // an open shaft mouth. One merged mesh.
    const base: THREE.BufferGeometry[] = [];
    this.part(base, new THREE.BoxGeometry(6.4, 0.5, 6.4), CX, 0.25, CZ);
    this.part(base, new THREE.BoxGeometry(5.4, 2.3, 0.25), CX, 1.5, CZ + 2.6); // back wall
    this.part(base, new THREE.BoxGeometry(0.25, 2.3, 5.4), CX - 2.6, 1.5, CZ);
    this.part(base, new THREE.BoxGeometry(0.25, 2.3, 5.4), CX + 2.6, 1.5, CZ);
    this.part(base, new THREE.BoxGeometry(1.9, 2.3, 0.25), CX - 1.65, 1.5, CZ - 2.6); // south wall, door gap 1.3 m
    this.part(base, new THREE.BoxGeometry(1.9, 2.3, 0.25), CX + 1.65, 1.5, CZ - 2.6);
    this.part(base, new THREE.BoxGeometry(1.3, 0.35, 0.3), CX, 2.45, CZ - 2.6); // lintel over the door
    this.part(base, new THREE.BoxGeometry(1.15, 2.2, 0.1), CX - 0.07, 1.35, CZ - 2.68); // door, swung a touch
    this.part(base, new THREE.BoxGeometry(0.12, 0.12, 0.12), CX + 0.42, 1.35, CZ - 2.75); // handle
    const baseGeo = mergeGeometries(base, false); base.forEach((g) => g.dispose());
    if (baseGeo) { this.geos.push(baseGeo); const m = new THREE.Mesh(baseGeo, mats.std({ color: 0x4a5058, roughness: 0.7, metalness: 0.4 })); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }

    // Glass shaft: 4 panels, one merged mesh, one unique material.
    const glass: THREE.BufferGeometry[] = [];
    this.part(glass, new THREE.PlaneGeometry(4.8, H), CX, H / 2, CZ - 2.45);
    this.part(glass, new THREE.PlaneGeometry(4.8, H), CX, H / 2, CZ + 2.45, 0, Math.PI);
    this.part(glass, new THREE.PlaneGeometry(4.8, H), CX - 2.45, H / 2, CZ, 0, Math.PI / 2);
    this.part(glass, new THREE.PlaneGeometry(4.8, H), CX + 2.45, H / 2, CZ, 0, -Math.PI / 2);
    const glassGeo = mergeGeometries(glass, false); glass.forEach((g) => g.dispose());
    if (glassGeo) { this.geos.push(glassGeo); const m = new THREE.Mesh(glassGeo, this.glassMat); m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }

    // Warm light: machine-room windows (lit from inside), a roof beacon and
    // a lamp over the base door. One merged unlit mesh, shared basic material.
    const lit: THREE.BufferGeometry[] = [];
    this.part(lit, new THREE.BoxGeometry(5.6, 1.1, 0.12), CX, TOP_Y + 2, CZ - 2.55);
    this.part(lit, new THREE.BoxGeometry(5.6, 1.1, 0.12), CX, TOP_Y + 2, CZ + 2.55);
    this.part(lit, new THREE.BoxGeometry(0.12, 1.1, 3.6), CX - 3.55, TOP_Y + 2, CZ);
    this.part(lit, new THREE.BoxGeometry(0.12, 1.1, 3.6), CX + 3.55, TOP_Y + 2, CZ);
    this.part(lit, new THREE.BoxGeometry(0.35, 0.35, 0.35), CX + 2.2, TOP_Y + 4.65, CZ); // beacon on vent stack
    this.part(lit, new THREE.BoxGeometry(1.5, 0.12, 0.12), CX, 2.75, CZ - 2.85); // door lamp bar
    const litGeo = mergeGeometries(lit, false); lit.forEach((g) => g.dispose());
    if (litGeo) { this.geos.push(litGeo); const m = new THREE.Mesh(litGeo, mats.basic({ color: 0xffc873 })); m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }

    // Cage: floor, corner posts, rails, roof - one merged mesh, moves in dyn.
    const cageParts: THREE.BufferGeometry[] = [];
    this.part(cageParts, new THREE.BoxGeometry(3.6, 0.25, 3.6), 0, 0.12, 0);
    for (const [dx, dz] of [[-1.65, -1.65], [1.65, -1.65], [-1.65, 1.65], [1.65, 1.65]] as const) {
      this.part(cageParts, new THREE.BoxGeometry(0.16, 2.6, 0.16), dx, 1.45, dz);
      this.part(cageParts, new THREE.BoxGeometry(0.16, 0.16, 3.45), dx, 2.7, dz);
      this.part(cageParts, new THREE.BoxGeometry(3.45, 0.16, 0.16), dx, 2.7, dz);
    }
    this.part(cageParts, new THREE.BoxGeometry(3.8, 0.22, 3.8), 0, 2.85, 0);
    this.part(cageParts, new THREE.BoxGeometry(0.5, 1.2, 0.5), 0, 3.5, 0); // counterweight drum
    const cageGeo = mergeGeometries(cageParts, false); cageParts.forEach((g) => g.dispose());
    if (cageGeo) {
      this.geos.push(cageGeo);
      this.cage = new THREE.Mesh(cageGeo, mats.std({ color: 0xd8a03a, roughness: 0.35, metalness: 0.8 }));
      this.cage.position.set(CX, this.cageY, CZ);
      this.dyn.add(this.cage);
    }
    // Cab glass (see-through, so the ride shows the shaft) and a warm
    // ceiling light panel, both children of the cage so they ride with it.
    if (this.cage) {
      const cabGlass: THREE.BufferGeometry[] = [];
      this.part(cabGlass, new THREE.PlaneGeometry(3.3, 2.4), 0, 1.5, -1.72);
      this.part(cabGlass, new THREE.PlaneGeometry(3.3, 2.4), 0, 1.5, 1.72, 0, Math.PI);
      this.part(cabGlass, new THREE.PlaneGeometry(3.3, 2.4), -1.72, 1.5, 0, 0, Math.PI / 2);
      this.part(cabGlass, new THREE.PlaneGeometry(3.3, 2.4), 1.72, 1.5, 0, 0, -Math.PI / 2);
      const cabGeo = mergeGeometries(cabGlass, false); cabGlass.forEach((g) => g.dispose());
      if (cabGeo) { this.geos.push(cabGeo); const gm = new THREE.Mesh(cabGeo, this.glassMat); gm.position.set(0, 0, 0); this.cage.add(gm); }
      const lampGeo = new THREE.BoxGeometry(2.2, 0.1, 2.2);
      this.geos.push(lampGeo);
      const lampMesh = new THREE.Mesh(lampGeo, mats.basic({ color: 0xffd9a0 }));
      lampMesh.position.set(0, 2.78, 0);
      this.cage.add(lampMesh);
    }
    // Cable from the cage roof to the machine room.
    this.cable = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 1, 6), mats.std({ color: 0x15171a, roughness: 0.5, metalness: 0.8 }));
    this.geos.push(this.cable.geometry);
    this.cable.position.set(CX, 0, CZ);
    this.dyn.add(this.cable);

    // Dressing: just a sign and the machine-room neon, both well north of
    // the road (z >= 17.8). The tower itself carries the detail, and the
    // build stays at 10 merged meshes + 2 props (<= 15 draw calls).
    props.add(this.group, 'sign', { x: CX + 5.2, z: CZ + 1.8, rotY: Math.PI, text: 'ELEVATOR', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: CX, y: TOP_Y + 2, z: CZ + 2.62, text: 'ELEVATOR', color: 0x35e0ff });
    this.updateCable();
  }

  private updateCable() {
    if (!this.cable) return;
    const top = TOP_Y + 3.2, len = Math.max(0.1, top - (this.cageY + 3.6));
    this.cable.scale.set(1, len, 1);
    this.cable.position.set(CX, this.cageY + 3.6 + len / 2, CZ);
    if (this.cage) this.cage.position.y = this.cageY;
  }

  busy() { return this.phase === 'riding' || this.phase === 'clearing'; }

  /** Force a cable window (the on-air test calls this when idle). */
  start() {
    if (this.disposed || this.phase !== 'idle') return;
    this.beginWindow();
  }

  stop() {
    if (this.phase === 'riding' || this.phase === 'clearing') this.releasePlayer();
    this.windowLeft = 0;
    this.phase = 'returning';
    this.setHud('');
    this.nextAt = this.game.time + 120 + Math.random() * 60;
  }

  private beginWindow() {
    this.phase = 'window';
    this.windowLeft = 60 + Math.random() * 30;
    this.cageY = TOP_Y;
    this.updateCable();
    this.game.hud.toast('CABLE LIVE', 'The glass elevator is dropping - board it at the plaza');
    this.game.bus.emit('mission', { kind: 'start', id: 'glass-elevator-drop', text: 'Ride the glass elevator to the street' });
  }

  private board() {
    if (this.phase !== 'window' || this.game.dead || this.game.player.vehicle) return;
    this.phase = 'riding';
    this.rideT = 0;
    (this.game as any).flying = { position: this.cage.position, mesh: this.cage };
    this.game.player.body.setEnabled(false);
    this.game.player.velocity.set(0, 0, 0);
    this.game.hud.toast('CABLE HUMMING', 'Hold on - 30 metres down');
    (this.game as any).audio?.play('/assets/audio/kenney-digital-audio/highDown.ogg', { volume: 0.4, position: new THREE.Vector3(CX, TOP_Y, CZ) });
  }

  private jumpOut() {
    if (this.phase !== 'riding') return;
    this.releasePlayer();
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'elevator jump-out' });
    this.game.wanted.addHeat(30);
    this.game.hud.toast('JUMPED OUT', `-${PAY.petty} dollars - the cable heard that. Heat +30`);
    this.game.bus.emit('mission', { kind: 'fail', id: 'glass-elevator-drop' });
    this.phase = 'returning';
    this.nextAt = this.game.time + 120 + Math.random() * 60;
  }

  private releasePlayer() {
    const p = this.game.player;
    p.body.setEnabled(true);
    p.position.set(CX + 4.5, 0, CZ);
    p.body.setTranslation({ x: CX + 4.5, y: 0.89, z: CZ }, true);
    p.velocity.set(0, 0, 0);
    (this.game as any).flying = null;
  }

  private land() {
    this.phase = 'clearing';
    this.releasePlayer();
    this.game.hud.toast('AT STREET LEVEL', 'Clear the plaza before the cable stops');
    this.game.bus.emit('mission', { kind: 'objective', id: 'glass-elevator-drop', text: 'Clear the plaza' });
  }

  private finish(cleared: boolean) {
    if (cleared) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'glass elevator drop' });
      this.game.hud.toast('CLEAN DROP', `+${PAY.heist} dollars`);
      if (this.rideT < 30) { // ride + clear under 30 s: bonus
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'clean drop under 30 s' });
        this.game.hud.toast('UNDER 30 SECONDS', `Bonus +${PAY.score} dollars`);
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'glass-elevator-drop' });
    } else {
      this.game.hud.toast('CABLE STOPPED', 'Too slow - the plaza keeps the lift');
      this.game.bus.emit('mission', { kind: 'fail', id: 'glass-elevator-drop' });
    }
    this.phase = 'returning';
    this.nextAt = this.game.time + 120 + Math.random() * 60; // 2-3 in-game hours
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible && this.phase !== 'riding' && this.phase !== 'clearing') return;

    // 1 Hz cable clock: open / close windows on in-game hours.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.phase === 'idle' && this.game.time >= this.nextAt) {
        if (inHours(this.game.gfx.timeOfDay)) this.beginWindow();
        else this.nextAt = this.game.time + 60;
      }
      if ((this.phase === 'window' || this.phase === 'clearing') && this.windowLeft <= 0 && this.phase === 'window') {
        this.phase = 'returning';
        this.nextAt = this.game.time + 120 + Math.random() * 60;
        this.setHud('');
      } else if (this.phase === 'clearing' && this.windowLeft <= 0) {
        this.finish(false);
      }
    }
    if (this.phase === 'window' || this.phase === 'clearing') this.windowLeft -= dt;

    if (this.phase === 'riding') {
      this.rideT += dt;
      this.cageY = Math.max(0, this.cageY - DESCEND_SPEED * dt);
      this.updateCable();
      const p = this.game.player;
      p.position.set(CX, this.cageY + 0.25, CZ);
      p.body.setTranslation({ x: CX, y: this.cageY + 1.14, z: CZ }, false);
      p.velocity.set(0, 0, 0);
      this.setHud(`DESCENDING - ${Math.max(0, Math.round(this.cageY))} m to the street`);
      (this.game as any).interact?.offer({
        id: 'glass-elevator-jump', x: CX, y: this.cageY, z: CZ, r: 3, priority: 8,
        label: `Jump out - costs ${PAY.petty} dollars, heat +30`, act: () => this.jumpOut(),
      });
      if (this.cageY <= 0) { this.cageY = 0; this.updateCable(); this.land(); }
      return;
    }
    if (this.phase === 'clearing') {
      this.rideT += dt;
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > CLEAR_R * CLEAR_R) { this.finish(true); return; }
      this.setHud(`CLEAR THE PLAZA - ${Math.max(0, Math.ceil(this.windowLeft))} s left`);
      return;
    }
    if (this.phase === 'returning') {
      this.cageY = Math.min(TOP_Y, this.cageY + RETURN_SPEED * dt);
      this.updateCable();
      if (this.cageY >= TOP_Y) { this.phase = 'idle'; this.cageY = TOP_Y; this.updateCable(); }
    }
    if (this.phase === 'window') {
      this.ring.setColor(0x35e0ff);
      this.ring.setVisible(true);
      this.groundRing.setVisible(true);
      this.setHud('ELEVATOR DROP LIVE - board the cage at the plaza');
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'glass-elevator-board', x: CX, y: 1, z: CZ, r: 8, priority: 7,
          label: `Ride the glass elevator - finish pays ${PAY.heist} dollars`, act: () => this.board(),
        });
      }
    } else {
      this.ring.setVisible(false);
      this.groundRing.setVisible(false);
      if (this.phase === 'idle') this.setHud('');
    }
    // Lookout paces a little while the cable is live.
    if (dx * dx + dz * dz < 120 * 120) {
      this.pedT += dt;
      this.ped.object.rotation.y = Math.PI * 0.75 + Math.sin(this.pedT * 0.4) * 0.5;
      this.ped.update(dt);
    }
  }

  debug() {
    return { active: this.phase !== 'idle', visible: this.group.visible, phase: this.phase, cageY: Math.round(this.cageY), windowLeft: Math.round(this.windowLeft), busy: this.busy() };
  }

  dispose() {
    this.disposed = true;
    if (this.phase === 'riding' || this.phase === 'clearing') this.releasePlayer();
    this.game.gfx.scene.remove(this.group);
    this.geos.forEach((g) => g.dispose());
    this.glassMat.dispose();
    this.ring.remove();
    this.groundRing.remove();
    this.hud?.remove();
    delete (this.game as any).glassElevatorDrop;
  }
}
