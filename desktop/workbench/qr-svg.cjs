// Self-contained ISO/IEC 18004 QR Code (Model 2, Byte mode, ECC Level L, Versions 1-10) SVG generator.
// Zero external dependencies (no Python or third-party packages required).

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data, ecCount) {
  const gen = rsGenerator(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    for (let j = 0; j < ecCount - 1; j++) rem[j] = rem[j + 1];
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) rem[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return rem;
}

// Versions 1-10, ECC Level L (max byte payload up to 271 UTF-8 bytes)
const VERSIONS_L = [
  null,
  { v: 1,  dataBytes: 19,  ecPerBlock: 7,  blocks: [[1, 19]], align: [] },
  { v: 2,  dataBytes: 34,  ecPerBlock: 10, blocks: [[1, 34]], align: [6, 18] },
  { v: 3,  dataBytes: 55,  ecPerBlock: 15, blocks: [[1, 55]], align: [6, 22] },
  { v: 4,  dataBytes: 80,  ecPerBlock: 20, blocks: [[1, 80]], align: [6, 26] },
  { v: 5,  dataBytes: 108, ecPerBlock: 26, blocks: [[1, 108]], align: [6, 30] },
  { v: 6,  dataBytes: 136, ecPerBlock: 18, blocks: [[2, 68]], align: [6, 34] },
  { v: 7,  dataBytes: 156, ecPerBlock: 20, blocks: [[2, 78]], align: [6, 22, 38] },
  { v: 8,  dataBytes: 194, ecPerBlock: 24, blocks: [[2, 97]], align: [6, 24, 42] },
  { v: 9,  dataBytes: 232, ecPerBlock: 30, blocks: [[2, 116]], align: [6, 26, 46] },
  { v: 10, dataBytes: 274, ecPerBlock: 18, blocks: [[2, 68], [2, 69]], align: [6, 28, 50] },
];

function chooseVersion(byteLen) {
  for (let v = 1; v < VERSIONS_L.length; v++) {
    const spec = VERSIONS_L[v];
    const headerBits = 4 + (v <= 9 ? 8 : 16);
    if (headerBits + byteLen * 8 <= spec.dataBytes * 8) return spec;
  }
  throw new Error('QR payload exceeds supported length (max 271 bytes).');
}

function buildCodewords(bytes, spec) {
  const bits = [];
  const push = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  push(0b0100, 4); // Byte mode
  push(bytes.length, spec.v <= 9 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  const capBits = spec.dataBytes * 8;
  const term = Math.min(4, capBits - bits.length);
  push(0, term);
  while (bits.length % 8 !== 0) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    data.push(b);
  }
  let padToggle = 0;
  while (data.length < spec.dataBytes) {
    data.push(padToggle++ % 2 === 0 ? 0xec : 0x11);
  }

  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const [count, blockLen] of spec.blocks) {
    for (let i = 0; i < count; i++) {
      const slice = Uint8Array.from(data.slice(offset, offset + blockLen));
      offset += blockLen;
      dataBlocks.push(slice);
      ecBlocks.push(rsEncode(slice, spec.ecPerBlock));
    }
  }

  const out = [];
  const maxDataLen = Math.max(...dataBlocks.map(b => b.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) if (i < block.length) out.push(block[i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const block of ecBlocks) out.push(block[i]);
  }
  return out;
}

function formatBitsL(mask) {
  const data = (0b01 << 3) | (mask & 7); // ECC Level L = 01
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function versionBits(v) {
  let rem = v << 12;
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12);
  }
  return (v << 12) | rem;
}

function createBaseMatrix(spec) {
  const n = 17 + 4 * spec.v;
  const grid = Array.from({ length: n }, () => new Int8Array(n)); // 0=white, 1=black
  const reserved = Array.from({ length: n }, () => new Uint8Array(n));

  const setFunc = (r, c, dark) => {
    if (r < 0 || c < 0 || r >= n || c >= n) return;
    grid[r][c] = dark ? 1 : 0;
    reserved[r][c] = 1;
  };

  // Finder patterns + separators
  const placeFinder = (row, col) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = row + dr, c = col + dc;
        if (r < 0 || c < 0 || r >= n || c >= n) continue;
        const onOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 && (dr === 0 || dr === 6 || dc === 0 || dc === 6);
        const onInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(r, c, onOuter || onInner);
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, n - 7);
  placeFinder(n - 7, 0);

  // Alignment patterns
  for (const r of spec.align) {
    for (const c of spec.align) {
      if (reserved[r][c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(r + dr, c + dc, dist !== 1);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    if (!reserved[6][i]) setFunc(6, i, i % 2 === 0);
    if (!reserved[i][6]) setFunc(i, 6, i % 2 === 0);
  }

  // Reserve format info areas + dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      reserved[8][i] = 1;
      reserved[i][8] = 1;
    }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][n - 1 - i] = 1;
    reserved[n - 1 - i][8] = 1;
  }
  setFunc(n - 8, 8, true);

  // Version info for v >= 7
  if (spec.v >= 7) {
    const bits = versionBits(spec.v);
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = n - 11 + (i % 3);
      setFunc(a, b, dark);
      setFunc(b, a, dark);
    }
  }

  return { n, grid, reserved };
}

function applyFormat(grid, n, mask) {
  const bits = formatBitsL(mask);
  const bit = i => ((bits >>> i) & 1);
  // Top-left horizontal & vertical (MSB=14 -> LSB=0)
  const tl = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  for (let i = 0; i < 15; i++) {
    const [r, c] = tl[i];
    grid[r][c] = bit(14 - i);
  }
  // Bottom-left vertical (bits 14..8) & top-right horizontal (bits 7..0)
  for (let i = 0; i < 7; i++) grid[n - 1 - i][8] = bit(14 - i);
  for (let i = 0; i < 8; i++) grid[8][n - 8 + i] = bit(7 - i);
}

const MASK_FNS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function penalty(grid, n) {
  let score = 0;
  // Rule 1: runs of 5+
  for (let r = 0; r < n; r++) {
    let runR = 1, runC = 1;
    for (let c = 1; c < n; c++) {
      if (grid[r][c] === grid[r][c - 1]) runR++;
      else { if (runR >= 5) score += 3 + (runR - 5); runR = 1; }
      if (grid[c][r] === grid[c - 1][r]) runC++;
      else { if (runC >= 5) score += 3 + (runC - 5); runC = 1; }
    }
    if (runR >= 5) score += 3 + (runR - 5);
    if (runC >= 5) score += 3 + (runC - 5);
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3;
    }
  }
  // Rule 3: finder-like patterns 10111010000 or 00001011101
  const matchPat = (get, len) => {
    let hits = 0;
    for (let i = 0; i <= len - 11; i++) {
      const p1 = get(i) === 1 && get(i + 1) === 0 && get(i + 2) === 1 && get(i + 3) === 1 &&
        get(i + 4) === 1 && get(i + 5) === 0 && get(i + 6) === 1 &&
        get(i + 7) === 0 && get(i + 8) === 0 && get(i + 9) === 0 && get(i + 10) === 0;
      const p2 = get(i) === 0 && get(i + 1) === 0 && get(i + 2) === 0 && get(i + 3) === 0 &&
        get(i + 4) === 1 && get(i + 5) === 0 && get(i + 6) === 1 &&
        get(i + 7) === 1 && get(i + 8) === 1 && get(i + 9) === 0 && get(i + 10) === 1;
      if (p1 || p2) hits++;
    }
    return hits;
  };
  for (let i = 0; i < n; i++) {
    score += 40 * matchPat(c => grid[i][c], n);
    score += 40 * matchPat(r => grid[r][i], n);
  }
  // Rule 4: dark ratio
  let dark = 0;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) dark += grid[r][c];
  const pct = (dark * 100) / (n * n);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

function generateMatrix(text) {
  const bytes = Buffer.from(String(text || ''), 'utf8');
  const spec = chooseVersion(bytes.length);
  const codewords = buildCodewords(bytes, spec);
  const { n, grid: base, reserved } = createBaseMatrix(spec);

  // Place data bits in upward/downward two-column zigzag
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let col = n - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < n; step++) {
      const row = upward ? n - 1 - step : step;
      for (const c of [col, col - 1]) {
        if (reserved[row][c]) continue;
        const dark = bitIdx < totalBits ? ((codewords[bitIdx >> 3] >>> (7 - (bitIdx & 7))) & 1) : 0;
        base[row][c] = dark;
        bitIdx++;
      }
    }
    upward = !upward;
  }

  let bestGrid = null;
  let bestScore = Infinity;
  let bestMask = 0;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.map(row => Int8Array.from(row));
    const fn = MASK_FNS[mask];
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (!reserved[r][c] && fn(r, c)) candidate[r][c] ^= 1;
      }
    }
    applyFormat(candidate, n, mask);
    const s = penalty(candidate, n);
    if (s < bestScore) {
      bestScore = s;
      bestGrid = candidate;
      bestMask = mask;
    }
  }
  return { version: spec.v, size: n, mask: bestMask, matrix: bestGrid };
}

function qrSvg(text, { margin = 4, dark = '#111827', light = '#ffffff' } = {}) {
  const { size, matrix } = generateMatrix(text);
  const total = size + margin * 2;
  const paths = [];
  for (let r = 0; r < size; r++) {
    let runStart = -1;
    for (let c = 0; c <= size; c++) {
      const bit = c < size ? matrix[r][c] : 0;
      if (bit && runStart < 0) runStart = c;
      else if (!bit && runStart >= 0) {
        paths.push(`M${runStart + margin},${r + margin}h${c - runStart}v1h-${c - runStart}z`);
        runStart = -1;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges">` +
    `<rect width="${total}" height="${total}" fill="${light}"/>` +
    `<path d="${paths.join('')}" fill="${dark}"/></svg>`;
}

function qrDataUrl(text, options) {
  return 'data:image/svg+xml;base64,' + Buffer.from(qrSvg(text, options), 'utf8').toString('base64');
}

module.exports = { generateMatrix, qrSvg, qrDataUrl, formatBitsL, versionBits };
