import { clipPolygon, generateSmoothPolyline, getPolygonArea, drawPolysArray } from './core/math.js';
import { COLOR_SEQUENCE, rgbToHsl, hslToRgb, getShiftedColors, getRGB, decomposeColor } from './core/color.js';
import { ensureClipperLoaded, buildProcessedMonoSvg } from './core/stencil.js';

const APP_VERSION = 'v2.2';
const appState = { svgOutput: '', currentMode: 'mono', lastMonoData: null };

const PATTERNS = {
    '1_odd':   { type: 'D', phase: 'edges' }, '1_even':  { type: 'D', phase: 'center' }, '1i_odd':  { type: 'D', phase: 'quarters' }, '1i_even': { type: 'D', phase: 'all' },
    '2_odd':   { type: 'A', phase: 'edges' }, '2_even':  { type: 'A', phase: 'center' }, '2i_odd':  { type: 'A', phase: 'quarters' }, '2i_even': { type: 'A', phase: 'all' },
    '3_odd':   { type: 'V', phase: 'edges' }, '3_even':  { type: 'V', phase: 'center' }, '3i_odd':  { type: 'V', phase: 'quarters' }, '3i_even': { type: 'V', phase: 'all' }
};

const MODE_TO_LETTER = { 'i_odd': 'A', 'i_even': 'B', 'odd': 'C', 'even': 'D' };
const LETTER_TO_MODE = { 'A': 'i_odd', 'B': 'i_even', 'C': 'odd', 'D': 'even' };
const MIRROR_MODE_MAP = { 'A': 'B', 'B': 'A', 'C': 'D', 'D': 'C' };
const SWAP_12 = { '1': '2', '2': '1', '3': '3' };
const BASIC_6_COMBOS = new Set(['123', '132', '213', '231', '312', '321']);

// --- APPROVED MIRROR BACKGROUND FORMULA (A <-> B, C <-> D) ---
const BG_FORMULA_TABLES = {
    Mirror: {
        '112': '212', '132': '213', '212': '112', '213': '132', '311': '322',
        '312': '321', '313': '332', '321': '312', '322': '311', '332': '313'
    }
};

function getMirrorCombo(combo) {
    if (BG_FORMULA_TABLES.Mirror[combo]) return BG_FORMULA_TABLES.Mirror[combo];
    return `${SWAP_12[combo[0]]}${SWAP_12[combo[2]]}${SWAP_12[combo[1]]}`;
}

function getMirrorBackgroundForGray(gm, gc) {
    const bgMode = MIRROR_MODE_MAP[gm] || 'B';
    const bgCombo = getMirrorCombo(gc);
    const primary = {
        index: 1,
        formula: 'Mirror',
        mode: bgMode,
        combo: bgCombo,
        key: `${bgMode}-${bgCombo}`,
        code: `${bgMode}${bgCombo}`,
        layerId: 'Background_Layer'
    };
    return { primary, all: [primary] };
}

// --- DOM REFERENCES ---
const imageInput = document.getElementById('imageInput');
const uploadMenuBtn = document.getElementById('uploadMenuBtn');
const uploadDropdown = document.getElementById('uploadDropdown');

const mainCanvas = document.getElementById('mainCanvas');
const ctxOut = mainCanvas.getContext('2d');
const hiddenCanvas = document.createElement('canvas');
const ctxHidden = hiddenCanvas.getContext('2d', { willReadFrequently: true });
const tempCanvas = document.createElement('canvas');
const ctxTemp = tempCanvas.getContext('2d');

let sourceImage = new Image();
let loadedImageId = 0;

// --- APP INITIALIZATION ---
function initApp() {
    populateCustomCombos();
    updatePaletteUI(0);
    ensureClipperLoaded().catch(() => {});
    loadExample('./public/Mona_Lisa.jpeg');
}

// --- DROPDOWN & UPLOAD LOGIC ---
uploadMenuBtn.addEventListener('click', (e) => { e.stopPropagation(); uploadDropdown.classList.toggle('show'); });
window.addEventListener('click', (e) => { if (!uploadMenuBtn.contains(e.target)) uploadDropdown.classList.remove('show'); });
uploadDropdown.querySelectorAll('a').forEach(a => {
    a.addEventListener('click', (e) => {
        e.preventDefault(); uploadDropdown.classList.remove('show');
        const val = e.target.getAttribute('data-val');
        if (val === 'custom') imageInput.click(); else loadExample(val);
    });
});

imageInput.addEventListener('change', (e) => {
    const file = e.target.files[0]; if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => { loadFromDataURL(event.target.result); };
    reader.readAsDataURL(file);
});

function loadExample(url) {
    const img = new Image(); img.crossOrigin = "Anonymous";
    img.onload = () => { processLoadedImage(img); };
    img.src = url;
}

function loadFromDataURL(dataUrl) {
    const img = new Image();
    img.onload = () => { processLoadedImage(img); };
    img.src = dataUrl;
}

function processLoadedImage(img) {
    [hiddenCanvas, tempCanvas, mainCanvas].forEach(c => { c.width = img.width; c.height = img.height; });
    ctxHidden.drawImage(img, 0, 0);
    sourceImage.src = img.src;
    loadedImageId++;
    invalidateRuneCache();
    if (galleryEl && galleryEl.style.display === 'block') {
        setGalleryVisibility(false);
    }
    triggerRender();
}

// --- MODE SWITCHER ---
document.getElementById('btnMonoMode').addEventListener('click', (e) => switchMode('mono', e.target));
document.getElementById('btnColorMode').addEventListener('click', (e) => switchMode('color', e.target));

function switchMode(mode, targetBtn) {
    appState.currentMode = mode;
    document.querySelectorAll('.mode-btn').forEach(btn => btn.classList.remove('active'));
    targetBtn.classList.add('active');

    if (mode === 'mono') {
        document.getElementById('monoSpecificBlackControls').classList.add('active');
        document.getElementById('monoSpecificBlackControls').classList.remove('disabled-block');
        document.getElementById('colorSpecificControls').classList.remove('active');
        document.getElementById('colorSpecificControls').classList.add('disabled-block');
        document.getElementById('grayLayerContainer').style.display = 'block';
        document.getElementById('mainLayerTitle').textContent = 'Black Layer';
    } else {
        document.getElementById('monoSpecificBlackControls').classList.remove('active');
        document.getElementById('monoSpecificBlackControls').classList.add('disabled-block');
        document.getElementById('colorSpecificControls').classList.add('active');
        document.getElementById('colorSpecificControls').classList.add('disabled-block');
        document.getElementById('grayLayerContainer').style.display = 'none';
        document.getElementById('mainLayerTitle').textContent = 'Color Pattern';
    }
    triggerRender();
}

// --- UI BINDINGS ---
const EXPORT_ONLY_IDS = new Set([
    'val-cleanMm',
    'val-weldMm',
    'enableSignature',
    'enableScalpel',
    'val-scalpelInset',
    'val-scalpelMinCut',
    'val-scalpelMinArea',
    'val-scalpelMinSpan',
    'val-rankBlur',
    'rankBlurInput'
]);
let renderTimeout;

function populateCustomCombos() {
    const selects = document.querySelectorAll('.custom-combo-select');
    let optionsHTML = '';
    for (let r = 1; r <= 3; r++) {
        for (let g = 1; g <= 3; g++) {
            for (let b = 1; b <= 3; b++) {
                optionsHTML += `<option value="${r}${g}${b}">${r}${g}${b}</option>`;
            }
        }
    }
    selects.forEach(sel => sel.innerHTML = optionsHTML);
}

function syncControls(sourceEl) {
    const isRange = sourceEl.type === 'range';
    const baseName = isRange ? sourceEl.id.replace('Input', '') : sourceEl.id.replace('val-', '');
    const rangeEl = document.getElementById(`${baseName}Input`);
    const numEl = document.getElementById(`val-${baseName}`);
    if (!rangeEl || !numEl) return;

    let val = parseFloat(sourceEl.value); if (isNaN(val)) val = 0;

    if (baseName === 'hueShift') {
        val = ((val + 180) % 360 + 360) % 360 - 180;
        rangeEl.value = val; numEl.value = val;
        updatePaletteUI(val);
    } else {
        if (baseName.includes('MinThick')) { const maxR = document.getElementById(rangeEl.id.replace('Min', 'Max')); if (val > parseFloat(maxR.value)) val = parseFloat(maxR.value); }
        if (baseName.includes('MaxThick')) { const minR = document.getElementById(rangeEl.id.replace('Max', 'Min')); if (val < parseFloat(minR.value)) val = parseFloat(minR.value); }
        const absMin = parseFloat(rangeEl.min), absMax = parseFloat(rangeEl.max);
        
        if (isRange) {
            numEl.value = baseName.includes('Smooth') ? (val / 100).toFixed(2) : val;
        } else {
            if (baseName.includes('Smooth')) { val = Math.max(0, Math.min(1, val)); rangeEl.value = val * 100; numEl.value = val.toFixed(2); } 
            else { val = Math.max(absMin, Math.min(absMax, val)); rangeEl.value = val; numEl.value = val; }
        }
    }
}

const triggerRender = () => { clearTimeout(renderTimeout); renderTimeout = setTimeout(() => { renderTimeout = null; render(); }, 50); };
document.querySelectorAll('.sidebar input[type="range"]').forEach(c => {
    c.addEventListener('input', (e) => {
        syncControls(e.target);
        if (!EXPORT_ONLY_IDS.has(e.target.id)) triggerRender();
    });
});
document.querySelectorAll('.sidebar input[type="number"]').forEach(c => {
    c.addEventListener('change', (e) => {
        syncControls(e.target);
        if (!EXPORT_ONLY_IDS.has(e.target.id)) triggerRender();
    });
});
document.querySelectorAll('.sidebar input[type="checkbox"], .sidebar input[type="radio"], .sidebar select').forEach(c => {
    c.addEventListener('change', (e) => {
        if (!EXPORT_ONLY_IDS.has(e.target.id)) triggerRender();
    });
});
document.querySelectorAll('.custom-combo-select').forEach(sel => {
    sel.addEventListener('change', () => {
        document.querySelector(`input[name="${sel.id.split('_')[0]}_combo"][value="custom"]`).checked = true;
        triggerRender();
    });
});

function updatePaletteUI(hueShift) {
    const cmap = getShiftedColors(hueShift);
    ['C', 'M', 'Y', 'R', 'G', 'B'].forEach(k => document.getElementById(`swatch-${k}`).style.backgroundColor = cmap[k].hex);
}

// --- SHARED GEOMETRY & SVG HELPERS ---
function getSelectedLayerConfig(prefix) {
    const modeEl = document.querySelector(`input[name="${prefix}_mode"]:checked`);
    const comboEl = document.querySelector(`input[name="${prefix}_combo"]:checked`);
    const modeVal = modeEl ? modeEl.value : 'i_odd';
    let combo = comboEl ? comboEl.value : '123';
    if (combo === 'custom') combo = document.getElementById(`${prefix}_combo_select`).value;
    const modeLetter = MODE_TO_LETTER[modeVal] || 'A';
    return { modeVal, modeLetter, combo, code: `${modeLetter}${combo}` };
}

function buildPatternMap(modeOrLetter, combo) {
    const mode = LETTER_TO_MODE[modeOrLetter] || modeOrLetter;
    const getKey = (num) => mode.startsWith('i_') ? `${num}i_${mode.substring(2)}` : `${num}_${mode}`;
    return { 'Top': [getKey(combo[0])], 'Left': [getKey(combo[1])], 'Right': [getKey(combo[2])] };
}

function buildHexPolys(cols, rows, hexW, hexH) {
    const hexPolys = [];
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            const gridX = (Math.abs(r) % 2 === 0) ? (c * 2 + 1) : (c * 2 + 2);
            const gridY = r * 3 + 2;
            hexPolys.push([
                { x: gridX * hexW, y: (gridY - 2) * hexH },
                { x: (gridX - 1) * hexW, y: (gridY - 1) * hexH },
                { x: (gridX - 1) * hexW, y: (gridY + 1) * hexH },
                { x: gridX * hexW, y: (gridY + 2) * hexH },
                { x: (gridX + 1) * hexW, y: (gridY + 1) * hexH },
                { x: (gridX + 1) * hexW, y: (gridY - 1) * hexH }
            ]);
        }
    }
    return hexPolys;
}

function hexPolysToPathD(hexPolys) {
    let d = '';
    for (let i = 0; i < hexPolys.length; i++) {
        d += `M ${hexPolys[i].map(p => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' L ')} Z `;
    }
    return d;
}

function polysArrayToSvgGroup(groupId, fillHex, polys, indent = '  ', hidden = false) {
    const styleAttr = hidden ? ' style="display:none"' : '';
    let s = `${indent}<g id="${groupId}" fill="${fillHex}"${styleAttr}>\n`;
    for (let i = 0; i < polys.length; i++) {
        s += `${indent}  <polygon points="${polys[i].map(p => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')}" />\n`;
    }
    s += `${indent}</g>\n`;
    return s;
}

function getStencilSettings() {
    const rawClean = parseFloat(document.getElementById('val-cleanMm')?.value);
    const rawWeld = parseFloat(document.getElementById('val-weldMm')?.value);
    const cleanMm = Number.isFinite(rawClean) ? Math.max(0, rawClean) : 1.33;
    const weldMm = Number.isFinite(rawWeld) ? Math.max(0, rawWeld) : 0.333;
    const enableSignature = Boolean(document.getElementById('enableSignature')?.checked);

    const scalpelEl = document.getElementById('enableScalpel');
    const enableScalpel = scalpelEl ? Boolean(scalpelEl.checked) : true;

    const rawInset = parseFloat(document.getElementById('val-scalpelInset')?.value);
    const rawMinCut = parseFloat(document.getElementById('val-scalpelMinCut')?.value);
    const rawMinArea = parseFloat(document.getElementById('val-scalpelMinArea')?.value);
    const rawMinSpan = parseFloat(document.getElementById('val-scalpelMinSpan')?.value);

    const scalpelInsetMm = Number.isFinite(rawInset) ? Math.max(0, rawInset) : 0.06;
    const scalpelMinCutMm = Number.isFinite(rawMinCut) ? Math.max(0.2, rawMinCut) : 2.5;
    const scalpelMinAreaMm2 = Number.isFinite(rawMinArea) ? Math.max(0, rawMinArea) : 160;
    const scalpelMinSpanMm = Number.isFinite(rawMinSpan) ? Math.max(0, rawMinSpan) : 28;

    return {
        cleanMm,
        weldMm,
        enableSignature,
        enableScalpel,
        scalpelInsetMm,
        scalpelMinCutMm,
        scalpelMinAreaMm2,
        scalpelMinSpanMm
    };
}

// Convert polygon array into a winding-normalized Path2D so Canvas 'nonzero' fill
// always performs a true mathematical Union without opposite-winding cancellation
function polysArrayToPath2D(polys) {
    const path = new Path2D();
    for (let i = 0; i < polys.length; i++) {
        const p = polys[i];
        if (!p || p.length < 3) continue;
        let signedArea2 = 0;
        for (let j = 0, k = p.length - 1; j < p.length; k = j++) {
            signedArea2 += p[k].x * p[j].y - p[j].x * p[k].y;
        }
        if (Math.abs(signedArea2) < 1e-4) continue;

        if (signedArea2 >= 0) {
            path.moveTo(p[0].x, p[0].y);
            for (let j = 1; j < p.length; j++) path.lineTo(p[j].x, p[j].y);
        } else {
            path.moveTo(p[p.length - 1].x, p[p.length - 1].y);
            for (let j = p.length - 2; j >= 0; j--) path.lineTo(p[j].x, p[j].y);
        }
        path.closePath();
    }
    return path;
}

// Unified Monochrome polygon generator (full outer bleedBounds so border hex walls
// never lose outer stripe halves or pull back during morphological -1.33mm erosion)
function buildMonoPolygonsData(prefix, modeOrLetter, combo, options = { isNegative: false }, preloadedImgData = null) {
    const cols = parseInt(document.getElementById('colsInput').value);
    const rows = parseInt(document.getElementById('rowsInput').value);
    const cvsW = mainCanvas.width, cvsH = mainCanvas.height;
    const imgData = preloadedImgData || ctxHidden.getImageData(0, 0, cvsW, cvsH).data;
    const hexW = cvsW / (cols * 2 + 1), hexH = cvsH / (rows * 3 + 1);
    const diagLen = Math.hypot(hexW, hexH);

    const bleedX = Math.max(hexW, cvsW * 0.05);
    const bleedY = Math.max(hexH * 2, cvsH * 0.05);
    const bleedBounds = [
        { x: -bleedX, y: -bleedY },
        { x: cvsW + bleedX, y: -bleedY },
        { x: cvsW + bleedX, y: cvsH + bleedY },
        { x: -bleedX, y: cvsH + bleedY }
    ];

    const detailLevel = parseInt(document.getElementById(`${prefix}DetailInput`).value);
    const stepLen = Math.max(cvsW, cvsH) / detailLevel;
    const minThick = parseInt(document.getElementById(`${prefix}MinThickInput`).value) / 100;
    const maxThick = parseInt(document.getElementById(`${prefix}MaxThickInput`).value) / 100;
    const smoothFactor = parseFloat(document.getElementById(`val-${prefix}Smooth`).value);

    const activePatterns = buildPatternMap(modeOrLetter, combo);
    const polys = [];

    for (let r = -2; r <= rows + 2; r++) {
        for (let c = -2; c <= cols + 2; c++) {
            const gridX = (Math.abs(r) % 2 === 0) ? (c * 2 + 1) : (c * 2 + 2);
            const gridY = r * 3 + 2;
            const rhombuses = [
                { patterns: activePatterns['Top'], pts: [[gridX,gridY], [gridX-1,gridY-1], [gridX,gridY-2], [gridX+1,gridY-1]] },
                { patterns: activePatterns['Left'], pts: [[gridX,gridY], [gridX,gridY+2], [gridX-1,gridY+1], [gridX-1,gridY-1]] },
                { patterns: activePatterns['Right'], pts: [[gridX,gridY], [gridX+1,gridY-1], [gridX+1,gridY+1], [gridX,gridY+2]] }
            ];

            rhombuses.forEach(rhomb => {
                if (rhomb.patterns.length === 0) return;
                const clipPoly = rhomb.pts.map(p => ({ x: p[0]*hexW, y: p[1]*hexH }));

                rhomb.patterns.forEach(pKey => {
                    const config = PATTERNS[pKey]; if (!config) return;
                    let dir, norm, baseG;
                    if (config.type === 'V') { dir = { x: 0, y: 1 }; norm = { x: 1, y: 0 }; baseG = hexW; }
                    else if (config.type === 'D') { dir = { x: hexW/diagLen, y: -hexH/diagLen }; norm = { x: hexH/diagLen, y: hexW/diagLen }; baseG = 2 * hexW * hexH / diagLen; }
                    else if (config.type === 'A') { dir = { x: hexW/diagLen, y: hexH/diagLen }; norm = { x: hexH/diagLen, y: -hexW/diagLen }; baseG = 2 * hexW * hexH / diagLen; }

                    let pMin = Infinity, pMax = -Infinity;
                    rhomb.pts.forEach(p => { const proj = p[0]*hexW * norm.x + p[1]*hexH * norm.y; if (proj < pMin) pMin = proj; if (proj > pMax) pMax = proj; });
                    const lines = []; let baseRadius = baseG / 2; let spacing, offsets;

                    if (config.phase === 'edges') { spacing = baseG; offsets = [0]; }
                    else if (config.phase === 'center') { spacing = baseG; offsets = [baseG / 2]; }
                    else if (config.phase === 'quarters') { spacing = baseG; offsets = [baseG / 4, 3 * baseG / 4]; baseRadius = baseG / 4; }
                    else if (config.phase === 'all') { spacing = baseG / 2; offsets = [0]; baseRadius = baseG / 4; }

                    offsets.forEach(offset => {
                        for (let k = Math.ceil((pMin - offset - 1e-4) / spacing); k <= Math.floor((pMax - offset + 1e-4) / spacing); k++) lines.push(k * spacing + offset);
                    });

                    [...new Set(lines.map(l => Number(l.toFixed(4))))].forEach(projVal => {
                        const pOrigin = { x: projVal * norm.x, y: projVal * norm.y };
                        const t_bounds = rhomb.pts.map(p => (p[0]*hexW - pOrigin.x)*dir.x + (p[1]*hexH - pOrigin.y)*dir.y);
                        const cPtsTop = [], cPtsBot = [];

                        for (let i = Math.floor(Math.min(...t_bounds) / stepLen) - 1; i <= Math.ceil(Math.max(...t_bounds) / stepLen) + 1; i++) {
                            const px = pOrigin.x + (i * stepLen) * dir.x, py = pOrigin.y + (i * stepLen) * dir.y;
                            let rgbTop = getRGB(imgData, cvsW, cvsH, px, py, dir.x, dir.y, norm.x, norm.y, stepLen, baseRadius);
                            let rgbBot = getRGB(imgData, cvsW, cvsH, px, py, dir.x, dir.y, -norm.x, -norm.y, stepLen, baseRadius);
                            let brTop = (rgbTop.r*0.299 + rgbTop.g*0.587 + rgbTop.b*0.114) / 255;
                            let brBot = (rgbBot.r*0.299 + rgbBot.g*0.587 + rgbBot.b*0.114) / 255;

                            if (options.isNegative) { brTop = 1.0 - brTop; brBot = 1.0 - brBot; }
                            const thickTop = (minThick + (1.0 - brTop) * (maxThick - minThick)) * baseRadius;
                            const thickBot = (minThick + (1.0 - brBot) * (maxThick - minThick)) * baseRadius;
                            cPtsTop.push({ x: px + norm.x * thickTop, y: py + norm.y * thickTop });
                            cPtsBot.push({ x: px - norm.x * thickBot, y: py - norm.y * thickBot });
                        }
                        let clippedPoly = clipPolygon([...generateSmoothPolyline(cPtsTop, smoothFactor), ...generateSmoothPolyline(cPtsBot, smoothFactor).reverse()], clipPoly);
                        if (clippedPoly.length > 2) {
                            clippedPoly = clipPolygon(clippedPoly, bleedBounds);
                            if (clippedPoly.length > 2) polys.push(clippedPoly);
                        }
                    });
                });
            });
        }
    }
    return polys;
}

// Polychrome polygon generator
function buildColorPolygonsData(prefix, preloadedImgData = null) {
    const cols = parseInt(document.getElementById('colsInput').value);
    const rows = parseInt(document.getElementById('rowsInput').value);
    const cvsW = mainCanvas.width, cvsH = mainCanvas.height;
    const imgData = preloadedImgData || ctxHidden.getImageData(0, 0, cvsW, cvsH).data;
    const hexW = cvsW / (cols * 2 + 1), hexH = cvsH / (rows * 3 + 1);
    const diagLen = Math.hypot(hexW, hexH);
    const canvasBounds = [{ x: 0, y: 0 }, { x: cvsW, y: 0 }, { x: cvsW, y: cvsH }, { x: 0, y: cvsH }];

    const detailLevel = parseInt(document.getElementById(`${prefix}DetailInput`).value);
    const stepLen = Math.max(cvsW, cvsH) / detailLevel;
    const hueShift = parseFloat(document.getElementById('val-hueShift').value) || 0;
    const sel = getSelectedLayerConfig(prefix);
    const activePatterns = buildPatternMap(sel.modeLetter, sel.combo);
    const colorLayers = {}; COLOR_SEQUENCE.forEach(key => colorLayers[key] = []);

    for (let r = -2; r <= rows + 2; r++) {
        for (let c = -2; c <= cols + 2; c++) {
            const gridX = (Math.abs(r) % 2 === 0) ? (c * 2 + 1) : (c * 2 + 2); const gridY = r * 3 + 2;
            const rhombuses = [
                { patterns: activePatterns['Top'], pts: [[gridX,gridY], [gridX-1,gridY-1], [gridX,gridY-2], [gridX+1,gridY-1]] },
                { patterns: activePatterns['Left'], pts: [[gridX,gridY], [gridX,gridY+2], [gridX-1,gridY+1], [gridX-1,gridY-1]] },
                { patterns: activePatterns['Right'], pts: [[gridX,gridY], [gridX+1,gridY-1], [gridX+1,gridY+1], [gridX,gridY+2]] }
            ];

            rhombuses.forEach(rhomb => {
                if (rhomb.patterns.length === 0) return;
                const clipPoly = rhomb.pts.map(p => ({ x: p[0]*hexW, y: p[1]*hexH }));

                rhomb.patterns.forEach(pKey => {
                    const config = PATTERNS[pKey]; if (!config) return;
                    let dir, norm, baseG;
                    if (config.type === 'V') { dir = { x: 0, y: 1 }; norm = { x: 1, y: 0 }; baseG = hexW; }
                    else if (config.type === 'D') { dir = { x: hexW/diagLen, y: -hexH/diagLen }; norm = { x: hexH/diagLen, y: hexW/diagLen }; baseG = 2 * hexW * hexH / diagLen; }
                    else if (config.type === 'A') { dir = { x: hexW/diagLen, y: hexH/diagLen }; norm = { x: hexH/diagLen, y: -hexW/diagLen }; baseG = 2 * hexW * hexH / diagLen; }

                    let pMin = Infinity, pMax = -Infinity;
                    rhomb.pts.forEach(p => { const proj = p[0]*hexW * norm.x + p[1]*hexH * norm.y; if (proj < pMin) pMin = proj; if (proj > pMax) pMax = proj; });
                    const lines = []; let baseRadius = baseG / 2; let spacing, offsets;

                    if (config.phase === 'edges') { spacing = baseG; offsets = [0]; }
                    else if (config.phase === 'center') { spacing = baseG; offsets = [baseG / 2]; }
                    else if (config.phase === 'quarters') { spacing = baseG; offsets = [baseG / 4, 3 * baseG / 4]; baseRadius = baseG / 4; }
                    else if (config.phase === 'all') { spacing = baseG / 2; offsets = [0]; baseRadius = baseG / 4; }

                    offsets.forEach(offset => {
                        for (let k = Math.ceil((pMin - offset - 1e-4) / spacing); k <= Math.floor((pMax - offset + 1e-4) / spacing); k++) lines.push(k * spacing + offset);
                    });

                    [...new Set(lines.map(l => Number(l.toFixed(4))))].forEach(projVal => {
                        const pOrigin = { x: projVal * norm.x, y: projVal * norm.y };
                        const t_bounds = rhomb.pts.map(p => (p[0]*hexW - pOrigin.x)*dir.x + (p[1]*hexH - pOrigin.y)*dir.y);

                        const ptsTopMap = {}; const ptsBotMap = {};
                        COLOR_SEQUENCE.forEach(key => { ptsTopMap[key] = { inner: [], outer: [] }; ptsBotMap[key] = { inner: [], outer: [] }; });

                        for (let i = Math.floor(Math.min(...t_bounds) / stepLen) - 1; i <= Math.ceil(Math.max(...t_bounds) / stepLen) + 1; i++) {
                            const px = pOrigin.x + (i * stepLen) * dir.x; const py = pOrigin.y + (i * stepLen) * dir.y;
                            let rgbTop = getRGB(imgData, cvsW, cvsH, px, py, dir.x, dir.y, norm.x, norm.y, stepLen, baseRadius);
                            let rgbBot = getRGB(imgData, cvsW, cvsH, px, py, dir.x, dir.y, -norm.x, -norm.y, stepLen, baseRadius);

                            if (hueShift !== 0) {
                                let [hT, sT, lT] = rgbToHsl(rgbTop.r, rgbTop.g, rgbTop.b); hT = ((hT - hueShift) % 360 + 360) % 360;
                                let [rT, gT, bT] = hslToRgb(hT, sT, lT); rgbTop = {r: rT, g: gT, b: bT};
                                let [hB, sB, lB] = rgbToHsl(rgbBot.r, rgbBot.g, rgbBot.b); hB = ((hB - hueShift) % 360 + 360) % 360;
                                let [rB, gB, bB] = hslToRgb(hB, sB, bB); rgbBot = {r: rB, g: gB, b: bB};
                            }

                            let decompTop = decomposeColor(rgbTop); let decompBot = decomposeColor(rgbBot);
                            let cumulTop = 0; let cumulBot = 0;

                            COLOR_SEQUENCE.forEach(key => {
                                let rTopStart = cumulTop; let rTopEnd = cumulTop + (decompTop[key] / 255.0) * baseRadius; cumulTop = rTopEnd;
                                ptsTopMap[key].inner.push({ x: px + norm.x * rTopStart, y: py + norm.y * rTopStart });
                                ptsTopMap[key].outer.push({ x: px + norm.x * rTopEnd, y: py + norm.y * rTopEnd });

                                let rBotStart = cumulBot; let rBotEnd = cumulBot + (decompBot[key] / 255.0) * baseRadius; cumulBot = rBotEnd;
                                ptsBotMap[key].inner.push({ x: px - norm.x * rBotStart, y: py - norm.y * rBotStart });
                                ptsBotMap[key].outer.push({ x: px - norm.x * rBotEnd, y: py - norm.y * rBotEnd });
                            });
                        }

                        COLOR_SEQUENCE.forEach(key => {
                            let polyTop = [...ptsTopMap[key].inner, ...ptsTopMap[key].outer.reverse()];
                            let polyBot = [...ptsBotMap[key].inner, ...ptsBotMap[key].outer.reverse()];
                            if (getPolygonArea(polyTop) > 0.1) { let c = clipPolygon(polyTop, clipPoly); if (c.length > 2) { c = clipPolygon(c, canvasBounds); if (c.length > 2) colorLayers[key].push(c); } }
                            if (getPolygonArea(polyBot) > 0.1) { let c = clipPolygon(polyBot, clipPoly); if (c.length > 2) { c = clipPolygon(c, canvasBounds); if (c.length > 2) colorLayers[key].push(c); } }
                        });
                    });
                });
            });
        }
    }
    return colorLayers;
}

// --- RENDER ENGINE ---
function render() {
    if (!sourceImage.src || !mainCanvas.width) return;

    const cols = parseInt(document.getElementById('colsInput').value);
    const rows = parseInt(document.getElementById('rowsInput').value);
    const cvsW = mainCanvas.width, cvsH = mainCanvas.height;
    const imgData = ctxHidden.getImageData(0, 0, cvsW, cvsH).data;
    const hexW = cvsW / (cols * 2 + 1), hexH = cvsH / (rows * 3 + 1);

    const hexPolys = buildHexPolys(cols, rows, hexW, hexH);
    const hexPathD = hexPolysToPathD(hexPolys);

    ctxOut.globalCompositeOperation = 'source-over';
    ctxOut.clearRect(0, 0, cvsW, cvsH);
    ctxOut.save();

    const isCropped = document.getElementById('cropToHex')?.checked;
    if (isCropped) {
        ctxOut.clip(new Path2D(hexPathD));
    }

    ctxOut.fillStyle = '#ffffff';
    ctxOut.fillRect(0, 0, cvsW, cvsH);

    if (appState.currentMode === 'mono') {
        const isBlackEnabled = document.getElementById('enableBlack').checked;
        const isGrayEnabled = document.getElementById('enableGray').checked;
        const showOnWhite = document.getElementById('grayOnWhite').checked;
        const showOnBlack = document.getElementById('grayOnBlack').checked;
        const grayRenderMode = document.getElementById('grayRenderMode').value;
        const styleTag = grayRenderMode === 'checkered' ? 'CHK' : 'CNT';
        const grayColor = '#7f7f7f';

        const blackSel = getSelectedLayerConfig('black');
        const graySel = getSelectedLayerConfig('gray');
        const bgInfo = getMirrorBackgroundForGray(graySel.modeLetter, graySel.combo).primary;

        let blackPolys = [], grayPolysOriginal = [], grayPolysNegative = [], bgPolys = null;
        let blackPath = null, grayOrigPath = null, grayNegPath = null;

        if (isBlackEnabled) {
            blackPolys = buildMonoPolygonsData('black', blackSel.modeLetter, blackSel.combo, { isNegative: false }, imgData);
            blackPath = polysArrayToPath2D(blackPolys);
        }
        if (isGrayEnabled) {
            grayPolysOriginal = buildMonoPolygonsData('gray', graySel.modeLetter, graySel.combo, { isNegative: false }, imgData);
            grayOrigPath = polysArrayToPath2D(grayPolysOriginal);
            if (grayRenderMode !== 'checkered') {
                grayPolysNegative = buildMonoPolygonsData('gray', graySel.modeLetter, graySel.combo, { isNegative: true }, imgData);
                grayNegPath = polysArrayToPath2D(grayPolysNegative);
            }
            bgPolys = buildMonoPolygonsData('black', bgInfo.mode, bgInfo.combo, { isNegative: false }, imgData);
        }

        if (isGrayEnabled && showOnWhite && grayOrigPath) {
            ctxOut.fillStyle = grayColor;
            ctxOut.fill(grayOrigPath);
        }

        if (isBlackEnabled && blackPath) {
            ctxOut.fillStyle = '#000000';
            ctxOut.fill(blackPath);
        }

        if (isGrayEnabled && isBlackEnabled && showOnBlack && blackPath) {
            ctxTemp.clearRect(0, 0, cvsW, cvsH);
            if (grayRenderMode === 'checkered') {
                // Exact (Black \ Gray_Orig) matching Clipper XOR: subtract grayOrigPath directly from blackPath
                ctxTemp.globalCompositeOperation = 'source-over';
                ctxTemp.fillStyle = '#000000';
                ctxTemp.fill(blackPath);
                ctxTemp.globalCompositeOperation = 'destination-out';
                ctxTemp.fill(grayOrigPath);
                ctxTemp.globalCompositeOperation = 'source-in';
                ctxTemp.fillStyle = grayColor;
                ctxTemp.fillRect(0, 0, cvsW, cvsH);
            } else if (grayNegPath) {
                // Exact (Gray_Neg ∩ Black)
                ctxTemp.globalCompositeOperation = 'source-over';
                ctxTemp.fillStyle = '#000000';
                ctxTemp.fill(blackPath);
                ctxTemp.globalCompositeOperation = 'source-in';
                ctxTemp.fillStyle = grayColor;
                ctxTemp.fill(grayNegPath);
            }
            ctxOut.globalCompositeOperation = 'source-over';
            ctxOut.drawImage(tempCanvas, 0, 0);
        }

        let rootSvgId = 'Layer_Print';
        if (isBlackEnabled) rootSvgId += `_${blackSel.code}`;
        if (isGrayEnabled) rootSvgId += `_${graySel.code}_${bgInfo.code}_${styleTag}`;

        appState.lastMonoData = {
            rootSvgId,
            cols,
            rows,
            cvsW,
            cvsH,
            bgPolys,
            isCropped,
            hexPolys,
            blackPolys,
            grayOrigPolys: grayPolysOriginal,
            grayNegPolys: grayPolysNegative,
            blackCombo: blackSel.combo,
            grayCombo: graySel.combo,
            bgCombo: bgInfo.combo,
            grayRenderMode,
            isBlackEnabled,
            isGrayEnabled,
            showOnWhite,
            showOnBlack
        };
    } else {
        const isColorEnabled = document.getElementById('enableBlack').checked;
        const blackSel = getSelectedLayerConfig('black');
        let rootSvgId = 'Layer_Print_Color';
        if (isColorEnabled) rootSvgId += `_${blackSel.code}`;

        let svgStr = `<svg version="1.1" id="${rootSvgId}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${cvsW} ${cvsH}">\n`;
        if (isCropped) {
            svgStr += polysArrayToSvgGroup('Layer_Hexagons', '#FFFFFF', hexPolys, '  ');
        }

        if (isColorEnabled) {
            const colorLayers = buildColorPolygonsData('black', imgData);
            const dynamicColorMap = getShiftedColors(parseFloat(document.getElementById('val-hueShift').value) || 0);
            COLOR_SEQUENCE.forEach(key => {
                if (key === 'W') return;
                ctxOut.fillStyle = dynamicColorMap[key].hex;
                drawPolysArray(ctxOut, colorLayers[key]);
            });
            COLOR_SEQUENCE.forEach(key => {
                if (colorLayers[key].length === 0) return;
                svgStr += polysArrayToSvgGroup(`Layer_${dynamicColorMap[key].id}`, dynamicColorMap[key].hex, colorLayers[key], '  ');
            });
        }
        svgStr += `</svg>`;
        appState.svgOutput = svgStr;
    }

    ctxOut.restore();

    if (document.getElementById('showSelectors')?.checked) {
        const debugOpacity = parseInt(document.getElementById('debugOpacityInput').value) / 100;
        for (let r = -2; r <= rows + 2; r++) {
            for (let c = -2; c <= cols + 2; c++) {
                const gridX = (Math.abs(r) % 2 === 0) ? (c * 2 + 1) : (c * 2 + 2); const gridY = r * 3 + 2;
                [{ color: `rgba(244, 67, 54, ${debugOpacity})`, pts: [[gridX,gridY], [gridX-1,gridY-1], [gridX,gridY-2], [gridX+1,gridY-1]] },
                 { color: `rgba(76, 175, 80, ${debugOpacity})`, pts: [[gridX,gridY], [gridX,gridY+2], [gridX-1,gridY+1], [gridX-1,gridY-1]] },
                 { color: `rgba(33, 150, 243, ${debugOpacity})`, pts: [[gridX,gridY], [gridX+1,gridY-1], [gridX+1,gridY+1], [gridX,gridY+2]] }
                ].forEach(rhomb => {
                    ctxOut.beginPath(); ctxOut.moveTo(rhomb.pts[0][0]*hexW, rhomb.pts[0][1]*hexH);
                    rhomb.pts.slice(1).forEach(p => ctxOut.lineTo(p[0]*hexW, p[1]*hexH));
                    ctxOut.closePath(); ctxOut.fillStyle = rhomb.color; ctxOut.fill();
                });
            }
        }
    }
}

function getExportFilename(extension) {
    const cols = document.getElementById('colsInput').value;
    const rows = document.getElementById('rowsInput').value;
    const parts = [`${cols}x${rows}`];

    if (appState.currentMode !== 'mono') {
        parts.push('Color');
    }

    if (document.getElementById('enableBlack').checked) {
        parts.push(getSelectedLayerConfig('black').code);
    }

    if (appState.currentMode === 'mono' && document.getElementById('enableGray').checked) {
        const graySel = getSelectedLayerConfig('gray');
        const bgInfo = getMirrorBackgroundForGray(graySel.modeLetter, graySel.combo).primary;
        parts.push(graySel.code);
        if (extension === 'svg') {
            parts.push(bgInfo.code);
        }
        parts.push(document.getElementById('grayRenderMode').value === 'checkered' ? 'CHK' : 'CNT');
    } else if (appState.currentMode !== 'mono') {
        parts.push(`H${document.getElementById('val-hueShift').value}`);
    }

    return `${parts.join(' ')}.${extension}`;
}

document.getElementById('downloadPngBtn')?.addEventListener('click', () => {
    const link = document.createElement('a'); link.download = getExportFilename('png');
    link.href = mainCanvas.toDataURL('image/png'); link.click();
});

document.getElementById('downloadSvgBtn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (renderTimeout) {
        clearTimeout(renderTimeout);
        renderTimeout = null;
        render();
    } else if (appState.currentMode === 'mono' && !appState.lastMonoData) {
        render();
    }

    const origHtml = btn.innerHTML;
    btn.disabled = true;
    try {
        let svgContent = appState.svgOutput;
        if (appState.currentMode === 'mono') {
            if (!appState.lastMonoData) return;
            btn.textContent = '⏳ Processing SVG...';
            await new Promise(r => setTimeout(r, 0));
            svgContent = await buildProcessedMonoSvg({
                ...appState.lastMonoData,
                ...getStencilSettings(),
                appVersion: APP_VERSION
            });
        }
        if (!svgContent) return;
        const blob = new Blob([svgContent], { type: 'image/svg+xml;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = getExportFilename('svg');
        link.click();
        URL.revokeObjectURL(url);
    } catch (err) {
        console.error('SVG export error:', err);
        alert(`SVG export failed: ${err.message}`);
    } finally {
        btn.disabled = false;
        btn.innerHTML = origHtml;
    }
});

// ============================================================================
// 20 GRAY PATTERNS (10 COMBOS × A,B) -> 16 RUNES (8 CHECKERED + 8 CONTINUOUS)
// + MIRROR BACKGROUND LAYER
// ============================================================================

const RUNE_SYMBOLS = [
    'ᚠ', 'ᚢ', 'ᚦ', 'ᚬ', 'ᚱ', 'ᚴ', 'ᚼ', 'ᚾ',
    'ᛁ', 'ᛅ', 'ᛋ', 'ᛏ', 'ᛒ', 'ᛘ', 'ᛚ', 'ᛦ'
];

const GRAY_10_COMBOS = ['112', '132', '212', '213', '311', '312', '313', '321', '322', '332'];
const GRAY_MODES = ['A', 'B'];

const ALL_BLACK_MODES = ['A', 'B', 'C', 'D'];
const ALL_27_COMBOS = [];
for (let r = 1; r <= 3; r++) {
    for (let g = 1; g <= 3; g++) {
        for (let b = 1; b <= 3; b++) {
            ALL_27_COMBOS.push(`${r}${g}${b}`);
        }
    }
}

// --- CRC32 & UTF-8 ZIP builder ---
const CRC_TABLE = new Uint32Array(256).map((_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    return c >>> 0;
});

function crc32(buf) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ buf[i]) & 0xFF];
    return (crc ^ 0xFFFFFFFF) >>> 0;
}

function buildZipBlob(filesList) {
    const encoder = new TextEncoder();
    const chunks = [];
    const centralDir = [];
    let offset = 0;

    for (const file of filesList) {
        const nameBytes = encoder.encode(file.name);
        const dataBytes = encoder.encode(file.content);
        const crc = crc32(dataBytes);
        const size = dataBytes.byteLength;

        const localHeader = new Uint8Array(30 + nameBytes.length);
        const lv = new DataView(localHeader.buffer);
        lv.setUint32(0, 0x04034b50, true);
        lv.setUint16(4, 20, true);
        lv.setUint16(6, 0x0800, true);
        lv.setUint16(8, 0, true);
        lv.setUint32(14, crc, true);
        lv.setUint32(18, size, true);
        lv.setUint32(22, size, true);
        lv.setUint16(26, nameBytes.length, true);
        localHeader.set(nameBytes, 30);

        chunks.push(localHeader, dataBytes);

        const cdHeader = new Uint8Array(46 + nameBytes.length);
        const cv = new DataView(cdHeader.buffer);
        cv.setUint32(0, 0x02014b50, true);
        cv.setUint16(4, 20, true);
        cv.setUint16(6, 20, true);
        cv.setUint16(8, 0x0800, true);
        cv.setUint32(16, crc, true);
        cv.setUint32(20, size, true);
        cv.setUint32(24, size, true);
        cv.setUint16(28, nameBytes.length, true);
        cv.setUint32(42, offset, true);
        cdHeader.set(nameBytes, 46);
        centralDir.push(cdHeader);

        offset += localHeader.byteLength + size;
    }

    const cdStart = offset;
    for (const cd of centralDir) {
        chunks.push(cd);
        offset += cd.byteLength;
    }

    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, filesList.length, true);
    ev.setUint16(10, filesList.length, true);
    ev.setUint32(12, offset - cdStart, true);
    ev.setUint32(16, cdStart, true);
    chunks.push(eocd);

    return new Blob(chunks, { type: 'application/zip' });
}

// --- Separable Gaussian blur (grayscale) ---
function applyGaussianBlurGray(srcFloat, w, h, sigma) {
    if (sigma <= 0.01) return new Float32Array(srcFloat);
    const radius = Math.max(1, Math.ceil(sigma * 3));
    const kernel = new Float32Array(radius * 2 + 1);
    let sum = 0;
    for (let x = -radius; x <= radius; x++) {
        const val = Math.exp(-(x * x) / (2 * sigma * sigma));
        kernel[x + radius] = val;
        sum += val;
    }
    for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;

    const temp = new Float32Array(w * h);
    const dst = new Float32Array(w * h);

    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            let acc = 0;
            for (let k = -radius; k <= radius; k++) {
                const px = Math.min(w - 1, Math.max(0, x + k));
                acc += srcFloat[y * w + px] * kernel[k + radius];
            }
            temp[y * w + x] = acc;
        }
    }
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            let acc = 0;
            for (let k = -radius; k <= radius; k++) {
                const py = Math.min(h - 1, Math.max(0, y + k));
                acc += temp[py * w + x] * kernel[k + radius];
            }
            dst[y * w + x] = acc;
        }
    }
    return dst;
}

function grayFloatToDataURL(grayArr, w, h) {
    const cvs = document.createElement('canvas');
    cvs.width = w; cvs.height = h;
    const ctx = cvs.getContext('2d');
    const imgData = ctx.createImageData(w, h);
    for (let i = 0; i < w * h; i++) {
        const v = Math.round(Math.min(255, Math.max(0, grayArr[i])));
        imgData.data[i * 4] = v;
        imgData.data[i * 4 + 1] = v;
        imgData.data[i * 4 + 2] = v;
        imgData.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);
    return cvs.toDataURL('image/png');
}

// Hybrid similarity metric (65% Pearson structure + 35% RMSE tone)
function computeSimilarity(refArr, candArr, maskArr) {
    let n = 0, sumR = 0, sumC = 0, sqDiffSum = 0;
    for (let i = 0; i < refArr.length; i++) {
        if (!maskArr[i]) continue;
        const r = refArr[i], c = candArr[i];
        sumR += r; sumC += c;
        const diff = r - c;
        sqDiffSum += diff * diff;
        n++;
    }
    if (n === 0) return 0;

    const meanR = sumR / n, meanC = sumC / n;
    let num = 0, denR = 0, denC = 0;
    for (let i = 0; i < refArr.length; i++) {
        if (!maskArr[i]) continue;
        const dr = refArr[i] - meanR;
        const dc = candArr[i] - meanC;
        num += dr * dc;
        denR += dr * dr;
        denC += dc * dc;
    }

    const pearson = (denR > 1e-6 && denC > 1e-6) ? Math.max(0, num / Math.sqrt(denR * denC)) : 0;
    const rmse = Math.sqrt(sqDiffSum / n);
    const tonalMatch = Math.max(0, 1 - rmse / 255);

    return (0.65 * pearson + 0.35 * tonalMatch) * 100;
}

// Shared scaled composite renderer for both 33px sensor evaluation and crisp gallery thumbnails
function renderScaledComposite(ctxTarget, ctxTargetTemp, tempCvs, bPath, gPath, styleMode, targetW, targetH, scale, cvsW, cvsH, isCropped, showOnWhite, showOnBlack) {
    ctxTarget.globalCompositeOperation = 'source-over';
    ctxTarget.fillStyle = '#ffffff';
    ctxTarget.fillRect(0, 0, targetW, targetH);
    ctxTarget.save();
    ctxTarget.scale(scale, scale);
    if (isCropped && cachedHexClipPath) ctxTarget.clip(cachedHexClipPath);

    if (showOnWhite) {
        ctxTarget.fillStyle = '#7f7f7f';
        ctxTarget.fill(gPath.orig);
    }
    ctxTarget.fillStyle = '#000000';
    ctxTarget.fill(bPath);
    ctxTarget.restore();

    if (showOnBlack) {
        ctxTargetTemp.clearRect(0, 0, targetW, targetH);
        ctxTargetTemp.save();
        ctxTargetTemp.scale(scale, scale);
        if (isCropped && cachedHexClipPath) ctxTargetTemp.clip(cachedHexClipPath);

        if (styleMode === 'checkered') {
            // Exact (Black \ Gray_Orig) matching Clipper XOR
            ctxTargetTemp.globalCompositeOperation = 'source-over';
            ctxTargetTemp.fillStyle = '#000000';
            ctxTargetTemp.fill(bPath);
            ctxTargetTemp.globalCompositeOperation = 'destination-out';
            ctxTargetTemp.fill(gPath.orig);
            ctxTargetTemp.globalCompositeOperation = 'source-in';
            ctxTargetTemp.fillStyle = '#7f7f7f';
            ctxTargetTemp.fillRect(0, 0, cvsW, cvsH);
        } else {
            ctxTargetTemp.globalCompositeOperation = 'source-over';
            ctxTargetTemp.fillStyle = '#000000';
            ctxTargetTemp.fill(bPath);
            ctxTargetTemp.globalCompositeOperation = 'source-in';
            ctxTargetTemp.fillStyle = '#7f7f7f';
            ctxTargetTemp.fill(gPath.neg);
        }
        ctxTargetTemp.restore();

        ctxTarget.globalCompositeOperation = 'source-over';
        ctxTarget.drawImage(tempCvs, 0, 0);
    }
}

// Alternating fold-spread ordering from extremes to center: [0, N-1, 1, N-2, 2, N-3, ...]
function foldSpreadArray(sortedArr, startFromBest = true) {
    const res = [];
    let left = 0, right = sortedArr.length - 1;
    while (left <= right) {
        if (left === right) {
            res.push(sortedArr[left]);
            break;
        }
        if (startFromBest) {
            res.push(sortedArr[left]);
            res.push(sortedArr[right]);
        } else {
            res.push(sortedArr[right]);
            res.push(sortedArr[left]);
        }
        left++;
        right--;
    }
    return res;
}

// --- Gallery styles & DOM ---
const galleryStyle = document.createElement('style');
galleryStyle.textContent = `
    #rankGalleryContainer {
        display: none; width: 100%; height: 100%; overflow-y: auto; padding: 16px;
        background: #181818; color: #eee; box-sizing: border-box; font-family: sans-serif;
    }
    .rank-toolbar {
        position: sticky; top: 0; z-index: 10; background: #242424; padding: 12px 16px;
        border-radius: 8px; margin-bottom: 16px; display: flex; flex-wrap: wrap;
        gap: 16px; align-items: center; justify-content: space-between;
        box-shadow: 0 4px 12px rgba(0,0,0,0.5); border: 1px solid #383838;
    }
    .rank-ref-box {
        display: flex; align-items: center; gap: 12px; background: #1a1a1a;
        padding: 6px 12px; border-radius: 6px; border: 1px solid #4CAF50;
    }
    .rank-ref-box img { height: 66px; width: auto; background: #fff; border-radius: 3px; }
    .rank-controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .rank-btn {
        background: #383838; color: #fff; border: 1px solid #555; padding: 7px 12px;
        border-radius: 4px; cursor: pointer; font-size: 0.82rem;
    }
    .rank-btn.active { background: #4CAF50; border-color: #4CAF50; font-weight: bold; }
    .rank-grid {
        display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
        gap: 12px;
    }
    .rank-card {
        background: #252525; border: 1px solid rgba(156, 39, 176, 0.65); border-radius: 6px;
        padding: 8px; text-align: center; cursor: pointer; transition: transform 0.12s, border-color 0.12s;
    }
    .rank-card:hover { transform: translateY(-2px); border-color: #4CAF50; }
    .rank-card img {
        width: auto; height: 96px; max-width: 100%; background: #fff;
        border-radius: 3px; margin-bottom: 6px; object-fit: contain;
    }
    .pixelated-img { image-rendering: pixelated; }
    .rank-badge { display: flex; justify-content: space-between; font-size: 0.72rem; margin-bottom: 4px; color: #aaa; }
    .rank-score { color: #4CAF50; font-weight: bold; }
    .rank-title { font-size: 0.86rem; font-weight: bold; color: #fff; direction: ltr; font-family: 'Segoe UI Historic', 'Segoe UI Symbol', sans-serif; }
`;
document.head.appendChild(galleryStyle);

const viewportEl = document.querySelector('.viewport');
const galleryEl = document.createElement('div');
galleryEl.id = 'rankGalleryContainer';
viewportEl.appendChild(galleryEl);

let selected16List = [];
let cachedRuneSignature = '';
let lastRefThumbs = { blurredUrl: '', crispUrl: '', w: 33, h: 33 };
let galleryViewState = { showBlurred: false };

let cachedBlackPolys = new Map();
let cachedGrayPolys = new Map();
let cachedBlackPaths = new Map();
let cachedGrayPaths = new Map();
let cachedHexClipPath = null;

function getRuneCacheSignature() {
    return [
        loadedImageId,
        document.getElementById('colsInput')?.value,
        document.getElementById('rowsInput')?.value,
        document.getElementById('blackDetailInput')?.value,
        document.getElementById('val-blackSmooth')?.value,
        document.getElementById('blackMinThickInput')?.value,
        document.getElementById('blackMaxThickInput')?.value,
        document.getElementById('grayDetailInput')?.value,
        document.getElementById('val-graySmooth')?.value,
        document.getElementById('grayMinThickInput')?.value,
        document.getElementById('grayMaxThickInput')?.value,
        document.getElementById('val-rankBlur')?.value,
        document.getElementById('grayOnWhite')?.checked ? '1' : '0',
        document.getElementById('grayOnBlack')?.checked ? '1' : '0',
        document.getElementById('cropToHex')?.checked ? '1' : '0'
    ].join('|');
}

function invalidateRuneCache() {
    selected16List = [];
    cachedRuneSignature = '';
    cachedBlackPolys.clear();
    cachedGrayPolys.clear();
    cachedBlackPaths.clear();
    cachedGrayPaths.clear();
    cachedHexClipPath = null;
    const toggleBtn = document.getElementById('toggleGalleryViewBtn');
    if (toggleBtn) toggleBtn.style.display = 'none';
}

const rankBlurInput = document.getElementById('rankBlurInput');
const valRankBlur = document.getElementById('val-rankBlur');
if (rankBlurInput && valRankBlur) {
    rankBlurInput.addEventListener('input', (e) => { valRankBlur.value = e.target.value; });
    valRankBlur.addEventListener('change', (e) => { rankBlurInput.value = e.target.value; });
}

function setGalleryVisibility(showGallery) {
    const toggleBtn = document.getElementById('toggleGalleryViewBtn');
    if (toggleBtn) toggleBtn.style.display = 'block';
    mainCanvas.style.display = showGallery ? 'none' : 'block';
    galleryEl.style.display = showGallery ? 'block' : 'none';
}

document.getElementById('toggleGalleryViewBtn')?.addEventListener('click', () => {
    setGalleryVisibility(galleryEl.style.display !== 'block');
});

function ensureItemThumbnails(item) {
    if (item.blurredUrl && item.crispUrl) return;
    const cvsW = mainCanvas.width, cvsH = mainCanvas.height;
    const minSide = Math.min(cvsW, cvsH);
    const scale33 = 33 / minSide;
    const thumbW = lastRefThumbs.w, thumbH = lastRefThumbs.h;
    const crispW = thumbW * 2, crispH = thumbH * 2;
    const scaleCrisp = scale33 * 2;
    const sigma = parseFloat(document.getElementById('val-rankBlur').value) || 0;
    const showOnWhite = document.getElementById('grayOnWhite').checked;
    const showOnBlack = document.getElementById('grayOnBlack').checked;
    const isCropped = document.getElementById('cropToHex')?.checked;

    const crispCvs = document.createElement('canvas');
    crispCvs.width = crispW; crispCvs.height = crispH;
    const ctxCrisp = crispCvs.getContext('2d');

    const crispTempCvs = document.createElement('canvas');
    crispTempCvs.width = crispW; crispTempCvs.height = crispH;
    const ctxCrispTemp = crispTempCvs.getContext('2d');

    renderScaledComposite(
        ctxCrisp, ctxCrispTemp, crispTempCvs,
        cachedBlackPaths.get(item.bKey), cachedGrayPaths.get(item.gKey),
        item.grayRenderMode, crispW, crispH, scaleCrisp, cvsW, cvsH,
        isCropped, showOnWhite, showOnBlack
    );

    item.crispUrl = crispCvs.toDataURL('image/png');

    const sensorCvs = document.createElement('canvas');
    sensorCvs.width = thumbW; sensorCvs.height = thumbH;
    const ctxSensor = sensorCvs.getContext('2d');
    ctxSensor.drawImage(crispCvs, 0, 0, thumbW, thumbH);
    const sData = ctxSensor.getImageData(0, 0, thumbW, thumbH).data;
    const rawGray = new Float32Array(thumbW * thumbH);
    for (let k = 0; k < rawGray.length; k++) rawGray[k] = sData[k * 4];
    const blurredGray = applyGaussianBlurGray(rawGray, thumbW, thumbH, sigma);
    item.blurredUrl = grayFloatToDataURL(blurredGray, thumbW, thumbH);
}

function applyComboToUI(prefix, modeLetter, combo) {
    const modeVal = LETTER_TO_MODE[modeLetter];
    document.querySelector(`input[name="${prefix}_mode"][value="${modeVal}"]`).checked = true;
    if (BASIC_6_COMBOS.has(combo)) {
        document.querySelector(`input[name="${prefix}_combo"][value="${combo}"]`).checked = true;
    } else {
        document.querySelector(`input[name="${prefix}_combo"][value="custom"]`).checked = true;
        document.getElementById(`${prefix}_combo_select`).value = combo;
    }
}

function renderGalleryDOM() {
    if (selected16List.length === 0) return;
    selected16List.forEach(ensureItemThumbnails);

    const imgClass = galleryViewState.showBlurred ? 'pixelated-img' : '';
    const refImgSrc = galleryViewState.showBlurred ? lastRefThumbs.blurredUrl : lastRefThumbs.crispUrl;
    const subHeader = '16 Unique Grays: 8 CHK + 8 CNT (alternating 1-by-1)';

    galleryEl.innerHTML = `
        <div class="rank-toolbar">
            <div class="rank-ref-box">
                <img src="${refImgSrc}" class="${imgClass}">
                <div>
                    <div style="font-weight:bold; font-size:0.85rem; color:#4CAF50;">Reference (${lastRefThumbs.w}×${lastRefThumbs.h} px)</div>
                    <div style="font-size:0.75rem; color:#aaa;">${subHeader}</div>
                </div>
            </div>
            <div class="rank-controls">
                <button class="rank-btn ${!galleryViewState.showBlurred ? 'active' : ''}" id="btnViewCrisp">
                    ✨ Crisp Previews
                </button>
                <button class="rank-btn ${galleryViewState.showBlurred ? 'active' : ''}" id="btnViewBlur">
                    👁 33px + Blur
                </button>
                <button class="rank-btn" id="btnToolbarExportZip" style="background:#9C27B0; border-color:#9C27B0; font-weight:bold;">
                    📦 Download 16 SVGs (ZIP)
                </button>
                <button class="rank-btn" id="btnBackToCanvas" style="background:#2196F3; border-color:#2196F3;">
                    🖼 Back to Canvas
                </button>
            </div>
        </div>
        <div class="rank-grid">
            ${selected16List.map((item) => `
                <div class="rank-card" data-bm="${item.bm}" data-bc="${item.bc}" data-gm="${item.gm}" data-gc="${item.gc}" data-gstyle="${item.grayRenderMode}">
                    <div class="rank-badge">
                        <span>${item.badgeLabel}</span>
                        <span class="rank-score">${item.score.toFixed(1)}%</span>
                    </div>
                    <img src="${galleryViewState.showBlurred ? item.blurredUrl : item.crispUrl}" class="${imgClass}">
                    <div class="rank-title">${item.displayName}</div>
                </div>
            `).join('')}
        </div>
    `;

    document.getElementById('btnViewBlur').onclick = () => { galleryViewState.showBlurred = true; renderGalleryDOM(); };
    document.getElementById('btnViewCrisp').onclick = () => { galleryViewState.showBlurred = false; renderGalleryDOM(); };
    document.getElementById('btnToolbarExportZip').onclick = () => export16SvgZip();
    document.getElementById('btnBackToCanvas').onclick = () => setGalleryVisibility(false);

    galleryEl.querySelectorAll('.rank-card').forEach(card => {
        card.addEventListener('click', () => {
            applyComboToUI('black', card.dataset.bm, card.dataset.bc);
            applyComboToUI('gray', card.dataset.gm, card.dataset.gc);
            document.getElementById('grayRenderMode').value = card.dataset.gstyle;
            setGalleryVisibility(false);
            render();
        });
    });
}

function evaluateCandidateScore(ctxSensor, ctxSensorTemp, sensorTempCvs, bPath, gPath, styleMode, thumbW, thumbH, scale33, cvsW, cvsH, isCropped, showOnWhite, showOnBlack, sigma, refBlurredGray, activeMask) {
    renderScaledComposite(
        ctxSensor, ctxSensorTemp, sensorTempCvs,
        bPath, gPath, styleMode, thumbW, thumbH, scale33, cvsW, cvsH,
        isCropped, showOnWhite, showOnBlack
    );

    const sData = ctxSensor.getImageData(0, 0, thumbW, thumbH).data;
    const rawGray = new Float32Array(thumbW * thumbH);
    for (let k = 0; k < rawGray.length; k++) rawGray[k] = sData[k * 4];
    const blurredGray = applyGaussianBlurGray(rawGray, thumbW, thumbH, sigma);

    return computeSimilarity(refBlurredGray, blurredGray, activeMask);
}

// --- Main 16 Runes auto-selection pipeline (8 CHK + 8 CNT, 16 unique Gray bases) ---
async function compute16RunePatterns() {
    if (!sourceImage.src || !mainCanvas.width) return;
    const btn = document.getElementById('runAutoRankBtn');
    if (btn) btn.disabled = true;

    const cols = parseInt(document.getElementById('colsInput').value);
    const rows = parseInt(document.getElementById('rowsInput').value);
    const cvsW = mainCanvas.width, cvsH = mainCanvas.height;
    const imgData = ctxHidden.getImageData(0, 0, cvsW, cvsH).data;
    const sigma = parseFloat(document.getElementById('val-rankBlur').value) || 0;

    const minSide = Math.min(cvsW, cvsH);
    const scale33 = 33 / minSide;
    const thumbW = Math.max(1, Math.round(cvsW * scale33));
    const thumbH = Math.max(1, Math.round(cvsH * scale33));
    const crispW = thumbW * 2, crispH = thumbH * 2;
    const scaleCrisp = scale33 * 2;

    const hexW = cvsW / (cols * 2 + 1), hexH = cvsH / (rows * 3 + 1);
    const hexPolys = buildHexPolys(cols, rows, hexW, hexH);
    cachedHexClipPath = new Path2D(hexPolysToPathD(hexPolys));

    const sensorCvs = document.createElement('canvas');
    sensorCvs.width = thumbW; sensorCvs.height = thumbH;
    const ctxSensor = sensorCvs.getContext('2d', { willReadFrequently: true });

    const sensorTempCvs = document.createElement('canvas');
    sensorTempCvs.width = thumbW; sensorTempCvs.height = thumbH;
    const ctxSensorTemp = sensorTempCvs.getContext('2d');

    const crispCvs = document.createElement('canvas');
    crispCvs.width = crispW; crispCvs.height = crispH;
    const ctxCrisp = crispCvs.getContext('2d');

    ctxSensor.clearRect(0, 0, thumbW, thumbH);
    ctxSensor.save();
    ctxSensor.scale(scale33, scale33);
    ctxSensor.fillStyle = '#000';
    ctxSensor.fill(cachedHexClipPath);
    ctxSensor.restore();
    const maskData = ctxSensor.getImageData(0, 0, thumbW, thumbH).data;
    const activeMask = new Uint8Array(thumbW * thumbH);
    for (let i = 0; i < activeMask.length; i++) activeMask[i] = maskData[i * 4 + 3] > 64 ? 1 : 0;

    ctxCrisp.fillStyle = '#ffffff';
    ctxCrisp.fillRect(0, 0, crispW, crispH);
    ctxCrisp.save();
    ctxCrisp.scale(scaleCrisp, scaleCrisp);
    ctxCrisp.clip(cachedHexClipPath);
    ctxCrisp.drawImage(hiddenCanvas, 0, 0);
    ctxCrisp.restore();

    const refCrispData = ctxCrisp.getImageData(0, 0, crispW, crispH);
    for (let i = 0; i < refCrispData.data.length; i += 4) {
        const lum = Math.round(refCrispData.data[i]*0.299 + refCrispData.data[i+1]*0.587 + refCrispData.data[i+2]*0.114);
        refCrispData.data[i] = refCrispData.data[i+1] = refCrispData.data[i+2] = lum;
    }
    ctxCrisp.putImageData(refCrispData, 0, 0);
    const refCrispUrl = crispCvs.toDataURL('image/png');

    ctxSensor.drawImage(crispCvs, 0, 0, thumbW, thumbH);
    const refSensorPixels = ctxSensor.getImageData(0, 0, thumbW, thumbH).data;
    const refRawGray = new Float32Array(thumbW * thumbH);
    for (let i = 0; i < refRawGray.length; i++) refRawGray[i] = refSensorPixels[i * 4];
    const refBlurredGray = applyGaussianBlurGray(refRawGray, thumbW, thumbH, sigma);
    const refBlurredUrl = grayFloatToDataURL(refBlurredGray, thumbW, thumbH);

    lastRefThumbs = { blurredUrl: refBlurredUrl, crispUrl: refCrispUrl, w: thumbW, h: thumbH };

    const grayStates = [];
    for (const gm of GRAY_MODES) {
        for (const gc of GRAY_10_COMBOS) {
            grayStates.push({ mLetter: gm, combo: gc, key: `${gm}-${gc}` });
        }
    }

    const blackStates = [];
    for (const bm of ALL_BLACK_MODES) {
        for (const bc of ALL_27_COMBOS) {
            blackStates.push({ mLetter: bm, combo: bc, key: `${bm}-${bc}` });
        }
    }

    cachedBlackPolys.clear();
    cachedGrayPolys.clear();
    cachedBlackPaths.clear();
    cachedGrayPaths.clear();

    for (let i = 0; i < grayStates.length; i++) {
        const gs = grayStates[i];
        if (btn) btn.textContent = `⏳ Gray bases: ${i + 1} / 20...`;
        await new Promise(r => setTimeout(r, 0));

        const gOrig = buildMonoPolygonsData('gray', gs.mLetter, gs.combo, { isNegative: false }, imgData);
        const gNeg  = buildMonoPolygonsData('gray', gs.mLetter, gs.combo, { isNegative: true }, imgData);

        cachedGrayPolys.set(gs.key, { orig: gOrig, neg: gNeg });
        cachedGrayPaths.set(gs.key, {
            orig: polysArrayToPath2D(gOrig),
            neg:  polysArrayToPath2D(gNeg)
        });
    }

    for (let i = 0; i < blackStates.length; i++) {
        const bs = blackStates[i];
        if (i % 12 === 0) {
            if (btn) btn.textContent = `⏳ Black variants: ${i + 1} / 108...`;
            await new Promise(r => setTimeout(r, 0));
        }
        const bPolys = buildMonoPolygonsData('black', bs.mLetter, bs.combo, { isNegative: false }, imgData);
        cachedBlackPolys.set(bs.key, bPolys);
        cachedBlackPaths.set(bs.key, polysArrayToPath2D(bPolys));
    }

    const showOnWhite = document.getElementById('grayOnWhite').checked;
    const showOnBlack = document.getElementById('grayOnBlack').checked;
    const isCropped = document.getElementById('cropToHex')?.checked;

    const pool20Chk = [];
    const pool20Cnt = [];

    for (let pIdx = 0; pIdx < grayStates.length; pIdx++) {
        const gState = grayStates[pIdx];
        const gPath = cachedGrayPaths.get(gState.key);
        const candsChk = [];
        const candsCnt = [];

        if (btn) btn.textContent = `🔍 Evaluating CHK+CNT for Gray ${pIdx + 1} / 20...`;
        await new Promise(r => setTimeout(r, 0));

        for (const bState of blackStates) {
            if (bState.combo === gState.combo) continue;
            const bPath = cachedBlackPaths.get(bState.key);

            const scoreChk = evaluateCandidateScore(
                ctxSensor, ctxSensorTemp, sensorTempCvs, bPath, gPath, 'checkered',
                thumbW, thumbH, scale33, cvsW, cvsH, isCropped, showOnWhite, showOnBlack,
                sigma, refBlurredGray, activeMask
            );
            candsChk.push({
                grayPatternNum: pIdx + 1,
                grayRenderMode: 'checkered',
                bm: bState.mLetter, bc: bState.combo, bKey: bState.key,
                gm: gState.mLetter, gc: gState.combo, gKey: gState.key,
                bgs: getMirrorBackgroundForGray(gState.mLetter, gState.combo),
                score: scoreChk,
                crispUrl: null, blurredUrl: null
            });

            const scoreCnt = evaluateCandidateScore(
                ctxSensor, ctxSensorTemp, sensorTempCvs, bPath, gPath, 'continuous',
                thumbW, thumbH, scale33, cvsW, cvsH, isCropped, showOnWhite, showOnBlack,
                sigma, refBlurredGray, activeMask
            );
            candsCnt.push({
                grayPatternNum: pIdx + 1,
                grayRenderMode: 'continuous',
                bm: bState.mLetter, bc: bState.combo, bKey: bState.key,
                gm: gState.mLetter, gc: gState.combo, gKey: gState.key,
                bgs: getMirrorBackgroundForGray(gState.mLetter, gState.combo),
                score: scoreCnt,
                crispUrl: null, blurredUrl: null
            });
        }

        candsChk.sort((a, b) => b.score - a.score);
        candsCnt.sort((a, b) => b.score - a.score);

        pool20Chk.push(candsChk[0]);
        pool20Cnt.push(candsCnt[0]);
    }

    // Resolve overlaps by similarity score: 16 strictly unique Gray patterns (8 CHK + 8 CNT)
    const combinedPool = [...pool20Chk, ...pool20Cnt];
    combinedPool.sort((a, b) => b.score - a.score);

    const usedGrayKeys = new Set();
    const pickedChk = [];
    const pickedCnt = [];

    for (const cand of combinedPool) {
        if (usedGrayKeys.has(cand.gKey)) continue;
        if (cand.grayRenderMode === 'checkered' && pickedChk.length < 8) {
            pickedChk.push(cand);
            usedGrayKeys.add(cand.gKey);
        } else if (cand.grayRenderMode === 'continuous' && pickedCnt.length < 8) {
            pickedCnt.push(cand);
            usedGrayKeys.add(cand.gKey);
        }
        if (pickedChk.length === 8 && pickedCnt.length === 8) break;
    }

    pickedChk.sort((a, b) => b.score - a.score);
    pickedCnt.sort((a, b) => b.score - a.score);

    const best8Chk = pickedChk.map((item, idx) => ({
        ...item,
        qualityRank: idx + 1,
        badgeLabel: `CHK #${idx + 1}/8`
    }));
    const best8Cnt = pickedCnt.map((item, idx) => ({
        ...item,
        qualityRank: idx + 1,
        badgeLabel: `CNT #${idx + 1}/8`
    }));

    const spreadChk = foldSpreadArray(best8Chk, true);
    const spreadCnt = foldSpreadArray(best8Cnt, false);

    const spread16 = [];
    for (let i = 0; i < 8; i++) {
        spread16.push(spreadChk[i]);
        spread16.push(spreadCnt[i]);
    }

    spread16.forEach((item, idx) => {
        const seqNum = idx + 1;
        const symbol = RUNE_SYMBOLS[idx];
        const styleTag = item.grayRenderMode === 'checkered' ? 'CHK' : 'CNT';
        item.seqNum = seqNum;
        item.symbol = symbol;
        item.styleTag = styleTag;
        item.displayName = `${seqNum} ${symbol} ${item.bm}${item.bc} ${item.gm}${item.gc} ${styleTag}`;
        item.fileName = `${seqNum} ${symbol} ${item.bm}${item.bc} ${item.gm}${item.gc} ${item.bgs.primary.code} ${styleTag}.svg`;
    });

    selected16List = spread16;
    cachedRuneSignature = getRuneCacheSignature();

    if (btn) {
        btn.disabled = false;
        btn.textContent = '🔍 Recalculate 20+20 → 16';
    }
}

document.getElementById('runAutoRankBtn')?.addEventListener('click', async () => {
    await compute16RunePatterns();
    setGalleryVisibility(true);
    renderGalleryDOM();
});

// --- Export 16 SVGs as a ZIP archive using processed Clipper boolean pipeline ---
async function export16SvgZip() {
    const expBtn = document.getElementById('exportTopSvgZipBtn');
    const toolbarBtn = document.getElementById('btnToolbarExportZip');

    if (selected16List.length === 0 || cachedRuneSignature !== getRuneCacheSignature()) {
        await compute16RunePatterns();
        if (galleryEl.style.display === 'block') renderGalleryDOM();
    }

    if (expBtn) expBtn.disabled = true;
    if (toolbarBtn) toolbarBtn.disabled = true;

    try {
        const cols = parseInt(document.getElementById('colsInput').value);
        const rows = parseInt(document.getElementById('rowsInput').value);
        const cvsW = mainCanvas.width, cvsH = mainCanvas.height;
        const hexW = cvsW / (cols * 2 + 1), hexH = cvsH / (rows * 3 + 1);
        const isCropped = document.getElementById('cropToHex')?.checked;
        const showOnWhite = document.getElementById('grayOnWhite').checked;
        const showOnBlack = document.getElementById('grayOnBlack').checked;
        const hexPolys = buildHexPolys(cols, rows, hexW, hexH);
        const stencilOpts = getStencilSettings();

        const zipFiles = [];

        for (let i = 0; i < selected16List.length; i++) {
            const item = selected16List[i];
            const statusText = `📦 Processing SVG: ${i + 1} / 16...`;
            if (expBtn) expBtn.textContent = statusText;
            if (toolbarBtn) toolbarBtn.textContent = statusText;
            await new Promise(r => setTimeout(r, 0));

            const blackPolys = cachedBlackPolys.get(item.bKey);
            const grayPolys = cachedGrayPolys.get(item.gKey);
            const bgPolys = cachedBlackPolys.get(item.bgs.primary.key);
            const styleTag = item.styleTag || (item.grayRenderMode === 'checkered' ? 'CHK' : 'CNT');
            const rootSvgId = `Layer_Print_${item.bm}${item.bc}_${item.gm}${item.gc}_${item.bgs.primary.code}_${styleTag}`;

            const svgStr = await buildProcessedMonoSvg({
                rootSvgId,
                cols,
                rows,
                cvsW,
                cvsH,
                bgPolys,
                isCropped,
                hexPolys,
                blackPolys,
                grayOrigPolys: grayPolys.orig,
                grayNegPolys: grayPolys.neg,
                blackCombo: item.bc,
                grayCombo: item.gc,
                bgCombo: item.bgs.primary.combo,
                grayRenderMode: item.grayRenderMode,
                isBlackEnabled: true,
                isGrayEnabled: true,
                showOnWhite,
                showOnBlack,
                ...stencilOpts,
                appVersion: APP_VERSION
            });

            zipFiles.push({ name: item.fileName, content: svgStr });
        }

        const zipBlob = buildZipBlob(zipFiles);
        const url = URL.createObjectURL(zipBlob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `16 Runes ${APP_VERSION} ${cols}x${rows}.zip`;
        link.click();
        URL.revokeObjectURL(url);
    } catch (err) {
        console.error('ZIP export error:', err);
        alert(`ZIP export failed: ${err.message}`);
    } finally {
        if (expBtn) {
            expBtn.disabled = false;
            expBtn.textContent = '📦 Download 16 SVGs (ZIP)';
        }
        if (toolbarBtn) {
            toolbarBtn.disabled = false;
            toolbarBtn.textContent = '📦 Download 16 SVGs (ZIP)';
        }
    }
}

document.getElementById('exportTopSvgZipBtn')?.addEventListener('click', export16SvgZip);

initApp();