/**
 * S1687 - Telegraph Takedown: block the punch, own the counter.
 * Ring at (276, 392), 17:00-22:00, on foot. The fun is a telegraph - the rival
 * flashes a wind-up (red ring + raised punch) before every punch, and a block
 * inside the last 0.6 s opens a counter window. You read the wind-up instead
 * of mashing. Five counters knock the rival down. One interact.offer starts a
 * 4-minute bout; block and counter are tap offers too. At most 2 rival peds,
 * one ring mesh, one blip, 1 Hz scheduling check, camera > 300 m returns early.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 276, CZ = 392;
const NEAR = 300;
const RUN_SECONDS = 240;
const WINDUP = 1.2;          // seconds of telegraph before the punch lands
const BLOCK_WINDOW = 0.6;     // block only counts in the last 0.6 s of the wind-up
const COUNTER_WINDOW = 1.3;   // seconds after a good block to land the counter
const COUNTERS_TO_KO = 5;
const _c = new THREE.Color();

type Phase = 'idle' | 'windup' | 'counter' | 'ko';

function tinted(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = (g.attributes.position.count) * 3;
  const arr = new Float32Array(n);
  _c.set(hex);
  for (let i = 0; i < n; i += 3) { arr[i] = _c.r; arr[i + 1] = _c.g; arr[i + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class TelegraphTakedown implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: Phase = 'idle';
  private phaseT = 0;
  private timeLeft = 0;
  private counters = 0;
  private hitsTaken = 0;
  private bouts = 0;
  private wins = 0;
  private koT = 0;
  private nextPunchIn = 2;   // idle pause before the next wind-up is scheduled (1 Hz tick)
  private acc1Hz = 0;
  private prevH = -1;
  private useCityPeds = false;
  private cityPedCount = 0;
  private ringGeo: THREE.BufferGeometry | null = null;
  private telegraph!: InstHandle;
  private rivalRing!: InstHandle;
  private rival: CharacterModel | null = null;
  private corner: CharacterModel | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ff4040', size: 10 };

  constructor(private game: Game) {
    (game as any).telegraphTakedown = this;
    this.group.name = 'telegraph-takedown';
    this.game.gfx.scene.add(this.group);
    this.buildRing();
    props.add(this.group, 'stage', { x: CX - 14, z: CZ - 6, rotY: Math.PI / 2, text: 'FIGHT NIGHT', color: 0xff4040 });
    props.add(this.group, 'floodlight', { x: CX - 9, z: CZ + 8 });
    props.add(this.group, 'floodlight', { x: CX + 9, z: CZ + 8 });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 8.5, text: 'FIGHT', color: 0xff4040 });
    props.add(this.group, 'lamp', { x: CX + 11, z: CZ - 7 });
    props.add(this.group, 'crates', { x: CX - 12, z: CZ + 9, rotY: 0.4 });
    props.add(this.group, 'bench', { x: CX + 11, z: CZ + 10, rotY: -Math.PI / 2 });
    props.add(this.group, 'barrier', { x: CX - 12, z: CZ + 2, color: 0xff4040 });

    this.rival = new CharacterModel(MODELS.man);
    this.rival.applyLook(randomLook('gang', false, () => 0.31));
    this.rival.object.position.set(CX + 2.2, 0, CZ);
    this.rival.whenReady.then(() => { try { this.rival?.play('idle', 0); } catch { /* gone */ } }).catch(() => {});
    this.group.add(this.rival.object);
    this.corner = new CharacterModel(MODELS.woman);
    this.corner.applyLook(randomLook('casual', true, () => 0.57));
    this.corner.object.position.set(CX - 4.6, 0, CZ + 3.4);
    this.corner.object.rotation.y = Math.PI / 4;
    this.corner.whenReady.then(() => { try { this.corner?.play('idle', 0); } catch { /* gone */ } }).catch(() => {});
    this.group.add(this.corner.object);

    this.telegraph = inst.add('ring', { x: CX + 2.2, y: 0.07, z: CZ, scale: 1.4, color: 0xff4040, owner: this.group });
    this.rivalRing = inst.add('ringThin', { x: CX, y: 0.07, z: CZ, scale: 4.2, color: 0xffd23f, owner: this.group });

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private buildRing() {
    const parts: THREE.BufferGeometry[] = [];
    const deck = new THREE.BoxGeometry(8.4, 0.22, 8.4); deck.translate(CX, 0.11, CZ); parts.push(tinted(deck, 0x8a2f2f));
    const apron = new THREE.BoxGeometry(9.2, 0.1, 9.2); apron.translate(CX, 0.05, CZ); parts.push(tinted(apron, 0x2a2d33));
    const canvas = new THREE.BoxGeometry(6.4, 0.06, 6.4); canvas.translate(CX, 0.26, CZ); parts.push(tinted(canvas, 0xd8d2c4));
    const crease = new THREE.BoxGeometry(6.4, 0.02, 0.3); crease.translate(CX, 0.3, CZ); parts.push(tinted(crease, 0xff4040));
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const post = new THREE.BoxGeometry(0.22, 1.25, 0.22); post.translate(CX + sx * 3.8, 0.85, CZ + sz * 3.8); parts.push(tinted(post, 0xc8ccd4));
      const cap = new THREE.BoxGeometry(0.34, 0.12, 0.34); cap.translate(CX + sx * 3.8, 1.5, CZ + sz * 3.8); parts.push(tinted(cap, 0xff4040));
    }
    const ropeH = new THREE.BoxGeometry(7.8, 0.1, 0.1); ropeH.translate(CX, 1.35, CZ - 3.8); parts.push(tinted(ropeH, 0xff4040));
    const ropeH2 = ropeH.clone(); ropeH2.translate(0, 0, 7.6); parts.push(tinted(ropeH2, 0xff4040));
    const ropeV = new THREE.BoxGeometry(0.1, 0.1, 7.8); ropeV.translate(CX - 3.8, 1.35, CZ); parts.push(tinted(ropeV, 0x35d6ff));
    const ropeV2 = ropeV.clone(); ropeV2.translate(7.6, 0, 0); parts.push(tinted(ropeV2, 0x35d6ff));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.ringGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.receiveShadow = true; mesh.castShadow = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 17 && h < 22; }
  busy(): boolean { return this.active; }

  private snd(path: string, vol: number) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 1.2, CZ) }); } catch { /* optional */ }
  }

  start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.openHours()) { this.game.hud.toast('FIGHT NIGHT CLOSED', 'The ring runs 17:00-22:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('GET OUT FIRST', 'Step out of the vehicle to fight on foot'); return; }
    this.active = true; this.phase = 'idle'; this.phaseT = 0;
    this.timeLeft = RUN_SECONDS; this.counters = 0; this.hitsTaken = 0;
    this.nextPunchIn = 2; this.acc1Hz = 0; this.bouts++;
    this.placeRivals();
    this.game.bus.emit('mission', { kind: 'start', id: 'telegraph-takedown', text: 'Block the wind-up, then counter - 5 counters to knock him down' });
    this.game.hud.toast('FIGHT NIGHT', 'Watch the red ring - block inside 0.6 seconds, then counter');
    this.snd('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  stop() { if (this.active) this.end(false, 'Bout called off'); }

  private placeRivals() {
    if (this.rival) { this.rival.object.position.set(CX + 2.2, 0, CZ); this.rival.object.rotation.y = -Math.PI / 2; }
    if (this.corner) { this.corner.object.position.set(CX - 4.6, 0, CZ + 3.4); this.corner.object.rotation.y = Math.PI / 4; }
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.phase = 'idle'; this.phaseT = 0;
    this.setHud('');
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'telegraph takedown knockdown' });
      this.game.hud.toast('KNOCKDOWN!', `${PAY.gig} dollars - rival down, five clean counters`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'telegraph-takedown' });
      try { this.rival?.play('die', 0.1, true); } catch { /* gone */ }
    } else {
      this.game.hud.toast('FIGHT OVER', why);
      this.game.bus.emit('mission', { kind: 'fail', id: 'telegraph-takedown' });
      try { this.rival?.play('idle', 0.15); } catch { /* gone */ }
    }
  }

  private beginWindup() {
    this.phase = 'windup'; this.phaseT = WINDUP;
    try { this.rival?.play('punch', 0.05, true); } catch { /* gone */ }
    this.snd('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.4);
  }

  private onBlock() {
    if (!this.active || this.phase !== 'windup' || this.phaseT > BLOCK_WINDOW) return;
    this.phase = 'counter'; this.phaseT = COUNTER_WINDOW;
    this.game.hud.toast('BLOCKED!', 'Now counter - tap before the window shuts');
    this.snd('/assets/audio/kenney-impact-sounds/impactPunch_medium_001.ogg', 0.5);
  }

  private onCounter() {
    if (!this.active || this.phase !== 'counter') return;
    this.counters++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'telegraph counter' });
    this.snd('/assets/audio/kenney-impact-sounds/impactPunch_heavy_001.ogg', 0.65);
    try { this.rival?.play('hit', 0.05, true); } catch { /* gone */ }
    try { this.corner?.play('punch', 0.05, true); } catch { /* gone */ }
    if (this.counters >= COUNTERS_TO_KO) { this.phase = 'ko'; this.koT = 1.6; this.end(true, ''); return; }
    this.game.hud.toast(`COUNTER ${this.counters}/${COUNTERS_TO_KO}`, `+${PAY.job} dollars - ${COUNTERS_TO_KO - this.counters} to go`);
    this.phase = 'idle'; this.phaseT = 0; this.nextPunchIn = 1.4 + Math.random() * 0.8;
  }

  private onHitTaken() {
    this.hitsTaken++;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('PUNCH LANDED!', '10 seconds lost - watch the red ring next time');
    this.snd('/assets/audio/kenney-impact-sounds/impactPunch_heavy_002.ogg', 0.65);
    try { this.rival?.play('hit', 0.05, true); } catch { /* gone */ }
    this.phase = 'idle'; this.phaseT = 0; this.nextPunchIn = 1.6 + Math.random() * 1.0;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  /** 1 Hz: city-ped presence + idle punch scheduling. Never throws, cheap. */
  private tick1Hz() {
    const peds: { position?: THREE.Vector3 }[] | undefined = (this.game as any).pedestrians?.peds;
    this.cityPedCount = peds?.length ?? 0;
    this.useCityPeds = this.cityPedCount > 0;
    if (!this.active || this.phase !== 'idle') return;
    if (this.nextPunchIn > 0) { this.nextPunchIn -= 1; return; }
    // Only throw while the player is in the ring area and on foot.
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 144) { this.nextPunchIn = 1; return; }
    this.beginWindup();
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.rivalRing.setVisible(true);
    this.telegraph.setVisible(this.active && (this.phase === 'windup' || this.phase === 'counter'));

    this.acc1Hz += dt;
    if (this.acc1Hz >= 1) { this.acc1Hz = 0; this.tick1Hz(); }

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const inRing = onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144;

    if (!this.active) {
      if (this.openHours() && inRing) {
        (this.game as any).interact?.offer({
          id: 'telegraph-takedown-start', x: CX, y: 1, z: CZ, r: 12, priority: 3,
          label: `Fight - 5 counters, ${PAY.job} each, ${PAY.gig} for the knockdown`,
          act: () => this.start(),
        });
        this.setHud(`FIGHT NIGHT 17:00-22:00 - block the wind-up, counter, knock him down (${PAY.job} per counter)`);
      } else this.setHud('');
      if (this.rival) this.rival.update(dt);
      if (this.corner) this.corner.update(dt);
      return;
    }

    this.game.frameBlips.push(this.blip);
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'Time up - the rival is still standing'); return; }

    // Face the player, keep the corner man in the corner.
    if (this.rival) {
      const r = this.rival.object;
      r.rotation.y = Math.atan2(CX + 2.2 - p.x, CZ - p.z);
      this.rival.update(dt);
    }
    if (this.corner) this.corner.update(dt);

    switch (this.phase) {
      case 'windup': {
        this.phaseT -= dt;
        const pulse = 1.2 + Math.max(0, (BLOCK_WINDOW - this.phaseT)) * 0.5;
        this.telegraph.set(CX + 2.2, 0.07, CZ, 1.4 + (WINDUP - this.phaseT) * 0.25);
        this.telegraph.setColor(this.phaseT <= BLOCK_WINDOW ? 0x00ff88 : 0xff4040);
        void pulse;
        if (inRing) {
          (this.game as any).interact?.offer({
            id: 'telegraph-takedown-block', x: CX + 2.2, y: 1, z: CZ, r: 6, priority: 5,
            label: this.phaseT <= BLOCK_WINDOW ? 'BLOCK NOW!' : 'Block...',
            act: () => this.onBlock(),
          });
        }
        if (this.phaseT <= 0) this.onHitTaken();
        break;
      }
      case 'counter': {
        this.phaseT -= dt;
        this.telegraph.set(CX + 2.2, 0.07, CZ, 2.1);
        this.telegraph.setColor(0x00ff88);
        if (inRing) {
          (this.game as any).interact?.offer({
            id: 'telegraph-takedown-counter', x: CX + 2.2, y: 1, z: CZ, r: 6, priority: 5,
            label: `COUNTER! (${this.counters}/${COUNTERS_TO_KO})`,
            act: () => this.onCounter(),
          });
        }
        if (this.phaseT <= 0) { this.phase = 'idle'; this.nextPunchIn = 1.2; }
        break;
      }
      case 'idle':
        this.setHud(`FIGHT ${this.counters}/${COUNTERS_TO_KO} counters - ${Math.ceil(this.timeLeft)}s left - wait for the red wind-up`);
        break;
      default:
        break;
    }
    if (this.phase === 'windup' || this.phase === 'counter') {
      const verb = this.phase === 'windup' ? (this.phaseT <= BLOCK_WINDOW ? 'BLOCK NOW!' : 'WIND-UP - get ready to block...') : 'COUNTER NOW!';
      this.setHud(`FIGHT ${this.counters}/${COUNTERS_TO_KO} - ${Math.ceil(this.timeLeft)}s - ${verb}`);
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, phase: this.phase,
      counters: this.counters, hitsTaken: this.hitsTaken,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), bouts: this.bouts, wins: this.wins,
      open: this.openHours(), useCityPeds: this.useCityPeds, cityPedCount: this.cityPedCount,
      rivals: (this.rival ? 1 : 0) + (this.corner ? 1 : 0),
    };
  }

  dispose() {
    this.disposed = true; this.active = false; this.phase = 'idle';
    this.rival = null; this.corner = null;
    this.telegraph.remove(); this.rivalRing.remove();
    this.ringGeo?.dispose(); this.ringGeo = null;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).telegraphTakedown;
  }
}
