// ============================================================
//  섭취량 · 투여량 분석
//  - 케이지가 측정 단위다. 물통 하나를 여러 마리가 나눠 마시므로
//    개체별 섭취량은 원리적으로 알 수 없다. 그래서 통계도 케이지 단위(n = 케이지 수).
//  - 투여량은 나누기 가정 없이 "케이지가 먹은 총 약물 ÷ 케이지 총 체중"으로 계산.
// ============================================================

let iaCohort = null;
let iaConfig = null;
let iaRows = [];      // cageFeeding 기록
let iaByCage = {};    // 케이지별 구간 (통계에 쓴 것만)
let iaAllByCage = {}; // 케이지별 구간 (제외된 것까지 — 그래프는 회색 점으로 같이 보여준다)
let iaCharts = {};    // 열어 둔 그래프
let iaRats = [];      // 이 코호트 개체 (처치 시작일 계산용)
let iaYMax = null;    // 케이지끼리 비교되게 세로축을 통일한다
let iaCages = {};     // cageId -> {group, cohort}
let iaWeights = {};   // ratId -> [{date, weight}]
let iaCageSum = {};   // cageId -> 드롭다운·패널에 쓰는 요약
let iaCageKeys = [];  // 케이지 순서 (이전·다음 버튼)
let iaCageSel = null; // 지금 보고 있는 케이지 — 코호트를 다시 불러와도 같은 케이지가 있으면 유지

async function renderIntakeView(main) {
    main.innerHTML = `
    <div class="card">
        <h3 style="margin:0 0 12px 0; border-bottom:1px solid var(--ink); padding-bottom:6px;">섭취량 · 투여량</h3>
        <div style="font-size:0.85rem; color:var(--ink-soft); margin-bottom:12px;">
            물통을 여러 마리가 나눠 쓰므로 <b>케이지가 측정 단위</b>입니다.
            개체별 값은 추정치이고, 통계는 케이지 수를 n으로 씁니다.
        </div>
        <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap;">
            <label for="ia-cohort-sel" style="font-weight:bold; color:var(--ink);">코호트</label>
            <select id="ia-cohort-sel" style="width:auto; min-width:130px; padding:8px; border-radius:2px; border:1px solid #C9C5B8;">
                <option>로딩 중...</option>
            </select>
            <button class="btn-small btn-blue" onclick="iaLoad()">분석</button>
        </div>
    </div>
    <div id="ia-body"></div>`;

    const sel = document.getElementById('ia-cohort-sel');
    try {
        const rats = await getRatsWithCache();
        const nums = Array.from(new Set(rats.map(r => String(r.cohort)).filter(Boolean)))
            .sort((a, b) => Number(b) - Number(a));
        sel.innerHTML = nums.map(n => `<option value="${n}">코호트 ${n}</option>`).join('');
    } catch (e) { sel.innerHTML = '<option value="">불러오기 실패</option>'; }
}

async function iaLoad() {
    const sel = document.getElementById('ia-cohort-sel');
    if (!sel || !sel.value) return alert('코호트를 선택하세요.');
    iaCohort = sel.value;
    const body = document.getElementById('ia-body');
    body.innerHTML = '<div class="card">불러오는 중...</div>';

    try {
        const [feedSnap, cageSnap, cfg, rats] = await Promise.all([
            db.collection('cageFeeding').where('cohort', '==', String(iaCohort)).get(),
            db.collection('cages').get(),
            getCohortConfig(iaCohort),
            getRatsWithCache()
        ]);

        iaConfig = cfg;
        iaRows = [];
        feedSnap.forEach(d => iaRows.push(d.data()));
        iaRows.sort((a, b) => (a.at?.toMillis?.() || 0) - (b.at?.toMillis?.() || 0));

        iaCages = {};
        cageSnap.forEach(d => { iaCages[d.id] = d.data(); });

        // 케이지별 총 체중을 구하려면 그날 체중이 필요하다
        const cohortRats = rats.filter(r => String(r.cohort) === String(iaCohort));
        iaRats = cohortRats;
        iaWeights = {};
        // 이 코호트 개체의 측정만 읽는다 (2026-12-02). 예전엔 measurements 전체(모든 코호트 · 모든 날짜)를
        // 읽은 뒤 거르느라, 화면을 열 때마다 DB 전체 측정 문서 수만큼 읽기 과금이 났다.
        const measByRat = await chFetchMeasByRatIds(cohortRats.map(r => r.ratId));
        Object.entries(measByRat).forEach(([rid, list]) => list.forEach(v => {
            if (!v.weight) return;
            (iaWeights[rid] = iaWeights[rid] || []).push({ date: v.date, weight: Number(v.weight) });
        }));

        iaRender();
    } catch (e) {
        console.error(e);
        body.innerHTML = `<div class="card" style="color:red">불러오기 실패: ${e.message}</div>`;
    }
}

// 섭취량 통계에서 빼는 사유. '수술일'은 여기 없다 —
// 물통을 우리가 다뤄 측정이 유효하므로, 수술 후 섭취가 얼마나 줄었는지도 데이터다.
// (약물 지시량 산정에서만 빠진다. cage_input 쪽에서 따로 거른다)
const IA_DROP = ['이상', '처치일', '재실변동', '사망발생'];

function iaUsable(r) {
    return typeof r.waterPerCapita === 'number' && r.waterPerCapita > 0
        && !(r.flags || []).some(f => IA_DROP.includes(f));
}

function iaGroupOf(row) {
    // 기록에 저장된 군이 우선이다. 케이지의 현재 군은 비우면 해제되고
    // 나중에 다른 군이 쓸 수도 있으므로 과거 기록의 근거가 못 된다.
    if (row.group) return row.group;
    const cage = iaCages[String(row.cageId)];
    if (cage && cage.group) return cage.group;
    return '미지정';
}

// 군 색은 코호트 설정에서 — 대시보드 · 코호트 분석 그래프와 같은 색 (DESIGN.md Charts)
const IA_FALLBACK = ['#00697a', '#b8860b', '#7b5aa6', '#c0504d', '#4a7c59'];
function iaGroupColor(key) {
    const gs = (iaConfig && iaConfig.groups) || [];
    const g = gs.find(x => x.key === key);
    if (g && g.color) return g.color;
    const i = Math.max(0, gs.findIndex(x => x.key === key));
    return IA_FALLBACK[i % IA_FALLBACK.length];
}
const iaKey = g => `<span class="ia-key" style="background:${iaGroupColor(g)}"></span>`;

function iaGroupName(key) {
    if (iaConfig && iaConfig.groups) {
        const g = iaConfig.groups.find(x => x.key === key);
        if (g) return g.name;
    }
    return key;
}

// 평균 ± 표준편차
function iaStat(arr) {
    if (!arr.length) return null;
    const m = arr.reduce((a, b) => a + b, 0) / arr.length;
    if (arr.length === 1) return { mean: m, sd: 0, n: 1 };
    const v = arr.reduce((a, b) => a + (b - m) * (b - m), 0) / (arr.length - 1);
    return { mean: m, sd: Math.sqrt(v), n: arr.length };
}
const iaFmt = (s, d = 1) => s ? `${s.mean.toFixed(d)} ± ${s.sd.toFixed(d)}` : '-';
// 표 칸: 케이지 하나뿐이면 「± 0」 대신 값만, 일부 케이지만 값이 있으면 n을 적는다
// (C14 G3 메트포민이 케이지 3개 중 1개만 값이 있는데 「201 ± 0」으로 보였다, 2026-12-02)
function iaCell(st, d, nCages) {
    if (!st) return '-';
    const n = st.n < nCages ? ` <span class="ia-n">n=${st.n}</span>` : '';
    return (st.n === 1 ? st.mean.toFixed(d) : iaFmt(st, d)) + n;
}

// 이 구간에 실제로 들어간 메트포민 (mg/kg/day). 투약 전이거나 계산 불가면 null.
// iaRender가 붙여둔 __conc(구간 시작 시점의 물통 농도)를 쓴다.
function iaMetDose(r) {
    if (!(r.__conc > 0) || typeof r.waterConsumed !== 'number') return null;
    if (Number(r.kgDays) > 0) return r.__conc * r.waterConsumed / Number(r.kgDays);   // 재실 가중 kg·일 (2026-10-07~)
    const bw = iaCageBW(r);
    const days = r.animalDays / (r.ratCount || 1);
    if (!bw || !(days > 0)) return null;
    return r.__conc * r.waterConsumed / (bw / 1000) / days;
}

// 사료 속 물질의 실제 투여량 (mg/kg/day)
// 케이지 총 체중으로 나누므로 개체 배분 가정이 없다.
function iaFoodDose(row, mgPerG) {
    if (typeof row.foodPerCapita !== 'number' || !row.ratCount) return null;
    // 사료 구간 (MR일 기록은 물 구간과 다르다 — global.js feedFoodSpan)
    const fs = feedFoodSpan(row);
    const totalFood = row.foodPerCapita * fs.animalDays;      // 구간 전체 사료 섭취(g)
    if (Number(row.foodAnimalDays) > 0) return fs.kgDays > 0 ? (totalFood * mgPerG) / fs.kgDays : null;
    if (Number(row.kgDays) > 0) return (totalFood * mgPerG) / Number(row.kgDays);   // 재실 가중 kg·일 (2026-10-07~)
    const days = row.animalDays / row.ratCount;
    const bw = iaCageBW(row);
    if (!bw || !days) return null;
    return (totalFood * mgPerG) / (bw / 1000) / days;
}

// 그 구간의 케이지 총 체중(g). 기록된 체중 중 구간에 가장 가까운 값을 쓴다.
function iaCageBW(row) {
    if (!row.ratIds || !row.ratIds.length) return null;
    let sum = 0, found = 0;
    row.ratIds.forEach(id => {
        const list = iaWeights[id];
        if (!list || !list.length) return;
        let best = null, bestDiff = Infinity;
        list.forEach(w => {
            const diff = Math.abs(new Date(w.date) - new Date(row.dateStr));
            if (diff < bestDiff) { bestDiff = diff; best = w; }
        });
        if (best) { sum += best.weight; found++; }
    });
    return found === row.ratIds.length ? sum : null;
}

function iaRender() {
    const body = document.getElementById('ia-body');
    if (!iaRows.length) {
        body.innerHTML = `<div class="card" style="color:var(--ink-soft);">
            이 코호트의 급여 기록이 없습니다. <b>케이지별 입력</b>에서 먼저 기록해주세요.</div>`;
        return;
    }

    const usable = iaRows.filter(iaUsable);
    const excluded = iaRows.length - usable.length;

    // 이 구간에 마신 물은 '지난 방문이 끝난 뒤 물통에 있던' 물이다.
    // 직전 행의 doseMg만 보면 안 된다 — 물을 안 간 날(그대로 둠)은 doseMg가 0이지만
    // 통 안에는 그 전에 탄 약물이 그대로 남아 있다. 그래서 농도를 케이지별로
    // 끌고 다니며, 물을 새로 간 방문에서만 갱신한다.
    // 같은 코호트(C14)에서 후속 배치(B7–B9)가 옛 케이지 번호를 재사용해도 농도가 이어지지 않도록
    // C14+는 배치까지 붙여 구분한다 (2026-12-27 점검).
    const iaRatById = Object.fromEntries(iaRats.map(r => [r.ratId, r]));
    const iaBatchSize = Number((iaConfig && iaConfig.housing && iaConfig.housing.batchSize) || 12);
    const iaBatchOfRow = r => {
        if (!(Number(iaCohort) >= 14) || typeof getBatchNo !== 'function') return '';
        const bs = [...new Set((r.ratIds || []).map(id => getBatchNo(iaRatById[id], iaBatchSize)).filter(Boolean))];
        return bs.length ? 'B' + bs[0] : '';
    };
    const concByCage = {};
    iaRows.forEach(r => {                  // iaRows는 시간순 정렬됨
        const c = String(r.cageId);
        const b = iaBatchOfRow(r);
        const ck = b ? `${c}|${b}` : c;
        r.__conc = concByCage[ck] || 0;    // 이 구간에 마신 물의 농도 (mg/mL)
        const kept = (r.noWater !== undefined && r.noWater !== null) ? !!r.noWater : !!r.noRefill;
        if (!kept && Number(r.waterGiven) > 0) {
            // waterGiven은 물 + 원액 총량 (fillWater가 있는 기록부터). 옛 기록은 물만이라 원액을 더한다.
            const totalVol = (typeof r.fillWater === 'number')
                ? Number(r.waterGiven)
                : Number(r.waterGiven) + (Number(r.doseCc) || 0);
            concByCage[ck] = (Number(r.doseMg) || 0) / totalVol;
        }
    });

    // 군별로 케이지 평균(일수 가중)을 낸 뒤, 그 케이지 값들로 통계 (n = 케이지 수)
    // 평일 1일 구간과 주말 3일·연휴 4일 구간이 같은 무게가 되지 않도록 물·사료·BAPN·NaCl도 모두 일수 가중 (2026-12-27)
    const byGroup = {};
    usable.forEach(r => {
        const g = iaGroupOf(r);
        byGroup[g] = byGroup[g] || {};
        const c = String(r.cageId);
        const b = iaBatchOfRow(r);
        const ck = b ? `${c}|${b}` : c;
        const cur = byGroup[g][ck] = byGroup[g][ck] || {
            wS: 0, wD: 0, fS: 0, fD: 0, metS: 0, metD: 0, bapnS: 0, bapnD: 0, naclS: 0, naclD: 0
        };
        const wDays = (Number(r.animalDays) > 0 && Number(r.ratCount) > 0) ? r.animalDays / r.ratCount : 1;
        const fsp = typeof feedFoodSpan === 'function' ? feedFoodSpan(r) : { animalDays: r.animalDays };
        const fDays = (Number(fsp.animalDays) > 0 && Number(r.ratCount) > 0) ? fsp.animalDays / r.ratCount : wDays;

        cur.wS += r.waterPerCapita * wDays; cur.wD += wDays;
        if (typeof r.foodPerCapita === 'number') { cur.fS += r.foodPerCapita * fDays; cur.fD += fDays; }

        // 메트포민: 실제로 마신 물 × 구간 시작 시점의 물통 농도 ÷ 케이지 총 체중
        const md = iaMetDose(r);
        if (md !== null && wDays > 0) { cur.metS += md * wDays; cur.metD += wDays; }

        // 사료 속 물질 — 그 구간에 실제로 들어가 있던 규칙만 (global.js doseRuleOnDate).
        // C14 G3처럼 고염식이 중단된 뒤 구간은 건너뛰지 않고 0 mg/kg/일로 반영해 중단 효과가 정확히 드러나게 한다 (2026-12-27).
        const rowRats = iaRats.filter(x => (r.ratIds || []).includes(x.ratId));
        const mid = feedRowMidDate(r);
        const foodRules = (iaConfig && iaConfig.dosing || [])
            .filter(d => d.medium === 'food' && (d.groups || []).includes(g) && Number(d.value) > 0);
        foodRules.filter(d => /BAPN/i.test(d.substance || '')).forEach(d => {
            if (rowRats.length && mid && !doseRuleOnDate(d, rowRats, mid)) return;
            const v = iaFoodDose(r, foodRuleMgPerG(d));   // % → mg/g (염은 free base 환산)
            if (v !== null) { cur.bapnS += v * fDays; cur.bapnD += fDays; }
        });
        const naclRules = foodRules.filter(d => /NaCl|염/i.test(d.substance || ''));
        if (naclRules.length && typeof r.foodPerCapita === 'number') {
            const activeNacl = naclRules.find(d => !(rowRats.length && mid) || doseRuleOnDate(d, rowRats, mid));
            if (activeNacl) {
                const v = iaFoodDose(r, foodRuleMgPerG(activeNacl));
                if (v !== null) { cur.naclS += v * fDays; cur.naclD += fDays; }
            } else if (rowRats.length && mid && typeof doseRuleWindow === 'function') {
                const ended = naclRules.some(d => { const e = doseRuleWindow(d, rowRats).end; return e && mid >= e; });
                if (ended) cur.naclD += fDays;   // 고염식 중단 이후: 0 mg/kg/일
            }
        }
    });

    const groupKeys = Object.keys(byGroup).sort();
    const keyMap = { water: ['wS', 'wD'], food: ['fS', 'fD'], met: ['metS', 'metD'], bapn: ['bapnS', 'bapnD'], nacl: ['naclS', 'naclD'] };
    const cageMean = (obj, key) => {
        const [sk, dk] = keyMap[key];
        const vals = Object.values(obj).map(c => c[dk] > 0 ? c[sk] / c[dk] : null).filter(v => v !== null);
        return iaStat(vals);
    };

    // 값이 하나도 없는 열(C14엔 NaCl이 없을 수 있다 등)은 아예 그리지 않는다
    const stats = groupKeys.map(g => {
        const cages = byGroup[g];
        return { g, nCages: Object.keys(cages).length, w: cageMean(cages, 'water'), f: cageMean(cages, 'food'),
                 m: cageMean(cages, 'met'), b: cageMean(cages, 'bapn'), s: cageMean(cages, 'nacl') };
    });
    const COLS = [
        { k: 'w', name: '물', unit: 'mL/마리·일', d: 0 },
        { k: 'f', name: '사료', unit: 'g/마리·일', d: 1 },
        { k: 'm', name: 'Metformin', unit: 'mg/kg·일', d: 0 },
        { k: 'b', name: 'BAPN', unit: 'mg/kg·일 (free base)', d: 1 },
        { k: 's', name: 'NaCl', unit: 'mg/kg·일', d: 0 }
    ].filter(c => stats.some(x => x[c.k]));
    const headHtml = `<th>군</th>` + COLS.map(c => `<th>${c.name}<span class="ia-unit">${c.unit}</span></th>`).join('');
    const rowsHtml = stats.map(x => `<tr>
            <td>${iaKey(x.g)}<b>${iaGroupName(x.g)}</b><span class="ia-sub">${x.g} · 케이지 ${x.nCages}</span></td>
            ${COLS.map(c => `<td class="mono">${iaCell(x[c.k], c.d, x.nCages)}</td>`).join('')}
        </tr>`).join('');

    // 목표 대비 도달률 — 물 투약 규칙이 군마다 따로 있으므로(C14 G2 메트포민 · G3 고염식 중단 + 메트포민)
    // 규칙 하나만 찾으면 나머지 군의 도달률이 표시되지 않는다. 군별로 규칙을 매칭한다.
    const waterRules = ((iaConfig && iaConfig.dosing) || []).filter(d => d.medium === 'water');
    const metRule = waterRules[0] || null;   // 문장 생성 등에서 대표로 쓰는 규칙
    let achievedHtml = '';
    if (waterRules.length) {
        const parts = groupKeys.map(g => {
            const rule = waterRules.find(d => (d.groups || []).includes(g));
            if (!rule) return null;
            const m = cageMean(byGroup[g], 'met');
            if (!m) return null;
            const pct = (m.mean / Number(rule.value)) * 100;
            const off = Math.abs(pct - 100) > 15;
            return `<div class="ia-hit">
                <span>${iaKey(g)}${iaGroupName(g)}</span>
                <span><b class="mono" style="color:${off ? 'var(--red)' : 'var(--ink)'};">${m.mean.toFixed(0)}</b>
                <span class="ia-sub-inline"> / 목표 ${rule.value} mg/kg·일 · <span class="mono">${pct.toFixed(0)}%</span></span></span>
            </div>`;
        }).filter(Boolean).join('');
        if (parts) achievedHtml = `
        <div class="card">
            <h4 class="ia-title">${waterRules[0].substance} 목표 대비 실제 도달</h4>
            ${parts}
            <p class="ia-note">마신 물의 양으로 역산한 일수 가중 평균. 목표에서 15% 넘게 벗어나면 빨강.</p>
            <div style="height:230px; margin-top:10px;"><canvas id="ia-met-chart"></canvas></div>
            <p class="ia-note">선은 군의 케이지 평균, 옅은 띠는 그날 케이지들의 최소~최대(넓으면 케이지마다 들어간 양이 달랐다는 뜻).</p>
        </div>`;
    }

    body.innerHTML = `
    <div class="card">
        <h4 class="ia-title">군별 요약</h4>
        <div style="overflow-x:auto;">
        <table class="ia-table">
            <thead><tr>${headHtml}</tr></thead>
            <tbody>${rowsHtml}</tbody>
        </table>
        </div>
        <p class="ia-note">평균 ± 표준편차, n = 케이지 수(모든 항목 일수 가중 케이지 평균 → 군 통계 · 고염식 중단 이후 NaCl은 0으로 반영).
            구간 ${iaRows.length}개 중 <span class="mono">${usable.length}</span>개 사용${excluded ? ` · <span class="mono">${excluded}</span>개 제외 (${iaExcludeReasons()})` : ''}.</p>
    </div>

    ${achievedHtml}

    ${iaCageTable(usable)}`;

    // 표를 그린 뒤에 캔버스가 생기므로 그래프는 여기서 그린다
    iaDrawMetGroupChart(usable);
    if (iaCageSel) iaSelectCage(iaCageSel);
}

// ---------- 메트포민(물 투약) 그래프 ----------
// 물·사료와 같은 그림에 겹치면 세로축이 셋이 되어 못 읽는다.
// 그래서 군 단위는 이 카드에, 케이지 단위는 케이지 그래프 아래에 따로 그린다.
let iaMetChart = null;
// 가로축 날짜는 월/일만, 눕히지 않고 겹치면 건너뛴다
const IA_DATE_TICKS = { font: { size: 10 }, maxRotation: 0, autoSkip: true, autoSkipPadding: 10,
    callback: function (v) { return String(this.getLabelForValue(v)).slice(5).replace('-', '/'); } };

// 이 군에 적용되는 물 투약 규칙
function iaWaterRuleOf(gkey) {
    return ((iaConfig && iaConfig.dosing) || [])
        .find(d => d.medium === 'water' && (d.groups || []).includes(gkey) && Number(d.value) > 0) || null;
}

function iaDrawMetGroupChart(usable) {
    const cv = document.getElementById('ia-met-chart');
    if (!cv || typeof Chart === 'undefined') return;
    if (iaMetChart) { iaMetChart.destroy(); iaMetChart = null; }

    // 군 → 날짜 → 그날 케이지들의 도달 용량
    const byGroup = {};
    usable.forEach(r => {
        const md = iaMetDose(r);
        if (md === null) return;
        const g = iaGroupOf(r);
        byGroup[g] = byGroup[g] || {};
        (byGroup[g][r.dateStr] = byGroup[g][r.dateStr] || []).push(md);
    });
    const groups = Object.keys(byGroup).sort();
    if (!groups.length) { cv.parentElement.style.display = 'none'; return; }

    const labels = [...new Set(usable.map(r => r.dateStr))].sort()
        .filter(d => groups.some(g => byGroup[g][d]));
    if (labels.length < 2) { cv.parentElement.style.display = 'none'; return; }

    const datasets = [];
    let target = null;
    groups.forEach((g, i) => {
        const col = iaGroupColor(g);
        const at = d => byGroup[g][d] || null;
        const mean = labels.map(d => { const v = at(d); return v ? v.reduce((a, b) => a + b, 0) / v.length : null; });
        const hi = labels.map(d => { const v = at(d); return v && v.length > 1 ? Math.max(...v) : null; });
        const lo = labels.map(d => { const v = at(d); return v && v.length > 1 ? Math.min(...v) : null; });
        const rule = iaWaterRuleOf(g);
        if (rule && target === null) target = Number(rule.value);
        // 케이지가 둘 이상인 군만 최소~최대 띠를 깐다 (한 케이지면 선과 겹쳐 의미가 없다)
        if (hi.some(v => v !== null)) {
            datasets.push({ label: '_hi' + g, data: hi, borderColor: 'transparent',
                backgroundColor: col + '26', pointRadius: 0, fill: '+1', tension: 0.2, spanGaps: true });
            datasets.push({ label: '_lo' + g, data: lo, borderColor: 'transparent',
                backgroundColor: 'transparent', pointRadius: 0, fill: false, tension: 0.2, spanGaps: true });
        }
        datasets.push({ label: iaGroupName(g), data: mean, borderColor: col, backgroundColor: col,
            borderWidth: 2, pointRadius: 3, tension: 0.2, spanGaps: true });
    });
    if (target) datasets.push({ label: `목표 ${target}`, data: labels.map(() => target),
        borderColor: '#5B5F66', borderDash: [6, 4], borderWidth: 1.5, pointRadius: 0, fill: false });

    cv.parentElement.style.display = '';
    iaMetChart = new Chart(cv.getContext('2d'), {
        type: 'line',
        data: { labels, datasets },
        options: {
            responsive: true, maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { labels: { boxWidth: 12, font: { size: 11 },
                                    filter: it => !String(it.text).startsWith('_') } },
                tooltip: { filter: it => !String(it.dataset.label).startsWith('_'),
                           callbacks: { afterBody: items => {
                               const d = labels[items[0].dataIndex];
                               return groups.map(g => {
                                   const v = byGroup[g][d];
                                   return v ? `${iaGroupName(g)} 케이지 ${v.length}개` : null;
                               }).filter(Boolean).join(' · ');
                           } } }
            },
            scales: {
                y: { beginAtZero: true, title: { display: true, text: 'mg/kg·일' },
                     grid: { color: '#f0f0f0' } },
                x: { grid: { display: false }, ticks: IA_DATE_TICKS }
            }
        }
    });
}

function iaExcludeReasons() {
    const counts = {};
    iaRows.filter(r => !iaUsable(r)).forEach(r => {
        const fl = (r.flags || []);
        if (fl.length) fl.forEach(f => counts[f] = (counts[f] || 0) + 1);
        else counts['첫 기록 또는 섭취량 미계산'] = (counts['첫 기록 또는 섭취량 미계산'] || 0) + 1;
    });
    return Object.entries(counts).map(([k, v]) => `${k} ${v}건`).join(' · ');
}

function iaCageTable(usable) {
    const byCage = {};
    usable.forEach(r => {
        const c = String(r.cageId);
        byCage[c] = byCage[c] || [];
        byCage[c].push(r);
    });
    const keys = Object.keys(byCage).sort((a, b) => Number(a) - Number(b));
    if (!keys.length) return '';

    iaByCage = byCage;      // 그래프에서 다시 쓴다

    // 그래프는 제외 구간도 회색 점으로 그린다 — 값이 있으면 가로축에는 있어야
    // "그날 기록이 없었다"와 "있었지만 뺐다"가 구분된다. 통계에는 여전히 안 들어간다.
    iaAllByCage = {};
    iaRows.forEach(r => {
        if (typeof r.waterPerCapita !== 'number') return;
        const c = String(r.cageId);
        (iaAllByCage[c] = iaAllByCage[c] || []).push(r);
    });

    // 케이지끼리 눈으로 비교할 수 있게 세로축을 하나로 통일한다.
    // 가장 큰 케이지에 맞추고 10% 여유를 준 뒤 보기 좋은 눈금으로 올린다.
    // 제외 구간 값도 보이게 넣되, 누수 같은 터무니없는 값 하나가 모든 케이지의
    // 눈금을 납작하게 만들지 않도록 사용 구간 최대의 2배까지만 따라간다.
    const round = (v, step) => Math.max(step, Math.ceil(v * 1.1 / step) * step);
    let wMax = 0, fMax = 0, mMax = 0, wOut = 0, fOut = 0, mOut = 0;
    usable.forEach(r => {
        if (typeof r.waterPerCapita === 'number') wMax = Math.max(wMax, r.waterPerCapita);
        if (typeof r.foodPerCapita === 'number') fMax = Math.max(fMax, r.foodPerCapita);
        const md = iaMetDose(r); if (md !== null) mMax = Math.max(mMax, md);
    });
    iaRows.filter(r => !iaUsable(r)).forEach(r => {
        if (typeof r.waterPerCapita === 'number') wOut = Math.max(wOut, r.waterPerCapita);
        if (typeof r.foodPerCapita === 'number') fOut = Math.max(fOut, r.foodPerCapita);
        const md = iaMetDose(r); if (md !== null) mOut = Math.max(mOut, md);
    });
    wMax = Math.max(wMax, Math.min(wOut, wMax * 2));
    fMax = Math.max(fMax, Math.min(fOut, fMax * 2));
    mMax = Math.max(mMax, Math.min(mOut, mMax * 2));
    iaYMax = { water: round(wMax, 10), food: round(fMax, 5), met: round(mMax, 50) };

    // 케이지가 36개까지 늘어나므로 목록을 펼쳐 보는 대신 드롭다운으로 하나를 골라 본다.
    // 드롭다운 항목과 선택한 케이지 패널이 같은 요약을 쓴다.
    iaCageSum = {};
    keys.forEach(c => {
        const list = byCage[c];
        const g = iaGroupOf(list[list.length - 1]);   // 가장 최근 기록의 군 — 첫 기록은 C14에서 배정 전 G0다 (2026-10-26)
        const doses = list.map(iaMetDose).filter(v => v !== null);   // list는 시간순 → 마지막이 최근
        // 누적 평균 = 일수 가중(평일 1일 · 주말 3일) — 군별 요약표 · 아래 그래프의 붉은 선과 같은 값.
        // 예전 패널은 구간 단순 평균이라 같은 케이지가 표(201)와 패널(212)에서 다르게 나왔다.
        let mS = 0, mD = 0;
        list.forEach(r => { const md = iaMetDose(r), dd = r.animalDays / (r.ratCount || 1); if (md !== null && dd > 0) { mS += md * dd; mD += dd; } });
        // '최근'은 마지막 계산 가능 구간 하나다. 며칠짜리인지 화면만 봐서는 알 수 없어
        // (주말이면 3일 치) 구간의 끝 날짜를 같이 적는다.
        let latestRow = null;
        for (let i = list.length - 1; i >= 0; i--) {
            if (iaMetDose(list[i]) !== null) { latestRow = list[i]; break; }
        }
        iaCageSum[c] = {
            g, n: list.length,
            w: iaStat(list.map(r => r.waterPerCapita)),
            f: iaStat(list.map(r => r.foodPerCapita).filter(v => typeof v === 'number')),
            m: iaStat(doses), mCum: mD > 0 ? mS / mD : null, nDose: doses.length,
            latest: doses.length ? doses[doses.length - 1] : null,
            latestLabel: latestRow && latestRow.dateStr
                ? `~${String(latestRow.dateStr).slice(5).replace('-', '/')}` : '최근',
            rule: iaWaterRuleOf(g)
        };
    });
    iaCageKeys = keys;
    // 처음엔 투약 중인 케이지 중 첫 번째를, 없으면 첫 케이지를 연다
    if (!iaCageSel || !keys.includes(iaCageSel))
        iaCageSel = keys.find(c => iaCageSum[c].latest !== null) || keys[0];

    const opt = c => { const s = iaCageSum[c];
        return `<option value="${c}" ${c === iaCageSel ? 'selected' : ''}>${c}번${s.latest !== null
            ? ` · 메트포민 ${s.latest.toFixed(0)}` : ''} · 물 ${s.w ? s.w.mean.toFixed(0) : '-'}</option>`; };
    // 군이 둘 이상이면 군별로 묶는다 (C14: G1 대조 · G2 메트포민 · G3 고염식 중단 + 메트포민)
    const groups = [...new Set(keys.map(c => iaCageSum[c].g))].sort();
    const options = groups.length > 1
        ? groups.map(g => `<optgroup label="${iaGroupName(g)}">${keys.filter(c => iaCageSum[c].g === g).map(opt).join('')}</optgroup>`).join('')
        : keys.map(opt).join('');
    const quiet = 'background:var(--paper); color:var(--ink); outline:1px solid var(--rule); padding:6px 10px;';

    return `
    <div class="card">
        <div class="ia-cagehead">
            <h4 style="margin:0; color:var(--ink);">케이지별</h4>
            <div style="display:flex; align-items:center; gap:6px;">
                <button class="btn-small" onclick="iaStepCage(-1)" aria-label="이전 케이지" style="${quiet}">◀</button>
                <select id="ia-cage-sel" onchange="iaSelectCage(this.value)" aria-label="케이지 선택"
                        style="padding:7px 8px; border:1px solid #C9C5B8; border-radius:2px; min-width:210px;">${options}</select>
                <button class="btn-small" onclick="iaStepCage(1)" aria-label="다음 케이지" style="${quiet}">▶</button>
            </div>
        </div>
        <div id="ia-cage-panel"></div>
    </div>`;
}

// 드롭다운에서 고른 케이지의 요약과 그래프를 그린다
function iaSelectCage(cageId) {
    const c = String(cageId);
    const s = iaCageSum[c];
    const panel = document.getElementById('ia-cage-panel');
    if (!s || !panel) return;
    iaCageSel = c;
    const sel = document.getElementById('ia-cage-sel');
    if (sel && sel.value !== c) sel.value = c;
    Object.keys(iaCharts).forEach(k => { iaCharts[k].destroy(); delete iaCharts[k]; });

    // 평균 ± 표준편차는 초기 사고 구간(과다·미달)이 섞여 폭만 커 보이고,
    // 지금 잘 맞고 있는지는 최근 구간이 말해준다. 그래서 메트포민은 최근값을 크게 보인다.
    const pct = (s.latest !== null && s.rule) ? s.latest / Number(s.rule.value) : null;
    // 숫자 상자 네 개 대신 한 줄 기록 (값 · 단위 · 보조) — 그래프가 주인공이다
    const stat = (label, val, sub, text) => `<div class="ia-stat"><span class="ia-stat-l">${label}</span><span class="${text ? '' : 'mono '}ia-stat-v">${val}</span>${sub ? `<span class="ia-stat-s">${sub}</span>` : ''}</div>`;
    const off = pct !== null && Math.abs(pct - 1) > 0.15;
    panel.innerHTML = `
        <div class="ia-stats">
            ${stat('군', `${iaKey(s.g)}${iaGroupName(s.g)}`, `${s.n}구간`, true)}
            ${stat('물 mL/마리·일', iaFmt(s.w, 0), '')}
            ${stat('사료 g/마리·일', s.f ? iaFmt(s.f, 1) : '-', '')}
            ${s.latest !== null ? stat(`메트포민 ${s.latestLabel}`,
                `<span style="color:${off ? 'var(--red)' : 'var(--ink)'}">${s.latest.toFixed(0)}</span>${pct !== null ? ` <span class="ia-stat-s">${(pct * 100).toFixed(0)}%</span>` : ''}`,
                `mg/kg·일 · 누적 평균 ${s.mCum !== null ? s.mCum.toFixed(0) : '-'} · ${s.nDose}구간`) : ''}
        </div>
        <div style="height:230px;"><canvas id="ia-chart-${c}"></canvas></div>
        <div style="height:175px; margin-top:14px;"><canvas id="ia-chartmet-${c}"></canvas></div>
        <p class="ia-note">속빈 회색 점 = 계산에서 뺀 구간. 세로축은 모든 케이지가 같은 눈금.
            위 점선 = 고염식 · BAPN · 메트포민 시작 · 전환, 아래 점선 = 케이지 구성 변동.
            아래 그림의 <b>붉은 선은 투약 시작 이후 누적 평균</b>(일수 가중) — 이 선이 목표에 붙으면 받은 총량이 맞은 것.</p>`;
    iaDrawChart(c);
}

function iaStepCage(delta) {
    const n = iaCageKeys.length;
    if (!n) return;
    const i = iaCageKeys.indexOf(iaCageSel);
    iaSelectCage(iaCageKeys[((i < 0 ? 0 : i) + delta + n) % n]);
}

// 이 케이지에 고염식·BAPN·메트포민이 언제부터 들어갔는지.
// 개체의 기준일(OVX·결찰) + 코호트 설정의 오프셋으로 계산한다.
function iaCageEvents(cageId) {
    if (!iaConfig || !iaConfig.dosing) return [];
    const rows = iaByCage[cageId] || [];
    if (!rows.length) return [];

    const ids = new Set();
    rows.forEach(r => (r.ratIds || []).forEach(x => ids.add(x)));
    const mine = iaRats.filter(r => ids.has(r.ratId));
    if (!mine.length) return [];

    const gkey = iaGroupOf(rows[rows.length - 1]);   // 가장 최근 기록의 군 (C14 첫 기록은 G0)
    const dOf = v => !v ? null : (typeof v === 'string' ? v.slice(0, 10)
        : (v.toDate ? new Date(v.toDate().getTime() - v.toDate().getTimezoneOffset() * 60000)
            .toISOString().slice(0, 10) : null));
    const shift = (ds, n) => {
        const d = new Date(ds + 'T00:00:00'); d.setDate(d.getDate() + (Number(n) || 0));
        return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    };

    const COLOR = { NaCl: '#7b5aa6', BAPN: '#b8860b', Metformin: '#00697a' };
    const out = [];
    iaConfig.dosing.forEach(rule => {
        if (!(rule.groups || []).includes(gkey)) return;
        let start = null;
        mine.forEach(r => {
            const base = dOf(rule.startAnchor === 'ovx' ? r.ovxDate
                       : rule.startAnchor === 'arrival' ? r.arrivalDate : r.surgeryDate);
            if (!base) return;
            const d = shift(base, rule.startOffset);
            if (!start || d < start) start = d;
        });
        if (start) out.push({ date: start, label: rule.substance,
                              color: COLOR[rule.substance] || '#5B5F66' });
        // 끝나는 규칙도 표시 — C14 G3 고염식 중단 · BAPN free base → fumarate. 사료가 끝나는 날은 「전환일」 (2026-11-05)
        if (typeof doseRuleWindow === 'function') {   // 설정의 끝 + 개체에 적은 고염식 중단일
            const end = doseRuleWindow(rule, mine).end;
            if (end) out.push({ date: end, label: /NaCl|염/i.test(rule.substance || '') ? '고염식 중단' : `${rule.substance} 끝`,
                                color: COLOR[rule.substance] || '#5B5F66', sw: rule.medium === 'food' });
        }
    });
    // 같은 날은 한 줄로 합친다 (전환일엔 사료 끝 · fumarate 시작 · 메트포민 시작이 겹친다)
    const byDate = {};
    out.forEach(e => { const g = byDate[e.date] = byDate[e.date] || { date: e.date, labels: [], color: e.color, sw: false };
        if (!g.labels.includes(e.label)) g.labels.push(e.label); g.sw = g.sw || !!e.sw; });
    return Object.values(byDate).map(g => ({ date: g.date, color: g.sw ? '#7A5C00' : g.color,
        label: (g.sw ? '전환일 · ' : '') + g.labels.filter(l => !/ 끝$/.test(l)).join(' · ') }))
        .sort((a, b) => a.date.localeCompare(b.date));
}

// 세로 눈금선을 그리는 작은 플러그인. 별도 라이브러리 없이 캔버스에 직접 그린다.
const iaEventPlugin = {
    id: 'iaEvents',
    afterDatasetsDraw(chart, args, opts) {
        const events = (opts && opts.list) || [];
        if (!events.length) return;
        const { ctx, chartArea: area, scales } = chart;
        const labels = chart.data.labels || [];
        const pts = [];
        events.forEach(ev => {
            // 측정일 사이에 낀 날짜면 두 점 사이를 비례로 나눈 자리에 세운다
            let x = null;
            const exact = labels.indexOf(ev.date);
            if (exact >= 0) x = scales.x.getPixelForValue(labels[exact]);
            else {
                const i = labels.findIndex(l => l > ev.date);
                if (i > 0) {
                    const a = scales.x.getPixelForValue(labels[i - 1]);
                    const b = scales.x.getPixelForValue(labels[i]);
                    const t0 = new Date(labels[i - 1]).getTime(), t1 = new Date(labels[i]).getTime();
                    const te = new Date(ev.date).getTime();
                    x = a + (b - a) * ((te - t0) / (t1 - t0 || 1));
                }
            }
            if (x === null || x < area.left || x > area.right) return;
            pts.push({ ev, x });
        });
        if (!pts.length) return;
        pts.sort((a, b) => a.x - b.x);

        ctx.save();
        pts.forEach(({ ev, x }) => {
            ctx.setLineDash(ev.pos === 'bottom' ? [2, 3] : [4, 3]);
            ctx.strokeStyle = ev.color; ctx.lineWidth = 1.5;
            ctx.beginPath(); ctx.moveTo(x, area.top); ctx.lineTo(x, area.bottom); ctx.stroke();
        });
        ctx.setLineDash([]);
        // 글자 자리: 투약 시작은 위에서 아래로, 케이지 구성 변동은 아래에서 위로 쌓는다.
        // 실제 폭을 재서 비어 있는 첫 줄에 — 며칠 간격 처치(OVX → 고염식)가 한 줄에 포개지던 것 (2026-11-05)
        const LINE_H = 13, PAD = 3, GAP = 6, MAX_ROWS = 6;
        ctx.font = 'bold 10px sans-serif'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
        const rowEnd = { top: [], bottom: [] };
        pts.forEach(({ ev, x }) => {
            if (!ev.label) return;
            const side = ev.pos === 'bottom' ? 'bottom' : 'top', rows = rowEnd[side];
            const w = ctx.measureText(ev.label).width + PAD * 2;
            let l = x + 1;
            if (l + w > area.right) l = Math.max(area.left, x - 1 - w);   // 오른쪽에 자리가 없으면 선 왼쪽에
            let row = rows.findIndex(e => e <= l);
            if (row < 0) {
                if (rows.length < MAX_ROWS) { row = rows.length; rows.push(-1e9); }
                else row = rows.indexOf(Math.min(...rows));
            }
            rows[row] = Math.max(rows[row], l + w + GAP);
            const y = side === 'bottom' ? area.bottom - 2 - (row + 1) * LINE_H : area.top + 2 + row * LINE_H;
            ctx.fillStyle = 'rgba(255,255,255,0.85)';
            ctx.fillRect(l, y, w, LINE_H - 1);
            ctx.fillStyle = ev.color;
            ctx.fillText(ev.label, l + PAD, y + (LINE_H - 1) / 2);
        });
        ctx.restore();
    }
};

function iaDrawChart(cageId) {
    // 제외 구간까지 전부 가로축에 올린다. 통계에 쓴 값은 선으로 잇고,
    // 뺀 값은 회색 속빈 점으로만 찍는다 — 선은 그 날을 건너뛰어 이어진다.
    const list = (iaAllByCage[cageId] || iaByCage[cageId] || []).slice()
        .sort((a, b) => String(a.dateStr).localeCompare(String(b.dateStr)));
    const cv = document.getElementById('ia-chart-' + cageId);
    if (!cv || !list.length || typeof Chart === 'undefined') return;
    if (iaCharts[cageId]) iaCharts[cageId].destroy();

    const labels = list.map(r => r.dateStr);
    const used = list.map(iaUsable);
    const hasFood = r => typeof r.foodPerCapita === 'number';
    const water    = list.map((r, i) =>  used[i] ? r.waterPerCapita : null);
    const waterOut = list.map((r, i) => !used[i] ? r.waterPerCapita : null);
    const food     = list.map((r, i) =>  used[i] && hasFood(r) ? r.foodPerCapita : null);
    const foodOut  = list.map((r, i) => !used[i] && hasFood(r) ? r.foodPerCapita : null);
    const anyOut = waterOut.some(v => v !== null);

    const events = iaCageEvents(cageId);
    // 케이지 구성이 바뀐 날(재실변동 · 사망발생)도 세로선으로 — 그 앞뒤는 같은 케이지가 아니다
    list.forEach(r => {
        const fl = r.flags || [];
        if (fl.includes('재실변동')) events.push({ date: r.dateStr, label: '재실변동', color: '#5B5F66', pos: 'bottom' });
        else if (fl.includes('사망발생')) events.push({ date: r.dateStr, label: '사망', color: '#5B5F66', pos: 'bottom' });
    });
    events.sort((a, b) => a.date.localeCompare(b.date));

    const OUT = { showLine: false, pointRadius: 4, pointBorderWidth: 1.5,
                  borderColor: '#9B9689', backgroundColor: '#FAF9F5' };   // 회색 테두리 · 백지 속

    iaCharts[cageId] = new Chart(cv.getContext('2d'), {
        type: 'line',
        plugins: [iaEventPlugin],
        data: { labels, datasets: [
            { label: '물 mL/마리·일', data: water, borderColor: '#00697a',
              backgroundColor: '#00697a', tension: 0.25, yAxisID: 'y', pointRadius: 4, spanGaps: true },
            { label: '사료 g/마리·일', data: food, borderColor: '#b8860b',
              backgroundColor: '#b8860b', tension: 0.25, yAxisID: 'y1', pointRadius: 4,
              borderDash: [5, 4], spanGaps: true },
            ...(anyOut ? [
            { label: '제외 구간', data: waterOut, yAxisID: 'y',  pointStyle: 'circle', ...OUT },
            { label: '제외(사료)', data: foodOut, yAxisID: 'y1', pointStyle: 'rect',   ...OUT }
            ] : [])
        ]},
        options: {
            responsive: true, maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                iaEvents: { list: events },
                legend: { labels: { boxWidth: 12, font: { size: 11 },
                                    filter: it => it.text !== '제외(사료)' } },   // 범례엔 '제외 구간' 하나만
                tooltip: { callbacks: { afterBody: items => {
                    const r = list[items[0].dataIndex];
                    const parts = [];
                    if (!iaUsable(r)) {
                        const fl = (r.flags || []).filter(f => IA_DROP.includes(f));
                        parts.push('통계 제외' + (fl.length ? ' · ' + fl.join(', ') : ' · 섭취량 미계산'));
                    }
                    if (r.intervalHours) parts.push(`구간 ${r.intervalHours.toFixed(1)}h`);
                    if (typeof r.waterConsumed === 'number') parts.push(`섭취 ${r.waterConsumed.toFixed(1)} mL`);
                    if (r.animalDays) parts.push(`${r.animalDays.toFixed(2)} 마리·일`);
                    const md = iaMetDose(r);
                    if (md !== null) parts.push(`Metformin ${md.toFixed(0)} mg/kg/일`);
                    return parts.join(' · ');
                } } }
            },
            scales: {
                // 모든 케이지가 같은 눈금을 쓴다 — 그래야 케이지끼리 비교된다
                y:  { position: 'left',  title: { display: true, text: '물 mL/마리·일' },
                      beginAtZero: true, max: (iaYMax && iaYMax.water) || undefined,
                      grid: { color: '#f0f0f0' } },
                y1: { position: 'right', title: { display: true, text: '사료 g/마리·일' },
                      beginAtZero: true, max: (iaYMax && iaYMax.food) || undefined,
                      grid: { display: false } },
                x:  { grid: { display: false }, ticks: IA_DATE_TICKS }
            }
        }
    });

    iaDrawCageMetChart(cageId, list, labels, used, events);
}

// 케이지 하나의 도달 용량. 물·사료와 세로축이 전혀 다르므로 같은 그림에 겹치지 않고
// 바로 아래에 가로축만 맞춰 따로 그린다.
function iaDrawCageMetChart(cageId, list, labels, used, events) {
    const cv = document.getElementById('ia-chartmet-' + cageId);
    if (!cv || typeof Chart === 'undefined') return;
    const key = 'met-' + cageId;
    if (iaCharts[key]) { iaCharts[key].destroy(); delete iaCharts[key]; }

    const dose    = list.map((r, i) =>  used[i] ? iaMetDose(r) : null);
    const doseOut = list.map((r, i) => !used[i] ? iaMetDose(r) : null);
    // 투약 전 코호트·군이면 그릴 게 없다 — 빈 캔버스를 남기지 않는다
    if (!dose.some(v => v !== null) && !doseOut.some(v => v !== null)) {
        cv.parentElement.style.display = 'none';
        return;
    }
    cv.parentElement.style.display = '';

    const rule = iaWaterRuleOf(iaGroupOf(list[list.length - 1]));
    const target = rule ? Number(rule.value) : null;
    const anyOut = doseOut.some(v => v !== null);
    const OUT = { showLine: false, pointRadius: 4, pointBorderWidth: 1.5,
                  borderColor: '#9B9689', backgroundColor: '#FAF9F5' };

    // 누적 평균 — 구간 길이가 제각각이므로(평일 1일 · 주말 3일) 구간 수가 아니라 일수로 가중한다.
    // 단순 평균을 내면 하루짜리 구간과 사흘짜리 구간이 같은 무게가 되어 값이 틀어진다.
    // 이 선이 곧 "투약을 시작한 뒤 하루 평균 몇 mg/kg 을 받았나"이고, 논문에 쓸 값도 이것이다.
    // 계산에서 뺀 구간은 넣지 않는다 — 그 구간에서는 평균이 그대로 이어진다(값이 없지 떨어진 게 아니다).
    let accMg = 0, accDays = 0;
    const cum = list.map((r, i) => {
        const md = used[i] ? iaMetDose(r) : null;
        const days = r.animalDays / (r.ratCount || 1);
        if (md !== null && days > 0) { accMg += md * days; accDays += days; }
        return accDays > 0 ? accMg / accDays : null;
    });
    const cumNow = accDays > 0 ? accMg / accDays : null;

    iaCharts[key] = new Chart(cv.getContext('2d'), {
        type: 'line',
        plugins: [iaEventPlugin],
        data: { labels, datasets: [
            { label: '그 구간', data: dose, borderColor: '#00697a',
              backgroundColor: '#00697a', borderWidth: 1.5, tension: 0.25, pointRadius: 3.5, spanGaps: true },
            { label: `누적 평균${cumNow !== null ? ` (현재 ${cumNow.toFixed(0)})` : ''}`, data: cum,
              borderColor: '#c0504d', backgroundColor: '#c0504d', borderWidth: 2.6,
              pointRadius: 0, tension: 0.3, spanGaps: true },
            // 목표선은 투약이 시작된 뒤부터만 긋는다 — 투약 전 구간까지 그으면
            // 그때도 목표가 있었던 것처럼 보인다
            ...(target ? [{ label: `목표 ${target}`,
              data: labels.map((_, i) => (dose[i] !== null || doseOut[i] !== null || cum[i] !== null) ? target : null),
              borderColor: '#5B5F66', borderDash: [6, 4], borderWidth: 1.5, pointRadius: 0,
              fill: false, spanGaps: true }] : []),
            ...(anyOut ? [{ label: '제외 구간', data: doseOut, pointStyle: 'circle', ...OUT }] : [])
        ]},
        options: {
            responsive: true, maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                iaEvents: { list: events },
                legend: { labels: { boxWidth: 12, font: { size: 11 } } },
                tooltip: { callbacks: { afterBody: items => {
                    const r = list[items[0].dataIndex];
                    const parts = [];
                    if (r.doseGain > 1) parts.push(`부족분 보정 ×${Number(r.doseGain).toFixed(2)}`);
                    if (typeof r.waterConsumed === 'number') parts.push(`섭취 ${r.waterConsumed.toFixed(1)} mL`);
                    if (r.sumBW) parts.push(`총체중 ${r.sumBW} g`);
                    const d = r.animalDays / (r.ratCount || 1);
                    if (d > 0) parts.push(`${d.toFixed(1)}일치`);
                    return parts.join(' · ');
                } } }
            },
            scales: {
                // 케이지끼리 비교되게 눈금을 통일하되, 목표선이 잘리지 않게 여유를 둔다
                y: { beginAtZero: true, title: { display: true, text: '메트포민 mg/kg·일' },
                     max: Math.max((iaYMax && iaYMax.met) || 0, target ? target * 1.3 : 0) || undefined,
                     grid: { color: '#f0f0f0' } },
                x: { grid: { display: false }, ticks: IA_DATE_TICKS }
            }
        }
    });
}
