import * as THREE from 'three';
import type { Game } from '../core/Game';
import { mats } from '../render/Mats';
import { IS_MOBILE } from '../core/Tier';

const CARS = IS_MOBILE ? 5 : 14, BEAMS = IS_MOBILE ? 0 : 8, FAR2 = 230 * 230;
const OFF = typeof location !== 'undefined' && /[?&]chaselights=0\b/.test(location.search);
const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _q = new THREE.Quaternion(), _c = new THREE.Color(), _e = new THREE.Euler();
const FLAT = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);

/**
 * Emergency lights that light the street: every car with its siren on throws a red and a blue pool on the road and a glow in the air, in the
 * double-flash rhythm of real light bars, and officers who lost the player at night search with torches. Three draw calls, no real lights,
 * nothing drawn while no siren is on. `?chaselights=0` switches it off.
 */
export class ChaseLights {
  private pools: THREE.InstancedMesh;
  private halos: THREE.InstancedMesh;
  private beams: THREE.InstancedMesh | null = null;
  private seen = 0;
  /** x, z, side of the pools laid this frame */
  private laid = new Float32Array(CARS * 6);
  /** brightness of the pools on the road */
  gain = 1;

  constructor(private game: Game) {
    (game as any).chaseLights = this;
    const cv = document.createElement('canvas'); cv.width = cv.height = 128;
    const c = cv.getContext('2d')!, gr = c.createRadialGradient(64, 64, 0, 64, 64, 63);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,255,255,.5)'); gr.addColorStop(0.6, 'rgba(255,255,255,.13)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = gr; c.fillRect(0, 0, 128, 128);
    const map = new THREE.CanvasTexture(cv), glow = { map, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false };
    this.pools = this.mesh('chase-pools', new THREE.PlaneGeometry(1, 1), mats.uniqueBasic({ ...glow }), CARS * 2 + BEAMS, 3);
    this.halos = this.mesh('chase-halos', new THREE.PlaneGeometry(1, 1), mats.uniqueBasic({ ...glow, fog: false }), CARS * 4, 8);
    if (BEAMS) {
      // a torch beam: a cone along +Z, bright at the hand and gone at the far end
      const geo = new THREE.ConeGeometry(1.5, 11, 12, 1, true).rotateX(-Math.PI / 2).translate(0, 0, 5.5), pos = geo.attributes.position, col = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) col.fill(pos.getZ(i) < 1 ? 0.1 : 0, i * 3, i * 3 + 3);
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      this.beams = this.mesh('chase-beams', geo, mats.uniqueBasic({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false }), BEAMS, 7);
    }
  }

  private mesh(name: string, geo: THREE.BufferGeometry, mat: THREE.Material, n: number, order: number) {
    const im = new THREE.InstancedMesh(geo, mat, n);
    im.name = name; im.frustumCulled = false; im.visible = false; im.count = 0; im.renderOrder = order; im.castShadow = im.receiveShadow = false;
    for (let i = 0; i < n; i++) im.setColorAt(i, _c.set(0xffffff));
    this.game.gfx.scene.add(im);
    return im;
  }

  update() {
    if (OFF) return;
    const g = this.game, cam = g.gfx.camera, now = g.time, night = Math.min(1, Math.max(0, (g.gfx as any).night ?? 0));
    let np = 0, nh = 0, nb = 0, cars = 0;
    const wash = (0.3 + 0.7 * night) * this.gain;
    for (const v of g.vehicles) {
      if (cars >= CARS) break;
      if (!v.siren || v.destroyed || v.position.distanceToSquared(cam.position) > FAR2) continue;
      cars++;
      // two quick flashes on one side, then two on the other; every car a little out of step
      const t = (now * 1.9 + v.position.x * 0.013 + (v.spec.mass % 7) * 0.13) % 1, sx = Math.cos(v.yaw), sz = -Math.sin(v.yaw), y = v.position.y;
      for (let side = 0; side < 2; side++) {
        const k = (t * 2 - side + 2) % 2, on = k < 1 ? (k % 0.5 < 0.27 ? 1 : 0.12) : 0;
        if (on === 0) continue;
        const w = side ? 1 : -1;
        const r = side ? 0.12 : 3.4, gr = side ? 0.42 : 0.1, b = side ? 4 : 0.16;
        // light on the road: gone about 8 m from the car. Pools of one colour that lie on each other share their light, so ten cars never paint the street solid
        _p.set(v.position.x + sx * w * 3.3, y - 0.34, v.position.z + sz * w * 3.3); let near2 = 0;
        for (let i = 0; i < np; i++) if (this.laid[i * 3 + 2] === side && (this.laid[i * 3] - _p.x) ** 2 + (this.laid[i * 3 + 1] - _p.z) ** 2 < 64) near2++;
        this.laid[np * 3] = _p.x; this.laid[np * 3 + 1] = _p.z; this.laid[np * 3 + 2] = side;
        const lit = (on * wash) / (1 + near2) ** 2; // 1 + 1/4 + 1/9 ... stays under 1.65
        this.pools.setMatrixAt(np, _m.compose(_p, FLAT, _s.set(9.5, 9.5, 1)));
        this.pools.setColorAt(np++, _c.setRGB(r * lit * 0.017, gr * lit * 0.017, b * lit * 0.018));
        const near = THREE.MathUtils.clamp((v.position.distanceTo(cam.position) - 4) / 8, 0.08, 1); // right at the lens it would fill the picture
        const own = v.userData.bar as number[] | undefined, bar = own ?? (v.userData.roofLamp as number[] | undefined), size = (own ? near * (0.5 + 0.5 * night) : 0.35) * (0.6 + 0.4 * on); // half a light bar is 0.3-0.5 m wide
        const hx = bar ? Math.abs(bar[0]) : 0.42; _p.set(w * hx, bar ? bar[1] + 0.03 : 0.95, bar ? bar[2] : 0).applyQuaternion(v.mesh.quaternion).add(v.mesh.position); // on the lamp itself
        const fade = 1 - THREE.MathUtils.smoothstep(_p.distanceTo(cam.position), 110, 225);
        this.halos.setMatrixAt(nh, _m.compose(_p, cam.quaternion, _s.set(size, size, 1)));
        this.halos.setColorAt(nh++, _c.setRGB(r * on * 0.28 * fade, gr * on * 0.28 * fade, b * on * 0.3 * fade));
        if (!own) { this.halos.setMatrixAt(nh, _m.compose(_p, cam.quaternion, _s.set(0.14, 0.14, 1))); this.halos.setColorAt(nh++, _c.setRGB(r * on * fade, gr * on * fade, b * on * fade)); } // no bar: the lamp itself
      }
    }
    const w = g.wanted as any, cops = (g as any).footCops?.cops as { alive: boolean; mode: string; position: THREE.Vector3; yaw: number }[] | undefined;
    if (this.beams && night > 0.35 && cops && w.level > 0 && w.unseen > 1.5) for (const c of cops) {
      if (nb >= BEAMS) break;
      if (!c.alive || c.mode !== 'combat') continue;
      const sway = Math.sin(now * 1.7 + c.position.x) * 0.35, yaw = c.yaw + sway;
      _q.setFromEuler(_e.set(0.13, yaw, 0, 'YXZ'));
      _p.set(c.position.x + Math.sin(c.yaw) * 0.35, c.position.y + 1.35, c.position.z + Math.cos(c.yaw) * 0.35);
      this.beams.setMatrixAt(nb++, _m.compose(_p, _q, _s.setScalar(1)));
      _p.set(c.position.x + Math.sin(yaw) * 9, c.position.y + 0.1, c.position.z + Math.cos(yaw) * 9);
      this.pools.setMatrixAt(np, _m.compose(_p, FLAT, _s.set(5, 5, 1)));
      this.pools.setColorAt(np++, _c.setRGB(0.22, 0.21, 0.18));
    }
    this.show(this.pools, np); this.show(this.halos, nh);
    if (this.beams) this.show(this.beams, nb);
    this.seen = nh;
  }

  private show(im: THREE.InstancedMesh, n: number) {
    if (n) { im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true; }
    if (im.count !== n) { im.count = n; im.visible = n > 0; }
  }

  debug() { return { active: !OFF, visible: this.seen > 0, halos: this.halos.count, pools: this.pools.count, beams: this.beams?.count ?? 0 }; }
}
