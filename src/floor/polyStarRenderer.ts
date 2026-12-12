/**
 * 星夜金平糖魔盒 · 12 尖角立体多面星体（小星形十二面体）共享 3D 渲染器。
 * 供楼层 BonusDeckCard 与美化工坊 BuiltinBonusBox 共用，保证像素级 100% 一致。
 */

export type Vec3 = [number, number, number];
export type Tri3 = [Vec3, Vec3, Vec3];

export function norm3(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

export const POLY_STAR_TRIS: readonly Tri3[] = (() => {
  const phi = (1 + Math.sqrt(5)) / 2;
  const rawIco: Vec3[] = (
    [
      [-1, phi, 0],
      [1, phi, 0],
      [-1, -phi, 0],
      [1, -phi, 0],
      [0, -1, phi],
      [0, 1, phi],
      [0, -1, -phi],
      [0, 1, -phi],
      [phi, 0, -1],
      [phi, 0, 1],
      [-phi, 0, -1],
      [-phi, 0, 1],
    ] as Vec3[]
  ).map(norm3);

  const icoFaces: [number, number, number][] = [
    [0, 11, 5],
    [0, 5, 1],
    [0, 1, 7],
    [0, 7, 10],
    [0, 10, 11],
    [1, 5, 9],
    [5, 11, 4],
    [11, 10, 2],
    [10, 7, 6],
    [7, 1, 8],
    [3, 9, 4],
    [3, 4, 2],
    [3, 2, 6],
    [3, 6, 8],
    [3, 8, 9],
    [4, 9, 5],
    [2, 4, 11],
    [6, 2, 10],
    [8, 6, 7],
    [9, 8, 1],
  ];

  const spikes: Vec3[] = rawIco.map(v => [v[0] * 1.9, v[1] * 1.9, v[2] * 1.9]);
  const valleys: Vec3[] = icoFaces.map(([a, b, c]) => {
    const m = norm3([
      rawIco[a][0] + rawIco[b][0] + rawIco[c][0],
      rawIco[a][1] + rawIco[b][1] + rawIco[c][1],
      rawIco[a][2] + rawIco[b][2] + rawIco[c][2],
    ]);
    return [m[0] * 0.92, m[1] * 0.92, m[2] * 0.92];
  });

  const edgeToFaces = new Map<string, number[]>();
  icoFaces.forEach((f, fi) => {
    const pairs: [number, number][] = [
      [f[0], f[1]],
      [f[1], f[2]],
      [f[2], f[0]],
    ];
    for (const [u, v] of pairs) {
      const key = u < v ? `${u}_${v}` : `${v}_${u}`;
      const list = edgeToFaces.get(key) ?? [];
      list.push(fi);
      edgeToFaces.set(key, list);
    }
  });

  const tris: Tri3[] = [];
  edgeToFaces.forEach((fList, key) => {
    if (fList.length !== 2) return;
    const [u, v] = key.split('_').map(Number);
    const va = valleys[fList[0]];
    const vb = valleys[fList[1]];
    tris.push([spikes[u], va, vb]);
    tris.push([spikes[v], vb, va]);
  });

  return tris.map(([p0, p1, p2]): Tri3 => {
    const e1: Vec3 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    const e2: Vec3 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
    const n: Vec3 = [
      e1[1] * e2[2] - e1[2] * e2[1],
      e1[2] * e2[0] - e1[0] * e2[2],
      e1[0] * e2[1] - e1[1] * e2[0],
    ];
    const cen: Vec3 = [
      (p0[0] + p1[0] + p2[0]) / 3,
      (p0[1] + p1[1] + p2[1]) / 3,
      (p0[2] + p1[2] + p2[2]) / 3,
    ];
    const dot = n[0] * cen[0] + n[1] * cen[1] + n[2] * cen[2];
    return dot < 0 ? [p0, p2, p1] : [p0, p1, p2];
  });
})();

const POLY_LIGHT = norm3([-0.48, -0.62, 0.84]);
const POLY_RIM = norm3([0.65, 0.42, 0.55]);

export interface PolyStarAngles {
  ax: number;
  ay: number;
  az: number;
}

/** 渲染一帧原版星夜蓝紫 12 尖角星晶（并推进角度）。 */
export function renderPolyStarToCanvas(
  canvas: HTMLCanvasElement,
  angles: PolyStarAngles,
  speedMultiplier = 1,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const W = canvas.width;
  const H = canvas.height;
  const cx = W / 2;
  const cy = H / 2;
  const scale = 30;

  angles.ay += 0.015 * speedMultiplier;
  angles.ax += 0.008 * speedMultiplier;
  angles.az += 0.004 * speedMultiplier;

  ctx.clearRect(0, 0, W, H);
  const cx1 = Math.cos(angles.ax);
  const sx1 = Math.sin(angles.ax);
  const cy1 = Math.cos(angles.ay);
  const sy1 = Math.sin(angles.ay);
  const cz1 = Math.cos(angles.az);
  const sz1 = Math.sin(angles.az);

  const rot3 = (p: Vec3): Vec3 => {
    const x1 = p[0] * cy1 + p[2] * sy1;
    const z1 = -p[0] * sy1 + p[2] * cy1;
    const y2 = p[1] * cx1 - z1 * sx1;
    const z2 = p[1] * sx1 + z1 * cx1;
    return [x1 * cz1 - y2 * sz1, x1 * sz1 + y2 * cz1, z2];
  };

  const drawList: { z: number; pts: [Vec3, Vec3, Vec3]; fill: string; stroke: string }[] = [];
  for (let i = 0; i < POLY_STAR_TRIS.length; i++) {
    const [a, b, c] = POLY_STAR_TRIS[i];
    const ra = rot3(a);
    const rb = rot3(b);
    const rc = rot3(c);

    const e1: Vec3 = [rb[0] - ra[0], rb[1] - ra[1], rb[2] - ra[2]];
    const e2: Vec3 = [rc[0] - ra[0], rc[1] - ra[1], rc[2] - ra[2]];
    const n = norm3([
      e1[1] * e2[2] - e1[2] * e2[1],
      e1[2] * e2[0] - e1[0] * e2[2],
      e1[0] * e2[1] - e1[1] * e2[0],
    ]);
    if (n[2] < -0.18) continue;

    const zAvg = (ra[2] + rb[2] + rc[2]) / 3;
    const diff = Math.max(0, n[0] * POLY_LIGHT[0] + n[1] * POLY_LIGHT[1] + n[2] * POLY_LIGHT[2]);
    const rim = Math.max(0, n[0] * POLY_RIM[0] + n[1] * POLY_RIM[1] + n[2] * POLY_RIM[2]);
    const spec = Math.pow(diff, 5);

    const r = Math.min(255, Math.round(78 + diff * 124 + rim * 64 + spec * 78));
    const g = Math.min(255, Math.round(82 + diff * 116 + rim * 42 + spec * 72));
    const bl = Math.min(255, Math.round(166 + diff * 86 + rim * 24 + spec * 44));

    drawList.push({
      z: zAvg,
      pts: [ra, rb, rc],
      fill: `rgb(${r},${g},${bl})`,
      stroke: `rgba(255, 244, 214, ${(0.18 + spec * 0.65).toFixed(2)})`,
    });
  }

  drawList.sort((a, b) => a.z - b.z);
  const persp = 5.4;
  for (const item of drawList) {
    ctx.beginPath();
    item.pts.forEach((p, idx) => {
      const k = persp / (persp - p[2] * 0.55);
      const sx = cx + p[0] * scale * k;
      const sy = cy + p[1] * scale * k;
      if (idx === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.closePath();
    ctx.fillStyle = item.fill;
    ctx.fill();
    ctx.strokeStyle = item.stroke;
    ctx.lineWidth = 0.8;
    ctx.stroke();
  }
}
