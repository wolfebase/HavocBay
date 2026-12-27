/**
 * S694 - Sky Lantern Festival: light the whole bay, one wish at a time.
 * 18:00-23:00 on the pavement of street z = 0 (x 38-73, z = 12). Hold 1 s at
 * each of 6 lantern stands in order; every lit stand pays PAY.petty and sends
 * a paper lantern rising into the dusk. A 40% gust blows a lit lantern
 * sideways - hold to relight it before it goes out, or lose the stand. A
 * fire ped wants a free spark once per set: share one in 15 s or lose 10 s.
 * All 6 stands before the 5-minute timer ends pays PAY.gig (fewer pays
 * PAY.job). Lit lanterns drift and fade over 90 s, and the hero glow sheet
 * fades with them. The fun is: one more lantern, higher than the last.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 56, CZ = 12;
const NEAR = 320;
const RUN_S = 300, HOLD_S = 1, GUST_WINDOW = 10, SPARK_WINDOW = 15, LANTERN_LIFE = 90;
const COLOURS = [0xffb347, 0xff5a7a, 0xffd23f, 0x7ae0ff, 0x9dff6a, 0xc39bff];

const STROKE: THREE.Vector3 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _m = new THREE.Matrix4();

interface Rising { on: boolean; x: number; y: number; z: number; vx: number; vz: number; life: number }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
  const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return tint(flat(g), hex);
};

export class SkyLanternFestival implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private frontRing!: InstHandle;
  private rings: InstHandle[] = [];
  private gustOrbs: InstHandle[] = [];
  private lanterns!: InstBatch;
  private rising: Rising[] = [];
  private glowMat = mats.uniqueBasic({ color: 0xffa54d, transparent: true, opacity: 0, depthWrite: false });
  private glow!: THREE.Mesh;
  private glowT = 0;
  private ped: CharacterModel | null = null;
  private pedPos = { x: CX, z: CZ + 6 };
  private pedTarget = { x: CX, z: CZ + 6 };
  private pedT = -1; // -1 not spawned, else seconds left on the spark timer
  private run: { idx: number; left: number; earned: number; lit: number; lost: number; gusted: boolean; gustLeft: number; pedDone: boolean } | null = null;
  private doneAt = -10;
  private acc = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb347', size: 9 };

  constructor(private game: Game) {
    (game as any).skyLanternFestival = this;
    this.group.name = 'sky-lantern-festival';
    this.runGroup.name = 'sky-lantern-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'lanterns', name: 'SKY LANTERNS', glyph: 'L', bg: '#b86a1f',
          rows: () => [{
            t: 'Sky Lantern Festival', s: this.run ? `Stand ${this.run.idx + 1}/6 - ${Math.ceil(this.run.left)}s left` : this.inHours() ? 'Open 18:00-23:00 - pavement at (56, 12)' : 'Opens 18:00',
            act: () => { if (!this.run) this.game.hud.toast('SKY LANTERNS', 'Head to the pavement at (56, 12) on foot'); },
          }],
        });
      } catch { /* phone app optional */ }
    }
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 && h < 23; }
  private stand(i: number): { x: number; z: number } { return { x: 38 + i * 7, z: CZ }; }
  private sound(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: STROKE.set(x, 1, z) }); } catch { /* no audio yet */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private build() {
    // Hero on the pavement: a lantern stall, a neon sign and lamps. The road
    // (z = 0) stays clear; every stand sits on the pavement at z = 12.
    props.add(this.group, 'stall', { x: CX, z: CZ + 2.2, rotY: Math.PI, text: 'LANTERNS', color: 0xff8c2a });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 2.2, text: 'SKY LANTERNS', color: 0xff9f2a });
    props.add(this.group, 'lamp', { x: CX - 18, z: CZ + 1 });
    props.add(this.group, 'lamp', { x: CX + 18, z: CZ + 1 });
    props.add(this.group, 'bench', { x: CX - 10, z: CZ + 3.4, rotY: Math.PI });
    props.add(this.group, 'bench', { x: CX + 10, z: CZ + 3.4, rotY: Math.PI });
    props.add(this.group, 'crates', { x: CX - 15, z: CZ + 3.2, rotY: 0.3 });
    props.add(this.group, 'crates', { x: CX + 15, z: CZ + 3.2, rotY: -0.25 });
    this.frontRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.6, color: 0xffb347, owner: this.group, visible: true });

    // Ground glow sheet under the hero: only ever lit while lanterns are up.
    const glowGeo = new THREE.CircleGeometry(15, 24).rotateX(-Math.PI / 2);
    this.glow = new THREE.Mesh(glowGeo, this.glowMat);
    this.glow.position.set(CX, 0.08, CZ); this.glow.renderOrder = 1;
    this.group.add(this.glow);

    // Merged stand kit: a bamboo pole, a woven basket and an unlit paper
    // lantern resting in it. One mesh for all six stands.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 6; i++) {
      const s = this.stand(i);
      parts.push(box(0.12, 2.3, 0.12, s.x, 1.15, s.z, 0x9a6b33)); // pole
      parts.push(box(0.12, 2.3, 0.12, s.x + 0.5, 1.15, s.z, 0x9a6b33));
      parts.push(box(0.9, 0.35, 0.9, s.x + 0.25, 0.18, s.z, 0x6b4a22)); // basket
      const paper = new THREE.SphereGeometry(0.55, 10, 8); paper.scale(1, 0.85, 1);
      paper.translate(s.x + 0.25, 1.0, s.z);
      parts.push(tint(flat(paper), COLOURS[i]));
      const cap = new THREE.CylinderGeometry(0.22, 0.22, 0.1, 8); cap.translate(s.x + 0.25, 1.48, s.z);
      parts.push(tint(flat(cap), 0x3a2a18));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    for (let i = 0; i < 6; i++) {
      const s = this.stand(i);
      this.rings.push(inst.add('ringThin', { x: s.x, y: 0.07, z: s.z, scale: 2.2, color: 0x8a8f96, owner: this.runGroup, visible: false }));
      this.gustOrbs.push(inst.add('orb', { x: s.x, y: 1.4, z: s.z, scale: 0.45, color: COLOURS[i], owner: this.runGroup, visible: false }));
    }
    // Rising lanterns: 3 ambient slots (0-2) + 21 released slots (3-23).
    this.lanterns = inst.batch('orb', 24, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.35, 0.45) });
    for (let i = 0; i < 21; i++) this.rising.push({ on: false, x: 0, y: -20, z: 0, vx: 0, vz: 0, life: 0 });
    for (let i = 0; i < 24; i++) this.setLantern(i, -20, -20, -20, 0);
  }

  private setLantern(i: number, x: number, y: number, z: number, scale: number) {
    _s.set(scale, scale, scale);
    _m.compose(STROKE.set(x, y, z), _q.identity(), _s);
    this.lanterns.setMatrixAt(i, _m);
  }
  private spawnLantern(i: number) {
    for (let k = 0; k < this.rising.length; k++) {
      const r = this.rising[k];
      if (r.on) continue;
      const s = this.stand(i);
      r.on = true; r.x = s.x + 0.25; r.y = 1.6; r.z = s.z;
      r.vx = (Math.random() - 0.5) * 0.8; r.vz = (Math.random() - 0.5) * 0.8; r.life = LANTERN_LIFE;
      this.lanterns.setColorAt(k + 3, new THREE.Color(COLOURS[i]));
      return;
    }
  }

  private start() {
    if (this.run || !this.inHours() || this.disposed || this.game.player.vehicle || this.game.dead) return;
    this.run = { idx: 0, left: RUN_S, earned: 0, lit: 0, lost: 0, gusted: false, gustLeft: 0, pedDone: false };
    this.pedT = -1;
    this.runGroup.visible = true;
    this.frontRing.setVisible(false);
    this.rings.forEach((r, i) => { r.setVisible(true); r.setColor(i === 0 ? 0xffb347 : 0x8a8f96); });
    this.gustOrbs.forEach((o) => o.setVisible(false));
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', CX, CZ);
    this.game.bus.emit('mission', { kind: 'start', id: 'sky-lantern-festival', text: 'Sky Lantern Festival: light 6 stands in 5 minutes' });
    this.game.hud.toast('SKY LANTERNS', `Light 6 stands - all six pays ${PAY.gig} dollars`);
  }

  private advance() {
    const r = this.run; if (!r) return;
    r.idx++; r.gusted = false;
    this.gustOrbs.forEach((o) => o.setVisible(false));
    if (r.idx >= 6) this.finish(true);
    else {
      this.rings.forEach((ring, i) => ring.setColor(i === r.idx ? 0xffb347 : i < r.idx ? 0x3cdc5a : 0x8a8f96));
      this.game.hud.toast(`STAND ${r.idx + 1}/6`, `Next stand - follow the blip`);
    }
  }

  private lightStand() {
    const r = this.run; if (!r || r.gusted || this.game.time - this.doneAt < 1.5) return;
    this.doneAt = this.game.time;
    const i = r.idx;
    r.lit++; r.earned += PAY.petty;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sky lantern' });
    this.spawnLantern(i);
    this.glowT = LANTERN_LIFE;
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', this.stand(i).x, CZ);
    this.game.hud.toast('LANTERN UP', `+${PAY.petty} dollars - watch it climb`);
    const raining = (this.game as any).weather?.raining === true;
    if (Math.random() < (raining ? 0.6 : 0.4)) {
      r.gusted = true; r.gustLeft = GUST_WINDOW;
      this.gustOrbs[i].setVisible(true);
      this.rings[i].setColor(0xff4433);
      this.game.hud.toast('GUST!', 'The wind blew it sideways - hold to relight');
    } else this.advance();
  }

  private relight() {
    const r = this.run; if (!r || !r.gusted) return;
    this.spawnLantern(r.idx);
    this.glowT = LANTERN_LIFE;
    this.game.hud.toast('RELIT', 'Good hands - it climbs again');
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', this.stand(r.idx).x, CZ);
    this.advance();
  }

  private spawnPed() {
    const r = this.run; if (!r || this.pedT >= 0 || r.pedDone) return;
    const s = this.stand(r.idx);
    this.pedT = SPARK_WINDOW;
    this.pedTarget.x = s.x + 4; this.pedTarget.z = s.z + 2;
    this.pedPos.x = s.x + 16; this.pedPos.z = s.z - 6;
    if (!this.ped) {
      this.ped = new CharacterModel(MODELS.man);
      this.ped.applyLook(randomLook('worker', false, () => 0.4));
      this.ped.whenReady.then(() => { if (!this.disposed && this.ped) this.ped.play('walk', 0); }).catch(() => {});
      this.group.add(this.ped.object);
    }
    this.ped.object.visible = true;
    this.ped.object.position.set(this.pedPos.x, 0, this.pedPos.z);
    this.game.hud.toast('A FIRE KID!', 'He wants a free spark - share one or lose 10 seconds');
  }

  private shareSpark() {
    if (this.pedT < 0 || !this.run) return;
    this.pedT = -1; this.run.pedDone = true;
    if (this.ped) this.ped.object.visible = false;
    this.game.hud.toast('SPARK SHARED', 'He lights his own and waves - lovely');
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', this.pedPos.x, this.pedPos.z);
  }

  private finish(ok: boolean) {
    const r = this.run; this.run = null;
    this.pedT = -1;
    if (this.ped) this.ped.object.visible = false;
    this.runGroup.visible = false;
    this.frontRing.setVisible(true);
    this.rings.forEach((ring) => { ring.setColor(0x8a8f96); ring.setVisible(false); });
    this.gustOrbs.forEach((o) => o.setVisible(false));
    this.setHud('');
    if (!r) return;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'sky-lantern-festival' });
    if (ok && r.lost === 0) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'sky lantern festival' });
      this.game.hud.toast('ALL LANTERNS UP', `+${PAY.gig} dollars - the bay glows`);
    } else if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'sky lantern festival' });
      this.game.hud.toast('FESTIVAL DONE', `+${PAY.job} dollars - ${r.lost} stand${r.lost > 1 ? 's' : ''} lost to the wind`);
    } else {
      this.game.hud.toast('TIME UP', `Stands lit earned ${r.earned} dollars - the sky keeps the rest`);
    }
  }

  private tick1Hz() {
    const r = this.run; if (!r) return;
    if (r.gusted) {
      r.gustLeft -= 1;
      if (r.gustLeft <= 0) {
        r.lost++;
        this.game.hud.toast('LANTERN LOST', 'The gust took it - on to the next stand');
        this.advance();
        return;
      }
    }
    if (this.pedT >= 0) {
      this.pedT -= 1;
      if (this.pedT <= 0) {
        this.pedT = -1; r.pedDone = true;
        if (this.ped) this.ped.object.visible = false;
        r.left = Math.max(0.5, r.left - 10);
        this.game.hud.toast('NO SPARK', '-10 seconds - he lit a stray ember and ran');
        return;
      }
    }
    if (!r.pedDone && this.run && this.run.left < RUN_S - 60 && this.pedT < 0) this.spawnPed();
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (this.run) {
      this.blip.x = this.stand(this.run.idx).x; this.blip.z = CZ;
      this.game.frameBlips.push(this.blip);
    } else if (this.inHours()) {
      this.blip.x = CX; this.blip.z = CZ;
      this.game.frameBlips.push(this.blip);
    }

    // Ambient lanterns circling the hero while the festival is open.
    if (!this.run && this.inHours()) {
      for (let i = 0; i < 3; i++) {
        const a = this.game.time * 0.25 + i * 2.1;
        this.setLantern(i, CX + Math.cos(a) * 7, 6 + Math.sin(this.game.time * 0.6 + i) * 1.2, CZ + Math.sin(a) * 5, 1);
      }
    } else if (!this.run) {
      for (let i = 0; i < 3; i++) this.setLantern(i, -20, -20, -20, 0);
    }

    if (this.run) {
      const r = this.run;
      r.left -= dt;
      if (r.left <= 0) { this.finish(false); return; }
      const s = this.stand(r.idx);
      if (onFoot && (p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 20.25) {
        (this.game as any).interact?.offer({
          id: `sky-lantern-${r.idx}`, x: s.x, y: 1, z: s.z, r: 4.5, priority: r.gusted ? 9 : 5, hold: HOLD_S,
          label: r.gusted ? 'Hold to relight the blown lantern' : `Hold to light stand ${r.idx + 1} - +${PAY.petty} dollars`,
          act: () => { if (r.gusted) this.relight(); else this.lightStand(); },
        });
      }
      if (this.pedT >= 0 && this.ped && onFoot && (p.x - this.pedPos.x) ** 2 + (p.z - this.pedPos.z) ** 2 < 25) {
        (this.game as any).interact?.offer({
          id: 'sky-lantern-spark', x: this.pedPos.x, y: 1, z: this.pedPos.z, r: 5, priority: 8, hold: HOLD_S,
          label: 'Hold to share a spark', act: () => this.shareSpark(),
        });
      }
      this.setHud(`LANTERNS ${Math.min(r.idx + 1, 6)}/6 - ${Math.ceil(r.left)}s${r.gusted ? ` - GUST ${Math.ceil(r.gustLeft)}s` : ''}${this.pedT >= 0 ? ` - SPARK ${Math.ceil(this.pedT)}s` : ''}`);
      if (this.ped && this.pedT >= 0) {
        const dx = this.pedTarget.x - this.pedPos.x, dz = this.pedTarget.z - this.pedPos.z;
        const d = Math.hypot(dx, dz);
        if (d > 0.3) {
          const step = Math.min(d, 1.8 * dt);
          this.pedPos.x += (dx / d) * step; this.pedPos.z += (dz / d) * step;
          this.ped.object.position.set(this.pedPos.x, 0, this.pedPos.z);
          this.ped.object.rotation.y = Math.atan2(dx, dz);
        }
        this.ped.update(dt);
      }
    } else if (this.inHours() && onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'sky-lantern-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
        label: `Light the lantern set - all 6 pays ${PAY.gig} dollars`,
        act: () => this.start(),
      });
      this.setHud('SKY LANTERNS - light 6 stands in 5 minutes');
    } else if (this.inHours() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 900) {
      this.setHud('SKY LANTERNS - open 18:00-23:00, pavement at (56, 12)');
    } else this.setHud('');

    // Rising lanterns climb, drift and shrink as their 90 s glow fades.
    let anyOn = false;
    for (let k = 0; k < this.rising.length; k++) {
      const rl = this.rising[k];
      if (!rl.on) continue;
      anyOn = true;
      rl.life -= dt;
      if (rl.life <= 0) { rl.on = false; this.setLantern(k + 3, -20, -20, -20, 0); continue; }
      rl.y += dt * 1.1; rl.x += rl.vx * dt; rl.z += rl.vz * dt;
      this.setLantern(k + 3, rl.x, rl.y, rl.z, Math.min(1, rl.life / 12));
    }
    if (this.run?.gusted) {
      const s = this.stand(this.run.idx);
      this.gustOrbs[this.run.idx].set(s.x + Math.sin(this.game.time * 7) * 0.7, 1.4 + Math.sin(this.game.time * 5) * 0.25, s.z, 0.55);
    }
    if (!anyOn && !this.run) { /* ambient slots already handled above */ }

    // Hero glow sheet fades over the lantern life after the last light.
    if (this.glowT > 0) {
      this.glowT -= dt;
      const v = Math.max(0, this.glowT / LANTERN_LIFE);
      if (this.glowMat.opacity !== v * 0.35) this.glowMat.opacity = v * 0.35;
    } else if (this.glowMat.opacity !== 0) this.glowMat.opacity = 0;

    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick1Hz(); }
  }

  busy(): boolean { return !!this.run; }

  debug() {
    return {
      active: !!this.run,
      visible: this.group.visible,
      run: !!this.run,
      stand: this.run?.idx ?? -1,
      left: this.run ? Math.ceil(this.run.left) : 0,
      lit: this.run?.lit ?? 0,
      lost: this.run?.lost ?? 0,
      gusted: this.run?.gusted ?? false,
      spark: this.pedT >= 0,
      inHours: this.inHours(),
      hour: +this.game.gfx.timeOfDay.toFixed(2),
      fireworks: !!(this.game as any).fireworks,
      weather: !!(this.game as any).weather,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.run) this.run = null;
    if (this.ped) { this.group.remove(this.ped.object); this.ped = null; }
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    for (const o of this.gustOrbs) o.remove();
    this.gustOrbs.length = 0;
    this.frontRing?.remove();
    this.lanterns?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.glowMat.dispose();
    this.setHud(''); this.hud?.remove(); this.hud = null;
    delete (this.game as any).skyLanternFestival;
  }
}
