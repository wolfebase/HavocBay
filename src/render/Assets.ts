import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

/** Shared, cached asset loading. All URLs are relative to public/, e.g. 'assets/vehicles/kenney-car-kit/sedan.glb'. */
class AssetCache {
  private gltf = new Map<string, Promise<GLTF>>();
  private tex = new Map<string, THREE.Texture>();
  private loader = new GLTFLoader();
  private texLoader = new THREE.TextureLoader();

  /** Load (once) and return the raw GLTF. Do not add gltf.scene to the scene directly - use clone(). */
  load(url: string): Promise<GLTF> {
    let p = this.gltf.get(url);
    if (!p) { p = this.loader.loadAsync('/' + url); this.gltf.set(url, p); }
    return p;
  }

  /** Fresh instance of a model (skeleton-safe clone). Geometry/materials are shared with the cache. */
  async clone(url: string): Promise<{ scene: THREE.Object3D; animations: THREE.AnimationClip[] }> {
    const g = await this.load(url);
    return { scene: SkeletonUtils.clone(g.scene), animations: g.animations };
  }

  /** Cached texture. srgb=true for colour maps, false for normal/roughness/data maps. */
  texture(url: string, opts: { srgb?: boolean; repeat?: number; aniso?: number } = {}): THREE.Texture {
    const key = url + '|' + (opts.srgb ?? true) + '|' + (opts.repeat ?? 1);
    let t = this.tex.get(key);
    if (!t) {
      t = this.texLoader.load('/' + url);
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      if (opts.repeat) t.repeat.set(opts.repeat, opts.repeat);
      t.colorSpace = (opts.srgb ?? true) ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.anisotropy = opts.aniso ?? 8;
      this.tex.set(key, t);
    }
    return t;
  }

  hdr(url: string): Promise<THREE.DataTexture> {
    return new HDRLoader().loadAsync('/' + url);
  }
}

export const Assets = new AssetCache();
