// ============================================================
//  MR 영상 업로드 & 웹 뷰어 (Cloudflare R2 + NiiVue)
//  - Bruker MR 폴더(또는 DICOM 폴더 · .nii.gz · .nrrd) 드래그&드롭
//  - 브라우저 내에서 T2(RARE) · 3D TOF(FLASH) 자동 분류 → 경량 8-bit .nii.gz 압축
//    (130 MB 원본 fid · Localizer · FieldMap은 읽지 않고 건너뜀)
//  - Cloudflare Worker(Firebase Auth 토큰 검증)를 통해 비공개 R2 버킷에 저장
//  - Firestore rats 문서의 mrScans 배열에 메타데이터만 저장 (기존 필드 불변)
//  - NiiVue는 뷰어를 열 때만 동적 로드 (평소 모바일 로딩 부담 0)
// ============================================================

const MR_WORKER_URL = 'https://rlm-mr-api.dawonyoowork.workers.dev';
const MR_NIIVUE_CDN = 'https://cdn.jsdelivr.net/npm/@niivue/niivue@0.46.0/+esm';
const MR_MEM_CACHE_MAX = 15;
const MR_DISK_CACHE_MAX = 30;
const MR_DISK_CACHE_NAME = 'rlm-mr-blob-v1';

let mrStaged = [];          // 업로드 대기 목록
let mrStageDocId = null;
let mrStageRatId = null;
let mrCurrentList = [];     // 현재 상세 페이지 개체의 mrScans
let mrCurrentDocId = null;
let mrGalleryFilter = 'all'; // 'all' | 'mr' | 'photo'
let mrLoadSeq = 0;          // 빠른 탭 전환 시 이전 응답 무시용 시퀀스
const mrBlobCache = new Map(); // key -> Blob (메모리 LRU 캐시)
let mrNvModule = null;      // 동적 로드된 NiiVue 모듈 캐시
let mrNv = null;            // NiiVue 인스턴스
let mrViewerState = {
    idx: 0,
    t2Slice: 'axial',
    tofView: '3d',          // '3d' | 'multi'
    tofRender: 'vr_red',    // 'vr_red' | 'vr_silver' | 'mip'
    dragTool: 'measurement',// 'measurement' | 'contrast' | 'pan'
    crosshair: false,
    radiological: true,
    volScaleMax: 100,
    blobUrl: null,
    loading: false,
};

function mrEsc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function mrFmtBytes(n) {
    if (!(n > 0)) return '-';
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
    return Math.round(n / 1024) + ' KB';
}

// ============================================================
//  1. 랫드 상세 통합 갤러리 (사진 + MR 한눈에 보기)
// ============================================================
const MR_TP_WEIGHT = { 'D00':-1, 'D0':0, 'D2':2, 'W1':7, 'W2':14, 'W3':21, 'W4':28, 'W5':35, 'W6':42, 'W7':49, 'W8':56, 'W9':63, 'W10':70, 'W11':77, 'W12':84, '사망전':9990, 'Death':9990, '기타':9995, 'none':9999 };

function mrTileSvg(isTof) {
    if (isTof) {
        return `<svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
            <path d="M20 34V22M20 22C20 17 15 15 11 11M20 22C20 17 25 15 29 11M14 14C14 10 17 7 20 7C23 7 26 10 26 14" stroke="#F07178" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
            <circle cx="20" cy="7" r="2.2" fill="#FFD166"/>
            <circle cx="11" cy="11" r="1.8" fill="#F07178"/>
            <circle cx="29" cy="11" r="1.8" fill="#F07178"/>
        </svg>`;
    }
    return `<svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
        <ellipse cx="20" cy="20" rx="13" ry="15" stroke="#8AB4F8" stroke-width="1.8" stroke-opacity="0.85"/>
        <ellipse cx="20" cy="20" rx="8" ry="10" stroke="#8AB4F8" stroke-width="1.2" stroke-dasharray="2.5 2.5" stroke-opacity="0.65"/>
        <line x1="20" y1="6" x2="20" y2="34" stroke="#8AB4F8" stroke-width="1" stroke-opacity="0.45"/>
    </svg>`;
}

function mrBuildMrTileHtml(s, idx, docId) {
    const isTof = s.modality === 'TOF';
    const tagBg = isTof ? 'rgba(201,37,45,0.92)' : 'rgba(43,95,138,0.92)';
    const tpTxt = (s.timepoint && s.timepoint !== 'none') ? ` ${s.timepoint}` : '';
    const dimsTxt = Array.isArray(s.dims) ? s.dims.join('×') : '';
    const sizeTxt = mrFmtBytes(s.sizeBytes);
    const subLine = s.memo ? s.memo : (isTof ? '클릭하여 3D 보기' : '클릭하여 슬라이스 보기');

    const bodyHtml = s.thumb
        ? `<img src="${s.thumb}" alt="${mrEsc(s.modality + tpTxt)}" draggable="false" style="width:100%; height:100%; object-fit:cover; display:block; user-select:none; -webkit-user-drag:none;">`
        : `<div style="width:100%; height:100%; background:linear-gradient(160deg,#151C26 0%,#090C11 100%); display:flex; flex-direction:column; align-items:center; justify-content:center; padding:24px 8px 36px; box-sizing:border-box; gap:4px;">
                ${mrTileSvg(isTof)}
                ${dimsTxt ? `<div class="mono" style="font-size:0.68rem; color:#B7C4D6;">${mrEsc(dimsTxt)}</div>` : ''}
                <div class="mono" style="font-size:0.66rem; color:#7E8FA6;">${mrEsc(sizeTxt)}</div>
           </div>`;

    return `
    <div data-media-kind="mr" onclick="mrOpenViewer(${idx})" title="${mrEsc((s.scanDate || '') + tpTxt + ' ' + s.modality + (s.memo ? ' · ' + s.memo : ''))}"
         style="position:relative; aspect-ratio:1/1; border:1px solid var(--ink); border-radius:2px; overflow:hidden; background:#090C11; cursor:pointer;">
        ${bodyHtml}
        <div class="mono" style="position:absolute; top:5px; left:5px; background:${tagBg}; color:#fff; padding:2px 6px; border-radius:2px; font-size:0.7rem; font-weight:700; pointer-events:none; z-index:5; letter-spacing:0.01em;">
            ${isTof ? 'TOF 3D' : 'T2'}${mrEsc(tpTxt)}
        </div>
        <button type="button" onclick="event.stopPropagation(); mrDeleteScan('${mrEsc(docId)}', ${idx})" aria-label="MR 영상 삭제"
                style="position:absolute; top:5px; right:5px; background:rgba(211,47,47,0.85); color:white; border:none; border-radius:50%; width:26px; height:26px; font-size:11px; cursor:pointer; display:flex; align-items:center; justify-content:center; z-index:10;">✖</button>
        <div style="position:absolute; bottom:0; left:0; width:100%; background:linear-gradient(to top, rgba(0,0,0,0.88) 65%, rgba(0,0,0,0.45)); color:#fff; font-size:0.72rem; padding:4px 5px; box-sizing:border-box; z-index:5; text-align:center;">
            <div class="mono" style="color:${isTof ? '#FFB4B8' : '#A8D0F8'}; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${mrEsc(s.scanDate || '-')} · ${mrEsc(sizeTxt)}</div>
            <div style="color:#E5E7EB; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${mrEsc(subLine)}</div>
        </div>
    </div>`;
}

function mrBuildPhotoTileHtml(p, index, docId) {
    let rMarkHtml = '';
    if (p.rMark && p.rMark !== 'none') {
        let posStyle = '';
        if (p.rMark === 'right') posStyle = 'top:50%; right:5px; transform:translateY(-50%);';
        if (p.rMark === 'left') posStyle = 'top:50%; left:5px; transform:translateY(-50%);';
        if (p.rMark === 'top') posStyle = 'top:5px; left:50%; transform:translateX(-50%);';
        if (p.rMark === 'bottom') posStyle = 'bottom:28px; left:50%; transform:translateX(-50%);';
        rMarkHtml = `<div style="position:absolute; ${posStyle} font-weight:900; color:#ffeb3b; text-shadow:1px 1px 3px #000; font-size:1.1rem; pointer-events:none; z-index:6;">R</div>`;
    }
    const tpTxt = (p.timepoint && p.timepoint !== 'none') ? `[${p.timepoint}]` : '';
    const topLabel = [p.photoDate || '', tpTxt].filter(Boolean).join(' ');
    const fName = p.originalName || '';
    const memoTxt = p.memo || '';

    return `
    <div data-media-kind="photo" style="position:relative; aspect-ratio:1/1; border:1px solid var(--rule); border-radius:2px; overflow:hidden; background:#000;">
        <img src="${mrEsc(p.url)}" alt="${mrEsc(fName || topLabel || '개체 사진')}" draggable="false"
             style="width:100%; height:100%; object-fit:cover; display:block; cursor:pointer; user-select:none; -webkit-user-drag:none;"
             onclick="openPhotoViewer(${index})">
        ${topLabel ? `<div class="mono" style="position:absolute; top:5px; left:5px; background:rgba(35,40,46,0.9); color:var(--paper); padding:2px 6px; border-radius:2px; font-size:0.7rem; font-weight:700; pointer-events:none; z-index:5; max-width:calc(100% - 40px); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${mrEsc(topLabel)}</div>` : ''}
        ${rMarkHtml}
        <button type="button" data-del-photo="${index}" data-doc="${mrEsc(docId)}" aria-label="사진 삭제"
                style="position:absolute; top:5px; right:5px; background:rgba(211,47,47,0.85); color:white; border:none; border-radius:50%; width:26px; height:26px; font-size:11px; cursor:pointer; display:flex; align-items:center; justify-content:center; z-index:10;">✖</button>
        <div style="position:absolute; bottom:0; left:0; width:100%; background:linear-gradient(to top, rgba(0,0,0,0.85) 65%, rgba(0,0,0,0.4)); color:white; font-size:0.72rem; padding:4px 5px; text-align:center; box-sizing:border-box; z-index:5; pointer-events:none;">
            ${fName ? `<div style="color:#aed581; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${mrEsc(fName)}</div>` : ''}
            <div style="color:#E5E7EB; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${mrEsc(memoTxt || (fName ? '' : '사진'))}</div>
        </div>
    </div>`;
}

window.mrFilterGallery = function(docId, kind) {
    mrGalleryFilter = kind || 'all';
    const grid = document.getElementById(`photo-gallery`);
    if (!grid) return;
    const tiles = grid.querySelectorAll('[data-media-kind]');
    let visible = 0;
    tiles.forEach(el => {
        const show = (mrGalleryFilter === 'all') || (el.dataset.mediaKind === mrGalleryFilter);
        el.style.display = show ? '' : 'none';
        if (show) visible++;
    });
    const emptyEl = document.getElementById(`media-empty-${docId}`);
    if (emptyEl) {
        emptyEl.style.display = visible === 0 ? 'block' : 'none';
        emptyEl.textContent = mrGalleryFilter === 'mr' ? '등록된 MR 영상이 없습니다.'
                            : mrGalleryFilter === 'photo' ? '등록된 사진이 없습니다.'
                            : '등록된 사진이나 MR 영상이 없습니다.';
    }
    ['all', 'mr', 'photo'].forEach(k => {
        const btn = document.getElementById(`media-tab-${docId}-${k}`);
        if (!btn) return;
        const on = (k === mrGalleryFilter);
        btn.style.background = on ? 'var(--ink)' : 'var(--sheet)';
        btn.style.color = on ? '#fff' : 'var(--ink)';
        btn.style.borderColor = on ? 'var(--ink)' : 'var(--rule)';
    });
};

function mrRenderSection(docId, rat) {
    mrCurrentDocId = docId;
    mrStageDocId = docId;
    mrStageRatId = rat.ratId || docId;
    mrGalleryFilter = 'all';

    const scans = Array.isArray(rat.mrScans) ? rat.mrScans.slice() : [];
    scans.sort((a, b) => String(a.scanDate || '').localeCompare(String(b.scanDate || ''))
                      || (MR_TP_WEIGHT[a.timepoint] ?? 9999) - (MR_TP_WEIGHT[b.timepoint] ?? 9999)
                      || String(a.modality || '').localeCompare(String(b.modality || '')));
    mrCurrentList = scans;
    mrStaged = [];

    const photos = Array.isArray(window.currentRatPhotos) ? window.currentRatPhotos : [];
    const totalCount = scans.length + photos.length;

    // 통합 갤러리 탭 카운트 갱신
    const setTab = (k, label) => {
        const el = document.getElementById(`media-tab-${docId}-${k}`);
        if (el) el.textContent = label;
    };
    setTab('all', `전체 ${totalCount}`);
    setTab('mr', `MR ${scans.length}`);
    setTab('photo', `사진 ${photos.length}`);

    const grid = document.getElementById('photo-gallery');
    if (!grid) return;

    // 사진 + MR을 날짜·시점 순으로 한 흐름에 병합
    const merged = [];
    scans.forEach((s, mrIdx) => {
        merged.push({
            kind: 'mr',
            date: s.scanDate || '',
            tpW: MR_TP_WEIGHT[s.timepoint] ?? 9999,
            order: s.modality === 'T2' ? 0 : 1,
            ts: s.uploadedAt || '',
            html: mrBuildMrTileHtml(s, mrIdx, docId),
        });
    });
    photos.forEach((p, photoIdx) => {
        merged.push({
            kind: 'photo',
            date: p.photoDate || '',
            tpW: MR_TP_WEIGHT[p.timepoint] ?? 9999,
            order: 2,
            ts: p.timestamp || '',
            html: mrBuildPhotoTileHtml(p, photoIdx, docId),
        });
    });
    merged.sort((a, b) => {
        if (a.date && b.date && a.date !== b.date) return a.date.localeCompare(b.date);
        if (a.date && !b.date) return -1;
        if (!a.date && b.date) return 1;
        if (a.tpW !== b.tpW) return a.tpW - b.tpW;
        if (a.order !== b.order) return a.order - b.order;
        return String(a.ts).localeCompare(String(b.ts));
    });

    grid.innerHTML = merged.map(m => m.html).join('') +
        `<div id="media-empty-${mrEsc(docId)}" style="display:${merged.length ? 'none' : 'block'}; grid-column:1/-1; color:var(--ink-soft); font-size:0.84rem; padding:12px 4px;">등록된 사진이나 MR 영상이 없습니다.</div>`;
    mrFilterGallery(docId, 'all');
}

// ============================================================
//  2. 폴더/파일 스캔 → 시리즈 자동 분류 (T2 / TOF / NIfTI)
// ============================================================
function mrParseDateFromPath(path) {
    // 예: LDH_34_1_1_260414_... 또는 20260414
    const m8 = String(path).match(/(202\d)(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])/);
    if (m8) return `${m8[1]}-${m8[2]}-${m8[3]}`;
    const m6 = String(path).match(/(?:^|[_\-/\\])(2[4-9])(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:$|[_\-/\\])/);
    if (m6) return `20${m6[1]}-${m6[2]}-${m6[3]}`;
    return getTodayStr();
}

async function mrCollectDroppedMixed(dataTransfer) {
    const mrOut = [];
    const imgOut = [];
    const items = Array.from(dataTransfer.items || []);
    const isImgName = (low) => /\.(png|jpe?g|webp|gif|bmp|avif|jfif)$/i.test(low);
    const isMrName = (low) => low.endsWith('.dcm') || low === 'method' || low.endsWith('.nii') || low.endsWith('.nii.gz') || low.endsWith('.nrrd');

    async function walkEntry(entry, prefix) {
        if (!entry) return;
        if (entry.isFile) {
            const name = entry.name || '';
            const low = name.toLowerCase();
            if (isMrName(low)) {
                await new Promise(res => {
                    entry.file(f => { mrOut.push({ file: f, relPath: prefix + name }); res(); }, () => res());
                });
            } else if (isImgName(low)) {
                await new Promise(res => {
                    entry.file(f => { imgOut.push(f); res(); }, () => res());
                });
            }
        } else if (entry.isDirectory) {
            const reader = entry.createReader();
            const readAll = async () => {
                const batch = await new Promise(res => reader.readEntries(res, () => res([])));
                if (!batch.length) return;
                for (const ch of batch) await walkEntry(ch, prefix + entry.name + '/');
                await readAll();
            };
            await readAll();
        }
    }
    const entries = items.map(it => it.webkitGetAsEntry && it.webkitGetAsEntry()).filter(Boolean);
    if (entries.length) {
        for (const e of entries) await walkEntry(e, '');
    } else {
        Array.from(dataTransfer.files || []).forEach(f => {
            const low = (f.name || '').toLowerCase();
            if (isMrName(low)) mrOut.push({ file: f, relPath: f.webkitRelativePath || f.name });
            else if ((f.type && f.type.startsWith('image/')) || isImgName(low)) imgOut.push(f);
        });
    }
    return { mrFiles: mrOut, imgFiles: imgOut };
}

window.mrUnifiedDrop = async function(e, docId, ratId) {
    e.preventDefault();
    const dz = document.getElementById(`photo-dropzone-${docId}`);
    if (dz) { dz.style.background = 'var(--paper)'; dz.style.borderColor = 'var(--rule)'; dz.style.color = 'var(--ink-soft)'; }
    const box = document.getElementById(`mr-staging-${docId}`);
    try {
        const { mrFiles, imgFiles } = await mrCollectDroppedMixed(e.dataTransfer);
        if (imgFiles.length && typeof addFilesToStage === 'function') {
            addFilesToStage(imgFiles, docId);
        }
        if (mrFiles.length) {
            if (box) { box.style.display = 'block'; box.innerHTML = `<div style="font-size:0.84rem; color:var(--ink-soft);">MR 폴더 스캔 중... (원본 fid 제외)</div>`; }
            await mrStageFiles(mrFiles, docId, ratId);
        }
        if (!imgFiles.length && !mrFiles.length) {
            alert('사진(JPG/PNG 등) 또는 MR 폴더(DICOM / .nii.gz / .nrrd)를 끌어다 놓아주세요.');
        }
    } catch (err) {
        console.error(err);
        alert('파일 스캔 실패: ' + err.message);
    }
};

window.mrHandleDrop = window.mrUnifiedDrop;

window.mrHandleFileInput = async function(e, docId, ratId) {
    const raw = Array.from(e.target.files || []);
    e.target.value = '';
    if (!raw.length) return;
    const box = document.getElementById(`mr-staging-${docId}`);
    if (box) { box.style.display = 'block'; box.innerHTML = `<div style="font-size:0.85rem; color:var(--ink-soft);">선택한 파일 분석 중...</div>`; }
    const files = raw.filter(f => {
        const low = f.name.toLowerCase();
        return low.endsWith('.dcm') || low === 'method' || low.endsWith('.nii') || low.endsWith('.nii.gz') || low.endsWith('.nrrd');
    }).map(f => ({ file: f, relPath: f.webkitRelativePath || f.name }));
    await mrStageFiles(files, docId, ratId);
};

async function mrStageFiles(fileObjs, docId, ratId) {
    mrStageDocId = docId;
    mrStageRatId = ratId;
    const items = [];

    // 1) 이미 변환된 .nii / .nii.gz / .nrrd 파일
    const prebuilt = fileObjs.filter(x => /\.(nii\.gz|nii|nrrd)$/i.test(x.file.name));
    prebuilt.forEach((x, idx) => {
        const isTof = /tof|mra|angio|flash/i.test(x.relPath);
        items.push({
            id: 'mr_' + Date.now() + '_f_' + idx,
            kind: 'volume',
            file: x.file,
            relPath: x.relPath,
            checked: true,
            modality: isTof ? 'TOF' : 'T2',
            timepoint: 'W4',
            scanDate: mrParseDateFromPath(x.relPath),
            label: x.file.name,
            detail: mrFmtBytes(x.file.size),
            smooth: false,
            memo: '',
        });
    });

    // 2) Bruker / DICOM 폴더 시리즈 묶기
    const dcmByDir = {};
    const methodByDir = {};
    for (const x of fileObjs) {
        const norm = x.relPath.replace(/\\/g, '/');
        const dir = norm.includes('/') ? norm.slice(0, norm.lastIndexOf('/')) : '';
        const low = x.file.name.toLowerCase();
        if (low.endsWith('.dcm')) {
            (dcmByDir[dir] = dcmByDir[dir] || []).push(x);
        } else if (low === 'method') {
            methodByDir[dir] = x.file;
        }
    }

    // 시리즈별 method 텍스트 조회 (dicom 폴더가 .../3/pdata/1/dicom 이면 상위 .../3/method 찾기)
    async function findMethod(dir) {
        let cur = dir;
        for (let up = 0; up < 5; up++) {
            if (methodByDir[cur]) {
                try {
                    const txt = await methodByDir[cur].text();
                    const m = txt.match(/##\$Method=<([^>]+)>/);
                    return m ? m[1] : '';
                } catch { return ''; }
            }
            if (!cur.includes('/')) break;
            cur = cur.slice(0, cur.lastIndexOf('/'));
        }
        return '';
    }

    const seriesEntries = Object.entries(dcmByDir).sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
    const rawSeries = [];
    for (const [dir, list] of seriesEntries) {
        if (list.length < 5) continue;   // Localizer (1~4장) 자동 제외
        const method = await findMethod(dir);
        if (/FieldMap|B0Map/i.test(method)) continue;   // FieldMap 자동 제외

        // 첫 번째 슬라이스 헤더만 빠르게 파싱해 방향/크기 확인
        let info = null;
        try {
            const buf = await list[0].file.arrayBuffer();
            info = mrParseDicomSlice(buf, true);
        } catch (err) { console.warn('DICOM 헤더 파싱 실패:', dir, err); }
        if (!info || !info.rows || !info.cols) continue;

        const isFlash = /FLASH/i.test(method) || list.length >= 80;
        const isRare = /RARE|T2/i.test(method);
        const modality = isFlash ? 'TOF' : (isRare ? 'T2' : (list.length >= 60 ? 'TOF' : 'T2'));
        const orient = mrGuessPlane(info.iop);
        const seg = dir.split('/').filter(Boolean);
        const serNo = seg.find(s => /^\d+$/.test(s)) || seg[seg.length - 1] || 'series';

        rawSeries.push({
            dir, list, method, info, modality, orient, serNo,
            date: mrParseDateFromPath(dir),
        });
    }

    // 기본 체크 선택: TOF는 가장 큰 시리즈(>=30장), T2는 Axial 우선(없으면 가장 많은 슬라이스)
    const maxTof = rawSeries.filter(s => s.modality === 'TOF').sort((a, b) => b.list.length - a.list.length)[0];
    const maxT2Ax = rawSeries.filter(s => s.modality === 'T2' && s.orient === 'Axial').sort((a, b) => b.list.length - a.list.length)[0];
    const maxT2Any = rawSeries.filter(s => s.modality === 'T2').sort((a, b) => b.list.length - a.list.length)[0];
    const pickT2 = maxT2Ax || maxT2Any;

    rawSeries.forEach((s, idx) => {
        const autoChecked = (s === maxTof) || (s === pickT2);
        items.push({
            id: 'mr_' + Date.now() + '_s_' + idx,
            kind: 'dicomSeries',
            files: s.list.map(x => x.file),
            checked: autoChecked,
            modality: s.modality,
            timepoint: 'W4',
            scanDate: s.date,
            label: `Series ${s.serNo} (${s.orient})`,
            detail: `${s.info.cols}×${s.info.rows}×${s.list.length}장${s.method ? ' · ' + s.method : ''}`,
            smooth: s.modality === 'TOF',
            memo: '',
        });
    });

    mrStaged = items;
    mrRenderStaging(docId);
}

function mrGuessPlane(iop) {
    if (!iop || iop.length < 6) return '';
    const nx = Math.abs(iop[1] * iop[5] - iop[2] * iop[4]);
    const ny = Math.abs(iop[2] * iop[3] - iop[0] * iop[5]);
    const nz = Math.abs(iop[0] * iop[4] - iop[1] * iop[3]);
    if (nz >= nx && nz >= ny) return 'Axial';
    if (ny >= nx && ny >= nz) return 'Coronal';
    return 'Sagittal';
}

function mrRenderStaging(docId) {
    const box = document.getElementById(`mr-staging-${docId}`);
    if (!box) return;
    if (!mrStaged.length) {
        box.style.display = 'block';
        box.innerHTML = `<div style="font-size:0.84rem; color:var(--stamp);">사용 가능한 MR 시리즈(5장 이상 DICOM 또는 .nii.gz/.nrrd)를 찾지 못했습니다.</div>`;
        return;
    }
    const tpOpts = ['W1', 'W4', 'W8', 'W12', '사망전', '기타', 'none'].map(v =>
        `<option value="${v}">${v === 'none' ? '시점 없음' : v}</option>`).join('');

    box.style.display = 'block';
    box.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; border-bottom:1px solid var(--ink); padding-bottom:5px;">
        <b style="font-size:0.86rem; color:var(--ink);">감지된 MR 시리즈 (${mrStaged.length}건) — 올릴 항목 선택</b>
        <button type="button" class="btn-small" style="background:var(--sheet); color:var(--ink-soft); border:1px solid var(--rule);" onclick="mrClearStaging('${mrEsc(docId)}')">취소</button>
    </div>
    <div style="display:flex; flex-direction:column; gap:8px; margin-bottom:10px;">
        ${mrStaged.map((it, i) => `
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; padding:8px; background:var(--sheet); border:1px solid var(--rule); border-radius:2px; font-size:0.82rem;">
            <input type="checkbox" ${it.checked ? 'checked' : ''} onchange="mrStaged[${i}].checked = this.checked" style="width:auto; transform:scale(1.15);">
            <div style="min-width:150px;">
                <b style="color:var(--ink);">${mrEsc(it.label)}</b>
                <div class="mono" style="font-size:0.74rem; color:var(--ink-soft);">${mrEsc(it.detail)}</div>
            </div>
            <select onchange="mrStaged[${i}].modality = this.value; mrStaged[${i}].smooth = (this.value==='TOF'); mrRenderStaging('${mrEsc(docId)}');"
                    style="width:82px; padding:4px; border:1px solid #C9C5B8; border-radius:2px; font-weight:700;">
                <option value="T2" ${it.modality === 'T2' ? 'selected' : ''}>T2</option>
                <option value="TOF" ${it.modality === 'TOF' ? 'selected' : ''}>TOF 3D</option>
            </select>
            <select onchange="mrStaged[${i}].timepoint = this.value" style="width:86px; padding:4px; border:1px solid #C9C5B8; border-radius:2px;">
                ${tpOpts.replace(`value="${it.timepoint}"`, `value="${it.timepoint}" selected`)}
            </select>
            <input type="date" value="${mrEsc(it.scanDate)}" onchange="mrStaged[${i}].scanDate = this.value"
                   style="width:126px; padding:4px; border:1px solid #C9C5B8; border-radius:2px;">
            ${it.kind === 'dicomSeries' && it.modality === 'TOF' ? `
            <label style="display:inline-flex; align-items:center; gap:4px; font-size:0.76rem; color:var(--ink-soft); cursor:pointer;">
                <input type="checkbox" ${it.smooth ? 'checked' : ''} onchange="mrStaged[${i}].smooth = this.checked" style="width:auto;">3D 스무딩
            </label>` : ''}
            <input type="text" value="${mrEsc(it.memo)}" oninput="mrStaged[${i}].memo = this.value" placeholder="메모 (선택)"
                   style="flex:1; min-width:110px; padding:4px 6px; border:1px solid #C9C5B8; border-radius:2px;">
        </div>`).join('')}
    </div>
    <div id="mr-upload-prog-${mrEsc(docId)}" style="display:none; font-size:0.8rem; color:var(--ink-blue); margin-bottom:8px; font-weight:700;"></div>
    <button type="button" id="mr-upload-btn-${mrEsc(docId)}" class="btn btn-green" style="width:100%; padding:9px; font-weight:700;"
            onclick="mrUploadSelected('${mrEsc(docId)}')">선택한 MR 압축 &amp; R2 업로드</button>`;
}

window.mrClearStaging = function(docId) {
    mrStaged = [];
    const box = document.getElementById(`mr-staging-${docId}`);
    if (box) { box.style.display = 'none'; box.innerHTML = ''; }
};

// ============================================================
//  3. 순수 JS DICOM 파서 + 8-bit NIfTI-1 (.nii.gz) 생성기
// ============================================================
const MR_LONG_VRS = new Set(['OB', 'OD', 'OF', 'OL', 'OW', 'SQ', 'UC', 'UN', 'UR', 'UT']);

function mrParseDicomSlice(arrayBuffer, headerOnly = false) {
    const u8 = new Uint8Array(arrayBuffer);
    const dv = new DataView(arrayBuffer);
    const n = u8.length;
    const dec = new TextDecoder('ascii');
    let pos = (n > 132 && dec.decode(u8.subarray(128, 132)) === 'DICM') ? 132 : 0;

    function skipUndefSeq(p) {
        let depth = 1;
        while (p + 8 <= n && depth > 0) {
            const g = dv.getUint16(p, true), e = dv.getUint16(p + 2, true);
            const ln = dv.getUint32(p + 4, true);
            if (g === 0xFFFE && e === 0xE0DD) { p += 8; depth--; }
            else if (g === 0xFFFE && e === 0xE000) { p += 8; if (ln !== 0xFFFFFFFF) p += ln; }
            else if (g === 0xFFFE && e === 0xE00D) { p += 8; }
            else {
                const vr = dec.decode(u8.subarray(p + 4, p + 6));
                if (MR_LONG_VRS.has(vr)) {
                    const l2 = dv.getUint32(p + 8, true);
                    p += 12;
                    if (l2 === 0xFFFFFFFF) depth++; else p += l2;
                } else {
                    const l2 = dv.getUint16(p + 6, true);
                    p += 8 + l2;
                }
            }
        }
        return p;
    }

    const out = {
        rows: 0, cols: 0, bitsAllocated: 16, pixelRep: 0,
        pixelSpacing: [1, 1], sliceThickness: 1, spacingBetween: 0,
        ipp: null, iop: null, instanceNum: 0,
        slope: 1, intercept: 0, pixels: null,
    };

    while (pos + 8 <= n) {
        const g = dv.getUint16(pos, true), e = dv.getUint16(pos + 2, true);
        if (g === 0xFFFE) { pos += 8; continue; }
        const vr = dec.decode(u8.subarray(pos + 4, pos + 6));
        let len, vstart;
        if (MR_LONG_VRS.has(vr)) {
            if (pos + 12 > n) break;
            len = dv.getUint32(pos + 8, true);
            vstart = pos + 12;
        } else {
            len = dv.getUint16(pos + 6, true);
            vstart = pos + 8;
        }
        if (len === 0xFFFFFFFF) { pos = skipUndefSeq(vstart); continue; }
        if (vstart + len > n) break;

        if (g === 0x7FE0 && e === 0x0010) {
            if (!headerOnly) {
                const count = out.rows * out.cols;
                const px = new Float32Array(count);
                if (out.bitsAllocated === 16) {
                    const signed = out.pixelRep === 1;
                    for (let i = 0; i < count; i++) {
                        const raw = signed ? dv.getInt16(vstart + i * 2, true) : dv.getUint16(vstart + i * 2, true);
                        px[i] = raw * out.slope + out.intercept;
                    }
                } else if (out.bitsAllocated === 8) {
                    for (let i = 0; i < count; i++) px[i] = u8[vstart + i] * out.slope + out.intercept;
                }
                out.pixels = px;
            }
            break;
        }

        const key = (g << 16) | e;
        if (key === 0x00280010) out.rows = dv.getUint16(vstart, true);
        else if (key === 0x00280011) out.cols = dv.getUint16(vstart, true);
        else if (key === 0x00280100) out.bitsAllocated = dv.getUint16(vstart, true);
        else if (key === 0x00280103) out.pixelRep = dv.getUint16(vstart, true);
        else if (key === 0x00280030 || key === 0x00200032 || key === 0x00200037 ||
                 key === 0x00180050 || key === 0x00180088 || key === 0x00200013 ||
                 key === 0x00281052 || key === 0x00281053) {
            const s = dec.decode(u8.subarray(vstart, vstart + len)).replace(/\0+$/, '').trim();
            if (key === 0x00280030) {
                const p = s.split('\\').map(Number);
                if (p.length >= 2 && p[0] > 0 && p[1] > 0) out.pixelSpacing = p;
            } else if (key === 0x00200032) {
                const p = s.split('\\').map(Number);
                if (p.length >= 3) out.ipp = p;
            } else if (key === 0x00200037) {
                const p = s.split('\\').map(Number);
                if (p.length >= 6) out.iop = p;
            } else if (key === 0x00180050) { const v = Number(s); if (v > 0) out.sliceThickness = v; }
            else if (key === 0x00180088) { const v = Number(s); if (v > 0) out.spacingBetween = v; }
            else if (key === 0x00200013) out.instanceNum = Number(s) || 0;
            else if (key === 0x00281052) { const v = Number(s); if (isFinite(v)) out.intercept = v; }
            else if (key === 0x00281053) { const v = Number(s); if (isFinite(v) && v !== 0) out.slope = v; }
        }
        pos = vstart + len;
    }
    return out;
}

// 빠른 3D 분리형 가우시안 스무딩 (sigma≈0.55, 3-tap 커널 [0.167, 0.666, 0.167])
function mrSmooth3D(vol, nx, ny, nz) {
    const w0 = 0.666, w1 = 0.167;
    const total = nx * ny * nz;
    let src = vol, dst = new Float32Array(total);
    const sliceSz = nx * ny;
    // X pass
    for (let z = 0; z < nz; z++) {
        const zOff = z * sliceSz;
        for (let y = 0; y < ny; y++) {
            const row = zOff + y * nx;
            dst[row] = src[row] * (w0 + w1) + src[row + 1] * w1;
            for (let x = 1; x < nx - 1; x++) dst[row + x] = src[row + x - 1] * w1 + src[row + x] * w0 + src[row + x + 1] * w1;
            dst[row + nx - 1] = src[row + nx - 2] * w1 + src[row + nx - 1] * (w0 + w1);
        }
    }
    [src, dst] = [dst, src];
    // Y pass
    for (let z = 0; z < nz; z++) {
        const zOff = z * sliceSz;
        for (let x = 0; x < nx; x++) {
            dst[zOff + x] = src[zOff + x] * (w0 + w1) + src[zOff + nx + x] * w1;
            for (let y = 1; y < ny - 1; y++) {
                const i = zOff + y * nx + x;
                dst[i] = src[i - nx] * w1 + src[i] * w0 + src[i + nx] * w1;
            }
            const last = zOff + (ny - 1) * nx + x;
            dst[last] = src[last - nx] * w1 + src[last] * (w0 + w1);
        }
    }
    [src, dst] = [dst, src];
    // Z pass
    for (let xy = 0; xy < sliceSz; xy++) {
        dst[xy] = src[xy] * (w0 + w1) + src[sliceSz + xy] * w1;
        for (let z = 1; z < nz - 1; z++) {
            const i = z * sliceSz + xy;
            dst[i] = src[i - sliceSz] * w1 + src[i] * w0 + src[i + sliceSz] * w1;
        }
        const last = (nz - 1) * sliceSz + xy;
        dst[last] = src[last - sliceSz] * w1 + src[last] * (w0 + w1);
    }
    return dst;
}

async function mrGzipUint8(bytes) {
    if (typeof CompressionStream === 'undefined') throw new Error('이 브라우저는 gzip 압축을 지원하지 않습니다 (최신 Chrome/Edge/Safari 필요)');
    const cs = new CompressionStream('gzip');
    const writer = cs.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const resp = new Response(cs.readable);
    return await resp.blob();
}

function mrMakeThumbFromUint8(u8Vol, nx, ny, nz, isTof) {
    if (typeof document === 'undefined' || !document.createElement || !nx || !ny || !nz) return null;
    try {
        const sliceSz = nx * ny;
        const proj = new Uint8Array(sliceSz);
        if (isTof) {
            // Axial MIP (전체 Z 최대강도 투영 → 윌리스환 혈관 썸네일)
            for (let z = 0; z < nz; z++) {
                const zOff = z * sliceSz;
                for (let i = 0; i < sliceSz; i++) {
                    const v = u8Vol[zOff + i];
                    if (v > proj[i]) proj[i] = v;
                }
            }
        } else {
            // T2 중앙 슬라이스
            const zMid = Math.floor(nz / 2) * sliceSz;
            for (let i = 0; i < sliceSz; i++) proj[i] = u8Vol[zMid + i];
        }

        // 밝기 스트레치 (상위 퍼센타일 기준)
        const sample = [];
        const step = Math.max(1, Math.floor(sliceSz / 4096));
        for (let i = 0; i < sliceSz; i += step) sample.push(proj[i]);
        sample.sort((a, b) => a - b);
        const pLo = isTof ? (sample[Math.floor(sample.length * 0.30)] || 0) : (sample[Math.floor(sample.length * 0.02)] || 0);
        const pHi = Math.max(pLo + 10, sample[Math.min(sample.length - 1, Math.floor(sample.length * (isTof ? 0.996 : 0.99)))] || 255);
        const inv = 1 / (pHi - pLo);

        const src = document.createElement('canvas');
        src.width = nx; src.height = ny;
        const sctx = src.getContext('2d');
        const imgData = sctx.createImageData(nx, ny);
        const d = imgData.data;

        for (let i = 0; i < sliceSz; i++) {
            const t = Math.max(0, Math.min(1, (proj[i] - pLo) * inv));
            const o = i * 4;
            if (isTof) {
                // 어두운 배경 + 붉은/금빛 혈관 강조 MIP
                if (t < 0.25) {
                    const b = Math.round(t * 70);
                    d[o] = 10 + b; d[o + 1] = 12 + b; d[o + 2] = 18 + Math.round(b * 1.1);
                } else if (t < 0.65) {
                    const u = (t - 0.25) / 0.40;
                    d[o] = Math.round(40 + u * 195);
                    d[o + 1] = Math.round(22 + u * 58);
                    d[o + 2] = Math.round(28 + u * 30);
                } else {
                    const u = (t - 0.65) / 0.35;
                    d[o] = 255;
                    d[o + 1] = Math.round(85 + u * 165);
                    d[o + 2] = Math.round(58 + u * 175);
                }
            } else {
                const g = Math.round(t * 255);
                d[o] = g; d[o + 1] = g; d[o + 2] = g;
            }
            d[o + 3] = 255;
        }
        sctx.putImageData(imgData, 0, 0);

        const out = document.createElement('canvas');
        out.width = 160; out.height = 160;
        const octx = out.getContext('2d');
        octx.fillStyle = '#07090D';
        octx.fillRect(0, 0, 160, 160);
        const scale = Math.min(160 / nx, 160 / ny);
        const dw = Math.round(nx * scale), dh = Math.round(ny * scale);
        octx.drawImage(src, Math.round((160 - dw) / 2), Math.round((160 - dh) / 2), dw, dh);
        return out.toDataURL('image/jpeg', 0.74);
    } catch (e) {
        console.warn('MR 썸네일 생성 건너뜀:', e);
        return null;
    }
}

async function mrDicomSeriesToNiiGz(files, smooth3d = false, onProg = null, modality = 'T2') {
    const slices = [];
    for (let i = 0; i < files.length; i++) {
        if (onProg && (i % 20 === 0 || i === files.length - 1)) onProg(`DICOM 읽는 중 (${i + 1}/${files.length})`);
        const buf = await files[i].arrayBuffer();
        const s = mrParseDicomSlice(buf, false);
        if (s.pixels && s.rows > 0 && s.cols > 0) slices.push(s);
    }
    if (!slices.length) throw new Error('유효한 DICOM 슬라이스가 없습니다');

    const ref = slices[0];
    const nx = ref.cols, ny = ref.rows, nz = slices.length;
    const iop = ref.iop || [1, 0, 0, 0, 1, 0];
    // DICOM row direction (X), col direction (Y), slice normal (Z) in LPS
    const rx = iop[0], ry = iop[1], rz = iop[2];
    const cx = iop[3], cy = iop[4], cz = iop[5];
    const nxv = ry * cz - rz * cy, nyv = rz * cx - rx * cz, nzv = rx * cy - ry * cx;

    // 슬라이스 위치 기준 정렬
    slices.sort((a, b) => {
        if (a.ipp && b.ipp) {
            const pa = a.ipp[0] * nxv + a.ipp[1] * nyv + a.ipp[2] * nzv;
            const pb = b.ipp[0] * nxv + b.ipp[1] * nyv + b.ipp[2] * nzv;
            if (Math.abs(pa - pb) > 1e-6) return pa - pb;
        }
        return a.instanceNum - b.instanceNum;
    });

    const dx = ref.pixelSpacing[1] || 1;   // column spacing (X)
    const dy = ref.pixelSpacing[0] || 1;   // row spacing (Y)
    let dz = ref.spacingBetween || ref.sliceThickness || 1;
    let zVec = [nxv * dz, nyv * dz, nzv * dz];
    if (nz > 1 && slices[0].ipp && slices[nz - 1].ipp) {
        const vx = (slices[nz - 1].ipp[0] - slices[0].ipp[0]) / (nz - 1);
        const vy = (slices[nz - 1].ipp[1] - slices[0].ipp[1]) / (nz - 1);
        const vz = (slices[nz - 1].ipp[2] - slices[0].ipp[2]) / (nz - 1);
        const dist = Math.hypot(vx, vy, vz);
        if (dist > 1e-5) { dz = dist; zVec = [vx, vy, vz]; }
    }

    // 3D 볼륨 조립 (NIfTI 순서: x 가장 빠르게, 그다음 y, 그다음 z)
    const sliceSz = nx * ny;
    let vol = new Float32Array(sliceSz * nz);
    for (let z = 0; z < nz; z++) vol.set(slices[z].pixels, z * sliceSz);

    if (smooth3d && nx > 2 && ny > 2 && nz > 2) {
        if (onProg) onProg('혈관 3D 스무딩 중...');
        vol = mrSmooth3D(vol, nx, ny, nz);
    }

    // 8-bit 양자화 (p99.95 클리핑으로 단일 목 아티팩트 방지)
    if (onProg) onProg('8-bit 양자화 및 gzip 압축 중...');
    const step = Math.max(1, Math.floor(vol.length / 150000));
    const sample = [];
    for (let i = 0; i < vol.length; i += step) sample.push(vol[i]);
    sample.sort((a, b) => a - b);
    const lo = Math.max(0, sample[0] || 0);
    const hi = sample[Math.min(sample.length - 1, Math.floor(sample.length * 0.9995))] || 1;
    const scale = 255.0 / Math.max(1e-9, hi - lo);

    // NIfTI-1 헤더 (352 bytes) + UINT8 데이터
    const totalBytes = 352 + vol.length;
    const nii = new Uint8Array(totalBytes);
    const h = new DataView(nii.buffer);
    h.setInt32(0, 348, true);               // sizeof_hdr
    h.setInt16(40, 3, true);                // dim[0] = 3D
    h.setInt16(42, nx, true);               // dim[1]
    h.setInt16(44, ny, true);               // dim[2]
    h.setInt16(46, nz, true);               // dim[3]
    h.setInt16(70, 2, true);                // datatype = DT_UINT8 (2)
    h.setInt16(72, 8, true);                // bitpix = 8
    h.setFloat32(76, 1, true);              // pixdim[0]
    h.setFloat32(80, dx, true);             // pixdim[1]
    h.setFloat32(84, dy, true);             // pixdim[2]
    h.setFloat32(88, dz, true);             // pixdim[3]
    h.setFloat32(108, 352, true);           // vox_offset
    h.setFloat32(112, 1, true);             // scl_slope
    h.setFloat32(116, 0, true);             // scl_inter
    h.setUint8(123, 2);                     // xyzt_units = mm (2)
    h.setInt16(252, 0, true);               // qform_code
    h.setInt16(254, 1, true);               // sform_code = SCANNER_ANAT

    // LPS -> RAS 변환 (X, Y 부호 반전)
    const ipp0 = slices[0].ipp || [0, 0, 0];
    // srow_x
    h.setFloat32(280, -rx * dx, true); h.setFloat32(284, -cx * dy, true); h.setFloat32(288, -zVec[0], true); h.setFloat32(292, -ipp0[0], true);
    // srow_y
    h.setFloat32(296, -ry * dx, true); h.setFloat32(300, -cy * dy, true); h.setFloat32(304, -zVec[1], true); h.setFloat32(308, -ipp0[1], true);
    // srow_z
    h.setFloat32(312,  rz * dx, true); h.setFloat32(316,  cz * dy, true); h.setFloat32(320,  zVec[2], true); h.setFloat32(324,  ipp0[2], true);

    // magic "n+1\0" at offset 344
    nii[344] = 0x6E; nii[345] = 0x2B; nii[346] = 0x31; nii[347] = 0x00;

    for (let i = 0; i < vol.length; i++) {
        const v = (vol[i] - lo) * scale;
        nii[352 + i] = v <= 0 ? 0 : (v >= 255 ? 255 : Math.round(v));
    }

    const thumb = mrMakeThumbFromUint8(nii.subarray(352), nx, ny, nz, modality === 'TOF');
    const gzBlob = await mrGzipUint8(nii);
    return {
        blob: gzBlob,
        dims: [nx, ny, nz],
        spacing: [Number(dx.toFixed(4)), Number(dy.toFixed(4)), Number(dz.toFixed(4))],
        thumb: thumb,
    };
}

// ============================================================
//  4. Cloudflare R2 인증 통신 + 로컬 캐시 (메모리 LRU + Cache API)
// ============================================================
function mrCacheReqUrl(key) {
    try { return new URL('/__rlm_mr_cache__/' + encodeURIComponent(key), window.location.origin).href; }
    catch { return null; }
}

function mrMemCacheGet(key) {
    if (!mrBlobCache.has(key)) return null;
    const blob = mrBlobCache.get(key);
    mrBlobCache.delete(key);
    mrBlobCache.set(key, blob);
    return blob;
}

function mrMemCacheSet(key, blob) {
    if (mrBlobCache.has(key)) mrBlobCache.delete(key);
    mrBlobCache.set(key, blob);
    while (mrBlobCache.size > MR_MEM_CACHE_MAX) {
        const oldest = mrBlobCache.keys().next().value;
        mrBlobCache.delete(oldest);
    }
}

async function mrCachePut(key, blob) {
    mrMemCacheSet(key, blob);
    if (typeof caches === 'undefined') return;
    const url = mrCacheReqUrl(key);
    if (!url) return;
    try {
        const cache = await caches.open(MR_DISK_CACHE_NAME);
        await cache.put(url, new Response(blob, { headers: { 'Content-Type': blob.type || 'application/gzip' } }));
        const keys = await cache.keys();
        if (keys.length > MR_DISK_CACHE_MAX) {
            for (let i = 0; i < keys.length - MR_DISK_CACHE_MAX; i++) await cache.delete(keys[i]);
        }
    } catch (e) { console.warn('MR 로컬 캐시 저장 생략:', e); }
}

async function mrCacheDelete(key) {
    if (!key) return;
    mrBlobCache.delete(key);
    if (typeof caches === 'undefined') return;
    const url = mrCacheReqUrl(key);
    if (!url) return;
    try {
        const cache = await caches.open(MR_DISK_CACHE_NAME);
        await cache.delete(url);
    } catch {}
}

async function mrAuthHeader() {
    const user = firebase.auth().currentUser;
    if (!user) throw new Error('로그인이 필요합니다');
    const token = await user.getIdToken();
    return { Authorization: 'Bearer ' + token };
}

async function mrR2Put(key, blob, contentType = 'application/gzip') {
    const hdrs = Object.assign({ 'Content-Type': contentType }, await mrAuthHeader());
    const resp = await fetch(`${MR_WORKER_URL}/${key}`, { method: 'PUT', headers: hdrs, body: blob });
    if (!resp.ok) {
        const txt = await resp.text().catch(() => '');
        throw new Error(`R2 업로드 실패 (${resp.status}): ${txt}`);
    }
    return await resp.json();
}

async function mrR2GetBlob(key) {
    const mem = mrMemCacheGet(key);
    if (mem) return { blob: mem, source: 'memory' };

    if (typeof caches !== 'undefined') {
        const url = mrCacheReqUrl(key);
        if (url) {
            try {
                const cache = await caches.open(MR_DISK_CACHE_NAME);
                const hit = await cache.match(url);
                if (hit) {
                    const blob = await hit.blob();
                    mrMemCacheSet(key, blob);
                    return { blob, source: 'disk' };
                }
            } catch {}
        }
    }

    const resp = await fetch(`${MR_WORKER_URL}/${key}`, { method: 'GET', headers: await mrAuthHeader() });
    if (!resp.ok) throw new Error(`R2 영상 불러오기 실패 (${resp.status})`);
    const blob = await resp.blob();
    mrCachePut(key, blob);
    return { blob, source: 'r2' };
}

async function mrR2Delete(key) {
    const resp = await fetch(`${MR_WORKER_URL}/${key}`, { method: 'DELETE', headers: await mrAuthHeader() });
    if (!resp.ok && resp.status !== 404) throw new Error(`R2 삭제 실패 (${resp.status})`);
}

window.mrUploadSelected = async function(docId) {
    const targets = mrStaged.filter(x => x.checked);
    if (!targets.length) return alert('업로드할 MR 시리즈를 1개 이상 선택하세요.');
    const btn = document.getElementById(`mr-upload-btn-${docId}`);
    const prog = document.getElementById(`mr-upload-prog-${docId}`);
    if (btn) btn.disabled = true;
    if (prog) prog.style.display = 'block';

    const setProg = msg => { if (prog) prog.textContent = msg; };
    const safeRat = String(mrStageRatId || docId).replace(/[^A-Za-z0-9._-]/g, '_');
    const by = (firebase.auth().currentUser && firebase.auth().currentUser.email) || '';
    const uploaded = [];

    try {
        for (let i = 0; i < targets.length; i++) {
            const it = targets[i];
            const tag = `[${i + 1}/${targets.length}] ${it.modality} (${it.label})`;
            let blob, ext = '.nii.gz', dims = null, spacing = null, thumb = null;

            if (it.kind === 'dicomSeries') {
                const res = await mrDicomSeriesToNiiGz(it.files, !!it.smooth, m => setProg(`${tag} · ${m}`), it.modality);
                blob = res.blob; dims = res.dims; spacing = res.spacing; thumb = res.thumb || null;
            } else {
                setProg(`${tag} · 파일 준비 중...`);
                blob = it.file;
                const low = it.file.name.toLowerCase();
                ext = low.endsWith('.nii.gz') ? '.nii.gz' : (low.endsWith('.nrrd') ? '.nrrd' : '.nii');
            }

            const scanId = `${Date.now()}_${i}`;
            const tpSafe = String(it.timepoint || 'MR').replace(/[^A-Za-z0-9_-]/g, '');
            const key = `mr/${safeRat}/${scanId}_${tpSafe}_${it.modality}${ext}`;
            setProg(`${tag} · Cloudflare R2 업로드 중 (${mrFmtBytes(blob.size)})...`);
            await mrR2Put(key, blob, ext === '.nii.gz' ? 'application/gzip' : 'application/octet-stream');
            await mrCachePut(key, blob);

            const rec = {
                id: scanId,
                key: key,
                ext: ext,
                modality: it.modality,
                timepoint: it.timepoint || 'none',
                scanDate: it.scanDate || getTodayStr(),
                memo: (it.memo || '').trim(),
                originalLabel: it.label || '',
                dims: dims,
                spacing: spacing,
                sizeBytes: blob.size,
                smoothed: !!it.smooth,
                uploadedAt: new Date().toISOString(),
                uploadedBy: by,
            };
            if (thumb) rec.thumb = thumb;
            uploaded.push(rec);
        }

        setProg('Firestore 기록 저장 중...');
        await db.collection('rats').doc(docId).update({
            mrScans: firebase.firestore.FieldValue.arrayUnion(...uploaded)
        });

        mrStaged = [];
        clearRatsCache();
        alert(`MR 영상 ${uploaded.length}건이 Cloudflare R2에 안전하게 저장되었습니다.`);
        if (typeof loadDetailData === 'function') loadDetailData(mrStageRatId);
    } catch (e) {
        console.error(e);
        alert('MR 업로드 오류: ' + e.message);
        if (btn) btn.disabled = false;
    }
};

window.mrDeleteScan = async function(docId, idx) {
    const s = mrCurrentList[idx];
    if (!s) return;
    if (!confirm(`${s.scanDate || ''} ${s.timepoint || ''} ${s.modality} MR 영상을 삭제할까요?\nCloudflare R2 원본 파일도 함께 삭제됩니다.`)) return;
    try {
        if (s.key) {
            await mrR2Delete(s.key);
            await mrCacheDelete(s.key);
        }
        const docRef = db.collection('rats').doc(docId);
        const snap = await docRef.get();
        const prev = (snap.exists && Array.isArray(snap.data().mrScans)) ? snap.data().mrScans : [];
        const next = prev.filter(x => x.id !== s.id && x.key !== s.key);
        await docRef.update({ mrScans: next });
        clearRatsCache();
        if (typeof loadDetailData === 'function') loadDetailData(mrStageRatId);
    } catch (e) {
        console.error(e);
        alert('삭제 실패: ' + e.message);
    }
};

// ============================================================
//  5. 전체화면 NiiVue MR 뷰어 모달 (T2 슬라이스 + TOF 고화질 3D VR)
// ============================================================
function mrEnsureModal() {
    let modal = document.getElementById('mr-viewer-modal');
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = 'mr-viewer-modal';
    modal.style.cssText = 'display:none; position:fixed; inset:0; z-index:13000; background:#07090D; flex-direction:column;';
    modal.innerHTML = `
    <div style="background:var(--sheet); border-bottom:2px solid var(--ink); padding:8px 14px; display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap;">
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <span style="font-weight:900; color:var(--ink); font-size:0.95rem;">MR 뷰어</span>
            <span id="mrv-title" class="mono" style="font-size:0.84rem; color:var(--ink-soft);"></span>
            <div id="mrv-scan-tabs" style="display:flex; gap:4px; flex-wrap:wrap; margin-left:6px;"></div>
        </div>
        <button type="button" onclick="mrCloseViewer()" style="background:var(--stamp); color:#fff; border:none; border-radius:2px; padding:6px 12px; font-weight:700; cursor:pointer;">닫기 ✖</button>
    </div>
    <div id="mrv-toolbar" style="background:var(--sheet); border-bottom:1px solid var(--rule); padding:7px 14px; display:flex; align-items:center; gap:10px; flex-wrap:wrap; font-size:0.8rem;">
        <div id="mrv-t2-ctrls" style="display:none; align-items:center; gap:5px;">
            <button type="button" id="mrv-t2-ax" onclick="mrSetT2Slice('axial')" style="padding:4px 9px; border-radius:2px; border:1px solid var(--ink); cursor:pointer; font-weight:700;">Axial (한 장씩)</button>
            <button type="button" id="mrv-t2-mpr" onclick="mrSetT2Slice('multi')" style="padding:4px 9px; border-radius:2px; border:1px solid var(--ink); cursor:pointer; font-weight:700;">3면 동시 (MPR)</button>
        </div>
        <div id="mrv-tof-ctrls" style="display:none; align-items:center; gap:5px; flex-wrap:wrap;">
            <button type="button" id="mrv-tof-3d" onclick="mrSetTofView('3d')" style="padding:4px 9px; border-radius:2px; border:1px solid var(--ink); cursor:pointer; font-weight:700;">3D 단독</button>
            <button type="button" id="mrv-tof-multi" onclick="mrSetTofView('multi')" style="padding:4px 9px; border-radius:2px; border:1px solid var(--ink); cursor:pointer; font-weight:700;">3D + 2D 동시</button>
            <span style="width:1px; height:16px; background:var(--rule); margin:0 3px;"></span>
            <button type="button" id="mrv-r-red" onclick="mrSetTofRender('vr_red')" style="padding:4px 9px; border-radius:2px; border:1px solid var(--ink); cursor:pointer; font-weight:700;">혈관 VR (레드)</button>
            <button type="button" id="mrv-r-silver" onclick="mrSetTofRender('vr_silver')" style="padding:4px 9px; border-radius:2px; border:1px solid var(--ink); cursor:pointer; font-weight:700;">실버 VR</button>
            <button type="button" id="mrv-r-mip" onclick="mrSetTofRender('mip')" style="padding:4px 9px; border-radius:2px; border:1px solid var(--ink); cursor:pointer; font-weight:700;">3D MIP</button>
        </div>
        <div style="display:inline-flex; align-items:center; gap:5px;">
            <span id="mrv-min-cap">하한:</span>
            <input type="range" id="mrv-sl-min" min="0" max="100" value="5" oninput="mrApplyWindow()" style="width:90px;">
            <span id="mrv-lbl-min" class="mono" style="width:36px;">5%</span>
            <span>상한:</span>
            <input type="range" id="mrv-sl-max" min="25" max="150" value="100" oninput="mrApplyWindow()" style="width:85px;">
            <span id="mrv-lbl-max" class="mono" style="width:40px;">100%</span>
        </div>
        <div id="mrv-clip-wrap" style="display:none; align-items:center; gap:5px;">
            <span style="width:1px; height:16px; background:var(--rule); margin:0 3px;"></span>
            <span>단면 자르기:</span>
            <input type="range" id="mrv-sl-clip" min="0" max="100" value="0" oninput="mrApplyClip()" style="width:85px;">
            <span id="mrv-lbl-clip" class="mono" style="width:36px;">OFF</span>
        </div>
        <div style="display:inline-flex; align-items:center; gap:4px; flex-wrap:wrap;">
            <span style="width:1px; height:16px; background:var(--rule); margin:0 3px;"></span>
            <span style="color:var(--ink-soft);">우클릭:</span>
            <button type="button" id="mrv-tool-meas" onclick="mrSetTool('measurement')" title="우클릭 드래그로 2D 슬라이스 거리(mm) 측정" style="padding:4px 8px; border-radius:2px; border:1px solid var(--ink); cursor:pointer; font-weight:700;">자 (mm)</button>
            <button type="button" id="mrv-tool-wl" onclick="mrSetTool('contrast')" title="우클릭 드래그로 ROI 밝기·대비 자동 맞춤" style="padding:4px 8px; border-radius:2px; border:1px solid var(--ink); cursor:pointer; font-weight:700;">대비</button>
            <button type="button" id="mrv-tool-pan" onclick="mrSetTool('pan')" title="우클릭 드래그로 2D 이동/확대" style="padding:4px 8px; border-radius:2px; border:1px solid var(--ink); cursor:pointer; font-weight:700;">이동</button>
            <span style="width:1px; height:16px; background:var(--rule); margin:0 3px;"></span>
            <button type="button" id="mrv-btn-xhair" onclick="mrToggleCrosshair()" style="padding:4px 8px; border-radius:2px; border:1px solid var(--rule); cursor:pointer; font-weight:700;">십자선</button>
            <button type="button" id="mrv-btn-rl" onclick="mrToggleRadiological()" title="방사선학 시야(왼쪽=R) ↔ 해부학 시야(왼쪽=L)" style="padding:4px 8px; border-radius:2px; border:1px solid var(--rule); cursor:pointer; font-weight:700;">좌=R</button>
            <button type="button" onclick="mrResetView()" style="padding:4px 8px; border-radius:2px; border:1px solid var(--rule); background:var(--paper); color:var(--ink); cursor:pointer; font-weight:700;">초기화</button>
            <button type="button" onclick="mrCapturePng()" style="padding:4px 8px; border-radius:2px; border:1px solid var(--ink-blue); background:var(--sheet); color:var(--ink-blue); cursor:pointer; font-weight:700;">PNG 캡처</button>
        </div>
    </div>
    <div style="flex:1; position:relative; min-height:0; background:#07090D;">
        <canvas id="mrv-canvas" style="width:100%; height:100%; display:block; outline:none;"></canvas>
        <div id="mrv-hint" style="position:absolute; right:12px; top:12px; background:rgba(0,0,0,0.72); color:#ddd; padding:6px 10px; border-radius:2px; font-size:0.75rem; pointer-events:none; line-height:1.5;"></div>
        <div id="mrv-status" style="position:absolute; left:12px; bottom:12px; background:rgba(0,0,0,0.75); color:#fff; padding:6px 10px; border-radius:2px; font-size:0.78rem; pointer-events:none;">준비 중...</div>
    </div>`;
    document.body.appendChild(modal);
    return modal;
}

async function mrEnsureNiivue() {
    if (mrNv) return mrNv;
    if (!mrNvModule) mrNvModule = await import(MR_NIIVUE_CDN);
    const { Niivue } = mrNvModule;
    mrNv = new Niivue({
        backColor: [0.03, 0.04, 0.06, 1],
        isRadiologicalConvention: true,
        isNearestInterpolation: false,
        gradientOrder: 2,
        crosshairWidth: 0,
        isColorbar: false,
        show3Dcrosshair: false,
        isOrientCube: true,
        rulerWidth: 2,
        rulerColor: [1, 0.85, 0.15, 0.95],
    });
    mrNv.attachTo('mrv-canvas');
    mrNv.opts.dragMode = mrNv.dragModes.measurement;
    mrNv.addColormap('mra_red', {
        R: [0, 140, 215, 255, 255],
        G: [0,  18,  45, 165, 248],
        B: [0,  18,  25,  70, 225],
        A: [0,   0, 210, 248, 255],
        I: [0,  38,  80, 175, 255],
    });
    mrNv.addColormap('mra_silver', {
        R: [0,  90, 185, 235, 255],
        G: [0,  95, 195, 240, 255],
        B: [0, 105, 210, 248, 255],
        A: [0,   0, 200, 245, 255],
        I: [0,  38,  80, 175, 255],
    });
    mrNv.onLocationChange = (data) => {
        if (!mrNv || !mrNv.volumes.length) return;
        const s = mrCurrentList[mrViewerState.idx];
        const dims = mrNv.volumes[0].dims;
        const vox = data.vox || [0, 0, 0];
        const st = document.getElementById('mrv-status');
        if (st && s) st.textContent = `${s.modality} (${dims[1]}×${dims[2]}×${dims[3]}) · 슬라이스 Z=${Math.round(vox[2]) + 1}/${dims[3]}`;
    };
    return mrNv;
}

function mrRobustHigh(imgArr, pct) {
    const n = imgArr.length;
    const step = Math.max(1, Math.floor(n / 120000));
    const sample = [];
    for (let i = 0; i < n; i += step) sample.push(imgArr[i]);
    sample.sort((a, b) => a - b);
    return sample[Math.min(sample.length - 1, Math.floor(sample.length * pct))] || 1;
}

function mrSyncViewerButtons() {
    const s = mrCurrentList[mrViewerState.idx];
    const isTof = s && s.modality === 'TOF';
    document.getElementById('mrv-t2-ctrls').style.display = isTof ? 'none' : 'inline-flex';
    document.getElementById('mrv-tof-ctrls').style.display = isTof ? 'inline-flex' : 'none';
    document.getElementById('mrv-clip-wrap').style.display = isTof ? 'inline-flex' : 'none';
    document.getElementById('mrv-min-cap').textContent = isTof ? '배경 컷:' : '하한:';

    const styleBtn = (id, on, red = false) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.style.background = on ? (red ? 'var(--stamp)' : 'var(--ink)') : 'var(--sheet)';
        el.style.color = on ? '#fff' : 'var(--ink)';
        el.style.borderColor = on && red ? 'var(--stamp)' : 'var(--ink)';
    };
    styleBtn('mrv-t2-ax', mrViewerState.t2Slice === 'axial');
    styleBtn('mrv-t2-mpr', mrViewerState.t2Slice === 'multi');
    styleBtn('mrv-tof-3d', mrViewerState.tofView === '3d');
    styleBtn('mrv-tof-multi', mrViewerState.tofView === 'multi');
    styleBtn('mrv-r-red', mrViewerState.tofRender === 'vr_red', true);
    styleBtn('mrv-r-silver', mrViewerState.tofRender === 'vr_silver');
    styleBtn('mrv-r-mip', mrViewerState.tofRender === 'mip');
    styleBtn('mrv-tool-meas', mrViewerState.dragTool === 'measurement');
    styleBtn('mrv-tool-wl', mrViewerState.dragTool === 'contrast');
    styleBtn('mrv-tool-pan', mrViewerState.dragTool === 'pan');
    styleBtn('mrv-btn-xhair', mrViewerState.crosshair);
    const rlBtn = document.getElementById('mrv-btn-rl');
    if (rlBtn) {
        rlBtn.textContent = mrViewerState.radiological ? '좌=R' : '좌=L';
        rlBtn.style.background = mrViewerState.radiological ? 'var(--paper)' : 'var(--stock-canary-soft)';
        rlBtn.style.color = 'var(--ink)';
    }

    const tabs = document.getElementById('mrv-scan-tabs');
    if (tabs) {
        tabs.innerHTML = mrCurrentList.map((x, i) => `
            <button type="button" onclick="mrOpenViewer(${i})"
                    style="padding:3px 8px; font-size:0.75rem; font-weight:700; border-radius:2px; cursor:pointer;
                           border:1px solid ${i === mrViewerState.idx ? 'var(--ink)' : 'var(--rule)'};
                           background:${i === mrViewerState.idx ? 'var(--ink)' : 'var(--paper)'};
                           color:${i === mrViewerState.idx ? '#fff' : 'var(--ink)'};">
                ${mrEsc(x.timepoint && x.timepoint !== 'none' ? x.timepoint + ' ' : '')}${x.modality === 'TOF' ? 'TOF 3D' : 'T2'}
            </button>`).join('');
    }
    const hint = document.getElementById('mrv-hint');
    if (hint) {
        const toolTxt = mrViewerState.dragTool === 'measurement' ? '우클릭 드래그: 자(mm 거리 측정)'
                      : mrViewerState.dragTool === 'contrast' ? '우클릭 드래그: 영역 밝기·대비 맞춤'
                      : '우클릭 드래그: 2D 화면 이동';
        hint.innerHTML = isTof
            ? `<b>TOF 3D 조작</b><br>· 좌클릭 드래그: 360° 회전 · 휠: 확대/축소<br>· 3D+2D 모드에서 ${toolTxt}<br>· 배경 컷 55~75%: 윌리스환 혈관 강조`
            : `<b>T2 슬라이스 조작</b><br>· 마우스 휠: 슬라이스 한 장씩 넘기기<br>· ${toolTxt}<br>· 시야: ${mrViewerState.radiological ? '방사선학 (왼쪽=R)' : '해부학 (왼쪽=L)'}`;
    }
}

window.mrApplyWindow = function() {
    const minPct = Number(document.getElementById('mrv-sl-min').value);
    const maxPct = Number(document.getElementById('mrv-sl-max').value);
    document.getElementById('mrv-lbl-min').textContent = minPct + '%';
    document.getElementById('mrv-lbl-max').textContent = maxPct + '%';
    if (!mrNv || !mrNv.volumes.length) return;
    const v = mrNv.volumes[0];
    const sc = mrViewerState.volScaleMax || 100;
    v.cal_min = sc * (minPct / 100);
    v.cal_max = Math.max(v.cal_min + sc * 0.03, sc * (maxPct / 100));
    mrNv.updateGLVolume();
};

window.mrApplyClip = function() {
    const val = Number(document.getElementById('mrv-sl-clip').value);
    document.getElementById('mrv-lbl-clip').textContent = val === 0 ? 'OFF' : val + '%';
    if (!mrNv) return;
    if (val === 0) mrNv.setClipPlane([2, 0, 0]);
    else mrNv.setClipPlane([-0.5 + (val / 100), 0, -90]);
};

function mrApplyDisplayMode() {
    if (!mrNv || !mrNv.volumes.length || !mrNvModule) return;
    const { SLICE_TYPE } = mrNvModule;
    const s = mrCurrentList[mrViewerState.idx];
    const isTof = s && s.modality === 'TOF';
    const v = mrNv.volumes[0];

    if (!isTof) {
        mrViewerState.volScaleMax = mrRobustHigh(v.img, 0.992);
        mrNv.setColormap(v.id, 'gray');
        mrNv.setSliceType(mrViewerState.t2Slice === 'axial' ? SLICE_TYPE.AXIAL : SLICE_TYPE.MULTIPLANAR);
        mrViewerState.crosshair = (mrViewerState.t2Slice !== 'axial');
        mrNv.opts.crosshairWidth = mrViewerState.crosshair ? 0.6 : 0;
        mrNv.opts.gradientOpacity = 0;
        document.getElementById('mrv-sl-min').value = 3;
        document.getElementById('mrv-sl-max').value = 100;
    } else {
        mrViewerState.volScaleMax = mrRobustHigh(v.img, 0.9992);
        const cmap = mrViewerState.tofRender === 'vr_red' ? 'mra_red'
                   : mrViewerState.tofRender === 'vr_silver' ? 'mra_silver' : 'gray';
        mrNv.setColormap(v.id, cmap);
        mrNv.setSliceType(mrViewerState.tofView === '3d' ? SLICE_TYPE.RENDER : SLICE_TYPE.MULTIPLANAR);
        mrViewerState.crosshair = (mrViewerState.tofView !== '3d');
        mrNv.opts.crosshairWidth = mrViewerState.crosshair ? 0.5 : 0;
        if (mrViewerState.tofRender === 'mip') {
            mrNv.setVolumeRenderIllumination(-1);
            mrNv.opts.gradientOpacity = 0;
            document.getElementById('mrv-sl-min').value = 50;
            document.getElementById('mrv-sl-max').value = 110;
        } else {
            mrNv.setVolumeRenderIllumination(0.85);
            mrNv.opts.gradientOpacity = 0.25;
            document.getElementById('mrv-sl-min').value = 58;
            document.getElementById('mrv-sl-max').value = 105;
        }
        mrNv.setRenderAzimuthElevation(180, -45);
    }
    mrSyncViewerButtons();
    mrApplyWindow();
}

window.mrSetT2Slice = function(m) { mrViewerState.t2Slice = m; mrApplyDisplayMode(); };
window.mrSetTofView = function(m) { mrViewerState.tofView = m; mrApplyDisplayMode(); };
window.mrSetTofRender = function(r) { mrViewerState.tofRender = r; mrApplyDisplayMode(); };

window.mrSetTool = function(tool) {
    mrViewerState.dragTool = tool;
    if (mrNv && mrNv.dragModes) {
        const map = {
            measurement: mrNv.dragModes.measurement,
            contrast: mrNv.dragModes.contrast,
            pan: mrNv.dragModes.pan,
        };
        if (map[tool] !== undefined) mrNv.opts.dragMode = map[tool];
        mrNv.drawScene();
    }
    mrSyncViewerButtons();
};

window.mrToggleCrosshair = function() {
    mrViewerState.crosshair = !mrViewerState.crosshair;
    if (mrNv) {
        mrNv.opts.crosshairWidth = mrViewerState.crosshair ? 0.6 : 0;
        mrNv.drawScene();
    }
    mrSyncViewerButtons();
};

window.mrToggleRadiological = function() {
    mrViewerState.radiological = !mrViewerState.radiological;
    if (mrNv) {
        mrNv.setRadiologicalConvention(mrViewerState.radiological);
    }
    mrSyncViewerButtons();
};

window.mrResetView = function() {
    if (!mrNv) return;
    document.getElementById('mrv-sl-clip').value = 0;
    document.getElementById('mrv-lbl-clip').textContent = 'OFF';
    mrNv.setClipPlane([2, 0, 0]);
    if (typeof mrNv.setPan2Dxyzmm === 'function') mrNv.setPan2Dxyzmm([0, 0, 0, 1]);
    mrApplyDisplayMode();
};

window.mrCapturePng = function() {
    const s = mrCurrentList[mrViewerState.idx];
    const name = `${mrStageRatId || 'MR'}_${(s && s.timepoint && s.timepoint !== 'none') ? s.timepoint + '_' : ''}${s ? s.modality : 'view'}.png`;
    if (mrNv && typeof mrNv.saveScene === 'function') {
        mrNv.saveScene(name);
    } else {
        const cv = document.getElementById('mrv-canvas');
        if (!cv) return;
        const a = document.createElement('a');
        a.href = cv.toDataURL('image/png');
        a.download = name;
        a.click();
    }
};

window.mrOpenViewer = async function(idx) {
    const s = mrCurrentList[idx];
    if (!s) return;
    const seq = ++mrLoadSeq;
    mrViewerState.idx = idx;
    const modal = mrEnsureModal();
    modal.style.display = 'flex';
    document.getElementById('mrv-title').textContent = `${mrStageRatId || ''} · ${s.scanDate || ''} · ${s.timepoint || ''} · ${s.modality}`;
    document.getElementById('mrv-sl-clip').value = 0;
    document.getElementById('mrv-lbl-clip').textContent = 'OFF';
    mrSyncViewerButtons();

    const st = document.getElementById('mrv-status');
    const inMem = mrBlobCache.has(s.key);
    st.textContent = inMem
        ? `캐시에서 ${s.modality} 영상 여는 중...`
        : `${s.modality} 영상 불러오는 중 (${mrFmtBytes(s.sizeBytes)})...`;

    try {
        const [nv, fetched] = await Promise.all([mrEnsureNiivue(), mrR2GetBlob(s.key)]);
        if (seq !== mrLoadSeq) return;
        nv.setClipPlane([2, 0, 0]);
        if (mrViewerState.blobUrl) URL.revokeObjectURL(mrViewerState.blobUrl);
        mrViewerState.blobUrl = URL.createObjectURL(fetched.blob);
        const fname = (s.key || 'scan.nii.gz').split('/').pop();
        st.textContent = '3D/슬라이스 렌더링 중...';
        await nv.loadVolumes([{ url: mrViewerState.blobUrl, name: fname, colormap: 'gray' }]);
        if (seq !== mrLoadSeq) return;
        mrApplyDisplayMode();
        const srcTag = fetched.source === 'memory' ? '캐시'
                     : fetched.source === 'disk' ? '로컬 캐시'
                     : 'R2 · 캐시 저장됨';
        st.textContent = `완료 (${srcTag}) · ${fname}`;
    } catch (e) {
        if (seq !== mrLoadSeq) return;
        console.error(e);
        st.textContent = '불러오기 실패: ' + e.message;
        alert('MR 영상 불러오기 실패: ' + e.message);
    }
};

window.mrCloseViewer = function() {
    const modal = document.getElementById('mr-viewer-modal');
    if (modal) modal.style.display = 'none';
    if (mrViewerState.blobUrl) {
        URL.revokeObjectURL(mrViewerState.blobUrl);
        mrViewerState.blobUrl = null;
    }
};

document.addEventListener('keydown', e => {
    const modal = document.getElementById('mr-viewer-modal');
    if (e.key === 'Escape' && modal && modal.style.display === 'flex') mrCloseViewer();
});
