import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import type { Game, System } from '../core/Game';

/**
 * Fortuna Airstrip - the ONE front for the strip (S4161: AirstripTowTug and AirstripWindsockChase folded in, then deleted).
 * Rest front, at (-420, 2022): only an AIRFIELD sign + one 2.5 m ring at the hangar door - nothing else.
 * Airborne only (live group): runway lights, PAPI, the windsock, plus the folded-in tow idea - a parked
 * tow tug with winch and a chocked plane waiting on the south apron (z 2006, clear of the runway 1972-1992).
 */
export class IslandAirfield implements System {
  private group = new THREE.Group();           // rest front only: AIRSTRIP sign + 2.5 m ring
  private live = new THREE.Group();            // lights, PAPI, windsock - airborne only
  private restRing: InstHandle | null = null;
  private lights: THREE.Points | null = null;
  private sock: THREE.Group | null = null;
  private sockArm: THREE.Group | null = null;
  private lamp: THREE.PointLight | null = null;
  private fix: THREE.InstancedMesh | null = null;
  private fixMat: THREE.MeshBasicMaterial | null = null;
  private pointsMat: THREE.PointsMaterial | null = null;
  private papiBase = -1;
  private papiPos = new THREE.Vector3();
  private strip: any = null;
  private cx = -450;
  private cz = 1982;
  private night: boolean | null = null;
  private papiKey = -1;
  private padsDone = false;
  private disposed = false;
  private flying = false;
  private t = 0;

  constructor(private game: Game) {
    (game as any).islandAirfield = this;
    this.group.name = 'island-airfield';
    this.live.name = 'island-airfield-live';
    this.live.visible = false;
    this.group.add(this.live);
    this.game.gfx.scene.add(this.group);
    try { this.buildRest(); } catch (e) { console.warn('island airfield rest front failed', e); }
    try { this.build(); } catch (e) { console.warn('island airfield failed', e); }
  }

  private buildRest() {
    const hx = -420, hz = 2022; // Fortuna hangar, apron south of the strip
    let y = 0;
    try { const gy = this.game.city.heightAt(hx, hz); if (Number.isFinite(gy)) y = gy; } catch { /* y 0 fallback */ }
    props.add(this.group, 'sign', { x: hx + 4, y, z: hz - 8, rotY: Math.PI, text: 'AIRFIELD', color: 0xff6a4a });
    this.restRing = inst.add('ring', { x: hx, y: y + 0.06, z: hz - 8, scale: 2.5, color: 0xff6a4a, owner: this.group });
  }

  private build() {
    const g = this.game, strip = (g.city as any).rural?.airstrips?.find((a: any) => /fortuna/i.test(a.name));
    if (!strip) return;
    this.strip = strip;
    this.cx = strip.x; this.cz = strip.z;
    const { x, z, len, width } = strip, c = Math.cos(strip.yaw), s = Math.sin(strip.yaw);
    const along = (d: number, lat: number) => new THREE.Vector3(x + s * d + c * lat, 0, z + c * d - s * lat);
    const pts: THREE.Vector3[] = [], cols: THREE.Color[] = [];
    const W = new THREE.Color(1, 0.95, 0.85).multiplyScalar(5), G = new THREE.Color(0.2, 1, 0.3).multiplyScalar(5), R = new THREE.Color(1, 0.1, 0.08).multiplyScalar(5);
    const add = (p: THREE.Vector3, col: THREE.Color) => { p.y = g.city.heightAt(p.x, p.z) + 0.25; pts.push(p); cols.push(col); };
    // white edge lights every 25 m (kept off the end bars), green threshold bar at the west end (approach end), red bar at the east end
    for (let d = -len / 2 + 25; d <= len / 2 - 25 + 0.1; d += 25) for (const l of [-1, 1]) add(along(d, l * (width / 2 - 0.8)), W);
    for (let l = -width / 2 + 1.5; l <= width / 2 - 1.5 + 0.01; l += 2) { add(along(-len / 2 + 2, l), G); add(along(len / 2 - 2, l), R); }
    // fixtures: 0.25 m emissive domes (also readable by day), one InstancedMesh, + a glow point on each for distance/bloom
    const fm = mats.uniqueBasic({ color: 0x555555, toneMapped: false });
    const fix = new THREE.InstancedMesh(new THREE.SphereGeometry(0.125, 8, 5), fm, pts.length);
    const mat = new THREE.Matrix4();
    pts.forEach((p, i) => { fix.setMatrixAt(i, mat.makeTranslation(p.x, p.y, p.z)); fix.setColorAt(i, cols[i].clone().multiplyScalar(0.2)); });
    fix.frustumCulled = false; this.live.add(fix); this.fix = fix; this.fixMat = fm;
    // Runway lights and PAPI merged into ONE Points / one material: PAPI is the last 4 points, recoloured on approach.
    const pp = along(-len / 2 + 300, width / 2 + 14); pp.y = g.city.heightAt(pp.x, pp.z) + 0.6; this.papiPos.copy(pp);
    const papiPts = [0, 1, 2, 3].map((i) => along(-len / 2 + 300, width / 2 + 14 + i * 3.2).setY(pp.y));
    this.papiBase = pts.length;
    const allPts = pts.concat(papiPts);
    const allCols: number[] = [];
    for (const k of cols) allCols.push(k.r, k.g, k.b);
    for (let i = 0; i < 12; i++) allCols.push(1);
    const geo = new THREE.BufferGeometry().setFromPoints(allPts);
    geo.setAttribute('color', new THREE.Float32BufferAttribute(allCols, 3));
    const pm = new THREE.PointsMaterial({ size: 4, sizeAttenuation: false, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, fog: false });
    const im = new THREE.Points(geo, pm); im.frustumCulled = false; im.visible = false;
    this.live.add(im); this.lights = im; this.pointsMat = pm;
    // windsock beside the west threshold (where you line up): 8 m pole, 3.6 m x 1.2 m striped sock, unlit so it always reads
    const sp = along(-len / 2 + 70, width / 2 + 9), gr = new THREE.Group();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.14, 8, 6), mats.std({ color: 0xeeeeee }));
    pole.position.y = 4;
    const sock = new THREE.Group(); sock.name = 'sock'; sock.position.y = 8.2;
    const paint = (g0: THREE.BufferGeometry, hex: number) => {
      const cc = new THREE.Color(hex), n = g0.attributes.position.count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = cc.r; a[i * 3 + 1] = cc.g; a[i * 3 + 2] = cc.b; }
      return g0.setAttribute('color', new THREE.BufferAttribute(a, 3));
    };
    const sockParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const r0 = 0.6 - i * 0.1, r1 = 0.6 - (i + 1) * 0.1;
      sockParts.push(paint(new THREE.CylinderGeometry(r1, r0, 0.9, 12, 1, true).rotateZ(Math.PI / 2).translate(0.45 + i * 0.9, 0, 0).toNonIndexed(), i % 2 ? 0xffffff : 0xff6a10));
    }
    sockParts.push(paint(new THREE.TorusGeometry(0.6, 0.04, 6, 14).rotateY(Math.PI / 2).toNonIndexed(), 0x222222));
    const mergedSock = mergeGeometries(sockParts, false);
    sockParts.forEach((g0) => g0.dispose());
    if (mergedSock) {
      const sockMesh = new THREE.Mesh(mergedSock, mats.basic({ vertexColors: true, side: THREE.DoubleSide, toneMapped: false }));
      sockMesh.castShadow = false; sock.add(sockMesh);
    }
    gr.add(pole, sock);
    const lamp = new THREE.PointLight(0xffe0b0, 0, 25, 2); lamp.name = 'lamp'; lamp.position.set(0, 9.5, 0); gr.add(lamp);
    gr.position.set(sp.x, g.city.heightAt(sp.x, sp.z), sp.z);
    this.live.add(gr); this.sock = gr; this.sockArm = sock; this.lamp = lamp;
    this.buildTow();
  }

  // Folded-in tug idea (deleted AirstripTowTug): a parked tow tug, winch and chocked plane on the
  // south apron, live/airborne only. One merged vertex-coloured mesh, no car spawn, nothing in the runway.
  private buildTow() {
    const g = this.game;
    const gy = (x: number, z: number) => { try { const y = g.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ } return 4; };
    const tint = (geo: THREE.BufferGeometry, hex: number) => {
      const c = new THREE.Color(hex), n = geo.attributes.position.count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(a, 3)); return geo;
    };
    const flat = (geo: THREE.BufferGeometry) => {
      if (geo.index) { const n = geo.toNonIndexed(); geo.dispose(); n.deleteAttribute('uv'); return n; }
      geo.deleteAttribute('uv'); return geo;
    };
    const part = (geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) => {
      geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz); geo.translate(x, y, z); return tint(flat(geo), hex);
    };
    const PZ = 2006, PY = gy(-442, PZ), TY = gy(-447, PZ); // local frame: plane at origin, tug 5 m west (local -z)
    const parts: THREE.BufferGeometry[] = [
      // plane: nose +z, wings along x, tail -z (mesh turned east below)
      part(new THREE.CylinderGeometry(0.85, 0.7, 9, 12), 0, PY + 1.15, 0, Math.PI / 2, 0, 0, 0xe8e4da),
      part(new THREE.SphereGeometry(0.85, 12, 8), 0, PY + 1.15, 4.5, 0, 0, 0, 0xd8b84a),
      part(new THREE.BoxGeometry(1.5, 0.55, 1.6), 0, PY + 1.65, 3.2, 0, 0, 0, 0x2a6fa8),
      part(new THREE.BoxGeometry(11, 0.16, 1.7), 0, PY + 1.35, 1.2, 0, 0, 0, 0xd23c2a),
      part(new THREE.BoxGeometry(0.16, 1.5, 1.5), 0, PY + 2.0, -4.2, 0, 0, 0, 0xd23c2a),
      part(new THREE.BoxGeometry(4.4, 0.12, 1.1), 0, PY + 1.9, -4.2, 0, 0, 0, 0xe8e4da),
      part(new THREE.BoxGeometry(0.3, 0.3, 1.2), 0, PY + 1.15, 5.0, 0, 0, 0, 0x3a3d42),
      // tug (local z -5): chassis along local z, cab, exhaust, winch drum on the front
      part(new THREE.BoxGeometry(1.6, 0.8, 3.4), 0, TY + 0.8, -5, 0, 0, 0, 0xffb020),
      part(new THREE.BoxGeometry(1.5, 1.2, 1.4), 0, TY + 1.9, -5.5, 0, 0, 0, 0x2a6fa8),
      part(new THREE.BoxGeometry(0.3, 1.4, 0.3), 0.6, TY + 1.8, -6.5, 0, 0, 0, 0x6e6a60),
      part(new THREE.CylinderGeometry(0.36, 0.36, 0.8, 12), 0, TY + 0.9, -3.4, 0, 0, Math.PI / 2, 0xffd23f),
      // winch + tow rope between tug front (local -3.5) and plane nose (local +4.5), low on the apron
      part(new THREE.BoxGeometry(1.1, 0.35, 0.9), 0, TY + 0.18, -3.2, 0, 0, 0, 0xb85c2e),
      part(new THREE.CylinderGeometry(0.36, 0.36, 0.8, 12), 0, TY + 0.72, -3.2, 0, 0, Math.PI / 2, 0xffd23f),
      part(new THREE.BoxGeometry(0.06, 0.06, 8), 0, TY + 0.95, 0.5, 0, 0, 0, 0x2b2b2b),
    ];
    for (const sx of [-1, 1]) {
      parts.push(part(new THREE.CylinderGeometry(0.32, 0.32, 0.18, 10), sx * 1.35, PY + 0.32, 1.2, 0, 0, Math.PI / 2, 0x15171a));
      parts.push(part(new THREE.CylinderGeometry(0.32, 0.32, 0.18, 10), sx * 0.55, PY + 0.32, -3.4, 0, 0, Math.PI / 2, 0x15171a));
      parts.push(part(new THREE.BoxGeometry(0.55, 0.32, 0.45), sx * 1.85, PY + 0.16, 1.2, 0, 0, sx * 0.3, 0xffd23f)); // wheel chocks
      parts.push(part(new THREE.CylinderGeometry(0.42, 0.42, 0.3, 10), sx * 0.85, TY + 0.42, -5 + (sx > 0 ? 1.1 : -1.1), 0, 0, Math.PI / 2, 0x15171a)); // tug wheels
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.25 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false;
    // local +z is the plane's nose and the tug's front: turn the whole apron set east (+x)
    mesh.rotation.y = Math.PI / 2; mesh.position.set(-442, 0, PZ);
    mesh.updateMatrix();
    this.live.add(mesh);
  }

  update(dt: number) {
    const cam0 = this.game.gfx.camera.position;
    if ((cam0.x - this.cx) * (cam0.x - this.cx) + (cam0.z - this.cz) * (cam0.z - this.cz) > 300 * 300) {
      this.group.visible = false; this.live.visible = false; return;
    }
    this.group.visible = true;
    const g = this.game as any;
    // Dressing appears only while a run is live: the player is airborne.
    const flying = !!((g as any).flying || (g as any).playerHeli?.flying);
    if (flying !== this.flying) { this.flying = flying; this.live.visible = flying; }
    if (!flying) { this.t += dt; this.stepPads(g); return; }
    this.t += dt;
    const h = g.gfx.timeOfDay, night = h > 18.3 || h < 5.7 || g.weather?.name === 'storm';
    if (night !== this.night) {
      this.night = night;
      if (this.lights) this.lights.visible = night;
      if (this.fixMat) this.fixMat.color.setScalar(night ? 4 : 0.45);
      if (this.lamp) this.lamp.intensity = night ? 40 : 0;
      this.papiKey = -1;
    }
    if (night && this.strip && this.lights && this.papiBase >= 0) {
      // approach side = west of the PAPI (strip axis behind it); elevation of the camera above the light bar
      const cam = g.gfx.camera.position, sx = Math.sin(this.strip.yaw), sz = Math.cos(this.strip.yaw);
      const dAlong = (this.papiPos.x - cam.x) * sx + (this.papiPos.z - cam.z) * sz, dh = cam.y - this.papiPos.y;
      const el = dAlong > 20 ? Math.atan2(dh, dAlong) * 57.2958 : -99;
      let key = 0;
      for (let i = 0; i < 4; i++) if (el > 2.5 + i * 0.33) key |= 1 << i;
      if (key !== this.papiKey) {
        this.papiKey = key;
        const col = this.lights.geometry.getAttribute('color') as THREE.BufferAttribute;
        for (let i = 0; i < 4; i++) { const white = !!(key & (1 << i)); col.setXYZ(this.papiBase + i, white ? 5 : 5, white ? 4.8 : 0.25, white ? 4.2 : 0.2); }
        col.needsUpdate = true;
      }
    }
    if (this.sock) {
      const wind = this.t * 0.1;
      this.sock.rotation.y = 0.35 * Math.sin(wind) + 0.12 * Math.sin(this.t * 0.9);
      if (this.sockArm) { this.sockArm.rotation.z = -0.35 + 0.18 * Math.sin(this.t * 2.3); this.sockArm.rotation.y = 0; }
    }
    this.stepPads(g);
  }

  private stepPads(g: any) {
    if (!this.padsDone && g.playerHeli?.crafts) {
      this.padsDone = true;
      try {
        // landable heli spawns on the helipads that the world agent placed
        const Craft = g.playerHeli.crafts[0]?.constructor;
        if (Craft) for (const p of [{ x: -170, y: 26.5, z: 1734, yaw: Math.PI / 2 }, { x: 41, y: 184, z: -41, yaw: 0 }]) g.playerHeli.crafts.push(new Craft(g, new THREE.Vector3(p.x, p.y + 0.18 + 1.75, p.z), p.yaw));
      } catch (e) { console.warn('pad helis failed', e); }
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.restRing?.remove(); this.restRing = null;
    this.game.gfx.scene.remove(this.group);
    this.live.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh || (o as THREE.Points).isPoints || (o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.Mesh).geometry?.dispose(); });
    this.fixMat?.dispose();
    this.pointsMat?.dispose();
    this.fix = this.lights = this.sock = this.sockArm = this.lamp = null;
    this.fixMat = this.pointsMat = null;
    delete (this.game as any).islandAirfield;
  }
}
