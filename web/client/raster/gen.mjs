// The rasterizer's WebAssembly module (client patch 0037), made from the patched client's own source.
//
// dash3d/Pix3D.ts's six triangle functions (gouraudTriangle, flatTriangle, textureTriangle and their span loops) are
// translated line for line to AssemblyScript and compiled, with prelude.ts in front, to raster.wasm. The translation
// is textual and narrow on purpose: it knows the few things those functions read (the list below) and fails the
// build on anything else, so a change to them in a patch either translates or is refused, never drifts.
//
//   import { buildRaster } from './raster/gen.mjs';
//   const { wasm, source } = await buildRaster({ tree });     // tree: the patched source tree (build.mjs's work dir)
//   node web/client/raster/gen.mjs --tree <dir> [--out raster.wasm] [--source raster.as.ts]
//
// rasterTwin({ tree }) gives the same six functions as plain JavaScript in a class of their own (the text Pix3D.ts
// has, types removed): web/client/test/raster.test.mjs draws the same triangles with both and compares the pixels.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(HERE, '..', '..');
const requireFromWeb = createRequire(path.join(WEB_DIR, 'package.json'));

/** In each triangle function, the line after which the translated part starts (before it: what stays JavaScript). */
export const BODY_MARKER = '// lc-raster: body';

const TRIANGLES = ['gouraudTriangle', 'flatTriangle', 'textureTriangle'];
const SPANS = ['gouraudRaster', 'flatRaster', 'textureRaster'];
// what Pix3D calls for each (with hclip, trans and opaque in a last `flags` argument)
const EXPORTS = { gouraudTriangle: 'drawGouraud', flatTriangle: 'drawFlat', textureTriangle: 'drawTexture' };

// what the functions read besides their arguments, and its name in prelude.ts
const STATE = {
    'Pix2D.pixels': 'gPixels',
    'Pix2D.width': 'gWidth',
    'Pix2D.clipMaxY': 'gClipMaxY',
    'Pix2D.sizeX': 'gSizeX',
    'this.originX': 'gOriginX',
    'this.originY': 'gOriginY',
    'this.lowMem': 'gLowMem',
    'this.lowDetail': 'gLowDetail',
    'this.hclip': 'gHclip',
    'this.opaque': 'gOpaque',
    'this.trans': 'gTrans',
    'this.textureArgs': 'gTextureArgs',
    'this.scanline': 'gScanline',
    'this.incrRowMin': 'gIncrRowMin',
    'this.incrRowEnd': 'gIncrRowEnd'
};

function fail(message) {
    throw new Error(`raster: ${message} (web/client/raster/gen.mjs translates Pix3D.ts's triangle functions; see its header)`);
}

/** The index of the bracket that closes the one at `open`. */
function closing(text, open) {
    const pairs = { '(': ')', '[': ']', '{': '}' };
    const want = pairs[text[open]];
    let depth = 0;
    for (let i = open; i < text.length; i++) {
        if (text[i] === text[open]) depth++;
        else if (text[i] === want && --depth === 0) return i;
    }
    fail(`unbalanced ${text[open]} at ${open}`);
}

/** The index of the bracket that opens the one at `close`. */
function opening(text, close) {
    const pairs = { ')': '(', ']': '[', '}': '{' };
    const want = pairs[text[close]];
    let depth = 0;
    for (let i = close; i >= 0; i--) {
        if (text[i] === text[close]) depth++;
        else if (text[i] === want && --depth === 0) return i;
    }
    fail(`unbalanced ${text[close]} at ${close}`);
}

/** One of a class's methods: its parameter list and body, as written (and `text`: all of it, modifiers included). */
function method(source, name) {
    const at = source.search(new RegExp(`^    (?:(?:private|static|override) )*${name}\\(`, 'm'));
    if (at < 0) fail(`no method ${name}()`);
    const open = source.indexOf('(', at);
    const close = closing(source, open);
    const brace = source.indexOf('{', close);
    if (!/^\)\s*:\s*(void|boolean|number)\s*\{$/.test(source.slice(close, brace + 1))) fail(`${name}() is not (...): void {`);
    const end = closing(source, brace);
    return { name, params: source.slice(open + 1, close), body: source.slice(brace + 1, end), text: source.slice(at, end + 1) };
}

/** The six functions: a triangle function's body from the marker on, with `texels` in place of textureTriangle's `texture`. */
function extract(source) {
    const out = [];
    for (const name of [...SPANS, ...TRIANGLES]) {
        const m = method(source, name);
        m.body = m.body.replace(/^\s*\/\/.*$/gm, '').replace(/\s+\/\/ .*$/gm, ''); // (comments: none of this is in them)
        if (TRIANGLES.includes(name)) {
            const full = method(source, name).body;
            const marker = full.indexOf(BODY_MARKER);
            if (marker < 0 || full.indexOf(BODY_MARKER, marker + 1) >= 0) fail(`${name}() needs exactly one "${BODY_MARKER}" line`);
            m.body = full
                .slice(full.indexOf('\n', marker))
                .replace(/^\s*\/\/.*$/gm, '')
                .replace(/\s+\/\/ .*$/gm, '');
        }
        if (name === 'textureTriangle') {
            if (!/\btexture: number\s*$/.test(m.params)) fail('textureTriangle()\'s last parameter is not texture: number');
            if (/\btexture\b/.test(m.body)) fail('textureTriangle() reads `texture` after the marker');
            m.params = m.params.replace(/\btexture: number\s*$/, 'texels: Int32Array | null\n    ');
        }
        out.push(m);
    }
    return out;
}

/** `X[...]` → `fn(...)` for every index of the array expression X. */
function indexToCall(text, array, fn) {
    let out = '';
    let from = 0;
    for (;;) {
        const at = text.indexOf(`${array}[`, from);
        if (at < 0) break;
        const open = at + array.length;
        const close = closing(text, open);
        out += `${text.slice(from, at)}${fn}(${text.slice(open + 1, close)})`;
        from = close + 1;
    }
    return out + text.slice(from);
}

/** `(a / b) | 0` → `idiv(a, b)`. Every division in these functions has that form. */
function divisions(text) {
    for (;;) {
        const m = /\) \| 0\b/.exec(text);
        if (!m) break;
        const close = m.index;
        const open = opening(text, close);
        const inner = text.slice(open + 1, close);
        let depth = 0;
        let slash = -1;
        for (let i = 0; i < inner.length; i++) {
            const c = inner[i];
            if (c === '(' || c === '[') depth++;
            else if (c === ')' || c === ']') depth--;
            else if (c === '/' && depth === 0 && inner[i - 1] === ' ' && inner[i + 1] === ' ') {
                if (slash >= 0) fail(`two divisions in (${inner}) | 0`);
                slash = i;
            }
        }
        if (slash < 0) fail(`(${inner}) | 0 is not a division`);
        text = `${text.slice(0, open)}idiv(${inner.slice(0, slash - 1)}, ${inner.slice(slash + 2)})${text.slice(close + '}) | 0'.length - 1)}`;
    }
    if (/ \/ /.test(text)) fail(`a division that is not (a / b) | 0: ${/.* \/ .*/.exec(text)[0].trim()}`);
    return text;
}

function translate(m) {
    let body = m.body;

    // the span functions' check of a partial frame's rows (patch 0029)
    body = body.replaceAll('const row: number = ((off + 0.5) * this.incrInvWidth) | 0;', 'const row: i32 = rowOf(off);');
    body = body.replaceAll('this.incrRowMin !== null', 'gIncrRows');

    body = divisions(body);
    body = indexToCall(body, 'this.colourTable', 'col');
    body = indexToCall(body, 'this.divTable', 'dv');
    // a blend reads the pixel right of the one it writes
    body = body.replaceAll('(dst[off] & ', '(rd(dst, off) & ');
    if (/dst\[off\](?! = )/.test(body)) fail(`${m.name}() reads dst[off] in a way the translation does not know`);

    for (const [from, to] of Object.entries(STATE)) body = body.replaceAll(from, to);
    body = body.replace(/\bthis\.(gouraudRaster|flatRaster|textureRaster)\(/g, '$1(');
    body = body.replace(/^\s*[A-Za-z]\w* \|= 0;\n/gm, ''); // (an int32 already)
    body = body.replaceAll('if (!texels) {', 'if (changetype<usize>(texels) == 0) {');
    body = body.replaceAll('!==', '!=').replaceAll('===', '==');

    const types = text => text.replaceAll('Int32Array | null', 'I32P').replaceAll('Int32Array', 'I32P').replace(/: number\b/g, ': i32').replace(/: boolean\b/g, ': bool');
    body = types(body);
    const params = types(m.params);

    const left = /\bthis\.|\bPix[23]D\.|\bMath\.|\bnumber\b|\bundefined\b|\bnull\b|incrInvWidth|\| 0\b/.exec(body);
    if (left) fail(`${m.name}(): "${left[0]}" is left after translating: ${body.slice(Math.max(0, left.index - 60), left.index + 40).replace(/\s+/g, ' ')}`);

    if (TRIANGLES.includes(m.name)) {
        // the function itself reads hclip, trans and opaque where the module keeps them (model.ts sets them as
        // Model.render3 does); the export is what Pix3D calls, with them in `flags`
        const names = params.split(',').map(p => p.trim().split(':')[0]).filter(Boolean);
        const list = params.trimEnd().replace(/,$/, '');
        return (
            `function ${m.name}(${params}): void {${body}}\n\n` +
            `export function ${EXPORTS[m.name]}(${list},\n    flags: i32\n): void {\n    gHclip = (flags & 1) != 0;\n    gOpaque = (flags & 2) != 0;\n    gTrans = flags >> 2;\n    ${m.name}(${names.join(', ')});\n}\n`
        );
    }
    return `function ${m.name}(${params}): void {${body}}\n`;
}

function pix3dSource(tree) {
    return fs.readFileSync(path.join(tree, 'src', 'dash3d', 'Pix3D.ts'), 'utf8');
}

/** The AssemblyScript source of the module. */
export function rasterSource({ tree }) {
    const prelude = fs.readFileSync(path.join(HERE, 'prelude.ts'), 'utf8');
    const model = fs.readFileSync(path.join(HERE, 'model.ts'), 'utf8');
    return `${prelude}\n${extract(pix3dSource(tree)).map(translate).join('\n')}\n${model}`;
}

/**
 * Compiles it. Returns { wasm: Uint8Array, source, pages, cached }. The optimizer takes about 15 s, so the result is
 * kept in build/tmp/client/raster-cache under the hash of everything it is made from (the source, the compiler's
 * version, the options): a build compiles again only when the triangle functions or prelude.ts changed.
 */
export async function buildRaster({ tree, cache = true }) {
    const source = rasterSource({ tree });
    const version = JSON.parse(fs.readFileSync(path.join(WEB_DIR, 'node_modules', 'assemblyscript', 'package.json'), 'utf8')).version;
    const options = ['-O3', '--converge', '--noAssert', '--runtime', 'stub', '--initialMemory', String(PAGES), '--maximumMemory', String(PAGES)];
    const key = crypto.createHash('sha256').update(JSON.stringify([version, options, source])).digest('hex').slice(0, 24);
    const cached = path.join(WEB_DIR, '..', 'build', 'tmp', 'client', 'raster-cache', `${key}.wasm`);
    if (cache && fs.existsSync(cached)) {
        return { wasm: new Uint8Array(fs.readFileSync(cached)), source, pages: PAGES, cached: true };
    }

    // (the package's exports are for `import` only, so require.resolve cannot find asc)
    const asc = (await import(pathToFileURL(path.join(WEB_DIR, 'node_modules', 'assemblyscript', 'dist', 'asc.js')).href)).default;
    let wasm = null;
    const messages = [];
    const sink = { write: chunk => (messages.push(String(chunk)), true) };
    // one fixed memory (the options): prelude.ts's END is within it, and it never grows (the page keeps views of it)
    const { error } = await asc.main(['raster.ts', '--outFile', 'raster.wasm', ...options], {
        stdout: sink,
        stderr: sink,
        readFile: name => (name === 'raster.ts' ? source : null),
        writeFile: (name, contents) => {
            if (name === 'raster.wasm') wasm = contents;
        },
        listFiles: () => []
    });
    if (error || !wasm) fail(`AssemblyScript: ${error?.message ?? 'no output'}\n${messages.join('')}`);
    if (cache) {
        fs.mkdirSync(path.dirname(cached), { recursive: true });
        fs.writeFileSync(cached, wasm);
    }
    return { wasm: new Uint8Array(wasm), source, pages: PAGES, cached: false };
}

/** The memory, in 64 KB pages: prelude.ts's END (about 43 MB) rounded up. Pages never touched cost nothing. */
export const PAGES = 672;

/**
 * The six functions as JavaScript: a class with Pix3D's statics they use and a stand-in Pix2D, for the tests.
 * Returns the source of a module exporting `make()` → { R, Pix2D }.
 */
export async function rasterTwin({ tree }) {
    const esbuild = (await import(pathToFileURL(requireFromWeb.resolve('esbuild')).href)).default;
    const methods = extract(pix3dSource(tree))
        .map(m => `static ${m.name}(${m.params}): void {${m.body}}`)
        .join('\n\n');
    const ts = `export function make() {
    const Pix2D = { pixels: new Int32Array(0), width: 0, clipMaxY: 0, sizeX: 0 };
    class R {
        static lowMem: boolean = false;
        static lowDetail: boolean = true;
        static divTable: Int32Array = new Int32Array(512);
        static colourTable: Int32Array = new Int32Array(65536);
        static originX: number = 0;
        static originY: number = 0;
        static opaque: boolean = false;
        static scanline: Int32Array = new Int32Array(0);
        static hclip: boolean = false;
        static trans: number = 0;
        static readonly textureArgs: Int32Array = new Int32Array(6);
        static incrRowMin: Int32Array | null = null;
        static incrRowEnd: Int32Array = new Int32Array(0);
        static incrInvWidth: number = 0;
        ${methods}
    }
    return { R, Pix2D };
}
`;
    return (await esbuild.transform(ts, { loader: 'ts', target: 'es2022' })).code;
}

// Model.ts's part that model.ts ports by hand (worldRender2 with the vertex loop, render2, render3, render3ZClip),
// what they call, and the glue that hands a model to the module (rasterDraw)
const MODEL_METHODS = ['calcBoundingCylinder', 'worldRender2', 'rasterDraw', 'rasterCopy', 'render2', 'render3', 'render3ZClip', 'isMouseRoughlyInsideTriangle'];

/**
 * Those methods as JavaScript, their text as Model.ts has it, in a class of their own: the source of a module
 * exporting `makeModel({ Pix3D, Pix2D, IncrRender, statics })` → a Model class with `statics` as its static fields.
 * The test gives it one world that is all JavaScript and one with the module, and draws the same models in both.
 */
export async function modelTwin({ tree }) {
    const esbuild = (await import(pathToFileURL(requireFromWeb.resolve('esbuild')).href)).default;
    const source = fs.readFileSync(path.join(tree, 'src', 'dash3d', 'Model.ts'), 'utf8');
    const methods = MODEL_METHODS.map(name => method(source, name).text).join('\n\n');
    const ts = `export function makeModel(env: any) {
    const { Pix3D, Pix2D, IncrRender, statics } = env;
    class Model {
        [key: string]: any;
        numPoints: number = 0;
        numFaces: number = 0;
        numT: number = 0;
        pointX: Int32Array | null = null;
        pointY: Int32Array | null = null;
        pointZ: Int32Array | null = null;
        faceVertexA: Int32Array | null = null;
        faceVertexB: Int32Array | null = null;
        faceVertexC: Int32Array | null = null;
        faceRenderType: Int32Array | null = null;
        facePriority: Int32Array | null = null;
        faceAlpha: Int32Array | null = null;
        faceColour: Int32Array | null = null;
        faceColourA: Int32Array | null = null;
        faceColourB: Int32Array | null = null;
        faceColourC: Int32Array | null = null;
        faceTextureP: Int32Array | null = null;
        faceTextureM: Int32Array | null = null;
        faceTextureN: Int32Array | null = null;
        radius: number = 0;
        minY: number = 0;
        maxY: number = 0;
        maxDepth: number = 0;
        minDepth: number = 0;
        useAABBMouseCheck: boolean = false;
        static [key: string]: any;
        ${methods}
    }
    Object.assign(Model, statics);
    return Model;
}
`;
    return (await esbuild.transform(ts, { loader: 'ts', target: 'es2022' })).code;
}

// Pix3D.ts's triangle entry points whole (what stays JavaScript in front of the translated part: the incremental
// render's recording, the hand-over to the module), the recording and the replay, and the hand-over's own methods
const PIX3D_METHODS = [
    'incrBox', 'incrHit', 'incrTriangle', 'incrReserve', 'incrReplay',
    'rasterModels', 'rasterTexels', 'rasterIncrIn', 'rasterIncrOut', 'rasterReady', 'rasterSync',
    'gouraudTriangle', 'gouraudRaster', 'flatTriangle', 'flatRaster', 'textureTriangle', 'textureRaster'
];

/**
 * Those methods as JavaScript, their text as Pix3D.ts has it: the source of a module exporting
 * `makePix3D({ Pix2D, Raster, statics })` → a Pix3D class with `statics` as its static fields (getTexels among them).
 */
export async function pix3dTwin({ tree }) {
    const esbuild = (await import(pathToFileURL(requireFromWeb.resolve('esbuild')).href)).default;
    const source = pix3dSource(tree);
    const methods = PIX3D_METHODS.map(name => method(source, name).text).join('\n\n');
    const ts = `export function makePix3D(env: any) {
    const { Pix2D, Raster, statics } = env;
    const LC_INCR_VERIFY: boolean = false;
    type RasterModule = any;
    class Pix3D {
        static [key: string]: any;
        ${methods}
    }
    Object.assign(Pix3D, statics);
    return Pix3D;
}
`;
    return (await esbuild.transform(ts, { loader: 'ts', target: 'es2022' })).code;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    const arg = name => {
        const i = process.argv.indexOf(`--${name}`);
        return i > 0 ? process.argv[i + 1] : null;
    };
    const tree = arg('tree');
    if (!tree) {
        console.error('usage: node web/client/raster/gen.mjs --tree <patched source tree> [--out raster.wasm] [--source raster.as.ts]');
        process.exit(2);
    }
    if (arg('source')) fs.writeFileSync(arg('source'), rasterSource({ tree }));
    const built = await buildRaster({ tree, cache: !process.argv.includes('--no-cache') });
    if (arg('out')) fs.writeFileSync(arg('out'), built.wasm);
    console.log(`raster.wasm ${built.wasm.length} bytes, ${built.pages} pages${built.cached ? ' (cached)' : ''}`);
}
