/**
 * S3381 Quay Apron Film Shoot - the camera picks the frame.
 * The camera frame slides shot to shot on its own along the east strip.
 * Pay PAY.petty to call action: a 120-second shoot. Strike 6 set pieces,
 * but only while each piece sits inside the moving frame - an out-of-frame
 * strike costs 10 seconds and does not count. 6 clean strikes bank PAY.job.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -517, CZ = -60;
const NEAR = 300;
const FRAME_R = 3.0;
const FRAME_MIN_X = -526, FRAME_MAX_X = -510;
const FRAME_PERIOD = 14; // seconds for a full slide there and back
const SHOOT_S = 120;
const PENALTY_S = 10;
const NEED = 6;

interface Piece { name: string; x: number; z: number; obj: THREE.Object3D; struck: boolean }

export class QuayApronFilmShoot implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private setGroup = new THREE.Group();
  private ring!: InstHandle;
  private glow = mats.unique({ color: 0x331a00, emissive: 0xffb020, emissiveIntensity: 1.1, roughness: 0.6 });
  private pieces: Piece[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb020', size: 8 };
  private running = false;
  private left = 0;
  private elapsed = 0;
  private clean = 0;
  private frameX = CX;
  private disposed = false;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [this.glow];

  constructor(private game: Game) {
    (game as any).quayApronFilmShoot = this;
    this.group.name = 'quay-apron-film-shoot';
    this.setGroup.name = 'quay-apron-film-set';
    this.setGroup.visible = false;
    game.gfx.scene.add(this.group);
    this.group.add(this.setGroup);
    this.buildFront();
    this.buildPieces();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffb020, owner: this.group });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'quay-apron-film', name: 'QUAY FILM', glyph: 'F', bg: '#8f1f2e',
        rows: () => [
          { t: this.running ? 'Camera rolling' : 'Film shoot on the quay apron', s: this.running ? `Strike ${this.clean}/${NEED} inside the frame - ${Math.ceil(this.left)}s` : `Call action for ${PAY.petty} dollars`, c: '#ffb020' },
          { t: 'Call action', s: `${PAY.petty} dollars, ${NEED} strikes pay ${PAY.job} dollars`, act: () => this.startShoot() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, running: this.running, clean: this.clean, left: Math.round(this.left), frameX: Math.round(this.frameX), busy: this.busy() };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private geo(g: THREE.BufferGeometry): THREE.BufferGeometry { this.myGeos.push(g); return g; }

  private buildFront() {
    // Rest front only: one SHOOT sign (sodium amber) and the 2.5 m ring
    // added in the constructor. The set pieces (floodlight, stall, crates,
    // desk, door, lamp) live in the hidden setGroup and appear only while a
    // shoot is live; nothing at rest blocks the apron or a driving lane.
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'SHOOT', color: 0xffb020 });
  }

  private buildPieces() {
    const add = (name: string, obj: THREE.Object3D, x: number, z: number) => this.pieces.push({ name, x, z, obj, struck: false });
    add('lamp', props.add(this.setGroup, 'lamp', { x: -525, z: -62.5 }), -525, -62.5);
    add('floodlight', props.add(this.setGroup, 'floodlight', { x: -522, z: -57.5, rotY: Math.PI / 2 }), -522, -57.5);
    add('stall', props.add(this.setGroup, 'stall', { x: -518, z: -62.5, text: 'FILM SET', color: 0xffb020 }), -518, -62.5);
    add('crates', props.add(this.setGroup, 'crates', { x: -515, z: -57.5 }), -515, -57.5);
    add('desk', props.add(this.setGroup, 'desk', { x: -512, z: -62.5, text: 'SET' }), -512, -62.5);
    // Sixth piece: a freestanding set door with its own lamp on the shared glow material.
    const door = new THREE.Group(); door.position.set(-509.5, 0, -57.5); door.rotation.y = Math.PI / 2;
    const panel = new THREE.Mesh(this.geo(new THREE.BoxGeometry(0.12, 2.4, 1.2)), mats.std({ color: 0x6b4a2f, roughness: 0.8 }));
    panel.position.set(0, 1.2, 0);
    const postA = new THREE.Mesh(this.geo(new THREE.BoxGeometry(0.14, 2.6, 0.14)), mats.std({ color: 0x2a2e33, roughness: 0.5, metalness: 0.5 }));
    postA.position.set(0, 1.3, -0.7);
    const postB = postA.clone(); postB.position.z = 0.7;
    const lampOrb = new THREE.Mesh(this.geo(new THREE.SphereGeometry(0.14, 10, 8)), this.glow);
    lampOrb.position.set(0.12, 2.75, 0);
    door.add(panel, postA, postB, lampOrb);
    this.setGroup.add(door);
    add('door', door, -509.5, -57.5);
    // Set lamp: pole and orb, also on the shared glow material.
    const pole = new THREE.Mesh(this.geo(new THREE.CylinderGeometry(0.05, 0.05, 3, 8)), mats.std({ color: 0x2a2e33, roughness: 0.5, metalness: 0.5 }));
    pole.position.set(-515.5, 1.5, -60);
    const orb = new THREE.Mesh(this.geo(new THREE.SphereGeometry(0.18, 10, 8)), this.glow);
    orb.position.set(-515.5, 3.1, -60);
    this.setGroup.add(pole, orb);
  }

  private startShoot() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'quay apron film shoot')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.running = true; this.left = SHOOT_S; this.elapsed = 0; this.clean = 0;
    for (const p of this.pieces) { p.struck = false; p.obj.visible = true; }
    this.setGroup.visible = true;
    this.ring.setColor(0xff3344);
    this.game.bus.emit('mission', { kind: 'start', id: 'quay-apron-film-shoot', text: 'Film shoot - strike 6 pieces inside the frame' });
    this.game.hud.toast('ACTION!', 'Strike 6 pieces - only inside the moving frame');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  stop() { this.endShoot(false); }

  private strike(p: Piece) {
    if (!this.running || p.struck) return;
    const dx = p.x - this.frameX, dz = p.z - CZ;
    if (dx * dx + dz * dz <= FRAME_R * FRAME_R) {
      p.struck = true; p.obj.visible = false; this.clean++;
      this.game.hud.toast('IN FRAME', `${this.clean}/${NEED} clean strikes`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      if (this.clean >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'quay apron film shoot - 6 clean strikes' });
        this.game.hud.toast('SHOOT BANKED', `+${PAY.job} dollars - cut!`);
        this.endShoot(true);
      }
    } else {
      this.left -= PENALTY_S;
      this.game.hud.toast('OUT OF FRAME', `-${PENALTY_S}s - wait for the frame`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 }); } catch { /* optional */ }
      if (this.left <= 0) this.endShoot(false);
    }
  }

  private endShoot(done: boolean) {
    if (!this.running) return;
    this.running = false;
    this.setGroup.visible = false;
    this.ring.set(CX, 0.06, CZ, 2.5);
    this.ring.setColor(0xffb020);
    this.setHud('');
    this.game.bus.emit('mission', { kind: done ? 'pass' : 'fail', id: 'quay-apron-film-shoot', text: done ? 'Shoot banked' : 'Shoot wrapped' });
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !far;
    if (far) { this.setHud(''); return; }
    if (this.running) {
      // Frame slides there and back only while a shoot is live.
      const phase = (this.game.time % FRAME_PERIOD) / FRAME_PERIOD;
      this.frameX = phase < 0.5 ? FRAME_MIN_X + (phase * 2) * (FRAME_MAX_X - FRAME_MIN_X) : FRAME_MAX_X - ((phase - 0.5) * 2) * (FRAME_MAX_X - FRAME_MIN_X);
      this.ring.set(this.frameX, 0.06, CZ, FRAME_R);
      this.glow.emissiveIntensity = 1.6 + Math.sin(this.game.time * 6) * 0.6;
    }
    const p = this.game.player?.position;
    if (!p || this.game.dead || this.game.player.vehicle) { if (!this.running) this.setHud(''); return; }
    if (!this.running) {
      if (Math.hypot(p.x - CX, p.z - CZ) < 9) {
        (this.game as any).interact?.offer({
          id: 'quay-apron-film-start', x: CX, y: 1, z: CZ, r: 9, priority: 8,
          label: `Call action - ${PAY.petty} dollars, ${NEED} strikes pay ${PAY.job} dollars`,
          act: () => this.startShoot(),
        });
        this.setHud(`Film set - call action for ${PAY.petty} dollars`);
      } else this.setHud('');
      return;
    }
    this.elapsed += d; this.left -= d;
    this.game.frameBlips.push(this.blip);
    if (this.left <= 0) { this.endShoot(false); return; }
    // Nearest unstruck piece in reach gets the tap / E offer.
    let best: Piece | null = null; let bestD = 4.5;
    for (const pc of this.pieces) {
      if (pc.struck) continue;
      const dist = Math.hypot(p.x - pc.x, p.z - pc.z);
      if (dist < bestD) { bestD = dist; best = pc; }
    }
    if (best) {
      const inside = (best.x - this.frameX) ** 2 + (best.z - CZ) ** 2 <= FRAME_R * FRAME_R;
      (this.game as any).interact?.offer({
        id: 'quay-apron-film-strike', x: best.x, y: 1, z: best.z, r: 4.5, priority: 9,
        label: inside ? `Strike ${best.name} - in frame` : `Strike ${best.name} - out of frame, -${PENALTY_S}s`,
        act: () => this.strike(best),
      });
    }
    this.setHud(`FRAME ${this.clean}/${NEED} - ${Math.ceil(this.left)}s left - strike inside the ring`);
  }

  dispose() {
    this.disposed = true; this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.hud?.remove();
    delete (this.game as any).quayApronFilmShoot;
  }
}
