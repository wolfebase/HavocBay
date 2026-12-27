import * as THREE from 'three';
import type { Game } from '../core/Game';
import { mats } from '../render/Mats';
import { ChaseLights } from './ChaseLights';
import { COMBAT_V2, fireDirector, type FireDirector } from '../ai/FireDirector';

const GLINTS = 6;
const K = '/assets/audio/kenney-impact-sounds/';
const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();

/**
 * What a fight tells you: a glint on the gun of whoever is about to shoot, a sound for a hit / a headshot / a knock-out, and one clear
 * meter for "put your hands up" while officers are arresting you. One draw call, hidden when there is nothing to say.
 */
export class CombatFeel {
  private fd: FireDirector;
  private glints: THREE.InstancedMesh;
  private bar: HTMLDivElement | null = null;
  private fill: HTMLDivElement | null = null;
  private text: HTMLDivElement | null = null;
  private barOn = false; private lastW = -1; private lastText = ''; private lastPos = ''; private holdT = 0;
  private hitCd = 0;
  private tried = false;
  private lights: ChaseLights;

  constructor(private game: Game) {
    (game as any).combatFeel = this;
    this.fd = fireDirector(game);
    this.lights = new ChaseLights(game);
    const cv = document.createElement('canvas'); cv.width = cv.height = 64;
    const c = cv.getContext('2d')!, gr = c.createRadialGradient(32, 32, 0, 32, 32, 30);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.18, 'rgba(255,255,255,.75)'); gr.addColorStop(0.45, 'rgba(255,255,255,.16)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = gr; c.fillRect(0, 0, 64, 64);
    c.fillStyle = 'rgba(255,255,255,.8)'; c.fillRect(2, 31, 60, 2); c.fillRect(31, 10, 2, 44);
    const mat = mats.uniqueBasic({ map: new THREE.CanvasTexture(cv), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    this.glints = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), mat, GLINTS);
    this.glints.name = 'combat-glints'; this.glints.frustumCulled = false; this.glints.visible = false; this.glints.count = 0; this.glints.renderOrder = 9;
    for (let i = 0; i < GLINTS; i++) this.glints.setColorAt(i, _c.set(0xffffff));
    game.gfx.scene.add(this.glints);
  }

  /**
   * Built on the first arrest: the HUD does not exist yet when Weapons creates this. It hangs on the page itself, over the player's head, and not in
   * the bottom column: there a dialogue card, a caption or a prompt can push it out, and an arrest must always be announced.
   */
  private buildBar() {
    const game = this.game;
    try {
      const el = document.createElement('div');
      el.id = 'hb-arrest';
      el.style.cssText = 'display:none;position:fixed;left:0;top:0;z-index:61;box-sizing:border-box;width:max-content;max-width:min(440px,72vw);padding:7px 14px 9px;border-radius:10px;background:rgba(8,16,34,.86);border:2px solid #5aa9ff;text-align:center;font:700 clamp(14px,3.6vmin,22px)/1.2 system-ui,sans-serif;color:#fff;pointer-events:none';
      el.setAttribute('role', 'alert');
      this.text = document.createElement('div');
      const track = document.createElement('div');
      track.style.cssText = 'height:9px;margin-top:6px;border-radius:5px;background:rgba(255,255,255,.16);overflow:hidden;border:1px solid rgba(255,255,255,.35)';
      this.fill = document.createElement('div');
      this.fill.style.cssText = 'height:100%;width:100%;transform-origin:left;transform:scaleX(0);background:linear-gradient(90deg,#3d8bff,#ff3344)';
      track.appendChild(this.fill); el.append(this.text, track);
      const box = document.createElement('div'); box.id = 'hb-arrest-box'; // an empty, unplaced box: the HUD's sorters (HudArbiter, Calm) only move and hide what is placed on the page itself
      box.appendChild(el); document.body.appendChild(box);
      this.bar = el;
    } catch { this.bar = null; }
  }

  /** the player's shot or punch landed (Weapons / Melee) */
  hit(kind: 'hit' | 'head' | 'kill' | 'armor' | 'punch' | 'heavy') {
    const a = (this.game as any).audio?.eng;
    if (!a?.play) return;
    if (kind === 'hit' && this.hitCd > 0) return; // one tick per moment for pellets and fast guns
    this.hitCd = 0.05;
    const n = (Math.random() * 5) | 0;
    if (kind === 'hit') a.play(`${K}impactPlate_light_00${n}.ogg`, { volume: 0.28, rate: 1.9, rateJitter: 0.05 });
    else if (kind === 'head') a.play(`${K}impactMetal_light_00${n}.ogg`, { volume: 0.5, rate: 2.1 });
    else if (kind === 'armor') a.play(`${K}impactMetal_medium_00${n}.ogg`, { volume: 0.35, rate: 1.4, rateJitter: 0.1 });
    else if (kind === 'kill') { a.play(`${K}impactPunch_heavy_00${n}.ogg`, { volume: 0.55, rate: 0.85 }); a.play(`${K}impactPlate_light_00${n}.ogg`, { volume: 0.35, rate: 1.3, delay: 0.05 }); }
    else a.play(`${K}impactPunch_${kind === 'heavy' ? 'heavy' : 'medium'}_00${n}.ogg`, { volume: kind === 'heavy' ? 0.8 : 0.6, rateJitter: 0.12 });
  }

  update(dt: number) {
    this.hitCd -= dt;
    this.fd.tick(dt);
    this.drawGlints();
    this.drawBust(dt);
    this.lights.update();
  }

  private drawGlints() {
    const g = this.game, cam = g.gfx.camera, now = g.time, im = this.glints;
    let n = 0;
    if (COMBAT_V2 && !g.dead) for (const t of this.fd.turns) {
      if (t.st !== 1 || n >= GLINTS) continue;
      const k = Math.min(1, (now - t.aimFrom) / Math.max(0.05, t.t - t.aimFrom));
      _p.set(t.x, t.y, t.z);
      const d = _p.distanceTo(cam.position), s = (0.25 + 0.75 * k * k) * Math.min(1.6, 0.35 + d * 0.022);
      _m.compose(_p, cam.quaternion, _s.set(s, s, s));
      im.setMatrixAt(n, _m);
      im.setColorAt(n, t.police ? _c.setRGB(1.2 + k, 1.8 + k, 3.4) : _c.setRGB(3.4, 1.5 + k * 0.6, 0.5));
      n++;
    }
    if (n) { im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true; }
    if (im.count !== n) { im.count = n; im.visible = n > 0; }
  }

  private drawBust(dt: number) {
    const g = this.game, w = g.wanted as any, live = !g.dead && !!w?.arresting && w.level > 0 && (g.hud as any).mode !== 'map' && (g.hud as any).mode !== 'menu';
    this.holdT = live ? 0.6 : g.dead ? 0 : this.holdT - dt; // officers lose their grip for a step: no flicker
    const on = this.holdT > 0;
    if (on && !this.bar && !this.tried) { this.tried = true; this.buildBar(); }
    if (on !== this.barOn && this.bar) { this.barOn = on; this.bar.style.display = on ? 'block' : 'none'; }
    if (!on || !this.bar || !this.fill || !this.text) return;
    const W = Math.round(Math.min(1, w?.arrestK ?? 0) * 50) / 50;
    if (W !== this.lastW) { this.lastW = W; this.fill.style.transform = `scaleX(${W})`; }
    const s = g.player.vehicle ? 'Police: hands up! Drive away or be arrested' : 'Police: hands up! Get away or be arrested';
    if (s !== this.lastText) { this.lastText = s; this.text.textContent = s; }
    // over the head (or the roof), never off the picture, never on the buttons
    const p = _p.copy(g.player.position); p.y += g.player.vehicle ? 2.6 : 2.3; p.project(g.gfx.camera);
    const ok = p.z < 1 && Math.abs(p.x) < 1, x = Math.round((ok ? THREE.MathUtils.clamp(p.x * 0.5 + 0.5, 0.38, 0.62) : 0.5) * innerWidth / 2) * 2, y = Math.round((ok ? THREE.MathUtils.clamp(0.5 - p.y * 0.5, 0.36, 0.6) : 0.42) * innerHeight / 2) * 2;
    const at = `translate(${x}px,${y}px) translate(-50%,-100%)`;
    if (at !== this.lastPos) { this.lastPos = at; this.bar.style.transform = at; }
  }

  debug() { return { active: true, visible: this.glints.visible || this.barOn, glints: this.glints.count, bust: this.barOn, fire: this.fd.debug() }; }
}
