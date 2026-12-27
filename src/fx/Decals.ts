import * as THREE from 'three';
import type { Game } from '../core/Game';

const HOLES = 96, CRACKS = 24;
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const Z = new THREE.Vector3(0, 0, 1);

function tex(draw: (c: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const cv = document.createElement('canvas'); cv.width = cv.height = 64;
  draw(cv.getContext('2d')!);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}

/** Bullet holes on static surfaces; ~1 in 5 hits on vertical surfaces leaves a glass-style crack star. Ring buffers, 2 draw calls. */
export class Decals {
  private holes: THREE.InstancedMesh;
  private cracks: THREE.InstancedMesh;
  private hn = 0;
  private cn = 0;

  constructor(game: Game) {
    (game as any).decals = this;
    const hole = tex((c) => {
      const g = c.createRadialGradient(32, 32, 2, 32, 32, 30);
      g.addColorStop(0, 'rgba(0,0,0,.95)'); g.addColorStop(0.35, 'rgba(10,10,10,.85)'); g.addColorStop(0.6, 'rgba(30,30,30,.35)'); g.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = g; c.fillRect(0, 0, 64, 64);
    });
    const crack = tex((c) => {
      c.strokeStyle = 'rgba(235,245,255,.9)'; c.lineWidth = 1.4;
      for (let i = 0; i < 9; i++) {
        const a = (i / 9) * Math.PI * 2 + Math.random() * 0.4; let x = 32, y = 32;
        c.beginPath(); c.moveTo(x, y);
        for (let k = 0; k < 4; k++) { x += Math.cos(a + (Math.random() - 0.5) * 0.7) * 7; y += Math.sin(a + (Math.random() - 0.5) * 0.7) * 7; c.lineTo(x, y); }
        c.stroke();
      }
      c.fillStyle = 'rgba(0,0,0,.8)'; c.beginPath(); c.arc(32, 32, 2.5, 0, 7); c.fill();
    });
    const mk = (t: THREE.Texture, n: number) => {
      const m = new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, fog: true });
      const im = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), m, n);
      im.frustumCulled = false; im.count = 0;
      game.gfx.scene.add(im);
      return im;
    };
    this.holes = mk(hole, HOLES);
    this.cracks = mk(crack, CRACKS);
  }

  add(point: THREE.Vector3, normal: { x: number; y: number; z: number }) {
    const vertical = Math.abs(normal.y) < 0.3;
    const crack = vertical && Math.random() < 0.2;
    const im = crack ? this.cracks : this.holes;
    const i = crack ? this.cn++ % CRACKS : this.hn++ % HOLES;
    _q.setFromUnitVectors(Z, _p.set(normal.x, normal.y, normal.z));
    _q2.setFromAxisAngle(Z, Math.random() * 6.28);
    _q.multiply(_q2);
    const size = crack ? 0.45 + Math.random() * 0.3 : 0.1 + Math.random() * 0.05;
    _p.set(point.x + normal.x * 0.012, point.y + normal.y * 0.012, point.z + normal.z * 0.012);
    im.setMatrixAt(i, _m.compose(_p, _q, _s.set(size, size, 1)));
    im.count = Math.max(im.count, i + 1);
    im.instanceMatrix.needsUpdate = true;
  }
}
