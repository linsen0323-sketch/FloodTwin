import * as THREE from "three";
import type { BuildingKind, SceneDefinition, VisualStyleMode } from "../engine/types";

export type BuildingTextureKind =
  | Exclude<BuildingKind, "residential">
  | "residential-warm"
  | "residential-slate"
  | "residential-brick"
  | "residential-balcony";

export function scaleBoxUVs(
  geometry: THREE.BufferGeometry,
  width: number,
  height: number,
  depth: number,
  tileMeters = 10,
): void {
  const uv = geometry.getAttribute("uv") as THREE.BufferAttribute | undefined;
  const normal = geometry.getAttribute("normal") as THREE.BufferAttribute | undefined;
  if (!uv || !normal) return;
  for (let i = 0; i < uv.count; i += 1) {
    const nx = Math.abs(normal.getX(i));
    const ny = Math.abs(normal.getY(i));
    const nz = Math.abs(normal.getZ(i));
    let uScale = width / tileMeters;
    let vScale = height / tileMeters;
    if (ny >= nx && ny >= nz) {
      uScale = width / tileMeters;
      vScale = depth / tileMeters;
    } else if (nx >= nz) {
      uScale = depth / tileMeters;
      vScale = height / tileMeters;
    }
    uv.setXY(i, uv.getX(i) * uScale, uv.getY(i) * vScale);
  }
  uv.needsUpdate = true;
}

export interface TerrainTextureSet {
  map: THREE.CanvasTexture;
  clayMap: THREE.CanvasTexture;
  heatmapBaseMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

export interface BuildingTextureSet {
  map: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  metalnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

function hash2D(x: number, y: number): number {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function valueNoise2D(x: number, y: number, period = 0): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const wrap = (v: number) => (period > 0 ? ((v % period) + period) % period : v);
  const x0 = wrap(ix);
  const x1 = wrap(ix + 1);
  const y0 = wrap(iy);
  const y1 = wrap(iy + 1);
  const a = hash2D(x0, y0);
  const b = hash2D(x1, y0);
  const c = hash2D(x0, y1);
  const d = hash2D(x1, y1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

export function createGridGeometry(scene: SceneDefinition, waterSurface = false): THREE.BufferGeometry {
  const { width, height, worldSize } = scene.grid;
  const positions = new Float32Array(width * height * 3);
  const uvs = new Float32Array(width * height * 2);
  const indices = new Uint32Array((width - 1) * (height - 1) * 6);
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width; column += 1) {
      const index = row * width + column;
      const x = (column / (width - 1) - 0.5) * worldSize;
      const z = (row / (height - 1) - 0.5) * worldSize;
      positions[index * 3] = x;
      positions[index * 3 + 1] = scene.terrain[index] + (waterSurface ? 0.04 : 0);
      positions[index * 3 + 2] = z;
      uvs[index * 2] = column / (width - 1);
      uvs[index * 2 + 1] = 1 - row / (height - 1);
    }
  }
  let offset = 0;
  for (let row = 0; row < height - 1; row += 1) {
    for (let column = 0; column < width - 1; column += 1) {
      const topLeft = row * width + column;
      const topRight = topLeft + 1;
      const bottomLeft = topLeft + width;
      const bottomRight = bottomLeft + 1;
      indices[offset++] = topLeft;
      indices[offset++] = bottomLeft;
      indices[offset++] = topRight;
      indices[offset++] = topRight;
      indices[offset++] = bottomLeft;
      indices[offset++] = bottomRight;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  return geometry;
}

export function createRealisticTerrainTextures(scene: SceneDefinition): TerrainTextureSet {
  const size = 1024;
  const { width, height, cellSize } = scene.grid;

  const cellType = new Uint8Array(width * height);
  const roadAxis = new Uint8Array(width * height);
  const roadFlags = new Uint8Array(width * height);

  let minH = Infinity;
  let maxH = -Infinity;
  for (let i = 0; i < scene.terrain.length; i += 1) {
    minH = Math.min(minH, scene.terrain[i]);
    maxH = Math.max(maxH, scene.terrain[i]);
  }
  const elevSpan = Math.max(0.01, maxH - minH);

  const isRoad = (r: number, c: number) =>
    r >= 0 && r < height && c >= 0 && c < width && scene.roadMask[r * width + c] === 1;

  const roadExtent = (row: number, col: number, dr: number, dc: number) => {
    for (let step = 1; step <= 4; step += 1) {
      if (!isRoad(row + dr * step, col + dc * step)) return step;
    }
    return 5;
  };

  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      const idx = row * width + col;
      const x = (col - (width - 1) / 2) * cellSize;
      const z = (row - (height - 1) / 2) * cellSize;

      let nearShelter = false;
      for (let s = 0; s < scene.shelters.length; s += 1) {
        const sh = scene.shelters[s];
        if (Math.hypot(x - sh.x, z - sh.z) < sh.radius) {
          nearShelter = true;
          break;
        }
      }

      if (nearShelter) {
        cellType[idx] = 4;
      } else if (scene.waterMask[idx] === 1 && scene.nursingHomeMask[idx] === 0 && scene.terrain[idx] < minH + elevSpan * 0.25) {
        cellType[idx] = 5;
      } else if (scene.roadMask[idx] === 1) {
        cellType[idx] = 2;
        const dN = roadExtent(row, col, -1, 0);
        const dS = roadExtent(row, col, 1, 0);
        const dW = roadExtent(row, col, 0, -1);
        const dE = roadExtent(row, col, 0, 1);
        if (dN >= 2 && dN <= 4 && dN === dS && dW >= 4 && dE >= 4) roadAxis[idx] = 1;
        else if (dW >= 2 && dW <= 4 && dW === dE && dN >= 4 && dS >= 4) roadAxis[idx] = 2;

        let flags = 0;
        if (!isRoad(row - 1, col)) flags |= 1;
        if (!isRoad(row + 1, col)) flags |= 2;
        if (!isRoad(row, col - 1)) flags |= 4;
        if (!isRoad(row, col + 1)) flags |= 8;
        if (
          dN < 5 &&
          dS < 5 &&
          dW === 5 &&
          dE === 5 &&
          ((isRoad(row - 4, col - 2) && isRoad(row + 4, col - 2) && !(isRoad(row - 4, col) && isRoad(row + 4, col))) ||
            (isRoad(row - 4, col + 2) && isRoad(row + 4, col + 2) && !(isRoad(row - 4, col) && isRoad(row + 4, col))))
        ) {
          flags |= 16;
        }
        if (
          dW < 5 &&
          dE < 5 &&
          dN === 5 &&
          dS === 5 &&
          ((isRoad(row - 2, col - 4) && isRoad(row - 2, col + 4) && !(isRoad(row, col - 4) && isRoad(row, col + 4))) ||
            (isRoad(row + 2, col - 4) && isRoad(row + 2, col + 4) && !(isRoad(row, col - 4) && isRoad(row, col + 4))))
        ) {
          flags |= 32;
        }
        roadFlags[idx] = flags;
      } else if (scene.nursingHomeMask[idx] === 1) {
        cellType[idx] = 3;
      } else if (
        isRoad(row - 1, col) ||
        isRoad(row + 1, col) ||
        isRoad(row, col - 1) ||
        isRoad(row, col + 1)
      ) {
        cellType[idx] = 1;
      }
    }
  }

  const colorCanvas = document.createElement("canvas");
  colorCanvas.width = size;
  colorCanvas.height = size;
  const colorCtx = colorCanvas.getContext("2d")!;
  const colorImg = colorCtx.createImageData(size, size);

  const clayCanvas = document.createElement("canvas");
  clayCanvas.width = size;
  clayCanvas.height = size;
  const clayCtx = clayCanvas.getContext("2d")!;
  const clayImg = clayCtx.createImageData(size, size);

  const heatCanvas = document.createElement("canvas");
  heatCanvas.width = size;
  heatCanvas.height = size;
  const heatCtx = heatCanvas.getContext("2d")!;
  const heatImg = heatCtx.createImageData(size, size);

  const roughCanvas = document.createElement("canvas");
  roughCanvas.width = size;
  roughCanvas.height = size;
  const roughCtx = roughCanvas.getContext("2d")!;
  const roughImg = roughCtx.createImageData(size, size);

  const bumpCanvas = document.createElement("canvas");
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bumpCtx = bumpCanvas.getContext("2d")!;
  const bumpImg = bumpCtx.createImageData(size, size);

  const cData = colorImg.data;
  const wData = clayImg.data;
  const hData = heatImg.data;
  const rData = roughImg.data;
  const bData = bumpImg.data;

  const invSize = 1 / (size - 1);
  for (let py = 0; py < size; py += 1) {
    const rowF = py * invSize * (height - 1);
    const row = Math.min(height - 1, Math.round(rowF));
    const worldZ = (py * invSize - 0.5) * scene.grid.worldSize;

    for (let px = 0; px < size; px += 1) {
      const colF = px * invSize * (width - 1);
      const col = Math.min(width - 1, Math.round(colF));
      const worldX = (px * invSize - 0.5) * scene.grid.worldSize;
      const cellIdx = row * width + col;
      const surface = cellType[cellIdx];
      const hL = scene.terrain[row * width + Math.max(0, col - 1)];
      const hR = scene.terrain[row * width + Math.min(width - 1, col + 1)];
      const hT = scene.terrain[Math.max(0, row - 1) * width + col];
      const hB = scene.terrain[Math.min(height - 1, row + 1) * width + col];
      const slopeMag = Math.hypot((hR - hL) * 0.5, (hB - hT) * 0.5);
      const elevRatio = (scene.terrain[cellIdx] - minH) / elevSpan;

      const fine = hash2D(px, py);
      const medNoise = valueNoise2D(px * 0.08, py * 0.08);
      const macroNoise = valueNoise2D(px * 0.022 + 7.3, py * 0.022 - 4.1);

      let r = 132;
      let g = 158;
      let b = 118;
      let rough = 225;
      let bump = 128;

      // Swiss White Clay & Hydro-Thermal base colors
      const gridHairline = px % 64 === 0 || py % 64 === 0 ? -10 : 0;
      let cr = 240 + (elevRatio - 0.5) * 14 + gridHairline;
      let cg = 238 + (elevRatio - 0.5) * 14 + gridHairline;
      let cb = 232 + (elevRatio - 0.5) * 12 + gridHairline;

      let hr = 44 + elevRatio * 28 + (gridHairline ? 12 : 0);
      let hg = 56 + elevRatio * 30 + (gridHairline ? 14 : 0);
      let hb = 72 + elevRatio * 34 + (gridHairline ? 18 : 0);

      if (slopeMag > 0.44 && surface !== 4) {
        const band = py % 16 === 0 || (px + Math.floor(py / 16) * 8) % 32 === 0 ? -15 : 0;
        const grain = (fine - 0.5) * 10 + (medNoise - 0.5) * 10 + band;
        r = 152 + grain;
        g = 156 + grain;
        b = 160 + grain;
        rough = 185;
        bump = 132 + band;
        cr = 216 + band * 0.5;
        cg = 215 + band * 0.5;
        cb = 210 + band * 0.5;
      } else if (surface === 2) {
        const aggregate = (fine - 0.5) * 12 + (medNoise - 0.5) * 9;
        r = 74 + aggregate;
        g = 80 + aggregate;
        b = 88 + aggregate;
        rough = 148 + (fine - 0.5) * 24;
        bump = 116 + Math.round((fine - 0.5) * 18);
        cr = 212;
        cg = 216;
        cb = 222;
        hr = 34;
        hg = 44;
        hb = 58;

        const axis = roadAxis[cellIdx];
        const rFlags = roadFlags[cellIdx];
        const isEdgeStripe =
          ((rFlags & 1) !== 0 && rowF - row < -0.22 && rowF - row > -0.36) ||
          ((rFlags & 2) !== 0 && rowF - row > 0.22 && rowF - row < 0.36) ||
          ((rFlags & 4) !== 0 && colF - col < -0.22 && colF - col > -0.36) ||
          ((rFlags & 8) !== 0 && colF - col > 0.22 && colF - col < 0.36);
        const isCrosswalk =
          ((rFlags & 16) !== 0 && (py % 10) < 5) ||
          ((rFlags & 32) !== 0 && (px % 10) < 5);

        if (isCrosswalk || (axis === 1 && Math.abs(rowF - row) < 0.14 && (px % 40) < 20) || (axis === 2 && Math.abs(colF - col) < 0.14 && (py % 40) < 20)) {
          r = 232;
          g = 235;
          b = 238;
          cr = 250;
          cg = 251;
          cb = 252;
          hr = 88;
          hg = 104;
          hb = 126;
        } else if (isEdgeStripe) {
          r = 194;
          g = 198;
          b = 204;
        }
      } else if (surface === 1) {
        const seam = px % 16 === 0 || py % 16 === 0 ? -12 : 0;
        const grain = (fine - 0.5) * 8 + seam;
        r = 196 + grain;
        g = 194 + grain;
        b = 188 + grain;
        rough = 198;
        bump = 144 + seam;
        cr = 228 + seam * 0.4;
        cg = 226 + seam * 0.4;
        cb = 221 + seam * 0.4;
      } else if (surface === 3) {
        // 重点防护区暖米白石灰岩铺装
        const seam = px % 14 === 0 || py % 14 === 0 ? -12 : 0;
        const tileTint = (hash2D(Math.floor(px / 14), Math.floor(py / 14)) - 0.5) * 8;
        const grain = (fine - 0.5) * 6 + tileTint + seam;
        r = 216 + grain;
        g = 206 + grain;
        b = 188 + grain;
        rough = 188;
        bump = 136 + seam;
        cr = 246 + seam * 0.4;
        cg = 236 + seam * 0.4;
        cb = 220 + seam * 0.4;
        hr = 72;
        hg = 62;
        hb = 58;
      } else if (surface === 4) {
        const seam = px % 18 === 0 || py % 18 === 0 ? -10 : 0;
        const grain = (fine - 0.5) * 6 + seam;
        r = 202 + grain;
        g = 218 + grain;
        b = 208 + grain;
        rough = 182;
        bump = 138 + seam;
        cr = 224;
        cg = 240;
        cb = 231;
      } else if (surface === 5) {
        const grain = (fine - 0.5) * 10 + (medNoise - 0.5) * 12;
        r = 124 + grain;
        g = 132 + grain;
        b = 138 + grain;
        rough = 115;
        bump = 110;
        cr = 204;
        cg = 212;
        cb = 220;
      } else {
        // 干净雅致的建筑沙盘鼠尾草微缩绿地（告别暗脏噪点）
        const blade = (fine - 0.5) * 11 + (medNoise - 0.5) * 13;
        r = 122 + macroNoise * 20 + blade + elevRatio * 12;
        g = 152 + macroNoise * 22 + blade + elevRatio * 10;
        b = 108 + macroNoise * 14 + blade * 0.7 + elevRatio * 8;
        rough = 228;
        bump = 130 + Math.round((fine - 0.5) * 18);
      }

      if (surface === 4) {
        for (let s = 0; s < scene.shelters.length; s += 1) {
          const sh = scene.shelters[s];
          const d = Math.hypot(worldX - sh.x, worldZ - sh.z);
          if (Math.abs(d - (sh.radius - 0.5)) < 0.38) {
            r = 20;
            g = 128;
            b = 90;
            cr = 20;
            cg = 128;
            cb = 90;
            hr = 24;
            hg = 168;
            hb = 118;
            break;
          }
        }
      }

      const off = (py * size + px) * 4;
      cData[off] = Math.max(0, Math.min(255, r));
      cData[off + 1] = Math.max(0, Math.min(255, g));
      cData[off + 2] = Math.max(0, Math.min(255, b));
      cData[off + 3] = 255;

      wData[off] = Math.max(0, Math.min(255, cr));
      wData[off + 1] = Math.max(0, Math.min(255, cg));
      wData[off + 2] = Math.max(0, Math.min(255, cb));
      wData[off + 3] = 255;

      hData[off] = Math.max(0, Math.min(255, hr));
      hData[off + 1] = Math.max(0, Math.min(255, hg));
      hData[off + 2] = Math.max(0, Math.min(255, hb));
      hData[off + 3] = 255;

      const rv = Math.max(40, Math.min(255, rough));
      rData[off] = rv;
      rData[off + 1] = rv;
      rData[off + 2] = rv;
      rData[off + 3] = 255;

      const bv = Math.max(0, Math.min(255, bump));
      bData[off] = bv;
      bData[off + 1] = bv;
      bData[off + 2] = bv;
      bData[off + 3] = 255;
    }
  }

  colorCtx.putImageData(colorImg, 0, 0);
  clayCtx.putImageData(clayImg, 0, 0);
  heatCtx.putImageData(heatImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);
  bumpCtx.putImageData(bumpImg, 0, 0);

  for (const ctx of [colorCtx, clayCtx]) {
    ctx.strokeStyle = "rgba(10, 102, 230, 0.45)";
    ctx.lineWidth = 2;
    for (const drain of scene.drains) {
      const cx = (drain.x / scene.grid.worldSize + 0.5) * size;
      const cy = (drain.z / scene.grid.worldSize + 0.5) * size;
      ctx.beginPath();
      ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  const makeColorTex = (canvas: HTMLCanvasElement) => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    return tex;
  };

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.anisotropy = 8;
  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.anisotropy = 8;

  return {
    map: makeColorTex(colorCanvas),
    clayMap: makeColorTex(clayCanvas),
    heatmapBaseMap: makeColorTex(heatCanvas),
    roughnessMap,
    bumpMap,
  };
}

/**
 * 轴对齐四坡庑殿顶几何体（彻底消除 ConeGeometry 旋转+非均匀缩放导致的斜向剪切畸变）
 */
export function createHippedRoofGeometry(width: number, depth: number, height: number): THREE.BufferGeometry {
  const hx = width * 0.5;
  const hz = depth * 0.5;
  const xRidge = width >= depth;
  const ridgeHalf = Math.max(0.05, Math.abs(width - depth) * 0.5);

  const fl: [number, number, number] = [-hx, 0, hz];
  const fr: [number, number, number] = [hx, 0, hz];
  const br: [number, number, number] = [hx, 0, -hz];
  const bl: [number, number, number] = [-hx, 0, -hz];

  const r1: [number, number, number] = xRidge ? [-ridgeHalf, height, 0] : [0, height, -ridgeHalf];
  const r2: [number, number, number] = xRidge ? [ridgeHalf, height, 0] : [0, height, ridgeHalf];

  const verts: number[] = [];
  const pushTri = (a: [number, number, number], b: [number, number, number], c: [number, number, number]) => {
    verts.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  };

  if (xRidge) {
    // 南坡 (+Z)、北坡 (-Z) 为梯形；西坡 (-X)、东坡 (+X) 为三角形
    pushTri(fl, fr, r2);
    pushTri(fl, r2, r1);
    pushTri(br, bl, r1);
    pushTri(br, r1, r2);
    pushTri(bl, fl, r1);
    pushTri(fr, br, r2);
  } else {
    // 东坡 (+X)、西坡 (-X) 为梯形；北坡 (-Z)、南坡 (+Z) 为三角形
    pushTri(fr, br, r1);
    pushTri(fr, r1, r2);
    pushTri(bl, fl, r2);
    pushTri(bl, r2, r1);
    pushTri(br, bl, r1);
    pushTri(fl, fr, r2);
  }
  // 底面封口（朝下）
  pushTri(fl, bl, br);
  pushTri(fl, br, fr);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
  geo.computeVertexNormals();
  return geo;
}

export function createRealisticBuildingTextures(kind: BuildingTextureKind): BuildingTextureSet {
  const size = 512;
  const colorCanvas = document.createElement("canvas");
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext("2d")!;

  const emissiveCanvas = document.createElement("canvas");
  emissiveCanvas.width = size;
  emissiveCanvas.height = size;
  const eCtx = emissiveCanvas.getContext("2d")!;
  eCtx.fillStyle = "#000000";
  eCtx.fillRect(0, 0, size, size);

  const roughCanvas = document.createElement("canvas");
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext("2d")!;

  const metalCanvas = document.createElement("canvas");
  metalCanvas.width = size;
  metalCanvas.height = size;
  const mCtx = metalCanvas.getContext("2d")!;

  const bumpCanvas = document.createElement("canvas");
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext("2d")!;

  type FacadeStyle = "framed" | "ribbon" | "brick" | "balcony";
  const palettes: Record<
    BuildingTextureKind,
    { wall: string; spandrel: string; trim: string; glassA: string; glassB: string; style: FacadeStyle }
  > = {
    "residential-warm": {
      wall: "#EAE2D6",
      spandrel: "#D6CBB9",
      trim: "#2C333B",
      glassA: "#192B3D",
      glassB: "#2D4A65",
      style: "framed",
    },
    "residential-slate": {
      wall: "#DCE1E7",
      spandrel: "#C2CAD4",
      trim: "#252B33",
      glassA: "#16283B",
      glassB: "#2B4A68",
      style: "ribbon",
    },
    "residential-brick": {
      wall: "#DFC8B4",
      spandrel: "#ECE3D8",
      trim: "#362F2A",
      glassA: "#1A2B3B",
      glassB: "#2E4A63",
      style: "brick",
    },
    "residential-balcony": {
      wall: "#E6E3DC",
      spandrel: "#D0CCC2",
      trim: "#2E343B",
      glassA: "#18293A",
      glassB: "#2E4C66",
      style: "balcony",
    },
    "nursing-home": {
      wall: "#EFE2D1",
      spandrel: "#DECAB2",
      trim: "#42362C",
      glassA: "#1F3447",
      glassB: "#345269",
      style: "brick",
    },
    shelter: {
      wall: "#E5EFEA",
      spandrel: "#CCE0D7",
      trim: "#154734",
      glassA: "#1A3836",
      glassB: "#2A5652",
      style: "framed",
    },
    metro: {
      wall: "#D6DEE6",
      spandrel: "#B8C4D0",
      trim: "#222A33",
      glassA: "#152F4A",
      glassB: "#2B5680",
      style: "ribbon",
    },
    education: {
      wall: "#E4D3C3",
      spandrel: "#CEB8A4",
      trim: "#362E28",
      glassA: "#1B2E40",
      glassB: "#304B63",
      style: "framed",
    },
  };

  const theme = palettes[kind];
  cCtx.fillStyle = theme.wall;
  cCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = "#DADADA";
  rCtx.fillRect(0, 0, size, size);
  mCtx.fillStyle = "#000000";
  mCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = "#848484";
  bCtx.fillRect(0, 0, size, size);

  for (let row = 0; row < 32; row += 1) {
    const y = row * 16;
    cCtx.fillStyle = row % 2 === 0 ? "rgba(0, 0, 0, 0.018)" : "rgba(255, 255, 255, 0.025)";
    cCtx.fillRect(0, y, size, 16);
    cCtx.fillStyle = "rgba(40, 38, 35, 0.06)";
    cCtx.fillRect(0, y, size, 1);
    bCtx.fillStyle = "#787878";
    bCtx.fillRect(0, y, size, 1);
  }

  const floors = kind === "metro" || kind === "shelter" ? 4 : 8;
  const bays = kind === "metro" ? 6 : 8;
  const floorH = size / floors;
  const bayW = size / bays;

  for (let fl = 0; fl < floors; fl += 1) {
    const fy = fl * floorH;
    const spandrelH = theme.style === "ribbon" ? Math.round(floorH * 0.28) : Math.round(floorH * 0.24);

    cCtx.fillStyle = theme.spandrel;
    cCtx.fillRect(0, fy, size, spandrelH);
    cCtx.fillStyle = "rgba(255, 255, 255, 0.34)";
    cCtx.fillRect(0, fy, size, 2);
    cCtx.fillStyle = "rgba(20, 22, 26, 0.14)";
    cCtx.fillRect(0, fy + spandrelH, size, 2);

    bCtx.fillStyle = "#C8C8C8";
    bCtx.fillRect(0, fy, size, 4);
    rCtx.fillStyle = theme.style === "ribbon" ? "#989898" : "#E4E4E4";
    rCtx.fillRect(0, fy, size, spandrelH);

    const winY = fy + spandrelH + 2;
    const winH = Math.round(floorH - spandrelH - 8);

    for (let bx = 0; bx < bays; bx += 1) {
      const fx = bx * bayW;
      const isLoggia = theme.style === "balcony" && bx % 2 === 1;
      const winX = fx + (theme.style === "ribbon" ? 3 : isLoggia ? 6 : Math.round(bayW * 0.15));
      const winW = theme.style === "ribbon" ? bayW - 6 : isLoggia ? bayW - 12 : Math.round(bayW * 0.70);
      const seed = hash2D(fl * 13 + kind.length, bx * 7);

      if (isLoggia) {
        cCtx.fillStyle = "#485059";
        cCtx.fillRect(winX, winY, winW, winH);
        const railY = winY + Math.round(winH * 0.56);
        const railH = winH - Math.round(winH * 0.56);
        cCtx.fillStyle = "#8AA6BE";
        cCtx.fillRect(winX, railY, winW, railH);
        cCtx.fillStyle = "#F2F5F8";
        cCtx.fillRect(winX, railY, winW, 2);
        if (seed > 0.48) {
          eCtx.fillStyle = "#FFB963";
          eCtx.fillRect(winX + 3, winY + 3, winW - 6, Math.round(winH * 0.5));
        }
        continue;
      }

      cCtx.fillStyle = theme.trim;
      cCtx.fillRect(winX - 2, winY - 2, winW + 4, winH + 4);

      const grad = cCtx.createLinearGradient(winX, winY, winX + winW, winY + winH);
      grad.addColorStop(0, seed > 0.55 ? theme.glassB : theme.glassA);
      grad.addColorStop(0.6, theme.glassA);
      grad.addColorStop(1, "#12202E");
      cCtx.fillStyle = grad;
      cCtx.fillRect(winX, winY, winW, winH);

      // 暴雨阴暗天色下自动亮起的室内避险暖色灯光贴图（分层天花暖光渐变 + 百叶窗质感，彻底消除色块像素感）
      const warmThreshold = kind === "nursing-home" || kind === "shelter" ? 0.34 : 0.62;
      if (seed > warmThreshold) {
        const glowGrad = eCtx.createLinearGradient(winX + 2, winY + 2, winX + 2, winY + winH - 2);
        if (kind === "shelter") {
          glowGrad.addColorStop(0, "#B9F6DC");
          glowGrad.addColorStop(0.65, "#74DDB2");
          glowGrad.addColorStop(1, "#3A8E70");
        } else {
          glowGrad.addColorStop(0, seed > 0.80 ? "#FFE6B3" : "#FFD18A");
          glowGrad.addColorStop(0.7, seed > 0.80 ? "#FFC368" : "#F3A348");
          glowGrad.addColorStop(1, "#8C5420");
        }
        eCtx.fillStyle = glowGrad;
        eCtx.fillRect(winX + 2, winY + 2, winW - 4, winH - 4);
        // 细微百叶/室内隔断剪影
        if (seed > 0.72 && seed < 0.88) {
          eCtx.fillStyle = "rgba(18, 12, 6, 0.35)";
          eCtx.fillRect(winX + 2, winY + 2, winW - 4, Math.round(winH * 0.34));
        }
      }

      cCtx.fillStyle = theme.trim;
      cCtx.fillRect(winX + Math.round(winW * 0.5) - 1, winY, 2, winH);
      eCtx.fillStyle = "#000000";
      eCtx.fillRect(winX + Math.round(winW * 0.5) - 1, winY, 2, winH);

      rCtx.fillStyle = "#181818";
      rCtx.fillRect(winX, winY, winW, winH);
      mCtx.fillStyle = "#484848";
      mCtx.fillRect(winX, winY, winW, winH);
      bCtx.fillStyle = "#363636";
      bCtx.fillRect(winX, winY, winW, winH);

      cCtx.fillStyle = "rgba(255, 255, 255, 0.45)";
      cCtx.fillRect(winX - 2, winY + winH + 2, winW + 4, 2);
    }
  }

  // 首层深色石材基座腰线（增强建筑贴地真实比例感）
  cCtx.fillStyle = "rgba(38, 46, 56, 0.24)";
  cCtx.fillRect(0, size - Math.round(floorH * 0.35), size, Math.round(floorH * 0.35));

  if (theme.style !== "ribbon") {
    const pilasterW = 12;
    cCtx.fillStyle = theme.spandrel;
    cCtx.fillRect(0, 0, pilasterW, size);
    cCtx.fillRect(size - pilasterW, 0, pilasterW, size);
    bCtx.fillStyle = "#B8B8B8";
    bCtx.fillRect(0, 0, pilasterW, size);
    bCtx.fillRect(size - pilasterW, 0, pilasterW, size);
  }

  const wrap = (canvas: HTMLCanvasElement, isColor = false) => {
    const tex = new THREE.CanvasTexture(canvas);
    if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 8;
    return tex;
  };

  return {
    map: wrap(colorCanvas, true),
    emissiveMap: wrap(emissiveCanvas, true),
    roughnessMap: wrap(roughCanvas),
    metalnessMap: wrap(metalCanvas),
    bumpMap: wrap(bumpCanvas),
  };
}

export function createRoofTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#BFC4C8";
  ctx.fillRect(0, 0, size, size);

  const img = ctx.getImageData(0, 0, size, size);
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      const n = (hash2D(px, py) - 0.5) * 14 + (valueNoise2D(px * 0.08, py * 0.08) - 0.5) * 12;
      const off = (py * size + px) * 4;
      img.data[off] = Math.max(0, Math.min(255, 178 + n));
      img.data[off + 1] = Math.max(0, Math.min(255, 182 + n));
      img.data[off + 2] = Math.max(0, Math.min(255, 186 + n));
      img.data[off + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  ctx.strokeStyle = "rgba(40, 48, 58, 0.16)";
  ctx.lineWidth = 1;
  for (let i = 32; i < size; i += 32) {
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(size, i);
    ctx.moveTo(i, 0);
    ctx.lineTo(i, size);
    ctx.stroke();
  }
  ctx.strokeStyle = "rgba(245, 247, 250, 0.72)";
  ctx.lineWidth = 10;
  ctx.strokeRect(5, 5, size - 10, size - 10);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
}

export function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, size * 0.14, size / 2, size / 2, size * 0.5);
  grad.addColorStop(0.0, "rgba(15, 22, 32, 0.42)");
  grad.addColorStop(0.55, "rgba(15, 22, 32, 0.18)");
  grad.addColorStop(1.0, "rgba(15, 22, 32, 0.0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(canvas);
}

export function createAtmosphereSkyDome(sunDir: THREE.Vector3): THREE.Mesh {
  const skyVertexShader = /* glsl */ `
    varying vec3 vWorldDir;
    void main() {
      vec4 worldPos = modelMatrix * vec4(position, 1.0);
      vWorldDir = position;
      gl_Position = projectionMatrix * viewMatrix * worldPos;
      gl_Position.z = gl_Position.w * 0.9999;
    }
  `;

  const skyFragmentShader = /* glsl */ `
    uniform float uTime;
    uniform float uStorm;
    uniform float uLightning;
    uniform vec3 uSunDir;
    uniform vec3 uHorizonColor;

    varying vec3 vWorldDir;

    vec2 skyHash2(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.xx + p3.yz) * p3.zy);
    }

    float skyNoise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      vec2 u = f * f * (3.0 - 2.0 * f);
      float a = dot(skyHash2(i) - 0.5, f);
      float b = dot(skyHash2(i + vec2(1.0, 0.0)) - 0.5, f - vec2(1.0, 0.0));
      float c = dot(skyHash2(i + vec2(0.0, 1.0)) - 0.5, f - vec2(0.0, 1.0));
      float d = dot(skyHash2(i + vec2(1.0, 1.0)) - 0.5, f - vec2(1.0, 1.0));
      return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 1.4 + 0.5;
    }

    float skyFbm(vec2 p) {
      float val = 0.0;
      float amp = 0.52;
      for (int i = 0; i < 5; i++) {
        val += amp * skyNoise(p);
        p = p * 2.04 + vec2(1.7, 9.2);
        amp *= 0.5;
      }
      return clamp(val, 0.0, 1.0);
    }

    void main() {
      vec3 dir = normalize(vWorldDir);
      float elev = max(dir.y, 0.0);

      vec3 sunnyZenith = vec3(0.12, 0.36, 0.72);
      vec3 sunnyMid = vec3(0.38, 0.62, 0.88);
      vec3 stormZenith = vec3(0.16, 0.22, 0.32);
      vec3 stormMid = vec3(0.32, 0.40, 0.50);

      vec3 zenithCol = mix(sunnyZenith, stormZenith, uStorm);
      vec3 midCol = mix(sunnyMid, stormMid, uStorm);

      vec3 sky = mix(uHorizonColor, midCol, smoothstep(0.0, 0.12, elev));
      sky = mix(sky, zenithCol, smoothstep(0.10, 0.58, elev));

      float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
      vec3 sunHalo = vec3(1.0, 0.94, 0.82) * pow(sunDot, 10.0) * (0.26 * (1.0 - uStorm * 0.8));
      sky += sunHalo * smoothstep(-0.02, 0.25, dir.y);

      if (dir.y > 0.008) {
        vec2 uv = dir.xz / (dir.y + 0.14) * 1.12;
        vec2 wind = vec2(uTime * 0.015, uTime * 0.006);
        float cMain = skyFbm(uv * 1.45 + wind);
        float cDetail = skyFbm(uv * 3.1 - wind * 1.4 + 4.3);
        float density = clamp(cMain * 0.78 + cDetail * 0.32 - 0.14, 0.0, 1.0);

        float coverage = mix(0.50, 0.24, uStorm);
        float mask = smoothstep(coverage, coverage + 0.24, density);
        float selfShade = smoothstep(coverage, coverage + 0.34, cMain);

        vec3 litTop = mix(vec3(1.08, 1.08, 1.07), vec3(0.66, 0.72, 0.79), uStorm);
        vec3 baseShadow = mix(vec3(0.54, 0.64, 0.76), vec3(0.28, 0.35, 0.44), uStorm);
        vec3 cloudCol = mix(litTop, baseShadow, selfShade * 0.65);
        cloudCol += vec3(0.65, 0.78, 1.0) * uLightning * (1.0 - selfShade * 0.5);

        float horizonFade = smoothstep(0.01, 0.09, dir.y);
        sky = mix(sky, cloudCol, mask * horizonFade * (0.82 + uStorm * 0.12));
      }

      gl_FragColor = vec4(sky, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }
  `;

  const geometry = new THREE.SphereGeometry(1800, 32, 24);
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uStorm: { value: 0.25 },
      uLightning: { value: 0 },
      uSunDir: { value: sunDir.clone() },
      uHorizonColor: { value: new THREE.Color("#D4E4F4") },
    },
    vertexShader: skyVertexShader,
    fragmentShader: skyFragmentShader,
    side: THREE.BackSide,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -20;
  return mesh;
}

function createRulerPlateTexture(labelLeft: string, labelCenter: string, labelRight: string): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 96;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#222C3A";
  ctx.fillRect(0, 0, 1024, 96);

  ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
  ctx.lineWidth = 2;
  for (let i = 0; i <= 64; i += 1) {
    const x = (i / 64) * 984 + 20;
    const tickH = i % 8 === 0 ? 22 : i % 4 === 0 ? 14 : 8;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, tickH);
    ctx.stroke();
  }

  ctx.fillStyle = "#E2ECF7";
  ctx.font = "600 24px 'SF Mono', Consolas, 'Noto Sans SC', monospace";
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText(labelLeft, 28, 60);
  ctx.textAlign = "center";
  ctx.fillStyle = "#7AB8FF";
  ctx.fillText(labelCenter, 512, 60);
  ctx.textAlign = "right";
  ctx.fillStyle = "#E2ECF7";
  ctx.fillText(labelRight, 996, 60);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/**
 * 博物馆级「三维地质剖面实体沙盘台座」——彻底消除外围粗糙绿草皮与锯齿穿模断崖
 * 包含：精确贴合 128×128 边缘高程的四层地质剖面裙边、市政地下排涝涵管出口、阳极氧化铝测绘刻度边框与展厅级无影底盘
 */
export function createArchitecturalPlinth(scene: SceneDefinition): {
  group: THREE.Group;
  updateStrataTerrain: (scene: SceneDefinition) => void;
  updateCulvertFlow: (drainageEfficiency: number, maxDepth: number, elapsed: number) => void;
} {
  const group = new THREE.Group();
  const { width, height, worldSize } = scene.grid;
  const half = worldSize * 0.5;

  let minTerrain = Infinity;
  for (const h of scene.terrain) minTerrain = Math.min(minTerrain, h);
  const baseBottom = Math.min(-4.6, minTerrain - 3.8);

  // 1. 展厅级清透建筑测绘背景底盘（带精密建筑网格线与中心柔和投影过渡，与天空雾色完美融合）
  const studioCanvas = document.createElement("canvas");
  studioCanvas.width = 512;
  studioCanvas.height = 512;
  const sCtx = studioCanvas.getContext("2d")!;
  sCtx.fillStyle = "#D4E3F2";
  sCtx.fillRect(0, 0, 512, 512);
  sCtx.strokeStyle = "rgba(35, 62, 96, 0.065)";
  sCtx.lineWidth = 1;
  for (let i = 0; i <= 512; i += 64) {
    sCtx.beginPath();
    sCtx.moveTo(i, 0);
    sCtx.lineTo(i, 512);
    sCtx.moveTo(0, i);
    sCtx.lineTo(512, i);
    sCtx.stroke();
  }
  const studioTex = new THREE.CanvasTexture(studioCanvas);
  studioTex.colorSpace = THREE.SRGBColorSpace;
  studioTex.wrapS = THREE.RepeatWrapping;
  studioTex.wrapT = THREE.RepeatWrapping;
  studioTex.repeat.set(36, 36);

  const studioFloor = new THREE.Mesh(
    new THREE.PlaneGeometry(3400, 3400),
    new THREE.MeshStandardMaterial({ map: studioTex, roughness: 0.94, metalness: 0.02 }),
  );
  studioFloor.rotation.x = -Math.PI / 2;
  studioFloor.position.y = baseBottom - 1.15;
  studioFloor.receiveShadow = true;
  group.add(studioFloor);

  // 远景极简建筑白模剪影群（营造城市空间尺度感，淡雅融入天际雾）
  let ctxSeed = 0x71c4a91b;
  const ctxRand = () => {
    ctxSeed ^= ctxSeed << 13;
    ctxSeed ^= ctxSeed >>> 17;
    ctxSeed ^= ctxSeed << 5;
    return (ctxSeed >>> 0) / 4294967296;
  };
  const contextBlocks: { x: number; z: number; w: number; h: number; d: number }[] = [];
  for (let i = 0; i < 64; i += 1) {
    const angle = (i / 64) * Math.PI * 2 + (ctxRand() - 0.5) * 0.08;
    const dist = 165 + ctxRand() * 190;
    const x = Math.cos(angle) * dist;
    const z = Math.sin(angle) * dist;
    if (Math.abs(x) < 118 && Math.abs(z) < 118) continue;
    if (x > 40 && z > 40) continue;
    contextBlocks.push({
      x,
      z,
      w: 12 + ctxRand() * 14,
      h: 5 + ctxRand() * 11,
      d: 10 + ctxRand() * 12,
    });
  }
  if (contextBlocks.length) {
    const ctxMesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ color: "#C6D5E5", roughness: 0.92, metalness: 0.02 }),
      contextBlocks.length,
    );
    const dummy = new THREE.Object3D();
    contextBlocks.forEach((b, idx) => {
      dummy.position.set(b.x, baseBottom - 1.15 + b.h * 0.5, b.z);
      dummy.scale.set(b.w, b.h, b.d);
      dummy.updateMatrix();
      ctxMesh.setMatrixAt(idx, dummy.matrix);
    });
    group.add(ctxMesh);
  }

  // 2. 四壁分层地质剖面墙 (Geological Cutaway Skirt) —— 顶点级贴合 128×128 地形边缘，零穿模
  const strataCanvas = document.createElement("canvas");
  strataCanvas.width = 512;
  strataCanvas.height = 256;
  const gCtx = strataCanvas.getContext("2d")!;
  const grad = gCtx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0.0, "#DCD7CE");   // 混凝土路基垫层
  grad.addColorStop(0.11, "#D2CBC0");
  grad.addColorStop(0.12, "#C2AB8B");  // 压实黄土亚粘土层
  grad.addColorStop(0.42, "#A89072");
  grad.addColorStop(0.43, "#8A8882");  // 透水砂砾卵石含水层
  grad.addColorStop(0.72, "#757673");
  grad.addColorStop(0.73, "#495462");  // 深层花岗闪长岩基座
  grad.addColorStop(1.0, "#37414E");
  gCtx.fillStyle = grad;
  gCtx.fillRect(0, 0, 512, 256);

  // 绘制精细地质沉积纹理与钻孔勘探标线
  for (let py = 0; py < 256; py += 2) {
    gCtx.fillStyle = py % 6 === 0 ? "rgba(255,255,255,0.04)" : "rgba(0,0,0,0.04)";
    gCtx.fillRect(0, py, 512, 1);
  }
  gCtx.strokeStyle = "rgba(255, 255, 255, 0.16)";
  gCtx.setLineDash([4, 4]);
  for (let px = 64; px < 512; px += 128) {
    gCtx.beginPath();
    gCtx.moveTo(px, 12);
    gCtx.lineTo(px, 244);
    gCtx.stroke();
  }
  const strataTex = new THREE.CanvasTexture(strataCanvas);
  strataTex.colorSpace = THREE.SRGBColorSpace;
  strataTex.wrapS = THREE.RepeatWrapping;
  strataTex.wrapT = THREE.ClampToEdgeWrapping;
  strataTex.anisotropy = 8;

  const totalEdgeSegments = (width - 1) * 2 + (height - 1) * 2;
  const strataPositions = new Float32Array(totalEdgeSegments * 18);
  const strataUvs = new Float32Array(totalEdgeSegments * 12);
  const strataGeo = new THREE.BufferGeometry();
  strataGeo.setAttribute("position", new THREE.BufferAttribute(strataPositions, 3));
  strataGeo.setAttribute("uv", new THREE.BufferAttribute(strataUvs, 2));

  const populateStrata = (targetScene: SceneDefinition) => {
    let vOff = 0;
    let uvOff = 0;
    const pushWallQuad = (
      x1: number, top1: number, z1: number,
      x2: number, top2: number, z2: number,
      u1: number, u2: number,
    ) => {
      // Triangle 1: (x1, top1, z1) -> (x1, baseBottom, z1) -> (x2, top2, z2)
      strataPositions[vOff++] = x1; strataPositions[vOff++] = top1; strataPositions[vOff++] = z1;
      strataPositions[vOff++] = x1; strataPositions[vOff++] = baseBottom; strataPositions[vOff++] = z1;
      strataPositions[vOff++] = x2; strataPositions[vOff++] = top2; strataPositions[vOff++] = z2;
      // Triangle 2: (x2, top2, z2) -> (x1, baseBottom, z1) -> (x2, baseBottom, z2)
      strataPositions[vOff++] = x2; strataPositions[vOff++] = top2; strataPositions[vOff++] = z2;
      strataPositions[vOff++] = x1; strataPositions[vOff++] = baseBottom; strataPositions[vOff++] = z1;
      strataPositions[vOff++] = x2; strataPositions[vOff++] = baseBottom; strataPositions[vOff++] = z2;

      strataUvs[uvOff++] = u1; strataUvs[uvOff++] = 1;
      strataUvs[uvOff++] = u1; strataUvs[uvOff++] = 0;
      strataUvs[uvOff++] = u2; strataUvs[uvOff++] = 1;
      strataUvs[uvOff++] = u2; strataUvs[uvOff++] = 1;
      strataUvs[uvOff++] = u1; strataUvs[uvOff++] = 0;
      strataUvs[uvOff++] = u2; strataUvs[uvOff++] = 0;
    };

    // South (+Z) & North (-Z)
    for (let c = 0; c < width - 1; c += 1) {
      const x1 = (c / (width - 1) - 0.5) * worldSize;
      const x2 = ((c + 1) / (width - 1) - 0.5) * worldSize;
      const u1 = (c / (width - 1)) * 4;
      const u2 = ((c + 1) / (width - 1)) * 4;
      const s1 = targetScene.terrain[(height - 1) * width + c];
      const s2 = targetScene.terrain[(height - 1) * width + c + 1];
      pushWallQuad(x1, s1, half, x2, s2, half, u1, u2);

      const n1 = targetScene.terrain[c];
      const n2 = targetScene.terrain[c + 1];
      pushWallQuad(x2, n2, -half, x1, n1, -half, u2, u1);
    }

    // East (+X) & West (-X)
    for (let r = 0; r < height - 1; r += 1) {
      const z1 = (r / (height - 1) - 0.5) * worldSize;
      const z2 = ((r + 1) / (height - 1) - 0.5) * worldSize;
      const u1 = (r / (height - 1)) * 4;
      const u2 = ((r + 1) / (height - 1)) * 4;
      const e1 = targetScene.terrain[r * width + (width - 1)];
      const e2 = targetScene.terrain[(r + 1) * width + (width - 1)];
      pushWallQuad(half, e2, z2, half, e1, z1, u2, u1);

      const w1 = targetScene.terrain[r * width];
      const w2 = targetScene.terrain[(r + 1) * width];
      pushWallQuad(-half, w1, z1, -half, w2, z2, u1, u2);
    }

    strataGeo.getAttribute("position").needsUpdate = true;
    strataGeo.computeVertexNormals();
  };

  populateStrata(scene);
  const strataMesh = new THREE.Mesh(
    strataGeo,
    new THREE.MeshStandardMaterial({ map: strataTex, roughness: 0.86, metalness: 0.04, side: THREE.DoubleSide }),
  );
  strataMesh.castShadow = true;
  strataMesh.receiveShadow = true;
  group.add(strataMesh);

  // 3. 地下市政排涝管涵剖面口 + 随排水效率动态喷涌的排水水舌
  const pipeOuterMat = new THREE.MeshStandardMaterial({ color: "#9BA3AC", roughness: 0.65, metalness: 0.25 });
  const pipeInnerMat = new THREE.MeshBasicMaterial({ color: "#0B2440" });
  const pipeWaterMat = new THREE.MeshBasicMaterial({ color: "#1976E8" });
  const jetMat = new THREE.MeshPhysicalMaterial({
    color: "#38BDF8",
    emissive: new THREE.Color("#0EA5E9"),
    emissiveIntensity: 0.28,
    roughness: 0.14,
    metalness: 0.05,
    transparent: true,
    opacity: 0.78,
  });
  const culvertJets: THREE.Mesh[] = [];
  const pipeOffsets = [-42, -14, 14, 42];
  for (const px of pipeOffsets) {
    const py = baseBottom + 2.35;
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.62, 0.28, 18), pipeOuterMat);
    collar.rotation.x = Math.PI / 2;
    collar.position.set(px, py, half + 0.08);
    group.add(collar);

    const bore = new THREE.Mesh(new THREE.CylinderGeometry(0.44, 0.44, 0.31, 18), pipeInnerMat);
    bore.rotation.x = Math.PI / 2;
    bore.position.set(px, py, half + 0.09);
    group.add(bore);

    const flow = new THREE.Mesh(new THREE.CylinderGeometry(0.40, 0.40, 0.33, 16, 1, false, Math.PI * 0.5, Math.PI), pipeWaterMat);
    flow.rotation.x = Math.PI / 2;
    flow.rotation.z = Math.PI / 2;
    flow.position.set(px, py - 0.06, half + 0.1);
    group.add(flow);

    const jetGeo = new THREE.CylinderGeometry(0.20, 0.34, 1.0, 14);
    const jet = new THREE.Mesh(jetGeo, jetMat);
    jet.rotation.x = Math.PI / 2;
    jet.position.set(px, py - 0.14, half + 0.62);
    group.add(jet);
    culvertJets.push(jet);
  }

  const updateCulvertFlow = (drainageEfficiency: number, maxDepth: number, elapsed: number) => {
    const surge = Math.min(1.4, Math.max(0.08, drainageEfficiency * (0.25 + Math.min(1.1, maxDepth * 1.4))));
    jetMat.opacity = 0.22 + Math.min(0.68, surge * 0.52);
    culvertJets.forEach((jet, idx) => {
      const pulse = 1 + Math.sin(elapsed * 8.5 + idx * 1.4) * 0.12;
      const len = (0.35 + surge * 1.35) * pulse;
      jet.scale.set(0.55 + surge * 0.45, len, 0.55 + surge * 0.45);
      jet.position.z = half + 0.2 + len * 0.48;
      jet.position.y = baseBottom + 2.22 - surge * 0.18;
    });
  };

  // 4. 阳极氧化铝精密展览台座托盘 + 瑞士测绘标尺铭牌
  const plinthFrameMat = new THREE.MeshStandardMaterial({ color: "#232D3B", roughness: 0.38, metalness: 0.58 });
  const plinthSubBase = new THREE.Mesh(
    new THREE.BoxGeometry(worldSize + 4.4, 1.15, worldSize + 4.4),
    plinthFrameMat,
  );
  plinthSubBase.position.y = baseBottom - 0.56;
  plinthSubBase.castShadow = true;
  plinthSubBase.receiveShadow = true;
  group.add(plinthSubBase);

  const brassTrimMat = new THREE.MeshStandardMaterial({ color: "#C5A368", roughness: 0.32, metalness: 0.78 });
  const trimStrip = new THREE.Mesh(
    new THREE.BoxGeometry(worldSize + 4.65, 0.12, worldSize + 4.65),
    brassTrimMat,
  );
  trimStrip.position.y = baseBottom + 0.02;
  group.add(trimStrip);

  const southPlateTex = createRulerPlateTexture("-64.0m WEST", "FLOODTWIN · VIRTUAL-PIPE SWE SANDBOX (Δx = 1.0m)", "+64.0m EAST");
  const eastPlateTex = createRulerPlateTexture("+64.0m SOUTH", "DATUM ±0.00m · DUAL-FIELD EVACUATION · N ▲", "-64.0m NORTH");
  const southPlate = new THREE.Mesh(
    new THREE.PlaneGeometry(worldSize + 2, 1.02),
    new THREE.MeshBasicMaterial({ map: southPlateTex }),
  );
  southPlate.position.set(0, baseBottom - 0.56, half + 2.22);
  group.add(southPlate);

  const eastPlate = new THREE.Mesh(
    new THREE.PlaneGeometry(worldSize + 2, 1.02),
    new THREE.MeshBasicMaterial({ map: eastPlateTex }),
  );
  eastPlate.rotation.y = Math.PI / 2;
  eastPlate.position.set(half + 2.22, baseBottom - 0.56, 0);
  group.add(eastPlate);

  return { group, updateStrataTerrain: populateStrata, updateCulvertFlow };
}

/**
 * 三维半透明亚克力水体横截面裙边（沿沙盘四壁采样边缘向内 6 格水深包络，剖面视角直观呈现真实积水厚度）
 */
export function createWaterCutawaySkirt(scene: SceneDefinition): {
  mesh: THREE.Mesh;
  update: (water: Float32Array, terrain: Float32Array) => void;
} {
  const { width, height, worldSize } = scene.grid;
  const totalSegs = (width - 1) * 2 + (height - 1) * 2;
  const positions = new Float32Array(totalSegs * 18);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));

  const mat = new THREE.MeshPhysicalMaterial({
    color: "#1580EB",
    emissive: new THREE.Color("#0A4DA2"),
    emissiveIntensity: 0.22,
    roughness: 0.10,
    metalness: 0.05,
    transparent: true,
    opacity: 0.78,
    side: THREE.DoubleSide,
    depthWrite: false,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 4;
  mesh.frustumCulled = false;

  const half = worldSize * 0.5 + 0.04;
  const envelopeSurface = (water: Float32Array, terrain: Float32Array, row: number, col: number, dr: number, dc: number) => {
    const edgeBase = terrain[row * width + col];
    let maxSurf = edgeBase;
    let hasWater = false;
    for (let k = 0; k <= 6; k += 1) {
      const r = Math.max(0, Math.min(height - 1, row + dr * k));
      const c = Math.max(0, Math.min(width - 1, col + dc * k));
      const idx = r * width + c;
      if (water[idx] > 0.015) {
        hasWater = true;
        maxSurf = Math.max(maxSurf, terrain[idx] + water[idx] + 0.04);
      }
    }
    return { base: edgeBase, top: hasWater ? Math.max(edgeBase + 0.05, maxSurf) : edgeBase };
  };

  const update = (water: Float32Array, terrain: Float32Array) => {
    let off = 0;
    const pushQuad = (x1: number, b1: number, h1: number, z1: number, x2: number, b2: number, h2: number, z2: number) => {
      positions[off++] = x1; positions[off++] = h1; positions[off++] = z1;
      positions[off++] = x1; positions[off++] = b1; positions[off++] = z1;
      positions[off++] = x2; positions[off++] = h2; positions[off++] = z2;

      positions[off++] = x2; positions[off++] = h2; positions[off++] = z2;
      positions[off++] = x1; positions[off++] = b1; positions[off++] = z1;
      positions[off++] = x2; positions[off++] = b2; positions[off++] = z2;
    };

    for (let c = 0; c < width - 1; c += 1) {
      const x1 = (c / (width - 1) - 0.5) * worldSize;
      const x2 = ((c + 1) / (width - 1) - 0.5) * worldSize;
      const s1 = envelopeSurface(water, terrain, height - 1, c, -1, 0);
      const s2 = envelopeSurface(water, terrain, height - 1, c + 1, -1, 0);
      pushQuad(x1, s1.base, s1.top, half, x2, s2.base, s2.top, half);

      const n1 = envelopeSurface(water, terrain, 0, c, 1, 0);
      const n2 = envelopeSurface(water, terrain, 0, c + 1, 1, 0);
      pushQuad(x2, n2.base, n2.top, -half, x1, n1.base, n1.top, -half);
    }
    for (let r = 0; r < height - 1; r += 1) {
      const z1 = (r / (height - 1) - 0.5) * worldSize;
      const z2 = ((r + 1) / (height - 1) - 0.5) * worldSize;
      const e1 = envelopeSurface(water, terrain, r, width - 1, 0, -1);
      const e2 = envelopeSurface(water, terrain, r + 1, width - 1, 0, -1);
      pushQuad(half, e2.base, e2.top, z2, half, e1.base, e1.top, z1);

      const w1 = envelopeSurface(water, terrain, r, 0, 0, 1);
      const w2 = envelopeSurface(water, terrain, r + 1, 0, 0, 1);
      pushQuad(-half, w1.base, w1.top, z1, -half, w2.base, w2.top, z2);
    }
    geo.getAttribute("position").needsUpdate = true;
    geo.computeVertexNormals();
  };

  update(scene.initialWater, scene.terrain);
  return { mesh, update };
}

/**
 * 自主应急巡航救援无人机编队（含旋翼、频闪航行灯与锥形体积探照光束）
 */
export function createRescueDroneFleet(count = 3): {
  group: THREE.Group;
  drones: THREE.Group[];
  rotors: THREE.Mesh[];
} {
  const group = new THREE.Group();
  const drones: THREE.Group[] = [];
  const rotors: THREE.Mesh[] = [];

  const bodyMat = new THREE.MeshStandardMaterial({ color: "#F8FAFC", roughness: 0.3, metalness: 0.35 });
  const accentMat = new THREE.MeshStandardMaterial({
    color: "#E5382C",
    emissive: new THREE.Color("#E5382C"),
    emissiveIntensity: 0.55,
    roughness: 0.35,
  });
  const armMat = new THREE.MeshStandardMaterial({ color: "#1E293B", roughness: 0.4, metalness: 0.6 });
  const rotorMat = new THREE.MeshBasicMaterial({ color: "#94A3B8", transparent: true, opacity: 0.45, side: THREE.DoubleSide });
  const beamMat = new THREE.MeshBasicMaterial({
    color: "#38BDF8",
    transparent: true,
    opacity: 0.13,
    side: THREE.DoubleSide,
    depthWrite: false,
  });

  for (let i = 0; i < count; i += 1) {
    const drone = new THREE.Group();
    const fuselage = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.32, 1.45), bodyMat);
    drone.add(fuselage);

    const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.12, 0.45), accentMat);
    stripe.position.y = 0.14;
    drone.add(stripe);

    const armOffsets: [number, number][] = [[-0.95, -0.95], [0.95, -0.95], [-0.95, 0.95], [0.95, 0.95]];
    for (const [ax, az] of armOffsets) {
      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.45, 6), armMat);
      arm.rotation.z = Math.PI / 2;
      arm.rotation.y = Math.atan2(az, ax);
      arm.position.set(ax * 0.5, 0.04, az * 0.5);
      drone.add(arm);

      const rotor = new THREE.Mesh(new THREE.CylinderGeometry(0.58, 0.58, 0.02, 16), rotorMat);
      rotor.position.set(ax, 0.16, az);
      drone.add(rotor);
      rotors.push(rotor);
    }

    // 下投式体积救援探照光锥
    const beam = new THREE.Mesh(new THREE.ConeGeometry(3.6, 13.5, 24, 1, true), beamMat);
    beam.position.y = -6.8;
    drone.add(beam);

    drone.visible = false;
    group.add(drone);
    drones.push(drone);
  }

  return { group, drones, rotors };
}

export function createContourLines(scene: SceneDefinition, styleMode: VisualStyleMode = "maquette"): THREE.LineSegments {
  const { width, height, worldSize } = scene.grid;
  const positions: number[] = [];
  let min = Infinity;
  let max = -Infinity;
  for (const elevation of scene.terrain) {
    min = Math.min(min, elevation);
    max = Math.max(max, elevation);
  }
  const point = (index: number, elevation: number) => {
    const row = Math.floor(index / width);
    const column = index % width;
    return [
      (column / (width - 1) - 0.5) * worldSize,
      elevation + 0.04,
      (row / (height - 1) - 0.5) * worldSize,
    ] as const;
  };
  const step = styleMode === "swiss-clay" ? 0.35 : 0.5;
  for (let level = Math.ceil(min * 2) / 2; level <= max; level += step) {
    for (let row = 0; row < height - 1; row += 1) {
      for (let column = 0; column < width - 1; column += 1) {
        const corners = [row * width + column, row * width + column + 1, (row + 1) * width + column + 1, (row + 1) * width + column];
        const edges = [[0, 1], [1, 2], [2, 3], [3, 0]];
        const intersections: (readonly [number, number, number])[] = [];
        for (const [a, b] of edges) {
          const first = corners[a];
          const second = corners[b];
          const firstHeight = scene.terrain[first];
          const secondHeight = scene.terrain[second];
          if ((firstHeight < level && secondHeight >= level) || (secondHeight < level && firstHeight >= level)) {
            const ratio = (level - firstHeight) / (secondHeight - firstHeight);
            const start = point(first, firstHeight);
            const end = point(second, secondHeight);
            intersections.push([
              start[0] + (end[0] - start[0]) * ratio,
              level + 0.045,
              start[2] + (end[2] - start[2]) * ratio,
            ]);
          }
        }
        for (let index = 0; index + 1 < intersections.length; index += 2) {
          positions.push(...intersections[index], ...intersections[index + 1]);
        }
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  const color = styleMode === "swiss-clay" ? "#64748B" : styleMode === "hydro-heatmap" ? "#93C5FD" : "#FFFFFF";
  const opacity = styleMode === "swiss-clay" ? 0.34 : styleMode === "hydro-heatmap" ? 0.26 : 0.18;
  const material = new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false });
  return new THREE.LineSegments(geometry, material);
}

function createOrganicFoliageGeometry(radius: number): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(radius, 2);
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const warp = 1 + 0.14 * Math.sin(x * 3.1 + y * 2.7) * Math.cos(z * 2.9 - x * 1.8);
    pos.setXYZ(i, x * warp, y * (0.94 + warp * 0.08), z * warp);
  }
  geo.computeVertexNormals();
  return geo;
}

export function createMiniatureTrees(scene: SceneDefinition): THREE.Group {
  const group = new THREE.Group();
  const { width, height, cellSize } = scene.grid;
  const candidates: { x: number; z: number; y: number; scale: number; shade: number }[] = [];

  let seed = 0x3f84d19b ^ scene.id.length * 0x45d9f3b;
  const rand = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };

  const hasObstacleNearby = (row: number, column: number) => {
    for (let dz = -2; dz <= 2; dz += 1) {
      for (let dx = -2; dx <= 2; dx += 1) {
        const r = row + dz;
        const c = column + dx;
        if (r < 1 || r >= height - 1 || c < 1 || c >= width - 1) return true;
        const idx = r * width + c;
        if (scene.buildingMask[idx] || scene.waterMask[idx] || scene.drainRates[idx] > 0) return true;
        if (Math.abs(dx) <= 1 && Math.abs(dz) <= 1 && scene.roadMask[idx]) return true;
      }
    }
    return false;
  };

  for (let row = 4; row < height - 4; row += 3) {
    for (let column = 4; column < width - 4; column += 3) {
      const index = row * width + column;
      if (scene.nursingHomeMask[index] || hasObstacleNearby(row, column)) continue;
      const x = (column - (width - 1) / 2) * cellSize;
      const z = (row - (height - 1) / 2) * cellSize;
      const nearShelter = scene.shelters.some((s) => {
        const d = Math.hypot(x - s.x, z - s.z);
        return d > s.radius * 0.65 && d < s.radius + 7;
      });
      const nearEdge = Math.abs(x) > 42 || Math.abs(z) > 42;
      const clusterNoise = Math.sin(x * 0.17 + z * 0.13) * Math.cos(z * 0.19 - x * 0.11);
      const chance = nearShelter ? 0.42 : nearEdge ? 0.24 : clusterNoise > 0.2 ? 0.28 : 0.05;
      if (rand() < chance) {
        candidates.push({
          x: x + (rand() - 0.5) * 0.75,
          z: z + (rand() - 0.5) * 0.75,
          y: scene.terrain[index],
          scale: 0.85 + rand() * 0.68,
          shade: rand(),
        });
      }
      if (candidates.length >= 155) break;
    }
    if (candidates.length >= 155) break;
  }

  if (!candidates.length) return group;

  const trunkGeo = new THREE.CylinderGeometry(0.11, 0.20, 1.18, 7);
  const trunkMat = new THREE.MeshStandardMaterial({ color: "#5C4938", roughness: 0.9, metalness: 0 });
  const crownGeoA = createOrganicFoliageGeometry(0.82);
  const crownGeoB = createOrganicFoliageGeometry(0.58);
  const foliageMat = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.86, metalness: 0 });

  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, candidates.length);
  const crownsA = new THREE.InstancedMesh(crownGeoA, foliageMat, candidates.length);
  const crownsB = new THREE.InstancedMesh(crownGeoB, foliageMat, candidates.length);
  for (const mesh of [trunks, crownsA, crownsB]) {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
  }

  const matrix = new THREE.Object3D();
  const palette = [
    new THREE.Color("#496F46"),
    new THREE.Color("#567D4F"),
    new THREE.Color("#638B5A"),
    new THREE.Color("#3F643E"),
  ];
  const color = new THREE.Color();

  candidates.forEach((tree, index) => {
    const yaw = tree.shade * Math.PI * 2;
    const s = tree.scale;

    matrix.position.set(tree.x, tree.y + 0.55 * s, tree.z);
    matrix.rotation.set(0, yaw, 0);
    matrix.scale.setScalar(s);
    matrix.updateMatrix();
    trunks.setMatrixAt(index, matrix.matrix);

    matrix.position.set(tree.x, tree.y + 1.48 * s, tree.z);
    matrix.scale.set(s, s * 1.12, s);
    matrix.updateMatrix();
    crownsA.setMatrixAt(index, matrix.matrix);

    matrix.position.set(tree.x + Math.cos(yaw) * 0.40 * s, tree.y + 1.24 * s, tree.z + Math.sin(yaw) * 0.40 * s);
    matrix.rotation.set(0.15, yaw + 1.2, 0);
    matrix.scale.setScalar(s);
    matrix.updateMatrix();
    crownsB.setMatrixAt(index, matrix.matrix);

    const baseTone = palette[index % palette.length];
    color.copy(baseTone).lerp(palette[(index + 1) % palette.length], tree.shade * 0.5);
    crownsA.setColorAt(index, color);
    crownsB.setColorAt(index, color.clone().multiplyScalar(0.94));
  });

  for (const canopy of [crownsA, crownsB]) {
    if (canopy.instanceColor) canopy.instanceColor.needsUpdate = true;
  }
  group.userData.foliageMaterial = foliageMat;
  group.add(trunks, crownsA, crownsB);
  return group;
}

export function createStreetLights(scene: SceneDefinition): THREE.Group {
  const group = new THREE.Group();
  const { width, height, cellSize } = scene.grid;
  const spots: { x: number; y: number; z: number; yaw: number }[] = [];

  for (let row = 5; row < height - 5; row += 11) {
    for (let col = 5; col < width - 5; col += 11) {
      const idx = row * width + col;
      if (scene.buildingMask[idx] || scene.waterMask[idx] || scene.roadMask[idx] || scene.nursingHomeMask[idx]) continue;
      let roadX = 0;
      let roadZ = 0;
      let found = false;
      for (let dz = -2; dz <= 2 && !found; dz += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const r = row + dz;
          const c = col + dx;
          if (r < 0 || r >= height || c < 0 || c >= width) continue;
          const nIdx = r * width + c;
          if (scene.roadMask[nIdx] === 1 && !scene.waterMask[nIdx]) {
            roadX = dx;
            roadZ = dz;
            found = true;
            break;
          }
        }
      }
      if (!found) continue;
      const x = (col - (width - 1) / 2) * cellSize;
      const z = (row - (height - 1) / 2) * cellSize;
      spots.push({
        x,
        y: scene.terrain[idx],
        z,
        yaw: Math.atan2(roadX, roadZ),
      });
      if (spots.length >= 52) break;
    }
    if (spots.length >= 52) break;
  }

  if (!spots.length) return group;

  const poleGeo = new THREE.CylinderGeometry(0.055, 0.085, 4.35, 7);
  const armGeo = new THREE.BoxGeometry(0.08, 0.08, 1.05);
  const lampGeo = new THREE.BoxGeometry(0.22, 0.09, 0.36);

  const poleMat = new THREE.MeshStandardMaterial({ color: "#2D3136", roughness: 0.36, metalness: 0.72 });
  const lampMat = new THREE.MeshStandardMaterial({
    color: "#FFF6E3",
    emissive: new THREE.Color("#FFD599"),
    emissiveIntensity: 0.35,
    roughness: 0.25,
    metalness: 0.1,
  });

  const poles = new THREE.InstancedMesh(poleGeo, poleMat, spots.length);
  const arms = new THREE.InstancedMesh(armGeo, poleMat, spots.length);
  const lamps = new THREE.InstancedMesh(lampGeo, lampMat, spots.length);
  poles.castShadow = true;
  arms.castShadow = true;

  const transform = new THREE.Object3D();
  spots.forEach((spot, index) => {
    transform.position.set(spot.x, spot.y + 2.16, spot.z);
    transform.rotation.set(0, spot.yaw, 0);
    transform.scale.setScalar(1);
    transform.updateMatrix();
    poles.setMatrixAt(index, transform.matrix);

    const armX = Math.sin(spot.yaw);
    const armZ = Math.cos(spot.yaw);
    transform.position.set(spot.x + armX * 0.48, spot.y + 4.32, spot.z + armZ * 0.48);
    transform.rotation.set(0, spot.yaw, 0);
    transform.updateMatrix();
    arms.setMatrixAt(index, transform.matrix);

    transform.position.set(spot.x + armX * 0.92, spot.y + 4.24, spot.z + armZ * 0.92);
    transform.rotation.set(0, spot.yaw, 0);
    transform.updateMatrix();
    lamps.setMatrixAt(index, transform.matrix);
  });

  group.userData.lampMaterial = lampMat;
  group.add(poles, arms, lamps);
  return group;
}

export function createLabelPinStem(x: number, yBottom: number, yTop: number, z: number): THREE.Line {
  const geometry = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(x, yBottom, z),
    new THREE.Vector3(x, yTop, z),
  ]);
  const material = new THREE.LineBasicMaterial({ color: "#FFFFFF", transparent: true, opacity: 0.78 });
  return new THREE.Line(geometry, material);
}

/**
 * 场景基础设施微缩套件：跨渠/跨溪桥梁、立交信息龙门架、河道护栏、养老院连廊牌坊及随积水自动闪烁双闪的涉水车辆
 */
export function createSceneInfrastructure(scene: SceneDefinition): {
  group: THREE.Group;
  updateVehicles: (water: Float32Array, elapsed: number) => void;
} {
  const group = new THREE.Group();
  const { width, height, cellSize } = scene.grid;

  const sampleTerrain = (x: number, z: number) => {
    const gx = Math.max(0, Math.min(width - 1.0001, x / cellSize + (width - 1) / 2));
    const gz = Math.max(0, Math.min(height - 1.0001, z / cellSize + (height - 1) / 2));
    const col0 = Math.floor(gx);
    const row0 = Math.floor(gz);
    const col1 = Math.min(width - 1, col0 + 1);
    const row1 = Math.min(height - 1, row0 + 1);
    const fx = gx - col0;
    const fz = gz - row0;
    const h00 = scene.terrain[row0 * width + col0];
    const h10 = scene.terrain[row0 * width + col1];
    const h01 = scene.terrain[row1 * width + col0];
    const h11 = scene.terrain[row1 * width + col1];
    return (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
  };

  const concreteMat = new THREE.MeshStandardMaterial({ color: "#DCE2E8", roughness: 0.72, metalness: 0.08 });
  const deckMat = new THREE.MeshStandardMaterial({ color: "#4D5662", roughness: 0.78, metalness: 0.05 });
  const railMat = new THREE.MeshStandardMaterial({ color: "#F1F5F9", roughness: 0.42, metalness: 0.35 });
  const stripeMat = new THREE.MeshBasicMaterial({ color: "#E2E8F0" });

  const addBridge = (
    cx: number,
    cz: number,
    spanW: number,
    spanD: number,
    rotY = 0,
    archRise = 0.2,
    pierFractions: number[] = [0.22, 0.78],
  ) => {
    const bridge = new THREE.Group();
    const cosR = Math.cos(rotY);
    const sinR = Math.sin(rotY);
    const toWorld = (u: number, v = 0) => ({
      x: cx + u * cosR + v * sinR,
      z: cz - u * sinR + v * cosR,
    });

    const pA = toWorld(-spanW * 0.5, 0);
    const pB = toWorld(spanW * 0.5, 0);
    const elevA = sampleTerrain(pA.x, pA.z);
    const elevB = sampleTerrain(pB.x, pB.z);

    const deckY = (t: number) => elevA * (1 - t) + elevB * t + 0.03 + archRise * Math.sin(Math.PI * t);
    const deckThick = (t: number) => 0.06 + 0.30 * Math.sin(Math.PI * t);

    // 1. 连续平顺贴合路面的微拱桥面板几何体（两端零落差平接）
    const segs = 14;
    const halfD = spanD * 0.5;
    const deckVerts: number[] = [];
    const pushTri = (a: [number, number, number], b: [number, number, number], c: [number, number, number]) => {
      deckVerts.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    };

    for (let i = 0; i < segs; i += 1) {
      const t0 = i / segs;
      const t1 = (i + 1) / segs;
      const u0 = (t0 - 0.5) * spanW;
      const u1 = (t1 - 0.5) * spanW;
      const top0 = deckY(t0);
      const top1 = deckY(t1);
      const bot0 = top0 - deckThick(t0);
      const bot1 = top1 - deckThick(t1);

      // 顶面 (+Y)
      pushTri([u0, top0, -halfD], [u0, top0, halfD], [u1, top1, halfD]);
      pushTri([u0, top0, -halfD], [u1, top1, halfD], [u1, top1, -halfD]);
      // 底面 (-Y)
      pushTri([u0, bot0, -halfD], [u1, bot1, halfD], [u0, bot0, halfD]);
      pushTri([u0, bot0, -halfD], [u1, bot1, -halfD], [u1, bot1, halfD]);
      // 前侧腹板 (+Z)
      pushTri([u0, bot0, halfD], [u1, bot1, halfD], [u1, top1, halfD]);
      pushTri([u0, bot0, halfD], [u1, top1, halfD], [u0, top0, halfD]);
      // 后侧腹板 (-Z)
      pushTri([u0, bot0, -halfD], [u0, top0, -halfD], [u1, top1, -halfD]);
      pushTri([u0, bot0, -halfD], [u1, top1, -halfD], [u1, bot1, -halfD]);
    }
    const deckGeo = new THREE.BufferGeometry();
    deckGeo.setAttribute("position", new THREE.Float32BufferAttribute(deckVerts, 3));
    deckGeo.computeVertexNormals();
    const deck = new THREE.Mesh(deckGeo, deckMat);
    deck.castShadow = true;
    deck.receiveShadow = true;
    bridge.add(deck);

    // 2. 顺桥拱坡度贴合的白色虚线中心标线
    for (const dt of [0.16, 0.38, 0.62, 0.84]) {
      const dashLen = spanW * 0.11;
      const uC = (dt - 0.5) * spanW;
      const y0 = deckY(Math.max(0, dt - 0.04));
      const y1 = deckY(Math.min(1, dt + 0.04));
      const slopeAngle = Math.atan2(y1 - y0, spanW * 0.08);
      const dash = new THREE.Mesh(new THREE.BoxGeometry(dashLen, 0.02, 0.14), stripeMat);
      dash.position.set(uC, deckY(dt) + 0.014, 0);
      dash.rotation.z = slopeAngle;
      bridge.add(dash);
    }

    // 3. 两侧连续混凝土防撞路缘石 + 通透栏杆立柱与扶手
    const curbZ = halfD - 0.14;
    const curbGeo = new THREE.BufferGeometry();
    const curbVerts: number[] = [];
    const curbHalfW = 0.11;
    for (const sideZ of [-curbZ, curbZ]) {
      for (let i = 0; i < segs; i += 1) {
        const t0 = i / segs;
        const t1 = (i + 1) / segs;
        const u0 = (t0 - 0.5) * spanW;
        const u1 = (t1 - 0.5) * spanW;
        const b0 = deckY(t0) - 0.02;
        const b1 = deckY(t1) - 0.02;
        const c0 = deckY(t0) + 0.18 * Math.min(1, Math.sin(Math.PI * t0) * 3.5);
        const c1 = deckY(t1) + 0.18 * Math.min(1, Math.sin(Math.PI * t1) * 3.5);
        const zL = sideZ - curbHalfW;
        const zR = sideZ + curbHalfW;
        curbVerts.push(u0, c0, zL, u0, c0, zR, u1, c1, zR, u0, c0, zL, u1, c1, zR, u1, c1, zL);
        curbVerts.push(u0, b0, zR, u1, b1, zR, u1, c1, zR, u0, b0, zR, u1, c1, zR, u0, c0, zR);
        curbVerts.push(u0, b0, zL, u0, c0, zL, u1, c1, zL, u0, b0, zL, u1, c1, zL, u1, b1, zL);
      }
    }
    curbGeo.setAttribute("position", new THREE.Float32BufferAttribute(curbVerts, 3));
    curbGeo.computeVertexNormals();
    const curbs = new THREE.Mesh(curbGeo, concreteMat);
    curbs.castShadow = true;
    curbs.receiveShadow = true;
    bridge.add(curbs);

    const railPosts = 6;
    const postGeo = new THREE.BoxGeometry(0.10, 0.56, 0.10);
    for (const sideZ of [-curbZ, curbZ]) {
      for (let k = 0; k < railPosts; k += 1) {
        const t = 0.05 + (k / (railPosts - 1)) * 0.90;
        const u = (t - 0.5) * spanW;
        const post = new THREE.Mesh(postGeo, railMat);
        post.position.set(u, deckY(t) + 0.34, sideZ);
        post.castShadow = true;
        bridge.add(post);
      }
      for (let k = 0; k < railPosts - 1; k += 1) {
        const tA = 0.05 + (k / (railPosts - 1)) * 0.90;
        const tB = 0.05 + ((k + 1) / (railPosts - 1)) * 0.90;
        const uA = (tA - 0.5) * spanW;
        const uB = (tB - 0.5) * spanW;
        const yA = deckY(tA) + 0.60;
        const yB = deckY(tB) + 0.60;
        const segLen = Math.hypot(uB - uA, yB - yA);
        const railSeg = new THREE.Mesh(new THREE.BoxGeometry(segLen + 0.04, 0.08, 0.09), railMat);
        railSeg.position.set((uA + uB) * 0.5, (yA + yB) * 0.5, sideZ);
        railSeg.rotation.z = Math.atan2(yB - yA, uB - uA);
        bridge.add(railSeg);
      }
    }

    // 4. 纤细双圆柱桥墩（不遮挡下方泄洪河道/主沟视线与流向）
    for (const tPier of pierFractions) {
      const u = (tPier - 0.5) * spanW;
      const soffitY = deckY(tPier) - deckThick(tPier) + 0.06;
      for (const sideZ of [-halfD * 0.72, halfD * 0.72]) {
        const wp = toWorld(u, sideZ);
        const groundY = sampleTerrain(wp.x, wp.z) - 0.55;
        const pierH = soffitY - groundY;
        if (pierH <= 0.25) continue;
        const pier = new THREE.Mesh(new THREE.CylinderGeometry(0.20, 0.24, pierH, 10), concreteMat);
        pier.position.set(u, groundY + pierH * 0.5, sideZ);
        pier.castShadow = true;
        pier.receiveShadow = true;
        bridge.add(pier);
      }
    }

    bridge.position.set(cx, 0, cz);
    bridge.rotation.y = rotY;
    group.add(bridge);
  };

  if (scene.id === "old-town-care-home") {
    // 南侧排水主沟两座南北向车行跨渠桥 + 主沟沿岸安全护栏
    addBridge(-29, 40, 8.8, 5.6, Math.PI / 2, 0.16, [0.16, 0.84]);
    addBridge(23, 40, 8.8, 5.6, Math.PI / 2, 0.16, [0.16, 0.84]);

    for (let gx = -46; gx <= 46; gx += 6) {
      if (Math.abs(gx + 29) < 4.8 || Math.abs(gx - 23) < 4.8) continue;
      const post = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.42, 0.16), railMat);
      post.position.set(gx, sampleTerrain(gx, 36.8) + 0.24, 36.8);
      group.add(post);
    }
  } else if (scene.id === "underpass-metro") {
    // 跨深槽立交龙门架信号板（立柱分别独立接地贴合左右坡道高程）
    const gantry = new THREE.Group();
    const legLElev = sampleTerrain(-14, -1.5);
    const legRElev = sampleTerrain(-14, 16.5);
    const spanY = Math.max(legLElev, legRElev) + 3.8;

    const legLBase = legLElev - 0.5;
    const legLH = spanY + 0.1 - legLBase;
    const legL = new THREE.Mesh(new THREE.CylinderGeometry(0.20, 0.26, legLH, 10), railMat);
    legL.position.set(0, legLBase + legLH * 0.5, -1.5);

    const legRBase = legRElev - 0.5;
    const legRH = spanY + 0.1 - legRBase;
    const legR = new THREE.Mesh(new THREE.CylinderGeometry(0.20, 0.26, legRH, 10), railMat);
    legR.position.set(0, legRBase + legRH * 0.5, 16.5);

    const span = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.68, 18.8), concreteMat);
    span.position.set(0, spanY, 7.5);
    const signBoard = new THREE.Mesh(
      new THREE.BoxGeometry(0.22, 1.30, 7.4),
      new THREE.MeshStandardMaterial({
        color: "#0F172A",
        emissive: new THREE.Color("#F59E0B"),
        emissiveIntensity: 0.42,
        roughness: 0.35,
      }),
    );
    signBoard.position.set(0.32, spanY - 0.08, 7.5);
    gantry.add(legL, legR, span, signBoard);
    gantry.position.set(-14, 0, 0);
    group.add(gantry);
  } else if (scene.id === "mountain-campus") {
    // 跨越校园泄洪溪谷的两座全跨车行/人行微拱桥梁（两岸高地平顺落地）
    const creekXNorth = Math.sin(-17 * 0.055) * 6 + Math.sin(-17 * 0.02) * 4;
    const creekXSouth = Math.sin(16 * 0.055) * 6 + Math.sin(16 * 0.02) * 4;
    addBridge(creekXNorth, -17, 25.0, 4.8, 0, 0.26, [0.28, 0.72]);
    addBridge(creekXSouth, 16, 25.0, 4.8, 0, 0.26, [0.28, 0.72]);
  }

  // 路面微缩车辆编队（放置于外围干道，支持涉水自动双闪告警）
  const vehicleSpots: Array<{ x: number; z: number; yaw: number; color: string }> =
    scene.id === "old-town-care-home"
      ? [
          { x: -29, z: -22, yaw: 0, color: "#E2E8F0" },
          { x: -29, z: 12, yaw: 0, color: "#3B82F6" },
          { x: 23, z: -8, yaw: Math.PI, color: "#F8FAFC" },
          { x: 23, z: 24, yaw: Math.PI, color: "#64748B" },
          { x: 23, z: 10, yaw: Math.PI, color: "#F59E0B" },
          { x: -29, z: 24, yaw: 0, color: "#EF4444" },
          { x: -38, z: -33, yaw: Math.PI / 2, color: "#CBD5E1" },
          { x: 8, z: -33, yaw: -Math.PI / 2, color: "#475569" },
        ]
      : scene.id === "underpass-metro"
        ? [
            { x: -26, z: 8, yaw: Math.PI / 2, color: "#F8FAFC" },
            { x: -8, z: 8, yaw: Math.PI / 2, color: "#3B82F6" },
            { x: 12, z: 8, yaw: Math.PI / 2, color: "#F59E0B" },
            { x: 30, z: 8, yaw: -Math.PI / 2, color: "#64748B" },
            { x: -14, z: -9, yaw: Math.PI / 2, color: "#E2E8F0" },
            { x: 22, z: 25, yaw: -Math.PI / 2, color: "#EF4444" },
          ]
        : [
            { x: -24, z: -12, yaw: 0, color: "#F8FAFC" },
            { x: 25, z: -8, yaw: Math.PI, color: "#3B82F6" },
            { x: -24, z: 22, yaw: 0, color: "#E2E8F0" },
            { x: 25, z: 26, yaw: Math.PI, color: "#F59E0B" },
            { x: -14, z: 16, yaw: Math.PI / 2, color: "#64748B" },
          ];

  const carBodyGeo = new THREE.BoxGeometry(1.18, 0.56, 2.25);
  const carCabinGeo = new THREE.BoxGeometry(1.02, 0.42, 1.25);
  const carHazardGeo = new THREE.BoxGeometry(1.18, 0.14, 0.24);
  const carBodyMat = new THREE.MeshStandardMaterial({ color: "#FFFFFF", roughness: 0.32, metalness: 0.35 });
  const carCabinMat = new THREE.MeshStandardMaterial({ color: "#64748B", roughness: 0.18, metalness: 0.55 });
  const carHazardMat = new THREE.MeshBasicMaterial({ color: "#FFFFFF" });

  const bodies = new THREE.InstancedMesh(carBodyGeo, carBodyMat, vehicleSpots.length);
  const cabins = new THREE.InstancedMesh(carCabinGeo, carCabinMat, vehicleSpots.length);
  const hazards = new THREE.InstancedMesh(carHazardGeo, carHazardMat, vehicleSpots.length);
  bodies.castShadow = true;
  cabins.castShadow = true;

  const dummy = new THREE.Object3D();
  const cColor = new THREE.Color();
  const offColor = new THREE.Color("#475569");
  const hazardColor = new THREE.Color("#FF9500");

  vehicleSpots.forEach((v, i) => {
    const y = sampleTerrain(v.x, v.z);
    dummy.position.set(v.x, y + 0.30, v.z);
    dummy.rotation.set(0, v.yaw, 0);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    bodies.setMatrixAt(i, dummy.matrix);
    bodies.setColorAt(i, cColor.set(v.color));

    dummy.position.set(v.x, y + 0.72, v.z);
    dummy.updateMatrix();
    cabins.setMatrixAt(i, dummy.matrix);

    dummy.position.set(v.x, y + 0.96, v.z);
    dummy.updateMatrix();
    hazards.setMatrixAt(i, dummy.matrix);
    hazards.setColorAt(i, offColor);
  });
  if (bodies.instanceColor) bodies.instanceColor.needsUpdate = true;
  if (hazards.instanceColor) hazards.instanceColor.needsUpdate = true;
  group.add(bodies, cabins, hazards);

  const updateVehicles = (water: Float32Array, elapsed: number) => {
    const blink = Math.sin(elapsed * 9.5) > 0;
    let changed = false;
    vehicleSpots.forEach((v, i) => {
      const col = Math.max(0, Math.min(width - 1, Math.round(v.x / cellSize + (width - 1) / 2)));
      const row = Math.max(0, Math.min(height - 1, Math.round(v.z / cellSize + (height - 1) / 2)));
      const d = water[row * width + col];
      hazards.setColorAt(i, d > 0.18 && blink ? hazardColor : offColor);
      changed = true;
    });
    if (changed && hazards.instanceColor) hazards.instanceColor.needsUpdate = true;
  };

  return { group, updateVehicles };
}
