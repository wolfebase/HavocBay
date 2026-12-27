import * as THREE from 'three';

let tex: THREE.CanvasTexture | null = null;
/** Shared round, soft-edged sprite for THREE.Points (`map: softDot()`). A PointsMaterial without a map draws flat squares. Never dispose it. */
export function softDot(): THREE.Texture {
  if (tex) return tex;
  const c = document.createElement('canvas'); c.width = c.height = 32;
  const x = c.getContext('2d')!, g = x.createRadialGradient(16, 16, 0, 16, 16, 16);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.55, 'rgba(255,255,255,.85)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g; x.fillRect(0, 0, 32, 32);
  return (tex = new THREE.CanvasTexture(c));
}
