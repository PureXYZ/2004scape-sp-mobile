#!/usr/bin/env node
// Client patch 0037: the rasterizer's WebAssembly module (web/client/raster) draws the pixels the JavaScript does.
//
// The module is made from Pix3D.ts's six triangle functions; this test takes the same six as JavaScript (gen.mjs's
// rasterTwin: their text, types removed) and draws the same triangles with both, in every mode they have (low memory,
// low detail, hclip, blends, opaque and cut-out textures, a partial frame's row limits), comparing every pixel:
// triangles like the game's (on screen, partly off it), and ones it never sends (far outside, degenerate, overflowing,
// hclip not set for a span outside its row), where the JavaScript drops writes outside the frame and reads 0 there.
// PixMap's two loops (changes, convert) are compared with the JavaScript they replace.
//
//   node web/client/test/raster.test.mjs [--tree <patched source tree>] [--triangles 60000] [--seed 1]
// Without --tree it applies the patches to a copy of the upstream client, as the build does (about a second).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { DEFAULT_WEBCLIENT_DIR, TMP_DIR, applyPatches, copyUpstreamTree, listPatches } from '../lib/tree.mjs';
import { buildRaster, rasterTwin } from '../raster/gen.mjs';

const argv = process.argv.slice(2);
const opt = (name, def) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : def;
};
const TRIANGLES = Number(opt('--triangles', 60000));
const SEED = Number(opt('--seed', 1));

let tree = opt('--tree', null);
if (!tree) {
    tree = path.join(TMP_DIR, 'raster-test');
    copyUpstreamTree(DEFAULT_WEBCLIENT_DIR, tree);
    applyPatches(tree, listPatches());
}

let failed = 0;
let passed = 0;
function check(name, ok, detail = '') {
    if (ok) passed++;
    else failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
}

// ---------------------------------------------------------------------------------------------- the two rasterizers

const { wasm, pages } = await buildRaster({ tree });
const twinFile = path.join(TMP_DIR, 'raster-twin.mjs');
fs.mkdirSync(TMP_DIR, { recursive: true });
fs.writeFileSync(twinFile, await rasterTwin({ tree }));
const { make } = await import(`${pathToFileURL(twinFile).href}?${Date.now()}`);
const { R, Pix2D } = make();

// (the module's import: Pix3D.rasterTexels, here the test's own textures)
let texelsOf = () => 0;
const { instance } = await WebAssembly.instantiate(wasm, { env: { abort: () => { throw new Error('abort'); }, texels: id => texelsOf(id) } });
const X = instance.exports;
const memory = X.memory;
const buffer = memory.buffer;
const at = name => Number(X[name].value);
check('the module: a fixed memory that holds its layout', buffer.byteLength === pages * 65536 && at('END') <= buffer.byteLength && at('BASE') >= Number(X.__heap_base?.value ?? 0), `${wasm.length} bytes, ${pages} pages, END ${at('END')}, heap base ${X.__heap_base?.value}`);

const PAD = at('PAD');
const FRAME_PIXELS = at('FRAME_PIXELS');
const frameAt = slot => at('FRAMES') + slot * (FRAME_PIXELS + 2 * PAD) * 4 + PAD * 4;
const ints = (ptr, n) => new Int32Array(buffer, ptr, n);

// the same tables in both (Pix3D's own values for divTable; any colours)
let seed = SEED >>> 0 || 1;
const rnd = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    seed >>>= 0;
    return seed;
};
const range = (lo, hi) => lo + (rnd() % (hi - lo + 1));
const wDiv = ints(at('DIV'), 512);
for (let i = 1; i < 512; i++) R.divTable[i] = wDiv[i] = (32768 / i) | 0;
const wColour = ints(at('COLOUR'), 65536);
for (let i = 0; i < 65536; i++) R.colourTable[i] = wColour[i] = rnd() & 0xffffff;
// three textures: opaque, with holes (0 texels), and a low-memory sized one in the same slot layout
const TEX = at('TEX');
const textures = [];
for (let t = 0; t < 3; t++) {
    const view = ints(TEX + t * 65536 * 4, 65536);
    for (let i = 0; i < 65536; i++) view[i] = t === 1 && rnd() % 5 === 0 ? 0 : rnd() & 0xf8f8ff;
    textures.push({ view, js: Int32Array.from(view) });
}
const wScan = ints(at('SCAN'), at('ROWS'));
const wRowMin = ints(at('ROWMIN'), at('ROWS'));
const wRowEnd = ints(at('ROWEND'), at('ROWS'));

function setup(width, height, { lowMem, lowDetail, rows }) {
    const js = new Int32Array(width * height);
    const ws = ints(frameAt(0), width * height);
    ws.fill(0);
    ints(frameAt(0) - PAD * 4, PAD).fill(0);
    ints(frameAt(0) + width * height * 4, PAD).fill(0);
    Pix2D.pixels = js;
    Pix2D.width = width;
    Pix2D.clipMaxY = height;
    Pix2D.sizeX = width - 1;
    R.scanline = new Int32Array(height);
    for (let y = 0; y < height; y++) R.scanline[y] = wScan[y] = y * width;
    R.originX = width >> 1;
    R.originY = height >> 1;
    R.lowMem = lowMem;
    R.lowDetail = lowDetail;
    if (rows) {
        R.incrRowMin = new Int32Array(height);
        R.incrRowEnd = new Int32Array(height);
        R.incrInvWidth = 1 / width;
        for (let y = 0; y < height; y++) {
            const a = range(0, width);
            const b = rnd() % 4 === 0 ? 0 : range(a, width);
            R.incrRowMin[y] = wRowMin[y] = a;
            R.incrRowEnd[y] = wRowEnd[y] = b;
        }
    } else {
        R.incrRowMin = null;
    }
    X.setState(frameAt(0), width * height, width, height, height, width - 1, width >> 1, height >> 1, (lowMem ? 1 : 0) | (lowDetail ? 2 : 0) | (rows ? 4 : 0));
    return { js, ws };
}

// a triangle's vertices: `kind` 0 as the game sends them (hclip set when one is outside the frame's columns),
// 1 far outside, tiny or flat, 2 anything, with hclip as it comes
function vertices(kind, width, height) {
    const span = kind === 0 ? 60 : kind === 1 ? 4 : 400;
    const cx = kind === 2 && rnd() % 8 === 0 ? range(-40000, 40000) : range(-span, width + span);
    const cy = kind === 2 && rnd() % 8 === 0 ? range(-3000, 3000) : range(-span, height + span);
    const size = kind === 1 ? range(0, 3) : rnd() % 4 === 0 ? range(1, 12) : range(1, 160);
    const v = () => [cx + range(-size, size), cy + range(-size, size)];
    const [xA, yA] = v();
    const [xB, yB] = v();
    const [xC, yC] = v();
    const outside = xA < 0 || xB < 0 || xC < 0 || xA > width - 1 || xB > width - 1 || xC > width - 1;
    const hclip = kind === 2 ? rnd() % 2 === 0 : outside;
    return { xA, xB, xC, yA, yB, yC, hclip };
}

function run(label, width, height, mode) {
    const { js, ws } = setup(width, height, mode);
    let drawn = 0;
    let firstBad = null;
    const compare = i => {
        for (let k = 0; k < js.length; k++) {
            if (js[k] !== ws[k]) {
                firstBad = `triangle ${i}: pixel ${k % width},${(k / width) | 0} js ${js[k].toString(16)} wasm ${ws[k].toString(16)}`;
                return false;
            }
        }
        return true;
    };
    let lastTriangle = '';
    for (let i = 0; i < TRIANGLES && firstBad === null; i++) {
        const kind = i % 10 < 6 ? 0 : i % 10 < 8 ? 1 : 2;
        const { xA, xB, xC, yA, yB, yC, hclip } = vertices(kind, width, height);
        const trans = rnd() % 5 === 0 ? range(1, 255) : 0;
        const type = rnd() % 3;
        R.hclip = hclip;
        R.trans = trans;
        if (type === 0) {
            const max = kind === 2 ? 0xffffff : 0xffff;
            const cA = rnd() & max, cB = rnd() & max, cC = rnd() & max;
            lastTriangle = `gouraud ${[xA, xB, xC, yA, yB, yC, cA, cB, cC]} hclip ${hclip} trans ${trans}`;
            R.gouraudTriangle(xA, xB, xC, yA, yB, yC, cA, cB, cC);
            X.drawGouraud(xA, xB, xC, yA, yB, yC, cA, cB, cC, (hclip ? 1 : 0) | (trans << 2));
        } else if (type === 1) {
            const colour = rnd() & 0xffffff;
            lastTriangle = `flat ${[xA, xB, xC, yA, yB, yC, colour]} hclip ${hclip} trans ${trans}`;
            R.flatTriangle(xA, xB, xC, yA, yB, yC, colour);
            X.drawFlat(xA, xB, xC, yA, yB, yC, colour, (hclip ? 1 : 0) | (trans << 2));
        } else {
            const t = rnd() % 3;
            const opaque = t !== 1;
            const shade = () => (kind === 2 ? range(-300, 400) : range(0, 127));
            const sA = shade(), sB = shade(), sC = shade();
            const far = kind === 2 ? 20000 : 3000;
            const p = () => range(-far, far);
            const o = [p(), p(), range(50, far)];
            const b = [o[0] + range(-600, 600), o[1] + range(-600, 600), o[2] + range(-600, 600)];
            const c = [o[0] + range(-600, 600), o[1] + range(-600, 600), o[2] + range(-600, 600)];
            lastTriangle = `texture ${[xA, xB, xC, yA, yB, yC, sA, sB, sC, ...o, b[0], c[0], b[1], c[1], b[2], c[2]]} tex ${t} hclip ${hclip} trans ${trans}`;
            R.opaque = opaque;
            R.textureTriangle(xA, xB, xC, yA, yB, yC, sA, sB, sC, o[0], o[1], o[2], b[0], c[0], b[1], c[1], b[2], c[2], textures[t].js);
            X.drawTexture(xA, xB, xC, yA, yB, yC, sA, sB, sC, o[0], o[1], o[2], b[0], c[0], b[1], c[1], b[2], c[2], textures[t].view.byteOffset, (hclip ? 1 : 0) | (opaque ? 2 : 0) | (trans << 2));
        }
        drawn++;
        // (every triangle for the first few hundred, so a difference names its triangle; then in batches)
        if (i < 400 || i % 64 === 63) {
            if (!compare(i)) firstBad += ` after ${lastTriangle}`;
        }
    }
    if (firstBad === null) compare(TRIANGLES);
    let lit = 0;
    for (let k = 0; k < js.length; k++) if (js[k] !== 0) lit++;
    check(`${label}: ${drawn} triangles, the same pixels`, firstBad === null, firstBad ?? `${Math.round((100 * lit) / js.length)} % of the frame written`);
}

for (const [width, height] of [[802, 360], [512, 334], [61, 47]]) {
    for (const lowMem of [false, true]) {
        for (const lowDetail of [true, false]) {
            for (const rows of [false, true]) {
                run(`${width}x${height}${lowMem ? ' lowMem' : ''}${lowDetail ? ' lowDetail' : ''}${rows ? ' partial rows' : ''}`, width, height, { lowMem, lowDetail, rows });
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------- models

// The client's own text in two worlds that are given the same models to draw, in every mode of the incremental
// render: Model.ts's worldRender2 and what it calls (gen.mjs's modelTwin) over Pix3D.ts's triangle entry points whole,
// its recording and its replay (pix3dTwin). `js` has no module: all JavaScript, plain arrays. `ws` is the client with
// the module: Model.rasterDraw hands a model to drawModel, Pix3D hands a triangle or a replay to it, and whatever the
// module does not take the JavaScript draws, into the module's frame, over the shared arrays.
// After each model: the same pixels, pick, Pix3D.hclip and trans, static arrays, and recorded triangles with their
// item's box and flags. Now and then what was recorded is drawn again over a random region (incrReplay), into a
// scratch frame: the same pixels there.
{
    const { modelTwin: modelTwinSource, pix3dTwin } = await import('../raster/gen.mjs');
    const modelFile = path.join(TMP_DIR, 'model-twin.mjs');
    const pix3dFile = path.join(TMP_DIR, 'pix3d-twin.mjs');
    fs.writeFileSync(modelFile, await modelTwinSource({ tree }));
    fs.writeFileSync(pix3dFile, await pix3dTwin({ tree }));
    const { makeModel } = await import(`${pathToFileURL(modelFile).href}?${Date.now()}`);
    const { makePix3D } = await import(`${pathToFileURL(pix3dFile).href}?${Date.now()}`);
    const MODEL_MAX = at('MODEL_MAX');
    const CMD_INTS = at('CMD_INTS');
    const sinTable = new Int32Array(2048), cosTable = new Int32Array(2048);
    for (let i = 0; i < 2048; i++) {
        sinTable[i] = (Math.sin(i * 0.0030679615757712823) * 65536.0) | 0;
        cosTable[i] = (Math.cos(i * 0.0030679615757712823) * 65536.0) | 0;
    }
    const wDiv2 = ints(at('DIV2'), 2048);
    const jsDiv2 = new Int32Array(2048);
    for (let i = 1; i < 2048; i++) jsDiv2[i] = wDiv2[i] = (65536 / i) | 0;
    const opaque = [true, false, true];

    // graphics/Raster.ts's questions, for the module's world
    const wsRaster = {
        isFrame: a => a.byteOffset >= at('FRAMES') && a.buffer === buffer,
        isTable: (a, table) => a.byteOffset === at(table) && a.buffer === buffer,
        isCmd: a => (a.byteOffset === at('CMD') || a.byteOffset === at('CMD') + CMD_INTS * 4) && a.length === CMD_INTS && a.buffer === buffer
    };
    const jsRaster = { isFrame: () => false, isTable: () => false, isCmd: () => false };

    function world(module) {
        const P2 = { pixels: new Int32Array(0), width: 0, height: 0, clipMaxY: 0, sizeX: 0, maxX: 0, maxY: 0 };
        const P3 = makePix3D({
            Pix2D: P2,
            Raster: module ? wsRaster : jsRaster,
            statics: {
                lowMem: false, lowDetail: true, originX: 0, originY: 0, opaque: false, hclip: false, trans: 0, scanline: new Int32Array(0),
                divTable: module ? wDiv : R.divTable, divTable2: module ? wDiv2 : jsDiv2, colourTable: module ? wColour : R.colourTable, sinTable, cosTable,
                textureArgs: new Int32Array(6), texTrans: opaque.map(o => !o),
                getTexels: id => (id >= 0 && id < 3 ? (module ? textures[id].view : textures[id].js) : null),
                incrMode: 0, incrGen: 0, incrCmd: module ? ints(at('CMD'), CMD_INTS) : new Int32Array(1 << 16), incrCmdLen: 0,
                incrX0: 0, incrX1: -1, incrY0: 0, incrY1: -1, incrFlags: 0, incrDraw: new Int32Array(0), incrWords: 0, INCR_TILE_SHIFT: 4, incrDrawnArea: 0,
                incrRowMin: null, incrRowEnd: new Int32Array(0), incrInvWidth: 0, ibX0: 0, ibX1: 0, ibY0: 0, ibY1: 0,
                raster: module ? X : null, rasterScan: module ? ints(at('SCAN'), at('ROWS')) : null, rasterPool: module, rasterHooked: module,
                rasterIncr: module ? ints(at('INCR'), 8) : null,
                rOk: false, rPixels: null, rScanline: null, rRowMin: null, rWidth: -1, rHeight: -1, rClipMaxY: -1, rSizeX: -1, rOriginX: -1, rOriginY: -1, rLowMem: false, rLowDetail: false
            }
        });
        const shared = module;
        const M = makeModel({
            Pix3D: P3,
            Pix2D: P2,
            IncrRender: { deferModel: () => false },
            statics: {
                vertexScreenX: shared ? ints(at('VERTEX'), 4096) : new Int32Array(4096),
                vertexScreenY: shared ? ints(at('VERTEX') + MODEL_MAX * 4, 4096) : new Int32Array(4096),
                vertexScreenZ: shared ? ints(at('VERTEX') + MODEL_MAX * 8, 4096) : new Int32Array(4096),
                vertexViewSpaceX: shared ? ints(at('VERTEX') + MODEL_MAX * 12, 4096) : new Int32Array(4096),
                vertexViewSpaceY: shared ? ints(at('VERTEX') + MODEL_MAX * 16, 4096) : new Int32Array(4096),
                vertexViewSpaceZ: shared ? ints(at('VERTEX') + MODEL_MAX * 20, 4096) : new Int32Array(4096),
                clippedX: shared ? ints(at('CLIPPED'), 10) : new Int32Array(10),
                clippedY: shared ? ints(at('CLIPPED') + 40, 10) : new Int32Array(10),
                clippedColour: shared ? ints(at('CLIPPED') + 80, 10) : new Int32Array(10),
                rasterStage: shared ? Array.from({ length: at('MODEL_ARRAYS') }, (_, i) => ints(at('MODEL') + i * MODEL_MAX * 4, MODEL_MAX)) : null,
                faceClippedX: shared ? new Uint8Array(buffer, at('FACE_CLIPX'), 4096) : new Array(4096).fill(false),
                faceNearClipped: shared ? new Uint8Array(buffer, at('FACE_NEAR'), 4096) : new Array(4096).fill(false),
                tmpDepthFaceCount: new Int32Array(1500),
                tmpDepthFaces: Array.from({ length: 1500 }, () => new Int32Array(512)),
                tmpPriorityFaceCount: new Int32Array(12),
                tmpPriorityFaces: Array.from({ length: 12 }, (_, i) => (shared ? ints(at('PRI_FACES') + i * 8000, 2000) : new Int32Array(2000))),
                tmpPriority10FaceDepth: shared ? ints(at('PRI10'), 2000) : new Int32Array(2000),
                tmpPriority11FaceDepth: shared ? ints(at('PRI11'), 2000) : new Int32Array(2000),
                tmpPriorityDepthSum: new Int32Array(12),
                mouseCheck: false, mouseX: 0, mouseY: 0, pickedCount: 0, pickedEntityTypecode: new Int32Array(1000)
            }
        });
        return { P2, P3, M };
    }
    const J = world(false);
    const W = world(true);
    texelsOf = id => W.P3.rasterTexels(id);

    const MODELS = Number(opt('--models', 40000));
    let shownError = false;
    const pick = (...a) => a[rnd() % a.length];
    function randomModel(kind) {
        const m = {};
        const points = kind === 3 ? range(900, 2500) : kind === 4 ? 4097 : range(3, 90);
        const faces = kind === 3 ? range(600, 4096) : range(1, 160);
        const size = pick(30, 60, 120, 250, 600);
        m.numPoints = points;
        m.numFaces = faces;
        m.pointX = Int32Array.from({ length: points }, () => range(-size, size));
        m.pointY = Int32Array.from({ length: points }, () => range(-size * 2, 20));
        m.pointZ = Int32Array.from({ length: points }, () => range(-size, size));
        // kind 2: indices that read what an earlier model left. (Never one outside the vertex arrays: a coordinate
        // that is `undefined` sends the JavaScript's triangle loops round for ever, in the client too.)
        const index = () => (kind === 2 && rnd() % 40 === 0 ? Math.min(4095, pick(points + range(0, 50), 4095, 0)) : rnd() % Math.min(points, 4096));
        m.faceVertexA = Int32Array.from({ length: faces }, index);
        m.faceVertexB = Int32Array.from({ length: faces }, index);
        m.faceVertexC = Int32Array.from({ length: faces }, index);
        const colour = () => (kind === 2 && rnd() % 50 === 0 ? pick(-1, 70000, 1 << 20) : rnd() & 0xffff);
        m.faceColourA = Int32Array.from({ length: faces }, colour);
        m.faceColourB = Int32Array.from({ length: faces }, colour);
        m.faceColourC = Int32Array.from({ length: faces }, colour);
        m.numT = rnd() % 3 === 0 ? range(1, 4) : 0;
        if (m.numT > 0 || (kind === 2 && rnd() % 6 === 0)) {
            const n = Math.max(1, m.numT);
            m.faceTextureP = Int32Array.from({ length: n }, index);
            m.faceTextureM = Int32Array.from({ length: n }, index);
            m.faceTextureN = Int32Array.from({ length: n }, index);
            m.faceColour = Int32Array.from({ length: faces }, () => (kind === 2 && rnd() % 60 === 0 ? pick(3, 49, 50, -1) : rnd() % 3));
        }
        if (rnd() % 2 === 0 || m.numT > 0) {
            const textured = m.numT > 0;
            m.faceRenderType = Int32Array.from({ length: faces }, () => {
                const r = rnd() % 20;
                if (r === 0) return -1;
                if (textured && r < 8) return pick(2, 3) | ((kind === 2 && rnd() % 30 === 0 ? range(0, 9) : rnd() % m.numT) << 2);
                return r < 12 ? 0 : r < 16 ? 1 : kind === 2 && r === 19 ? pick(2, 3, 6, 7) : 0;
            });
        }
        if (rnd() % 2 === 0) m.facePriority = Int32Array.from({ length: faces }, () => (kind === 2 && rnd() % 80 === 0 ? pick(12, -1, 255) : pick(0, 0, 1, 2, 3, 4, 5, 6, 8, 10, 10, 11, rnd() % 12)));
        if (rnd() % 3 === 0) m.faceAlpha = Int32Array.from({ length: faces }, () => (kind === 2 && rnd() % 80 === 0 ? pick(-1, 70000) : rnd() % 4 === 0 ? range(1, 255) : 0));
        return m;
    }

    function modelRun(label, width, height, mode) {
        // the two frames, a scratch frame each for the replays, and the same statics in both worlds
        const n = width * height;
        const frames = { js: new Int32Array(n), ws: ints(frameAt(0), n), jsScratch: new Int32Array(n), wsScratch: ints(frameAt(3), n) };
        frames.ws.fill(0);
        const rows = (height + 15) >> 4, cols = (width + 15) >> 4, words = (cols + 31) >> 5;
        const scan = new Int32Array(height);
        for (let y = 0; y < height; y++) scan[y] = y * width;
        for (const [w, pixels] of [[J, frames.js], [W, frames.ws]]) {
            Object.assign(w.P2, { pixels, width, height, clipMaxY: height, sizeX: width - 1, maxX: width >> 1, maxY: height >> 1 });
            Object.assign(w.P3, {
                scanline: scan, originX: width >> 1, originY: height >> 1, lowMem: mode.lowMem, lowDetail: mode.lowDetail, hclip: false, trans: 0,
                incrMode: 0, incrCmdLen: 0, incrRowMin: null, incrWords: words,
                incrDraw: w === W ? ints(at('REGION'), rows * words) : new Int32Array(rows * words),
                incrRowEnd: w === W ? ints(at('ROWEND'), height) : new Int32Array(height)
            });
            w.rowMin = w === W ? ints(at('ROWMIN'), height) : new Int32Array(height);
            w.M.pickedCount = 0;
        }
        let bad = null;
        let drawn = 0, taken = 0, offered = 0, replays = 0, replayed = 0;
        let lastResult = 'not offered';
        const counted = { ...X, drawModel: (...a) => { offered++; const r = X.drawModel(...a); lastResult = `drawModel(${a.slice(0, 4)}, ..., mode ${a[19]}) = ${r}`; if (r !== 0) taken++; return r; }, replay: (...a) => { replayed++; return X.replay(...a); } };
        W.P3.raster = counted;
        const same = (a, b, len = a.length) => { for (let k = 0; k < len; k++) if (a[k] !== b[k]) return k; return -1; };
        const state = w => [w.P3.hclip ? 1 : 0, w.P3.trans, w.P3.incrCmdLen, w.P3.incrX0 > w.P3.incrX1 ? 'none' : [w.P3.incrX0, w.P3.incrX1, w.P3.incrY0, w.P3.incrY1].join(), w.P3.incrFlags, w.M.pickedCount].join(' ');
        for (let i = 0; i < MODELS && bad === null; i++) {
            const kind = i % 50 === 49 ? 3 : i % 400 === 7 ? 4 : i % 10 < 7 ? 0 : i % 10 < 9 ? 1 : 2;
            const data = randomModel(kind);
            const a = Object.assign(new J.M(), data);
            a.calcBoundingCylinder();
            if (kind === 2 && rnd() % 4 === 0) {
                // wrong bounds (an animated model outgrows them): depths outside the buckets, vertices behind the near plane unannounced
                a.maxDepth = pick(0, 3, a.maxDepth >> 1, a.maxDepth + 400, 1499, 1500, 1501, 4000);
                a.minDepth = pick(a.minDepth, 0, -50, a.minDepth >> 1, 1400);
                a.radius = pick(a.radius, 1, a.radius >> 2);
            }
            const b = Object.assign(new W.M(), data, { radius: a.radius, minY: a.minY, maxY: a.maxY, maxDepth: a.maxDepth, minDepth: a.minDepth });
            a.useAABBMouseCheck = b.useAABBMouseCheck = rnd() % 9 === 0;
            // the camera's angles and where the model is from it: mostly in view, some at or behind the near plane
            const pitch = range(128, 383), eyeYaw = rnd() & 2047, yaw = rnd() % 3 === 0 ? 0 : rnd() & 2047;
            const args = [yaw, sinTable[pitch], cosTable[pitch], sinTable[eyeYaw], cosTable[eyeYaw]];
            const dist = kind === 1 ? range(-200, 300) : range(150, 2800);
            const side = range(-dist, dist) >> 2;
            // (a point `dist` ahead and `side` to the right of the camera, turned into the world's axes)
            const relX = (side * cosTable[eyeYaw] + dist * sinTable[eyeYaw]) >> 16;
            const relZ = (dist * cosTable[eyeYaw] - side * sinTable[eyeYaw]) >> 16;
            const relY = range(-60, 260) + (kind === 2 && rnd() % 20 === 0 ? 100000 : 0);
            const typecode = rnd() % 4 === 0 ? 0 : range(1, 1 << 29);
            // the incremental render's mode: mostly a plain frame; 3 records and draws, 1 records
            const incrMode = pick(0, 0, 0, 3, 3, 1);
            const before = J.P3.incrCmdLen;
            for (const w of [J, W]) {
                w.M.mouseCheck = (i & 1) === 0;
                Object.assign(w.P3, { incrMode, incrX0: 0, incrX1: -1, incrY0: 0, incrY1: -1, incrFlags: 0 });
                if (w.M.pickedCount > 900) w.M.pickedCount = 0;
            }
            J.M.mouseX = W.M.mouseX = range(0, width);
            J.M.mouseY = W.M.mouseY = range(0, height);
            let threwA = false, threwB = false;
            lastResult = 'not offered';
            if (process.env.RASTER_TRACE) fs.writeFileSync(path.join(TMP_DIR, 'raster-trace.txt'), `${label} model ${i} kind ${kind} points ${data.numPoints} faces ${data.numFaces} maxDepth ${a.maxDepth} minDepth ${a.minDepth}\n`);
            if (Number(process.env.RASTER_DEBUG ?? -1) === i && label === (process.env.RASTER_DEBUG_RUN ?? 'models 802x360')) {
                // (development: what each world does with this one model)
                for (const [name, w] of [['js', J], ['module', W]]) {
                    for (const fn of ['gouraudTriangle', 'flatTriangle', 'textureTriangle', 'incrTriangle']) {
                        const original = w.P3[fn];
                        w.P3[fn] = function (...x) { console.log(`  ${name}: ${fn}(${x.join(',')}) hclip ${this.hclip} trans ${this.trans} len ${this.incrCmdLen}`); return original.apply(this, x); };
                    }
                    for (const fn of ['render2', 'render3', 'render3ZClip']) {
                        const original = w.M.prototype[fn];
                        w.M.prototype[fn] = function (...x) { try { return original.apply(this, x); } catch (e) { console.log(`  ${name}: ${fn}(${x.join(',')}) threw ${e.message}`); throw e; } };
                    }
                    console.log(`  ${name}: vertexScreenZ[0..5] ${Array.from(w.M.vertexScreenZ.subarray(0, 6))} tmpDepthFaceCount sum ${w.M.tmpDepthFaceCount.reduce((x, y) => x + y, 0)}`);
                }
            }
            try { a.worldRender2(...args, relX, relY, relZ, typecode); } catch { threwA = true; }
            try { b.worldRender2(...args, relX, relY, relZ, typecode); } catch (e) { threwB = true; if (!threwA && !shownError) { shownError = true; console.log(e); } }
            drawn++;
            const what = `model ${i} (kind ${kind}, mode ${incrMode}: ${data.numPoints} points, ${data.numFaces} faces, numT ${data.numT}${data.faceRenderType ? ', types' : ''}${data.facePriority ? ', priorities' : ''}${data.faceAlpha ? ', alpha' : ''}; at ${relX},${relY},${relZ} yaw ${yaw} eye ${pitch},${eyeYaw})`;
            if (threwA !== threwB) bad = `${what}: threw js ${threwA}, module ${threwB}`;
            else if (state(J) !== state(W)) bad = `${what}: hclip, trans, recorded ints, item box, item flags, picks: js ${state(J)}, module ${state(W)}; ${lastResult}; js recorded ${Array.from(J.P3.incrCmd.subarray(before, J.P3.incrCmdLen)).join(' ')}; types ${data.faceRenderType ? Array.from(new Set(data.faceRenderType)).join(',') : '-'}; priorities ${data.facePriority ? Array.from(new Set(data.facePriority)).join(',') : '-'}; maxDepth ${a.maxDepth} minDepth ${a.minDepth}`;
            else if (same(J.M.pickedEntityTypecode, W.M.pickedEntityTypecode, J.M.pickedCount) >= 0) bad = `${what}: another typecode picked`;
            else {
                const k = same(J.P3.incrCmd.subarray(before), W.P3.incrCmd.subarray(before), J.P3.incrCmdLen - before);
                if (k >= 0) bad = `${what}: recorded int ${k} of ${J.P3.incrCmdLen - before}: js ${J.P3.incrCmd[before + k]}, module ${W.P3.incrCmd[before + k]}`;
            }
            if (bad === null && (i < 600 || i % 16 === 15 || i === MODELS - 1)) {
                let k = same(frames.js, frames.ws);
                if (k >= 0) bad = `${what}: pixel ${k % width},${(k / width) | 0} js ${frames.js[k].toString(16)} module ${frames.ws[k].toString(16)} (or a model since ${i - (i % 16)})`;
                for (const name of ['vertexScreenX', 'vertexScreenY', 'vertexScreenZ', 'vertexViewSpaceX', 'vertexViewSpaceY', 'vertexViewSpaceZ', 'clippedX', 'clippedY', 'clippedColour', 'tmpPriority10FaceDepth', 'tmpPriority11FaceDepth', ...Array.from({ length: 12 }, (_, p) => `tmpPriorityFaces.${p}`)]) {
                    const [field, row] = name.split('.');
                    const ja = row === undefined ? J.M[field] : J.M[field][row], wa = row === undefined ? W.M[field] : W.M[field][row];
                    k = bad === null ? same(ja, wa) : -1;
                    if (k >= 0) bad = `${what}: ${name}[${k}] js ${ja[k]} module ${wa[k]}`;
                }
            }
            // now and then: what was recorded, drawn again where a random region says (a partial frame's replay), with
            // and without the rows' limits; then the frames are cleared and the recording starts again
            if (bad === null && i % 97 === 96) {
                const len = J.P3.incrCmdLen;
                const density = pick(1, 3, 10, 40);
                for (let k = 0; k < rows * words; k++) J.P3.incrDraw[k] = W.P3.incrDraw[k] = rnd() % density === 0 ? rnd() | 0 : 0;
                const limits = rnd() % 2 === 0;
                for (const w of [J, W]) {
                    if (limits) {
                        for (let y = 0; y < height; y++) {
                            w.rowMin[y] = w === J ? range(0, width) : J.rowMin[y];
                            w.P3.incrRowEnd[y] = w === J ? (rnd() % 4 === 0 ? 0 : range(w.rowMin[y], width)) : J.P3.incrRowEnd[y];
                        }
                    }
                    Object.assign(w.P3, { incrMode: 0, incrRowMin: limits ? w.rowMin : null, incrInvWidth: 1 / width });
                    w.P2.pixels = w === J ? frames.jsScratch : frames.wsScratch;
                    w.P2.pixels.fill(0);
                    // (as IncrRender.partial: item by item; here the whole recording in a few pieces)
                    const cuts = [0, len];
                    w.P3.incrReplay(cuts[0], cuts[1]);
                    w.P3.incrRowMin = null;
                    w.P2.pixels = w === J ? frames.js : frames.ws;
                }
                replays++;
                const k = same(frames.jsScratch, frames.wsScratch);
                if (k >= 0) bad = `replay after model ${i} (${len} recorded ints, 1 tile in ${density}${limits ? ', row limits' : ''}): pixel ${k % width},${(k / width) | 0} js ${frames.jsScratch[k].toString(16)} module ${frames.wsScratch[k].toString(16)}`;
                else if (state(J) !== state(W)) bad = `replay after model ${i}: state js ${state(J)}, module ${state(W)}`;
                frames.js.fill(0);
                frames.ws.fill(0);
                J.P3.incrCmdLen = W.P3.incrCmdLen = 0;
            }
        }
        W.P3.raster = X;
        check(`${label}: ${drawn} models, the same pixels, picks, state and recorded triangles; ${replays} replays`, bad === null, bad ?? `the module drew ${taken} of the ${offered} models it was offered and ${replayed} of the replays`);
        return { taken, offered, replays, replayed };
    }

    let taken = 0, offered = 0, replays = 0, replayed = 0;
    for (const [width, height] of [[802, 360], [512, 334]]) {
        for (const lowMem of [false, true]) {
            const r = modelRun(`models ${width}x${height}${lowMem ? ' lowMem' : ''}`, width, height, { lowMem, lowDetail: true });
            taken += r.taken;
            offered += r.offered;
            replays += r.replays;
            replayed += r.replayed;
        }
    }
    check('models: the module draws most of what it is offered, and every replay', offered > 0 && taken > offered * 0.7 && replayed === replays, `${taken} of ${offered} models, ${replayed} of ${replays} replays`);
}

// ---------------------------------------------------------------------------------------------- PixMap's loops

{
    const width = 317, height = 203, n = width * height;
    const data = ints(frameAt(0), n), shown = ints(frameAt(1), n), paint = new Uint32Array(buffer, frameAt(2), n);
    const jsShown = new Int32Array(n), jsPaint = new Uint32Array(n);
    const convert = p => (((p & 0xff0000) >> 16) | (p & 0xff00) | ((p & 0xff) << 16) | 0xff000000) >>> 0;
    let ok = true;
    let detail = '';
    for (let round = 0; round < 300 && ok; round++) {
        // change a few pixels, a rect, nothing, or everything
        const what = round % 6;
        if (what === 0) for (let k = 0; k < 5; k++) data[rnd() % n] = rnd() & 0xffffff;
        else if (what === 1) {
            const x0 = rnd() % width, y0 = rnd() % height, x1 = range(x0, width - 1), y1 = range(y0, height - 1);
            for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) data[y * width + x] = rnd() & 0xffffff;
        } else if (what === 2) for (let k = 0; k < n; k++) data[k] = rnd() & 0xffffff;
        else if (what === 3) data[rnd() % 2 ? 0 : n - 1] ^= 1;
        // the JavaScript loop (PixMap.drawChanges)
        let top = -1, bottom = -1, left = width, right = -1, i = 0;
        for (let row = 0; row < height; row++) {
            const start = i, end = start + width;
            while (i < end && data[i] === jsShown[i]) i++;
            if (i === end) continue;
            if (top === -1) top = row;
            bottom = row;
            if (i - start < left) left = i - start;
            let last = i;
            for (; i < end; i++) {
                const pixel = data[i];
                if (pixel !== jsShown[i]) {
                    jsShown[i] = pixel;
                    jsPaint[i] = convert(pixel);
                    last = i;
                }
            }
            if (last - start > right) right = last - start;
        }
        const changed = X.changes(data.byteOffset, shown.byteOffset, paint.byteOffset, width, height) !== 0;
        if (changed !== (top !== -1)) {
            ok = false;
            detail = `round ${round}: changed ${changed}, JavaScript ${top !== -1}`;
        } else if (changed && (X.changedLeft() !== left || X.changedTop() !== top || X.changedRight() !== right || X.changedBottom() !== bottom)) {
            ok = false;
            detail = `round ${round}: rect ${[X.changedLeft(), X.changedTop(), X.changedRight(), X.changedBottom()]}, JavaScript ${[left, top, right, bottom]}`;
        }
        for (let k = 0; k < n && ok; k++) {
            if (shown[k] !== jsShown[k] || paint[k] !== jsPaint[k]) {
                ok = false;
                detail = `round ${round}: pixel ${k}`;
            }
        }
    }
    check('PixMap: changes() finds the rect and converts the pixels the JavaScript loop does', ok, detail);

    for (let k = 0; k < n; k++) data[k] = rnd() | 0;
    X.convert(data.byteOffset, paint.byteOffset, n);
    let same = true;
    for (let k = 0; k < n && same; k++) same = paint[k] === convert(data[k]);
    check('PixMap: convert() is prepareCanvas', same);
}

console.log(`\nraster: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
