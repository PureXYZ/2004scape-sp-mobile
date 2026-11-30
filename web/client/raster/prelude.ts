// The rasterizer's WebAssembly module, hand-written part (AssemblyScript). gen.mjs appends Pix3D.ts's six triangle
// functions, translated line for line, and compiles the whole to <out>/client/raster.wasm (web/client/build.mjs).
//
// The module owns one fixed memory (never grown: the page's typed-array views of it must stay attached) and no
// allocator: the page lays it out with the addresses exported here (Pix3D.ts, PixMap.ts, IncrRender.ts in patch 0037).
//
// Same pixels as the JavaScript it is made from, by construction:
// - int32 arithmetic wraps here; there a sum or product runs on as a double (exact below 2^53) until a shift, a mask or
//   `| 0` brings it back to int32, with the same bits. No comparison or array index in these functions sees a value
//   before that.
// - `(a / b) | 0` is idiv: 0 for a zero divisor (Infinity or NaN `| 0`), wrapping for -2^31 / -1.
// - a read past a table's end is `undefined` there and draws 0 or nothing: col and dv give 0, rd (a blend's read of the
//   pixel on its right) gives 0 past the frame's end. A write outside the frame is dropped there; here it lands in the
//   padding the page leaves around each frame (PAD pixels each side: a span's x is 16.16 fixed point shifted down, so
//   within +-32768 of its row), which nothing reads.

// @ts-nocheck (AssemblyScript, not TypeScript: web/client/test/typecheck.mjs does not read this folder)

@final @unmanaged class I32P {
    @inline @operator('[]') private get(i: i32): i32 {
        return load<i32>(changetype<usize>(this) + (<usize>i << 2));
    }

    @inline @operator('[]=') private set(i: i32, v: i32): void {
        store<i32>(changetype<usize>(this) + (<usize>i << 2), v);
    }
}

// ---- the memory's layout (bytes). The page reads these exports; nothing else is at a fixed place.
export const BASE: usize = 65536; // (below it: this module's own statics, none to speak of)
export const ARGS: usize = BASE; // textureArgs: 6 ints
export const DIV: usize = ARGS + 64; // divTable: 512 ints
export const SCAN: usize = DIV + 512 * 4; // the scanline table: up to ROWS ints
export const ROWS: i32 = 4096;
export const ROWMIN: usize = SCAN + <usize>ROWS * 4; // IncrRender's rowMin and rowEnd: up to ROWS ints each
export const ROWEND: usize = ROWMIN + <usize>ROWS * 4;
export const COLOUR: usize = ROWEND + <usize>ROWS * 4; // colourTable: 65536 ints
export const TEX: usize = COLOUR + 65536 * 4; // the texel pool: TEX_SLOTS slots of 65536 ints
export const TEX_SLOTS: i32 = 50;
// a model being drawn (model.ts): what the page copies in for each draw, MODEL_ARRAYS arrays of MODEL_MAX ints (the
// order of the M_ constants in model.ts) ...
export const MODEL: usize = TEX + <usize>TEX_SLOTS * 65536 * 4;
export const MODEL_MAX: i32 = 4096;
export const MODEL_ARRAYS: i32 = 16;
// ... Model's own static arrays, which the client's JavaScript and this module both read and write (a model drawn by
// one can read what the other left: both have to see the same): vertexScreenX/Y/Z and vertexViewSpaceX/Y/Z,
// MODEL_MAX ints each; clippedX, clippedY and clippedColour, 10 ints each; faceNearClipped and faceClippedX, MODEL_MAX
// bytes each; tmpPriorityFaces, 12 rows of 2000 ints, and tmpPriority10FaceDepth and 11's, 2000 ints each; and
// Pix3D.divTable2, 2048 ints ...
export const VERTEX: usize = MODEL + <usize>MODEL_ARRAYS * <usize>MODEL_MAX * 4;
export const DIV2: usize = VERTEX + 6 * <usize>MODEL_MAX * 4;
export const CLIPPED: usize = DIV2 + 2048 * 4;
export const FACE_NEAR: usize = CLIPPED + 3 * 10 * 4 + 8;
export const FACE_CLIPX: usize = FACE_NEAR + 4096;
export const PRI_FACES: usize = FACE_CLIPX + 4096;
export const PRI10: usize = PRI_FACES + 12 * 2000 * 4;
export const PRI11: usize = PRI10 + 2000 * 4;
// ... and this module's own working arrays (model.ts): nothing reads of them what it did not write in the same draw
export const WORK: usize = PRI11 + 2000 * 4;
export const WORK_BYTES: usize = (1500 + 1500 * 512 + 12 + 12) * 4;
// the incremental render's (patch 0029; Pix3D's incr* statics, dash3d/IncrRender.ts): what the page and the module
// pass each other around a call (INCR, 8 ints: see the I_ constants), the draw region's bits (REGION: Pix3D.incrDraw,
// up to REGION_INTS), and the two buffers of recorded triangles (CMD: Pix3D.incrCmd and IncrRender's reference,
// CMD_INTS ints each, which swap every frame)
export const INCR: usize = (WORK + WORK_BYTES + 15) & ~15;
export const REGION: usize = INCR + 8 * 4;
export const REGION_INTS: i32 = 4096;
export const CMD: usize = REGION + <usize>REGION_INTS * 4;
export const CMD_INTS: i32 = 1 << 20;
export const FRAMES: usize = (CMD + 2 * <usize>CMD_INTS * 4 + 65535) & ~65535; // FRAME_SLOTS frames, each PAD + FRAME_PIXELS + PAD ints
export const FRAME_SLOTS: i32 = 4;
export const FRAME_PIXELS: i32 = 1 << 20;
export const PAD: i32 = 32768;
export const END: usize = FRAMES + <usize>FRAME_SLOTS * (<usize>FRAME_PIXELS + 2 * <usize>PAD) * 4;

const gTextureArgs: I32P = changetype<I32P>(ARGS);
const gScanline: I32P = changetype<I32P>(SCAN);
const gIncrRowMin: I32P = changetype<I32P>(ROWMIN);
const gIncrRowEnd: I32P = changetype<I32P>(ROWEND);

// ---- what Pix3D.rasterSync hands over when it changes (the statics the triangle functions read)
let gPixels: I32P = changetype<I32P>(0);
let gPixelsLen: i32 = 0;
let gWidth: i32 = 1;
let gHeight: i32 = 0;
let gClipMaxY: i32 = 0;
let gSizeX: i32 = 0;
let gOriginX: i32 = 0;
let gOriginY: i32 = 0;
let gLowMem: bool = false;
let gLowDetail: bool = true;
let gIncrRows: bool = false; // Pix3D.incrRowMin !== null
// ---- per triangle (the flags argument)
let gHclip: bool = false;
let gOpaque: bool = false;
let gTrans: i32 = 0;

export function setState(pixelsPtr: usize, len: i32, w: i32, h: i32, maxY: i32, sx: i32, ox: i32, oy: i32, flags: i32): void {
    gPixels = changetype<I32P>(pixelsPtr);
    gPixelsLen = len;
    gWidth = w;
    gHeight = h;
    gClipMaxY = maxY;
    gSizeX = sx;
    gOriginX = ox;
    gOriginY = oy;
    gLowMem = (flags & 1) != 0;
    gLowDetail = (flags & 2) != 0;
    gIncrRows = (flags & 4) != 0;
}

// (a / b) | 0
// @ts-ignore: decorator
@inline function idiv(a: i32, b: i32): i32 {
    return b == 0 ? 0 : b == -1 ? 0 - a : a / b;
}

// colourTable[i]
// @ts-ignore: decorator
@inline function col(i: i32): i32 {
    return <u32>i < 65536 ? load<i32>(COLOUR + (<usize>i << 2)) : 0;
}

// divTable[i]
// @ts-ignore: decorator
@inline function dv(i: i32): i32 {
    return <u32>i < 512 ? load<i32>(DIV + (<usize>i << 2)) : 0;
}

// dst[off], read
// @ts-ignore: decorator
@inline function rd(dst: I32P, off: i32): i32 {
    return <u32>off < <u32>gPixelsLen ? dst[off] : 0;
}

// ((off + 0.5) * incrInvWidth) | 0: the row of a scanline's offset
// @ts-ignore: decorator
@inline function rowOf(off: i32): i32 {
    return <i32>(<u32>off / <u32>gWidth);
}

// ---- the incremental render's recording (Pix3D.incrTriangle and what each triangle entry point does around it)

// INCR's ints
const I_CMD: usize = INCR; // the address of Pix3D.incrCmd (the page sets it)
const I_LEN: usize = INCR + 4; // Pix3D.incrCmdLen
const I_X0: usize = INCR + 8; // Pix3D.incrX0, incrX1, incrY0, incrY1: the current item's box
const I_X1: usize = INCR + 12;
const I_Y0: usize = INCR + 16;
const I_Y1: usize = INCR + 20;
const I_FLAGS: usize = INCR + 24; // Pix3D.incrFlags
const I_LAST: usize = INCR + 28; // replay: hclip | trans << 1 of the last triangle it drew, or -1 (the page: Pix3D.hclip, trans)

// Pix3D.incrMode while drawModel runs: 0 draws, 1 records, 3 records and draws
let gMode: i32 = 0;

// Pix3D.incrTriangle (with incrBox): 0 when the triangle writes no pixel, else it is recorded up to its six
// coordinates (the caller appends the rest with put) and the result says whether to draw it too (bit 2)
function record(type: i32, xA: i32, xB: i32, xC: i32, yA: i32, yB: i32, yC: i32): i32 {
    let x0: i32 = xA < xB ? (xA < xC ? xA : xC) : xB < xC ? xB : xC;
    let x1: i32 = xA > xB ? (xA > xC ? xA : xC) : xB > xC ? xB : xC;
    let y0: i32 = yA < yB ? (yA < yC ? yA : yC) : yB < yC ? yB : yC;
    let y1: i32 = yA > yB ? (yA > yC ? yA : yC) : yB > yC ? yB : yC;

    const w: i32 = gWidth;
    const h: i32 = gHeight;
    if (x0 < -16383 || x1 > 16383) {
        x0 = 0;
        x1 = w - 1;
    }

    if (x1 < 0 || y1 < 0 || x0 >= w || y0 >= h) {
        return 0;
    }

    if (x0 < 0) {
        x0 = 0;
    }
    if (x1 >= w) {
        x1 = w - 1;
    }
    if (y0 < 0) {
        y0 = 0;
    }
    if (y1 >= h) {
        y1 = h - 1;
    }

    if (load<i32>(I_X0) > load<i32>(I_X1)) {
        store<i32>(I_X0, x0);
        store<i32>(I_X1, x1);
        store<i32>(I_Y0, y0);
        store<i32>(I_Y1, y1);
    } else {
        if (x0 < load<i32>(I_X0)) {
            store<i32>(I_X0, x0);
        }
        if (x1 > load<i32>(I_X1)) {
            store<i32>(I_X1, x1);
        }
        if (y0 < load<i32>(I_Y0)) {
            store<i32>(I_Y0, y0);
        }
        if (y1 > load<i32>(I_Y1)) {
            store<i32>(I_Y1, y1);
        }
    }
    if (type != 2 && gTrans != 0) {
        store<i32>(I_FLAGS, load<i32>(I_FLAGS) | 1);
    }

    const len: i32 = load<i32>(I_LEN);
    const cmd: usize = <usize>load<i32>(I_CMD) + (<usize>len << 2);
    store<i32>(cmd, type);
    store<i32>(cmd, x0, 4);
    store<i32>(cmd, x1, 8);
    store<i32>(cmd, y0, 12);
    store<i32>(cmd, y1, 16);
    store<i32>(cmd, (gHclip ? 1 : 0) | (gTrans << 1), 20);
    store<i32>(cmd, xA, 24);
    store<i32>(cmd, xB, 28);
    store<i32>(cmd, xC, 32);
    store<i32>(cmd, yA, 36);
    store<i32>(cmd, yB, 40);
    store<i32>(cmd, yC, 44);
    store<i32>(I_LEN, len + 12);
    return gMode == 3 ? 3 : 1;
}

// cmd[len++] = v
// @ts-ignore: decorator
@inline function put(v: i32): void {
    const len: i32 = load<i32>(I_LEN);
    store<i32>(<usize>load<i32>(I_CMD) + (<usize>len << 2), v);
    store<i32>(I_LEN, len + 1);
}

// ---- PixMap (graphics/PixMap.ts): the frame to the canvas's ImageData

// PixMap.prepareCanvas: every pixel of data (0xRRGGBB) to paint (ImageData's bytes R, G, B, 255)
export function convert(data: usize, paint: usize, len: i32): void {
    const end: usize = data + (<usize>len << 2);
    while (data < end) {
        const p: i32 = load<i32>(data);
        store<i32>(paint, ((p & 0xff0000) >> 16) | (p & 0xff00) | ((p & 0xff) << 16) | 0xff000000);
        data += 4;
        paint += 4;
    }
}

let rectLeft: i32 = 0;
let rectTop: i32 = 0;
let rectRight: i32 = 0;
let rectBottom: i32 = 0;

// PixMap.drawChanges's loop: the pixels of data that differ from shown go to shown and, converted, to paint. Returns
// whether any did; their bounding rect is then in changedLeft() ... changedBottom().
export function changes(data: usize, shown: usize, paint: usize, w: i32, h: i32): bool {
    let top: i32 = -1;
    let bottom: i32 = -1;
    let left: i32 = w;
    let right: i32 = -1;
    const rowBytes: usize = <usize>w << 2;

    for (let row: i32 = 0; row < h; row++) {
        const start: usize = <usize>row * rowBytes;
        const end: usize = start + rowBytes;
        let i: usize = start;

        // (8 bytes at a time while they match)
        while (i + 8 <= end && load<u64>(data + i) == load<u64>(shown + i)) {
            i += 8;
        }
        while (i < end && load<i32>(data + i) == load<i32>(shown + i)) {
            i += 4;
        }

        if (i == end) {
            continue;
        }

        if (top == -1) {
            top = row;
        }
        bottom = row;

        const first: i32 = <i32>((i - start) >> 2);
        if (first < left) {
            left = first;
        }

        let last: usize = i;
        for (; i < end; i += 4) {
            const pixel: i32 = load<i32>(data + i);

            if (pixel != load<i32>(shown + i)) {
                store<i32>(shown + i, pixel);
                store<i32>(paint + i, ((pixel & 0xff0000) >> 16) | (pixel & 0xff00) | ((pixel & 0xff) << 16) | 0xff000000);
                last = i;
            }
        }

        const lastX: i32 = <i32>((last - start) >> 2);
        if (lastX > right) {
            right = lastX;
        }
    }

    rectLeft = left;
    rectTop = top;
    rectRight = right;
    rectBottom = bottom;
    return top != -1;
}

export function changedLeft(): i32 {
    return rectLeft;
}

export function changedTop(): i32 {
    return rectTop;
}

export function changedRight(): i32 {
    return rectRight;
}

export function changedBottom(): i32 {
    return rectBottom;
}

// ---- Pix3D.ts's triangle functions (gen.mjs, from the patched source)
