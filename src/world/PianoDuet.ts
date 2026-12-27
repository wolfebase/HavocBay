/**
 * S590 - Street Piano Duet. Sit in at the square piano (-41, -32, the first
 * piano of StreetPiano) with a stranger partner: a 90 second duet of 8 notes
 * shown as coloured slots in the HUD panel. Stand by a note disc and hold the
 * offer for 1 s to play it. Notes in the shown order advance the count; a
 * note played out of order resets the count to zero. 8 clean notes pays
 * PAY.job and the partner applauds. One partner, one panel, no work when no
 * duet is live and nothing beyond 300 m from the camera. Procedural only.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const PX = -41, PZ = -32, YAW = Math.PI; // StreetPiano PIANOS[0]
const NEAR = 300;
const DUET_SECS = 90, NOTE_COUNT = 8, HOLD_SECS = 1;
const FRONT = 2.4; // note discs sit this far in front of the piano cabinet
const NOTE_NAMES = ['Do', 'Re', 'Mi', 'Fa', 'Sol', 'La', 'Ti', 'Do'];
const NOTE_COLS = [0xffd23e, 0xff6b81, 0x4ecdc4, 0xa78bfa, 0xff8c42, 0x5dd39e, 0x6bb8ff, 0xffd23e];

export class PianoDuet implements System {
  static anchor = { x: PX, z: PZ, r: 30 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private discs: InstHandle[] = [];
  private noteX = new Float32Array(NOTE_COUNT);
  private panel: HTMLDivElement;
  private lastPanel = '';
  private disposed = false;
  private near = false;
  private duet = false;
  private seq: number[] = [];
  private done = 0;
  private left = 0;
  private mistakes = 0;
  private partner: CharacterModel | null = null;
  private applause = 0;
  private duetNo = 0;
  private bump = 0;
  private blip = { x: PX, z: PZ, color: '#ffd23e', size: 8 };

  constructor(private game: Game) {
    (game as any).pianoDuet = this;
    this.group.name = 'piano-duet';
    this.game.gfx.scene.add(this.group);
    // Front direction for yaw PI is -z; right-hand side is -x.
    for (let i = 0; i < NOTE_COUNT; i++) this.noteX[i] = PX - 3.85 + i * 1.1;
    this.ring = inst.add('ring', { x: PX, y: 0.05, z: PZ, scale: 3.2, color: 0xffd23e, owner: this.group });
    for (let i = 0; i < NOTE_COUNT; i++) {
      const d = inst.add('disc', { x: this.noteX[i], y: 0.06, z: PZ - FRONT, scale: 0.55, color: NOTE_COLS[i], owner: this.group, visible: false });
      this.discs.push(d);
    }
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffe9c8;text-shadow:0 2px 4px #000,0 0 8px rgba(0,0,0,.9);pointer-events:none;text-align:center;background:rgba(10,12,20,.6);border:1px solid rgba(255,210,62,.55);border-radius:10px;padding:8px 14px;white-space:pre;display:none';
    this.game.hud.region('bc').appendChild(this.panel);
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* sidewalk fallback */ }
    return 0;
  }

  private setPanel(s: string) {
    if (s === this.lastPanel || !this.panel) return;
    this.lastPanel = s;
    this.panel.style.display = s ? 'block' : 'none';
    if (s) this.panel.textContent = s;
  }

  private playNote(n: number, ok: boolean) {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg',
      { volume: ok ? 0.55 : 0.3, position: new THREE.Vector3(PX, 1, PZ) });
  }

  private startDuet() {
    if (this.duet || this.disposed) return;
    const sp = (this.game as any).streetPiano;
    try { if (sp?.debug?.().active) { this.game.hud.toast('PIANO ALREADY PLAYING', 'Wait for the solo set to end'); return; } } catch { /* ignore */ }
    this.duet = true;
    this.done = 0; this.mistakes = 0; this.left = DUET_SECS;
    this.seq = [0, 1, 2, 3, 4, 5, 6, 7];
    for (let i = 7; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = this.seq[i]; this.seq[i] = this.seq[j]; this.seq[j] = t; }
    this.duetNo++;
    const female = this.duetNo % 2 === 1;
    const partner = new CharacterModel(MODELS[female ? 'woman' : 'man']);
    partner.applyLook(randomLook('casual', female, () => 0.17 + this.duetNo * 0.11));
    // Bench is at the front of the piano; the partner takes the seat beside it.
    const bx = PX - 0.95, bz = PZ - 0.95;
    partner.object.position.set(bx, this.ground(bx, bz), bz);
    partner.object.rotation.y = Math.atan2(PX - bx, PZ - bz);
    this.group.add(partner.object);
    partner.whenReady.then(() => { if (!this.disposed && this.partner === partner) partner.play('sit', 0); }).catch(() => {});
    this.partner = partner;
    this.game.bus.emit('mission', { kind: 'start', id: 'piano-duet', text: 'Piano duet - play the 8 notes in order' });
    this.game.hud.toast('PIANO DUET', `8 notes in order - ${PAY.job} dollars for a clean run`);
  }

  private endDuet(paid: boolean) {
    if (!this.duet && this.applause <= 0) return;
    this.duet = false;
    if (paid) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'piano duet' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'piano-duet' });
      this.game.hud.toast('DUET FINISHED!', `+${PAY.job} dollars - the stranger applauds`);
      this.applause = 3;
      if (this.partner) { try { this.partner.play('dance', 0.15); } catch { /* clip may be missing */ } }
      this.playNote(this.seq[this.seq.length - 1] ?? 0, true);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'piano-duet' });
      this.game.hud.toast('DUET OVER', this.mistakes > 0 ? `${this.done} notes before the end` : 'The duet faded away');
      this.removePartner();
    }
    this.setPanel('');
    for (const d of this.discs) d.setVisible(false);
  }

  private removePartner() {
    if (!this.partner) return;
    this.group.remove(this.partner.object);
    this.partner = null;
  }

  private onNote(n: number) {
    if (!this.duet) return;
    if (this.seq[this.done] === n) {
      this.done++;
      this.bump = 0.35;
      this.playNote(n, true);
      if (this.done >= NOTE_COUNT) { this.endDuet(true); return; }
      this.setPanel('');
    } else {
      this.mistakes++;
      this.done = 0;
      this.playNote(n, false);
      this.game.hud.toast('WRONG NOTE', 'Back to the first note');
      this.setPanel('');
    }
  }

  busy(): boolean { return this.duet || this.applause > 0; }

  debug() {
    return { active: this.duet || this.applause > 0, visible: this.near, duet: this.duet, notes: this.done, left: Math.ceil(this.left), mistakes: this.mistakes };
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - PX, dz = cam.z - PZ;
    this.near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = this.near;
    if (!this.near) { if (this.duet) this.endDuet(false); else if (this.applause > 0) { this.applause = 0; this.removePartner(); } return; }
    if (this.applause > 0) {
      this.applause -= dt;
      if (this.partner) this.partner.update(dt);
      if (this.applause <= 0) this.removePartner();
      return;
    }
    const p = this.game.player.position;
    const distPiano = Math.hypot(p.x - PX, p.z - PZ);
    this.ring.set(PX, 0.05, PZ, 3.2 + Math.sin(this.game.time * 2.4) * 0.15);
    this.ring.setVisible(!this.duet);
    this.game.frameBlips.push(this.blip);

    if (!this.duet) {
      if (!this.game.player.vehicle && !this.game.dead && distPiano < 3.5) {
        (this.game as any).interact?.offer({
          id: 'piano-duet-start', x: PX, y: 1, z: PZ - 1.5, r: 3.5, priority: 4,
          label: `Play a duet at the square piano - ${PAY.job} dollars`,
          act: () => this.startDuet(),
        });
      }
      return;
    }
    // Live duet: stay put, on foot, near the piano.
    if (this.game.player.vehicle || this.game.dead || distPiano > 12) { this.endDuet(false); return; }
    this.left -= dt;
    if (this.left <= 0) { this.endDuet(false); return; }
    if (this.bump > 0) this.bump -= dt;
    if (this.partner) this.partner.update(dt);
    // One offer per note disc: the arbiter shows the nearest, hold 1 s plays it.
    for (let i = 0; i < NOTE_COUNT; i++) {
      const d = this.discs[i];
      d.setVisible(true);
      const isNext = this.seq[this.done] === i;
      d.set(this.noteX[i], 0.06, PZ - FRONT, isNext ? 0.55 + (this.bump > 0 ? 0.18 : Math.sin(this.game.time * 4) * 0.07) : 0.45);
      d.setColor(isNext ? 0xffffff : NOTE_COLS[i]);
      (this.game as any).interact?.offer({
        id: 'piano-duet-note-' + i, x: this.noteX[i], y: 0.6, z: PZ - FRONT, r: 1.1, priority: 4, hold: HOLD_SECS,
        label: `Hold to play ${NOTE_NAMES[i]}${isNext ? ' - next' : ''}`,
        act: () => this.onNote(i),
      });
    }
    let slots = '';
    for (let k = 0; k < NOTE_COUNT; k++) {
      const mark = k < this.done ? '[OK] ' : k === this.done ? '> ' : '  ';
      slots += mark + NOTE_NAMES[this.seq[k]] + (k < NOTE_COUNT - 1 ? '  ' : '');
    }
    this.setPanel(`PIANO DUET  ${Math.ceil(this.left)}s left\n${slots}\nHold a note disc for 1s - wrong note resets the count`);
  }

  dispose() {
    this.disposed = true;
    this.duet = false; this.applause = 0;
    this.removePartner();
    this.panel.remove();
    this.ring.remove();
    for (const d of this.discs) d.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).pianoDuet;
  }
}
