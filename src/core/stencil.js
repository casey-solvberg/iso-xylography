// ============================================================================
// STENCIL BOOLEAN, CLEAN/WELD, SIGNATURE & AUTO-SCALPEL ENGINE (234.0 × 292.5 mm)
// ============================================================================

const PHYSICAL_SHORT_MM = 234.0;
const PHYSICAL_LONG_MM = 292.5;
const MM_TO_PT = 72.0 / 25.4; // Exact Adobe Illustrator SVG point scale (1 mm = 2.83464567 pt)

const UNITS_PER_MM = 200; // 1 unit = 0.005 mm (5 microns, safe 32-bit integer Clipper range)
const SEAM_SEAL_MM = 0.025; // 25-micron pre-seal to fuse rhombus rounding slits before erosion
const ARC_TOLERANCE_MM = 0.025;
const SIMPLIFY_TOLERANCE_MM = 0.015; // 15-micron RDP collinear/micro-chord cleanup (preserves sharp corners)
const MIN_FRAGMENT_AREA_MM2 = 0.20;
const MAX_SLIVER_RADIUS_MM = 0.35;

// Default Auto-Scalpel thresholds
const DEFAULT_SCALPEL_INSET_MM = 0.06;
const DEFAULT_SCALPEL_MIN_AREA_MM2 = 160.0;
const DEFAULT_SCALPEL_MIN_SPAN_MM = 28.0;
const DEFAULT_SCALPEL_MIN_CUT_MM = 2.5;
const SIGNATURE_GUARD_MM = 1.0;
const RING_MIN_CUT_MM = 0.40;
const CUT_CHAIN_COS_MIN = 0.05; // < ~87° turn angle for smooth continuous blade glide

const CLIPPER_CDN_URLS = [
    'https://cdn.jsdelivr.net/npm/clipper-lib@6.4.2/clipper.js',
    'https://unpkg.com/clipper-lib@6.4.2/clipper.js'
];

// Exact "AI" signature contours in mm relative to bottom-right hexagon center
// [0] = outer 'A', [1] = inner triangle hole of 'A', [2] = bar 'I'
const SIGNATURE_AI_REL_MM = [
    [
        [5.4328, 8.8794], [2.0461, 8.8794], [0.7056, 4.8578], [-5.4681, 4.8578],
        [-6.7381, 8.8794], [-10.0542, 8.8794], [-4.0569, -8.8653], [-0.7761, -8.8653]
    ],
    [
        [-0.3175, 1.8591], [-2.4342, -4.7025], [-4.5156, 1.8591]
    ],
    [
        [6.9850, 8.8794], [6.9850, -8.8653], [10.0894, -8.8653], [10.0894, 8.8794]
    ]
];
const SIG_HALF_SPAN_X_MM = 10.0894;
const SIG_HALF_SPAN_Y_MM = 8.8794;

let clipperLoadPromise = null;

function loadScript(url) {
    return new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = url;
        script.async = true;
        script.onload = () => resolve();
        script.onerror = () => reject(new Error(`Failed to load ${url}`));
        document.head.appendChild(script);
    });
}

export async function ensureClipperLoaded() {
    if (window.ClipperLib) return window.ClipperLib;
    if (!clipperLoadPromise) {
        clipperLoadPromise = (async () => {
            for (const url of CLIPPER_CDN_URLS) {
                try {
                    await loadScript(url);
                    if (window.ClipperLib) return window.ClipperLib;
                } catch (_) {
                    // Try fallback CDN
                }
            }
            clipperLoadPromise = null;
            throw new Error('Could not load ClipperLib from CDN.');
        })();
    }
    return clipperLoadPromise;
}

// Map source image pixels (0..cvsW, 0..cvsH) directly into true physical 234.0 × 292.5 mm space
// and output in native Illustrator points (663.31 × 829.13 pt) so offsets & "AI" stay 100% unstretched
function getScaleContext(cvsW, cvsH) {
    const isLandscape = cvsW > cvsH;
    const physWmm = isLandscape ? PHYSICAL_LONG_MM : PHYSICAL_SHORT_MM;
    const physHmm = isLandscape ? PHYSICAL_SHORT_MM : PHYSICAL_LONG_MM;

    const toClipperX = (physWmm * UNITS_PER_MM) / cvsW;
    const toClipperY = (physHmm * UNITS_PER_MM) / cvsH;
    const toSvgPt = MM_TO_PT / UNITS_PER_MM;
    const svgW = physWmm * MM_TO_PT;
    const svgH = physHmm * MM_TO_PT;

    return { physWmm, physHmm, toClipperX, toClipperY, toSvgPt, svgW, svgH };
}

function signedAreaUnits(path) {
    let area = 0;
    for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
        area += (path[j].X + path[i].X) * (path[j].Y - path[i].Y);
    }
    return area * 0.5;
}

function perimeterUnits(path) {
    let perim = 0;
    for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
        perim += Math.hypot(path[i].X - path[j].X, path[i].Y - path[j].Y);
    }
    return perim;
}

function openPathLengthUnits(path) {
    let len = 0;
    for (let i = 0; i < path.length - 1; i++) {
        len += Math.hypot(path[i + 1].X - path[i].X, path[i + 1].Y - path[i].Y);
    }
    return len;
}

function getPathBBox(path) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < path.length; i++) {
        const x = path[i].X, y = path[i].Y;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
    }
    return { minX, minY, maxX, maxY };
}

function getPathsBBox(paths) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < paths.length; i++) {
        const b = getPathBBox(paths[i]);
        if (b.minX < minX) minX = b.minX;
        if (b.maxX > maxX) maxX = b.maxX;
        if (b.minY < minY) minY = b.minY;
        if (b.maxY > maxY) maxY = b.maxY;
    }
    return { minX, minY, maxX, maxY };
}

function bboxesOverlap(a, b, pad = 0) {
    return !(a.maxX + pad < b.minX || a.minX - pad > b.maxX || a.maxY + pad < b.minY || a.minY - pad > b.maxY);
}

function pointToSegmentDistSq(px, py, ax, ay, bx, by) {
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-6) {
        const ex = px - ax, ey = py - ay;
        return ex * ex + ey * ey;
    }
    let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const projX = ax + t * dx;
    const projY = ay + t * dy;
    const ex = px - projX, ey = py - projY;
    return ex * ex + ey * ey;
}

// Iterative stack-safe Ramer–Douglas–Peucker simplifier for open polylines
function simplifyOpenPathRDP(pts, epsUnits) {
    if (!pts || pts.length <= 2) return pts ? pts.slice() : [];
    const clean = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
        const prev = clean[clean.length - 1];
        if (pts[i].X !== prev.X || pts[i].Y !== prev.Y) {
            clean.push(pts[i]);
        }
    }
    if (clean.length <= 2 || epsUnits <= 0) return clean;

    const epsSq = epsUnits * epsUnits;
    const keep = new Uint8Array(clean.length);
    keep[0] = 1;
    keep[clean.length - 1] = 1;

    const stack = [0, clean.length - 1];
    while (stack.length > 0) {
        const end = stack.pop();
        const start = stack.pop();
        if (end - start <= 1) continue;

        const ax = clean[start].X, ay = clean[start].Y;
        const bx = clean[end].X, by = clean[end].Y;
        let maxDistSq = -1;
        let maxIdx = -1;

        for (let i = start + 1; i < end; i++) {
            const dSq = pointToSegmentDistSq(clean[i].X, clean[i].Y, ax, ay, bx, by);
            if (dSq > maxDistSq) {
                maxDistSq = dSq;
                maxIdx = i;
            }
        }

        if (maxDistSq > epsSq && maxIdx !== -1) {
            keep[maxIdx] = 1;
            stack.push(start, maxIdx);
            stack.push(maxIdx, end);
        }
    }

    const out = [];
    for (let i = 0; i < clean.length; i++) {
        if (keep[i]) out.push(clean[i]);
    }
    return out;
}

// Closed-ring RDP anchored at two guaranteed convex-hull extrema (preserves winding & sharp corners)
function simplifyClosedPolygonRDP(ring, epsUnits) {
    if (!ring || ring.length < 3) return null;

    const clean = [ring[0]];
    for (let i = 1; i < ring.length; i++) {
        const prev = clean[clean.length - 1];
        const dx = ring[i].X - prev.X;
        const dy = ring[i].Y - prev.Y;
        if (dx * dx + dy * dy >= 1) {
            clean.push(ring[i]);
        }
    }
    if (clean.length > 2) {
        const first = clean[0];
        const last = clean[clean.length - 1];
        const dx = first.X - last.X;
        const dy = first.Y - last.Y;
        if (dx * dx + dy * dy < 1) clean.pop();
    }
    if (clean.length < 3) return null;

    const origArea = signedAreaUnits(clean);
    if (Math.abs(origArea) < 1) return null;
    if (epsUnits <= 0 || clean.length === 3) return clean;

    // Anchor A: lexicographic minimum (min X, tie-break min Y) — strict convex hull vertex
    let idxA = 0;
    for (let i = 1; i < clean.length; i++) {
        if (clean[i].X < clean[idxA].X || (clean[i].X === clean[idxA].X && clean[i].Y < clean[idxA].Y)) {
            idxA = i;
        }
    }

    const rot = idxA === 0
        ? clean
        : clean.slice(idxA).concat(clean.slice(0, idxA));

    // Anchor B: farthest vertex from Anchor A — also a strict convex hull vertex
    const ax = rot[0].X, ay = rot[0].Y;
    let idxB = 1;
    let maxDistSq = -1;
    for (let i = 1; i < rot.length; i++) {
        const dx = rot[i].X - ax;
        const dy = rot[i].Y - ay;
        const dSq = dx * dx + dy * dy;
        if (dSq > maxDistSq) {
            maxDistSq = dSq;
            idxB = i;
        }
    }
    if (maxDistSq < 1) return null;

    const chain1 = rot.slice(0, idxB + 1);
    const chain2 = rot.slice(idxB);
    chain2.push(rot[0]);

    const s1 = simplifyOpenPathRDP(chain1, epsUnits);
    const s2 = simplifyOpenPathRDP(chain2, epsUnits);
    const out = s1.slice(0, -1).concat(s2.slice(0, -1));

    if (out.length < 3) return clean;
    const newArea = signedAreaUnits(out);
    if (Math.abs(newArea) < 1) return clean;
    if ((newArea > 0) !== (origArea > 0)) out.reverse();

    return out;
}

function simplifyClosedPathsRDP(paths, epsUnits) {
    if (!paths || paths.length === 0) return [];
    const out = [];
    for (let i = 0; i < paths.length; i++) {
        const simp = simplifyClosedPolygonRDP(paths[i], epsUnits);
        if (simp && simp.length >= 3) out.push(simp);
    }
    return out;
}

function filterSmallContours(paths, minAreaMm2 = MIN_FRAGMENT_AREA_MM2) {
    if (!paths || paths.length === 0 || minAreaMm2 <= 0) return paths || [];
    const minUnits2 = minAreaMm2 * UNITS_PER_MM * UNITS_PER_MM;
    return paths.filter(p => p.length >= 3 && Math.abs(signedAreaUnits(p)) >= minUnits2);
}

// Remove grazing border slivers ("eyelashes") after sharp boundary crop while keeping
// 100% razor-sharp 60°/120°/90° corners on all surviving contours
function filterPostCropSlivers(ClipperLib, paths, cleanMm, weldMm, minAreaMm2 = MIN_FRAGMENT_AREA_MM2) {
    if (!paths || paths.length === 0) return [];
    const minUnits2 = Math.max(0.01, minAreaMm2) * UNITS_PER_MM * UNITS_PER_MM;
    const sliverRadiusMm = Math.min(MAX_SLIVER_RADIUS_MM, Math.max(weldMm, cleanMm * 0.25));
    const sliverRadiusUnits = sliverRadiusMm * UNITS_PER_MM;

    const kept = [];
    for (let i = 0; i < paths.length; i++) {
        const p = paths[i];
        if (!p || p.length < 3) continue;
        const absArea = Math.abs(signedAreaUnits(p));
        if (absArea < minUnits2) continue;

        if (sliverRadiusUnits > 1) {
            const perim = perimeterUnits(p);
            if (perim > 0 && (absArea / perim) < sliverRadiusUnits) {
                const testRing = p.slice();
                if (!ClipperLib.Clipper.Orientation(testRing)) testRing.reverse();
                const eroded = offsetRound(ClipperLib, [testRing], -sliverRadiusMm);
                if (!eroded || eroded.length === 0) continue;
            }
        }
        kept.push(p);
    }
    return kept;
}

function buildRectClipperPaths(ClipperLib, physWmm, physHmm) {
    const wU = Math.round(physWmm * UNITS_PER_MM);
    const hU = Math.round(physHmm * UNITS_PER_MM);
    const rect = [
        { X: 0, Y: 0 },
        { X: wU, Y: 0 },
        { X: wU, Y: hU },
        { X: 0, Y: hU }
    ];
    if (!ClipperLib.Clipper.Orientation(rect)) rect.reverse();
    return [rect];
}

function rawPolysToClipperUnion(ClipperLib, polys, toClipperX, toClipperY) {
    if (!polys || polys.length === 0) return [];
    const subj = [];
    for (let i = 0; i < polys.length; i++) {
        const src = polys[i];
        if (!src || src.length < 3) continue;
        const path = [];
        for (let j = 0; j < src.length; j++) {
            path.push({
                X: Math.round(src[j].x * toClipperX),
                Y: Math.round(src[j].y * toClipperY)
            });
        }
        if (Math.abs(signedAreaUnits(path)) < 1) continue;
        if (!ClipperLib.Clipper.Orientation(path)) path.reverse();
        subj.push(path);
    }
    if (subj.length === 0) return [];

    const cpr = new ClipperLib.Clipper();
    cpr.AddPaths(subj, ClipperLib.PolyType.ptSubject, true);
    const out = [];
    cpr.Execute(
        ClipperLib.ClipType.ctUnion,
        out,
        ClipperLib.PolyFillType.pftNonZero,
        ClipperLib.PolyFillType.pftNonZero
    );
    return out;
}

function execClip(ClipperLib, clipType, subjPaths, clipPaths, fillType = ClipperLib.PolyFillType.pftEvenOdd) {
    if (!subjPaths || subjPaths.length === 0) {
        if (clipType === ClipperLib.ClipType.ctUnion || clipType === ClipperLib.ClipType.ctXor) {
            return clipPaths ? clipPaths.map(p => p.slice()) : [];
        }
        return [];
    }
    if (!clipPaths || clipPaths.length === 0) {
        if (clipType === ClipperLib.ClipType.ctIntersection) return [];
        return subjPaths.map(p => p.slice());
    }

    const cpr = new ClipperLib.Clipper();
    cpr.AddPaths(subjPaths, ClipperLib.PolyType.ptSubject, true);
    cpr.AddPaths(clipPaths, ClipperLib.PolyType.ptClip, true);
    const out = [];
    cpr.Execute(clipType, out, fillType, fillType);
    return out;
}

function offsetRoundUnits(ClipperLib, paths, deltaUnits) {
    if (!paths || paths.length === 0 || Math.abs(deltaUnits) < 0.5) return paths || [];
    const arcTolUnits = ARC_TOLERANCE_MM * UNITS_PER_MM;
    const co = new ClipperLib.ClipperOffset(2.0, arcTolUnits);
    co.AddPaths(paths, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
    const out = [];
    co.Execute(out, deltaUnits);
    return out;
}

function offsetRound(ClipperLib, paths, deltaMm) {
    if (!paths || paths.length === 0 || Math.abs(deltaMm) < 1e-4) return paths || [];
    return offsetRoundUnits(ClipperLib, paths, deltaMm * UNITS_PER_MM);
}

// Seal 25-micron rounding slits on seams FIRST, then Clean (-cleanMm -> +cleanMm), then Weld (+weldMm -> -weldMm)
function cleanAndWeldPaths(ClipperLib, paths, cleanMm, weldMm) {
    let res = paths;
    if (!res || res.length === 0) return [];

    res = offsetRound(ClipperLib, res, +SEAM_SEAL_MM);
    res = offsetRound(ClipperLib, res, -SEAM_SEAL_MM);

    if (cleanMm > 0 && res.length > 0) {
        res = offsetRound(ClipperLib, res, -cleanMm);
        res = offsetRound(ClipperLib, res, +cleanMm);
    }
    if (weldMm > 0 && res.length > 0) {
        res = offsetRound(ClipperLib, res, +weldMm);
        res = offsetRound(ClipperLib, res, -weldMm);
    }
    if (res.length > 0) {
        res = simplifyClosedPathsRDP(res, SIMPLIFY_TOLERANCE_MM * UNITS_PER_MM);
        res = filterSmallContours(res);
    }
    return res;
}

function getSignatureTransform(cols, rows, physWmm, physHmm) {
    const hexWmm = physWmm / (cols * 2 + 1);
    const hexHmm = physHmm / (rows * 3 + 1);
    const lastR = rows - 1;
    const lastC = cols - 1;
    const gx = (Math.abs(lastR) % 2 === 0) ? (lastC * 2 + 1) : (lastC * 2 + 2);
    const gy = lastR * 3 + 2;

    const cxUnits = gx * hexWmm * UNITS_PER_MM;
    const cyUnits = gy * hexHmm * UNITS_PER_MM;

    const limX = (0.75 * hexWmm) / SIG_HALF_SPAN_X_MM;
    const limSlant = 1.50 / (SIG_HALF_SPAN_X_MM / hexWmm + SIG_HALF_SPAN_Y_MM / hexHmm);
    const sigScale = Math.min(1.0, limX, limSlant);

    return { cxUnits, cyUnits, sigScale };
}

// Build "AI" signature centered in bottom-right hexagon (1.0x original size on 3×6 and 4×8)
function buildSignatureClipperPaths(ClipperLib, cols, rows, physWmm, physHmm) {
    const { cxUnits, cyUnits, sigScale } = getSignatureTransform(cols, rows, physWmm, physHmm);

    const rawContours = SIGNATURE_AI_REL_MM.map(contour =>
        contour.map(([dxMm, dyMm]) => ({
            X: Math.round(cxUnits + dxMm * sigScale * UNITS_PER_MM),
            Y: Math.round(cyUnits + dyMm * sigScale * UNITS_PER_MM)
        }))
    );

    const cpr = new ClipperLib.Clipper();
    cpr.AddPaths(rawContours, ClipperLib.PolyType.ptSubject, true);
    const normalized = [];
    cpr.Execute(
        ClipperLib.ClipType.ctUnion,
        normalized,
        ClipperLib.PolyFillType.pftEvenOdd,
        ClipperLib.PolyFillType.pftEvenOdd
    );
    return normalized;
}

// Solid hole-free protective shield around "AI" (+1.0 mm) so scalpel cuts never enter or graze "AI"
function buildSignatureShieldPaths(ClipperLib, cols, rows, physWmm, physHmm, guardMm = SIGNATURE_GUARD_MM) {
    const { cxUnits, cyUnits, sigScale } = getSignatureTransform(cols, rows, physWmm, physHmm);

    const solidOuterContours = [SIGNATURE_AI_REL_MM[0], SIGNATURE_AI_REL_MM[2]].map(contour => {
        const p = contour.map(([dxMm, dyMm]) => ({
            X: Math.round(cxUnits + dxMm * sigScale * UNITS_PER_MM),
            Y: Math.round(cyUnits + dyMm * sigScale * UNITS_PER_MM)
        }));
        if (!ClipperLib.Clipper.Orientation(p)) p.reverse();
        return p;
    });

    const cpr = new ClipperLib.Clipper();
    cpr.AddPaths(solidOuterContours, ClipperLib.PolyType.ptSubject, true);
    const united = [];
    cpr.Execute(
        ClipperLib.ClipType.ctUnion,
        united,
        ClipperLib.PolyFillType.pftNonZero,
        ClipperLib.PolyFillType.pftNonZero
    );
    return offsetRound(ClipperLib, united, +Math.max(0.1, guardMm));
}

// ============================================================================
// PLAN B: AUTO-SCALPEL (INTERNAL WEEDING RELIEF CUTTER) & POLYTREE PIECES
// ============================================================================

const getNodeChilds = (n) => (typeof n.Childs === 'function' ? n.Childs() : (n.m_Childs || n.Childs || []));
const getNodeContour = (n) => (typeof n.Contour === 'function' ? n.Contour() : (n.m_polygon || n.Contour || []));
const isNodeHole = (n) => (typeof n.IsHole === 'function' ? n.IsHole() : Boolean(n.IsHole));

// Build deduplicated & smoothly chained analytical rhombus-edge cut network in Clipper coordinates
function buildComboCutNetwork(cols, rows, physWmm, physHmm, combo, isCropped = true, secondaryChkCombo = null) {
    if (!combo || combo.length < 3) return [];

    const hexWmm = physWmm / (cols * 2 + 1);
    const hexHmm = physHmm / (rows * 3 + 1);

    const vertexList = [];
    const vertexMap = new Map();
    const getVertexId = (vx, vy) => {
        const key = `${vx},${vy}`;
        let id = vertexMap.get(key);
        if (id === undefined) {
            id = vertexList.length;
            vertexList.push({
                vx,
                vy,
                xMm: vx * hexWmm,
                yMm: vy * hexHmm,
                X: Math.round(vx * hexWmm * UNITS_PER_MM),
                Y: Math.round(vy * hexHmm * UNITS_PER_MM)
            });
            vertexMap.set(key, id);
        }
        return id;
    };

    const edgeMap = new Map();
    const addRhombusEdges = (hexId, dir, secDir, inCluster, pts) => {
        for (let k = 0; k < 4; k++) {
            const a = pts[k];
            const b = pts[(k + 1) % 4];
            const idA = getVertexId(a[0], a[1]);
            const idB = getVertexId(b[0], b[1]);
            const v1 = Math.min(idA, idB);
            const v2 = Math.max(idA, idB);
            const eKey = `${v1}|${v2}`;
            let rec = edgeMap.get(eKey);
            if (!rec) {
                rec = { v1, v2, owners: [] };
                edgeMap.set(eKey, rec);
            }
            rec.owners.push({ hexId, dir, secDir, inCluster });
        }
    };

    const dTop = combo[0], dLeft = combo[1], dRight = combo[2];
    const sTop = secondaryChkCombo ? secondaryChkCombo[0] : null;
    const sLeft = secondaryChkCombo ? secondaryChkCombo[1] : null;
    const sRight = secondaryChkCombo ? secondaryChkCombo[2] : null;

    for (let r = -2; r <= rows + 2; r++) {
        for (let c = -2; c <= cols + 2; c++) {
            const gx = (Math.abs(r) % 2 === 0) ? (c * 2 + 1) : (c * 2 + 2);
            const gy = r * 3 + 2;
            const hexId = `${r},${c}`;
            const inCluster = (r >= 0 && r < rows && c >= 0 && c < cols);

            addRhombusEdges(hexId, dTop, sTop, inCluster, [
                [gx, gy], [gx - 1, gy - 1], [gx, gy - 2], [gx + 1, gy - 1]
            ]);
            addRhombusEdges(hexId, dLeft, sLeft, inCluster, [
                [gx, gy], [gx, gy + 2], [gx - 1, gy + 1], [gx - 1, gy - 1]
            ]);
            addRhombusEdges(hexId, dRight, sRight, inCluster, [
                [gx, gy], [gx + 1, gy - 1], [gx + 1, gy + 1], [gx, gy + 2]
            ]);
        }
    }

    const activeSegments = [];
    const vertAdj = Array.from({ length: vertexList.length }, () => []);

    for (const rec of edgeMap.values()) {
        if (rec.owners.length !== 2) continue;
        const o1 = rec.owners[0];
        const o2 = rec.owners[1];

        if (isCropped && (!o1.inCluster || !o2.inCluster)) continue;

        const p1 = vertexList[rec.v1];
        const p2 = vertexList[rec.v2];
        const dvx = p2.vx - p1.vx;
        const dvy = p2.vy - p1.vy;
        const ed = (dvx === 0) ? '3' : ((dvx * dvy < 0) ? '1' : '2');

        const sameHex = (o1.hexId === o2.hexId);
        const d1 = o1.dir;
        const d2 = o2.dir;

        let shouldCut = false;
        if (sameHex) {
            shouldCut = (d1 !== d2);
            if (!shouldCut && o1.secDir && o2.secDir && o1.secDir !== o2.secDir) {
                if (!(d1 === ed && d2 === ed)) shouldCut = true;
            }
        } else {
            shouldCut = !(d1 === ed && d2 === ed);
        }

        if (shouldCut) {
            const segIdx = activeSegments.length;
            activeSegments.push({ v1: rec.v1, v2: rec.v2 });
            vertAdj[rec.v1].push({ segIdx, other: rec.v2 });
            vertAdj[rec.v2].push({ segIdx, other: rec.v1 });
        }
    }

    const usedSeg = new Uint8Array(activeSegments.length);
    const chains = [];

    const unitVec = (fromId, toId) => {
        const a = vertexList[fromId];
        const b = vertexList[toId];
        const dx = b.xMm - a.xMm;
        const dy = b.yMm - a.yMm;
        const len = Math.hypot(dx, dy) || 1;
        return { x: dx / len, y: dy / len };
    };

    for (let s = 0; s < activeSegments.length; s++) {
        if (usedSeg[s]) continue;
        usedSeg[s] = 1;

        const chainIds = [activeSegments[s].v1, activeSegments[s].v2];
        const inChain = new Set(chainIds);

        while (true) {
            const tail = chainIds[chainIds.length - 1];
            const prev = chainIds[chainIds.length - 2];
            const inDir = unitVec(prev, tail);
            let bestCand = null;
            let bestCos = CUT_CHAIN_COS_MIN;

            const neighbors = vertAdj[tail];
            for (let i = 0; i < neighbors.length; i++) {
                const nb = neighbors[i];
                if (usedSeg[nb.segIdx] || inChain.has(nb.other)) continue;
                const outDir = unitVec(tail, nb.other);
                const cosA = inDir.x * outDir.x + inDir.y * outDir.y;
                if (cosA > bestCos) {
                    bestCos = cosA;
                    bestCand = nb;
                }
            }
            if (!bestCand) break;
            usedSeg[bestCand.segIdx] = 1;
            chainIds.push(bestCand.other);
            inChain.add(bestCand.other);
        }

        while (true) {
            const head = chainIds[0];
            const second = chainIds[1];
            const backDir = unitVec(second, head);
            let bestCand = null;
            let bestCos = CUT_CHAIN_COS_MIN;

            const neighbors = vertAdj[head];
            for (let i = 0; i < neighbors.length; i++) {
                const nb = neighbors[i];
                if (usedSeg[nb.segIdx] || inChain.has(nb.other)) continue;
                const outDir = unitVec(head, nb.other);
                const cosA = backDir.x * outDir.x + backDir.y * outDir.y;
                if (cosA > bestCos) {
                    bestCos = cosA;
                    bestCand = nb;
                }
            }
            if (!bestCand) break;
            usedSeg[bestCand.segIdx] = 1;
            chainIds.unshift(bestCand.other);
            inChain.add(bestCand.other);
        }

        const pts = chainIds.map(id => ({ X: vertexList[id].X, Y: vertexList[id].Y }));
        chains.push({ pts, bbox: getPathBBox(pts) });
    }

    return chains;
}

function clipOpenLinesInsidePolys(ClipperLib, openPaths, clipPolys) {
    if (!openPaths || openPaths.length === 0 || !clipPolys || clipPolys.length === 0) return [];
    const cpr = new ClipperLib.Clipper();
    cpr.AddPaths(openPaths, ClipperLib.PolyType.ptSubject, false);
    cpr.AddPaths(clipPolys, ClipperLib.PolyType.ptClip, true);

    const polyTree = new ClipperLib.PolyTree();
    cpr.Execute(
        ClipperLib.ClipType.ctIntersection,
        polyTree,
        ClipperLib.PolyFillType.pftEvenOdd,
        ClipperLib.PolyFillType.pftEvenOdd
    );
    return ClipperLib.Clipper.OpenPathsFromPolyTree(polyTree) || [];
}

function pointToContourDistSq(pt, contour) {
    let minSq = Infinity;
    const px = pt.X, py = pt.Y;
    for (let i = 0, j = contour.length - 1; i < contour.length; j = i++) {
        const dSq = pointToSegmentDistSq(px, py, contour[j].X, contour[j].Y, contour[i].X, contour[i].Y);
        if (dSq < minSq) minSq = dSq;
    }
    return minSq;
}

function findTouchedBoundaryIdx(pt, boundaries, maxDistSq) {
    let bestIdx = -1;
    let bestSq = maxDistSq;
    for (let b = 0; b < boundaries.length; b++) {
        const dSq = pointToContourDistSq(pt, boundaries[b]);
        if (dSq <= bestSq) {
            bestSq = dSq;
            bestIdx = b;
        }
    }
    return bestIdx;
}

function sampleContourAnchorPoints(contour, maxVertices = 48) {
    const anchors = [];
    const subStepUnits = 3.0 * UNITS_PER_MM;
    const stride = Math.max(1, Math.floor(contour.length / maxVertices));

    for (let i = 0; i < contour.length; i++) {
        const a = contour[i];
        const b = contour[(i + 1) % contour.length];
        if (i % stride === 0) anchors.push(a);

        const segLen = Math.hypot(b.X - a.X, b.Y - a.Y);
        if (segLen > subStepUnits * 1.4) {
            const steps = Math.min(16, Math.ceil(segLen / subStepUnits));
            for (let k = 1; k < steps; k++) {
                const t = k / steps;
                anchors.push({
                    X: Math.round(a.X + (b.X - a.X) * t),
                    Y: Math.round(a.Y + (b.Y - a.Y) * t)
                });
            }
        }
    }
    return anchors.length > 0 ? anchors : contour.slice(0, 1);
}

// Extract isolated connected weeding pieces (outer contour + direct hole contours) from PolyTree
function extractWeedingPieces(ClipperLib, layerPaths) {
    if (!layerPaths || layerPaths.length === 0) return [];
    const cpr = new ClipperLib.Clipper();
    cpr.AddPaths(layerPaths, ClipperLib.PolyType.ptSubject, true);
    const polyTree = new ClipperLib.PolyTree();
    cpr.Execute(
        ClipperLib.ClipType.ctUnion,
        polyTree,
        ClipperLib.PolyFillType.pftEvenOdd,
        ClipperLib.PolyFillType.pftEvenOdd
    );

    const pieces = [];
    const visitNode = (node) => {
        const childs = getNodeChilds(node);
        if (!isNodeHole(node)) {
            const rawOuter = getNodeContour(node);
            if (rawOuter && rawOuter.length >= 3) {
                const outer = rawOuter.slice();
                if (!ClipperLib.Clipper.Orientation(outer)) outer.reverse();

                const holes = [];
                for (let i = 0; i < childs.length; i++) {
                    const holeNode = childs[i];
                    const rawHole = getNodeContour(holeNode);
                    if (rawHole && rawHole.length >= 3) {
                        const hole = rawHole.slice();
                        if (ClipperLib.Clipper.Orientation(hole)) hole.reverse();
                        holes.push(hole);
                    }
                    // Grandchildren inside a hole are independent nested outer weeding pieces
                    const grandChilds = getNodeChilds(holeNode);
                    for (let g = 0; g < grandChilds.length; g++) {
                        visitNode(grandChilds[g]);
                    }
                }
                pieces.push({ outer, holes });
                return;
            }
        }
        for (let i = 0; i < childs.length; i++) {
            visitNode(childs[i]);
        }
    };

    visitNode(polyTree);
    return pieces;
}

// Build all internal single-pass scalpel cuts for a finished stencil layer
function buildLayerScalpelCuts(
    ClipperLib,
    layerPaths,
    cutNetworkChains,
    sigShieldPaths,
    {
        insetMm = DEFAULT_SCALPEL_INSET_MM,
        minAreaMm2 = DEFAULT_SCALPEL_MIN_AREA_MM2,
        minSpanMm = DEFAULT_SCALPEL_MIN_SPAN_MM,
        minCutMm = DEFAULT_SCALPEL_MIN_CUT_MM
    } = {}
) {
    if (!layerPaths || layerPaths.length === 0) return [];

    const pieces = extractWeedingPieces(ClipperLib, layerPaths);
    if (pieces.length === 0) return [];

    const effectiveInsetUnits = Math.max(1, Math.round(Math.max(0, insetMm) * UNITS_PER_MM));
    const minCutUnits = Math.max(0.2, minCutMm) * UNITS_PER_MM;
    const ringMinCutUnits = Math.min(minCutUnits, RING_MIN_CUT_MM * UNITS_PER_MM);
    const touchTolUnits = effectiveInsetUnits + Math.max(10, Math.ceil(0.06 * UNITS_PER_MM));
    const touchTolSq = touchTolUnits * touchTolUnits;
    const simpEpsUnits = SIMPLIFY_TOLERANCE_MM * UNITS_PER_MM;

    const sigShieldBBox = (sigShieldPaths && sigShieldPaths.length > 0)
        ? getPathsBBox(sigShieldPaths)
        : null;

    const allCuts = [];

    for (let pIdx = 0; pIdx < pieces.length; pIdx++) {
        const { outer, holes } = pieces[pIdx];
        const holeCount = holes.length;

        let netAreaUnits2 = Math.abs(signedAreaUnits(outer));
        for (let h = 0; h < holeCount; h++) {
            netAreaUnits2 -= Math.abs(signedAreaUnits(holes[h]));
        }
        const netAreaMm2 = netAreaUnits2 / (UNITS_PER_MM * UNITS_PER_MM);

        const outerBBox = getPathBBox(outer);
        const spanXmm = (outerBBox.maxX - outerBBox.minX) / UNITS_PER_MM;
        const spanYmm = (outerBBox.maxY - outerBBox.minY) / UNITS_PER_MM;
        const diagSpanMm = Math.hypot(spanXmm, spanYmm);

        if (holeCount === 0 && netAreaMm2 < minAreaMm2 && diagSpanMm < minSpanMm) {
            continue;
        }

        const pieceContours = [outer, ...holes];
        let erodedPiece = offsetRoundUnits(ClipperLib, pieceContours, -effectiveInsetUnits);
        if (!erodedPiece || erodedPiece.length === 0) continue;

        if (sigShieldBBox && bboxesOverlap(outerBBox, sigShieldBBox)) {
            erodedPiece = execClip(ClipperLib, ClipperLib.ClipType.ctDifference, erodedPiece, sigShieldPaths);
            if (!erodedPiece || erodedPiece.length === 0) continue;
        }

        const candidateOpenPaths = [];
        for (let c = 0; c < cutNetworkChains.length; c++) {
            if (bboxesOverlap(outerBBox, cutNetworkChains[c].bbox)) {
                candidateOpenPaths.push(cutNetworkChains[c].pts);
            }
        }

        const rawClipped = clipOpenLinesInsidePolys(ClipperLib, candidateOpenPaths, erodedPiece);
        const pieceCuts = [];

        if (holeCount === 0) {
            for (let i = 0; i < rawClipped.length; i++) {
                const seg = simplifyOpenPathRDP(rawClipped[i], simpEpsUnits);
                if (seg.length >= 2 && openPathLengthUnits(seg) >= minCutUnits) {
                    pieceCuts.push(seg);
                }
            }
            for (let i = 0; i < pieceCuts.length; i++) allCuts.push(pieceCuts[i]);
            continue;
        }

        // Piece has internal mask island(s) ("бублик"): track boundary connectivity via Union-Find
        const boundaries = [outer, ...holes];
        const parent = boundaries.map((_, idx) => idx);
        const find = (x) => {
            while (parent[x] !== x) {
                parent[x] = parent[parent[x]];
                x = parent[x];
            }
            return x;
        };
        const unite = (a, b) => {
            const ra = find(a), rb = find(b);
            if (ra !== rb) parent[ra] = rb;
        };

        for (let i = 0; i < rawClipped.length; i++) {
            const seg = simplifyOpenPathRDP(rawClipped[i], simpEpsUnits);
            if (seg.length < 2) continue;
            const lenU = openPathLengthUnits(seg);

            const bStart = findTouchedBoundaryIdx(seg[0], boundaries, touchTolSq);
            const bEnd = findTouchedBoundaryIdx(seg[seg.length - 1], boundaries, touchTolSq);
            const bridgesDistinctBoundaries = (bStart !== -1 && bEnd !== -1 && find(bStart) !== find(bEnd));

            if (lenU >= minCutUnits || (bridgesDistinctBoundaries && lenU >= ringMinCutUnits)) {
                pieceCuts.push(seg);
                if (bStart !== -1 && bEnd !== -1 && bStart !== bEnd) {
                    unite(bStart, bEnd);
                }
            }
        }

        let hasUnfreedHoles = false;
        for (let b = 1; b < boundaries.length; b++) {
            if (find(b) !== find(0)) {
                hasUnfreedHoles = true;
                break;
            }
        }

        if (hasUnfreedHoles) {
            const sampledAnchors = boundaries.map(cnt => sampleContourAnchorPoints(cnt));
            const abandoned = new Uint8Array(boundaries.length);

            while (true) {
                const unfreed = [];
                const freed = [];
                for (let b = 0; b < boundaries.length; b++) {
                    if (find(b) === find(0)) freed.push(b);
                    else if (!abandoned[b]) unfreed.push(b);
                }
                if (unfreed.length === 0) break;

                const bridgeCandidates = [];
                for (let u = 0; u < unfreed.length; u++) {
                    const uIdx = unfreed[u];
                    const uPts = sampledAnchors[uIdx];
                    const topForHole = [];

                    for (let f = 0; f < freed.length; f++) {
                        const fIdx = freed[f];
                        const fPts = sampledAnchors[fIdx];

                        for (let i = 0; i < uPts.length; i++) {
                            const pu = uPts[i];
                            for (let j = 0; j < fPts.length; j++) {
                                const pf = fPts[j];
                                const dx = pf.X - pu.X;
                                const dy = pf.Y - pu.Y;
                                const dSq = dx * dx + dy * dy;
                                if (topForHole.length < 6) {
                                    topForHole.push({ uIdx, pu, pf, dSq });
                                    topForHole.sort((x, y) => x.dSq - y.dSq);
                                } else if (dSq < topForHole[5].dSq) {
                                    topForHole[5] = { uIdx, pu, pf, dSq };
                                    topForHole.sort((x, y) => x.dSq - y.dSq);
                                }
                            }
                        }
                    }
                    for (let k = 0; k < topForHole.length; k++) bridgeCandidates.push(topForHole[k]);
                }

                if (bridgeCandidates.length === 0) break;
                bridgeCandidates.sort((x, y) => x.dSq - y.dSq);

                let bridgedAny = false;
                const targetHole = bridgeCandidates[0].uIdx;

                for (let c = 0; c < bridgeCandidates.length; c++) {
                    const cand = bridgeCandidates[c];
                    if (find(cand.uIdx) === find(0)) continue;

                    const clippedBridge = clipOpenLinesInsidePolys(
                        ClipperLib,
                        [[cand.pu, cand.pf]],
                        erodedPiece
                    );

                    for (let s = 0; s < clippedBridge.length; s++) {
                        const seg = simplifyOpenPathRDP(clippedBridge[s], simpEpsUnits);
                        if (seg.length < 2 || openPathLengthUnits(seg) < ringMinCutUnits) continue;

                        const b1 = findTouchedBoundaryIdx(seg[0], boundaries, touchTolSq);
                        const b2 = findTouchedBoundaryIdx(seg[seg.length - 1], boundaries, touchTolSq);
                        if (b1 !== -1 && b2 !== -1 && ((find(b1) === find(0)) !== (find(b2) === find(0)))) {
                            pieceCuts.push(seg);
                            unite(b1, b2);
                            bridgedAny = true;
                            break;
                        }
                    }
                    if (bridgedAny) break;
                }

                if (!bridgedAny) {
                    abandoned[targetHole] = 1;
                }
            }
        }

        for (let i = 0; i < pieceCuts.length; i++) allCuts.push(pieceCuts[i]);
    }

    return allCuts;
}

// ============================================================================
// SVG SERIALIZATION HELPERS (SAFE PER-ISLAND PATHS FOR ADOBE ILLUSTRATOR)
// ============================================================================

function ringToSvgSubpathD(ring, toSvgPt) {
    let d = `M ${(ring[0].X * toSvgPt).toFixed(2)},${(ring[0].Y * toSvgPt).toFixed(2)}`;
    for (let j = 1; j < ring.length; j++) {
        d += ` L ${(ring[j].X * toSvgPt).toFixed(2)},${(ring[j].Y * toSvgPt).toFixed(2)}`;
    }
    return `${d} Z`;
}

function pieceToSvgPathTag(piece, fillHex, toSvgPt, indent, epsUnits) {
    const outer = simplifyClosedPolygonRDP(piece.outer, epsUnits) || piece.outer;
    if (!outer || outer.length < 3) return '';

    const dParts = [ringToSvgSubpathD(outer, toSvgPt)];
    let hasHoles = false;

    for (let h = 0; h < piece.holes.length; h++) {
        const hole = simplifyClosedPolygonRDP(piece.holes[h], epsUnits) || piece.holes[h];
        if (hole && hole.length >= 3) {
            dParts.push(ringToSvgSubpathD(hole, toSvgPt));
            hasHoles = true;
        }
    }

    const ruleAttr = hasHoles ? ' fill-rule="evenodd"' : '';
    return `${indent}<path fill="${fillHex}"${ruleAttr} d="${dParts.join(' ')}" />\n`;
}

// Emit each connected piece as its own <path> so Illustrator never hits the 32,000-anchor cap
function clipperPathsToSvgGroup(ClipperLib, groupId, fillHex, paths, toSvgPt, indent = '  ', hidden = false) {
    const styleAttr = hidden ? ' style="display:none"' : '';
    if (!paths || paths.length === 0) {
        return `${indent}<g id="${groupId}"${styleAttr}></g>\n`;
    }

    const pieces = extractWeedingPieces(ClipperLib, paths);
    const epsUnits = SIMPLIFY_TOLERANCE_MM * UNITS_PER_MM;

    let s = `${indent}<g id="${groupId}"${styleAttr}>\n`;
    for (let i = 0; i < pieces.length; i++) {
        s += pieceToSvgPathTag(pieces[i], fillHex, toSvgPt, `${indent}  `, epsUnits);
    }
    s += `${indent}</g>\n`;
    return s;
}

// Emit grouped per-island fills (<g id="..._Fill">) + optional single-pass open cuts (<g id="..._Cuts">)
function clipperLayerWithCutsToSvgGroup(ClipperLib, groupId, fillHex, fillPaths, cutPaths, toSvgPt, indent = '  ', hidden = false) {
    const styleAttr = hidden ? ' style="display:none"' : '';
    if (!fillPaths || fillPaths.length === 0) {
        return `${indent}<g id="${groupId}"${styleAttr}></g>\n`;
    }

    const pieces = extractWeedingPieces(ClipperLib, fillPaths);
    if (pieces.length === 0) {
        return `${indent}<g id="${groupId}"${styleAttr}></g>\n`;
    }

    const epsUnits = SIMPLIFY_TOLERANCE_MM * UNITS_PER_MM;
    const hasCuts = Boolean(cutPaths && cutPaths.length > 0);

    let s = `${indent}<g id="${groupId}"${styleAttr}>\n`;
    s += `${indent}  <g id="${groupId}_Fill">\n`;
    for (let i = 0; i < pieces.length; i++) {
        s += pieceToSvgPathTag(pieces[i], fillHex, toSvgPt, `${indent}    `, epsUnits);
    }
    s += `${indent}  </g>\n`;

    if (hasCuts) {
        s += `${indent}  <g id="${groupId}_Cuts">\n`;
        for (let i = 0; i < cutPaths.length; i++) {
            const cp = cutPaths[i];
            if (!cp || cp.length < 2) continue;
            let dCut = `M ${(cp[0].X * toSvgPt).toFixed(2)},${(cp[0].Y * toSvgPt).toFixed(2)}`;
            for (let j = 1; j < cp.length; j++) {
                dCut += ` L ${(cp[j].X * toSvgPt).toFixed(2)},${(cp[j].Y * toSvgPt).toFixed(2)}`;
            }
            s += `${indent}    <path fill="none" stroke="#EC008C" stroke-width="0.25" stroke-linecap="round" stroke-linejoin="round" d="${dCut}" />\n`;
        }
        s += `${indent}  </g>\n`;
    }

    s += `${indent}</g>\n`;
    return s;
}

// Core Clipper Geometry Pipeline:
// 1. Seam-Seal (0.025mm) + Clean (1.33mm) + Weld (0.333mm) + RDP (0.015mm) in 234.0 × 292.5 mm space
// 2. Boolean Algebra (CNT or CHK, respecting showOnWhite / showOnBlack toggles)
// 3. Post-Boolean Clean/Weld on Gray + crisp Boundary Crop + Grazing Sliver Filter
// 4. Independent XOR ("Exclude") with Signature "AI" on Gray and Black
// 5. Plan B Auto-Scalpel: internal single-pass open cuts inside complex/large pieces & closed rings
export async function computeProcessedMonoGeometry({
    cols,
    rows,
    cvsW,
    cvsH,
    bgPolys = null,
    isCropped = true,
    hexPolys = [],
    blackPolys = [],
    grayOrigPolys = [],
    grayNegPolys = [],
    blackCombo = null,
    grayCombo = null,
    bgCombo = null,
    grayRenderMode = 'continuous',
    isBlackEnabled = true,
    isGrayEnabled = true,
    showOnWhite = true,
    showOnBlack = true,
    cleanMm = 1.33,
    weldMm = 0.333,
    enableSignature = true,
    enableScalpel = true,
    scalpelInsetMm = DEFAULT_SCALPEL_INSET_MM,
    scalpelMinAreaMm2 = DEFAULT_SCALPEL_MIN_AREA_MM2,
    scalpelMinSpanMm = DEFAULT_SCALPEL_MIN_SPAN_MM,
    scalpelMinCutMm = DEFAULT_SCALPEL_MIN_CUT_MM
}) {
    const ClipperLib = await ensureClipperLoaded();
    const scaleCtx = getScaleContext(cvsW, cvsH);
    const { physWmm, physHmm, toClipperX, toClipperY } = scaleCtx;
    const CT = ClipperLib.ClipType;

    const hexClipPaths = isCropped
        ? rawPolysToClipperUnion(ClipperLib, hexPolys, toClipperX, toClipperY)
        : null;
    const cropBoundaryPaths = isCropped
        ? hexClipPaths
        : buildRectClipperPaths(ClipperLib, physWmm, physHmm);

    // 1. Pre-Boolean Union -> Seam-Seal -> Clean -> Weld -> RDP
    let blackPaths = isBlackEnabled
        ? cleanAndWeldPaths(ClipperLib, rawPolysToClipperUnion(ClipperLib, blackPolys, toClipperX, toClipperY), cleanMm, weldMm)
        : [];

    let bgPaths = (isGrayEnabled && bgPolys)
        ? cleanAndWeldPaths(ClipperLib, rawPolysToClipperUnion(ClipperLib, bgPolys, toClipperX, toClipperY), cleanMm, weldMm)
        : [];

    let grayFinalPaths = [];
    if (isGrayEnabled && (showOnWhite || showOnBlack)) {
        const grayOrigPaths = cleanAndWeldPaths(
            ClipperLib,
            rawPolysToClipperUnion(ClipperLib, grayOrigPolys, toClipperX, toClipperY),
            cleanMm,
            weldMm
        );

        // 2. Boolean Algebra
        if (!isBlackEnabled) {
            grayFinalPaths = showOnWhite ? grayOrigPaths : [];
        } else if (grayRenderMode === 'checkered') {
            if (showOnWhite && showOnBlack) {
                grayFinalPaths = execClip(ClipperLib, CT.ctXor, grayOrigPaths, blackPaths);
            } else if (showOnWhite) {
                grayFinalPaths = execClip(ClipperLib, CT.ctDifference, grayOrigPaths, blackPaths);
            } else if (showOnBlack) {
                grayFinalPaths = execClip(ClipperLib, CT.ctDifference, blackPaths, grayOrigPaths);
            }
        } else {
            const grayOnWhitePaths = showOnWhite
                ? execClip(ClipperLib, CT.ctDifference, grayOrigPaths, blackPaths)
                : [];
            let grayOnBlackPaths = [];
            if (showOnBlack) {
                const grayNegPaths = cleanAndWeldPaths(
                    ClipperLib,
                    rawPolysToClipperUnion(ClipperLib, grayNegPolys, toClipperX, toClipperY),
                    cleanMm,
                    weldMm
                );
                grayOnBlackPaths = execClip(ClipperLib, CT.ctIntersection, grayNegPaths, blackPaths);
            }
            grayFinalPaths = execClip(ClipperLib, CT.ctUnion, grayOnWhitePaths, grayOnBlackPaths);
        }

        // 3. Post-Boolean Seam-Seal -> Clean -> Weld -> RDP on Gray
        grayFinalPaths = cleanAndWeldPaths(ClipperLib, grayFinalPaths, cleanMm, weldMm);
    }

    // Crisp crop to Hexagon cluster (or 234×292.5mm rectangle) + Grazing Sliver Filter
    if (cropBoundaryPaths && cropBoundaryPaths.length > 0) {
        if (blackPaths.length > 0) {
            blackPaths = filterPostCropSlivers(
                ClipperLib,
                execClip(ClipperLib, CT.ctIntersection, blackPaths, cropBoundaryPaths),
                cleanMm,
                weldMm
            );
        }
        if (grayFinalPaths.length > 0) {
            grayFinalPaths = filterPostCropSlivers(
                ClipperLib,
                execClip(ClipperLib, CT.ctIntersection, grayFinalPaths, cropBoundaryPaths),
                cleanMm,
                weldMm
            );
        }
        if (bgPaths.length > 0) {
            bgPaths = filterPostCropSlivers(
                ClipperLib,
                execClip(ClipperLib, CT.ctIntersection, bgPaths, cropBoundaryPaths),
                cleanMm,
                weldMm
            );
        }
    }

    // 4. Independent XOR ("Exclude") with Signature "AI" on Gray and Black
    if (enableSignature) {
        const sigPaths = buildSignatureClipperPaths(ClipperLib, cols, rows, physWmm, physHmm);
        if (isBlackEnabled) {
            blackPaths = execClip(ClipperLib, CT.ctXor, blackPaths, sigPaths);
        }
        if (isGrayEnabled) {
            grayFinalPaths = execClip(ClipperLib, CT.ctXor, grayFinalPaths, sigPaths);
        }
    }

    // 5. Plan B Auto-Scalpel: internal single-pass relief cuts strictly inside weeding windows
    let blackCuts = [];
    let grayCuts = [];
    let bgCuts = [];

    if (enableScalpel) {
        const sigShieldPaths = enableSignature
            ? buildSignatureShieldPaths(ClipperLib, cols, rows, physWmm, physHmm, SIGNATURE_GUARD_MM)
            : [];
        const scalpelParams = {
            insetMm: scalpelInsetMm,
            minAreaMm2: scalpelMinAreaMm2,
            minSpanMm: scalpelMinSpanMm,
            minCutMm: scalpelMinCutMm
        };

        if (isBlackEnabled && blackPaths.length > 0 && blackCombo) {
            const blackCutChains = buildComboCutNetwork(cols, rows, physWmm, physHmm, blackCombo, isCropped);
            blackCuts = buildLayerScalpelCuts(ClipperLib, blackPaths, blackCutChains, sigShieldPaths, scalpelParams);
        }

        if (isGrayEnabled && grayFinalPaths.length > 0 && grayCombo) {
            const chkSecondary = (grayRenderMode === 'checkered' && isBlackEnabled && showOnBlack) ? blackCombo : null;
            const grayCutChains = buildComboCutNetwork(cols, rows, physWmm, physHmm, grayCombo, isCropped, chkSecondary);
            grayCuts = buildLayerScalpelCuts(ClipperLib, grayFinalPaths, grayCutChains, sigShieldPaths, scalpelParams);
        }

        if (isGrayEnabled && bgPaths.length > 0 && bgCombo) {
            const bgCutChains = buildComboCutNetwork(cols, rows, physWmm, physHmm, bgCombo, isCropped);
            bgCuts = buildLayerScalpelCuts(ClipperLib, bgPaths, bgCutChains, [], scalpelParams);
        }
    }

    return {
        ClipperLib,
        ...scaleCtx,
        hexClipPaths,
        bgPaths,
        bgCuts,
        blackPaths,
        blackCuts,
        grayFinalPaths,
        grayCuts
    };
}

export async function buildProcessedMonoSvg(options) {
    const {
        rootSvgId,
        bgPolys = null,
        isCropped = true,
        grayRenderMode = 'continuous',
        isBlackEnabled = true,
        isGrayEnabled = true,
        cleanMm = 1.33,
        weldMm = 0.333,
        enableScalpel = true,
        scalpelInsetMm = DEFAULT_SCALPEL_INSET_MM,
        appVersion = 'v2.2'
    } = options;

    const geom = await computeProcessedMonoGeometry(options);
    const {
        ClipperLib,
        physWmm,
        physHmm,
        toSvgPt,
        svgW,
        svgH,
        hexClipPaths,
        bgPaths,
        bgCuts,
        blackPaths,
        blackCuts,
        grayFinalPaths,
        grayCuts
    } = geom;

    const scalpelMeta = enableScalpel ? `ON (inset ${scalpelInsetMm}mm)` : 'OFF';
    const metaComment = `<!-- Iso-Xylography ${appVersion} | Window: ${physWmm}x${physHmm}mm | Clean: ${cleanMm}mm | Weld: ${weldMm}mm | Scalpel: ${scalpelMeta} | Mode: ${grayRenderMode === 'checkered' ? 'CHK' : 'CNT'} -->\n`;

    let svgStr = metaComment;
    svgStr += `<svg version="1.1" id="${rootSvgId}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgW.toFixed(2)} ${svgH.toFixed(2)}">\n`;

    if (isGrayEnabled && bgPolys) {
        svgStr += clipperLayerWithCutsToSvgGroup(ClipperLib, 'Background_Layer', '#000000', bgPaths, bgCuts, toSvgPt, '  ');
    }
    if (isCropped && hexClipPaths) {
        svgStr += clipperPathsToSvgGroup(ClipperLib, 'Layer_Hexagons', '#FFFFFF', hexClipPaths, toSvgPt, '  ');
    }
    if (isBlackEnabled) {
        svgStr += clipperLayerWithCutsToSvgGroup(ClipperLib, 'Layer_Black', '#000000', blackPaths, blackCuts, toSvgPt, '  ');
    }
    if (isGrayEnabled) {
        svgStr += clipperLayerWithCutsToSvgGroup(ClipperLib, 'Layer_Gray', '#7f7f7f', grayFinalPaths, grayCuts, toSvgPt, '  ');
    }

    svgStr += `</svg>`;
    return svgStr;
}