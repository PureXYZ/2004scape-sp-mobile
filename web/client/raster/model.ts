
// ---- Model.ts's worldRender2 (from its vertex loop on), render2, render3 and render3ZClip, by hand.
//
// drawModel draws one placement of a model as that JavaScript does, or draws nothing and returns 0, and the page then
// runs the JavaScript (Model.rasterDraw). It returns 0 for anything the JavaScript handles by reading `undefined` or
// by throwing into one of its catch blocks: a vertex, face, texture or priority index out of range, a depth outside
// tmpDepthFaces, a bucket that would overflow. All of that is found before the first triangle is drawn (the JavaScript
// sorts every face into its bucket first too), so a 0 has changed nothing but this module's working arrays and the
// vertex arrays it shares with the JavaScript, which the JavaScript then writes again with the same values.
//
// Where the JavaScript's arithmetic is not int32 arithmetic it is done here as it is there: the two cross products
// (doubles, compared without a wrap) and the near-plane cut's scalar products (doubles, then ToInt32). The rest wraps
// to the same bits (see prelude.ts).
//
// web/client/test/raster.test.mjs draws random models with both, the JavaScript taken from Model.ts's own text
// (gen.mjs's modelTwin), and compares the pixels, the pick and the state left.

// the arrays the page copies in (MODEL + i * MODEL_MAX ints)
const M_PX: I32P = changetype<I32P>(MODEL + 0 * 16384);
const M_PY: I32P = changetype<I32P>(MODEL + 1 * 16384);
const M_PZ: I32P = changetype<I32P>(MODEL + 2 * 16384);
const M_FA: I32P = changetype<I32P>(MODEL + 3 * 16384);
const M_FB: I32P = changetype<I32P>(MODEL + 4 * 16384);
const M_FC: I32P = changetype<I32P>(MODEL + 5 * 16384);
const M_CA: I32P = changetype<I32P>(MODEL + 6 * 16384);
const M_CB: I32P = changetype<I32P>(MODEL + 7 * 16384);
const M_CC: I32P = changetype<I32P>(MODEL + 8 * 16384);
const M_TYPE: I32P = changetype<I32P>(MODEL + 9 * 16384); // faceRenderType
const M_PRI: I32P = changetype<I32P>(MODEL + 10 * 16384); // facePriority
const M_ALPHA: I32P = changetype<I32P>(MODEL + 11 * 16384); // faceAlpha
const M_TEX: I32P = changetype<I32P>(MODEL + 12 * 16384); // faceColour: a textured face's texture
const M_TP: I32P = changetype<I32P>(MODEL + 13 * 16384); // faceTextureP, M, N
const M_TM: I32P = changetype<I32P>(MODEL + 14 * 16384);
const M_TN: I32P = changetype<I32P>(MODEL + 15 * 16384);

// Model's static arrays, shared with the JavaScript
const vScreenX: I32P = changetype<I32P>(VERTEX + 0 * 16384);
const vScreenY: I32P = changetype<I32P>(VERTEX + 1 * 16384);
const vScreenZ: I32P = changetype<I32P>(VERTEX + 2 * 16384);
const vViewX: I32P = changetype<I32P>(VERTEX + 3 * 16384);
const vViewY: I32P = changetype<I32P>(VERTEX + 4 * 16384);
const vViewZ: I32P = changetype<I32P>(VERTEX + 5 * 16384);
// (render3ZClip reads what the face before left in these when a face has fewer than three vertices in front of the
// near plane, and whether it then sets Pix3D.hclip hangs on that)
const clippedX: I32P = changetype<I32P>(CLIPPED);
const clippedY: I32P = changetype<I32P>(CLIPPED + 40);
const clippedColour: I32P = changetype<I32P>(CLIPPED + 80);

// (a face of priority 10 or 11 that throws in the JavaScript leaves its loop reading on past the faces of this draw,
// into what earlier draws left: their face numbers, and with those their near and clipped flags)
const W_NEAR: usize = FACE_NEAR; // faceNearClipped
const W_CLIPX: usize = FACE_CLIPX; // faceClippedX
const priFaces: I32P = changetype<I32P>(PRI_FACES); // tmpPriorityFaces: 12 x 2000
const pri10Depth: I32P = changetype<I32P>(PRI10); // tmpPriority10FaceDepth
const pri11Depth: I32P = changetype<I32P>(PRI11); // tmpPriority11FaceDepth

// this module's working arrays (the JavaScript has its own: a draw reads of them only what it wrote itself)
const depthCount: I32P = changetype<I32P>(WORK); // tmpDepthFaceCount: 1500
const depthFaces: I32P = changetype<I32P>(WORK + 1500 * 4); // tmpDepthFaces: 1500 x 512
const priCount: I32P = changetype<I32P>(WORK + (1500 + 1500 * 512) * 4); // tmpPriorityFaceCount: 12
const priSum: I32P = changetype<I32P>(WORK + (1500 + 1500 * 512 + 12) * 4); // tmpPriorityDepthSum: 12

// Pix3D.getTexels(id) and `opaque = !texTrans[id]`, in the page: the texels' address with bit 0 set for opaque, or 0
// @ts-ignore: decorator
@external('env', 'texels')
declare function texelsOf(id: i32): i32;

// the model being drawn
let mHasType: bool = false;
let mHasAlpha: bool = false;
let mLastTexture: i32 = -1; // the texture of the textured face before this one (asked for once while it repeats: the
let mLastTexels: i32 = 0; //   textures' order of last use, which is all getTexels keeps of the asking, stays)

// ToInt32 of a double
// @ts-ignore: decorator
@inline function toInt32(x: f64): i32 {
    if (x > -9.2e18 && x < 9.2e18) {
        return <i32>(<i64>x);
    }
    if (x != x || x - x != 0.0) {
        return 0; // NaN, an infinity
    }
    const m: f64 = x - Math.floor(x / 4294967296.0) * 4294967296.0;
    return <i32>(<i64>m);
}

// divTable2[i] as the JavaScript reads it: NaN stands for undefined (every use multiplies by it, then shifts: 0)
// @ts-ignore: decorator
@inline function dv2(i: i32): f64 {
    return <u32>i < 2048 ? <f64>load<i32>(DIV2 + (<usize>i << 2)) : NaN;
}

// a + (((b - a) * scalar) >> 16), the products as doubles
// @ts-ignore: decorator
@inline function lerp(a: i32, b: i32, scalar: f64): i32 {
    return a + (toInt32((<f64>b - <f64>a) * scalar) >> 16);
}

// @ts-ignore: decorator
@inline function near(f: i32): bool {
    return load<u8>(W_NEAR + <usize>f) != 0;
}

// Pix3D.gouraudTriangle and flatTriangle as Model calls them: recorded first while the incremental render records
function gouraud(xA: i32, xB: i32, xC: i32, yA: i32, yB: i32, yC: i32, colourA: i32, colourB: i32, colourC: i32): void {
    if (gMode != 0) {
        const what: i32 = record(0, xA, xB, xC, yA, yB, yC);
        if ((what & 1) != 0) {
            put(colourA);
            put(colourB);
            put(colourC);
        }
        if ((what & 2) == 0) {
            return;
        }
    }
    gouraudTriangle(xA, xB, xC, yA, yB, yC, colourA, colourB, colourC);
}

function flat(xA: i32, xB: i32, xC: i32, yA: i32, yB: i32, yC: i32, colour: i32): void {
    if (gMode != 0) {
        const what: i32 = record(1, xA, xB, xC, yA, yB, yC);
        if ((what & 1) != 0) {
            put(colour);
        }
        if ((what & 2) == 0) {
            return;
        }
    }
    flatTriangle(xA, xB, xC, yA, yB, yC, colour);
}

// textureTriangle's `getTexels(texture)` and `opaque`: the texels, or 0
function texturedWith(id: i32): I32P {
    if (id != mLastTexture) {
        mLastTexture = id;
        mLastTexels = texelsOf(id);
    }
    gOpaque = (mLastTexels & 1) != 0;
    return changetype<I32P>(<usize>(mLastTexels & ~3));
}

function texturedFace(
    xA: i32, xB: i32, xC: i32, yA: i32, yB: i32, yC: i32, shadeA: i32, shadeB: i32, shadeC: i32, face: i32
): void {
    const t: i32 = M_TYPE[face] >> 2;
    const tA: i32 = M_TP[t];
    const tB: i32 = M_TM[t];
    const tC: i32 = M_TN[t];
    const texture: i32 = M_TEX[face];
    const texels: I32P = texturedWith(texture);
    const originX: i32 = vViewX[tA];
    const originY: i32 = vViewY[tA];
    const originZ: i32 = vViewZ[tA];
    const txB: i32 = vViewX[tB];
    const txC: i32 = vViewX[tC];
    const tyB: i32 = vViewY[tB];
    const tyC: i32 = vViewY[tC];
    const tzB: i32 = vViewZ[tB];
    const tzC: i32 = vViewZ[tC];
    if (gMode != 0) {
        // (Pix3D.textureTriangle: an item that asks for texture 17 or 24 says so, whatever it then draws)
        if (texture == 17) {
            store<i32>(I_FLAGS, load<i32>(I_FLAGS) | 2);
        } else if (texture == 24) {
            store<i32>(I_FLAGS, load<i32>(I_FLAGS) | 4);
        }
        const what: i32 = record(2, xA, xB, xC, yA, yB, yC);
        if ((what & 1) != 0) {
            put(shadeA);
            put(shadeB);
            put(shadeC);
            put(originX);
            put(originY);
            put(originZ);
            put(txB);
            put(txC);
            put(tyB);
            put(tyC);
            put(tzB);
            put(tzC);
            put(texture);
        }
        if ((what & 2) == 0) {
            return;
        }
    }
    if (changetype<usize>(texels) == 0) {
        return;
    }
    textureTriangle(xA, xB, xC, yA, yB, yC, shadeA, shadeB, shadeC, originX, originY, originZ, txB, txC, tyB, tyC, tzB, tzC, texels);
}

// Model.render3ZClip
function render3ZClip(face: i32): void {
    let elements: i32 = 0;
    const centerX: i32 = gOriginX;
    const centerY: i32 = gOriginY;

    const a: i32 = M_FA[face];
    const b: i32 = M_FB[face];
    const c: i32 = M_FC[face];

    const zA: i32 = vViewZ[a];
    const zB: i32 = vViewZ[b];
    const zC: i32 = vViewZ[c];

    if (zA >= 50) {
        clippedX[elements] = vScreenX[a];
        clippedY[elements] = vScreenY[a];
        clippedColour[elements++] = M_CA[face];
    } else {
        const xA: i32 = vViewX[a];
        const yA: i32 = vViewY[a];
        const colourA: i32 = M_CA[face];

        if (zC >= 50) {
            const scalar: f64 = <f64>(50 - zA) * dv2(zC - zA);
            clippedX[elements] = centerX + idiv(lerp(xA, vViewX[c], scalar) << 9, 50);
            clippedY[elements] = centerY + idiv(lerp(yA, vViewY[c], scalar) << 9, 50);
            clippedColour[elements++] = lerp(colourA, M_CC[face], scalar);
        }

        if (zB >= 50) {
            const scalar: f64 = <f64>(50 - zA) * dv2(zB - zA);
            clippedX[elements] = centerX + idiv(lerp(xA, vViewX[b], scalar) << 9, 50);
            clippedY[elements] = centerY + idiv(lerp(yA, vViewY[b], scalar) << 9, 50);
            clippedColour[elements++] = lerp(colourA, M_CB[face], scalar);
        }
    }

    if (zB >= 50) {
        clippedX[elements] = vScreenX[b];
        clippedY[elements] = vScreenY[b];
        clippedColour[elements++] = M_CB[face];
    } else {
        const xB: i32 = vViewX[b];
        const yB: i32 = vViewY[b];
        const colourB: i32 = M_CB[face];

        if (zA >= 50) {
            const scalar: f64 = <f64>(50 - zB) * dv2(zA - zB);
            clippedX[elements] = centerX + idiv(lerp(xB, vViewX[a], scalar) << 9, 50);
            clippedY[elements] = centerY + idiv(lerp(yB, vViewY[a], scalar) << 9, 50);
            clippedColour[elements++] = lerp(colourB, M_CA[face], scalar);
        }

        if (zC >= 50) {
            const scalar: f64 = <f64>(50 - zB) * dv2(zC - zB);
            clippedX[elements] = centerX + idiv(lerp(xB, vViewX[c], scalar) << 9, 50);
            clippedY[elements] = centerY + idiv(lerp(yB, vViewY[c], scalar) << 9, 50);
            clippedColour[elements++] = lerp(colourB, M_CC[face], scalar);
        }
    }

    if (zC >= 50) {
        clippedX[elements] = vScreenX[c];
        clippedY[elements] = vScreenY[c];
        clippedColour[elements++] = M_CC[face];
    } else {
        const xC: i32 = vViewX[c];
        const yC: i32 = vViewY[c];
        const colourC: i32 = M_CC[face];

        if (zB >= 50) {
            const scalar: f64 = <f64>(50 - zC) * dv2(zB - zC);
            clippedX[elements] = centerX + idiv(lerp(xC, vViewX[b], scalar) << 9, 50);
            clippedY[elements] = centerY + idiv(lerp(yC, vViewY[b], scalar) << 9, 50);
            clippedColour[elements++] = lerp(colourC, M_CB[face], scalar);
        }

        if (zA >= 50) {
            const scalar: f64 = <f64>(50 - zC) * dv2(zA - zC);
            clippedX[elements] = centerX + idiv(lerp(xC, vViewX[a], scalar) << 9, 50);
            clippedY[elements] = centerY + idiv(lerp(yC, vViewY[a], scalar) << 9, 50);
            clippedColour[elements++] = lerp(colourC, M_CA[face], scalar);
        }
    }

    const x0: i32 = clippedX[0];
    const x1: i32 = clippedX[1];
    const x2: i32 = clippedX[2];
    const y0: i32 = clippedY[0];
    const y1: i32 = clippedY[1];
    const y2: i32 = clippedY[2];

    if ((<f64>x0 - <f64>x1) * (<f64>y2 - <f64>y1) - (<f64>y0 - <f64>y1) * (<f64>x2 - <f64>x1) <= 0.0) {
        return;
    }

    gHclip = false;

    if (elements == 3) {
        if (x0 < 0 || x1 < 0 || x2 < 0 || x0 > gSizeX || x1 > gSizeX || x2 > gSizeX) {
            gHclip = true;
        }

        const type: i32 = mHasType ? M_TYPE[face] & 0x3 : 0;

        if (type == 0) {
            gouraud(x0, x1, x2, y0, y1, y2, clippedColour[0], clippedColour[1], clippedColour[2]);
        } else if (type == 1) {
            flat(x0, x1, x2, y0, y1, y2, col(M_CA[face]));
        } else if (type == 2) {
            texturedFace(x0, x1, x2, y0, y1, y2, clippedColour[0], clippedColour[1], clippedColour[2], face);
        } else {
            const shade: i32 = M_CA[face];
            texturedFace(x0, x1, x2, y0, y1, y2, shade, shade, shade, face);
        }
    } else if (elements == 4) {
        const x3: i32 = clippedX[3];
        const y3: i32 = clippedY[3];
        if (x0 < 0 || x1 < 0 || x2 < 0 || x0 > gSizeX || x1 > gSizeX || x2 > gSizeX || x3 < 0 || x3 > gSizeX) {
            gHclip = true;
        }

        const type: i32 = mHasType ? M_TYPE[face] & 0x3 : 0;

        if (type == 0) {
            gouraud(x0, x1, x2, y0, y1, y2, clippedColour[0], clippedColour[1], clippedColour[2]);
            gouraud(x0, x2, x3, y0, y2, y3, clippedColour[0], clippedColour[2], clippedColour[3]);
        } else if (type == 1) {
            const colour: i32 = col(M_CA[face]);
            flat(x0, x1, x2, y0, y1, y2, colour);
            flat(x0, x2, x3, y0, y2, y3, colour);
        } else if (type == 2) {
            texturedFace(x0, x1, x2, y0, y1, y2, clippedColour[0], clippedColour[1], clippedColour[2], face);
            texturedFace(x0, x2, x3, y0, y2, y3, clippedColour[0], clippedColour[2], clippedColour[3], face);
        } else {
            const shade: i32 = M_CA[face];
            texturedFace(x0, x1, x2, y0, y1, y2, shade, shade, shade, face);
            texturedFace(x0, x2, x3, y0, y2, y3, shade, shade, shade, face);
        }
    }
}

// Model.render3
function render3(face: i32): void {
    if (near(face)) {
        render3ZClip(face);
        return;
    }

    const a: i32 = M_FA[face];
    const b: i32 = M_FB[face];
    const c: i32 = M_FC[face];

    gHclip = load<u8>(W_CLIPX + <usize>face) != 0;
    gTrans = mHasAlpha ? M_ALPHA[face] : 0;

    const type: i32 = mHasType ? M_TYPE[face] & 0x3 : 0;

    if (type == 0) {
        gouraud(vScreenX[a], vScreenX[b], vScreenX[c], vScreenY[a], vScreenY[b], vScreenY[c], M_CA[face], M_CB[face], M_CC[face]);
    } else if (type == 1) {
        flat(vScreenX[a], vScreenX[b], vScreenX[c], vScreenY[a], vScreenY[b], vScreenY[c], col(M_CA[face]));
    } else if (type == 2) {
        texturedFace(vScreenX[a], vScreenX[b], vScreenX[c], vScreenY[a], vScreenY[b], vScreenY[c], M_CA[face], M_CB[face], M_CC[face], face);
    } else {
        const shade: i32 = M_CA[face];
        texturedFace(vScreenX[a], vScreenX[b], vScreenX[c], vScreenY[a], vScreenY[b], vScreenY[c], shade, shade, shade, face);
    }
}

// the result's bits
const DREW: i32 = 1; // (0: nothing was drawn and nothing decided: the JavaScript draws this one)
const PICKED: i32 = 2; // render2 put the typecode in pickedEntityTypecode
const HCLIP: i32 = 4; // Pix3D.hclip as the last face left it; Pix3D.trans from bit 8 up

// has: 1 faceRenderType, 2 facePriority, 4 faceAlpha, 8 textures (faceColour and faceTextureP/M/N), 16 clipped,
// 32 picking, 64 yaw is not 0; state: Pix3D.hclip | Pix3D.trans << 1 as they are (render3ZClip leaves trans alone);
// mode: Pix3D.incrMode (1 or 3: the page has put Pix3D's incr* statics in INCR, with room in incrCmd for every
// triangle this model can give, and takes them back from there)
export function drawModel(
    numPoints: i32, numFaces: i32, numT: i32, has: i32,
    sinYaw: i32, cosYaw: i32, sinEyePitch: i32, cosEyePitch: i32, sinEyeYaw: i32, cosEyeYaw: i32,
    relativeX: i32, relativeY: i32, relativeZ: i32,
    midZ: i32, minDepth: i32, maxDepth: i32,
    mouseX: i32, mouseY: i32, state: i32, mode: i32
): i32 {
    const hasType: bool = (has & 1) != 0;
    const hasPriority: bool = (has & 2) != 0;
    const hasAlpha: bool = (has & 4) != 0;
    const hasTextures: bool = (has & 8) != 0;
    let clipped: bool = (has & 16) != 0;
    let picking: bool = (has & 32) != 0;
    const turned: bool = (has & 64) != 0;
    let picked: bool = false;

    if (<u32>numPoints > 4096 || <u32>numFaces > 4096 || <u32>numT > 4096 || maxDepth < 0) {
        return 0;
    }

    // ---- worldRender2's vertex loop
    const centerX: i32 = gOriginX;
    const centerY: i32 = gOriginY;
    for (let v: i32 = 0; v < numPoints; v++) {
        let x: i32 = M_PX[v];
        let y: i32 = M_PY[v];
        let z: i32 = M_PZ[v];

        let temp: i32;
        if (turned) {
            temp = (z * sinYaw + x * cosYaw) >> 16;
            z = (z * cosYaw - x * sinYaw) >> 16;
            x = temp;
        }

        x += relativeX;
        y += relativeY;
        z += relativeZ;

        temp = (z * sinEyeYaw + x * cosEyeYaw) >> 16;
        z = (z * cosEyeYaw - x * sinEyeYaw) >> 16;
        x = temp;

        temp = (y * cosEyePitch - z * sinEyePitch) >> 16;
        z = (y * sinEyePitch + z * cosEyePitch) >> 16;
        y = temp;

        vScreenZ[v] = z - midZ;

        if (z >= 50) {
            vScreenX[v] = centerX + idiv(x << 9, z);
            vScreenY[v] = centerY + idiv(y << 9, z);
        } else {
            vScreenX[v] = -5000;
            clipped = true;
        }

        if (clipped || numT > 0) {
            vViewX[v] = x;
            vViewY[v] = y;
            vViewZ[v] = z;
        }
    }

    // ---- render2: every face to its depth's bucket
    // (tmpDepthFaceCount.fill(0, 0, maxDepth))
    memory.fill(changetype<usize>(depthCount), 0, <usize>(maxDepth < 1500 ? maxDepth : 1500) << 2);
    let minUsed: i32 = maxDepth;
    let maxUsed: i32 = -1;

    for (let f: i32 = 0; f < numFaces; f++) {
        const renderType: i32 = hasType ? M_TYPE[f] : 0;
        if (hasType && renderType == -1) {
            continue;
        }

        const a: i32 = M_FA[f];
        const b: i32 = M_FB[f];
        const c: i32 = M_FC[f];
        if (<u32>a >= 4096 || <u32>b >= 4096 || <u32>c >= 4096) {
            return 0;
        }

        const xA: i32 = vScreenX[a];
        const xB: i32 = vScreenX[b];
        const xC: i32 = vScreenX[c];
        const yA: i32 = vScreenY[a];
        const yB: i32 = vScreenY[b];
        const yC: i32 = vScreenY[c];

        if (clipped && (xA == -5000 || xB == -5000 || xC == -5000)) {
            store<u8>(W_NEAR + <usize>f, 1);
        } else {
            if (picking) {
                // isMouseRoughlyInsideTriangle(mouseX, mouseY, yA, yB, yC, xA, xB, xC)
                const outside: bool =
                    (mouseY < yA && mouseY < yB && mouseY < yC) || (mouseY > yA && mouseY > yB && mouseY > yC) ||
                    (mouseX < xA && mouseX < xB && mouseX < xC) || (mouseX > xA && mouseX > xB && mouseX > xC);
                if (!outside) {
                    picked = true;
                    picking = false;
                }
            }

            if ((<f64>xA - <f64>xB) * (<f64>yC - <f64>yB) - (<f64>yA - <f64>yB) * (<f64>xC - <f64>xB) <= 0.0) {
                continue;
            }

            store<u8>(W_NEAR + <usize>f, 0);
            store<u8>(W_CLIPX + <usize>f, xA < 0 || xB < 0 || xC < 0 || xA > gSizeX || xB > gSizeX || xC > gSizeX ? 1 : 0);
        }

        // what drawing this face reads, all in range, or the JavaScript draws the model
        if ((renderType & 0x3) >= 2) {
            if (!hasTextures || <u32>M_TEX[f] >= 50) {
                return 0;
            }
            const t: i32 = renderType >> 2;
            if (<u32>t >= <u32>numT || <u32>M_TP[t] >= 4096 || <u32>M_TM[t] >= 4096 || <u32>M_TN[t] >= 4096) {
                return 0;
            }
        }
        if (hasAlpha && <u32>M_ALPHA[f] > 65535) {
            return 0;
        }

        const depth: i64 = (<i64>vScreenZ[a] + <i64>vScreenZ[b] + <i64>vScreenZ[c]) / 3 + <i64>minDepth;
        if (depth < 0 || depth >= 1500) {
            return 0;
        }
        const d: i32 = <i32>depth;
        if (d < maxDepth) {
            const n: i32 = depthCount[d];
            if (n >= 512) {
                return 0;
            }
            depthFaces[d * 512 + n] = f;
            depthCount[d] = n + 1;
        }
        if (d < minUsed) {
            minUsed = d;
        }
        if (d > maxUsed) {
            maxUsed = d;
        }
    }

    const scanFrom: i32 = maxUsed < maxDepth - 1 ? maxUsed : maxDepth - 1;
    const scanTo: i32 = minUsed > 0 ? minUsed : 0;

    mHasType = hasType;
    mHasAlpha = hasAlpha;
    mLastTexture = -1;
    gMode = mode;
    gHclip = (state & 1) != 0;
    gTrans = state >> 1;

    if (!hasPriority) {
        for (let depth: i32 = scanFrom; depth >= scanTo; depth--) {
            const count: i32 = depthCount[depth];
            const at: i32 = depth * 512;
            for (let f: i32 = 0; f < count; f++) {
                render3(depthFaces[at + f]);
            }
        }

        gMode = 0;
        return DREW | (picked ? PICKED : 0) | (gHclip ? HCLIP : 0) | (gTrans << 8);
    }

    // ---- render2: the faces by priority
    for (let priority: i32 = 0; priority < 12; priority++) {
        priCount[priority] = 0;
        priSum[priority] = 0;
    }

    for (let depth: i32 = scanFrom; depth >= scanTo; depth--) {
        const faceCount: i32 = depthCount[depth];
        const at: i32 = depth * 512;

        for (let i: i32 = 0; i < faceCount; i++) {
            const face: i32 = depthFaces[at + i];
            const priority: i32 = M_PRI[face];
            if (<u32>priority >= 12) {
                return 0;
            }
            const n: i32 = priCount[priority];
            if (n >= 2000) {
                return 0;
            }
            priCount[priority] = n + 1;
            priFaces[priority * 2000 + n] = face;

            if (priority < 10) {
                priSum[priority] = priSum[priority] + depth;
            } else if (priority == 10) {
                pri10Depth[n] = depth;
            } else {
                pri11Depth[n] = depth;
            }
        }
    }

    let average1_2: i32 = 0;
    if (priCount[1] > 0 || priCount[2] > 0) {
        average1_2 = idiv(priSum[1] + priSum[2], priCount[1] + priCount[2]);
    }

    let average3_4: i32 = 0;
    if (priCount[3] > 0 || priCount[4] > 0) {
        average3_4 = idiv(priSum[3] + priSum[4], priCount[3] + priCount[4]);
    }

    let average6_8: i32 = 0;
    if (priCount[6] > 0 || priCount[8] > 0) {
        average6_8 = idiv(priSum[6] + priSum[8], priCount[6] + priCount[8]);
    }

    // the faces of priority 10, then 11, each drawn where its depth puts it among the others
    let at: i32 = 0; // priorityFace
    let count: i32 = priCount[10]; // priorityFaceCount
    let list: i32 = 10; // priorityFaces and priorityFaceDepths: 10's or 11's
    if (at == count) {
        at = 0;
        count = priCount[11];
        list = 11;
    }

    let priorityDepth: i32 = at < count ? (list == 10 ? pri10Depth[at] : pri11Depth[at]) : -1000;

    for (let priority: i32 = 0; priority < 10; priority++) {
        while ((priority == 0 && priorityDepth > average1_2) || (priority == 3 && priorityDepth > average3_4) || (priority == 5 && priorityDepth > average6_8)) {
            render3(priFaces[list * 2000 + at++]);

            if (at == count && list != 11) {
                at = 0;
                count = priCount[11];
                list = 11;
            }

            priorityDepth = at < count ? (list == 10 ? pri10Depth[at] : pri11Depth[at]) : -1000;
        }

        const n: i32 = priCount[priority];
        const from: i32 = priority * 2000;
        for (let i: i32 = 0; i < n; i++) {
            render3(priFaces[from + i]);
        }
    }

    while (priorityDepth != -1000) {
        render3(priFaces[list * 2000 + at++]);

        if (at == count && list != 11) {
            at = 0;
            list = 11;
            count = priCount[11];
        }

        priorityDepth = at < count ? (list == 10 ? pri10Depth[at] : pri11Depth[at]) : -1000;
    }

    gMode = 0;
    return DREW | (picked ? PICKED : 0) | (gHclip ? HCLIP : 0) | (gTrans << 8);
}

// ---- Pix3D.incrReplay: the recorded triangles in cmd[start, end) whose box touches the draw region (`region`: a bit
// per 16 px tile, `words` ints per row of tiles, `regionInts` in all), drawn in their order. Returns the area of the
// boxes drawn (debug builds count it); INCR's last int says what Pix3D.hclip and trans are left as.
export function replay(cmd: usize, start: i32, end: i32, region: usize, regionInts: i32, words: i32): f64 {
    let area: f64 = 0;
    let last: i32 = -1;
    let i: i32 = start;
    mLastTexture = -1;
    gMode = 0;

    while (i < end) {
        const at: usize = cmd + (<usize>i << 2);
        const type: i32 = load<i32>(at);
        const next: i32 = i + (type == 0 ? 15 : type == 1 ? 13 : 25);

        // Pix3D.incrHit(cmd[i + 1], cmd[i + 2], cmd[i + 3], cmd[i + 4])
        const x0: i32 = load<i32>(at, 4);
        const x1: i32 = load<i32>(at, 8);
        const y0: i32 = load<i32>(at, 12);
        const y1: i32 = load<i32>(at, 16);
        const tx0: i32 = x0 >> 4;
        const tx1: i32 = x1 >> 4;
        const w0: i32 = tx0 >> 5;
        const w1: i32 = tx1 >> 5;
        const ty1: i32 = y1 >> 4;
        let hit: bool = false;
        for (let ty: i32 = y0 >> 4; ty <= ty1 && !hit; ty++) {
            const row: i32 = ty * words;
            for (let w: i32 = w0; w <= w1; w++) {
                const bits: i32 = <u32>(row + w) < <u32>regionInts ? load<i32>(region + (<usize>(row + w) << 2)) : 0;
                if (bits == 0) {
                    continue;
                }

                const lo: i32 = w == w0 ? tx0 & 31 : 0;
                const hi: i32 = w == w1 ? tx1 & 31 : 31;
                if ((bits & (-1 >>> (31 - hi)) & (-1 << lo)) != 0) {
                    hit = true;
                    break;
                }
            }
        }

        if (hit) {
            area += <f64>(x1 - x0 + 1) * <f64>(y1 - y0 + 1);
            const ht: i32 = load<i32>(at, 20);
            last = ht;
            gHclip = (ht & 1) != 0;
            gTrans = ht >> 1;

            if (type == 0) {
                gouraudTriangle(load<i32>(at, 24), load<i32>(at, 28), load<i32>(at, 32), load<i32>(at, 36), load<i32>(at, 40), load<i32>(at, 44), load<i32>(at, 48), load<i32>(at, 52), load<i32>(at, 56));
            } else if (type == 1) {
                flatTriangle(load<i32>(at, 24), load<i32>(at, 28), load<i32>(at, 32), load<i32>(at, 36), load<i32>(at, 40), load<i32>(at, 44), load<i32>(at, 48));
            } else {
                const texels: I32P = texturedWith(load<i32>(at, 96));
                if (changetype<usize>(texels) != 0) {
                    textureTriangle(
                        load<i32>(at, 24), load<i32>(at, 28), load<i32>(at, 32),
                        load<i32>(at, 36), load<i32>(at, 40), load<i32>(at, 44),
                        load<i32>(at, 48), load<i32>(at, 52), load<i32>(at, 56),
                        load<i32>(at, 60), load<i32>(at, 64), load<i32>(at, 68),
                        load<i32>(at, 72), load<i32>(at, 76),
                        load<i32>(at, 80), load<i32>(at, 84),
                        load<i32>(at, 88), load<i32>(at, 92),
                        texels
                    );
                }
            }
        }

        i = next;
    }

    store<i32>(I_LAST, last);
    return area;
}
