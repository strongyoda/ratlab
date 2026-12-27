// ============================================================
//  코호트 설정 (Cohort Config)
//  - 군 정의 / 시점 / 사육 기본값 / 약물·식이 프로토콜
//  - 저장은 화면당 한 번 (변경분을 모아 1회 쓰기)
//  - 컬렉션: cohortConfigs (문서 ID = 코호트 번호)
// ============================================================

// 기준 이벤트: 개체마다 날짜가 다르므로 절대 날짜가 아닌 '기준 + 며칠 뒤'로 정의한다
const CFG_ANCHORS = {
    arrival:  '반입일',
    ovx:      'OVX',
    ligation: 'Ligation(수술)',
    end:      '종료까지'
};

const CFG_MEDIUMS = { food: '사료', water: '물' };

// 새 코호트를 만들 때 채워지는 초기값
function cfgDefaultConfig(cohort) {
    return {
        cohort: String(cohort),
        memo: '',
        groups: [
            { key: 'G0', name: '대조군',      desc: '고염식 + BAPN, 메트포민 없음', color: '#3CB44B' },
            { key: 'G1', name: '초기 투여군',  desc: 'BAPN 시작과 함께 메트포민',    color: '#E6194B' },
            { key: 'G2', name: '후기 투여군',  desc: '수술 4주 뒤부터 메트포민',     color: '#4363D8' }
        ],
        timepoints: { mr: ['W4', 'W8', 'W12'], bp: ['W1', 'W4', 'W8', 'W12'] },
        // 로스 상수는 실측값이다. 새 코호트를 만들 때 비어 있으면 보정 없이 계산되어
        // 섭취량이 조금씩 부풀려지므로, 지금까지 잰 값을 기본으로 넣어둔다.
        // (가장 최근 코호트 설정이 있으면 cfgCreateNew에서 그 값을 물려받는다)
        housing: { ratsPerCage: 3, cageCount: 24, waterFill: 500, waterFillLong: 700,
                   foodFill: 250, bottleCount: 1,
                   bottleTare: 0, evapPerHour: 0.0625, lossPerHandling: 1.36,
                   // 1000 통 (가끔 쓰는 큰 통). 2026-09-21~23 빈 케이지 실측으로 탈착 1회 약 10 g
                   bigFill: 1000, bigBottleTare: 0, bigEvapPerHour: 0.0625, bigLossPerHandling: 10.1,
                   doseWindowDays: 10, doseLedgerDays: 28 },
        dosing: [
            { substance: 'NaCl',      medium: 'food',  mode: 'percent',    value: 8,
              groups: ['G0', 'G1', 'G2'], startAnchor: 'ovx',      startOffset: 0,
              endAnchor: 'end', endOffset: 0 },
            { substance: 'BAPN',      medium: 'food',  mode: 'percent',    value: 0.12,
              groups: ['G0', 'G1', 'G2'], startAnchor: 'ligation', startOffset: 2,
              endAnchor: 'end', endOffset: 0 },
            { substance: 'Metformin', medium: 'water', mode: 'targetDose', value: 150, stockConc: 40,
              groups: ['G1'],             startAnchor: 'ligation', startOffset: 2,
              endAnchor: 'end', endOffset: 0, gainCap: 2.5, rampDays: 14, ceilingDose: 350 },
            { substance: 'Metformin', medium: 'water', mode: 'targetDose', value: 150, stockConc: 40,
              groups: ['G2'],             startAnchor: 'ligation', startOffset: 28,
              endAnchor: 'end', endOffset: 0, gainCap: 2.5, rampDays: 14, ceilingDose: 350 }
        ]
    };
}

// 화면에서 편집 중인 사본. 저장 전까지 DB에 쓰지 않는다.
let cfgDraft = null;
let cfgDirty = false;
let cfgLoadedCohort = null;
// 불러올 때 DB 문서의 지문. 저장 직전에 다시 읽어 다르면 막는다 — 오래 열어 둔 화면이 저장하면
// groups · dosing 배열이 통째로 옛 값으로 덮인다 (merge여도 배열은 통째 교체, 2026-10-26 점검)
let cfgLoadedSig = null;
function cfgSig(d) {
    if (!d) return null;
    const norm = v => (v && typeof v.toMillis === 'function') ? v.toMillis()
        : Array.isArray(v) ? v.map(norm)
        : (v && typeof v === 'object') ? Object.keys(v).sort().reduce((o, k) => (o[k] = norm(v[k]), o), {})
        : v;
    return JSON.stringify(norm(d));
}
// 숫자 칸: 비우면 0이 아니라 null (0은 '농도 상한 없음'처럼 뜻이 있는 값이라 빈칸이 조용히 그 뜻이 됐다)
const cfgNum = v => (v === '' || v === null || v === undefined || isNaN(Number(v))) ? null : Number(v);
const cfgShow = (v, dflt) => v === null ? '' : (v === undefined ? dflt : v);

function cfgMarkDirty() {
    cfgDirty = true;
    const bar = document.getElementById('cfg-savebar');
    if (bar) bar.style.display = 'flex';
}

// 사료 %를 mg/g으로 (8% = 100g당 8g = 80mg/g)
function cfgPercentToMgPerG(pct) {
    const v = Number(pct);
    return isNaN(v) ? 0 : v * 10;
}

// ---------- 진입점 ----------
async function renderCohortConfigView(main) {
    main.innerHTML = `
    <div class="card">
        <div class="pg-head"><h3>코호트 설정</h3><span class="pg-note">군 · 시점 · 농도를 정하면 케이지별 입력과 섭취량 계산이 따라갑니다</span></div>
        <div style="display:flex; gap:8px 10px; align-items:center; flex-wrap:wrap;">
            <select id="cfg-cohort-sel" aria-label="코호트" onchange="cfgPickCohort()" style="width:auto; min-width:150px; padding:8px;">
                <option>로딩 중...</option>
            </select>
            <details style="margin-left:auto;">
                <summary class="pg-note" style="cursor:pointer;">새 코호트</summary>
                <div style="display:flex; gap:8px; margin-top:8px;">
                    <input type="number" id="cfg-new-cohort" placeholder="코호트 번호" aria-label="새 코호트 번호" style="width:130px; padding:8px;">
                    <button class="btn-small btn-green" onclick="cfgCreateNew()">만들기</button>
                </div>
            </details>
        </div>
    </div>
    <div id="cfg-body"></div>`;

    await cfgFillCohortSelector();
    if (cfgDirty && cfgDraft) {   // 저장 안 한 채 다른 메뉴에 다녀왔으면 고치던 것을 그대로 다시 보여준다
        const sel = document.getElementById('cfg-cohort-sel');
        if (sel) sel.value = cfgLoadedCohort;
        return cfgRenderBody();
    }
    cfgLoadSelected();
}

// 고르는 즉시 연다. 저장 안 한 변경이 있어 취소하면 고르기 전 코호트로 되돌려 놓는다
async function cfgPickCohort() {
    const sel = document.getElementById('cfg-cohort-sel');
    await cfgOpen(sel.value);
    if (cfgLoadedCohort && String(cfgLoadedCohort) !== sel.value) sel.value = cfgLoadedCohort;
}

async function cfgFillCohortSelector() {
    const sel = document.getElementById('cfg-cohort-sel');
    if (!sel) return;
    try {
        const nums = new Set();
        const rats = await getRatsWithCache();
        rats.forEach(r => { if (r.cohort) nums.add(String(r.cohort)); });

        const cfgSnap = await db.collection('cohortConfigs').get();
        const configured = new Set();
        cfgSnap.forEach(d => { nums.add(d.id); configured.add(d.id); });

        const sorted = Array.from(nums).sort((a, b) => Number(b) - Number(a));
        // 처음 고른 값 = 살아 있는 개체가 있는 가장 최근 코호트
        const def = sorted.find(n => rats.some(r => String(r.cohort) === n && r.status !== '사망')) || sorted[0];
        sel.innerHTML = sorted.map(n =>
            `<option value="${n}" ${n === def ? 'selected' : ''}>코호트 ${n}${configured.has(n) ? '' : ' (미설정)'}</option>`
        ).join('') || '<option value="">코호트 없음</option>';
    } catch (e) {
        console.error(e);
        sel.innerHTML = '<option value="">불러오기 실패</option>';
    }
}

async function cfgCreateNew() {
    const val = (document.getElementById('cfg-new-cohort').value || '').trim();
    if (!val) return alert('새로 만들 코호트 번호를 입력하세요.');

    const existing = await db.collection('cohortConfigs').doc(val).get();
    if (existing.exists) {
        if (!confirm(`코호트 ${val} 설정이 이미 있습니다. 불러올까요?`)) return;
        return cfgOpen(val);
    }
    cfgDraft = cfgDefaultConfig(val);

    // 사육 조건과 로스 상수는 랩 장비의 성질이라 코호트가 바뀌어도 대체로 같다.
    // 가장 최근 코호트의 값을 물려받아, 새로 만들 때마다 빈칸을 다시 채우지 않게 한다.
    let inherited = null;
    try {
        const all = await db.collection('cohortConfigs').get();
        const prev = all.docs
            .filter(d => d.id !== val && d.data().housing)
            .sort((a, b) => Number(b.id) - Number(a.id))[0];
        if (prev) {
            const h = prev.data().housing;
            // 케이지 수·마리수는 실험 규모라 코호트마다 다르므로 물려받지 않는다
            ['waterFill', 'waterFillLong', 'foodFill', 'bottleCount', 'bottleTare', 'evapPerHour', 'lossPerHandling', 'doseWindowDays', 'doseLedgerDays',
             'bigFill', 'bigBottleTare', 'bigEvapPerHour', 'bigLossPerHandling']
                .forEach(k => { if (h[k] !== undefined && h[k] !== null) cfgDraft.housing[k] = h[k]; });
            inherited = prev.id;
        }
    } catch (e) { console.error('이전 설정 물려받기 실패', e); }

    cfgLoadedCohort = val;
    cfgLoadedSig = null;   // 새 코호트 — 저장할 때도 문서가 없어야 한다
    cfgDirty = true;
    cfgRenderBody();
    const bar = document.getElementById('cfg-savebar');
    if (bar) bar.style.display = 'flex';
    if (inherited) cfgToast(`코호트 ${inherited}의 사육 기본값·로스 상수를 가져왔습니다`);
}

function cfgLoadSelected() {
    const sel = document.getElementById('cfg-cohort-sel');
    if (!sel || !sel.value) return;
    cfgOpen(sel.value);
}

async function cfgOpen(cohort) {
    if (cfgDirty && !confirm('저장하지 않은 변경사항이 있습니다. 버리고 이동할까요?')) return;
    try {
        const doc = await db.collection('cohortConfigs').doc(String(cohort)).get();
        // housing·timepoints는 한 단계 더 들어가 합친다.
        // 통째로 덮으면 나중에 추가된 기본 항목(예: 빈 물통 무게)이
        // 기존 코호트 설정에서는 영영 나타나지 않는다.
        const base = cfgDefaultConfig(cohort);
        if (doc.exists) {
            const d = doc.data();
            cfgDraft = Object.assign(base, d, {
                housing: Object.assign({}, base.housing, d.housing || {}),
                timepoints: Object.assign({}, base.timepoints, d.timepoints || {})
            });
        } else {
            cfgDraft = base;
        }
        cfgLoadedCohort = String(cohort);
        cfgLoadedSig = doc.exists ? cfgSig(doc.data()) : null;
        cfgDirty = false;
        cfgRenderBody();
    } catch (e) {
        console.error(e);
        alert('설정 불러오기 실패: ' + e.message);
    }
}

// ---------- 본문 렌더 ----------
function cfgRenderBody() {
    const box = document.getElementById('cfg-body');
    if (!box || !cfgDraft) return;
    const c = cfgDraft;

    box.innerHTML = `
    ${cfgGroupsCard(c)}
    ${cfgTimepointsCard(c)}
    ${cfgHousingCard(c)}
    ${cfgDosingCard(c)}

    <div id="cfg-savebar" style="display:${cfgDirty ? 'flex' : 'none'}; position:sticky; bottom:0; z-index:50;
         background:var(--navy); color:#fff; padding:12px 78px 12px 18px; border-radius:2px; margin-top:16px;
         align-items:center; justify-content:space-between; border-top:1px solid var(--rule);">
        <span style="font-size:0.9rem;">저장하지 않은 변경사항이 있습니다</span>
        <div style="display:flex; gap:8px;">
            <button class="btn-small" onclick="cfgOpen('${c.cohort}')"
                    style="background:#fff; color:var(--navy);">되돌리기</button>
            <button class="btn-small btn-green" onclick="cfgSave()">저장</button>
        </div>
    </div>`;
}

function cfgGroupsCard(c) {
    const rows = c.groups.map((g, i) => `
        <div style="display:flex; gap:8px; align-items:center; margin-bottom:8px; flex-wrap:wrap;">
            <input type="color" value="${g.color}" onchange="cfgSetGroup(${i},'color',this.value)"
                   style="width:38px; height:34px; padding:0; border:1px solid #C9C5B8; border-radius:2px;">
            <input type="text" value="${g.key}" onchange="cfgSetGroup(${i},'key',this.value)"
                   placeholder="G0" style="width:70px; padding:6px; border:1px solid #C9C5B8; border-radius:2px;">
            <input type="text" value="${g.name}" onchange="cfgSetGroup(${i},'name',this.value)"
                   placeholder="군 이름" style="width:130px; padding:6px; border:1px solid #C9C5B8; border-radius:2px;">
            <input type="text" value="${g.desc || ''}" onchange="cfgSetGroup(${i},'desc',this.value)"
                   placeholder="설명" style="flex:1; min-width:180px; padding:6px; border:1px solid #C9C5B8; border-radius:2px;">
            <button type="button" class="pg-linkbtn" onclick="cfgRemoveGroup(${i})" style="color:var(--stamp);">삭제</button>
        </div>`).join('');

    return `
    <div class="card">
        <div class="rd-h"><h4>실험군</h4><span class="pg-note">군 코드는 랫드 ID와 연결됩니다 — 실험 시작 후에는 바꾸지 마세요</span></div>
        ${rows}
        <button class="btn-small" onclick="cfgAddGroup()">+ 군 추가</button>
    </div>`;
}

// 고를 수 있는 시점. 수술일(D0) 기준이며 W1 = 7일.
const CFG_TIMEPOINTS = ['D0', 'D2', 'W1', 'W2', 'W3', 'W4', 'W5', 'W6',
                        'W7', 'W8', 'W9', 'W10', 'W11', 'W12'];

function cfgTimepointsCard(c) {
    const mk = (kind, label, color) => {
        const picked = c.timepoints[kind] || [];
        // 목록에 없는 값도 지워지지 않게 뒤에 따로 보여준다
        const extra = picked.filter(v => !CFG_TIMEPOINTS.includes(v));
        const box = tp => {
            const on = picked.includes(tp);
            return `<label style="display:inline-flex; align-items:center; gap:4px; cursor:pointer;
                        padding:5px 9px; border-radius:2px; font-size:0.85rem; white-space:nowrap;
                        border:1px solid ${on ? color : 'var(--rule)'};
                        background:${on ? 'var(--stock-canary-soft)' : 'var(--sheet)'}; color:${on ? color : 'var(--ink-soft)'};
                        font-weight:${on ? 'bold' : 'normal'};">
                <input type="checkbox" ${on ? 'checked' : ''} style="width:auto; margin:0;"
                       onchange="cfgToggleTimepoint('${kind}','${tp}',this.checked)">${tp}</label>`;
        };
        return `
        <div style="flex:1; min-width:300px;">
            <div style="font-weight:bold; color:var(--navy); margin-bottom:7px;">
                ${label} <span style="font-weight:normal; color:var(--ink-soft); font-size:0.85rem;">${picked.length}회</span>
            </div>
            <div style="display:flex; flex-wrap:wrap; gap:6px;">
                ${CFG_TIMEPOINTS.map(box).join('')}
                ${extra.map(box).join('')}
            </div>
        </div>`;
    };

    return `
    <div class="card">
        <div class="rd-h"><h4>검사 시점</h4><span class="pg-note">수술일 기준 · W1 = 7일 · 이날 구간은 약 용량 계산에서 자동으로 빠집니다</span></div>
        <div style="display:flex; gap:22px; flex-wrap:wrap;">
            ${mk('mr', 'MR 촬영', 'var(--ink)')}
            ${mk('bp', '혈압(BP) 측정', 'var(--ink)')}
        </div>
    </div>`;
}

function cfgHousingCard(c) {
    const h = c.housing;
    const num = (key, label, unit, hint) => `
        <div class="input-group" style="min-width:150px;">
            <label style="font-weight:bold; color:var(--navy);">${label}</label>
            <div style="display:flex; align-items:center; gap:6px;">
                <input type="number" step="any" value="${h[key] ?? ''}" onchange="cfgSetHousing('${key}', this.value)"
                       style="width:100%; padding:8px; border:1px solid #C9C5B8; border-radius:2px;">
                <span style="font-size:0.85rem; color:var(--ink-soft); white-space:nowrap;">${unit}</span>
            </div>
            ${hint ? `<div style="font-size:0.75rem; color:var(--ink-soft); margin-top:4px;">${hint}</div>` : ''}
        </div>`;

    return `
    <div class="card">
        <div class="rd-h"><h4>사육 기본값</h4><span class="pg-note">케이지별 입력에 미리 채워집니다</span></div>
        <div style="display:flex; gap:15px; flex-wrap:wrap;">
            ${num('cageCount',   '케이지 수',      '개',  '')}
            ${num('ratsPerCage', '케이지당 마리수', '마리', '')}
            ${num('waterFill',     '물 채우는 양',     'mL', '평일 구간 (2일)')}
            ${num('waterFillLong', '긴 구간 채움량',   'mL', '금요일처럼 3일을 버텨야 할 때')}
            ${num('foodFill',    '사료 채우는 양', 'g',   '매일 리셋')}
            ${num('bottleCount', '물통 개수',      '개',  '1이면 입력창에서 숨김')}
        </div>

        <div class="rd-h" style="margin-top:18px;"><h4>빈 통 무게</h4><span class="pg-note">케이지 현황에 자리별 값이 없을 때만 씁니다 · 1 g 틀리면 마신 물이 매번 1 mL씩 어긋납니다</span></div>
        <div style="display:flex; gap:15px; flex-wrap:wrap;">
            ${num('bottleTare', '기본 빈 통', 'g', '실제 쓰는 상태 그대로 (마개·급수구·패킹 포함), 마른 통으로')}
        </div>

        <div class="rd-h" style="margin-top:18px;"><h4>물 로스 · 농도 계산</h4><span class="pg-note">로스는 빈 케이지에 물통만 걸고 잰 값</span></div>
        <div style="display:flex; gap:15px; flex-wrap:wrap;">
            ${num('evapPerHour',     '증발량',      'g/시간', '안 건드리고 뒀을 때 시간당')}
            ${num('lossPerHandling', '탈착 로스',   'g/회',   '물통 뺐다 끼우기 1회당')}
            ${num('doseWindowDays',  '농도 기준 창', '일',     '최근 며칠의 최대 섭취로 농도를 정할지. 8 미만 금지 (7일은 결찰일 스파이크를 놓친다)')}
            ${num('doseLedgerDays',  '부족분 장부',  '일',     '덜 들어간 양을 며칠치까지 기억해 갚을지. 짧으면 누적이 목표에 못 붙는다 (파일럿: 10일 → 127, 28일 → 150)')}
        </div>
        <div class="rd-h" style="margin-top:18px;"><h4>1000 mL 물통</h4><span class="pg-note">꽂을 때 처음에 새서 탈착 로스가 700 통보다 큽니다</span></div>
        <div style="display:flex; gap:15px; flex-wrap:wrap;">
            ${num('bigFill',            '채우는 양',   'mL',     '조제 어림 · 주말 물 예보에 쓰임')}
            ${num('bigBottleTare',      '빈 통',       'g',      '마개·급수구 포함, 마른 통으로')}
            ${num('bigEvapPerHour',     '증발량',      'g/시간', '비우면 700 통 값')}
            ${num('bigLossPerHandling', '탈착 로스',   'g/회',   '꽂았다 뺄 때 새는 양. 9/22→9/23 실측 하루 11.6 g − 증발 1.5 = 10.1')}
        </div>
        ${(!Number(h.evapPerHour) && !Number(h.lossPerHandling)) ? `
        <div style="margin-top:10px; padding:8px 10px; background:var(--stock-canary-soft); border:1px solid #E3C55C; border-radius:2px; font-size:0.82rem; color:#7a5c00;">
            아직 실측값이 없어 로스 보정 없이 계산됩니다. 값을 넣으면 이후 기록부터 반영됩니다.
        </div>` : ''}
    </div>`;
}

// 접어 둔 농도 조절 칸의 지금 값
function cfgAdvText(d) {
    const v = (x, dflt) => `<span class="mono">${Number(x) > 0 ? cfgShow(x, dflt) : dflt}</span>`;
    return `보정 상한 ${v(d.gainCap, 1)}배 · 램프 ${v(d.rampDays, 0)}일 · 농도 상한 ${v(d.ceilingDose, '없음')} · 물통 최대 ${v(d.maxConc, '없음')}`;
}

function cfgDosingCard(c) {
    // 전역 CSS가 select를 100% 폭으로 늘리므로 여기서 폭을 지정한다
    const anchorSel = (val, onchange) => `
        <select onchange="${onchange}" style="width:auto; min-width:120px; padding:6px; border:1px solid #C9C5B8; border-radius:2px; font-size:0.9rem;">
            ${Object.entries(CFG_ANCHORS).map(([k, label]) =>
                `<option value="${k}" ${val === k ? 'selected' : ''}>${label}</option>`).join('')}
        </select>`;

    const rows = (c.dosing || []).map((d, i) => {
        const isWater = d.medium === 'water';
        const keys = c.groups.map(g => g.key);
        // 지워진 군을 아직 가리키고 있으면 여기에 빨갛게 띄워 바로 뺄 수 있게 한다
        const stale = (d.groups || []).filter(g => !keys.includes(g));
        const groupChecks = c.groups.map(g => `
            <label style="font-size:0.85rem; margin-right:10px; white-space:nowrap;">
                <input type="checkbox" ${(d.groups || []).includes(g.key) ? 'checked' : ''}
                       onchange="cfgToggleDoseGroup(${i}, '${g.key}', this.checked)"
                       style="width:auto; vertical-align:middle;"> ${g.key}
            </label>`).join('') + stale.map(g => `
            <button onclick="cfgToggleDoseGroup(${i}, '${g}', false)"
                    style="font-size:0.8rem; margin-right:8px; padding:2px 8px; border-radius:2px;
                           border:1px solid var(--red); background:#ffebee; color:var(--red); cursor:pointer;">
                ${g} 없는 군 ✕</button>`).join('');

        const concBlock = isWater ? `
            <div style="display:flex; gap:10px; flex-wrap:wrap;">
                <div style="min-width:160px;">
                    <div style="font-size:0.78rem; color:var(--ink-soft);">목표 용량</div>
                    <div style="display:flex; align-items:center; gap:5px;">
                        <input type="number" step="any" value="${cfgShow(d.value, '')}" onchange="cfgSetDose(${i},'value',this.value)"
                               style="width:90px; padding:6px; border:1px solid #C9C5B8; border-radius:2px;">
                        <span style="font-size:0.82rem; color:var(--ink-soft);">mg/kg/day</span>
                    </div>
                </div>
                <div style="min-width:160px;">
                    <div style="font-size:0.78rem; color:var(--ink-soft);">원액 농도</div>
                    <div style="display:flex; align-items:center; gap:5px;">
                        <input type="number" step="any" value="${cfgShow(d.stockConc, 0)}" onchange="cfgSetDose(${i},'stockConc',this.value)"
                               style="width:90px; padding:6px; border:1px solid #C9C5B8; border-radius:2px;">
                        <span style="font-size:0.82rem; color:var(--ink-soft);">mg/mL</span>
                    </div>
                </div>
            </div>` : `
            <div style="min-width:160px;">
                <div style="font-size:0.78rem; color:var(--ink-soft);">사료 내 농도</div>
                <div style="display:flex; align-items:center; gap:5px;">
                    <input type="number" step="any" value="${cfgShow(d.value, '')}" onchange="cfgSetDose(${i},'value',this.value)"
                           style="width:90px; padding:6px; border:1px solid #C9C5B8; border-radius:2px;">
                    <span style="font-size:0.82rem; color:var(--ink-soft);">% (w/w)</span>
                    <span style="font-size:0.82rem; color:var(--navy); font-weight:bold;">= ${cfgPercentToMgPerG(d.value)} mg/g</span>
                </div>
            </div>`;

        return `
        <div style="border:1px solid var(--rule);
                    border-radius:2px; padding:12px; margin-bottom:10px;">
            <div style="display:flex; gap:8px; align-items:center; margin-bottom:10px; flex-wrap:wrap;">
                <input type="text" value="${d.substance}" onchange="cfgSetDose(${i},'substance',this.value)"
                       style="width:130px; padding:6px; border:1px solid #C9C5B8; border-radius:2px; font-weight:bold;">
                <select onchange="cfgSetDoseMedium(${i}, this.value)" style="width:auto; min-width:120px; padding:6px; border:1px solid #C9C5B8; border-radius:2px; font-size:0.9rem;">
                    ${Object.entries(CFG_MEDIUMS).map(([k, label]) =>
                        `<option value="${k}" ${d.medium === k ? 'selected' : ''}>${label}에 섞음</option>`).join('')}
                </select>
                <button type="button" class="pg-linkbtn" onclick="cfgRemoveDose(${i})" style="margin-left:auto; color:var(--stamp);">삭제</button>
            </div>

            ${concBlock}

            ${isWater ? `
            <details class="cfg-adv">
            <summary>농도 조절 <span class="pg-note" id="cfg-adv-${i}">${cfgAdvText(d)}</span></summary>
            <div style="display:flex; gap:14px 16px; flex-wrap:wrap; align-items:flex-end; padding-top:10px;">
                <div>
                    <div style="font-size:0.78rem; color:var(--ink-soft); margin-bottom:4px;">부족분 보정 상한</div>
                    <div style="display:flex; align-items:center; gap:5px;">
                        <input type="number" step="0.05" min="1" value="${cfgShow(d.gainCap, 1)}" onchange="cfgSetDose(${i},'gainCap',this.value)"
                               style="width:72px; padding:6px; border:1px solid #C9C5B8; border-radius:2px;">
                        <span style="font-size:0.8rem; color:var(--ink-soft);">배 · 1 = 보정 없음 · 파일럿 시뮬(장부 28일·농도 상한 350): 1.7 → 누적 136, 2.5 → 누적 150 · 최악 421</span>
                    </div>
                </div>
                <div>
                    <div style="font-size:0.78rem; color:var(--ink-soft); margin-bottom:4px;">램프 유예</div>
                    <div style="display:flex; align-items:center; gap:5px;">
                        <span style="font-size:0.85rem; color:var(--ink-soft);">결찰 후</span>
                        <input type="number" value="${cfgShow(d.rampDays, 0)}" onchange="cfgSetDose(${i},'rampDays',this.value)"
                               style="width:64px; padding:6px; border:1px solid #C9C5B8; border-radius:2px;">
                        <span style="font-size:0.8rem; color:var(--ink-soft);">일 동안은 보정 안 함 (급성기 과다투여 방지)</span>
                    </div>
                </div>
                <div>
                    <div style="font-size:0.78rem; color:var(--ink-soft); margin-bottom:4px;">농도 상한</div>
                    <div style="display:flex; align-items:center; gap:5px;">
                        <input type="number" value="${cfgShow(d.ceilingDose, 0)}" onchange="cfgSetDose(${i},'ceilingDose',this.value)"
                               style="width:72px; padding:6px; border:1px solid #C9C5B8; border-radius:2px;">
                        <span style="font-size:0.8rem; color:var(--ink-soft);">mg/kg/day · 0 = 없음 · 결찰+램프 뒤 최근 4주 최대 섭취를 마셔도 이 값을 넘지 않게 농도를 누름 (아팠다 회복하는 첫 구간 대비)</span>
                    </div>
                </div>
                <div>
                    <div style="font-size:0.78rem; color:var(--ink-soft); margin-bottom:4px;">물통 최대 농도</div>
                    <div style="display:flex; align-items:center; gap:5px;">
                        <input type="number" step="0.1" min="0" value="${cfgShow(d.maxConc, 0)}" onchange="cfgSetDose(${i},'maxConc',this.value)"
                               style="width:72px; padding:6px; border:1px solid #C9C5B8; border-radius:2px;">
                        <span style="font-size:0.8rem; color:var(--ink-soft);">mg/mL · 0 = 없음 · 고농도 음수 기피(기호성 저하) 방지용 물통 농도 천장 (예: 암컷 SD rat 2.0 mg/mL)</span>
                    </div>
                </div>
            </div></details>` : ''}

            <div style="margin-top:10px; padding-top:10px; border-top:1px dashed var(--rule);">
                <div style="font-size:0.78rem; color:var(--ink-soft); margin-bottom:4px;">적용 군</div>
                <div>${groupChecks}</div>
            </div>

            <div style="margin-top:10px; display:flex; gap:16px; flex-wrap:wrap; align-items:flex-end;">
                <div>
                    <div style="font-size:0.78rem; color:var(--ink-soft); margin-bottom:4px;">시작</div>
                    <div style="display:flex; align-items:center; gap:5px;">
                        ${anchorSel(d.startAnchor, `cfgSetDose(${i},'startAnchor',this.value)`)}
                        <span style="font-size:0.85rem;">+</span>
                        <input type="number" value="${cfgShow(d.startOffset, 0)}" onchange="cfgSetDose(${i},'startOffset',this.value)"
                               style="width:64px; padding:6px; border:1px solid #C9C5B8; border-radius:2px;">
                        <span style="font-size:0.85rem; color:var(--ink-soft);">일</span>
                    </div>
                </div>
                <div>
                    <div style="font-size:0.78rem; color:var(--ink-soft); margin-bottom:4px;">종료</div>
                    <div style="display:flex; align-items:center; gap:5px;">
                        ${anchorSel(d.endAnchor, `cfgSetDose(${i},'endAnchor',this.value)`)}
                        ${d.endAnchor === 'end' ? '' : `
                        <span style="font-size:0.85rem;">+</span>
                        <input type="number" value="${cfgShow(d.endOffset, 0)}" onchange="cfgSetDose(${i},'endOffset',this.value)"
                               style="width:64px; padding:6px; border:1px solid #C9C5B8; border-radius:2px;">
                        <span style="font-size:0.85rem; color:var(--ink-soft);">일</span>`}
                    </div>
                </div>
            </div>
        </div>`;
    }).join('');

    return `
    <div class="card">
        <div class="rd-h"><h4>약물 · 식이</h4><span class="pg-note">날짜가 아니라 「기준 + 며칠 뒤」로 정합니다 · 중간에 농도가 바뀌면 항목을 둘로 나누세요</span></div>
        ${rows || '<div style="color:var(--ink-soft); padding:10px;">등록된 항목이 없습니다.</div>'}
        <button class="btn-small" onclick="cfgAddDose()">+ 항목 추가</button>
    </div>`;
}

// ---------- 편집 핸들러 (전부 화면 사본만 수정, DB에는 안 씀) ----------
// 군 코드를 바꾸거나 군을 지우면 투약 규칙이 옛 코드를 가리킨 채 남는다.
// 그 코드는 체크박스로 보이지도 않아 손으로 고칠 수가 없었다. 규칙을 같이 따라가게 한다.
function cfgSetGroup(i, key, val) {
    if (key === 'key') {
        const old = cfgDraft.groups[i].key;
        const nw = String(val || '').trim();
        if (nw && nw !== old) {
            (cfgDraft.dosing || []).forEach(d => {
                d.groups = (d.groups || []).map(g => (g === old ? nw : g));
            });
        }
        cfgDraft.groups[i].key = nw;
    } else {
        cfgDraft.groups[i][key] = val;
    }
    cfgMarkDirty();
    if (key === 'key') cfgRenderBody();
}

function cfgAddGroup() {
    cfgDraft.groups.push({ key: 'G' + cfgDraft.groups.length, name: '새 군', desc: '', color: '#5B5F66' });
    cfgMarkDirty(); cfgRenderBody();
}

function cfgRemoveGroup(i) {
    const g = cfgDraft.groups[i];
    const used = (cfgDraft.dosing || []).filter(d => (d.groups || []).includes(g.key));
    const extra = used.length
        ? `\n\n이 군을 쓰던 항목에서도 함께 빠집니다: ${used.map(d => d.substance).join(', ')}` : '';
    if (!confirm(`'${g.name}' 군을 삭제할까요?${extra}`)) return;

    (cfgDraft.dosing || []).forEach(d => { d.groups = (d.groups || []).filter(x => x !== g.key); });
    cfgDraft.groups.splice(i, 1);
    cfgMarkDirty(); cfgRenderBody();
}

function cfgSetTimepoints(kind, val) {
    cfgDraft.timepoints[kind] = val.split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
    cfgMarkDirty();
}

// 체크로 시점을 넣고 뺀다. 순서는 실제 시간순으로 정렬해 저장한다.
function cfgToggleTimepoint(kind, tp, on) {
    const cur = cfgDraft.timepoints[kind] || [];
    const next = on ? (cur.includes(tp) ? cur : cur.concat(tp)) : cur.filter(v => v !== tp);
    const rank = v => {
        const i = CFG_TIMEPOINTS.indexOf(v);
        return i >= 0 ? i : 900 + v.length;      // 목록 밖 값은 뒤로
    };
    cfgDraft.timepoints[kind] = next.sort((a, b) => rank(a) - rank(b));
    cfgMarkDirty();
    cfgRenderBody();
}

function cfgSetHousing(key, val) { cfgDraft.housing[key] = cfgNum(val); cfgMarkDirty(); }

function cfgSetDose(i, key, val) {
    const numeric = ['value', 'stockConc', 'startOffset', 'endOffset', 'gainCap', 'rampDays', 'ceilingDose', 'maxConc'];
    cfgDraft.dosing[i][key] = numeric.includes(key) ? cfgNum(val) : val;
    cfgMarkDirty();
    const adv = document.getElementById('cfg-adv-' + i);
    if (adv) adv.innerHTML = cfgAdvText(cfgDraft.dosing[i]);
    if (key === 'value' || key === 'endAnchor') cfgRenderBody();
}
function cfgSetDoseMedium(i, val) {
    const d = cfgDraft.dosing[i];
    d.medium = val;
    d.mode = (val === 'water') ? 'targetDose' : 'percent';
    if (val === 'water' && !d.stockConc) d.stockConc = 40;
    cfgMarkDirty(); cfgRenderBody();
}
function cfgToggleDoseGroup(i, key, on) {
    const d = cfgDraft.dosing[i];
    d.groups = d.groups || [];
    if (on) { if (!d.groups.includes(key)) d.groups.push(key); }
    else d.groups = d.groups.filter(g => g !== key);
    cfgMarkDirty();
    if (!on) cfgRenderBody();   // '없는 군' 칩을 지웠으면 화면에서도 사라져야 한다
}
function cfgAddDose() {
    cfgDraft.dosing.push({
        substance: '새 항목', medium: 'food', mode: 'percent', value: 0,
        groups: cfgDraft.groups.map(g => g.key),
        startAnchor: 'ligation', startOffset: 0, endAnchor: 'end', endOffset: 0
    });
    cfgMarkDirty(); cfgRenderBody();
}
function cfgRemoveDose(i) {
    if (!confirm(`'${cfgDraft.dosing[i].substance}' 항목을 삭제할까요?`)) return;
    cfgDraft.dosing.splice(i, 1); cfgMarkDirty(); cfgRenderBody();
}

// ---------- 저장 (변경분을 모아 1회 쓰기) ----------
function cfgValidate(c) {
    const errs = [];
    const keys = c.groups.map(g => (g.key || '').trim());
    if (keys.some(k => !k)) errs.push('군 코드가 비어 있는 항목이 있습니다.');
    if (new Set(keys).size !== keys.length) errs.push('군 코드가 중복됩니다.');

    (c.dosing || []).forEach(d => {
        if (!d.substance || !d.substance.trim()) errs.push('이름이 비어 있는 약물 항목이 있습니다.');
        if (!(d.groups || []).length) errs.push(`'${d.substance}'에 적용 군이 선택되지 않았습니다.`);
        if (!(Number(d.value) > 0)) errs.push(`'${d.substance}'의 농도/용량이 0입니다.`);
        if (d.medium === 'water' && !(Number(d.stockConc) > 0)) errs.push(`'${d.substance}'의 원액 농도가 0입니다.`);
        // 군 코드를 바꾼 뒤 투약 규칙이 옛 코드를 가리키면, 해당 군의 투약이
        // 오류 없이 조용히 시작되지 않는다. 저장 시점에 잡아준다.
        (d.groups || []).forEach(g => {
            if (!keys.includes(g)) errs.push(`'${d.substance}'가 존재하지 않는 군 '${g}'를 가리킵니다. (군 코드를 바꿨다면 투약 항목의 군도 다시 선택하세요)`);
        });
        // 빈 숫자 칸 (null) — 0으로 저장되면 '상한 없음' · '보정 없음'으로 조용히 바뀐다
        if (d.startOffset === null) errs.push(`'${d.substance}'의 시작 오프셋이 비어 있습니다.`);
        if (d.endAnchor !== 'end' && d.endOffset === null) errs.push(`'${d.substance}'의 종료 오프셋이 비어 있습니다.`);
        if (d.startAnchor === 'end') errs.push(`'${d.substance}'의 시작 기준이 '종료까지'입니다.`);
        if (d.endAnchor && d.endAnchor !== 'end' && d.endAnchor === d.startAnchor && !(Number(d.endOffset) > Number(d.startOffset)))
            errs.push(`'${d.substance}'의 종료(${CFG_ANCHORS[d.endAnchor]} + ${d.endOffset}일)가 시작(+${d.startOffset}일)보다 뒤가 아닙니다.`);
        if (d.medium === 'water') {
            if (d.gainCap === null) errs.push(`'${d.substance}'의 부족분 보정 상한이 비어 있습니다 (보정 없음이면 1).`);
            else if (d.gainCap !== undefined && !(Number(d.gainCap) >= 1)) errs.push(`'${d.substance}'의 부족분 보정 상한은 1 이상이어야 합니다.`);
            if (d.rampDays === null) errs.push(`'${d.substance}'의 램프 유예가 비어 있습니다 (없으면 0).`);
            else if (Number(d.rampDays) < 0) errs.push(`'${d.substance}'의 램프 유예가 음수입니다.`);
            if (d.ceilingDose === null) errs.push(`'${d.substance}'의 농도 상한이 비어 있습니다 (없으면 0).`);
            else if (Number(d.ceilingDose) > 0 && !(Number(d.ceilingDose) > Number(d.value)))
                errs.push(`'${d.substance}'의 농도 상한(${d.ceilingDose})이 목표 용량(${d.value})보다 커야 합니다.`);
            if (d.maxConc !== undefined && d.maxConc !== null) {
                if (Number(d.maxConc) < 0) errs.push(`'${d.substance}'의 물통 최대 농도가 음수입니다.`);
                else if (Number(d.maxConc) > 0 && Number(d.stockConc) > 0 && Number(d.maxConc) >= Number(d.stockConc))
                    errs.push(`'${d.substance}'의 물통 최대 농도(${d.maxConc})는 원액 농도(${d.stockConc})보다 작아야 합니다.`);
            }
        }
    });

    // 농도 기준 창 · 부족분 장부 (물 투약이 있을 때만 쓰임)
    const h = c.housing || {};
    if ((c.dosing || []).some(d => d.medium === 'water')) {
        if (h.doseWindowDays === null || h.doseWindowDays === undefined) errs.push('농도 기준 창이 비어 있습니다.');
        else if (!(Number(h.doseWindowDays) >= 8)) errs.push(`농도 기준 창은 8일 이상이어야 합니다 (지금 ${h.doseWindowDays}).`);
        if (h.doseLedgerDays === null || h.doseLedgerDays === undefined) errs.push('부족분 장부가 비어 있습니다.');
        else if (Number(h.doseWindowDays) > 0 && Number(h.doseLedgerDays) < Number(h.doseWindowDays))
            errs.push(`부족분 장부(${h.doseLedgerDays}일)는 농도 기준 창(${h.doseWindowDays}일) 이상이어야 합니다.`);
    }
    return errs;
}

async function cfgSave() {
    if (!cfgDraft) return;
    const errs = cfgValidate(cfgDraft);
    if (errs.length) return alert('저장 전에 확인해주세요:\n\n· ' + errs.join('\n· '));

    try {
        const ref = db.collection('cohortConfigs').doc(String(cfgDraft.cohort));
        // 불러온 뒤 다른 곳(다른 PC · 다른 탭)에서 바뀌었으면 덮어쓰지 않는다
        const now = await ref.get();
        if ((now.exists ? cfgSig(now.data()) : null) !== cfgLoadedSig)
            return alert('다른 곳에서 바뀌었습니다 — 다시 불러오세요.\n\n(지금 고친 내용은 저장하지 않았습니다. 「불러오기」 후 다시 고쳐 저장하세요.)');
        const payload = Object.assign({}, cfgDraft, {
            updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
            updatedBy: (firebase.auth().currentUser && firebase.auth().currentUser.email) || null
        });
        await ref.set(payload, { merge: true });
        try { const after = await ref.get(); cfgLoadedSig = after.exists ? cfgSig(after.data()) : null; } catch (e) { cfgLoadedSig = undefined; }

        cfgDirty = false;
        const bar = document.getElementById('cfg-savebar');
        if (bar) bar.style.display = 'none';
        await cfgFillCohortSelector();
        const sel = document.getElementById('cfg-cohort-sel');
        if (sel) sel.value = String(cfgDraft.cohort);
        cfgToast('저장되었습니다');
    } catch (e) {
        console.error(e);
        alert('저장 실패: ' + e.message);
    }
}

// 알림창 대신 잠깐 떴다 사라지는 표시 (저장할 때마다 확인 누르지 않도록)
function cfgToast(msg) {
    const t = document.createElement('div');
    t.textContent = msg;
    t.style.cssText = 'position:fixed; bottom:24px; left:50%; transform:translateX(-50%);' +
        'background:var(--approve); color:#fff; padding:10px 20px; border-radius:2px; z-index:99999;' +
        'border:1px solid var(--approve); font-size:0.9rem;';
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 1800);
}

// 다른 화면에서 설정을 읽어갈 때 쓰는 함수 (케이지 입력·섭취량 계산에서 사용 예정)
async function getCohortConfig(cohort) {
    const doc = await db.collection('cohortConfigs').doc(String(cohort)).get();
    return doc.exists ? doc.data() : null;
}
