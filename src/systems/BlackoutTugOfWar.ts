import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// Sidewalk strip 11 m east of the x=246 road: the rope runs north-south along
// x=257, centred 20 m south of the z=-164 road so stall and rope stay off it.
const CX = 257, CZ = -144;
const RX = 257; // rope line x
const STALL = { x: 258.5, z: -144 };
const NEAR = 300;
const GOAL = 3, TIME_LIMIT = 180;

export class BlackoutTugOfWar implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // stall, rope, crew: only while a run is live
  private startRing!: InstHandle;
  private midRing!: InstHandle;
  private playerRing!: InstHandle;
  private rivalRing!: InstHandle;
  private blip: Blip = { x: STALL.x, z: STALL.z, color: '#ff4d5e', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private offset = 0; // metres won: +3 = player side wins, -3 = rival side wins
  private timeLeft = TIME_LIMIT;
  private wins = 0;
  private acc = 0; // 1 Hz tick accumulator
  private shoutCd = 2; // seconds (in 1 Hz ticks) until the next shout
  private shoutKind: 'ours' | 'rival' | '' = '';
  private shoutTicks = 0; // 1 Hz ticks left in the current shout window
  private lastShownOffset = 99;
  private lastShownLean = false;
  private ropeLine: THREE.Line | null = null;
  private ropeGeo: THREE.BufferGeometry | null = null;
  private lampMat!: THREE.MeshStandardMaterial;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private peds: CharacterModel[] = []; // first 5 = player crew (south), next 5 = rival crew (north)

  constructor(private game: Game) {
    (game as any).blackoutTugOfWar = this;
    this.group.name = 'blackout-tug-of-war';
    this.runGroup.name = 'blackout-tug-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.build();
    this.makePeds();
    this.startRing = inst.add('ring', { x: STALL.x, y: 0.08, z: STALL.z, scale: 2.5, color: 0xff4d5e, owner: this.group });
    this.midRing = inst.add('ring', { x: RX, y: 0.06, z: CZ, scale: 1.6, color: 0xffd23f, owner: this.group });
    this.playerRing = inst.add('ring', { x: RX, y: 0.06, z: CZ + 10, scale: 1.2, color: 0x35e0ff, owner: this.group });
    this.rivalRing = inst.add('ring', { x: RX, y: 0.06, z: CZ - 10, scale: 1.2, color: 0xff4d5e, owner: this.group });
    this.midRing.setVisible(false); this.playerRing.setVisible(false); this.rivalRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 22 || h < 2;
  }

  private playerEnd(): number { return CZ + 10 + this.offset; }
  private rivalEnd(): number { return CZ - 10 + this.offset; }

  private build() {
    // At rest: one TUG sign on the pavement and one ring only. Everything
    // below (stall, crates, bench, cones, lamp, rope) is run-only.
    props.add(this.group, 'sign', { x: STALL.x, z: STALL.z, rotY: -Math.PI / 2, text: 'TUG', color: 0xff4d5e });
    props.add(this.runGroup, 'stall', { x: STALL.x, z: STALL.z, rotY: -Math.PI / 2, text: 'PULL CREW', color: 0xff4d5e });
    props.add(this.runGroup, 'lamp', { x: 258.5, z: -135 });
    props.add(this.runGroup, 'neon', { x: 258.5, y: 4.2, z: -153, text: 'PULL', color: 0xff4d5e });
    props.add(this.runGroup, 'crates', { x: 259.5, z: -138, rotY: 0.3, color: 0xff4d5e });
    props.add(this.runGroup, 'crates', { x: 259, z: -150, rotY: -0.25 });
    props.add(this.runGroup, 'barrels', { x: 259.5, z: -147, rotY: 0.2 });
    props.add(this.runGroup, 'bench', { x: 259, z: -141, rotY: -0.4 });
    props.add(this.runGroup, 'cones', { x: 256, z: -140, rotY: 0.2 });
    // Blackout lamp: our own unique material so the blackout can kill it. The
    // neon above stays lit - in the dark it is the only light on the strip.
    this.lampMat = mats.unique({ color: 0x1a1a1a, emissive: 0xffc36b, emissiveIntensity: 1.4, roughness: 0.4 });
    this.myMats.push(this.lampMat);
    const lampGeo = new THREE.BoxGeometry(0.5, 0.25, 2.4); this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(RX, 4.1, CZ); lamp.castShadow = false; lamp.userData.noBatch = true;
    this.runGroup.add(lamp);
    const poleGeo = new THREE.CylinderGeometry(0.1, 0.1, 4.1, 6); this.myGeos.push(poleGeo);
    const pole = new THREE.Mesh(poleGeo, mats.std({ color: 0x39424a, roughness: 0.5, metalness: 0.7 }));
    pole.position.set(RX, 2.05, CZ - 1.4); pole.castShadow = false;
    this.runGroup.add(pole);
    // One rope line, sagging slightly, drawn between the two crew ends.
    const ropeGeo = new THREE.BufferGeometry();
    ropeGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    this.myGeos.push(ropeGeo); this.ropeGeo = ropeGeo;
    this.ropeLine = new THREE.Line(ropeGeo, mats.basic({ color: 0xd8c9a3 }));
    this.ropeLine.frustumCulled = false; this.ropeLine.castShadow = false;
    this.runGroup.add(this.ropeLine);
    this.updateRope();
  }

  private makePeds() {
    for (let i = 0; i < 10; i++) {
      try {
        const ours = i < 5;
        const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
        m.applyLook(randomLook(ours ? 'worker' : 'gang', i % 2 === 1, () => 0.21 + i * 0.07));
        m.object.rotation.y = ours ? Math.PI : 0; // player crew faces the rope (north), rivals face south
        m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
        m.object.visible = false; // crew only while a run is live
        this.group.add(m.object);
        this.peds.push(m);
      } catch { /* crew is dressing only */ }
    }
    this.layoutPeds();
  }

  private layoutPeds() {
    for (let i = 0; i < this.peds.length; i++) {
      const m = this.peds[i];
      const ours = i < 5, k = ours ? i : i - 5;
      const z = ours ? this.playerEnd() + 1.3 + k * 1.5 : this.rivalEnd() - 1.3 - k * 1.5;
      m.object.position.set(RX + (k % 2 === 0 ? 0.35 : -0.35), 0, z);
    }
  }

  private updateRope() {
    if (!this.ropeGeo) return;
    const a = this.ropeGeo.attributes.position as THREE.BufferAttribute;
    a.setXYZ(0, RX, 0.9, this.playerEnd());
    a.setXYZ(1, RX, 0.9, this.rivalEnd());
    a.needsUpdate = true;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private playSound(file: string, volume: number, atPlayer = false, folder = 'kenney-interface-sounds') {
    try {
      const opts: Record<string, unknown> = { volume };
      if (atPlayer) opts.position = this.game.player.position;
      else opts.position = new THREE.Vector3(RX, 1, CZ);
      (this.game as any).audio?.play(`/assets/audio/${folder}/${file}`, opts);
    } catch { /* audio optional */ }
  }

  start() {
    if (this.disposed || this.active || this.game.dead) return;
    this.active = true;
    this.offset = 0; this.timeLeft = TIME_LIMIT;
    this.shoutCd = 2; this.shoutKind = ''; this.shoutTicks = 0; this.acc = 0;
    this.lastShownOffset = 99;
    this.runGroup.visible = true;
    this.midRing.setVisible(true);
    for (const m of this.peds) m.object.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'blackout-tug', text: 'Blackout tug: pull on the HIGH shout, never the low one. Win 3 metres in 3 minutes' });
    this.game.hud.toast('BLACKOUT TUG', 'High shout = PULL now. Low shout = rivals heave - do not pull.');
    this.playSound('bong_001.ogg', 0.55);
  }

  private pull() {
    if (!this.active || this.game.dead || this.game.player.vehicle) return;
    if (this.shoutKind === 'ours') {
      this.offset = Math.min(GOAL, this.offset + 0.55);
      this.shoutKind = ''; this.shoutTicks = 0; this.shoutCd = 3 + Math.floor(Math.random() * 3); // one pull a shout, and it does not count as missed
      this.game.hud.toast('PULLED ON THE SHOUT', `+0.55 m - ${this.offset.toFixed(1)} m won`);
      this.playSound('confirmation_001.ogg', 0.6, true);
      if (this.offset >= GOAL) this.finish(true);
    } else {
      // Wrong pull: no shout, or the rival's low shout. The rivals win a metre and you lose time.
      this.offset = Math.max(-GOAL, this.offset - 0.5);
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('WRONG PULL', '-0.5 m and -10 s - pull only on the HIGH shout');
      this.playSound('error_001.ogg', 0.6, true);
      if (this.offset <= -GOAL) this.finish(false);
    }
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.shoutKind = ''; this.shoutTicks = 0;
    this.runGroup.visible = false;
    this.midRing.setVisible(false); this.playerRing.setVisible(false); this.rivalRing.setVisible(false);
    for (const m of this.peds) m.object.visible = false;
    if (ok) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'blackout tug - 3 metres in the dark' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'blackout-tug', text: 'Blackout tug won - 3 metres pulled by ear' });
      this.game.hud.toast('BLACKOUT TUG WON', `+${PAY.gig} dollars - three metres, by ear`);
      try { this.game.wanted?.addHeat?.(8); } catch { /* heat optional */ }
      this.playSound('confirmation_002.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'blackout-tug', text: `Blackout tug lost at ${this.offset.toFixed(1)} m` });
      this.game.hud.toast('BLACKOUT TUG LOST', `The rivals took the rope at ${this.offset.toFixed(1)} m`);
      this.playSound('back_001.ogg', 0.5);
    }
    this.setHud('');
  }

  stop() { if (this.active) this.finish(false); }
  busy(): boolean { return this.active; }

  private shoutTick() {
    // 1 Hz: schedule shouts, run out windows, apply miss / rival-heave costs.
    if (!this.active) return;
    this.timeLeft = Math.max(0, this.timeLeft - 1);
    if (this.timeLeft <= 0) { this.finish(false); return; }
    if (this.shoutKind) {
      this.shoutTicks--;
      if (this.shoutTicks <= 0) {
        if (this.shoutKind === 'ours') {
          // Shout missed: the crew waited on you, the rivals gained ground.
          this.offset = Math.max(-GOAL, this.offset - 0.3);
          this.timeLeft = Math.max(0, this.timeLeft - 10);
          this.game.hud.toast('SHOUT MISSED', '-0.3 m and -10 s - be ready when the crew calls');
          this.playSound('lowDown.ogg', 0.45, true, 'kenney-digital-audio');
          if (this.offset <= -GOAL) { this.finish(false); return; }
        } else {
          this.offset = Math.max(-GOAL, this.offset - 0.2); // rivals heaved while you held
          if (this.offset <= -GOAL) { this.finish(false); return; }
        }
        this.shoutKind = ''; this.shoutCd = 3 + Math.floor(Math.random() * 3);
      }
      return;
    }
    this.shoutCd--;
    if (this.shoutCd <= 0) {
      const ours = Math.random() < 0.55;
      this.shoutKind = ours ? 'ours' : 'rival';
      this.shoutTicks = ours ? 3 : 2;
      // High tone = our crew calls PULL. Low tone = the rivals heave. No text
      // cue: the ear is the instrument, the crew lean is the only tell.
      this.playSound(ours ? 'highUp.ogg' : 'lowDown.ogg', 0.65, false, 'kenney-digital-audio');
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camDist2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = camDist2 < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    const p = this.game.player.position;
    const open = this.openHours();
    const night = this.game.gfx.timeOfDay >= 19 || this.game.gfx.timeOfDay < 5;
    // Blackout: the strip lamp dies in the run (and at night the neon carries it).
    this.lampMat.emissiveIntensity = this.active ? 0.03 : night ? 0.35 : 1.4;
    this.midRing.set(RX, 0.06, CZ + this.offset, this.active ? 1.7 + Math.sin(this.game.time * 4) * 0.15 : 1.6);

    if (!this.active) {
      this.startRing.set(STALL.x, 0.08, STALL.z, 2.5 + Math.sin(this.game.time * 3) * 0.15);
      this.midRing.setVisible(false); this.playerRing.setVisible(false); this.rivalRing.setVisible(false);
      this.blip.x = STALL.x; this.blip.z = STALL.z; this.blip.color = open ? '#ff4d5e' : '#888888'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && open && !this.game.player.vehicle && (p.x - STALL.x) ** 2 + (p.z - STALL.z) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'blackout-tug-start', x: STALL.x, y: 1, z: STALL.z, r: 7, priority: 4,
          label: `Join the blackout tug - win 3 m for ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 1600) {
        this.setHud(open
          ? 'BLACKOUT TUG - lights out 22:00-02:00 - pull on the HIGH shout, win 3 m'
          : `BLACKOUT TUG - lights go out 22:00-02:00 (now ${Math.floor(this.game.gfx.timeOfDay)}:00) - the neon still burns`);
      } else this.setHud('');
      return;
    }

    // Live tug: 1 Hz shout logic, then rope / crew follow the offset.
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.shoutTick(); if (!this.active) return; }
    if (this.game.dead || this.game.player.vehicle) { this.finish(false); return; }
    if (Math.abs(this.offset - this.lastShownOffset) > 0.001) {
      this.lastShownOffset = this.offset;
      this.layoutPeds(); this.updateRope();
      this.playerRing.set(RX, 0.06, this.playerEnd(), 1.3);
      this.rivalRing.set(RX, 0.06, this.rivalEnd(), 1.3);
    }
    // Crew lean into the rope while a shout window is open (no marker: just bodies).
    const leaning = this.shoutKind !== '';
    if (leaning !== this.lastShownLean) {
      this.lastShownLean = leaning;
      for (let i = 0; i < this.peds.length; i++) {
        this.peds[i].object.rotation.x = leaning ? (i < 5 ? 0.22 : -0.22) : 0;
      }
    }
    if (camDist2 < 120 * 120) for (const m of this.peds) { try { m.update(dt); } catch { /* anim optional */ } }
    this.blip.x = RX; this.blip.z = this.playerEnd(); this.blip.color = '#ff4d5e'; this.blip.size = 11;
    this.game.frameBlips.push(this.blip);
    if (!this.game.dead && !this.game.player.vehicle && (p.x - RX) ** 2 + (p.z - this.playerEnd()) ** 2 < 25) {
      (this.game as any).interact?.offer({
        id: 'blackout-tug-pull', x: RX, y: 1, z: this.playerEnd(), r: 5, priority: 7,
        label: 'PULL THE ROPE',
        act: () => this.pull(),
      });
    }
    // No shout state on the HUD: the ear is the instrument.
    this.setHud(`BLACKOUT TUG ${this.offset >= 0 ? '+' : ''}${this.offset.toFixed(1)}m / 3m - ${Math.max(0, Math.ceil(this.timeLeft))}s - LISTEN`);
  }

  debug() {
    const cityPeds = (this.game as any).pedestrians?.peds?.length ?? 0;
    const weather = (this.game as any).weather;
    return {
      active: this.active, visible: this.group.visible, offset: Math.round(this.offset * 10) / 10,
      timeLeft: Math.round(this.timeLeft), shout: this.shoutKind || 'none', shoutTicks: this.shoutTicks,
      wins: this.wins, open: this.openHours(), localPeds: this.peds.length, cityPeds,
      raining: weather?.raining === true, hasWeather: !!weather, hasHud: !!this.game.hud, x: CX, z: CZ,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.startRing?.remove(); this.midRing?.remove(); this.playerRing?.remove(); this.rivalRing?.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).blackoutTugOfWar;
  }
}
