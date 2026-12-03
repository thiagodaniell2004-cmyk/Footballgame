import * as THREE from 'three';
import type { Kit } from '../data/types';

/**
 * Per-team kit atlas (512²). One material per kit keeps every player to a single draw call.
 * Layout (canvas px, texture.flipY=false so uv = px/512):
 *   shirt pattern  [0,0]-[256,256]
 *   white          [256,0]-[384,64]     (skin/hair/boots use vertex colours × white)
 *   shorts         [384,0]-[512,64]
 *   socks          [256,64]-[384,128]
 *   trim           [384,64]-[512,128]
 *   shirt solid    [256,128]-[384,192]
 *   digits 0..9    y 256..352, 10 cells of 51px (number colour = trim / contrast)
 */
export type Region = [number, number, number, number]; // u0,v0,u1,v1
const px = (x: number) => x / 512;
const inset = (x0: number, y0: number, x1: number, y1: number, i = 4): Region => [px(x0 + i), px(y0 + i), px(x1 - i), px(y1 - i)];
export const REG = {
  shirt: inset(0, 0, 256, 256, 2),
  white: inset(256, 0, 384, 64),
  shorts: inset(384, 0, 512, 64),
  socks: inset(256, 64, 384, 128),
  trim: inset(384, 64, 512, 128),
  shirtSolid: inset(256, 128, 384, 192),
  digit: (d: number): Region => [px(d * 51 + 3), px(258), px(d * 51 + 48), px(350)],
};

function lum(hex: string) {
  const n = parseInt(hex.replace('#', ''), 16);
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
}

const cache = new Map<string, THREE.CanvasTexture>();

export function kitTexture(kit: Kit): THREE.CanvasTexture {
  const key = JSON.stringify(kit);
  const hit = cache.get(key);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, 512, 512);
  // shirt pattern
  g.fillStyle = kit.shirt; g.fillRect(0, 0, 256, 256);
  g.fillStyle = kit.trim;
  switch (kit.pattern) {
    case 'stripes': for (let i = 0; i < 8; i++) if (i % 2) g.fillRect(i * 32, 0, 32, 256); break;
    case 'hoops': for (let i = 0; i < 8; i++) if (i % 2) g.fillRect(0, i * 32, 256, 32); break;
    case 'sash': g.save(); g.translate(128, 128); g.rotate(-0.7); g.fillRect(-200, -22, 400, 44); g.restore(); break;
    case 'halves': g.fillRect(128, 0, 128, 256); break;
    default: break;
  }
  // collar band at the top of the shirt
  g.fillStyle = kit.trim; g.fillRect(0, 0, 256, 10);
  // subtle fabric shading
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, 'rgba(255,255,255,0.08)'); grad.addColorStop(1, 'rgba(0,0,0,0.12)');
  g.fillStyle = grad; g.fillRect(0, 0, 256, 256);
  g.fillStyle = '#ffffff'; g.fillRect(256, 0, 128, 64);
  g.fillStyle = kit.shorts; g.fillRect(384, 0, 128, 64);
  g.fillStyle = kit.socks; g.fillRect(256, 64, 128, 64);
  g.fillStyle = kit.trim; g.fillRect(384, 64, 128, 64);
  g.fillStyle = kit.shirt; g.fillRect(256, 128, 128, 64);
  // digits
  const numCol = Math.abs(lum(kit.trim) - lum(kit.shirt)) > 0.3 ? kit.trim : lum(kit.shirt) > 0.5 ? '#111111' : '#ffffff';
  g.font = 'bold 84px Arial Black, Arial, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  for (let d = 0; d < 10; d++) {
    g.fillStyle = numCol;
    g.fillText(String(d), d * 51 + 25.5, 306);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.flipY = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.anisotropy = 2;
  cache.set(key, tex);
  return tex;
}

const matCache = new Map<string, THREE.Material>();
/** Shared material per kit and quality tier. */
export function kitMaterial(kit: Kit, standard: boolean): THREE.Material {
  const key = JSON.stringify(kit) + standard;
  let m = matCache.get(key);
  if (m) return m;
  const map = kitTexture(kit);
  m = standard
    ? new THREE.MeshStandardMaterial({ map, vertexColors: true, roughness: 0.82, metalness: 0.0, alphaTest: 0.5 })
    : new THREE.MeshLambertMaterial({ map, vertexColors: true, alphaTest: 0.5 });
  matCache.set(key, m);
  return m;
}
export function clearKitCache() { for (const m of matCache.values()) m.dispose(); matCache.clear(); for (const t of cache.values()) t.dispose(); cache.clear(); }
