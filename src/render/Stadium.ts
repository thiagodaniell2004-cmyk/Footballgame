import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { PITCH } from '../match/constants';
import type { Quality } from '../save/Settings';

/**
 * Procedural stadium. Everything is merged into a handful of draw calls:
 * pitch (1), lines (1), goals (2 + nets), stands (1 per side), roofs, crowd (1 instanced),
 * ad boards (1), floodlights (2), extras. Crowd is GPU-animated via a vertex shader so reacting to
 * goals costs no CPU.
 */
const SPONSORS = ['NOVA DRINKS', 'ZEPHYR AIR', 'KORTEX', 'BLUEPEAK', 'SOLARA', 'VANTA BANK', 'ORBITEL', 'MAPLEWAY', 'TITAN TYRES', 'LUMEN'];

export class Stadium {
  group = new THREE.Group();
  private crowdMat: THREE.MeshLambertMaterial | null = null;
  private crowdUniforms = { uTime: { value: 0 }, uExcite: { value: 0.2 } };
  private adTex: THREE.CanvasTexture | null = null;
  private nets: { mesh: THREE.Mesh; base: Float32Array; ripple: number; px: number; py: number; side: number }[] = [];
  private screenCtx: CanvasRenderingContext2D | null = null;
  private screenTex: THREE.CanvasTexture | null = null;
  excite = 0.2;

  constructor(private quality: Quality, private homeColors: [string, string], private awayColors: [string, string]) {
    this.build();
  }

  private q(low: number, med: number, high: number, ultra: number) {
    return { Low: low, Medium: med, High: high, Ultra: ultra }[this.quality];
  }

  private build() {
    const g = this.group;
    // --- surrounding ground
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(220, 160), new THREE.MeshLambertMaterial({ color: '#2b5a26' }));
    ground.rotation.x = -Math.PI / 2; ground.position.y = -0.02; ground.receiveShadow = true;
    g.add(ground);
    // --- pitch with mowing pattern
    const pw = PITCH.L + 8, ph = PITCH.W + 8;
    const res = this.q(512, 1024, 1024, 2048);
    const c = document.createElement('canvas');
    c.width = res; c.height = Math.round(res * ph / pw);
    const cx = c.getContext('2d')!;
    const stripes = 18;
    for (let i = 0; i < stripes; i++) {
      cx.fillStyle = i % 2 ? '#3f8f3a' : '#47a042';
      cx.fillRect((i / stripes) * c.width, 0, c.width / stripes + 1, c.height);
    }
    // noise for grass texture
    const img = cx.getImageData(0, 0, c.width, c.height);
    for (let i = 0; i < img.data.length; i += 4) {
      const n = (Math.random() - 0.5) * 14;
      img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n * 0.5;
    }
    cx.putImageData(img, 0, 0);
    // goalmouth wear
    for (const sx of [0.06, 0.94]) {
      const grd = cx.createRadialGradient(sx * c.width, c.height / 2, 0, sx * c.width, c.height / 2, c.height * 0.12);
      grd.addColorStop(0, 'rgba(120,100,60,0.35)'); grd.addColorStop(1, 'rgba(120,100,60,0)');
      cx.fillStyle = grd; cx.fillRect(0, 0, c.width, c.height);
    }
    const pitchTex = new THREE.CanvasTexture(c);
    pitchTex.colorSpace = THREE.SRGBColorSpace;
    pitchTex.anisotropy = this.q(1, 2, 4, 8);
    const pitchMat = this.quality === 'Ultra' || this.quality === 'High'
      ? new THREE.MeshStandardMaterial({ map: pitchTex, roughness: 0.95 })
      : new THREE.MeshLambertMaterial({ map: pitchTex });
    const pitch = new THREE.Mesh(new THREE.PlaneGeometry(pw, ph), pitchMat);
    pitch.rotation.x = -Math.PI / 2; pitch.receiveShadow = true;
    g.add(pitch);
    g.add(this.buildLines());
    g.add(this.buildGoal(-1));
    g.add(this.buildGoal(1));
    this.buildStands();
    this.buildAdBoards();
    this.buildFloodlights();
    this.buildExtras();
  }

  private buildLines(): THREE.Mesh {
    const w = 0.12, y = 0.012;
    const parts: THREE.BufferGeometry[] = [];
    const rect = (x0: number, z0: number, x1: number, z1: number) => {
      const gg = new THREE.PlaneGeometry(Math.abs(x1 - x0) || w, Math.abs(z1 - z0) || w);
      gg.rotateX(-Math.PI / 2);
      gg.translate((x0 + x1) / 2, y, (z0 + z1) / 2);
      parts.push(gg);
    };
    const line = (x0: number, z0: number, x1: number, z1: number) => {
      if (x0 === x1) rect(x0 - w / 2, z0, x0 + w / 2, z1); else rect(x0, z0 - w / 2, x1, z0 + w / 2);
    };
    const arc = (cx: number, cz: number, r: number, a0: number, a1: number) => {
      const gg = new THREE.RingGeometry(r - w / 2, r + w / 2, 48, 1, a0, a1 - a0);
      gg.rotateX(-Math.PI / 2); gg.translate(cx, y, cz); parts.push(gg);
    };
    const { HL, HW } = PITCH;
    line(-HL, -HW, HL, -HW); line(-HL, HW, HL, HW); line(-HL, -HW, -HL, HW); line(HL, -HW, HL, HW);
    line(0, -HW, 0, HW);
    arc(0, 0, PITCH.CIRCLE_R, 0, Math.PI * 2);
    arc(0, 0, 0.18, 0, Math.PI * 2);
    for (const s of [-1, 1]) {
      const gx = s * HL;
      const bx = gx - s * PITCH.BOX_D, sx = gx - s * PITCH.SIX_D;
      line(Math.min(gx, bx), -PITCH.BOX_HW, Math.max(gx, bx), -PITCH.BOX_HW);
      line(Math.min(gx, bx), PITCH.BOX_HW, Math.max(gx, bx), PITCH.BOX_HW);
      line(bx, -PITCH.BOX_HW, bx, PITCH.BOX_HW);
      line(Math.min(gx, sx), -PITCH.SIX_HW, Math.max(gx, sx), -PITCH.SIX_HW);
      line(Math.min(gx, sx), PITCH.SIX_HW, Math.max(gx, sx), PITCH.SIX_HW);
      line(sx, -PITCH.SIX_HW, sx, PITCH.SIX_HW);
      const spot = gx - s * PITCH.PEN_SPOT;
      arc(spot, 0, 0.15, 0, Math.PI * 2);
      // penalty arc (outside the box)
      const ang = Math.acos((PITCH.BOX_D - PITCH.PEN_SPOT) / PITCH.CIRCLE_R);
      if (s > 0) arc(spot, 0, PITCH.CIRCLE_R, Math.PI - ang, Math.PI + ang);
      else arc(spot, 0, PITCH.CIRCLE_R, -ang, ang);
      // corner arcs
      for (const cz of [-1, 1]) {
        const a0 = s > 0 ? (cz > 0 ? Math.PI : Math.PI / 2) : (cz > 0 ? -Math.PI / 2 : 0);
        arc(gx, cz * HW, 1, a0, a0 + Math.PI / 2);
      }
    }
    const geo = mergeGeometries(parts.map((p) => (p.index ? p.toNonIndexed() : p)))!;
    return new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: '#f4f6f0' }));
  }

  private buildGoal(side: number): THREE.Group {
    const grp = new THREE.Group();
    const gx = side * PITCH.HL;
    const postMat = new THREE.MeshLambertMaterial({ color: '#ffffff', emissive: '#303030' });
    const r = PITCH.POST_R;
    const parts: THREE.BufferGeometry[] = [];
    for (const sz of [-1, 1]) {
      const p = new THREE.CylinderGeometry(r, r, PITCH.GOAL_H, 10); p.translate(gx, PITCH.GOAL_H / 2, sz * PITCH.GOAL_HW); parts.push(p);
      // back stanchions
      const b = new THREE.CylinderGeometry(0.03, 0.03, PITCH.GOAL_H, 6); b.translate(gx + side * PITCH.GOAL_DEPTH, PITCH.GOAL_H / 2, sz * PITCH.GOAL_HW); parts.push(b);
      const t = new THREE.CylinderGeometry(0.03, 0.03, PITCH.GOAL_DEPTH, 6); t.rotateZ(Math.PI / 2); t.translate(gx + side * PITCH.GOAL_DEPTH / 2, PITCH.GOAL_H, sz * PITCH.GOAL_HW); parts.push(t);
    }
    const bar = new THREE.CylinderGeometry(r, r, PITCH.GOAL_W + r * 2, 10); bar.rotateX(Math.PI / 2); bar.translate(gx, PITCH.GOAL_H, 0); parts.push(bar);
    const frame = new THREE.Mesh(mergeGeometries(parts.map((p) => p.toNonIndexed()))!, postMat);
    frame.castShadow = true;
    grp.add(frame);
    // nets
    const netTex = this.netTexture();
    const netMat = new THREE.MeshLambertMaterial({ map: netTex, transparent: true, alphaTest: 0.3, side: THREE.DoubleSide, depthWrite: false });
    const back = new THREE.PlaneGeometry(PITCH.GOAL_W, PITCH.GOAL_H, 14, 6);
    back.rotateY(Math.PI / 2); back.translate(gx + side * PITCH.GOAL_DEPTH, PITCH.GOAL_H / 2, 0);
    (netTex as any).repeat?.set(1, 1);
    const backMesh = new THREE.Mesh(back, netMat);
    grp.add(backMesh);
    this.nets.push({ mesh: backMesh, base: Float32Array.from(back.attributes.position.array as Float32Array), ripple: 0, px: 0, py: 0, side });
    const top = new THREE.PlaneGeometry(PITCH.GOAL_DEPTH, PITCH.GOAL_W, 3, 10);
    top.rotateX(-Math.PI / 2); top.translate(gx + side * PITCH.GOAL_DEPTH / 2, PITCH.GOAL_H, 0);
    grp.add(new THREE.Mesh(top, netMat));
    for (const sz of [-1, 1]) {
      const sideNet = new THREE.PlaneGeometry(PITCH.GOAL_DEPTH, PITCH.GOAL_H, 3, 4);
      sideNet.translate(gx + side * PITCH.GOAL_DEPTH / 2, PITCH.GOAL_H / 2, sz * PITCH.GOAL_HW);
      grp.add(new THREE.Mesh(sideNet, netMat));
    }
    return grp;
  }

  private netTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const g = c.getContext('2d')!;
    g.strokeStyle = 'rgba(255,255,255,0.95)';
    g.lineWidth = 2;
    const n = 24;
    for (let i = 0; i <= n; i++) {
      g.beginPath(); g.moveTo(0, (i / n) * 256); g.lineTo(256, (i / n) * 256); g.stroke();
      g.beginPath(); g.moveTo((i / n) * 256, 0); g.lineTo((i / n) * 256, 256); g.stroke();
    }
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    return t;
  }

  /** Ripple the back net where the ball hit (called on 'net' events). */
  netHit(x: number, y: number, z: number, strength: number) {
    for (const n of this.nets) {
      if (Math.sign(x) !== n.side) continue;
      n.ripple = Math.min(1, strength / 15) * 0.6;
      n.px = z; n.py = y;
    }
  }

  private buildStands() {
    const { HL, HW } = PITCH;
    const rows = this.q(10, 14, 18, 22);
    const tiers = this.q(1, 2, 2, 2);
    const standParts: THREE.BufferGeometry[] = [];
    const roofParts: THREE.BufferGeometry[] = [];
    const crowdSpots: { x: number; y: number; z: number; ry: number }[] = [];
    const col = new THREE.Color();
    const seatA = new THREE.Color(this.homeColors[0]), seatB = new THREE.Color('#2a2f3a');
    // a stand along an axis; dir points away from pitch
    const stand = (cx: number, cz: number, len: number, dirX: number, dirZ: number, startDist: number, isMain: boolean, nearSide = false) => {
      const ry = Math.atan2(dirX, dirZ);
      let baseY = 0.8, dist = startDist;
      const nTiers = nearSide ? 1 : tiers;
      for (let t = 0; t < nTiers; t++) {
        for (let r = 0; r < rows; r++) {
          const step = new THREE.BoxGeometry(len, 0.5, 0.85);
          const y = baseY + r * 0.48, d = dist + r * 0.85;
          step.translate(0, y, d);
          step.rotateY(ry);
          step.translate(cx, 0, cz);
          // vertex colour: seat colour stripes
          const n = step.attributes.position.count;
          const cols = new Float32Array(n * 3);
          col.copy(r % 5 === 0 ? seatA : seatB);
          for (let i = 0; i < n; i++) { cols[i * 3] = col.r; cols[i * 3 + 1] = col.g; cols[i * 3 + 2] = col.b; }
          step.setAttribute('color', new THREE.BufferAttribute(cols, 3));
          standParts.push(step.toNonIndexed());
          // crowd spots on this row
          const spacing = this.q(1.1, 0.8, 0.62, 0.52);
          for (let s = -len / 2 + 0.5; s < len / 2 - 0.5; s += spacing) {
            if (Math.random() < this.q(0.25, 0.15, 0.1, 0.06)) continue; // empty seats
            const lx = s + (Math.random() - 0.5) * 0.2;
            const wx = cx + Math.cos(ry) * lx + Math.sin(ry) * d;
            const wz = cz - Math.sin(ry) * lx + Math.cos(ry) * d;
            crowdSpots.push({ x: wx, y: y + 0.25, z: wz, ry });
          }
        }
        baseY += rows * 0.48 + 2.5;
        dist += rows * 0.85 + 1.5;
      }
      // back wall
      const wall = new THREE.BoxGeometry(len, baseY + 2, 1);
      wall.translate(0, (baseY + 2) / 2, dist + 0.5); wall.rotateY(ry); wall.translate(cx, 0, cz);
      const n = wall.attributes.position.count; const cols = new Float32Array(n * 3);
      col.set('#1b2130'); for (let i = 0; i < n; i++) { cols[i * 3] = col.r; cols[i * 3 + 1] = col.g; cols[i * 3 + 2] = col.b; }
      wall.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      standParts.push(wall.toNonIndexed());
      // roof (the near stand behind the broadcast camera is open and single-tier so it never blocks the view)
      if (!nearSide) {
        const roof = new THREE.BoxGeometry(len + 2, 0.4, dist - startDist + 6);
        roof.translate(0, baseY + 3.5, startDist + (dist - startDist) / 2 - 1); roof.rotateY(ry); roof.translate(cx, 0, cz);
        roofParts.push(roof.toNonIndexed());
      }
      if (isMain) {
        // tunnel mouth (dark recess) under the main stand
        // a light concrete frame + canopy around the recess so it reads as a structure, not a hole
        const part = (w: number, hgt: number, d: number, y: number, z: number, c: string) => {
          const g = new THREE.BoxGeometry(w, hgt, d); g.translate(0, y, z); g.rotateY(ry); g.translate(cx, 0, cz);
          const n = g.attributes.position.count; const cc = new Float32Array(n * 3);
          col.set(c); for (let i = 0; i < n; i++) { cc[i * 3] = col.r; cc[i * 3 + 1] = col.g; cc[i * 3 + 2] = col.b; }
          g.setAttribute('color', new THREE.BufferAttribute(cc, 3));
          standParts.push(g.toNonIndexed());
        };
        part(6.4, 3.7, 0.3, 1.85, startDist - 0.15, '#8d96a3');
        part(5, 3, 0.4, 1.5, startDist - 0.3, '#0b0e14');
        part(7.2, 0.25, 2.2, 3.85, startDist - 1.1, '#c9d0da');
      }
    };
    stand(0, -HW - 1, PITCH.L + 10, 0, -1, 7, true);      // main (far) stand
    stand(0, HW + 1, PITCH.L + 10, 0, 1, 9, false, true); // near stand (behind broadcast cam)
    stand(-HL - 1, 0, PITCH.W + 6, -1, 0, 7, false);      // ends
    stand(HL + 1, 0, PITCH.W + 6, 1, 0, 7, false);
    const standMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const sm = new THREE.Mesh(mergeGeometries(standParts)!, standMat);
    sm.receiveShadow = false;
    this.group.add(sm);
    const roofMesh = new THREE.Mesh(mergeGeometries(roofParts)!, new THREE.MeshLambertMaterial({ color: '#c9ced8', side: THREE.DoubleSide }));
    this.group.add(roofMesh);
    this.buildCrowd(crowdSpots);
  }

  private buildCrowd(spots: { x: number; y: number; z: number; ry: number }[]) {
    const max = this.q(1800, 4500, 9000, 15000);
    if (spots.length > max) {
      for (let i = spots.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [spots[i], spots[j]] = [spots[j], spots[i]]; }
      spots.length = max;
    }
    const geo = new THREE.BoxGeometry(0.42, 0.75, 0.3);
    geo.translate(0, 0.37, 0);
    // head
    const head = new THREE.BoxGeometry(0.2, 0.2, 0.2); head.translate(0, 0.85, 0);
    const merged = mergeGeometries([geo.toNonIndexed(), head.toNonIndexed()])!;
    const mat = new THREE.MeshLambertMaterial({ color: '#ffffff' });
    const uni = this.crowdUniforms;
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = uni.uTime; sh.uniforms.uExcite = uni.uExcite;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTime; uniform float uExcite; attribute float aPhase;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          float ph = aPhase * 6.2831;
          float jump = max(0.0, sin(uTime * (5.0 + aPhase * 3.0) + ph)) * uExcite * 0.45;
          float sway = sin(uTime * 1.3 + ph) * 0.04;
          transformed.y += jump; transformed.x += sway;`);
    };
    this.crowdMat = mat;
    const inst = new THREE.InstancedMesh(merged, mat, spots.length);
    const phase = new Float32Array(spots.length);
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const pal = [this.homeColors[0], this.homeColors[1], this.homeColors[0], this.awayColors[0], '#d8d8d8', '#2b2b2b', '#556070', this.homeColors[0], '#8a6f5a'];
    const c = new THREE.Color();
    spots.forEach((s, i) => {
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), s.ry + Math.PI);
      m4.compose(new THREE.Vector3(s.x, s.y, s.z), q, new THREE.Vector3(1, 0.9 + Math.random() * 0.25, 1));
      inst.setMatrixAt(i, m4);
      // away fans cluster in one end
      const awayEnd = s.x > PITCH.HL + 2 && Math.random() < 0.8;
      c.set(awayEnd ? (Math.random() < 0.7 ? this.awayColors[0] : this.awayColors[1]) : pal[Math.floor(Math.random() * pal.length)]);
      c.offsetHSL(0, 0, (Math.random() - 0.5) * 0.1);
      inst.setColorAt(i, c);
      phase[i] = Math.random();
    });
    inst.geometry.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phase, 1));
    inst.instanceMatrix.needsUpdate = true;
    inst.frustumCulled = false;
    this.group.add(inst);
  }

  private buildAdBoards() {
    const c = document.createElement('canvas');
    c.width = 2048; c.height = 64;
    const g = c.getContext('2d')!;
    const colors = ['#0d47a1', '#b71c1c', '#1b5e20', '#f57f17', '#4a148c', '#006064', '#263238', '#bf360c'];
    const segW = 2048 / SPONSORS.length;
    SPONSORS.forEach((s, i) => {
      g.fillStyle = colors[i % colors.length]; g.fillRect(i * segW, 0, segW, 64);
      g.fillStyle = '#ffffff'; g.font = 'bold 34px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(s, i * segW + segW / 2, 33);
    });
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    this.adTex = tex;
    const mat = new THREE.MeshBasicMaterial({ map: tex });
    const parts: THREE.BufferGeometry[] = [];
    const h = 0.9;
    const board = (x: number, z: number, len: number, ry: number, rep: number) => {
      const p = new THREE.PlaneGeometry(len, h);
      const uv = p.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * rep);
      p.rotateY(ry); p.translate(x, h / 2, z);
      parts.push(p.toNonIndexed());
    };
    const { HL, HW } = PITCH;
    board(0, -HW - 4, PITCH.L + 8, 0, 3);
    board(0, HW + 5, PITCH.L + 8, Math.PI, 3);
    for (const s of [-1, 1]) {
      board(s * (HL + 4), -20, 26, -s * Math.PI / 2, 1);
      board(s * (HL + 4), 20, 26, -s * Math.PI / 2, 1);
    }
    this.group.add(new THREE.Mesh(mergeGeometries(parts)!, mat));
  }

  private buildFloodlights() {
    const { HL, HW } = PITCH;
    const mastParts: THREE.BufferGeometry[] = [];
    const lampParts: THREE.BufferGeometry[] = [];
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const x = sx * (HL + 14), z = sz * (HW + 18);
      const mast = new THREE.CylinderGeometry(0.4, 0.8, 42, 6); mast.translate(x, 21, z); mastParts.push(mast.toNonIndexed());
      const lamp = new THREE.BoxGeometry(7, 4, 0.8);
      lamp.rotateX(0.6); lamp.rotateY(Math.atan2(-x, -z)); lamp.translate(x, 43, z);
      lampParts.push(lamp.toNonIndexed());
    }
    this.group.add(new THREE.Mesh(mergeGeometries(mastParts)!, new THREE.MeshLambertMaterial({ color: '#8f96a3' })));
    this.group.add(new THREE.Mesh(mergeGeometries(lampParts)!, new THREE.MeshBasicMaterial({ color: '#fffbe8' })));
  }

  private buildExtras() {
    const { HL, HW } = PITCH;
    // corner flags
    const flagParts: THREE.BufferGeometry[] = [];
    const poleParts: THREE.BufferGeometry[] = [];
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const pole = new THREE.CylinderGeometry(0.02, 0.02, 1.5, 5); pole.translate(sx * HL, 0.75, sz * HW); poleParts.push(pole.toNonIndexed());
      const flag = new THREE.PlaneGeometry(0.4, 0.3); flag.translate(sx * HL + 0.2, 1.35, sz * HW); flagParts.push(flag.toNonIndexed());
    }
    this.group.add(new THREE.Mesh(mergeGeometries(poleParts)!, new THREE.MeshLambertMaterial({ color: '#ffffff' })));
    this.group.add(new THREE.Mesh(mergeGeometries(flagParts)!, new THREE.MeshLambertMaterial({ color: this.homeColors[0], side: THREE.DoubleSide })));
    // dugouts & benches on the near side
    const dug: THREE.BufferGeometry[] = [];
    for (const sx of [-1, 1]) {
      const back = new THREE.BoxGeometry(10, 2.2, 0.2); back.translate(sx * 9, 1.1, HW + 4.8); dug.push(back.toNonIndexed());
      const roof = new THREE.BoxGeometry(10, 0.1, 2.0); roof.translate(sx * 9, 2.2, HW + 3.9); dug.push(roof.toNonIndexed());
      const bench = new THREE.BoxGeometry(9, 0.45, 0.6); bench.translate(sx * 9, 0.22, HW + 4.3); dug.push(bench.toNonIndexed());
      for (const ex of [-5, 5]) { const s = new THREE.BoxGeometry(0.1, 2.2, 2.0); s.translate(sx * 9 + ex, 1.1, HW + 3.9); dug.push(s.toNonIndexed()); }
    }
    this.group.add(new THREE.Mesh(mergeGeometries(dug)!, new THREE.MeshLambertMaterial({ color: '#28303c' })));
    // big screen scoreboard in a corner of the far stand
    const c = document.createElement('canvas');
    c.width = 512; c.height = 160;
    this.screenCtx = c.getContext('2d');
    this.screenTex = new THREE.CanvasTexture(c);
    this.screenTex.colorSpace = THREE.SRGBColorSpace;
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(16, 5), new THREE.MeshBasicMaterial({ map: this.screenTex }));
    screen.position.set(-HL - 6, 16, -HW - 14);
    screen.rotation.y = Math.PI * 0.2;
    this.group.add(screen);
    this.setScreen('APEX FOOTBALL', '');
    // sky dome
    const sky = document.createElement('canvas'); sky.width = 4; sky.height = 256;
    const sg = sky.getContext('2d')!;
    const grad = sg.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0, '#0a1430'); grad.addColorStop(0.55, '#24406e'); grad.addColorStop(1, '#6b7fa8');
    sg.fillStyle = grad; sg.fillRect(0, 0, 4, 256);
    const skyTex = new THREE.CanvasTexture(sky);
    skyTex.colorSpace = THREE.SRGBColorSpace;
    const dome = new THREE.Mesh(new THREE.SphereGeometry(320, 16, 10), new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide, fog: false, depthWrite: false }));
    dome.renderOrder = -1;
    this.group.add(dome);
  }

  setScreen(line1: string, line2: string) {
    const g = this.screenCtx;
    if (!g || !this.screenTex) return;
    g.fillStyle = '#05070c'; g.fillRect(0, 0, 512, 160);
    g.fillStyle = '#ffffff'; g.font = 'bold 54px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(line1, 256, line2 ? 55 : 80);
    if (line2) { g.fillStyle = '#ffd84a'; g.font = 'bold 36px Arial'; g.fillText(line2, 256, 118); }
    this.screenTex.needsUpdate = true;
  }

  update(dt: number, time: number) {
    this.crowdUniforms.uTime.value = time;
    this.crowdUniforms.uExcite.value += (this.excite - this.crowdUniforms.uExcite.value) * Math.min(1, dt * 2);
    if (this.adTex) this.adTex.offset.x = (time * 0.02) % 1;
    for (const n of this.nets) {
      if (n.ripple <= 0.001) continue;
      n.ripple *= Math.exp(-dt * 3.5);
      const pos = n.mesh.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const bz = n.base[i * 3 + 2], by = n.base[i * 3 + 1];
        const d = Math.hypot(bz - n.px, by - n.py);
        const push = Math.exp(-d * d * 0.8) * n.ripple * Math.cos(time * 18) ;
        pos.setX(i, n.base[i * 3] + n.side * Math.abs(push) * 0.8);
      }
      pos.needsUpdate = true;
    }
  }

  dispose() {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose()); else mat?.dispose();
    });
  }
}
