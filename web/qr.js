/* ══════════════ 静记 · 纯本地零依赖 QR 二维码生成引擎 (qr.js) ══════════════
 * 支持 ISO/IEC 18004 Byte 模式 Version 1 ~ 24（纠错等级 L，最高容纳 1,170 字节），
 * 100% 本地内存计算生成矢量 SVG，配对密钥绝不经过任何外部二维码接口。
 */
'use strict';

window.JingJiQR = (() => {
  // Version 1..24 在纠错等级 L 下的：[总数据码字, 每块纠错码字, 组1块数, 组1数据码字, 组2块数, 组2数据码字]
  const V_TABLE_L = [
    null,
    [19, 7, 1, 19, 0, 0],     [34, 10, 1, 34, 0, 0],    [55, 15, 1, 55, 0, 0],    [80, 20, 1, 80, 0, 0],
    [108, 26, 1, 108, 0, 0],  [136, 18, 2, 68, 0, 0],   [156, 20, 2, 78, 0, 0],   [194, 24, 2, 97, 0, 0],
    [232, 30, 2, 116, 0, 0],  [274, 18, 2, 68, 2, 69],  [324, 20, 4, 81, 0, 0],   [370, 24, 2, 92, 2, 93],
    [428, 26, 4, 107, 0, 0],  [461, 30, 3, 115, 1, 116],[523, 22, 5, 87, 1, 88],  [589, 24, 5, 98, 1, 99],
    [647, 28, 1, 107, 5, 108],[721, 30, 5, 120, 1, 121],[795, 28, 3, 113, 4, 114],[861, 28, 3, 107, 5, 108],
    [932, 28, 4, 116, 4, 117],[1006, 28, 2, 111, 7, 112],[1094, 30, 4, 121, 5, 122],[1174, 30, 6, 117, 4, 118]
  ];

  const ALIGN_POS = [
    null, [], [6,18], [6,22], [6,26], [6,30], [6,34],
    [6,22,38], [6,24,42], [6,26,46], [6,28,50], [6,30,54], [6,32,58], [6,34,62],
    [6,26,46,66], [6,26,48,70], [6,26,50,74], [6,30,54,78], [6,30,56,82], [6,30,58,86], [6,34,62,90],
    [6,28,50,72,94], [6,26,50,74,98], [6,30,54,78,102], [6,28,54,80,106]
  ];

  // GF(256) 指数/对数表
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  (() => {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  })();

  function gfMul(a, b) {
    return (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = new Uint8Array([1]);
    for (let i = 0; i < degree; i++) {
      const next = new Uint8Array(poly.length + 1);
      const factor = EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, ecLen) {
    const gen = rsGeneratorPoly(ecLen);
    const rem = new Uint8Array(ecLen);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ rem[0];
      rem.copyWithin(0, 1);
      rem[ecLen - 1] = 0;
      if (factor !== 0) {
        for (let j = 0; j < ecLen; j++) {
          rem[j] ^= gfMul(gen[j + 1], factor);
        }
      }
    }
    return rem;
  }

  function encodeMatrix(text) {
    const bytes = new TextEncoder().encode(String(text));
    let ver = 1;
    while (ver <= 24) {
      const totalCw = V_TABLE_L[ver][0];
      const headerBits = 4 + (ver <= 9 ? 8 : 16);
      if (headerBits + bytes.length * 8 <= totalCw * 8) break;
      ver++;
    }
    if (ver > 24) throw new Error('二维码内容过长');

    const [totalDataCw, ecPerBlock, g1Blocks, g1DataCw, g2Blocks, g2DataCw] = V_TABLE_L[ver];

    // 组装比特流：0100 (Byte) + 字符计数 + 数据 + 终止符 + 0xEC/0x11 补齐
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };
    pushBits(0b0100, 4);
    pushBits(bytes.length, ver <= 9 ? 8 : 16);
    for (const b of bytes) pushBits(b, 8);

    const maxBits = totalDataCw * 8;
    pushBits(0, Math.min(4, maxBits - bits.length));
    while (bits.length % 8 !== 0) bits.push(0);

    const dataCw = new Uint8Array(totalDataCw);
    for (let i = 0; i < bits.length / 8; i++) {
      let v = 0;
      for (let b = 0; b < 8; b++) v = (v << 1) | bits[i * 8 + b];
      dataCw[i] = v;
    }
    let padIdx = 0;
    for (let i = bits.length / 8; i < totalDataCw; i++) {
      dataCw[i] = (padIdx++ % 2 === 0) ? 0xEC : 0x11;
    }

    // 分块计算 Reed-Solomon 纠错码并交织
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (let i = 0; i < g1Blocks; i++) {
      const blk = dataCw.slice(offset, offset + g1DataCw);
      offset += g1DataCw;
      dataBlocks.push(blk);
      ecBlocks.push(rsRemainder(blk, ecPerBlock));
    }
    for (let i = 0; i < g2Blocks; i++) {
      const blk = dataCw.slice(offset, offset + g2DataCw);
      offset += g2DataCw;
      dataBlocks.push(blk);
      ecBlocks.push(rsRemainder(blk, ecPerBlock));
    }

    const finalCw = [];
    const maxDataBlockLen = Math.max(g1DataCw, g2DataCw);
    for (let i = 0; i < maxDataBlockLen; i++) {
      for (const blk of dataBlocks) if (i < blk.length) finalCw.push(blk[i]);
    }
    for (let i = 0; i < ecPerBlock; i++) {
      for (const blk of ecBlocks) finalCw.push(blk[i]);
    }

    const size = ver * 4 + 17;
    const modules = Array.from({ length: size }, () => new Uint8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

    const setFunc = (r, c, dark) => {
      if (r < 0 || r >= size || c < 0 || c >= size) return;
      modules[r][c] = dark ? 1 : 0;
      isFunc[r][c] = 1;
    };

    // 定位图案 + 分隔白边
    const drawFinder = (topR, leftC) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = topR + dr, c = leftC + dc;
          const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
          const inInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
          setFunc(r, c, inOuter && (onBorder || inInner));
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // 定时线
    for (let i = 8; i < size - 8; i++) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }

    // 校正图案
    const apos = ALIGN_POS[ver];
    for (const r of apos) {
      for (const c of apos) {
        if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            setFunc(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
          }
        }
      }
    }

    // 暗模块 + 预留格式信息区
    setFunc(size - 8, 8, true);
    for (let i = 0; i <= 8; i++) {
      if (i !== 6) {
        if (!isFunc[8][i]) setFunc(8, i, false);
        if (!isFunc[i][8]) setFunc(i, 8, false);
      }
    }
    for (let i = 0; i < 8; i++) {
      if (!isFunc[8][size - 1 - i]) setFunc(8, size - 1 - i, false);
      if (!isFunc[size - 1 - i][8]) setFunc(size - 1 - i, 8, false);
    }

    // Version >= 7 版本信息块
    if (ver >= 7) {
      let rem = ver;
      for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
      const verBits = (ver << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const bit = ((verBits >>> i) & 1) === 1;
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        setFunc(a, b, bit);
        setFunc(b, a, bit);
      }
    }

    // 蛇形填入数据比特
    let bitIdx = 0;
    const totalBits = finalCw.length * 8;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        const upward = ((right + 1) & 2) === 0;
        const r = upward ? (size - 1 - vert) : vert;
        for (let j = 0; j < 2; j++) {
          const c = right - j;
          if (!isFunc[r][c]) {
            let dark = false;
            if (bitIdx < totalBits) {
              dark = ((finalCw[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) === 1;
              bitIdx++;
            }
            modules[r][c] = dark ? 1 : 0;
          }
        }
      }
    }

    // 掩模评估（选惩罚分最低的最佳掩模 0..3）
    const maskFns = [
      (r, c) => (r + c) % 2 === 0,
      (r, c) => r % 2 === 0,
      (r, c) => c % 3 === 0,
      (r, c) => (r + c) % 3 === 0,
    ];

    const writeFormatBits = (grid, mask) => {
      // ISO/IEC 18004 格式信息（ECC Level L = 01）：bit 14 为最高位，bit 0 为最低位
      const data = (0b01 << 3) | mask;
      let rem = data;
      for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      const bits15 = ((data << 10) | rem) ^ 0x5412;

      // 左上角垂直列 c=8（bit 0..7，跳过 r=6 定时线）
      for (let i = 0; i <= 5; i++) grid[i][8] = (bits15 >>> i) & 1;
      grid[7][8] = (bits15 >>> 6) & 1;
      grid[8][8] = (bits15 >>> 7) & 1;
      // 左上角水平行 r=8（bit 8..14，跳过 c=6 定时线）
      grid[8][7] = (bits15 >>> 8) & 1;
      for (let i = 9; i < 15; i++) grid[8][14 - i] = (bits15 >>> i) & 1;

      // 右上角水平行 r=8（bit 0..7）
      for (let i = 0; i < 8; i++) grid[8][size - 1 - i] = (bits15 >>> i) & 1;
      // 左下角垂直列 c=8（bit 8..14，保留 grid[size-8][8]=1 暗模块不动）
      for (let i = 8; i < 15; i++) grid[size - 15 + i][8] = (bits15 >>> i) & 1;
      grid[size - 8][8] = 1;
    };

    let bestGrid = null;
    let bestScore = Infinity;
    for (let m = 0; m < maskFns.length; m++) {
      const g = modules.map((row, r) => row.map((v, c) => (!isFunc[r][c] && maskFns[m](r, c)) ? (v ^ 1) : v));
      writeFormatBits(g, m);
      let penalty = 0;
      for (let r = 0; r < size; r++) {
        let run = 1;
        for (let c = 1; c < size; c++) {
          if (g[r][c] === g[r][c - 1]) {
            run++;
            if (run === 5) penalty += 3;
            else if (run > 5) penalty += 1;
          } else run = 1;
        }
      }
      if (penalty < bestScore) { bestScore = penalty; bestGrid = g; }
    }
    return bestGrid;
  }

  function toSvg(text, { margin = 3, fg = '#2b2825', bg = '#fffdf9' } = {}) {
    const grid = encodeMatrix(text);
    const n = grid.length;
    const total = n + margin * 2;
    const paths = [];
    for (let r = 0; r < n; r++) {
      let c = 0;
      while (c < n) {
        if (grid[r][c]) {
          let w = 1;
          while (c + w < n && grid[r][c + w]) w++;
          paths.push(`M${c + margin} ${r + margin}h${w}v1h-${w}z`);
          c += w;
        } else c++;
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" style="width:100%;height:100%;display:block;border-radius:10px">` +
           `<rect width="${total}" height="${total}" fill="${bg}"/>` +
           `<path d="${paths.join('')}" fill="${fg}"/></svg>`;
  }

  return { toSvg, encodeMatrix };
})();
