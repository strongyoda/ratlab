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

let mrStaged = [];          // 업로드 대기 목록
let mrStageDocId = null;
let mrStageRatId = null;
let mrCurrentList = [];     // 현재 상세 페이지 개체의 mrScans
let mrCurrentDocId = null;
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
//  1. 랫드 상세 화면 섹션 렌더
// ============================================================
function mrRenderSection(docId, rat) {
    const box = document.getElementById(`mr-scans-section-${docId}`);
    if (!box) return;
    mrCurrentDocId = docId;
    mrStageDocId = docId;
    mrStageRatId = rat.ratId || docId;
    const scans = Array.isArray(rat.mrScans) ? rat.mrScans.slice() : [];
    scans.sort((a, b) => String(b.scanDate || '').localeCompare(String(a.scanDate || ''))
                      || String(a.modality || '').localeCompare(String(b.modality || '')));
    mrCurrentList = scans;
    mrStaged = [];

    const listHtml = scans.length ? scans.map((s, idx) => {
        const isTof = s.modality === 'TOF';
        const badgeBg = isTof ? 'var(--stock-pink-soft)' : 'var(--stock-blue-soft)';
        const badgeBd = isTof ? 'var(--stock-pink)' : 'var(--ink-blue)';
        const badgeFg = isTof ? '#7C2A30' : 'var(--ink-blue)';
        const dimsTxt = Array.isArray(s.dims) ? s.dims.join('×') : '';
        return `
        <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; padding:8px 10px; border:1px solid var(--rule); border-radius:2px; background:var(--sheet);">
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; flex:1; min-width:200px;">
                <span class="mono" style="padding:2px 7px; font-size:0.76rem; font-weight:700; border-radius:2px; background:${badgeBg}; border:1px solid ${badgeBd}; color:${badgeFg};">
                    ${isTof ? 'TOF 3D' : 'T2'}
                </span>
                ${s.timepoint && s.timepoint !== 'none' ? `<span class="mono" style="padding:2px 7px; font-size:0.76rem; border:1px solid var(--ink); border-radius:2px;">${mrEsc(s.timepoint)}</span>` : ''}
                <span class="mono" style="font-size:0.82rem; color:var(--ink);">${mrEsc(s.scanDate || '-')}</span>
                <span style="font-size:0.8rem; color:var(--ink-soft);">
                    ${dimsTxt ? `<span class="mono">${mrEsc(dimsTxt)}</span> · ` : ''}<span class="mono">${mrFmtBytes(s.sizeBytes)}</span>
                    ${s.originalLabel ? ` · ${mrEsc(s.originalLabel)}` : ''}
                </span>
                ${s.memo ? `<span style="font-size:0.8rem; color:var(--ink);">— ${mrEsc(s.memo)}</span>` : ''}
            </div>
            <div style="display:flex; gap:6px; flex:none;">
                <button type="button" class="btn-small btn-blue" onclick="mrOpenViewer(${idx})" style="padding:5px 12px;">
                    ${isTof ? '3D 보기' : '슬라이스 보기'}
                </button>
                <button type="button" class="btn-small btn-red" onclick="mrDeleteScan('${mrEsc(docId)}', ${idx})" style="padding:5px 9px;">삭제</button>
            </div>
        </div>`;
    }).join('') : `<div style="font-size:0.83rem; color:var(--ink-soft); padding:4px 0;">등록된 MR 3D/슬라이스 영상이 없습니다.</div>`;

    box.innerHTML = `
    <div class="card">
        <h4 style="color:var(--ink); margin-top:0; border-bottom:1px solid var(--ink); padding-bottom:6px;">
            MR 영상 <span style="font-size:0.78rem; font-weight:400; color:var(--ink-soft);">(T2 슬라이스 · TOF 3D · Cloudflare R2 비공개 저장)</span>
        </h4>

        <div id="mr-dropzone-${mrEsc(docId)}"
             style="border:2px dashed var(--ink); border-radius:2px; padding:16px; text-align:center; background:var(--paper); margin-bottom:12px;"
             ondragover="event.preventDefault(); this.style.background='var(--stock-blue-soft)'; this.style.borderColor='var(--ink-blue)';"
             ondragleave="this.style.background='var(--paper)'; this.style.borderColor='var(--ink)';"
             ondrop="mrHandleDrop(event, '${mrEsc(docId)}', '${mrEsc(rat.ratId || docId)}')">
            <div style="font-weight:700; color:var(--ink); font-size:0.9rem;">Bruker MR 폴더를 통째로 끌어다 놓으세요</div>
            <div style="font-size:0.78rem; color:var(--ink-soft); margin-top:4px;">
                T2(RARE)와 3D TOF(FLASH)만 자동 추출해 경량 <span class="mono">.nii.gz</span>로 압축 업로드합니다 (원본 fid·Localizer 자동 제외 · 기존 <span class="mono">.nii.gz/.nrrd</span> 직접 드롭 가능)
            </div>
            <div style="display:flex; justify-content:center; gap:8px; margin-top:10px; flex-wrap:wrap;">
                <button type="button" class="btn-small btn-blue" onclick="document.getElementById('mr-dir-input-${mrEsc(docId)}').click()">MR 폴더 선택</button>
                <button type="button" class="btn-small" style="background:var(--sheet); color:var(--ink); border:1px solid var(--rule);" onclick="document.getElementById('mr-file-input-${mrEsc(docId)}').click()">NIfTI / NRRD 파일 선택</button>
            </div>
            <input type="file" id="mr-dir-input-${mrEsc(docId)}" webkitdirectory directory multiple style="display:none;" onchange="mrHandleFileInput(event, '${mrEsc(docId)}', '${mrEsc(rat.ratId || docId)}')">
            <input type="file" id="mr-file-input-${mrEsc(docId)}" accept=".nii,.gz,.nrrd" multiple style="display:none;" onchange="mrHandleFileInput(event, '${mrEsc(docId)}', '${mrEsc(rat.ratId || docId)}')">
        </div>

        <div id="mr-staging-${mrEsc(docId)}" style="display:none; margin-bottom:12px; padding:12px; border:1px solid var(--ink); border-radius:2px; background:var(--paper);"></div>

        <div id="mr-list-${mrEsc(docId)}" style="display:flex; flex-direction:column; gap:7px;">
            ${listHtml}
        </div>
    </div>`;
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

async function mrCollectDroppedFiles(dataTransfer) {
    const out = [];
    const items = Array.from(dataTransfer.items || []);
    async function walkEntry(entry, prefix) {
        if (!entry) return;
        if (entry.isFile) {
            const name = entry.name || '';
            const low = name.toLowerCase();
            // 130MB짜리 fid 등은 절대 읽지 않고 필요한 파일만 수집
            const want = low.endsWith('.dcm') || low === 'method' || low.endsWith('.nii') || low.endsWith('.nii.gz') || low.endsWith('.nrrd');
            if (!want) return;
            await new Promise(res => {
                entry.file(f => { out.push({ file: f, relPath: prefix + name }); res(); }, () => res());
            });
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
        Array.from(dataTransfer.files || []).forEach(f => out.push({ file: f, relPath: f.webkitRelativePath || f.name }));
    }
    return out;
}

window.mrHandleDrop = async function(e, docId, ratId) {
    e.preventDefault();
    const dz = document.getElementById(`mr-dropzone-${docId}`);
    if (dz) { dz.style.background = 'var(--paper)'; dz.style.borderColor = 'var(--ink)'; }
    const box = document.getElementById(`mr-staging-${docId}`);
    if (box) { box.style.display = 'block'; box.innerHTML = `<div style="font-size:0.85rem; color:var(--ink-soft);">MR 폴더 스캔 중... (원본 fid 제외)</div>`; }
    try {
        const files = await mrCollectDroppedFiles(e.dataTransfer);
        await mrStageFiles(files, docId, ratId);
    } catch (err) {
        console.error(err);
        alert('폴더 스캔 실패: ' + err.message);
    }
};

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

async function mrDicomSeriesToNiiGz(files, smooth3d = false, onProg = null) {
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

    const gzBlob = await mrGzipUint8(nii);
    return {
        blob: gzBlob,
        dims: [nx, ny, nz],
        spacing: [Number(dx.toFixed(4)), Number(dy.toFixed(4)), Number(dz.toFixed(4))],
    };
}

// ============================================================
//  4. Cloudflare R2 인증 통신 (Firebase Auth ID 토큰)
// ============================================================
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
    const resp = await fetch(`${MR_WORKER_URL}/${key}`, { method: 'GET', headers: await mrAuthHeader() });
    if (!resp.ok) throw new Error(`R2 영상 불러오기 실패 (${resp.status})`);
    return await resp.blob();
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
            let blob, ext = '.nii.gz', dims = null, spacing = null;

            if (it.kind === 'dicomSeries') {
                const res = await mrDicomSeriesToNiiGz(it.files, !!it.smooth, m => setProg(`${tag} · ${m}`));
                blob = res.blob; dims = res.dims; spacing = res.spacing;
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

            uploaded.push({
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
            });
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
        if (s.key) await mrR2Delete(s.key);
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
    mrViewerState.idx = idx;
    const modal = mrEnsureModal();
    modal.style.display = 'flex';
    document.getElementById('mrv-title').textContent = `${mrStageRatId || ''} · ${s.scanDate || ''} · ${s.timepoint || ''} · ${s.modality}`;
    document.getElementById('mrv-sl-clip').value = 0;
    document.getElementById('mrv-lbl-clip').textContent = 'OFF';
    mrSyncViewerButtons();

    const st = document.getElementById('mrv-status');
    st.textContent = `Cloudflare R2에서 ${s.modality} 영상 불러오는 중 (${mrFmtBytes(s.sizeBytes)})...`;

    try {
        const nv = await mrEnsureNiivue();
        nv.setClipPlane([2, 0, 0]);
        const blob = await mrR2GetBlob(s.key);
        if (mrViewerState.blobUrl) URL.revokeObjectURL(mrViewerState.blobUrl);
        mrViewerState.blobUrl = URL.createObjectURL(blob);
        const fname = (s.key || 'scan.nii.gz').split('/').pop();
        st.textContent = '3D/슬라이스 렌더링 중...';
        await nv.loadVolumes([{ url: mrViewerState.blobUrl, name: fname, colormap: 'gray' }]);
        mrApplyDisplayMode();
        st.textContent = `완료 · ${fname}`;
    } catch (e) {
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
