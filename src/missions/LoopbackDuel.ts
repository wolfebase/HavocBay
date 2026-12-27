import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { CharacterModel, MODELS, type Look } from '../entities/CharacterModel';

/** S516 — loopback duel practice: spar the echo bots, safely.
 *  Loopback-only: every entry point returns immediately unless
 *  `game.net?.mode === 'loop'`, so single-player and the stream without
 *  `&net=loop` pay zero and real online play is untouched. No server
 *  messages, no PvP damage, no heat: the bots never touch the player's
 *  health or wanted level. Two echo bots take turns as sparring partner
 *  in 60 s rounds; dodge with A/D and counter with E on a sweeping
 *  timing bar. Five clean counters win the round (30-60 dollars). */

const RING = { x: 11.5, z: 22 };
const RING_R = 6;
const ROUND_S = 60;
const WIN_COUNTERS = 5;
const FAR_M = 600;

interface BotDef {
  name: string;
  def: typeof MODELS.man;
  look: Look;
  idle: { x: number; z: number };
  colour: number;
}

const BOTS: BotDef[] = [
  {
    name: 'Pip_Echo', def: MODELS.man, colour: 0x22d3ee,
    look: { skin: 0xdcc0a4, hair: 'Hair_Buzzed', hairColor: 0x15110f, top: 0x22d3ee, bottom: 0x232d42, shoes: 0x15151a, sleeves: 'short', legs: 'long', jacket: 0x0f3a4d, hat: null, shades: false },
    idle: { x: RING.x - 0.7, z: RING.z - 4.5 }, // on the pavement, the other side of the ring
  },
  {
    name: 'Moss_Echo', def: MODELS.woman, colour: 0xff7a59,
    look: { skin: 0xe9d0bb, hair: 'Hair_Long', hairColor: 0x8c5a2b, top: 0xff7a59, bottom: 0x3d4733, shoes: 0xeeeeee, sleeves: 'short', legs: 'long', jacket: 0x7a3a22, hat: null, shades: false },
    idle: { x: RING.x + 0.5, z: RING.z + 5 }, // on the pavement: beside the ring stands a tower
  },
];

const IDLE_LINES = [
  'loopback sparring: no damage, no heat, just timing',
  'echo bot ready when you are. gently.',
  'five clean counters wins the round',
  'dodge with A/D, counter with E in the green',
];
const WIN_LINES = [
  'clean counters, friend. the echo approves',
  'five for five. I will run that back any day',
  'that green zone is smaller than it looks, huh',
];
const MISS_LINES = [
  'whoa — that one brushed my echo',
  'sloppy. the timing bar was kind to you',
  'try again, slower first',
];
const DODGE_LINES = ['nice footwork', 'dodge logged. counter next time', 'you moved. good. now hit back'];

type Phase = 'idle' | 'windup' | 'strike' | 'recover';

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class LoopbackDuel implements System {
  private built = false;
  private group = new THREE.Group();
  private bots: CharacterModel[] = [];
  private activeBot = 0;
  private phase: Phase = 'idle';
  private phaseT = 0;
  private timeLeft = 0;
  private counters = 0;
  private dodges = 0;
  private rounds = 0;
  private won = 0;
  private marker = 0;
  private dir = 1;
  private zoneC = 0.5;
  private zoneW = 0.18;
  private roundStart = -1;
  private bubblePanel: HTMLDivElement | null = null;
  private bubbleEls: HTMLDivElement[] = [];
  private bubbleUntil = [-1, -1];
  private panel: HTMLDivElement | null = null;
  private panelText = '';
  private markerEl: HTMLDivElement | null = null;
  private zoneEl: HTMLDivElement | null = null;
  private lastMarker = -1;
  private lastZone = '';
  private readonly _v = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).loopbackDuel = this;
  }

  private mode(): string {
    return ((this.game as any).net as { mode?: string } | undefined)?.mode ?? 'off';
  }

  private loop(): boolean {
    return this.mode() === 'loop';
  }

  private groundY(): number {
    try { const y = (this.game.city as any)?.heightAt?.(RING.x, RING.z); return typeof y === 'number' && Number.isFinite(y) ? y : 0; } catch { return 0; }
  }

  private build(): void {
    const y = this.groundY();
    const parts: THREE.BufferGeometry[] = [];
    const mat = new THREE.Matrix4();
    const disc = coloured(new THREE.CylinderGeometry(RING_R + 0.6, RING_R + 0.6, 0.08, 40), 0x2b3540);
    disc.translate(RING.x, y + 0.04, RING.z);
    parts.push(disc);
    for (const [px, pz, col] of [
      [RING.x, RING.z - RING_R, 0x22d3ee], [RING.x, RING.z + RING_R, 0xffc62e],
      [RING.x - RING_R, RING.z, 0xff2e88], [RING.x + RING_R, RING.z, 0x7ad37a],
    ] as const) {
      const ring = coloured(new THREE.TorusGeometry(0.55, 0.09, 8, 20), col);
      mat.makeRotationX(Math.PI / 2).setPosition(px, y + 0.12, pz);
      ring.applyMatrix4(mat);
      parts.push(ring);
    }
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI / 2) + Math.PI / 4;
      const px = RING.x + Math.cos(a) * (RING_R + 0.5);
      const pz = RING.z + Math.sin(a) * (RING_R + 0.5);
      const post = coloured(new THREE.CylinderGeometry(0.09, 0.09, 2.4, 8), 0x39424a);
      post.translate(px, y + 1.2, pz);
      parts.push(post);
      const cap = coloured(new THREE.SphereGeometry(0.16, 10, 8), i % 2 ? 0xffc62e : 0x22d3ee);
      cap.translate(px, y + 2.5, pz);
      parts.push(cap);
    }
    const banner = coloured(new THREE.BoxGeometry(3.2, 0.5, 0.08), 0xffe95a);
    banner.translate(RING.x, y + 2.3, RING.z - RING_R - 0.5);
    parts.push(banner);
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    if (merged) {
      const mesh = new THREE.Mesh(merged, new THREE.MeshStandardMaterial({
        vertexColors: true, roughness: 0.7, metalness: 0.25, emissive: 0xffffff, emissiveIntensity: 0.06,
      }));
      mesh.name = 'loopback-duel-ring';
      mesh.matrixAutoUpdate = false;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      this.group.add(mesh);
    }
    this.group.name = 'loopback-duel';
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);

    BOTS.forEach((bd) => {
      try {
        const m = new CharacterModel(bd.def);
        m.applyLook(bd.look);
        m.object.position.set(bd.idle.x, y, bd.idle.z);
        m.object.rotation.y = Math.PI;
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.group.add(m.object);
        this.bots.push(m);
      } catch { /* a failed model must never break the ring */ }
    });
    this.built = true;
  }

  private ensurePanel(): void {
    if (this.panel) return;
    const host = (this.game as any).hud?.region?.('bc') as HTMLElement | undefined;
    const el = document.createElement('div');
    el.id = 'hb-duel';
    el.style.cssText = 'display:none;margin:6px auto 0;width:min(420px,80vw);padding:8px 12px 10px;border-radius:10px;' +
      'background:rgba(8,13,20,.82);border:1px solid rgba(255,233,90,.6);color:#fff;text-align:center;' +
      'font:600 14px/1.35 Rajdhani,system-ui,sans-serif;pointer-events:none;';
    const title = document.createElement('div');
    title.style.cssText = 'font-size:16px;letter-spacing:.08em;color:#ffe95a;margin-bottom:6px;';
    title.textContent = 'LOOPBACK SPARRING';
    const body = document.createElement('div');
    body.textContent = '';
    const track = document.createElement('div');
    track.style.cssText = 'position:relative;height:16px;margin-top:8px;border-radius:8px;background:#1c2a38;border:1px solid rgba(255,255,255,.35);overflow:hidden;';
    const zone = document.createElement('div');
    zone.style.cssText = 'position:absolute;top:0;bottom:0;background:rgba(90,220,120,.85);';
    const marker = document.createElement('div');
    marker.style.cssText = 'position:absolute;top:-1px;bottom:-1px;width:4px;background:#fff;box-shadow:0 0 8px #fff;';
    track.appendChild(zone);
    track.appendChild(marker);
    el.appendChild(title);
    el.appendChild(body);
    el.appendChild(track);
    (host ?? document.body).appendChild(el);
    this.panel = el;
    this.panelText = '';
    this.zoneEl = zone;
    this.markerEl = marker;
  }

  private ensureBubbles(): void {
    if (this.bubblePanel) return;
    const style = document.createElement('style');
    style.textContent = [
      '#hb-duel-bubbles{position:fixed;inset:0;pointer-events:none;z-index:25;overflow:hidden}',
      '.hb-duel-b{position:absolute;left:0;top:0;display:none;max-width:250px;padding:6px 10px;',
      'background:#101820;color:#ffe95a;border:1px solid rgba(255,233,90,.7);border-radius:10px;',
      'font:600 14px/1.25 Rajdhani,system-ui,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.45);text-align:center}',
      '.hb-duel-b b{display:block;font-size:11px;letter-spacing:.08em;color:#9fd8ff;margin-bottom:1px}',
    ].join('');
    document.head.appendChild(style);
    const panel = document.createElement('div');
    panel.id = 'hb-duel-bubbles';
    document.body.appendChild(panel);
    this.bubblePanel = panel;
    for (let i = 0; i < 2; i++) {
      const el = document.createElement('div');
      el.className = 'hb-duel-b';
      panel.appendChild(el);
      this.bubbleEls.push(el);
    }
  }

  private bubble(botIdx: number, pool: string[]): void {
    if (!this.bubblePanel) this.ensureBubbles();
    const el = this.bubbleEls[botIdx];
    if (!el) return;
    const name = BOTS[botIdx]?.name ?? 'ECHO BOT';
    const bold = document.createElement('b');
    bold.textContent = name.toUpperCase();
    el.replaceChildren(bold, document.createTextNode(pool[Math.floor(Math.random() * pool.length)]));
    this.bubbleUntil[botIdx] = this.game.time + 3.5;
  }

  private updateBubbles(): void {
    if (!this.bubblePanel) return;
    const cam = this.game.gfx.camera;
    for (let i = 0; i < 2; i++) {
      const el = this.bubbleEls[i];
      if (!el || this.game.time > this.bubbleUntil[i] || !this.bots[i]) { if (el) el.style.display = 'none'; continue; }
      this._v.copy(this.bots[i].object.position); this._v.y += 2.6;
      if (this._v.distanceTo(cam.position) > 140) { el.style.display = 'none'; continue; }
      this._v.project(cam);
      if (!Number.isFinite(this._v.x) || this._v.z > 1) { el.style.display = 'none'; continue; }
      el.style.display = 'block';
      el.style.left = `${((this._v.x * 0.5 + 0.5) * window.innerWidth).toFixed(1)}px`;
      el.style.top = `${((-this._v.y * 0.5 + 0.5) * window.innerHeight).toFixed(1)}px`;
    }
  }

  private startRound(): void {
    if (this.phase !== 'idle' || !this.bots.length) return;
    this.ensurePanel();
    this.ensureBubbles();
    this.phase = 'windup';
    this.phaseT = 0;
    this.timeLeft = ROUND_S;
    this.counters = 0;
    this.dodges = 0;
    this.marker = 0;
    this.dir = 1;
    this.zoneC = 0.3 + Math.random() * 0.4;
    this.zoneW = 0.2;
    this.roundStart = this.game.time;
    const m = this.bots[this.activeBot];
    if (m) m.whenReady.then(() => m.play('punch', 0.1)).catch(() => {});
    this.bubble(this.activeBot, IDLE_LINES);
    this.game.hud?.toast('SPARRING ROUND', `${BOTS[this.activeBot].name} - dodge with A/D, counter with E in the green`, 4);
  }

  private endRound(won: boolean): void {
    const wasWon = won;
    this.phase = 'idle';
    this.phaseT = 0;
    if (this.panel) this.panel.style.display = 'none';
    this.rounds++;
    if (wasWon) {
      this.won++;
      const pay = 30 + Math.floor(Math.random() * 31);
      this.game.bus.emit('cash', { amount: pay, reason: 'loopback-duel' });
      this.bubble(this.activeBot, WIN_LINES);
      this.game.hud?.toast('ROUND WON', `+${pay} dollars - ${BOTS[this.activeBot].name} bows out`, 4);
    } else {
      this.game.hud?.toast('ROUND OVER', `${this.counters} clean counters - the echo bot is still standing`, 4);
    }
    for (const m of this.bots) m.whenReady.then(() => m.play('idle', 0.1)).catch(() => {});
    this.bots.forEach((m, i) => { m.object.position.set(BOTS[i].idle.x, this.groundY(), BOTS[i].idle.z); });
    this.activeBot = (this.activeBot + 1) % BOTS.length;
  }

  private resolveStrike(hit: boolean, dodged: boolean): void {
    if (this.phase !== 'strike') return;
    if (dodged) {
      this.dodges++;
      this.bubble(this.activeBot, DODGE_LINES);
    } else if (hit) {
      this.counters++;
      this.zoneC = 0.2 + Math.random() * 0.6;
      this.zoneW = Math.max(0.11, 0.2 - this.counters * 0.012);
      if (this.counters >= WIN_COUNTERS) { this.endRound(true); return; }
      this.game.shake = Math.max(this.game.shake ?? 0, 0.06);
    } else {
      this.bubble(this.activeBot, MISS_LINES);
    }
    this.phase = 'recover';
    this.phaseT = 0;
  }

  private setPanelText(s: string): void {
    if (this.panelText === s) return;
    this.panelText = s;
    const body = this.panel?.childNodes[1] as HTMLElement | undefined;
    if (body) body.textContent = s;
  }

  update(dt: number): void {
    if (!this.loop()) { if (this.panel) this.panel.style.display = 'none'; if (this.group) this.group.visible = false; return; }
    if (!this.built) this.build();
    const p = this.game.player;
    if (!p) return;
    const camDist = Math.hypot(this.game.gfx.camera.position.x - RING.x, this.game.gfx.camera.position.z - RING.z);
    this.group.visible = camDist <= FAR_M;
    if (camDist > FAR_M && this.phase === 'idle') return;
    const playerDist = Math.hypot(p.position.x - RING.x, p.position.z - RING.z);

    if (this.phase === 'idle') {
      const interact = (this.game as any).interact;
      if (interact && typeof interact.offer === 'function' && playerDist < RING_R + 1 && !p.vehicle) {
        interact.offer({
          id: 'loopback-duel-start', x: RING.x, y: this.groundY() + 1, z: RING.z, r: 5, priority: 4,
          label: `Spar with ${BOTS[this.activeBot].name} - loopback practice`,
          act: () => this.startRound(),
        });
      }
      // idle bots drift a little on the spot, facing the ring centre
      this.bots.forEach((m, i) => {
        if (i === this.activeBot && this.phase === 'idle') {
          m.object.position.x = BOTS[i].idle.x + Math.sin(this.game.time * 0.6) * 0.25;
          m.object.rotation.y = Math.atan2(RING.x - m.object.position.x, RING.z - m.object.position.z);
        }
        m.update(dt);
      });
      this.updateBubbles();
      return;
    }

    // Round running: keep the player in the ring and the partner facing them.
    if (playerDist > RING_R + 3) {
      this.game.hud?.toast('ROUND ABORTED', 'you stepped out of the ring', 3);
      this.endRound(false);
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRound(false); return; }
    if (this.panel) this.panel.style.display = 'block';
    this.setPanelText(`${BOTS[this.activeBot].name}  |  counters ${this.counters}/${WIN_COUNTERS}  |  dodges ${this.dodges}  |  ${Math.ceil(this.timeLeft)}s left - dodge A/D, counter E in the green`);
    const active = this.bots[this.activeBot];
    if (active) {
      active.object.position.x = RING.x + Math.sin(this.game.time * 0.9) * 1.1;
      active.object.position.z = RING.z - 2.8;
      active.object.rotation.y = Math.atan2(p.position.x - active.object.position.x, p.position.z - active.object.position.z);
      active.update(dt);
    }
    for (let i = 0; i < this.bots.length; i++) if (i !== this.activeBot) this.bots[i].update(dt);

    this.phaseT += dt;
    if (this.phase === 'windup') {
      if (this.phaseT >= 0.8) { this.phase = 'strike'; this.phaseT = 0; this.marker = 0; this.dir = 1; }
    } else if (this.phase === 'strike') {
      const speed = 1.25 + this.counters * 0.14;
      this.marker += this.dir * speed * dt;
      if (this.marker >= 1) { this.marker = 1; this.dir = -1; }
      if (this.marker <= 0) { this.marker = 0; this.dir = 1; }
      if (this.markerEl && Math.abs(this.marker - this.lastMarker) > 0.004) {
        this.lastMarker = this.marker;
        this.markerEl.style.left = `${(this.marker * 100).toFixed(1)}%`;
      }
      const zoneKey = `${this.zoneC.toFixed(3)}:${this.zoneW.toFixed(3)}`;
      if (this.zoneEl && zoneKey !== this.lastZone) {
        this.lastZone = zoneKey;
        this.zoneEl.style.left = `${((this.zoneC - this.zoneW / 2) * 100).toFixed(1)}%`;
        this.zoneEl.style.width = `${(this.zoneW * 100).toFixed(1)}%`;
      }
      (this.game as any).interact?.line?.('Strike in the zone');
      if (this.game.input.pressed('KeyE')) {
        this.resolveStrike(Math.abs(this.marker - this.zoneC) <= this.zoneW / 2, false);
      } else if (this.game.input.pressed('KeyA') || this.game.input.pressed('KeyD') || this.game.input.pressed('ArrowLeft') || this.game.input.pressed('ArrowRight')) {
        this.resolveStrike(false, true);
      }
      if (this.phase === 'strike' && this.phaseT >= 1.6) this.resolveStrike(false, false);
    } else if (this.phase === 'recover') {
      if (this.phaseT >= 0.6) { this.phase = 'windup'; this.phaseT = 0; }
    }
    this.updateBubbles();
  }

  debug(): { active: boolean; visible: boolean; mode: string; rounds: number; won: number; counters: number; partner: string; phase: string } {
    return {
      active: this.loop(),
      visible: this.loop() && this.built && this.group.visible,
      mode: this.mode(),
      rounds: this.rounds,
      won: this.won,
      counters: this.counters,
      partner: BOTS[this.activeBot]?.name ?? '',
      phase: this.phase,
    };
  }
}
