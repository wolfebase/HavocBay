import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -103, CZ = -180; // in the midtown park around -123,-205 (east props stay off the x = -82 road)
const NEAR = 260;
const RING_R = 6.2;
const ROUNDS = 5;
const FIGHT_LEN = 240;
const WINDOW = 0.8;

const _v = new THREE.Vector3();

type Phase = 'idle' | 'circle' | 'telegraph' | 'counter' | 'struck' | 'done';
interface Telegraph { name: string; src: string; rate: number; vol: number; }

const TELEGRAPHS: Telegraph[] = [
  { name: 'HIGH HOOK', src: '/assets/audio/kenney-impact-sounds/impactPunch_medium_000.ogg', rate: 1.35, vol: 0.7 },
  { name: 'LOW BODY', src: '/assets/audio/kenney-impact-sounds/impactPunch_heavy_001.ogg', rate: 0.75, vol: 0.75 },
  { name: 'LEFT JAB', src: '/assets/audio/kenney-interface-sounds/bong_001.ogg', rate: 1.6, vol: 0.6 },
  { name: 'RIGHT CROSS', src: '/assets/audio/kenney-impact-sounds/impactPunch_heavy_002.ogg', rate: 1.0, vol: 0.75 },
  { name: 'LUNGE', src: '/assets/audio/kenney-impact-sounds/impactPunch_heavy_003.ogg', rate: 1.4, vol: 0.8 },
];

export class NoLookBrawler implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ropes = new THREE.Group();
  private ring: InstHandle;
  private geos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private phase: Phase = 'idle';
  private round = 1;
  private counters = 0;
  private hits = 0;
  private remaining = FIGHT_LEN;
  private phaseT = 0;
  private circleDur = 6;
  private stepT = 0;
  private angle = 0;
  private visibleNow = false;
  private crowd = 0;
  private hzAcc = 0;
  private opp: CharacterModel | null = null;
  private ox = CX + 2.6; private oz = CZ;

  constructor(private game: Game) {
    (game as any).noLookBrawler = this;
    this.group.name = 'no-look-brawler';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: RING_R, color: 0x8a8f96, owner: this.group });
    this.makeOpponent();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    // Trodden ground where the platform stood: darker than the grass,
    // uneven edge, no straight line.
    const discGeo = new THREE.CircleGeometry(RING_R, 28);
    discGeo.rotateX(-Math.PI / 2);
    const pos = discGeo.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      const r = Math.hypot(x, z);
      if (r > RING_R * 0.85) {
        const a = Math.atan2(z, x);
        const k = 1 + 0.07 * Math.sin(a * 5 + 1.3) + 0.04 * Math.cos(a * 9);
        pos.setX(i, x * k); pos.setZ(i, z * k);
      }
    }
    discGeo.computeVertexNormals();
    this.geos.push(discGeo);
    const disc = new THREE.Mesh(discGeo, mats.std({ color: 0x6f7f4a, roughness: 1 }));
    disc.position.set(CX, 0.03, CZ); disc.castShadow = false; disc.receiveShadow = true;
    disc.matrixAutoUpdate = false; disc.updateMatrix();
    this.group.add(disc);
    // Run only: corner posts and ropes round the ring, plus round ticks.
    this.ropes.name = 'no-look-ropes';
    const ropeParts: THREE.BufferGeometry[] = [];
    const R = RING_R + 0.6;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const post = new THREE.CylinderGeometry(0.06, 0.07, 1.05, 8).toNonIndexed();
      post.translate(CX + Math.cos(a) * R, 0.52, CZ + Math.sin(a) * R);
      ropeParts.push(post);
      const mid = a + Math.PI / 8;
      const rope = new THREE.CylinderGeometry(0.04, 0.04, 2 * R * Math.sin(Math.PI / 8), 6).toNonIndexed();
      rope.rotateZ(Math.PI / 2); rope.rotateY(-(mid + Math.PI / 2));
      rope.translate(CX + Math.cos(mid) * R, 0.95, CZ + Math.sin(mid) * R);
      ropeParts.push(rope);
    }
    const ropeGeo = mergeGeometries(ropeParts, false);
    ropeParts.forEach((g) => g.dispose());
    if (ropeGeo) {
      this.geos.push(ropeGeo);
      const m = new THREE.Mesh(ropeGeo, mats.std({ color: 0x8a2f2f, roughness: 0.9 }));
      m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix();
      this.ropes.add(m);
    }
    const ticks: THREE.BufferGeometry[] = [];
    for (let i = 0; i < ROUNDS; i++) {
      const g = new THREE.BoxGeometry(0.5, 0.08, 0.3).toNonIndexed();
      g.translate(CX - 2 + i * 1.0, 0.06, CZ + RING_R - 0.7);
      ticks.push(g);
    }
    const tickGeo = mergeGeometries(ticks, false);
    ticks.forEach((g) => g.dispose());
    if (tickGeo) {
      this.geos.push(tickGeo);
      const m = new THREE.Mesh(tickGeo, mats.basic({ color: 0xffd23f }));
      m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix();
      this.ropes.add(m);
    }
    this.ropes.visible = false;
    this.group.add(this.ropes);
    props.add(this.group, 'bench', { x: CX, z: CZ - 9.5, rotY: 0, color: 0x8a6238 });
  }

  private makeOpponent() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('gang', false, () => 0.41));
    m.object.position.set(this.ox, 0, this.oz);
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
    this.opp = m;
  }

  busy() { return this.phase !== 'idle' && this.phase !== 'done'; }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 17 && h < 23; }

  start() { if (!this.disposed && this.phase === 'idle') this.beginFight(); }

  stop() {
    this.phase = 'idle'; this.phaseT = 0; this.counters = 0; this.hits = 0;
    this.remaining = FIGHT_LEN; this.setHud('');
    this.ropes.visible = false;
    if (this.opp?.ready) this.opp.play('idle', 0.15);
  }

  private async tryStart() {
    if (this.disposed || this.phase !== 'idle' || !this.open()) return;
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      let pick: unknown;
      try {
        pick = await dlg.play([
          { who: 'Brawler', text: 'Eyes shut, friend. You hear me coming, or you eat it. Five rounds, no peeking.' },
          { who: 'player', text: 'What is in it for me?', choice: [{ label: 'Fight blindfolded', value: 'yes' }, { label: 'Not now', value: 'no' }] },
        ]);
      } catch { pick = 'yes'; }
      if (this.disposed || pick === 'no' || this.phase !== 'idle') return;
    }
    this.beginFight();
  }

  private beginFight() {
    this.ropes.visible = true;
    this.phase = 'circle'; this.round = 1; this.counters = 0; this.hits = 0;
    this.remaining = FIGHT_LEN; this.phaseT = 0; this.circleDur = 5.5;
    this.game.hud.toast('NO-LOOK BRAWLER', 'Eyes shut - listen for the cue, dodge, then counter. 5 rounds');
    this.game.bus.emit('mission', { kind: 'start', id: 'no-look-brawler', text: 'No-look brawler - 5 rounds' });
    this.playSound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5, 1.0);
  }

  private playSound(src: string, vol: number, rate: number) {
    try {
      _v.set(this.ox, 1.2, this.oz);
      (this.game as any).audio?.play(src, { volume: vol, position: _v, rate });
    } catch { /* audio optional */ }
  }

  private addHeat(h: number) {
    try { this.game.wanted?.addHeat(h); } catch { /* wanted optional */ }
  }

  private dodge() {
    if (this.phase !== 'telegraph') return;
    this.phase = 'counter'; this.phaseT = WINDOW;
    this.playSound('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.55, 1.8);
    this.game.hud.toast('DODGED!', 'Counter now!');
  }

  private counter() {
    if (this.phase !== 'counter') return;
    this.counters++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'no-look counter' });
    this.game.hud.toast('COUNTER!', `+${PAY.job} dollars - round ${this.round} read`);
    this.playSound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6, 1.1);
    if (this.opp?.ready) this.opp.play('punch', 0.05, true);
    this.phase = 'struck'; this.phaseT = 0.7;
  }

  private nextRound() {
    if (this.round >= ROUNDS) { this.finish(); return; }
    this.round++;
    this.phase = 'circle'; this.phaseT = 0;
    this.circleDur = 5.5 + this.round * 1.1;
  }

  private missedDodge() {
    this.hits++;
    this.remaining -= 10;
    this.addHeat(10);
    this.game.hud.toast('LANDED!', '-10 seconds - heat rising');
    this.playSound('/assets/audio/kenney-impact-sounds/impactPunch_heavy_000.ogg', 0.7, 0.9);
    if (this.opp?.ready) this.opp.play('punch', 0.05, true);
    if (this.remaining <= 0) { this.finish(); return; }
    this.phase = 'struck'; this.phaseT = 0.7;
  }

  private finish() {
    this.phase = 'done'; this.phaseT = 0;
    if (this.counters >= ROUNDS) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'no-look brawler - all 5 counters' });
      this.game.hud.toast('GIG BANKED!', `All 5 read - +${PAY.gig} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'no-look-brawler', text: 'All 5 telegraphs countered' });
    } else if (this.counters >= 3) {
      this.game.hud.toast('FIGHT DONE', `${this.counters}/5 counters - gig needs all 5`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'no-look-brawler', text: `${this.counters}/5 counters` });
    } else {
      this.game.hud.toast('BEATEN', `${this.counters}/5 counters - listen for the cue`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'no-look-brawler', text: 'Too many telegraphs missed' });
    }
    window.setTimeout(() => { if (!this.disposed && this.phase === 'done') this.stop(); }, 6000);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private crowdTick() {
    const peds: { position?: THREE.Vector3 }[] = (this.game as any).pedestrians?.peds ?? [];
    let near = 0;
    for (let i = 0; i < peds.length; i++) {
      const pos = peds[i]?.position;
      if (pos && (pos.x - CX) ** 2 + (pos.z - CZ) ** 2 < 256) near++;
    }
    this.crowd = near;
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near; this.visibleNow = near;
    if (!near) { if (this.phase !== 'idle' && this.phase !== 'done') this.stop(); this.setHud(''); return; }
    this.blip.color = this.open() ? '#ffd23f' : '#888888';
    this.game.frameBlips.push(this.blip);

    const p = this.game.player.position;
    const distSq = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    const onFoot = !this.game.player.vehicle && !(this.game as any).dead;
    const interact = (this.game as any).interact;

    this.hzAcc += d;
    if (this.hzAcc >= 1) { this.hzAcc = 0; this.crowdTick(); }

    if (this.phase !== 'idle' && this.phase !== 'done') {
      this.remaining -= d;
      if (this.remaining <= 0) { this.remaining = 0; this.finish(); }
      else if (!onFoot || distSq > 100) {
        this.game.hud.toast('FIGHT OVER', 'You left the ring');
        this.game.bus.emit('mission', { kind: 'abandon', id: 'no-look-brawler', text: 'Left the ring' });
        this.stop();
      }
    }

    if (this.phase === 'circle') {
      this.phaseT += d;
      this.angle += d * 0.55;
      this.stepT -= d;
      if (this.stepT <= 0) {
        this.stepT = 0.65 + Math.random() * 0.3;
        this.playSound('/assets/audio/kenney-impact-sounds/footstep_concrete_000.ogg', 0.28, 0.9 + Math.random() * 0.2);
      }
      this.ox = CX + Math.cos(this.angle) * 2.6;
      this.oz = CZ + Math.sin(this.angle) * 2.6;
      if (this.phaseT >= this.circleDur) {
        this.phase = 'telegraph'; this.phaseT = WINDOW;
        const t = TELEGRAPHS[(this.round - 1) % TELEGRAPHS.length];
        this.playSound(t.src, t.vol, t.rate);
      }
    } else if (this.phase === 'telegraph') {
      this.phaseT -= d;
      this.ox = CX + Math.cos(this.angle) * 3.1;
      this.oz = CZ + Math.sin(this.angle) * 3.1;
      if (this.phaseT <= 0) this.missedDodge();
      else if (interact && onFoot && distSq < 49) {
        interact.offer({ id: 'nolook-dodge', x: this.ox, y: 1.2, z: this.oz, r: 7, priority: 10,
          label: 'DODGE!', act: () => this.dodge() });
      }
    } else if (this.phase === 'counter') {
      this.phaseT -= d;
      if (this.phaseT <= 0) this.nextRound();
      else if (interact && onFoot && distSq < 49) {
        interact.offer({ id: 'nolook-counter', x: this.ox, y: 1.2, z: this.oz, r: 7, priority: 11,
          label: 'COUNTER!', act: () => this.counter() });
      }
    } else if (this.phase === 'struck') {
      this.phaseT -= d;
      if (this.phaseT <= 0) this.nextRound();
    } else if (this.phase === 'idle' && onFoot && distSq < 49) {
      if (this.open()) interact?.offer({ id: 'nolook-start', x: CX, y: 1, z: CZ, r: 7, priority: 5,
        label: `Fight blindfolded - win ${PAY.gig} dollars`, act: () => this.tryStart() });
      else interact?.offer({ id: 'nolook-closed', x: CX, y: 1, z: CZ, r: 7, priority: 3,
        label: 'No-look runs 17:00-23:00', act: () => this.game.hud.toast('RING CLOSED', 'No-look bouts run 17:00-23:00') });
      this.setHud('');
    } else if (this.phase === 'done') {
      this.setHud(`FIGHT DONE - ${this.counters}/5 counters - ${this.hits} hits taken`);
    } else if (this.phase === 'idle') this.setHud('');

    if (this.opp) {
      const o = this.opp.object;
      o.position.set(this.ox, 0, this.oz);
      o.rotation.y = Math.atan2(p.x - this.ox, p.z - this.oz);
      o.rotation.x = this.phase === 'telegraph' ? -0.28 : this.phase === 'counter' ? 0.2 : 0;
      if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) {
        this.opp.update(d);
        if (this.phase === 'circle' && this.opp.ready) this.opp.locomote(2.2);
      }
    }
    const inWindow = this.phase === 'telegraph' || this.phase === 'counter';
    this.ring.setVisible(this.phase !== 'idle');
    this.ring.set(CX, 0.06, CZ, inWindow ? RING_R + Math.sin(this.game.time * 14) * 0.25 : RING_R);
    this.ring.setColor(this.phase === 'telegraph' ? 0xff4433 : this.phase === 'counter' ? 0x3cdc5a : this.phase === 'circle' ? 0xffd23f : 0x8a8f96);
    if (this.phase === 'circle' || this.phase === 'telegraph' || this.phase === 'counter' || this.phase === 'struck') {
      this.setHud(`NO-LOOK R${this.round}/${ROUNDS} - ${Math.ceil(this.remaining)}s - COUNTERS ${this.counters} - CROWD ${this.crowd}${this.phase === 'telegraph' ? ' - DODGE!' : this.phase === 'counter' ? ' - COUNTER!' : ' - LISTEN...'}`);
    }
  }

  debug() {
    return { active: this.phase !== 'idle', visible: this.visibleNow, phase: this.phase, round: this.round, counters: this.counters, hits: this.hits, remaining: Math.max(0, Math.ceil(this.remaining)), crowd: this.crowd };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).noLookBrawler;
  }
}
