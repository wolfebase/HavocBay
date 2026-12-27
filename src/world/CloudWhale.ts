/**
 * S217 — The Cloud Whale. A 45 m inflatable whale drifts a 700 m loop over
 * downtown at y 110–140 m, tethered by cable to a ground pad at (-225, 264).
 * Press E at the pad (A/D to choose RIDE / TEND) for a 10 dollar basket ride
 * with 3 sky photo rings (25 dollars each), or a 5-minute tending shift
 * checking 6 tether points in order (120–250 dollars). The whale spouts a
 * soft water plume every 90 s. Whale + gondola are one merged mesh, people
 * and ring markers are one InstancedMesh each, spout is one Points pool.
 * Daytime and dusk only (07:00–20:00); all work skipped when the player is
 * > 600 m from both the whale and the pad.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const RADIUS = 350;
const LOOP_SECS = 360;
const START = 7, END = 20, MAX_DIST = 600;
const PAD_X = -225, PAD_Z = 264;
const RIDE_COST = 10, PHOTO_PAY = 25, SPOUT_EVERY = 90;
const TEND_SECS = 300, TEND_POINTS = 6, TEND_HOLD = 2;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

/** Whale + gondola, +Z forward, origin at the body centre. */
function whaleGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(1, 26, 18).toNonIndexed(); body.deleteAttribute('uv');
  const bp = body.attributes.position as THREE.BufferAttribute;
  const col = new Float32Array(bp.count * 3);
  const top = new THREE.Color(0x5f8fc4), belly = new THREE.Color(0xeef3ee), mid = new THREE.Color(0x9dbfd6);
  for (let i = 0; i < bp.count; i++) {
    let x = bp.getX(i), y = bp.getY(i), z = bp.getZ(i);
    // Taper to a tail stock at -Z, blunt nose at +Z.
    if (z < -0.3) { const f = 1 - Math.min(0.78, (-z - 0.3) / 0.7 * 0.78); x *= f; y *= f; }
    x *= 7.5; y *= 8.2; z *= 22.5;
    bp.setXYZ(i, x, y, z);
    const c = y < -2.2 ? belly : y < 1.5 ? mid : top;
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  body.setAttribute('color', new THREE.BufferAttribute(col, 3));
  body.computeVertexNormals();
  parts.push(body);
  // Fluke: two flattened blades at the tail, spread horizontally.
  for (const s of [-1, 1]) {
    const f = new THREE.BoxGeometry(11, 0.9, 5); f.rotateY(s * 0.28); f.rotateZ(s * 0.12);
    f.translate(s * 5.2, 0.4, -22.4);
    parts.push(tint(flat(f), 0x4a7aae));
  }
  // Pectoral fins, swept back.
  for (const s of [-1, 1]) {
    const fin = new THREE.BoxGeometry(9, 0.8, 5.5); fin.rotateZ(s * 0.55); fin.rotateY(s * -0.35);
    fin.translate(s * 8.6, -3.4, 3.5);
    parts.push(tint(flat(fin), 0x6b9cc9));
  }
  // Eyes + blowhole.
  for (const s of [-1, 1]) parts.push(tint(flat(new THREE.SphereGeometry(0.85, 10, 8).translate(s * 5.6, 1.2, 16.5)), 0x101820));
  parts.push(tint(flat(new THREE.CylinderGeometry(0.9, 1.2, 1.2, 10).translate(0, 8.1, 13)), 0x3d5f86));
  // Gondola basket + canopy + 4 ropes to the belly.
  parts.push(tint(flat(new THREE.BoxGeometry(4.6, 2.6, 5.4).translate(0, -12.6, 0)), 0x8a5a2e));
  parts.push(tint(flat(new THREE.BoxGeometry(5.2, 0.4, 6).translate(0, -11.2, 0)), 0x5a3a1e));
  parts.push(tint(flat(new THREE.BoxGeometry(4.2, 1.6, 4.6).translate(0, -10.2, 0)), 0xd8452e));
  parts.push(tint(flat(new THREE.CylinderGeometry(0.55, 0.65, 1.4, 10).translate(0, -11.9, 0)), 0x2b2f36));
  for (const sx of [-2, 2]) for (const sz of [-2.2, 2.2]) {
    const rope = new THREE.CylinderGeometry(0.14, 0.14, 6.4, 5);
    rope.translate(sx * 0.8, -9.2, sz * 0.8);
    parts.push(tint(flat(rope), 0x33383f));
  }
  return mergeGeometries(parts, false)!;
}

/** Ground pad kit: platform, sign board, bollards, crates. */
function padGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(tint(flat(new THREE.CylinderGeometry(6.5, 7, 0.5, 24).translate(0, 0.25, 0)), 0x3f4a55));
  parts.push(tint(flat(new THREE.CylinderGeometry(5.6, 5.6, 0.12, 24).translate(0, 0.52, 0)), 0x2e6f8a));
  for (let i = 0; i < 6; i++) {
    const a = (i / TEND_POINTS) * Math.PI * 2;
    parts.push(tint(flat(new THREE.CylinderGeometry(0.45, 0.5, 1.1, 8).translate(Math.cos(a) * 6.2, 1.05, Math.sin(a) * 6.2)), 0xd8b13a));
  }
  parts.push(tint(flat(new THREE.BoxGeometry(3.4, 2.6, 0.35).translate(-4.6, 1.5, -4.6)), 0x22404f));
  parts.push(tint(flat(new THREE.BoxGeometry(3.6, 0.3, 0.5).translate(-4.6, 2.95, -4.6)), 0xffd23a));
  parts.push(tint(flat(new THREE.BoxGeometry(1.3, 1.3, 1.3).translate(4.4, 0.9, 3.6)), 0x9a6a34));
  parts.push(tint(flat(new THREE.BoxGeometry(1.1, 1.1, 1.1).translate(5.4, 1.3, 3.2)), 0x7a8a99));
  return mergeGeometries(parts, false)!;
}

/** Low-poly person, +Z forward: body, head, legs. */
function personGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(tint(flat(new THREE.CylinderGeometry(0.26, 0.3, 0.85, 8).translate(0, 0.95, 0)), 0xffffff));
  parts.push(tint(flat(new THREE.SphereGeometry(0.22, 10, 8).translate(0, 1.62, 0)), 0xf0c8a0));
  for (const s of [-1, 1]) {
    parts.push(tint(flat(new THREE.CylinderGeometry(0.09, 0.09, 0.55, 6).translate(s * 0.14, 0.28, 0)), 0x3a3f47));
    parts.push(tint(flat(new THREE.CylinderGeometry(0.07, 0.07, 0.6, 6).translate(s * 0.36, 1.05, 0)), 0x2b2f36));
  }
  return mergeGeometries(parts, false)!;
}

const SPOUT_MAX = 240;
export class CloudWhale implements System {
  static anchor = { x: 0, z: 0, r: 440 };
  static spot = [408, 112, 70, 350, 125, 0]; // camera in the air ahead of the whale; moves with it, see update()
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  readonly position = new THREE.Vector3(350, 125, 0);
  private whale: THREE.Mesh;
  private whaleMat: THREE.MeshStandardMaterial;
  private pad: THREE.Mesh;
  private people!: THREE.InstancedMesh;
  private rings!: THREE.InstancedMesh;
  private ringMat: THREE.MeshBasicMaterial;
  private spout!: THREE.Points;
  private spoutGeo: THREE.BufferGeometry;
  private spoutPos = new Float32Array(SPOUT_MAX * 3);
  private spoutLife = new Float32Array(SPOUT_MAX);
  private spoutMaxLife = new Float32Array(SPOUT_MAX);
  private spoutVel = new Float32Array(SPOUT_MAX * 3);
  private spoutHead = 0; private spoutTimer = SPOUT_EVERY; private spouting = 0;
  private tetherGeo: THREE.BufferGeometry;
  private tetherPos = new Float32Array(6);
  private angle = 0;
  private riding = false; private rideUntil = 0; private photos = 0; private photoDone = [false, false, false];
  private tending = false; private tendUntil = 0; private tendNext = 0; private tendHold = 0;
  private mode: 'ride' | 'tend' = 'ride';
  private wasActive = false; private announced = false;
  private hint: HTMLDivElement;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmpColor = new THREE.Color();
  private ringPos: { x: number; y: number; z: number }[] = [];

  constructor(private game: Game) {
    (game as any).cloudWhale = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);

    this.whaleMat = mats.unique({ vertexColors: true, roughness: 0.55, metalness: 0.05, emissive: 0xff8a3d, emissiveIntensity: 0 });
    this.whale = new THREE.Mesh(whaleGeometry(), this.whaleMat);
    this.whale.name = 'cloud-whale'; this.whale.frustumCulled = false; this.whale.visible = false;
    game.gfx.scene.add(this.whale);

    const padMat = mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.1 });
    this.pad = new THREE.Mesh(padGeometry(), padMat);
    this.pad.name = 'cloud-whale-pad'; this.pad.frustumCulled = false; this.pad.visible = false;
    this.pad.position.set(PAD_X, 0.18, PAD_Z);
    game.gfx.scene.add(this.pad);

    // People: 5 in the gondola (keeper + 4) + 4 ground crew on the pad.
    this.people = new THREE.InstancedMesh(personGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), 9);
    this.people.name = 'cloud-whale-people'; this.people.frustumCulled = false; this.people.visible = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const coats = [0xd8452e, 0x2456d6, 0x2fa84f, 0xe8b13a, 0x8a4fd8, 0x22b8c8, 0xc8542e, 0x4a7a3a, 0x6b4a8a];
    for (let i = 0; i < 9; i++) this.people.setColorAt(i, this.tmpColor.setHex(coats[i]));
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.people);
    this.folk = dressPeople(this.people, 'casual', { trial: true, owner: this.people });

    // Ring markers: 6 ground tether rings + 3 sky photo rings.
    this.ringMat = mats.uniqueBasic({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false });
    this.rings = new THREE.InstancedMesh(new THREE.TorusGeometry(1, 0.1, 8, 28), this.ringMat, TEND_POINTS + 3);
    this.rings.name = 'cloud-whale-rings'; this.rings.frustumCulled = false; this.rings.visible = false;
    this.rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < TEND_POINTS; i++) this.rings.setColorAt(i, this.tmpColor.setHex(0x22d8ff));
    for (let i = 0; i < 3; i++) this.rings.setColorAt(TEND_POINTS + i, this.tmpColor.setHex(0xffd23a));
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + 0.6;
      this.ringPos.push({ x: Math.cos(a) * RADIUS, y: this.altAt(a), z: Math.sin(a) * RADIUS });
    }
    game.gfx.scene.add(this.rings);

    // Spout plume: pooled Points, alpha from remaining life.
    for (let i = 0; i < SPOUT_MAX; i++) { this.spoutPos[i * 3 + 1] = -999; this.spoutMaxLife[i] = 1; }
    this.spoutGeo = new THREE.BufferGeometry();
    this.spoutGeo.setAttribute('position', new THREE.BufferAttribute(this.spoutPos, 3).setUsage(THREE.DynamicDrawUsage));
    const lifeAttr = new Float32Array(SPOUT_MAX);
    this.spoutGeo.setAttribute('aLife', new THREE.BufferAttribute(lifeAttr, 1).setUsage(THREE.DynamicDrawUsage));
    const spoutMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uPR: { value: 1 } },
      vertexShader: /* glsl */ `
        attribute float aLife; uniform float uTime, uPR; varying float vA;
        void main() { vA = aLife;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp(2.2 * uPR * 420.0 / max(1.0, -mv.z) * (1.4 - aLife * 0.6), 1.0, 40.0); }`,
      fragmentShader: /* glsl */ `
        varying float vA;
        void main() { float d = length(gl_PointCoord - 0.5) * 2.0;
          float a = smoothstep(1.0, 0.1, d) * clamp(vA, 0.0, 1.0) * 0.75;
          gl_FragColor = vec4(vec3(0.75, 0.88, 1.0) * (0.8 + 0.4 * vA), a); }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    });
    this.spout = new THREE.Points(this.spoutGeo, spoutMat);
    this.spout.name = 'cloud-whale-spout'; this.spout.frustumCulled = false; this.spout.visible = false;
    this.spout.renderOrder = 6;
    game.gfx.scene.add(this.spout);

    this.tetherGeo = new THREE.BufferGeometry();
    this.tetherGeo.setAttribute('position', new THREE.BufferAttribute(this.tetherPos, 3).setUsage(THREE.DynamicDrawUsage));
    const tether = new THREE.Line(this.tetherGeo, new THREE.LineBasicMaterial({ color: 0xaac4d8, transparent: true, opacity: 0.65 }));
    tether.name = 'cloud-whale-tether'; tether.frustumCulled = false; tether.visible = false;
    game.gfx.scene.add(tether);
    (this as any)._tether = tether;
  }

  private altAt(a: number): number { return 125 + Math.sin(a * 2 + 0.7) * 14; }

  debug() {
    return {
      active: this.wasActive, visible: this.whale.visible, altitude: +this.position.y.toFixed(1),
      riders: this.riding ? 1 : 0, riding: this.riding, photos: this.photos,
      tending: this.tending, tendNext: this.tending ? this.tendNext : -1,
      x: +this.position.x.toFixed(1), z: +this.position.z.toFixed(1),
      tod: +this.game.gfx.timeOfDay.toFixed(2), spouting: this.spouting > 0,
    };
  }

  private setPerson(i: number, x: number, y: number, z: number, yaw: number, on: boolean) {
    if (!on) { this.scl.set(0, 0, 0); this.mat.compose(this.pos.set(0, -999, 0), this.quat.identity(), this.scl); }
    else { this.euler.set(0, yaw, 0); this.quat.setFromEuler(this.euler); this.pos.set(x, y, z); this.scl.set(1, 1, 1); this.mat.compose(this.pos, this.quat, this.scl); }
    this.people.setMatrixAt(i, this.mat);
  }
  private setRing(i: number, x: number, y: number, z: number, scale: number, on: boolean) {
    if (!on) { this.scl.set(0, 0, 0); this.mat.compose(this.pos.set(0, -999, 0), this.quat.identity(), this.scl); }
    else { this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler); this.pos.set(x, y, z); this.scl.set(scale, scale, scale); this.mat.compose(this.pos, this.quat, this.scl); }
    this.rings.setMatrixAt(i, this.mat);
  }
  private toast(big: string, small = '') { this.game.bus.emit('toast', { big, small }); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }

  private board() {
    if (this.game.player.cash < RIDE_COST) { this.toast('CLOUD WHALE', `The basket ride is ${RIDE_COST} dollars`); return; }
    this.pay(-RIDE_COST, 'cloud whale ride');
    this.riding = true; this.rideUntil = this.game.time + LOOP_SECS;
    this.photos = 0; this.photoDone = [false, false, false];
    this.game.player.frozen = true; this.game.player.velocity.set(0, 0, 0);
    this.toast('CLOUD WHALE', 'Riding the loop - E at a gold photo ring for 25 dollars, E again to winch home');
  }
  private disembark(reason: string) {
    this.riding = false; this.game.player.frozen = false;
    this.game.player.teleport(new THREE.Vector3(PAD_X, 0.3, PAD_Z));
    this.toast('BACK AT THE PAD', reason);
  }
  private startTend() {
    this.tending = true; this.tendUntil = this.game.time + TEND_SECS; this.tendNext = 0; this.tendHold = 0;
    this.toast('TENDING SHIFT', 'Hold E at each cyan ring in order - 6 rings, 5 minutes');
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const tod = g.gfx.timeOfDay;
    const active = tod >= START && tod < END;
    const padDist = Math.hypot(p.x - PAD_X, p.z - PAD_Z);
    const whaleX = Math.cos(this.angle) * RADIUS, whaleZ = Math.sin(this.angle) * RADIUS;
    const whaleY = this.altAt(this.angle);
    const whaleDist = Math.hypot(p.x - whaleX, p.z - whaleZ);
    if (this.riding && !active) this.disembark('The whale grounds for the night - winched home');
    { const ca = this.angle + 0.18, cr = RADIUS + 38; CloudWhale.spot = [Math.cos(ca) * cr, whaleY - 13, Math.sin(ca) * cr, whaleX, whaleY, whaleZ]; } // before the return: the show asks for it from afar
    if (!active || (whaleDist > MAX_DIST && padDist > MAX_DIST && !this.riding)) {
      this.wasActive = false; this.whale.visible = false; this.pad.visible = false;
      this.people.visible = false; this.rings.visible = false; this.spout.visible = false;
      ((this as any)._tether as THREE.Line).visible = false;
      this.setHint(''); return;
    }
    if (!this.wasActive && active) {
      this.wasActive = true;
      if (!this.announced) { this.announced = true; this.toast('THE CLOUD WHALE', 'A 45 m inflatable whale loops overhead - basket rides at the pad, (-225, 264)'); }
    }
    const nearWhale = whaleDist <= MAX_DIST, nearPad = padDist <= MAX_DIST;
    this.angle = (this.angle + dt * (Math.PI * 2 / LOOP_SECS)) % (Math.PI * 2);
    const wx = Math.cos(this.angle) * RADIUS, wz = Math.sin(this.angle) * RADIUS, wy = this.altAt(this.angle);
    const yaw = Math.atan2(-Math.sin(this.angle), Math.cos(this.angle));
    this.euler.set(Math.sin(g.time * 0.5) * 0.02, yaw, Math.cos(g.time * 0.4) * 0.015, 'YXZ');
    this.quat.setFromEuler(this.euler);
    this.pos.set(wx, wy, wz); this.scl.set(1, 1, 1);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.whale.visible = nearWhale || this.riding;
    this.whale.position.copy(this.pos); this.whale.quaternion.copy(this.quat);
    this.position.copy(this.pos);
    // Dusk tail glow.
    const dusk = THREE.MathUtils.clamp((tod - 17.5) / 1.2, 0, 1) * (tod < 19.5 ? 1 : Math.max(0, 1 - (tod - 19.5) / 0.5));
    this.whaleMat.emissiveIntensity = dusk * 0.55;

    // Tether line: belly to pad anchor.
    this.tetherPos[0] = wx; this.tetherPos[1] = wy - 10; this.tetherPos[2] = wz;
    this.tetherPos[3] = PAD_X; this.tetherPos[4] = 1.2; this.tetherPos[5] = PAD_Z;
    this.tetherGeo.getAttribute('position').needsUpdate = true;
    ((this as any)._tether as THREE.Line).visible = nearWhale || nearPad;

    // People: gondola seats ride the whale; crew stand on the pad.
    this.people.visible = nearWhale || nearPad || this.riding;
    const cos = Math.cos(yaw), sin = Math.sin(yaw);
    const seatOff: [number, number][] = [[-1.2, -1.2], [1.2, -1.2], [-1.2, 1.2], [1.2, 1.2], [0, 0]];
    for (let k = 0; k < 5; k++) {
      const [ox, oz] = seatOff[k];
      this.setPerson(k, wx + ox * cos + oz * sin, wy - 10.9, wz - ox * sin + oz * cos, yaw, nearWhale || this.riding);
    }
    const crewA = [[-2.5, -2], [2.5, -2], [-2.5, 2.5], [2.5, 2.5]] as const;
    for (let k = 0; k < 4; k++) this.setPerson(5 + k, PAD_X + crewA[k][0], 0.5, PAD_Z + crewA[k][1], g.time * 0.3 + k, nearPad);
    this.people.instanceMatrix.needsUpdate = true;

    // Rings: ground tether points + sky photo rings.
    this.rings.visible = nearPad || nearWhale || this.riding;
    for (let i = 0; i < TEND_POINTS; i++) {
      const a = (i / TEND_POINTS) * Math.PI * 2;
      const on = nearPad && (this.tending ? i === this.tendNext : true);
      this.setRing(i, PAD_X + Math.cos(a) * 6.2, 0.85, PAD_Z + Math.sin(a) * 6.2, this.tending && i === this.tendNext ? 1.6 : 1.15, on);
    }
    for (let i = 0; i < 3; i++) {
      const r = this.ringPos[i];
      const got = this.riding && this.photoDone[i];
      this.setRing(TEND_POINTS + i, r.x, r.y, r.z, got ? 0.5 : 8, nearWhale || this.riding);
    }
    this.rings.instanceMatrix.needsUpdate = true;
    this.pad.visible = nearPad;
    this.ringMat.opacity = 0.65 + 0.3 * Math.sin(g.time * 3);

    // Spout plume every 90 s.
    this.spoutTimer -= dt;
    if (this.spoutTimer <= 0) { this.spoutTimer = SPOUT_EVERY; this.spouting = 3; this.toast('THE WHALE SPOUTS', 'Water raining harmlessly on the avenue below'); }
    if (this.spouting > 0) {
      this.spouting -= dt;
      const bx = wx + Math.sin(yaw) * 13, bz = wz + Math.cos(yaw) * 13;
      const n = this.spouting > 0 ? 4 : 0;
      for (let k = 0; k < n; k++) {
        const i = this.spoutHead; this.spoutHead = (this.spoutHead + 1) % SPOUT_MAX;
        this.spoutPos[i * 3] = bx + (Math.random() - 0.5) * 1.5;
        this.spoutPos[i * 3 + 1] = wy + 7.5;
        this.spoutPos[i * 3 + 2] = bz + (Math.random() - 0.5) * 1.5;
        this.spoutVel[i * 3] = (Math.random() - 0.5) * 3;
        this.spoutVel[i * 3 + 1] = 11 + Math.random() * 5;
        this.spoutVel[i * 3 + 2] = (Math.random() - 0.5) * 3;
        this.spoutLife[i] = 5 + Math.random() * 2; this.spoutMaxLife[i] = this.spoutLife[i];
      }
    }
    this.spout.visible = nearWhale || this.riding;
    let anyAlive = false;
    const lifeAttr = this.spoutGeo.getAttribute('aLife') as THREE.BufferAttribute;
    for (let i = 0; i < SPOUT_MAX; i++) {
      if (this.spoutLife[i] <= 0) { if (this.spoutPos[i * 3 + 1] !== -999) this.spoutPos[i * 3 + 1] = -999; continue; }
      anyAlive = true;
      this.spoutVel[i * 3 + 1] -= 3.2 * dt;
      this.spoutPos[i * 3] += this.spoutVel[i * 3] * dt;
      this.spoutPos[i * 3 + 1] += this.spoutVel[i * 3 + 1] * dt;
      this.spoutPos[i * 3 + 2] += this.spoutVel[i * 3 + 2] * dt;
      this.spoutLife[i] -= dt;
      if (this.spoutPos[i * 3 + 1] < 0.4 || this.spoutLife[i] <= 0) { this.spoutLife[i] = 0; this.spoutPos[i * 3 + 1] = -999; }
      else (lifeAttr.array as Float32Array)[i] = THREE.MathUtils.clamp(this.spoutLife[i] / this.spoutMaxLife[i], 0, 1);
    }
    if (anyAlive || this.spouting > 0) {
      this.spoutGeo.getAttribute('position').needsUpdate = true; lifeAttr.needsUpdate = true;
      (this.spout.material as THREE.ShaderMaterial).uniforms.uTime.value = g.time;
      (this.spout.material as THREE.ShaderMaterial).uniforms.uPR.value = g.gfx.renderer.getPixelRatio();
    } else this.spout.visible = false;

    // Ride / tend state.
    let hint = '';
    if (this.riding) {
      if (g.time >= this.rideUntil) this.disembark('Full loop complete - the winch brings you home');
      else {
        const sx = wx + Math.sin(yaw) * 1.2, sz = wz + Math.cos(yaw) * 1.2;
        g.player.body.setTranslation({ x: sx, y: wy - 10.9 + 0.94, z: sz }, true);
        g.player.velocity.set(0, 0, 0); g.player.facing = yaw;
        if (g.input.pressed('KeyE')) {
          let used = false;
          for (let i = 0; i < 3; i++) {
            const r = this.ringPos[i];
            if (!this.photoDone[i] && Math.hypot(g.player.position.x - r.x, g.player.position.y - r.y, g.player.position.z - r.z) < 30) {
              this.photoDone[i] = true; this.photos++; this.pay(PHOTO_PAY, 'cloud whale photo');
              this.toast('PHOTO BONUS', `Gold ring ${i + 1} photographed - 25 dollars`); used = true; break;
            }
          }
          if (!used) this.disembark('Winched back to the pad');
        }
        hint = `CLOUD WHALE - photos ${this.photos}/3 - E at a gold ring, or E to winch home`;
      }
    } else if (this.tending) {
      if (g.time >= this.tendUntil) {
        this.tending = false; this.toast('SHIFT OVER', 'The rings are still leaking - no pay this time');
      } else {
        const a = (this.tendNext / TEND_POINTS) * Math.PI * 2;
        const tx = PAD_X + Math.cos(a) * 6.2, tz = PAD_Z + Math.sin(a) * 6.2;
        if (Math.hypot(p.x - tx, p.z - tz) < 3.2 && g.input.down('KeyE')) {
          this.tendHold += dt;
          if (this.tendHold >= TEND_HOLD) {
            this.tendHold = 0; this.tendNext++;
            if (this.tendNext >= TEND_POINTS) {
              this.tending = false;
              const payAmt = 120 + Math.floor(Math.random() * 131);
              this.pay(payAmt, 'cloud whale tending shift');
              this.toast('TENDING SHIFT DONE', `${payAmt} dollars - all six tether points tight`);
            } else this.toast('TETHER TIGHT', `Ring ${this.tendNext} of ${TEND_POINTS} done - next ring glows cyan`);
          }
        } else this.tendHold = Math.max(0, this.tendHold - dt * 2);
        hint = `TENDING - hold E at cyan ring ${this.tendNext + 1}/${TEND_POINTS} (${this.tendHold.toFixed(1)} / ${TEND_HOLD} s)`;
      }
    } else if (nearPad && !g.player.vehicle && padDist < 4.5) {
      if (g.input.pressed('KeyA')) this.mode = this.mode === 'ride' ? 'tend' : 'ride';
      if (g.input.pressed('KeyD')) this.mode = this.mode === 'ride' ? 'tend' : 'ride';
      if (g.input.pressed('KeyE')) { if (this.mode === 'ride') this.board(); else this.startTend(); }
      hint = this.mode === 'ride'
        ? `E - basket ride, ${RIDE_COST} dollars (A/D: TEND shift)`
        : `E - tending shift, 5 minutes (A/D: RIDE ${RIDE_COST} dollars)`;
    }
    this.setHint(hint);
    if (padDist < 150) g.frameBlips.push({ x: PAD_X, z: PAD_Z, color: '#22d8ff' });
  }

  private setHint(hint: string) {
    if (hint !== this.hint.textContent) this.hint.textContent = hint;
    const op = hint ? '1' : '0';
    if (this.hint.style.opacity !== op) this.hint.style.opacity = op;
  }
}
