// ==========================================
// 데이터 관리 > AI 논문 추출 탭 — 논문용 CSV
//  · 간단 파일: 한 장짜리 요약 (1행 = 1마리, 사용자 지정 12열)
//  · 자세한 파일: 통계 프로그램·엑셀에 바로 넣는 표 (최대 9개, 기록이 있는 표만 내려받음)
//      개체표(1행 = 1마리 · 배치·배정케이지·유도/처치기 노출 포함) · 병변표 · 측정표 · MR표
//      + 혈액검사표 · 급여표(cageFeeding) · 재실표(ratHousing) · 군배정표(groupAssignments) · 데일리표(dailyLogs)
//  · 모든 표에 cohort·group·ratId가 있어 서로 붙일(join) 수 있다. C14+ 빈 group은 G0, 옛 코호트는 G1
//  · POD는 수술일 기준으로 다시 계산한다. 옛 코호트의 timepoint 라벨(D0 = OVX 등)을 믿지 않기 위해서
// ==========================================
let pcRats = null;   // 추출 직전에 새로 불러온 rats (캐시 아님 — 방금 고친 값이 빠지면 안 된다)

async function initPaperCsv() {
    const box = document.getElementById('pc-cohorts');
    if (!box || box.dataset.ready) return;
    try {
        const rats = await getRatsWithCache();
        const cohorts = [...new Set(rats.map(r => String(r.cohort)))].sort((a, b) => Number(a) - Number(b));
        box.innerHTML = cohorts.map(c => `<label style="display:inline-flex; align-items:center; gap:4px; margin:0 12px 6px 0; cursor:pointer;">
            <input type="checkbox" class="pc-cohort" value="${pcEsc(c)}" checked> C${pcEsc(c)}</label>`).join('');
        box.dataset.ready = '1';
    } catch (e) { box.textContent = '코호트 목록을 불러오지 못했습니다: ' + e.message; }
}

function pcAll(on) { document.querySelectorAll('.pc-cohort').forEach(c => c.checked = on); }
function pcEsc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

// ---------- 공통 계산 ----------
function pcDate(v) {
    if (!v) return '';
    if (typeof v === 'string') return v.slice(0, 10);
    if (v.toDate) { const d = v.toDate(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
    return '';
}
function pcDays(from, to) {
    if (!from || !to) return '';
    const a = new Date(from + 'T00:00:00'), b = new Date(to + 'T00:00:00');
    return (isNaN(a) || isNaN(b)) ? '' : Math.round((b - a) / 864e5);
}
function pcAgeW(r, date) {
    const arr = pcDate(r.arrivalDate);
    const d = pcDays(arr, date);
    return (d === '' || !r.arrivalAge) ? '' : (Number(r.arrivalAge) + d / 7).toFixed(1);
}
// 사망일 = 발견일. 마지막 생존 확인일과 그 중간값 POD — 주말 사망이 월요일로 몰리는 편향을 분석에서 다루기 위함
function pcLastAlive(r, surg, death) {
    const la = pcDate(r.lastAliveDate);
    const p1 = pcDays(surg, la), p2 = pcDays(surg, death);
    return [la, p1, (p1 !== '' && p2 !== '') ? ((p1 + p2) / 2).toFixed(1) : ''];
}
function pcCod(r) { return r.cod || (r.codFull && typeof extractLegacyCod === 'function' ? extractLegacyCod(r.codFull) : '') || ''; }
function pcAreMain(r) { const a = String(r.are || '').trim(); return a.startsWith('O') ? 'O' : a.startsWith('X') ? 'X' : ''; }
function pcAreCounts(r) {
    if (r.areCounts) return { macro: Number(r.areCounts.macro) || 0, micro: Number(r.areCounts.micro) || 0, unk: Number(r.areCounts.unk) || 0 };
    if (pcAreMain(r) !== 'O') return { macro: 0, micro: 0, unk: 0 };
    const a = String(r.are);   // 옛 형식 'O (micro)'
    return { macro: a.includes('macro') ? 1 : 0, micro: a.includes('micro') ? 1 : 0, unk: /macro|micro/.test(a) ? 0 : 1 };
}
function pcLoc(l) { return window.AreMap ? AreMap.locText(l) : `${l.side || ''} ${l.art && l.art !== '-' ? l.art : ''}`.trim(); }
function pcGroup(r) { return r.group ? ('G' + String(r.group).replace(/^G/, '')) : (Number(r.cohort) >= 14 ? 'G0' : 'G1'); }
function pcBatch(r, configs) {
    if (!r || !(Number(r.cohort) >= 14) || typeof getBatchNo !== 'function') return '';
    const cfg = (configs || {})[String(r.cohort)] || {};
    const bSize = Number((cfg.housing && cfg.housing.batchSize) || 12);
    const b = getBatchNo(r, bSize);
    return b ? 'B' + b : '';
}
function pcNum(v, d = 2) { return (typeof v === 'number' && isFinite(v)) ? Number(v.toFixed(d)) : ''; }

// C14+ 논문용 보조 집계: 개체별 배정 케이지·배정일·층 + 유도기/처치기 BAPN·NaCl·메트포민 노출 + 급여 구간 수
function pcAssignMap(assignDocs, housingDocs) {
    const out = {};
    (assignDocs || []).forEach(rec => {
        (rec.result || []).forEach(it => {
            (it.rats || []).forEach(x => {
                const id = x.to || x.from;
                if (!id) return;
                out[id] = { date: rec.date || '', cage: String(it.number ?? it.cageId ?? ''), stratum: it.stratum || '' };
            });
        });
    });
    // 배정 기록이 없는 개체(G0 또는 옛 코호트)는 최초 재실 케이지로 보완
    const sortedH = (housingDocs || []).slice().sort((a, b) => (a.from?.toMillis?.() || 0) - (b.from?.toMillis?.() || 0));
    sortedH.forEach(h => {
        if (!h.ratId || out[h.ratId]) return;
        out[h.ratId] = { date: '', cage: String(h.cageId ?? ''), stratum: '' };
    });
    return out;
}

function pcExposureMap(rats, configs, feedRows) {
    const out = {};
    if (!feedRows || !feedRows.length || typeof metDoseIntervals !== 'function') return out;
    const ratById = Object.fromEntries(rats.map(r => [r.ratId, r]));
    const rowsByCage = {};
    feedRows.forEach(v => {
        const c = String(v.cohort);
        let bTag = '';
        if (Number(c) >= 14 && typeof getBatchNo === 'function') {
            const bSize = Number(((configs[c] || {}).housing || {}).batchSize) || 12;
            const bs = [...new Set((v.ratIds || []).map(id => getBatchNo(ratById[id], bSize)).filter(Boolean))];
            if (bs.length) bTag = '|B' + bs[0];
        }
        const ck = `${c}|${v.cageId}${bTag}`;
        (rowsByCage[ck] = rowsByCage[ck] || []).push(v);
    });
    const drop = typeof MET_DOSE_DROP !== 'undefined' ? MET_DOSE_DROP : ['이상', '처치일', '재실변동', '사망발생'];
    const msOf = ds => new Date(ds + 'T00:00:00').getTime();
    const startMsOf = (r, rule) => {
        if (!rule) return null;
        const sub = String(rule.substance || '');
        const own = /NaCl|염/i.test(sub) ? r.naclStartDate : /BAPN/i.test(sub) ? r.bapnStartDate : rule.medium === 'water' ? r.doseStartDate : null;
        const ownD = pcDate(own);
        if (ownD) return msOf(ownD);
        const base = pcDate(rule.startAnchor === 'ovx' ? r.ovxDate : rule.startAnchor === 'arrival' ? r.arrivalDate : r.surgeryDate);
        return base && typeof doseShift === 'function' ? msOf(doseShift(base, Number(rule.startOffset) || 0)) : null;
    };

    const cageMeta = {};
    Object.entries(rowsByCage).forEach(([ck, rows]) => {
        const ids = new Set();
        rows.forEach(r => (r.ratIds || []).forEach(id => { if (ratById[id]) ids.add(id); }));
        if (!ids.size) return;
        const members = [...ids].map(id => ratById[id]);
        const ref = members.find(r => pcGroup(r) !== 'G0') || members[0];
        const c = String(ref.cohort), g = pcGroup(ref);
        const rules = ((configs[c] || {}).dosing || []).filter(d => (d.groups || []).includes(g) && Number(d.value) > 0);
        const swDates = rules.filter(d => d.medium === 'food' && d.endAnchor && d.endAnchor !== 'end')
            .map(d => typeof doseRuleWindow === 'function' ? doseRuleWindow(d, members).end : null).filter(Boolean).sort();
        const swDate = swDates[0] || null;
        const phaseOf = mid => !swDate ? 'all' : (mid && mid < swDate ? 'pre' : 'post');
        const food = { bapn: [], nacl: [] };
        [['bapn', /BAPN/i], ['nacl', /NaCl|염/i]].forEach(([k, re]) => {
            const rs = rules.filter(d => d.medium === 'food' && re.test(d.substance || ''));
            if (!rs.length) return;
            const starts = members.map(r => startMsOf(r, rs[0])).filter(v => v !== null);
            if (!starts.length) return;
            const st = Math.min(...starts);
            rows.forEach(row => {
                const end = row.at?.toMillis?.() || (row.dateStr ? msOf(row.dateStr) + 43200000 : null);
                if (!end || typeof feedFoodSpan !== 'function') return;
                const fsp = feedFoodSpan(row);
                const days = fsp.animalDays / (row.ratCount || 1);
                const start = end - (fsp.hours || days * 24) * 3600000;
                if (start < st || !(days > 0)) return;
                if ((row.flags || []).some(f => drop.includes(f)) || typeof row.foodPerCapita !== 'number') return;
                const mid = typeof feedRowMidDate === 'function' ? feedRowMidDate(row) : row.dateStr;
                const timed = rs.length > 1 || rs.some(d => d.endAnchor && d.endAnchor !== 'end');
                const rule = !timed ? rs[0] : (mid && typeof doseRuleOnDate === 'function' ? rs.find(d => doseRuleOnDate(d, members, mid)) : null);
                if (rule && fsp.kgDays > 0 && fsp.animalDays > 0 && typeof foodRuleMgPerG === 'function') {
                    const dose = row.foodPerCapita * fsp.animalDays * foodRuleMgPerG(rule) / fsp.kgDays;
                    food[k].push({ dose, days, start, end, row, phase: phaseOf(mid) });
                } else if (k === 'nacl' && mid && typeof doseRuleWindow === 'function') {
                    const ended = rs.some(d => { const e = doseRuleWindow(d, members).end; return e && mid >= e; });
                    if (ended) food[k].push({ dose: 0, days, start, end, row, phase: 'post' });
                }
            });
        });
        cageMeta[ck] = { members, rows, iv: metDoseIntervals(rows), food };
    });

    const nowMs = Date.now();
    rats.forEach(r => {
        const my = Object.values(cageMeta).filter(cg => cg.members.some(x => x.ratId === r.ratId));
        if (!my.length) return;
        const deathD = pcDate(r.deathDate);
        const endMs = deathD ? msOf(deathD) + 86400000 : nowMs;
        const c = String(r.cohort), g = pcGroup(r);
        const dosing = ((configs[c] || {}).dosing || []).filter(d => (d.groups || []).includes(g) && Number(d.value) > 0);
        const wr = dosing.find(d => d.medium === 'water') || null;
        const br = dosing.find(d => d.medium === 'food' && /BAPN/i.test(d.substance || '')) || null;
        const nr = dosing.find(d => d.medium === 'food' && /NaCl|염/i.test(d.substance || '')) || null;
        const avgOver = (pts, st) => {
            if (st === null) return null;
            let s = 0, d = 0;
            pts.forEach(p => {
                if (!(p.row.ratIds || []).includes(r.ratId)) return;
                const a = Math.max(p.start, st), b = Math.min(p.end, endMs);
                if (b <= a) return;
                const w = p.days * (b - a) / (p.end - p.start);
                s += p.dose * w; d += w;
            });
            return d > 0 ? { v: s / d, d, cum: s } : null;
        };
        const wSt = startMsOf(r, wr);
        let met = null, metDays = '';
        if (wr && wSt !== null && wSt < endMs) {
            metDays = Math.round((Math.min(endMs - (deathD ? 86400000 : 0), nowMs) - wSt) / 86400000);
            met = avgOver(my.flatMap(cg => cg.iv.filter(iv => iv.usable)), wSt);
        }
        const bSt = startMsOf(r, br), nSt = startMsOf(r, nr);
        const bPts = my.flatMap(cg => cg.food.bapn), nPts = my.flatMap(cg => cg.food.nacl);
        const bAll = avgOver(bPts, bSt), bPre = avgOver(bPts.filter(p => p.phase === 'pre'), bSt), bPost = avgOver(bPts.filter(p => p.phase === 'post'), bSt);
        const nPre = avgOver(nPts.filter(p => p.phase === 'pre'), nSt), nPost = avgOver(nPts.filter(p => p.phase === 'post'), nSt);
        const nAll = avgOver(nPts, nSt);
        let used = 0, excl = 0;
        my.forEach(cg => cg.rows.forEach(row => {
            if (!(row.ratIds || []).includes(r.ratId)) return;
            const ok = typeof row.waterPerCapita === 'number' && row.waterPerCapita > 0 && !(row.flags || []).some(f => drop.includes(f));
            if (ok) used++; else excl++;
        }));
        out[r.ratId] = {
            metDays, metMean: met ? met.v : null, metCum: met ? met.cum : null,
            bapnPre: bPre ? bPre.v : (bAll ? bAll.v : null), bapnPost: bPost ? bPost.v : null, bapnCum: bAll ? bAll.cum : null,
            naclPre: nPre ? nPre.v : (nAll ? nAll.v : null), naclPost: nPost ? nPost.v : null,
            feedUsed: used, feedExcluded: excl
        };
    });
    return out;
}

// ---------- 표 생성 ----------
function pcRatsTable(rats, extras) {
    const ex = extras || {};
    const configs = ex.configs || {}, assign = ex.assign || {}, exp = ex.exposure || {};
    const head = ['cohort', 'group', 'batch', 'ratId', 'num', 'status', 'sham_or_naive',
        'assigned_date', 'assigned_cage', 'assigned_stratum',
        'arrival_date', 'arrival_age_w', 'ovx_date',
        'surgery_date', 'age_at_surgery_w', 'nacl_start_date', 'nacl_end_date', 'bapn_start_date', 'dose_start_date', 'death_date', 'pod_at_death', 'last_alive_date', 'pod_last_alive', 'pod_death_mid', 'age_at_death_w',
        'cod', 'cod_secondary', 'are', 'are_lesions', 'are_macro', 'are_micro', 'are_unknown', 'are_sites',
        'sample_type', 'sample_date', 'sample_memo', 'blood_tests',
        'metformin_days', 'metformin_mean_mgkgday', 'metformin_cum_mgkg',
        'bapn_pre_mgkgday', 'bapn_post_mgkgday', 'bapn_cum_mgkg',
        'nacl_pre_mgkgday', 'nacl_post_mgkgday', 'feeding_used', 'feeding_excluded', 'memo'];
    const rows = rats.map(r => {
        const surg = pcDate(r.surgeryDate), death = pcDate(r.deathDate), c = pcAreCounts(r);
        const list = Array.isArray(r.areList) ? r.areList : [];
        const a = assign[r.ratId] || {}, e = exp[r.ratId] || {};
        return [r.cohort, pcGroup(r), pcBatch(r, configs), r.ratId, r.num || '', r.status || '', r.isNonInduction ? 1 : 0,
            a.date || '', a.cage || '', a.stratum || '',
            pcDate(r.arrivalDate), r.arrivalAge || '', pcDate(r.ovxDate),
            surg, pcAgeW(r, surg), pcDate(r.naclStartDate), pcDate(r.naclEndDate), pcDate(r.bapnStartDate), pcDate(r.doseStartDate), death, pcDays(surg, death), ...pcLastAlive(r, surg, death), pcAgeW(r, death),
            pcCod(r), (r.codSec || []).join('; '), pcAreMain(r), c.macro + c.micro + c.unk, c.macro, c.micro, c.unk,
            list.map(l => `${l.type} ${pcLoc(l)}`).join('; '),
            r.sampleType || '', pcDate(r.sampleDate), r.sampleMemo || '',
            // 혈액검사: 「항목 수치 단위 (날짜, 튜브, 메모)」를 ; 로 이어 한 칸에 (rat_detail.js bloodTestsText)
            typeof bloodTestsText === 'function' ? bloodTestsText(r.bloodTests) : '',
            e.metDays ?? '', pcNum(e.metMean, 1), pcNum(e.metCum, 0),
            pcNum(e.bapnPre, 1), pcNum(e.bapnPost, 1), pcNum(e.bapnCum, 0),
            pcNum(e.naclPre, 0), pcNum(e.naclPost, 0), e.feedUsed ?? '', e.feedExcluded ?? '', r.generalMemo || ''];
    });
    return [head, ...rows];
}

function pcLesionTable(rats) {
    const head = ['cohort', 'group', 'ratId', 'lesion_no', 'type', 'side', 'artery', 'site', 'map_x', 'map_y', 'position',
        'cod', 'cod_secondary', 'pod_at_death'];
    const rows = [];
    rats.forEach(r => {
        if (pcAreMain(r) !== 'O') return;
        const base = [r.cohort, pcGroup(r), r.ratId];
        const tail = [pcCod(r), (r.codSec || []).join('; '), pcDays(pcDate(r.surgeryDate), pcDate(r.deathDate))];
        const list = Array.isArray(r.areList) ? r.areList : [];
        if (!list.length) {   // 위치 기록 없이 개수만 있는 옛 기록 — 개수만큼 행을 만든다
            const c = pcAreCounts(r);
            const types = [...Array(c.macro).fill('macro'), ...Array(c.micro).fill('micro'), ...Array(c.unk).fill('미확인')];
            types.forEach((t, i) => rows.push([...base, i + 1, t, '', '', '', '', '', 'no_location', ...tail]));
            return;
        }
        list.forEach((l, i) => {
            const exact = typeof l.x === 'number' && typeof l.y === 'number';
            rows.push([...base, i + 1, l.type || '', l.side || '', l.art && l.art !== '-' ? l.art : '', l.site || '',
                exact ? l.x : '', exact ? l.y : '', exact ? 'marked' : 'region_only', ...tail]);
        });
    });
    return [head, ...rows];
}

function pcMeasTable(rats, meas) {
    const byId = Object.fromEntries(rats.map(r => [r.ratId, r]));
    const head = ['cohort', 'group', 'ratId', 'date', 'timepoint_label', 'pod', 'age_w', 'weight_g', 'sbp', 'dbp', 'mean_bp', 'source', 'memo'];
    const rows = meas.filter(m => byId[m.ratId]).map(m => {
        const r = byId[m.ratId], d = pcDate(m.date);
        return [r.cohort, pcGroup(r), r.ratId, d, m.timepoint || '', pcDays(pcDate(r.surgeryDate), d), pcAgeW(r, d),
            m.weight ?? '', m.sbp ?? '', m.dbp ?? '', m.mean ?? '', m.source || '', m.memo || m.note || ''];
    });
    rows.sort((a, b) => String(a[2]).localeCompare(String(b[2])) || String(a[3]).localeCompare(String(b[3])));
    return [head, ...rows];
}

function pcMrTable(rats) {
    const head = ['cohort', 'group', 'ratId', 'timepoint_label', 'date', 'pod', 'age_w', 'infarct_size', 'infarct_side'];
    const rows = [];
    rats.forEach(r => (r.mrDates || []).forEach(mr => {
        const d = pcDate(mr.date);
        rows.push([r.cohort, pcGroup(r), r.ratId, mr.timepoint || '', d, pcDays(pcDate(r.surgeryDate), d), pcAgeW(r, d),
            mr.infarctSize || '', mr.infarctLoc && mr.infarctLoc !== '-' ? mr.infarctLoc : '']);
    }));
    rows.sort((a, b) => String(a[2]).localeCompare(String(b[2])) || String(a[4]).localeCompare(String(b[4])));
    return [head, ...rows];
}

function pcBloodTable(rats, configs) {
    const head = ['cohort', 'group', 'batch', 'ratId', 'date', 'time', 'pod', 'tube', 'test', 'value', 'unit', 'memo'];
    const rows = [];
    rats.forEach(r => (r.bloodTests || []).forEach(b => {
        const d = pcDate(b.date);
        rows.push([r.cohort, pcGroup(r), pcBatch(r, configs), r.ratId, d, b.time || '', pcDays(pcDate(r.surgeryDate), d),
            b.tube || '', b.test || '', b.value ?? '', b.unit || '', b.memo || '']);
    }));
    rows.sort((a, b) => String(a[3]).localeCompare(String(b[3])) || String(a[4]).localeCompare(String(b[4])));
    return [head, ...rows];
}

function pcFeedingTable(rats, configs, feedRows) {
    const ratById = Object.fromEntries(rats.map(r => [r.ratId, r]));
    const drop = typeof MET_DOSE_DROP !== 'undefined' ? MET_DOSE_DROP : ['이상', '처치일', '재실변동', '사망발생'];
    const sorted = (feedRows || []).slice().sort((a, b) => String(a.cohort).localeCompare(String(b.cohort))
        || Number(a.cageId) - Number(b.cageId) || (a.at?.toMillis?.() || 0) - (b.at?.toMillis?.() || 0));
    const concBy = {};
    const head = ['cohort', 'batch', 'group', 'cageId', 'date', 'ratIds', 'rat_count', 'interval_h', 'animal_days', 'kg_days',
        'water_consumed_ml', 'water_pc_ml_day', 'food_consumed_g', 'food_pc_g_day',
        'bottle_conc_mg_ml', 'dose_mg', 'dose_cc', 'dose_gain', 'met_dose_mgkgday', 'flags', 'usable', 'note'];
    const rows = sorted.map(r => {
        const c = String(r.cohort);
        const bSize = Number(((configs[c] || {}).housing || {}).batchSize) || 12;
        const bs = (Number(c) >= 14 && typeof getBatchNo === 'function')
            ? [...new Set((r.ratIds || []).map(id => getBatchNo(ratById[id], bSize)).filter(Boolean))] : [];
        const batch = bs.length ? 'B' + bs[0] : '';
        const ck = `${c}|${r.cageId}${batch ? '|' + batch : ''}`;
        const c0 = concBy[ck] || 0;
        const kept = (r.noWater !== undefined && r.noWater !== null) ? !!r.noWater : !!r.noRefill;
        if (!kept && Number(r.waterGiven) > 0) {
            const vol = (typeof r.fillWater === 'number') ? Number(r.waterGiven) : Number(r.waterGiven) + (Number(r.doseCc) || 0);
            concBy[ck] = vol > 0 ? (Number(r.doseMg) || 0) / vol : 0;
        }
        const kgd = typeof rowKgDays === 'function' ? rowKgDays(r) : Number(r.kgDays) || 0;
        const met = (c0 > 0 && typeof r.waterConsumed === 'number' && kgd > 0) ? (c0 * r.waterConsumed / kgd) : null;
        const usable = typeof r.waterPerCapita === 'number' && r.waterPerCapita > 0 && !(r.flags || []).some(f => drop.includes(f));
        return [r.cohort, batch, r.group || '', r.cageId ?? '', r.dateStr || '', (r.ratIds || []).join('; '),
            r.ratCount ?? '', pcNum(r.intervalHours, 2), pcNum(r.animalDays, 3), pcNum(kgd, 4),
            pcNum(r.waterConsumed, 2), pcNum(r.waterPerCapita, 2), pcNum(r.foodConsumed, 2), pcNum(r.foodPerCapita, 2),
            c0 > 0 ? Number(c0.toFixed(4)) : '', pcNum(r.doseMg, 2), pcNum(r.doseCc, 2), pcNum(r.doseGain, 2),
            pcNum(met, 2), (r.flags || []).join('; '), usable ? 1 : 0, r.note || ''];
    });
    return [head, ...rows];
}

function pcHousingTable(rats, configs, housingDocs) {
    const ratById = Object.fromEntries(rats.map(r => [r.ratId, r]));
    const head = ['cohort', 'batch', 'ratId', 'cageId', 'from_date', 'to_date', 'reason'];
    const rows = (housingDocs || []).filter(h => ratById[h.ratId]).map(h => {
        const r = ratById[h.ratId];
        return [r.cohort, pcBatch(r, configs), h.ratId, h.cageId ?? '', pcDate(h.from), pcDate(h.to), h.reason || ''];
    });
    rows.sort((a, b) => String(a[2]).localeCompare(String(b[2])) || String(a[4]).localeCompare(String(b[4])));
    return [head, ...rows];
}

function pcAssignmentsTable(assignDocs) {
    const head = ['cohort', 'batch', 'date', 'by', 'cageId', 'cage_number', 'stratum', 'group', 'ratIds', 'applied'];
    const rows = [];
    (assignDocs || []).forEach(rec => (rec.result || []).forEach(it => {
        rows.push([rec.cohort || '', rec.batch ? 'B' + rec.batch : '', rec.date || '', rec.by || '',
            it.cageId ?? '', it.number ?? '', it.stratum || '', it.group || '',
            (it.rats || []).map(x => x.to || x.from).join('; '), rec.applied ? 1 : 0]);
    }));
    rows.sort((a, b) => Number(a[0]) - Number(b[0]) || String(a[1]).localeCompare(String(b[1])) || Number(a[5]) - Number(b[5]));
    return [head, ...rows];
}

function pcDailyLogsTable(rats, configs, logDocs) {
    const ratById = Object.fromEntries(rats.map(r => [r.ratId, r]));
    const head = ['cohort', 'group', 'batch', 'ratId', 'date', 'pod', 'act', 'fur', 'eye', 'total_score', 'note'];
    const rows = (logDocs || []).filter(l => ratById[l.ratId]).map(l => {
        const r = ratById[l.ratId], d = pcDate(l.date), sc = l.scores || {};
        return [r.cohort, pcGroup(r), pcBatch(r, configs), l.ratId, d, pcDays(pcDate(r.surgeryDate), d),
            sc.act ?? '', sc.fur ?? '', sc.eye ?? '', l.totalScore ?? '', l.note || ''];
    });
    rows.sort((a, b) => String(a[3]).localeCompare(String(b[3])) || String(a[4]).localeCompare(String(b[4])));
    return [head, ...rows];
}

// ---------- 투약 프로토콜 (간단 파일의 '코호트 타입') ----------
// 옛 코호트는 설정(cohortConfigs)이 없어서 코호트 메모(cohortNotes)와 논문 정리 내용을 옮겨 적은 표를 쓴다.
// 키: '코호트|그룹' 이 먼저, 없으면 '코호트'. 프로토콜이 바뀌면 여기만 고치면 된다.
// 설정에 투약 규칙이 있는 코호트(13.5 G0, 14 …)는 설정에서 자동으로 만든다.
const PC_PROTOCOLS = {
    '3':       'CCA·RA 결찰 + BAPN 0.12% (free base, 10~15번은 fumarate) + NaCl · OVX 없음',
    '4':       'OVX + CCA·RA 결찰 + BAPN fumarate 0.12% + NaCl (결찰일부터)',
    '5':       'OVX + CCA·RA 결찰 + BAPN fumarate 0.12% + NaCl (결찰일부터)',
    '6':       'OVX + CCA·RA 결찰 + BAPN fumarate 0.12% + NaCl (결찰일부터)',
    '7':       'OVX + 일반식 (결찰·BAPN 없음)',
    '7.5':     '연습용',
    '8':       '일반식 (처치 없음)',
    '9':       'OVX + CCA·RA 결찰 + BAPN free base 0.12% + NaCl (결찰일부터)',
    '10':      'OVX + CCA·RA 결찰 + BAPN free base 0.12% + NaCl (결찰일부터)',
    '11':      'OVX + CCA·RA 결찰 + BAPN free base 0.12% + NaCl (결찰일부터) · 5주령 반입',
    '12|G1':   'OVX + CCA·RA 결찰 + NaCl + BAPN 0.2% 1주 → 희생',
    '12|G2':   'OVX + CCA·RA 결찰 + NaCl + BAPN 0.2% 1주 → 고염식만 3주',
    '12|G3':   'OVX + CCA·RA 결찰 + NaCl + BAPN 0.2% 1주 → BAPN 0.05% + NaCl 3주',
    '13|G0':   'OVX + CCA·RA 결찰 + NaCl(반입 즉시) + BAPN 0.2% 연속 (POD 8~, 약 4주)',
    '13|G1':   'OVX + CCA·RA 결찰 + NaCl(반입 3일 후) + BAPN 0.2% 연속 (POD 8~, 약 4주)',
    '13.5|G1': '후임 수술 연습용 (실험 대상 아님)',
};
function pcConfigProtocol(cfg, g) {
    const rules = ((cfg && cfg.dosing) || []).filter(d => (d.groups || []).includes(g) && Number(d.value) > 0);
    if (!rules.length) return '';
    const anc = { ovx: 'OVX', ligation: '결찰', arrival: '반입' };
    const amt = d => d.medium === 'water' ? `${d.value} mg/kg/일` : `${d.value}%`;
    const at = (an, off) => `${anc[an] || '결찰'}${Number(off) ? ' +' + Number(off) + '일' : ''}`;
    // 끝나는 날도 적는다 — C14 G3의 고염식 중단(결찰 +20까지)과 BAPN free base 21일이 처치의 핵심이다 (2026-10-26 점검)
    const when = d => `${at(d.startAnchor, d.startOffset)}~${d.endAnchor && d.endAnchor !== 'end' ? at(d.endAnchor, d.endOffset) : ''}`;
    if (g === 'G0') return 'OVX + CCA·RA 결찰 + 사료 전환일 전 종료(군 배정 전) — ' + rules.map(d => `${d.substance} ${amt(d)} (${d.medium === 'water' ? '물' : '사료'}, ${when(d)})`).join(' + ');
    return 'OVX + CCA·RA 결찰 + ' + rules.map(d => `${d.substance} ${amt(d)} (${d.medium === 'water' ? '물' : '사료'}, ${when(d)})`).join(' + ');
}
function pcProtocol(r, configs) {
    const c = String(r.cohort), g = pcGroup(r);
    const base = PC_PROTOCOLS[`${c}|${g}`] || PC_PROTOCOLS[c] || pcConfigProtocol(configs[c], g);
    return [base, r.isNonInduction ? 'Sham/Naïve (결찰 안 함)' : ''].filter(Boolean).join(' · ');
}

// ---------- 간단 파일: 한 장짜리 요약 (1행 = 1마리) ----------
// 코호트 타입 = 투약 프로토콜 (위 PC_PROTOCOLS · 설정). Sham/Naïve는 따로 표시한다.
// ARE type 과 ARE위치 는 같은 순서로 ';' 로 잇는다 (n번째 type = n번째 위치).
// MRA = 찍은 MR 시점 목록 (경색이 있으면 괄호로).
function pcSimpleTable(rats, configs) {
    const head = ['동물코드명', '코호트', '코호트 타입', '수술 날짜', '수술 나이(주)', 'ARE 여부', 'ARE type', 'MRA', '얻은 샘플', '죽은 날짜', '마지막 생존확인', '죽은 나이(주)', 'ARE위치'];
    const rows = rats.map(r => {
        const surg = pcDate(r.surgeryDate), death = pcDate(r.deathDate);
        const type = pcProtocol(r, configs);
        const are = pcAreMain(r);
        const list = Array.isArray(r.areList) ? r.areList : [];
        let types = list.map(l => l.type || '');
        if (are === 'O' && !list.length) {   // 위치 없이 개수만 있는 옛 기록
            const c = pcAreCounts(r);
            types = [...Array(c.macro).fill('macro'), ...Array(c.micro).fill('micro'), ...Array(c.unk).fill('미확인')];
        }
        const mra = (r.mrDates || []).filter(m => m.date && m.timepoint !== 'Death')
            .sort((a, b) => String(a.date).localeCompare(String(b.date)))
            .map(m => m.infarctSize && m.infarctSize !== 'None' ? `${m.timepoint}(경색 ${m.infarctSize}${m.infarctLoc && m.infarctLoc !== '-' ? ' ' + m.infarctLoc : ''})` : m.timepoint)
            .join('; ');
        return [r.ratId, r.cohort, type, surg, pcAgeW(r, surg), are, are === 'O' ? types.join('; ') : '', mra,
            r.sampleType === 'Fail' ? '못함' : (r.sampleType || ''), death, pcDate(r.lastAliveDate), pcAgeW(r, death),
            are === 'O' ? list.map(pcLoc).join('; ') : ''];
    });
    return [head, ...rows];
}

// ---------- 내려받기 ----------
function pcCsv(table) {
    const q = v => { const s = String(v ?? '').replace(/\r?\n/g, ' / '); return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    return table.map(row => row.map(q).join(',')).join('\r\n');   // CRLF — 엑셀 기본 줄바꿈
}
function pcDownload(name, table) {
    // 엑셀에서 한글이 깨지지 않게 BOM(U+FEFF)을 붙인다
    const blob = new Blob([String.fromCharCode(0xFEFF) + pcCsv(table)], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// kind: 'simple' = 한 장 요약, 'full' = 자세한 표(개체·병변·측정·MR + 기록 있는 혈액·급여·재실·배정·데일리)
async function exportPaperCsv(kind) {
    const status = document.getElementById('pc-status');
    const picked = [...document.querySelectorAll('.pc-cohort:checked')].map(c => c.value);
    if (!picked.length) { status.textContent = '코호트를 하나 이상 고르세요.'; return; }
    const btns = document.querySelectorAll('.pc-btn'); btns.forEach(b => b.disabled = true);
    status.textContent = '불러오는 중...';
    try {
        const rSnap = await db.collection('rats').get();
        const rats = rSnap.docs.map(d => d.data())
            .filter(r => picked.includes(String(r.cohort)) && !r.archived)
            .sort((a, b) => (Number(a.cohort) - Number(b.cohort)) || String(a.ratId).localeCompare(String(b.ratId)));
        const tag = `C${picked.join('-')}_${getTodayStr()}`;
        const out = [];
        const pause = () => new Promise(r => setTimeout(r, 150));
        const cSnap = await db.collection('cohortConfigs').get();
        const configs = {};
        cSnap.forEach(d => { configs[d.id] = d.data(); });
        if (kind === 'simple') {
            const t = pcSimpleTable(rats, configs); pcDownload(`paper_simple_${tag}.csv`, t); out.push(`간단 파일 ${t.length - 1}마리`);
        } else {
            const ids = new Set(rats.map(r => r.ratId));
            const [mSnap, fSnaps, hSnap, aSnap, lSnap] = await Promise.all([
                db.collection('measurements').get(),
                Promise.all(picked.map(c => db.collection('cageFeeding').where('cohort', '==', String(c)).get())),
                db.collection('ratHousing').get(),
                db.collection('groupAssignments').get(),
                db.collection('dailyLogs').get()
            ]);
            const meas = mSnap.docs.map(d => d.data()).filter(m => ids.has(m.ratId));
            const feedRows = []; fSnaps.forEach(s => s.forEach(d => feedRows.push(d.data())));
            const housingDocs = hSnap.docs.map(d => d.data()).filter(h => ids.has(h.ratId));
            const assignDocs = aSnap.docs.map(d => d.data()).filter(a => picked.includes(String(a.cohort)));
            const logDocs = lSnap.docs.map(d => d.data()).filter(l => ids.has(l.ratId));

            const extras = { configs, assign: pcAssignMap(assignDocs, housingDocs), exposure: pcExposureMap(rats, configs, feedRows) };
            const downloads = [
                [`paper_rats_${tag}.csv`, pcRatsTable(rats, extras), '개체표', false],
                [`paper_lesions_${tag}.csv`, pcLesionTable(rats), '병변표', false],
                [`paper_measurements_${tag}.csv`, pcMeasTable(rats, meas), '측정표', false],
                [`paper_mr_${tag}.csv`, pcMrTable(rats), 'MR표', false],
                [`paper_blood_${tag}.csv`, pcBloodTable(rats, configs), '혈액검사표', true],
                [`paper_feeding_${tag}.csv`, pcFeedingTable(rats, configs, feedRows), '급여표', true],
                [`paper_housing_${tag}.csv`, pcHousingTable(rats, configs, housingDocs), '재실표', true],
                [`paper_assignments_${tag}.csv`, pcAssignmentsTable(assignDocs), '군배정표', true],
                [`paper_dailylogs_${tag}.csv`, pcDailyLogsTable(rats, configs, logDocs), '데일리표', true],
            ];
            for (const [fname, table, label, onlyIfNonEmpty] of downloads) {
                if (onlyIfNonEmpty && table.length <= 1) continue;
                pcDownload(fname, table);
                out.push(`${label} ${table.length - 1}행`);
                await pause();
            }
        }
        status.innerHTML = `<span style="color:var(--approve);">내려받음 — ${out.join(' · ')} (숨김 처리된 개체 제외)</span>`;
    } catch (e) {
        console.error(e);
        status.innerHTML = `<span style="color:var(--stamp);">실패: ${pcEsc(e.message)}</span>`;
    } finally { btns.forEach(b => b.disabled = false); }
}
