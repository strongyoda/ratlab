function toggleCrosshair() {
    isCrosshairEnabled = !isCrosshairEnabled;
    const buttons = document.querySelectorAll('.crosshair-toggle-btn');
    buttons.forEach(btn => {
        btn.innerHTML = isCrosshairEnabled ? '가이드선 ON' : '가이드선 OFF';
        btn.style.background = isCrosshairEnabled ? 'var(--ink)' : 'var(--paper)';
        btn.style.borderColor = isCrosshairEnabled ? 'var(--ink)' : 'var(--rule)';
        btn.style.color = isCrosshairEnabled ? 'var(--paper)' : 'var(--ink-soft)';
    });
    sharedXValue = null;
    Object.values(Chart.instances).forEach(c => c.render({duration: 0}));
}


const syncCrosshairPlugin = {
    id: 'syncCrosshair',
    afterInit: (chart) => {
        const canvas = chart.canvas;
        const moveHandler = (e) => {
            if (!isCrosshairEnabled) return;
            const rect = canvas.getBoundingClientRect();
            const x = e.clientX - rect.left;
            const y = e.clientY - rect.top;

            if (x >= chart.chartArea.left && x <= chart.chartArea.right &&
                y >= chart.chartArea.top && y <= chart.chartArea.bottom) {

                // 마우스가 위치한 곳의 실제 데이터 값을 추출하여 공유
                sharedXValue = chart.scales.x.getValueForPixel(x);
                sharedYValue = chart.scales.y.getValueForPixel(y);
                sourceSyncType = chart._syncType; // 현재 차트의 타입 저장
                activeChartId = chart.id;

                // 모든 차트 인스턴스 갱신 ( v3+ 대응 Object.values 사용 )
                Object.values(Chart.instances).forEach(instance => {
                    instance.render({duration: 0});
                });
            }
        };

        const leaveHandler = () => {
            sharedXValue = null; sharedYValue = null; sourceSyncType = null; activeChartId = null;
            Object.values(Chart.instances).forEach(instance => instance.render({duration: 0}));
        };

        canvas.addEventListener('mousemove', moveHandler);
        canvas.addEventListener('mouseleave', leaveHandler);
    },

    afterDraw: (chart) => {
        if (!isCrosshairEnabled || sharedXValue === null) return;
        const {ctx, chartArea, scales} = chart;

        // 1. 세로 가이드선 (모든 차트 공통)
        const xPix = scales.x.getPixelForValue(sharedXValue);
        if (xPix >= chartArea.left && xPix <= chartArea.right) {
            ctx.save();
            ctx.beginPath();
            ctx.setLineDash([5, 5]); ctx.lineWidth = 1; ctx.strokeStyle = '#FFB300';
            ctx.moveTo(xPix, chartArea.top); ctx.lineTo(xPix, chartArea.bottom);
            ctx.stroke();

            // X축 하단 라벨 (POD 표시)
            const xLabel = "POD " + Math.round(sharedXValue);
            ctx.font = 'bold 11px sans-serif';
            const xTW = ctx.measureText(xLabel).width;
            ctx.fillStyle = '#FFB300';
            ctx.fillRect(xPix - (xTW/2 + 5), chartArea.bottom + 2, xTW + 10, 18);
            ctx.fillStyle = '#000'; ctx.textAlign = 'center';
            ctx.fillText(xLabel, xPix, chartArea.bottom + 15);
            ctx.restore();
        }

        // 2. 가로 가이드선 (동일한 타입의 차트끼리만 동기화)
        // 혈압은 혈압끼리, 체중은 체중끼리만 가로선이 나타납니다.
        if (sharedYValue !== null && chart._syncType === sourceSyncType) {
            const yPix = scales.y.getPixelForValue(sharedYValue);
            if (yPix >= chartArea.top && yPix <= chartArea.bottom) {
                ctx.save();
                ctx.beginPath();
                ctx.setLineDash([5, 5]); ctx.lineWidth = 1; ctx.strokeStyle = '#FFB300';
                ctx.moveTo(chartArea.left, yPix); ctx.lineTo(chartArea.right, yPix);
                ctx.stroke();

                // Y축 수치 라벨 (안쪽 표시로 잘림 방지)
                const label = Math.round(sharedYValue).toString();
                ctx.font = 'bold 12px sans-serif';
                const textWidth = ctx.measureText(label).width;
                const boxWidth = textWidth + 14;
                const boxX = chartArea.right - boxWidth - 5;

                ctx.fillStyle = '#FFB300';
                ctx.fillRect(boxX, yPix - 11, boxWidth, 22);
                ctx.fillStyle = '#000'; ctx.textAlign = 'center';
                ctx.fillText(label, boxX + (boxWidth/2), yPix + 5);
                ctx.restore();
            }
        }
    }
};

// [신규] 개체 추적 플러그인: 개별점에 마우스 올리면 그 쥐의 점들을 얇은 선으로 연결
//        체중·혈압 차트가 같은 window.hoverRatId 를 공유하므로 한 곳에 올리면 양쪽 다 강조됨
const ratTrailPlugin = {
    id: 'ratTrail',
    afterEvent: (chart, args) => {
        if (typeof window.hoverRatId === 'undefined') window.hoverRatId = null;
        const e = args.event;
        if (!e) return;
        let newRid = window.hoverRatId;
        const indivDs = chart.data.datasets.find(d => d.label === 'Individual');

        if (e.type === 'mouseout' || !indivDs || indivDs.hidden) {
            newRid = null;
        } else if (e.type === 'mousemove') {
            // 팬/줌 드래그 중(버튼 눌림)에는 추적 처리 안 함 → 줌 동작 간섭 방지
            if (e.native && e.native.buttons) return;
            newRid = null;
            try {
                const els = chart.getElementsAtEventForMode(e, 'nearest', { intersect: true }, false);
                for (const el of els) {
                    const ds = chart.data.datasets[el.datasetIndex];
                    if (ds && ds.label === 'Individual') { newRid = ds.data[el.index].rid; break; }
                }
            } catch (err) { /* ignore */ }
        } else {
            return;
        }

        if (newRid !== window.hoverRatId) {
            window.hoverRatId = newRid;
            // 양쪽(체중·혈압) 차트 모두 다시 그려서 동기화
            Object.values(Chart.instances).forEach(i => i.render({ duration: 0 }));
        }
    },
    afterDatasetsDraw: (chart) => {
        const rid = window.hoverRatId;
        if (!rid) return;
        const dsIndex = chart.data.datasets.findIndex(d => d.label === 'Individual');
        if (dsIndex < 0) return;
        const ds = chart.data.datasets[dsIndex];
        if (ds.hidden) return;
        const meta = chart.getDatasetMeta(dsIndex);
        const pts = [];
        ds.data.forEach((d, i) => {
            if (d.rid === rid && meta.data[i]) pts.push({ x: meta.data[i].x, y: meta.data[i].y, raw: d });
        });
        if (pts.length === 0) return;
        pts.sort((a, b) => a.x - b.x);

        const { ctx, chartArea } = chart;
        const color = (chart._syncType === 'sbp') ? '#d32f2f' : '#00796b';
        ctx.save();
        // 추적선 (얇게)
        ctx.beginPath();
        ctx.lineWidth = 1.8;
        ctx.strokeStyle = color;
        ctx.setLineDash([]);
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k].x, pts[k].y);
        ctx.stroke();
        // 점 강조
        ctx.fillStyle = color;
        pts.forEach(pt => { ctx.beginPath(); ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2); ctx.fill();
                            ctx.beginPath(); ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2); ctx.lineWidth=1.5; ctx.strokeStyle='#fff'; ctx.stroke(); });
        // 쥐 ID 라벨 (마지막 점 옆, 차트 영역 안쪽으로)
        const last = pts[pts.length - 1];
        ctx.font = 'bold 12px sans-serif';
        const tw = ctx.measureText(rid).width;
        let lx = last.x + 8;
        if (lx + tw + 8 > chartArea.right) lx = last.x - tw - 12;
        const ly = Math.max(chartArea.top + 12, last.y - 8);
        ctx.fillStyle = color;
        ctx.fillRect(lx - 3, ly - 12, tw + 6, 16);
        ctx.fillStyle = '#fff'; ctx.textAlign = 'left';
        ctx.fillText(rid, lx, ly);
        ctx.restore();
    }
};

// 개별 데이터(Scatter 점) On/Off 토글 함수
function toggleIndividual() {
    isIndividualVisible = !isIndividualVisible;
    const buttons = document.querySelectorAll('.indiv-toggle-btn');
    buttons.forEach(btn => {
        btn.innerHTML = isIndividualVisible ? '개별점 ON' : '개별점 OFF';
        btn.style.background = isIndividualVisible ? 'var(--ink)' : 'var(--paper)';
        btn.style.borderColor = isIndividualVisible ? 'var(--ink)' : 'var(--rule)';
        btn.style.color = isIndividualVisible ? 'var(--paper)' : 'var(--ink-soft)';
    });

    // 모든 차트의 개별 데이터(scatter) 데이터셋 숨기기/보이기
    Object.values(Chart.instances).forEach(chart => {
        chart.data.datasets.forEach(ds => {
            // 데이터셋 라벨이나 타입을 확인하여 개별 데이터만 제어
            if (ds.type === 'scatter' || ds.label === 'Individual' || ds.label === 'Distribution') {
                ds.hidden = !isIndividualVisible;
            }
        });
        chart.update('none'); // 애니메이션 없이 즉시 반영
    });
}

// focusId: 랫드 상세에서 「← 랫드 명부」로 돌아올 때 그 개체 칸으로 스크롤하고 잠깐 표시한다
async function loadDashboard(focusId = null) {
    try {
        const ratsData = await getRatsWithCache();

        if(ratsData.length === 0) { document.getElementById('dash-container').innerHTML = "<p>데이터 없음</p>"; return; }

        const memoSnap = await db.collection("cohortNotes").get();
        const noteData = {};
        memoSnap.forEach(d => noteData[d.id] = d.data());

        // 배치 크기 (코호트 설정 housing.batchSize, 없으면 12) — 배치가 있는 코호트만 읽는다
        const batchSizeOf = {};
        if (ratsData.some(r => Number(r.cohort) >= BATCH_FROM_COHORT)) {
            try {
                const cfgSnap = await db.collection('cohortConfigs').get();
                cfgSnap.forEach(d => {
                    const n = Number(((d.data() || {}).housing || {}).batchSize);
                    if (n > 0) batchSizeOf[d.id] = n;
                });
            } catch (e) { console.warn('배치 크기 읽기 실패 — 12로 묶습니다', e); }
        }

        // 👇 [여기서부터 추가] 체중 비교를 위해 전체 체중 데이터를 불러와 랫드 ID별로 묶어줌
        const measSnap = await db.collection("measurements").get();
        const measByRat = {};
        measSnap.forEach(doc => {
            const m = doc.data();
            if (m.weight) { // 체중 기록이 있는 경우에만 저장
                if (!measByRat[m.ratId]) measByRat[m.ratId] = [];
                measByRat[m.ratId].push(m);
            }
        });
        // 👆 [추가 끝]

        const grp = {};

        // 👇 그룹(G)별로 데이터를 한 단계 더 쪼갭니다.
        ratsData.forEach(d => {
            const c = d.cohort;
            const g = d.group || 'G1'; // 그룹 정보가 없으면 G1으로 간주

            if(!grp[c]) grp[c] = { surg: d.surgeryDate || null, groups: {} };
            if(!grp[c].groups[g]) grp[c].groups[g] = [];

            grp[c].groups[g].push(d);
            if(d.surgeryDate && !grp[c].surg) grp[c].surg = d.surgeryDate;
        });

        let html = '<div style="width:100%; text-align:right; color:var(--ink-soft); font-size:0.85rem; margin-bottom:10px;"><i class="material-icons" aria-hidden="true" style="font-size:1rem; vertical-align:text-bottom;">touch_app</i> 랫드 번호를 누르면 상세보기로 이동합니다.</div>';

        const sortedCohorts = Object.keys(grp).sort((a,b)=>Number(b)-Number(a));
        const allTimepoints = Object.keys(globalPodMap).sort((a,b) => globalPodMap[a] - globalPodMap[b]);

        sortedCohorts.forEach(c => {
            let podTag = `<span style="font-size:0.8rem; color:var(--ink-soft);">수술전</span>`;
            if(grp[c].surg) {
                const pod = daysBetween(grp[c].surg);
                const w = Math.floor(pod/7), d=pod%7;
                podTag = `<span class="d-day-badge">W${w}+${d} (POD ${pod})</span>`;
            }

            const cData = noteData[c] || {};
            const currentMemo = cData.memo || "";
            const mrChecks = cData.mrChecks || {};
            const config = cData.mrConfig || ['D0','D2','W1','W4','W8','W12','W20'];

            // 배치 메모 (코호트 14~): cohortNotes/{c}.memo_B{n}. 배치는 군을 가로지르므로(배정 뒤 B1이 G1·G2·G3로 흩어짐)
            // 군 상자마다 반복하지 않고 코호트 머리에 한 번만 적는다. 적힌 배치는 한 줄씩, 빈 배치는 칩으로 모아 둔다.
            const cBSize = batchSizeOf[c] || 12;
            const cBatches = [...new Set(Object.values(grp[c].groups).flat()
                .map(r => getBatchNo(r, cBSize)).filter(Boolean))].sort((a, b) => a - b);
            const batchMemoOf = b => String(cData[`memo_B${b}`] || '').trim();
            const bmItem = (b, filled) => {
                const m = batchMemoOf(b);
                return `<div class="batch-memo${filled ? '' : ' is-empty'}">
                    <button type="button" class="batch-memo-tag mono" onclick="toggleBatchMemo('${c}',${b})"
                        aria-label="B${b} 배치 메모 ${filled ? '고치기' : '적기'}">B${b}${filled ? '' : ' +'}</button>
                    ${filled ? `<span id="bmemo-txt-${c}-${b}" class="batch-memo-text">${chEsc(m)}</span>` : `<span id="bmemo-txt-${c}-${b}" style="display:none;"></span>`}
                    <span id="bmemo-edit-${c}-${b}" style="display:none; align-items:center;">
                        <input type="text" id="bmemo-inp-${c}-${b}" class="co-memo-input batch-memo-input" aria-label="B${b} 배치 메모" value="${chEsc(m)}"
                            onkeydown="if(event.key==='Enter'){event.preventDefault();saveBatchMemo('${c}',${b});}">
                        <button class="btn-small btn-blue" style="padding:2px 8px; margin-left:5px;" onclick="saveBatchMemo('${c}',${b})">OK</button>
                    </span>
                </div>`;
            };
            const bmFilled = cBatches.filter(b => batchMemoOf(b));
            const bmEmpty = cBatches.filter(b => !batchMemoOf(b));
            const batchMemoHtml = cBatches.length ? `<div class="batch-memos">
                ${bmFilled.map(b => bmItem(b, true)).join('')}
                ${bmEmpty.length ? `<div class="batch-memo-empties"><span class="batch-memos-label">배치 메모</span>${bmEmpty.map(b => bmItem(b, false)).join('')}</div>` : ''}
            </div>` : '';

            // 코호트 전체 메모
            const memoHtml =`<div class="co-memo-box"><i class="material-icons edit-icon" onclick="toggleCoMemo('${c}')">edit</i><span id="memo-txt-${c}" class="memo-text">${chEsc(currentMemo || '')}</span><div id="memo-edit-area-${c}" style="display:none;"><input type="text" id="memo-inp-${c}" class="co-memo-input" aria-label="코호트 ${c} 메모" value="${chEsc(currentMemo)}"><button class="btn-small btn-blue" style="padding:2px 8px; margin-left:5px;" onclick="saveCoMemo('${c}')">OK</button></div></div>`;

            // MR 체크 영역
            let mrHtml = `<div class="mr-check-group" style="margin-left:0; margin-top:5px;"><span style="font-weight:bold; color:var(--navy); margin-right:4px;">MR:</span>`;
            mrHtml += `<button class="db-btn" onclick="toggleMrConfig('${c}')" title="MR 체크리스트 설정" aria-label="MR 체크리스트 설정" style="display:inline-flex; padding:2px; margin-right:5px;"><i class="material-icons" aria-hidden="true" style="font-size:1.1rem; color:var(--ink-soft); vertical-align:middle;">settings</i></button>`;
            config.forEach(tp => {
                const isChecked = mrChecks[tp] ? 'checked' : '';
                mrHtml += `<label><input type="checkbox" onclick="toggleMr(event, '${c}', '${tp}')" ${isChecked}>${tp}</label>`;
            });
            mrHtml += `</div>`;

            // MR 설정 패널
            const configPanel = `
            <div id="mr-cfg-panel-${c}" style="display:none; width:100%; background:var(--sheet); border:1px solid var(--rule); padding:10px; margin-bottom:10px; border-radius:2px;">
                <div style="font-weight:bold; color:var(--ink); font-size:0.9rem; margin-bottom:8px; border-bottom:2px solid var(--ink); padding-bottom:5px;">Cohort ${c} · MR 시점 설정</div>
                <div style="display:flex; flex-wrap:wrap; gap:8px; max-height:120px; overflow-y:auto; margin-bottom:10px;">
                    ${allTimepoints.map(tp => {
                        const checked = config.includes(tp) ? 'checked' : '';
                        return `<label class="mono" style="font-size:0.85rem; cursor:pointer; background:var(--paper); padding:3px 7px; border-radius:2px; border:1px solid var(--rule);"><input type="checkbox" class="mr-cfg-chk-${c}" value="${tp}" ${checked} style="vertical-align:middle;"> ${tp}</label>`;
                    }).join('')}
                </div>
                <div style="text-align:right;">
                    <button class="btn btn-blue btn-small" style="width:auto; padding:4px 12px;" onclick="saveMrConfig('${c}')">저장</button>
                    <button class="btn btn-small" style="width:auto; padding:4px 12px; background:var(--paper); color:var(--ink); outline:1px solid var(--rule);" onclick="toggleMrConfig('${c}')">닫기</button>
                </div>
            </div>`;

            html += `<div class="card">
                <div class="cohort-header" style="display:block;">
                    <div style="display:flex; justify-content:space-between; align-items:center;">
                        <div style="display:flex; align-items:center; flex-wrap:wrap; gap:5px;">
                            <span style="font-weight:800; font-size:1.05rem; color:var(--ink);">Cohort ${c}</span>
                            ${memoHtml}
                        </div>
                        ${podTag}
                    </div>
                    <div style="width:100%;">${mrHtml}</div>
                    ${batchMemoHtml}
                </div>
                ${configPanel}
                <div style="display:flex; flex-direction:column; gap:12px; margin-top:15px;">`;

            // 👇 그룹별로 줄(Row)을 나누어 렌더링
            const sortedGroups = Object.keys(grp[c].groups).sort();
            sortedGroups.forEach(g => {
                const gMemoKey = `memo_${g}`;
                const gMemo = cData[gMemoKey] || "";

                // 그룹 메모장 생성
                const gMemoHtml = `<div class="co-memo-box" style="margin-left:10px; display:inline-flex; align-items:center;">
                    <i class="material-icons edit-icon" onclick="toggleGrpMemo('${c}','${g}')" style="font-size:0.9rem; color:var(--ink-soft);">edit</i>
                    <span id="memo-txt-${c}-${g}" class="memo-text" style="font-size:0.85rem; color:var(--ink-soft); font-weight:normal;">${chEsc(gMemo || '그룹 메모')}</span>
                    <div id="memo-edit-area-${c}-${g}" style="display:none; align-items:center;">
                        <input type="text" id="memo-inp-${c}-${g}" class="co-memo-input" aria-label="${g} 그룹 메모" value="${chEsc(gMemo)}" style="font-size:0.8rem; padding:2px; height:20px;">
                        <button class="btn-small btn-blue" style="padding:2px 6px; margin-left:5px; font-size:0.75rem; height:24px;" onclick="saveGrpMemo('${c}','${g}')">OK</button>
                    </div>
                </div>`;

                html += `
                <div style="border:1px solid var(--rule); border-radius:2px; padding:10px; background:var(--paper);">
                    <div style="font-weight:800; color:var(--ink); margin-bottom:8px; display:flex; align-items:center; border-bottom:1px dashed var(--rule); padding-bottom:5px;">
                        <span class="mono">${g}</span> ${gMemoHtml}
                    </div>`;

                // 배치가 있는 코호트(14~)는 군 안에서 배치별로 작은 상자로 묶는다.
                // 상자 안은 6칸씩 — 12마리 배치면 윗줄 01~06(월 결찰), 아랫줄 07~12(화 결찰)이 된다.
                const groupRats = grp[c].groups[g].slice().sort((a,b) => Number(a.num) - Number(b.num));
                const bSize = batchSizeOf[c] || 12;
                const hasBatch = groupRats.some(r => getBatchNo(r, bSize));
                const chunks = [];
                if (hasBatch) {
                    groupRats.forEach(r => {
                        const b = getBatchNo(r, bSize) || 0;
                        let ch = chunks.find(x => x.b === b);
                        if (!ch) { ch = { b, rats: [] }; chunks.push(ch); }
                        ch.rats.push(r);
                    });
                    chunks.sort((x, y) => x.b - y.b);
                } else {
                    chunks.push({ b: null, rats: groupRats });
                }
                if (hasBatch) html += `<div class="batch-row">`;

                chunks.forEach(ch => {
                if (hasBatch) {
                    const alive = ch.rats.filter(r => r.status !== '사망').length;
                    html += `<div class="batch-box">
                        <div class="batch-box-head"><span class="mono">${ch.b ? 'B' + ch.b : '배치 없음'}${ch.b && batchMemoOf(ch.b)
                            ? ` <span class="batch-box-memo" title="${chEsc(batchMemoOf(ch.b))}">메모</span>` : ''}</span><span class="batch-box-count">${alive}/${ch.rats.length}</span></div>
                        <div class="rat-grid batch-grid">`;
                } else {
                    html += `<div class="rat-grid">`;
                }

                ch.rats.forEach(r => {
                    let statusClass = 'rat-badge';
                    if(r.status === '사망') statusClass += ' status-dead';
                    else if(r.lastScore) {
                        if(r.lastScore >= 13) statusClass += ' status-normal';
                        else if(r.lastScore >= 9) statusClass += ' status-mild';
                        else statusClass += ' status-severe';
                    }

                    // 👇 여기서부터 복사해서 덮어씌우세요!
                    let sampleMark = '';

                    if (r.status === '사망') {
                        // 죽은 애들은 기존처럼 H나 C 샘플 마크 표시.
                        // 샘플이 없으면 Surgical Failure 여부를 대신 표시한다 (분석 제외 대상 표식)
                        if (r.sampleType === 'Cast') {
                            sampleMark = '<div class="sample-indicator sample-c">C</div>';
                        } else if (r.sampleType === 'Histology') {
                            sampleMark = '<div class="sample-indicator sample-h">H</div>';
                        } else {
                            const myCod = r.cod || (typeof extractLegacyCod === 'function' && r.codFull ? extractLegacyCod(r.codFull) : '');
                            if (myCod === 'Surgical Failure') sampleMark = '<div class="sample-indicator sample-sf">S.F</div>';
                        }
                    } else {
                        // 산 애들은 이전 체중과 비교해서 10g 이상 빠졌는지 체크
                        const myMeas = measByRat[r.ratId] || [];
                        if (myMeas.length >= 2) {
                            // 날짜순(과거->최신)으로 정렬
                            myMeas.sort((a, b) => new Date(a.date) - new Date(b.date));

                            const currentWt = myMeas[myMeas.length - 1].weight; // 가장 최근 체중
                            const prevWt = myMeas[myMeas.length - 2].weight;    // 그 직전 체중

                            // 둘 다 값이 있고, 전 측정 대비 10g 이상 줄었으면 빨간색 ▼ 마크 띄우기
                            if (currentWt && prevWt && (prevWt - currentWt >= 10)) {
                                sampleMark = '<div class="sample-indicator" style="color: var(--red);">▼</div>';
                            }
                        }
                    }

                    html += `<div class="rat-wrapper">
                                ${sampleMark}
                                <button class="${statusClass}" data-go-detail="${chEsc(r.ratId)}"
                                        aria-label="${chEsc(r.ratId)} 상세보기">${r.num}</button>
                            </div>`;
                    // 👆 여기까지 덮어씌우면 됩니다!
                });

                html += hasBatch ? `</div></div>` : `</div>`; // 배치 상자 끝 (또는 그리드 끝)
                });
                if (hasBatch) html += `</div>`; // batch-row 끝

                html += `</div>`; // 그룹 끝
            });

            html += `</div></div>`; // 코호트 끝
        });
        const box = document.getElementById('dash-container');
        box.innerHTML = html;
        if (focusId) {
            const el = Array.from(box.querySelectorAll('[data-go-detail]')).find(b => b.dataset.goDetail === focusId);
            if (el) {
                el.scrollIntoView({ block: 'center' });
                el.classList.add('rat-badge-focus');
                setTimeout(() => el.classList.remove('rat-badge-focus'), 2500);
            }
        }
    } catch(e) {
        console.error(e);
        document.getElementById('dash-container').innerHTML = `<p style="color:red">${e.message}</p>`;
    }
}


async function initDetailSelectors(targetId) {
    try {
        // [변경] 캐시된 데이터 사용
        const ratsData = await getRatsWithCache();

        // [변경] 이미 배열 형태이므로 forEach로 push할 필요 없이 바로 할당
        allRatsForDetail = ratsData;

        const cohorts = new Set(allRatsForDetail.map(r => r.cohort));
        const sortedCohorts = Array.from(cohorts).sort((a,b) => Number(b) - Number(a));

        const cSel = document.getElementById('dt-cohort-sel');
        cSel.innerHTML = '<option value="">-- 코호트 선택 --</option>' + sortedCohorts.map(c => `<option value="${c}">Cohort ${c}</option>`).join('');

        if(targetId) {
            const targetRat = allRatsForDetail.find(r => r.ratId === targetId);
            if(targetRat) {
                cSel.value = targetRat.cohort;
                updateRatList(targetId);
            }
        }
    } catch(e) { console.error(e); }
}


// 랫드 상세: 번호 선택 옆 ▲▼ — 목록에서 윗번호/아랫번호로 옮긴다 (선택을 바꾼 것과 똑같이 동작)
function stepDetailRat(dir) {
    const sel = document.getElementById('dt-rat-sel');
    if (!sel) return;
    const vals = Array.from(sel.options).map(o => o.value).filter(Boolean);
    if (!vals.length) return;
    const i = vals.indexOf(sel.value);
    const next = i < 0 ? vals[dir > 0 ? 0 : vals.length - 1] : vals[i + dir];
    if (!next) return;   // 맨 위·맨 아래에서는 멈춘다
    const dirty = typeof rdDirtyCount === 'function' ? rdDirtyCount() : 0;
    if (dirty && !confirm(`저장하지 않은 변경 ${dirty}건이 있습니다. 저장하지 않고 ${next}(으)로 넘어갈까요?`)) return;
    sel.value = next;
    sel.dispatchEvent(new Event('change'));
}

// 랫드 상세 → 랫드 명부. 보던 개체 칸으로 스크롤해 준다.
// 명부가 다른 탭에 이미 열려 있으면 그 탭으로 가고, 아니면 이 탭을 명부로 바꾼다.
function backToRatList() {
    const dirty = typeof rdDirtyCount === 'function' ? rdDirtyCount() : 0;
    if (dirty && !confirm(`저장하지 않은 변경 ${dirty}건이 있습니다. 저장하지 않고 랫드 명부로 갈까요?`)) return;
    const sel = document.getElementById('dt-rat-sel');
    const id = sel && sel.value ? sel.value : null;
    const dashTab = appTabs.find(t => t.view === 'dash');
    if (dashTab && dashTab.id !== activeTabId) {
        switchTab(dashTab.id);
        const view = document.getElementById('view_' + dashTab.id);
        const el = id && view ? Array.from(view.querySelectorAll('[data-go-detail]')).find(b => b.dataset.goDetail === id) : null;
        if (el) {
            el.scrollIntoView({ block: 'center' });
            el.classList.add('rat-badge-focus');
            setTimeout(() => el.classList.remove('rat-badge-focus'), 2500);
        }
        return;
    }
    if (typeof rdDraft !== 'undefined') rdDraft = {};   // 확인을 받았으니 저장 안 한 변경 경고가 다시 뜨지 않게
    go('dash', id, activeTabId);
}

function updateRatList(preSelectId = null) {
    const cVal = document.getElementById('dt-cohort-sel').value;
    const rSel = document.getElementById('dt-rat-sel');
    if(!cVal) { rSel.innerHTML = '<option value="">-</option>'; return; }
    const filtered = allRatsForDetail.filter(r => r.cohort === cVal).sort((a,b) => a.ratId.localeCompare(b.ratId));
    rSel.innerHTML = '<option value="">-- 번호 선택 --</option>' + filtered.map(r => {
        const deadMark = r.status === '사망' ? ' (사망)' : '';
        return `<option value="${r.ratId}">${r.ratId}${deadMark}</option>`;
    }).join('');
    if(preSelectId) { rSel.value = preSelectId; loadDetailData(); }
}


async function loadDetailData(forceId = null) {
    let id = forceId;
    let view = document.getElementById('detail-view');

    // 💡 팝업 모달창이 켜져 있는지 확인하여 타겟(그릴 위치)을 변경
    const modal = document.getElementById('rat-detail-modal-overlay');
    if (modal && modal.style.display === 'flex') {
        id = id || document.getElementById('rdm-title').innerText;
        view = document.getElementById('rdm-content');
    } else {
        // 일반 상세보기 페이지일 경우
        const sel = document.getElementById('dt-rat-sel');
        if (sel) id = id || sel.value;
    }

    if(!id || !view) return;
    view.innerHTML = '<div style="text-align:center; padding:50px; color:var(--ink-soft);"><div class="loader" style="margin:0 auto 15px;"></div> 데이터를 불러오는 중...</div>';

    try {
        const rSnap = await db.collection("rats").where("ratId", "==", id).get();
        if(rSnap.empty) { view.innerHTML = "등록되지 않음"; return; }
        const rat = rSnap.docs[0].data();
        const docId = rSnap.docs[0].id;

        // 살아있는 개체는 '오늘'을 기준으로 센다. '지금 시각'을 쓰면 오전에 하루가 모자라진다.
        const baseStr = (rat.status === '사망' && rat.deathDate) ? rat.deathDate : getTodayStr();
        let baseDate = parseDateLocal(baseStr);
        const dPlus = rat.arrivalDate ? daysBetween(rat.arrivalDate, baseStr) : '-';
        const pod = rat.surgeryDate ? daysBetween(rat.surgeryDate, baseStr) : '-';

        const arrivalAgeNum = rat.arrivalAge ? Number(rat.arrivalAge) : 6;
        let ageAtSurgStr = '-';
        if(rat.arrivalDate && rat.surgeryDate) {
            const diffTime = new Date(rat.surgeryDate).getTime() - new Date(rat.arrivalDate).getTime();
            const calcAge = arrivalAgeNum + (diffTime / (1000 * 60 * 60 * 24 * 7));
            ageAtSurgStr = calcAge > 0 ? calcAge.toFixed(1) : '-';
        }

        // (옛 레이아웃의 deathInfo/doseInfo 블록은 화면에 삽입되지 않는 죽은 코드라 제거했다.
        //  사망·투약 표시는 아래 infoBoxes 가 담당한다.)

        // --- 갤러리 날짜/시점 정렬 및 HTML 생성 ---
        let photos = rat.photos || [];
        const tpWeight = { 'D00':-1, 'D0':0, 'D2':2, 'W1':7, 'W2':14, 'W3':21, 'W4':28, 'W5':35, 'W6':42, 'W7':49, 'W8':56, 'W9':63, 'W10':70, 'W11':77, 'W12':84, 'none':9999 };

        photos.sort((a, b) => {
            if (a.photoDate && b.photoDate && a.photoDate !== b.photoDate) {
                return new Date(a.photoDate) - new Date(b.photoDate);
            }
            const wA = (a.timepoint && tpWeight[a.timepoint] !== undefined) ? tpWeight[a.timepoint] : 9999;
            const wB = (b.timepoint && tpWeight[b.timepoint] !== undefined) ? tpWeight[b.timepoint] : 9999;
            if (wA !== wB) return wA - wB;
            return new Date(a.timestamp || 0) - new Date(b.timestamp || 0);
        });

        // 🌟 현재 정렬된 사진 배열을 전역에 저장 (좌우 이동할 때 쓰기 위함)
        window.currentRatPhotos = photos;

        const photoHtml = photos.length > 0 ? photos.map((p, index) => {
            let rMarkHtml = '';
            if (p.rMark && p.rMark !== 'none') {
                let posStyle = '';
                if (p.rMark === 'right') posStyle = 'top:50%; right:5px; transform:translateY(-50%);';
                if (p.rMark === 'left') posStyle = 'top:50%; left:5px; transform:translateY(-50%);';
                if (p.rMark === 'top') posStyle = 'top:5px; left:50%; transform:translateX(-50%);';
                if (p.rMark === 'bottom') posStyle = 'bottom:25px; left:50%; transform:translateX(-50%);';
                rMarkHtml = `<div style="position:absolute; ${posStyle} font-weight:900; color:#ffeb3b; text-shadow:1px 1px 3px #000; font-size:1.1rem; pointer-events:none;">R</div>`;
            }

            let tpBadgeText = '';
            if (p.photoDate) tpBadgeText += p.photoDate;
            if (p.timepoint && p.timepoint !== 'none') tpBadgeText += (tpBadgeText ? ' ' : '') + `[${p.timepoint}]`;

            let tpBadge = '';
            if (tpBadgeText) {
                tpBadge = `<div class="mono" style="position:absolute; top:5px; left:5px; background:rgba(35,40,46,0.92); color:var(--paper); padding:2px 6px; border-radius:2px; font-size:0.75rem; font-weight:bold; pointer-events:none; z-index:5;">${tpBadgeText}</div>`;
            }

            const fName = p.originalName ? p.originalName : '';

            return `
            <div style="position:relative; width:130px; height:130px; border:1px solid var(--rule); border-radius:2px; overflow:hidden; background:#000;">
                <img src="${p.url}" alt="${chEsc(fName || tpBadgeText || '개체 사진')}" draggable="false" style="width:100%; height:100%; object-fit:cover; cursor:pointer; user-select:none; -webkit-user-drag:none;" onclick="openPhotoViewer(${index})">
                ${tpBadge}
                ${rMarkHtml}
                <button data-del-photo="${index}" data-doc="${docId}" aria-label="사진 삭제" style="position:absolute; top:5px; right:5px; background:rgba(211,47,47,0.85); color:white; border:none; border-radius:50%; width:28px; height:28px; font-size:12px; cursor:pointer; display:flex; align-items:center; justify-content:center; z-index:10;">✖</button>
                <div style="position:absolute; bottom:0; left:0; width:100%; background:rgba(0,0,0,0.7); color:white; font-size:0.75rem; padding:4px; text-align:center; box-sizing:border-box; z-index:5;">
                    <div style="color:#aed581; font-weight:bold; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; margin-bottom:2px;">${chEsc(fName)}</div>
                    <div style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${chEsc(p.memo||'메모없음')}</div>
                </div>
            </div>`;
        }).join('') : '<div style="color:var(--ink-soft); font-size:0.85rem; padding:10px;">등록된 사진이 없습니다.</div>';

        // --- 화면 UI 조합 ---
        // --- 화면 UI 조합 ---
        // 현재 그룹 번호 추출 (G1 -> 1)
        const currentGroupNum = rat.group ? rat.group.replace('G', '') : '1';
        // 1. 정보 박스 구성 (3등분 로직)
        const infoBoxes = [];
        infoBoxes.push(`<div class="info-row-item"><b>D+${dPlus}</b><br><span style="font-size:0.85rem; color:var(--ink-soft);">반입 후</span><br><span style="font-size:0.8rem; color:var(--ink-soft);">${rat.arrivalDate||'-'}</span></div>`);
        infoBoxes.push(`<div class="info-row-item"><b>POD ${pod}</b><br><span style="font-size:0.85rem; color:var(--ink-soft);">수술 후</span><br><span style="font-size:0.8rem; color:var(--ink-soft);">약 ${ageAtSurgStr}주령</span></div>`);

        if (rat.status === '사망') {
            const deathPod = rat.surgeryDate && rat.deathDate ? Math.floor((new Date(rat.deathDate) - new Date(rat.surgeryDate))/(1000*60*60*24)) : '-';
            const displayCod = rat.cod || (rat.codFull ? extractLegacyCod(rat.codFull) : '미기록');
            const displayAre = rat.are || '미기록';
            const displayCodSec = (rat.codSec && rat.codSec.length > 0) ? rat.codSec.join(', ') : '';
            let codText = `${displayCod}`;
            if (displayCodSec) codText += ` (+${displayCodSec})`;

            infoBoxes.push(`<div class="info-row-item" style="background:var(--stock-pink-soft); border-color:var(--stock-pink);">
                <b style="color:var(--stamp);">사망 (POD ${deathPod})</b><br>
                <span class="mono" style="font-size:0.85rem; color:#7C2A30;">${rat.deathDate || '-'}</span><br>
                ${rat.lastAliveDate ? `<span style="font-size:0.72rem; color:#7C2A30;">마지막 생존 확인 <span class="mono">${rat.lastAliveDate}</span>${rat.surgeryDate ? ` (POD ${Math.floor((new Date(rat.lastAliveDate) - new Date(rat.surgeryDate)) / 86400000)})` : ''}</span><br>` : ''}
                <div style="font-size:0.75rem; color:#7C2A30; margin-top:5px; font-weight:bold; line-height:1.3; word-break:keep-all;">
                    COD: ${chEsc(codText)}<br>ARE: ${chEsc(displayAre)}
                </div>
            </div>`);
        } else if (rat.doseStartDate) {
            infoBoxes.push(`<div class="info-row-item" style="background:var(--stock-green-soft); border-color:var(--approve);"><b style="color:var(--approve);">투약 중</b><br><span class="mono" style="font-size:0.85rem; color:var(--ink-soft);">시작: ${rat.doseStartDate}</span></div>`);
        }

        view.innerHTML = `
            <div class="card" style="padding:20px;">
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:20px;">
                    <div style="display:flex; align-items:center; gap:10px;">
                        <h3 class="mono" style="margin:0; font-size:1.5rem; color:var(--ink); letter-spacing:-0.02em; white-space:nowrap;">${chEsc(id)}</h3>
                        ${typeof batchChipHtml === 'function' ? batchChipHtml(rat, null, { size: '0.8rem' }) : ''}
                        <select data-grp-change data-doc="${docId}" data-rat="${chEsc(id)}"
                                ${Number(rat.cohort) >= 14 ? 'disabled title="군은 「사건 기록 → 군 배정」에서만 바꿉니다"' : 'title="그룹 변경 (선택 시 모든 연동 데이터가 새 ID로 자동 이동)"'} aria-label="그룹 변경"
                                style="background:var(--sheet); color:var(--ink); border:1px solid var(--ink); border-radius:2px; padding:2px 8px; font-weight:bold; font-size:0.85rem; font-family:var(--font-mono); cursor:pointer; outline:none; appearance:none; -webkit-appearance:none; -moz-appearance:none; padding-right:22px; background-image:url('data:image/svg+xml;utf8,<svg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'10\\' height=\\'10\\' viewBox=\\'0 0 24 24\\' fill=\\'%2323282E\\'><path d=\\'M7 10l5 5 5-5z\\'/></svg>'); background-repeat:no-repeat; background-position:right 6px center;">
                            ${[0,1,2,3,4,5].map(n => `<option value="${n}" ${currentGroupNum == n ? 'selected' : ''}>G${n}</option>`).join('')}
                        </select>
                        ${Number(rat.cohort) >= 14 ? `<span style="font-size:0.72rem; color:var(--ink-soft); white-space:nowrap;">군은 「사건 기록 → 군 배정」에서만 바꿉니다</span>` : ''}
                    </div>
                    <button class="btn-small" data-simple-cod data-doc="${docId}" data-cod="${chEsc(rat.cod || '')}" data-are="${chEsc(rat.are || '')}" data-death="${rat.deathDate || getTodayStr()}"
                            style="background:${rat.status==='생존'?'var(--approve)':'var(--stamp)'}; color:white; padding:6px 15px; display:flex; align-items:center; gap:5px; border:none; border-radius:2px; cursor:pointer;" title="클릭하여 사망 정보 수정">
                        <i class="material-icons" aria-hidden="true" style="font-size:18px;">${rat.status==='생존'?'check_circle':'edit'}</i> ${rat.status === '생존' ? '생존' : '사망 (수정)'}
                    </button>
                </div>

                <div class="info-row-container">${infoBoxes.join('')}</div>

                <div style="background:var(--paper); padding:12px 15px; border-radius:2px; border:1px solid var(--rule); margin-bottom:15px;">
                    <h4 style="margin:0 0 8px 0; font-size:0.9rem; color:var(--navy);">
                        <i class="material-icons" style="font-size:18px; vertical-align:middle;">grid_view</i> 케이지 · 섭취량
                    </h4>
                    <div id="rd-cage-info"><span style="font-size:0.85rem; color:var(--ink-soft);">불러오는 중...</span></div>
                </div>

                <div style="display:flex; gap:20px; align-items: stretch; flex-wrap:wrap;">

                    <div style="flex:6; min-width:300px; display:flex; flex-direction:column; gap:15px;">

                        <div style="background:var(--sheet); border:1px solid var(--rule); border-radius:2px;">
                            <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; padding:8px 12px; border-bottom:2px solid var(--ink);">
                                <span style="font-size:0.72rem; font-weight:700; letter-spacing:0.14em; color:var(--ink);">기본 일정</span>
                                <label style="cursor:pointer; font-size:0.78rem; color:#7C2A30; font-weight:bold; display:flex; align-items:center; gap:5px; background:var(--stock-pink-soft); border:1px solid var(--stock-pink); padding:3px 8px; border-radius:2px;">
                                    <input type="checkbox" id="chk-sham" ${rat.isNonInduction ? 'checked' : ''}
                                        onchange="document.getElementById('surg-date-wrapper').style.display = this.checked ? 'none' : 'flex'; document.getElementById('sham-ref-wrapper').style.display = this.checked ? 'flex' : 'none'; rdSet('isNonInduction', this.checked); rdRefreshHints();" style="margin:0; width:auto;">
                                    Ligation 안 함 (Sham/Naïve)
                                </label>
                            </div>
                            ${rdSchedRow('반입', `<span class="mono" style="font-size:0.85rem;">${chEsc(rat.arrivalDate || '-')}</span>
                                <select id="arr-age" aria-label="반입주령" onchange="rdSet('arrivalAge', this.value); rdRefreshHints();" style="${RD_IN}">${rat.arrivalAge ? '' : '<option value="" selected>- (미입력)</option>'}${[5,6,7,8,9,10].map(v => `<option value="${v}" ${rat.arrivalAge==v?'selected':''}>${v}주령</option>`).join('')}</select>`, null)}
                            ${rdSchedRow('OVX', `<input type="date" id="ovx-d" value="${chEsc(rat.ovxDate||'')}" aria-label="OVX 일자" onchange="rdSet('ovxDate', this.value); rdRefreshHints();" style="${RD_IN}">`, 'hint-ovx-d')}
                            ${rdSchedRow('고염식 시작', `<input type="date" id="nacl-d" value="${chEsc(rat.naclStartDate||'')}" aria-label="고염식 시작일" onchange="rdSet('naclStartDate', this.value); rdRefreshHints();" style="${RD_IN}">`, 'hint-nacl-d')}
                            ${rdSchedRow('수술 (Ligation)', `
                                <div id="surg-date-wrapper" style="display:${rat.isNonInduction ? 'none' : 'flex'}; align-items:center; gap:6px;">
                                    <input type="date" id="surg-d" value="${chEsc(rat.surgeryDate||'')}" aria-label="수술 일자" onchange="rdSet('surgeryDate', this.value); rdRefreshHints();" style="${RD_IN}">
                                </div>
                                <div id="sham-ref-wrapper" style="display:${rat.isNonInduction ? 'flex' : 'none'}; align-items:center; gap:6px;">
                                    <span style="font-size:0.78rem; color:#7C2A30; font-weight:bold;">비교 기준 주령</span>
                                    <input type="number" id="sham-ref-age" value="${rat.refAge || 9}" step="0.1" aria-label="비교 기준 주령" onchange="rdSet('refAge', this.value)" style="${RD_IN} width:72px;"> <span style="font-size:0.78rem; color:#7C2A30;">주</span>
                                </div>`, 'hint-surg-d')}
                            ${rdSchedRow('BAPN 시작', `<input type="date" id="bapn-d" value="${chEsc(rat.bapnStartDate||'')}" aria-label="BAPN 시작일" onchange="rdSet('bapnStartDate', this.value); rdRefreshHints();" style="${RD_IN}">`, 'hint-bapn-d')}
                            ${rdSchedRow('투약(물) 시작', `<input type="date" id="dose-start-d" value="${chEsc(rat.doseStartDate||'')}" aria-label="투약 시작일" onchange="rdSet('doseStartDate', this.value); rdRefreshHints();" style="${RD_IN}">`, 'hint-dose-start-d')}
                            ${rdSchedRow('고염식 중단', `<input type="date" id="nacl-end-d" value="${chEsc(rat.naclEndDate||'')}" aria-label="고염식 중단일 (일반식으로 바꾼 날)" title="일반식으로 바꾼 날. 비워 두면 코호트 설정대로" onchange="rdSet('naclEndDate', this.value); rdRefreshHints();" style="${RD_IN}">`, 'hint-nacl-end-d')}
                            ${rdSchedRow('얻은 샘플', `
                                <select id="sample-tp" aria-label="샘플 종류" onchange="rdSet('sampleType', this.value)" style="${RD_IN}">
                                    <option value="">-</option>
                                    <option value="Histology" ${rat.sampleType==='Histology'?'selected':''}>Histology</option>
                                    <option value="Cast" ${rat.sampleType==='Cast'?'selected':''}>Cast</option>
                                    <option value="Fail" ${rat.sampleType==='Fail'?'selected':''}>못함</option>
                                </select>
                                <input type="date" id="sample-d" value="${chEsc(rat.sampleDate||'')}" aria-label="샘플 채취일" onchange="rdSet('sampleDate', this.value)" style="${RD_IN}">
                                <input type="text" id="sample-memo" value="${chEsc(rat.sampleMemo||'')}" placeholder="메모" aria-label="샘플 메모" oninput="rdSet('sampleMemo', this.value)" style="${RD_IN} font-family:inherit; flex:1; min-width:110px;">`, null, 'background:var(--stock-blue-soft);')}
                            ${rdSchedRow('혈액검사', `<div id="rd-blood" style="display:flex; flex-direction:column; align-items:flex-start; gap:6px; width:100%;">${rdBloodHtml(rat.bloodTests || [])}</div>`, null, 'background:var(--stock-blue-soft); border-bottom:none;')}
                        </div>

                        <div style="background:var(--paper); padding:15px; border-radius:2px; border:1px solid var(--rule);">
                            <h4 style="margin:0 0 10px 0; font-size:0.9rem; color:var(--navy);"><i class="material-icons" style="font-size:18px; vertical-align:middle;">biotech</i> MR 촬영 이력 (Infarction 관찰)</h4>

                            <div id="mr-list-area" style="display:flex; flex-wrap:wrap; gap:8px; margin-bottom:12px;">
                                ${(() => {
                                    const mrArr = rat.mrDates || [];
                                    if(mrArr.length === 0) return '<span style="font-size:0.85rem; color:var(--ink-soft);">기록된 MR이 없습니다.</span>';

                                    const tpWeightMap = { 'D00':-1, 'D0':0, 'D2':2, 'W1':7, 'W2':14, 'W3':21, 'W4':28, 'W5':35, 'W6':42, 'W7':49, 'W8':56, 'W12':84, 'Death':9999 };

                                    return mrArr.map((mr, idx) => ({ ...mr, originalIdx: idx }))
                                        .sort((a, b) => {
                                            const wA = tpWeightMap[a.timepoint] !== undefined ? tpWeightMap[a.timepoint] : 9999;
                                            const wB = tpWeightMap[b.timepoint] !== undefined ? tpWeightMap[b.timepoint] : 9999;
                                            if (wA === wB) return new Date(a.date) - new Date(b.date);
                                            return wA - wB;
                                        })
                                        .map(mr => {
                                            let infStr = '';
                                            if(mr.infarctSize && mr.infarctSize !== 'None') {
                                                infStr = `<button class="db-btn" data-infarct data-doc="${docId}" data-idx="${mr.originalIdx}" data-size="${mr.infarctSize}" data-loc="${mr.infarctLoc||'-'}" title="수정하기" aria-label="${mr.timepoint} Infarction 기록 수정" style="color:#b45309; font-weight:bold; margin-left:4px; padding:2px 4px;">[${mr.infarctSize}(${mr.infarctLoc||'-'})]</button>`;
                                            } else {
                                                infStr = `<button class="db-btn" data-infarct data-doc="${docId}" data-idx="${mr.originalIdx}" data-size="None" data-loc="-" title="Infarct 기록 추가" aria-label="${mr.timepoint} Infarction 기록 추가" style="color:var(--ink-blue); font-weight:bold; font-size:1.1rem; margin-left:4px; padding:2px 6px;">[+]</button>`;
                                            }
                                            return `
                                            <span style="background:var(--sheet); border:1px solid var(--ink); padding:4px 8px; border-radius:2px; font-size:0.85rem; display:inline-flex; align-items:center; gap:5px;">
                                                <b class="mono">${mr.timepoint}</b>: <span class="mono">${mr.date}</span> ${infStr}
                                                <button class="db-btn" data-mr-del="${mr.originalIdx}" data-doc="${docId}" aria-label="${mr.timepoint} MR 기록 삭제" style="display:inline-flex; padding:4px;"><i class="material-icons" aria-hidden="true" style="font-size:1.2rem; color:var(--red);">cancel</i></button>
                                            </span>
                                            `;
                                        }).join('');
                                })()}
                            </div>

                            <div style="display:flex; gap:6px; align-items:center; border-top:1px dashed var(--rule); padding-top:10px;">
                                ${rat.isNonInduction ?
                                    `<input type="hidden" id="new-mr-tp" value="-">
                                     <div style="font-size:0.85rem; font-weight:bold; color:#7C2A30; background:var(--stock-pink-soft); border:1px solid var(--stock-pink); padding:6px 10px; border-radius:2px; text-align:center;">시점 무관</div>`
                                :
                                    `<select id="new-mr-tp" class="mono" aria-label="새 MR 시점" style="width:90px; padding:6px; font-size:0.85rem; border-radius:2px; border:1px solid #C9C5B8;">
                                        ${['D00','D0','D2','W1','W2','W3','W4','W5','W6','W7','W8','W12','Death'].map(opt => `<option value="${opt}">${opt}</option>`).join('')}
                                    </select>`
                                }
                                <input type="date" id="new-mr-d" value="${getTodayStr()}" aria-label="새 MR 촬영일" style="width:130px; padding:6px; font-size:0.85rem; border-radius:2px; border:1px solid #C9C5B8;">
                                <button class="btn-small btn-green" onclick="addMrDate('${docId}')" style="padding:6px 12px; font-size:0.85rem;">+ 새 MR 추가</button>
                            </div>
                        </div>
                    </div>

                    <div style="flex:4; min-width:250px; display:flex; flex-direction:column; gap:15px;">
                    ${window.AreMap && rat.are && String(rat.are).startsWith('O') ? `
                    <div style="background:var(--paper); padding:15px; border-radius:2px; border:1px solid var(--rule);">
                        <h4 style="margin:0 0 10px 0; font-size:0.9rem; color:var(--navy);"><i class="material-icons" style="font-size:18px; vertical-align:middle;">place</i> ARE 위치</h4>
                        ${AreMap.ratHtml(rat, `data-simple-cod data-doc="${docId}" data-cod="${chEsc(rat.cod || '')}" data-are="${chEsc(rat.are || '')}" data-death="${rat.deathDate || getTodayStr()}"`)}
                    </div>` : ''}
                    <div style="flex:1; display:flex; flex-direction:column; background:var(--stock-canary-soft); border:1px solid #E3C55C; border-radius:2px; padding:15px;">
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
                            <span style="font-weight:bold; color:#7A5C00; display:flex; align-items:center; gap:5px;"><i class="material-icons" aria-hidden="true" style="font-size:18px;">note</i> 개체 자유 메모</span>

                        </div>
                        <textarea id="general-memo-area" aria-label="개체 자유 메모" oninput="rdSet('generalMemo', this.value)" style="flex:1; min-height:140px; width:100%; border:1px solid #E3C55C; border-radius:2px; padding:12px; font-size:0.95rem; line-height:1.6; resize:none; outline:none; font-family:inherit;" placeholder="실험 중 발생하는 특이사항을 시계열 순으로 자유롭게 기록하세요...">${chEsc(rat.generalMemo || '')}</textarea>
                    </div>
                    </div>
                </div>
            </div>

            <div class="card">
                <h4 style="margin-top:0; color:var(--ink); border-bottom:1px solid var(--ink); padding-bottom:6px;">개체 라이프사이클 타임라인 (주령 기준)</h4>
                <div style="font-size:0.8rem; color:var(--ink-soft); margin-bottom:10px; display:flex; gap:12px; flex-wrap:wrap; background:var(--paper); border:1px solid var(--rule); padding:8px; border-radius:2px;">
                    <span>🟩 <b>반입</b></span>
                    <span>🔺 <b style="color:#9C27B0;">OVX</b></span>
                    <span>♦️ <b style="color:#E91E63;">수술(Ligation)</b></span>
                    <span>🟠 <b style="color:#B45309;">고염식</b></span>
                    <span>✴️ <b style="color:#7A5C00;">BAPN</b></span>
                    <span>➕ <b style="color:#7B1FA2;">투약(물)</b></span>
                    <span>🔵 <b>MR</b></span>
                    <span>🚨 <b style="color:#d32f2f;">Infarction 발생</b></span>
                    <span>🟦 <b style="color:#009688;">샘플</b></span>
                    <span>❌ <b style="color:#d32f2f;">사망</b></span>
                </div>
                <div style="height:150px; width:100%;"><canvas id="indiv-timeline-${docId}"></canvas></div>
            </div>

            <div id="infarct-modal" style="display:none; position:fixed; top:0; left:0; width:100%; height:100%; background:rgba(0,0,0,0.5); z-index:9999; justify-content:center; align-items:center;">
                <div style="background:var(--sheet); padding:20px; border-radius:2px; width:300px; border:1px solid var(--ink);">
                    <h4 style="margin-top:0; color:var(--ink); border-bottom:1px solid var(--ink); padding-bottom:8px;">Infarction 기록 추가</h4>
                    <input type="hidden" id="infarct-doc-id">
                    <input type="hidden" id="infarct-mr-idx">
                    <div style="margin-bottom:10px;">
                        <label style="display:block; font-size:0.85rem; font-weight:bold; margin-bottom:4px;">크기 (Size)</label>
                        <select id="infarct-size-sel" style="width:100%; padding:8px; border-radius:2px; border:1px solid #C9C5B8;">
                            <option value="None">None (없음)</option>
                            <option value="Small">Small</option>
                            <option value="Large">Large</option>
                        </select>
                    </div>
                    <div style="margin-bottom:20px;">
                        <label style="display:block; font-size:0.85rem; font-weight:bold; margin-bottom:4px;">위치 (Location)</label>
                        <select id="infarct-loc-sel" style="width:100%; padding:8px; border-radius:2px; border:1px solid #C9C5B8;">
                            <option value="-">-</option>
                            <option value="R">R (우측)</option>
                            <option value="L">L (좌측)</option>
                            <option value="Both">Both (양측)</option>
                        </select>
                    </div>
                    <div style="display:flex; justify-content:flex-end; gap:10px;">
                        <button class="btn-red btn-small" onclick="document.getElementById('infarct-modal').style.display='none'">취소</button>
                        <button class="btn-green btn-small" onclick="saveInfarctData()">저장</button>
                    </div>
                </div>
            </div>

            <div class="card">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; border-bottom:1px solid var(--ink); padding-bottom:8px; margin-bottom:10px;">
                    <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                        <h4 style="color:var(--ink); margin:0;">사진 · MR 갤러리</h4>
                        <div style="display:inline-flex; gap:4px;">
                            <button type="button" id="media-tab-${docId}-all" onclick="if(typeof mrFilterGallery==='function') mrFilterGallery('${docId}','all')"
                                    style="padding:3px 9px; font-size:0.76rem; font-weight:700; border-radius:2px; border:1px solid var(--ink); background:var(--ink); color:#fff; cursor:pointer;">전체</button>
                            <button type="button" id="media-tab-${docId}-mr" onclick="if(typeof mrFilterGallery==='function') mrFilterGallery('${docId}','mr')"
                                    style="padding:3px 9px; font-size:0.76rem; font-weight:700; border-radius:2px; border:1px solid var(--rule); background:var(--sheet); color:var(--ink); cursor:pointer;">MR</button>
                            <button type="button" id="media-tab-${docId}-photo" onclick="if(typeof mrFilterGallery==='function') mrFilterGallery('${docId}','photo')"
                                    style="padding:3px 9px; font-size:0.76rem; font-weight:700; border-radius:2px; border:1px solid var(--rule); background:var(--sheet); color:var(--ink); cursor:pointer;">사진</button>
                        </div>
                    </div>
                    <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                        <button type="button" class="btn-small btn-green" onclick="document.getElementById('photo-upload-input-${docId}').click()" style="padding:5px 10px;">+ 사진 추가</button>
                        <button type="button" class="btn-small btn-blue" onclick="document.getElementById('mr-dir-input-${docId}').click()" style="padding:5px 10px;">+ MR 폴더</button>
                        <button type="button" class="btn-small" onclick="document.getElementById('mr-file-input-${docId}').click()" style="padding:5px 9px; background:var(--sheet); color:var(--ink); border:1px solid var(--rule);">+ NIfTI</button>
                    </div>
                    <input type="file" id="photo-upload-input-${docId}" accept="image/*" multiple style="display:none;" onchange="handlePhotoSelect(event, '${docId}')">
                    <input type="file" id="mr-dir-input-${docId}" webkitdirectory directory multiple style="display:none;" onchange="if(typeof mrHandleFileInput==='function') mrHandleFileInput(event, '${docId}', '${chEsc(id)}')">
                    <input type="file" id="mr-file-input-${docId}" accept=".nii,.gz,.nrrd" multiple style="display:none;" onchange="if(typeof mrHandleFileInput==='function') mrHandleFileInput(event, '${docId}', '${chEsc(id)}')">
                </div>

                <div id="photo-dropzone-${docId}"
                     style="border:1px dashed var(--rule); border-radius:2px; padding:10px 14px; text-align:center; background:var(--paper); margin-bottom:12px; font-size:0.8rem; color:var(--ink-soft); transition:0.15s;"
                     ondragover="event.preventDefault(); this.style.background='var(--stock-blue-soft)'; this.style.borderColor='var(--ink-blue)'; this.style.color='var(--ink)';"
                     ondragleave="this.style.background='var(--paper)'; this.style.borderColor='var(--rule)'; this.style.color='var(--ink-soft)';"
                     ondrop="if(typeof mrUnifiedDrop==='function'){mrUnifiedDrop(event,'${docId}','${chEsc(id)}')}else{handlePhotoDrop(event,'${docId}')}">
                    사진(JPG/PNG) 또는 Bruker MR 폴더·<span class="mono">.nii.gz</span>를 여기에 끌어다 놓으세요 <span style="color:var(--ink-soft);">· 사진은 <span class="mono">Ctrl+V</span> 붙여넣기 가능</span>
                </div>

                <div id="photo-staging-area-${docId}" style="display:none; margin-bottom:12px; background:var(--sheet); border:1px solid var(--ink); border-radius:2px; padding:12px;">
                    <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid var(--ink); padding-bottom:6px; margin-bottom:10px;">
                        <h5 style="margin:0; color:var(--ink);">사진 업로드 대기 목록</h5>
                    </div>
                    <div id="photo-staging-list-${docId}" style="display:flex; flex-direction:column; gap:10px; max-height:400px; overflow-y:auto; margin-bottom:10px; padding-right:5px;"></div>
                    <button id="photo-upload-all-btn-${docId}" class="btn btn-green" onclick="uploadAllStagedPhotos('${docId}')" style="width:100%; font-size:0.95rem; padding:9px; font-weight:bold;">준비된 사진 모두 업로드</button>
                </div>

                <div id="mr-staging-${docId}" style="display:none; margin-bottom:12px; padding:12px; border:1px solid var(--ink); border-radius:2px; background:var(--paper);"></div>

                <div id="photo-gallery" style="display:grid; grid-template-columns:repeat(auto-fill, minmax(136px, 150px)); gap:10px;">
                    ${photoHtml}
                </div>
            </div>

            <div class="card"><h4 style="border-bottom:1px solid var(--ink); padding-bottom:6px;">데일리</h4><div class="chart-area"><canvas id="dailyChart"></canvas></div>
            <div style="margin-top:10px; text-align:center;"><button class="btn btn-blue btn-small" onclick="toggleDailyLog()">Detail ▼</button></div>
            <div id="daily-detail-table" style="display:none; margin-top:10px;"></div></div>

            <div class="card">
                <h4 style="border-bottom:1px solid var(--ink); padding-bottom:6px;">혈압/체중</h4>
                <div style="display:flex; justify-content:center; align-items:center; gap:15px; margin-bottom:10px; background:var(--paper); border:1px solid var(--rule); padding:8px; border-radius:2px;">
                    <label style="cursor:pointer; display:flex; align-items:center; font-weight:bold; color:var(--red);"><input type="checkbox" id="chk-sbp" checked onchange="renderBpChart()" style="margin-right:5px; width:auto; transform:scale(1.2);"> SBP</label>
                    <label style="cursor:pointer; display:flex; align-items:center; font-weight:bold; color:var(--green);"><input type="checkbox" id="chk-wt" checked onchange="renderBpChart()" style="margin-right:5px; width:auto; transform:scale(1.2);"> Weight</label>
                </div>
                <div class="chart-area"><canvas id="bpChart"></canvas></div>
                <div style="margin-top:10px; text-align:center;"><button class="btn btn-blue btn-small" onclick="toggleBpLog()">Detail ▼</button></div>
                <div id="bp-detail-table" style="display:none; margin-top:10px;"></div>
            </div>

            <div class="card" id="rd-intake-card">
                <h4 style="border-bottom:1px solid var(--ink); padding-bottom:6px;">음수 · 사료 섭취</h4>
                <div id="rd-intake-body" style="color:var(--ink-soft); font-size:0.85rem;">불러오는 중...</div>
            </div>

            <div class="card"><h4 style="border-bottom:1px solid var(--ink); padding-bottom:6px;">투약 이력</h4><div id="dose-logs"></div></div>
            <div class="card"><h4 style="border-bottom:1px solid var(--ink); padding-bottom:6px;">기록 로그</h4><div id="rec-logs"></div></div>`
            + rdSaveBarHtml();

        // 항목별 저장 버튼 대신, 고친 것을 모아뒀다가 한 번에 저장한다
        rdInit(docId, rat);
        if (typeof mrRenderSection === 'function') mrRenderSection(docId, rat);
        rdRefreshHints();
        rdRenderCageInfo(id, 'rd-cage-info');

        // 기존 차트 그리기 로직 등등 (생략 없이 유지)
        const logs = await db.collection("dailyLogs").where("ratId", "==", id).get();
        let processedLogs = [];
        logs.forEach(doc => {
            let v = doc.data();
            let dStr = v.date.trim();
            if(dStr.includes('.')) { const parts = dStr.split('.').map(s => s.trim()); if(parts.length >= 3) dStr = `${parts[0]}-${parts[1].padStart(2,'0')}-${parts[2].padStart(2,'0')}`; }
            v.cleanDate = dStr;
            processedLogs.push(v);
        });
        processedLogs.sort((a, b) => new Date(a.cleanDate) - new Date(b.cleanDate));

        const uniqueMap = {};
        processedLogs.forEach(log => { uniqueMap[log.cleanDate] = log; });
        const finalLogs = Object.values(uniqueMap).sort((a, b) => new Date(a.cleanDate) - new Date(b.cleanDate));
        const dLab=[], dVal=[], dNotes=[], pStyles=[], pSizes=[], pColors=[];
        let tableHtml = `<table><tr><th>날짜</th><th>시간</th><th>Act</th><th>Fur</th><th>Eye</th><th>총점</th><th>메모</th></tr>`;
        finalLogs.forEach(v => {
            dLab.push(v.cleanDate); dVal.push(v.totalScore);
            if(v.note && v.note.trim()) { dNotes.push(v.note); pStyles.push('rectRot'); pSizes.push(8); pColors.push('#fdd835'); }
            else { dNotes.push(null); pStyles.push('circle'); pSizes.push(3); pColors.push('#1a237e'); }
            const actScore = (v.scores.activity !== undefined) ? v.scores.activity : (v.scores.act || 0);
            tableHtml += `<tr><td>${v.cleanDate}</td><td>${v.timestamp || '-'}</td><td>${actScore}</td><td>${v.scores.fur}</td><td>${v.scores.eye}</td><td>${v.totalScore}</td><td style="text-align:left; max-width:200px; white-space:normal;">${v.note || ''}</td></tr>`;
        });
        tableHtml += `</table>`;
        document.getElementById('daily-detail-table').innerHTML = tableHtml;
        if(dVal.length) chMakeChart('dailyChart', {
            type:'line', data:{ labels: dLab, datasets:[{ label:'Score', data: dVal, borderColor:'#1a237e', pointStyle: pStyles, pointRadius: pSizes, pointBackgroundColor: pColors, pointBorderColor: pColors }] },
            options:{ maintainAspectRatio:false, scales: { y: { min: 0, max: 17, ticks: { stepSize: 1 } } }, plugins:{ tooltip:{ callbacks:{ footer: (ti) => { const n = dNotes[ti[0].dataIndex]; if(!n) return ''; return ['📝 메모:', ...n.match(/.{1,20}/g)]; } } } } }
        });

        const ms = await db.collection("measurements").where("ratId", "==", id).get();
        const ds = await db.collection("doseLogs").where("ratId", "==", id).get();
        const dataMap = {};
        ms.forEach(doc => {
            const v = doc.data();
            const date = v.date;
            if (!dataMap[date]) dataMap[date] = { date: date, label: v.timepoint || date, sbp: null, dbp: null, mean: null, wt: null };
            if (v.sbp) dataMap[date].sbp = v.sbp;
            if (v.dbp) dataMap[date].dbp = v.dbp;
            if (v.mean) dataMap[date].mean = v.mean;
            if (v.weight) dataMap[date].wt = v.weight;
            if (v.timepoint && !dataMap[date].label.includes('W') && v.timepoint.includes('W')) dataMap[date].label = v.timepoint;
        });
        ds.forEach(doc => {
            const v = doc.data();
            const date = v.date;
            if (!dataMap[date]) dataMap[date] = { date: date, label: date, sbp: null, dbp: null, mean: null, wt: null };
            if (v.weight) dataMap[date].wt = v.weight;
        });
        globalBpData = Object.values(dataMap).sort((a,b) => new Date(a.date) - new Date(b.date));
        renderBpChart();
        rdRenderIntake(rat);   // 기다리지 않는다 — 섭취 기록이 늦게 와도 나머지 화면은 먼저 뜬다

        let bpTable = '<table><tr><th>날짜</th><th>시점</th><th>SBP</th><th>DBP</th><th>Mean</th><th>WT</th></tr>';
        [...globalBpData].reverse().forEach(v => { bpTable += `<tr><td>${v.date}</td><td>${v.label}</td><td>${v.sbp||'-'}</td><td>${v.dbp||'-'}</td><td>${v.mean||'-'}</td><td>${v.wt||'-'}</td></tr>`; });
        bpTable += '</table>';
        document.getElementById('bp-detail-table').innerHTML = bpTable;

        let dHtml='<table><tr><th>날짜</th><th>WT(g)</th><th>Drug(mg)</th><th>Vol(ml)</th></tr>';
        const revDs = ds.docs.sort((a,b)=>new Date(b.data().date)-new Date(a.data().date));
        if(revDs.length) { revDs.slice(0,5).forEach(d=>{const v=d.data(); const mg=v.doseMg?v.doseMg:((v.weight/1000)*4*1.15).toFixed(3); dHtml+=`<tr><td>${v.date}</td><td>${v.weight}</td><td>${Number(mg).toFixed(2)}</td><td>${v.volMl.toFixed(2)}</td></tr>`;}); document.getElementById('dose-logs').innerHTML=dHtml+'</table>'; }
        else document.getElementById('dose-logs').innerHTML='데이터 없음';

        let rHtml='<table><tr><th>날짜</th><th>시점</th><th>SBP</th><th>WT</th></tr>';
        const sortedMs = ms.docs.map(d=>d.data()).sort((a,b)=>new Date(b.date)-new Date(a.date));
        sortedMs.slice(0,5).forEach(v=>{rHtml+=`<tr><td>${v.date}</td><td>${v.timepoint||'-'}</td><td>${v.sbp||'-'}</td><td>${v.weight||'-'}</td></tr>`;});
        document.getElementById('rec-logs').innerHTML = rHtml+'</table>';

        // ==========================================
        //  개체 전용 타임라인 차트 데이터 구성 및 렌더링
        // ==========================================
        // ==========================================
        //  개체 전용 타임라인 차트 데이터 구성 및 렌더링
        // ==========================================
        const tlData = [];
        const arrDateObj = rat.arrivalDate ? new Date(rat.arrivalDate) : null;

        if (arrDateObj) {
            tlData.push({ x: arrivalAgeNum, y: 0, event: 'Arrival', type: 'Arrival' });

            if (rat.ovxDate) {
                const age = arrivalAgeNum + (new Date(rat.ovxDate) - arrDateObj) / (1000*60*60*24*7);
                tlData.push({ x: age, y: 0, event: 'OVX', type: 'OVX' });
            }
            // 개체에 직접 적은 처치 시작일 (랫드 상세 '기본 일정' · 일괄 입력)
            [['naclStartDate', '고염식 시작', 'NaCl'], ['naclEndDate', '고염식 중단', 'NaCl'], ['bapnStartDate', 'BAPN 시작', 'BAPN'], ['doseStartDate', '투약(물) 시작', 'Dose']].forEach(([k, ev, tp]) => {
                if (!rat[k]) return;
                const age = arrivalAgeNum + (new Date(rat[k]) - arrDateObj) / (1000*60*60*24*7);
                if (!isNaN(age)) tlData.push({ x: age, y: 0, event: ev, type: tp });
            });
            if (rat.surgeryDate) {
                const age = arrivalAgeNum + (new Date(rat.surgeryDate) - arrDateObj) / (1000*60*60*24*7);
                tlData.push({ x: age, y: 0, event: rat.isNonInduction ? 'Ref.Day' : 'Surgery', type: 'Surgery' });
            }
            if (rat.mrDates) {
                rat.mrDates.forEach(mr => {
                    if(mr.date) {
                        const age = arrivalAgeNum + (new Date(mr.date) - arrDateObj) / (1000*60*60*24*7);
                        const hasInfarct = (mr.infarctSize && mr.infarctSize !== 'None');
                        tlData.push({
                            x: age, y: 0,
                            event: mr.timepoint === '-' ? 'MR' : `MR (${mr.timepoint})`,
                            type: 'MR',
                            hasInfarct: hasInfarct,
                            infarctText: hasInfarct ? `${mr.infarctSize}(${mr.infarctLoc})` : ''
                        });
                    }
                });
            }
            if (rat.sampleDate && rat.sampleType !== 'Fail') {
                const age = arrivalAgeNum + (new Date(rat.sampleDate) - arrDateObj) / (1000*60*60*24*7);
                tlData.push({ x: age, y: 0, event: `Sample (${rat.sampleType})`, type: 'Sample' });
            }
            if (rat.status === '사망' && rat.deathDate) {
                const age = arrivalAgeNum + (new Date(rat.deathDate) - arrDateObj) / (1000*60*60*24*7);
                tlData.push({ x: age, y: 0, event: 'Death', type: 'Death' });
            }

            tlData.sort((a, b) => a.x - b.x);

            // ✅ Infarction 위치 위쪽에 싸이렌 이모지를 띄우는 커스텀 플러그인
            const sirenPlugin = {
                id: 'sirenInfarct',
                afterDatasetsDraw: (chart) => {
                    const ctx = chart.ctx;
                    chart.data.datasets.forEach((meta, i) => {
                        const ds = chart.getDatasetMeta(i);
                        ds.data.forEach((point, index) => {
                            const raw = chart.data.datasets[i].data[index];
                            if (raw && raw.hasInfarct) {
                                ctx.save();
                                ctx.font = '16px Arial';
                                ctx.textAlign = 'center';
                                ctx.textBaseline = 'bottom';
                                // 점보다 살짝(-6px) 위쪽에 싸이렌 아이콘 렌더링
                                ctx.fillText('🚨', point.x, point.y - 6);
                                ctx.restore();
                            }
                        });
                    });
                }
            };

            chMakeChart(`indiv-timeline-${docId}`, {
                type: 'line',
                data: {
                    datasets: [{
                        label: 'Timeline',
                        data: tlData,
                        borderColor: '#9e9e9e',
                        borderWidth: 2,
                        showLine: true,
                        backgroundColor: (ctx) => {
                            const raw = ctx.raw;
                            if(!raw) return '#1a237e';
                            if(raw.type === 'Arrival') return '#4CAF50';
                            if(raw.type === 'OVX') return '#9C27B0';
                            if(raw.type === 'Surgery') return '#E91E63';
                            if(raw.type === 'MR') return '#2196F3'; // MR은 무조건 파란색 유지
                            if(raw.type === 'Sample') return '#009688';
                            if(raw.type === 'Death') return '#d32f2f';
                            if(raw.type === 'NaCl') return '#B45309';
                            if(raw.type === 'BAPN') return '#7A5C00';
                            if(raw.type === 'Dose') return '#7B1FA2';
                            return '#1a237e';
                        },
                        pointStyle: (ctx) => {
                            const raw = ctx.raw;
                            if(!raw) return 'circle';
                            if(raw.type === 'Arrival') return 'rect';
                            if(raw.type === 'OVX') return 'triangle';
                            if(raw.type === 'Surgery') return 'rectRot';
                            if(raw.type === 'MR') return 'circle'; // MR은 무조건 동그라미 유지
                            if(raw.type === 'Sample') return 'rectRounded';
                            if(raw.type === 'Death') return 'crossRot';
                            if(raw.type === 'NaCl') return 'circle';
                            if(raw.type === 'BAPN') return 'star';
                            if(raw.type === 'Dose') return 'cross';
                            return 'circle';
                        },
                        pointRadius: (ctx) => {
                            const raw = ctx.raw;
                            if(!raw) return 7;
                            if(raw.type === 'Surgery' || raw.type === 'OVX') return 9;
                            if(raw.type === 'Death') return 8;
                            return 7; // 크기도 튀지 않게 통일
                        },
                        pointHoverRadius: 14,
                    }]
                },
                plugins: [sirenPlugin], // 👈 방금 만든 싸이렌 플러그인 장착
                options: {
                    maintainAspectRatio: false,
                    interaction: { mode: 'x', intersect: false },
                    scales: {
                        y: { display: false, min: -1, max: 1 },
                        x: {
                            type: 'linear',
                            title: { display: true, text: 'Age (Weeks / 주령)', font: {weight: 'bold'} },
                            grid: { color: '#eee' },
                            ticks: { stepSize: 1 }
                        }
                    },
                    plugins: {
                        legend: { display: false },
                        tooltip: {
                            callbacks: {
                                label: (ctx) => {
                                    const raw = ctx.raw;
                                    let txt = `${raw.event} : ${raw.x.toFixed(1)}w`;
                                    // 툴팁에는 텍스트로 정보 유지
                                    if(raw.hasInfarct) txt += ` 🚨 [Infarct: ${raw.infarctText}]`;
                                    return txt;
                                }
                            }
                        }
                    }
                }
            });
        }

    } catch(e) { console.error(e); }
}

function goToDetail(ratId) { go('detail', ratId); }

// [추가] 통합/개별 선택 상태를 감지하여 하위 그룹 배열을 반환하는 헬퍼 함수
function getExpandedSelectedGroups(containerId) {
    const wrappers = document.querySelectorAll(`#${containerId} .cohort-wrapper`);
    let selected = [];
    wrappers.forEach(wrap => {
        const mainCb = wrap.querySelector('.co-main-cb');
        const grpCbs = Array.from(wrap.querySelectorAll('.grp-checkbox'));
        if (mainCb && mainCb.checked) {
            // 코호트 전체가 체크된 경우 하위 그룹 전체를 선택 배열에 포함
            grpCbs.forEach(cb => selected.push(cb.value));
        } else {
            // 개별 그룹만 체크된 경우 해당 그룹만 포함
            grpCbs.filter(cb => cb.checked).forEach(cb => selected.push(cb.value));
        }
    });
    return selected;
}

// 4. 코호트 분석 탭
// 개체 ID·메모 같은 기록값이 HTML 속성·본문을 깨뜨리지 않게 한다
const chEsc = s => String(s ?? '').replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 개체별로 measurements 쿼리를 하나씩 날리면 코호트 40마리에 왕복이 40번이다.
// 'in' 조건으로 10마리씩 묶는다 — 읽는 문서 수(과금)는 같고,
// 왕복 횟수와 기록 없는 개체의 최소 1읽기 과금만 줄어든다.
async function chFetchMeasByRatIds(ratIds) {
    const byRat = {};
    ratIds.forEach(id => { byRat[id] = []; });
    const jobs = [];
    for (let i = 0; i < ratIds.length; i += 10)
        jobs.push(db.collection('measurements').where('ratId', 'in', ratIds.slice(i, i + 10)).get());
    (await Promise.all(jobs)).forEach(snap => snap.forEach(doc => {
        const d = doc.data();
        if (byRat[d.ratId]) byRat[d.ratId].push(d);
    }));
    return byRat;
}

// '분석 시작'을 다시 누르면 innerHTML로 캔버스만 갈리고 이전 Chart 인스턴스는
// 떼어진 캔버스를 문 채 남는다. 같은 id로 다시 만들 때 이전 것을 정리한다.
window.__chCharts = window.__chCharts || {};
function chMakeChart(id, cfg) {
    const old = window.__chCharts[id];
    if (old) { try { old.destroy(); } catch (e) {} }
    const c = new Chart(document.getElementById(id), cfg);
    window.__chCharts[id] = c;
    const cv = document.getElementById(id);
    if (cv && cv.closest && cv.closest('.comp-col') && typeof compAlign === 'function') {
        clearTimeout(window.__compSyncTimer); window.__compSyncTimer = setTimeout(compAlign, 250);
    }
    return c;
}

// ── 체중 · 혈압 그래프의 군 구분 (2026-12-02) ──
// 예전에는 고른 군을 전부 한 평균선으로 합쳐 그려서, 섭취 그래프는 군별인데 체중·혈압만 군 차이가 안 보였다.
// 군 이름·색은 코호트 설정(cohort_exposure.js 의 gInfo)과 같은 규칙으로 정한다 — 화면마다 G2가 다른 색이면 안 된다.
const chGk = r => `${r.cohort}||G${String(r.group || 1).replace(/^G/, '')}`;
function chGroupInfo(rats, cfgBy) {
    const cohorts = [...new Set(rats.map(r => String(r.cohort)))];
    const fallback = ['#00697a', '#b8860b', '#7b5aa6', '#c0504d', '#4a7c59'];
    const out = {};
    [...new Set(rats.map(chGk))].sort().forEach((k, i) => {
        const [c, g] = k.split('||');
        const def = (((cfgBy || {})[c] || {}).groups || []).find(x => x.key === g) || {};
        out[k] = { label: (cohorts.length > 1 ? `C${c} ` : '') + (def.name ? `${g} ${def.name}` : g),
                   color: def.color || fallback[i % fallback.length] };
    });
    return out;
}
function chAlpha(hex, a) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return hex;
    const n = parseInt(m[1], 16);
    return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}
// 군마다 평균선 하나 + ± 표준오차 띠 (n = 그 시점에 잰 개체 수)
function chGroupLineSets(points, gInfo) {
    const roundX = x => window.isAgeMode ? Math.round(x * 7) / 7 : Math.round(x);
    const sets = [];
    Object.keys(gInfo).forEach(k => {
        const mine = points.filter(p => p.gk === k);
        if (!mine.length) return;
        const byX = {};
        mine.forEach(p => { const x = roundX(p.realX); (byX[x] = byX[x] || []).push(Number(p.y)); });
        const st = Object.keys(byX).map(Number).sort((a, b) => a - b).map(x => {
            const v = byX[x], m = v.reduce((a, b) => a + b, 0) / v.length;
            const sd = v.length > 1 ? Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1)) : 0;
            return { x, m, se: v.length > 1 ? sd / Math.sqrt(v.length) : 0, n: v.length };
        });
        const col = gInfo[k].color;
        if (st.some(s => s.n > 1)) {
            sets.push({ type: 'line', label: '_hi' + k, _gk: k, _band: true, data: st.map(s => ({ x: s.x, y: +(s.m + s.se).toFixed(1) })),
                        borderColor: 'transparent', backgroundColor: chAlpha(col, 0.13), pointRadius: 0, pointHitRadius: 0, fill: '+1', tension: 0.15 });
            sets.push({ type: 'line', label: '_lo' + k, _gk: k, _band: true, data: st.map(s => ({ x: s.x, y: +(s.m - s.se).toFixed(1) })),
                        borderColor: 'transparent', backgroundColor: 'transparent', pointRadius: 0, pointHitRadius: 0, fill: false, tension: 0.15 });
        }
        sets.push({ type: 'line', label: gInfo[k].label, _gk: k, _avg: true, data: st.map(s => ({ x: s.x, y: +s.m.toFixed(1), n: s.n })),
                    borderColor: col, backgroundColor: col, borderWidth: 2, pointRadius: 2.5, tension: 0.15 });
    });
    return sets;
}
function chIndivSet(points, gInfo) {
    return { type: 'scatter', label: 'Individual', data: points, pointRadius: 3, hidden: !isIndividualVisible,
             backgroundColor: ctx => chAlpha(((gInfo[(ctx.raw || {}).gk]) || {}).color || '#888888', 0.35) };
}
// 범례 = 군 이름만(띠·개별점은 뺀다), 누르면 그 군의 선과 띠가 같이 꺼진다
function chGroupOpts(opts, yTitle) {
    opts.plugins = opts.plugins || {};
    opts.plugins.legend = { position: 'top', align: 'start',
        labels: { boxWidth: 16, boxHeight: 3, font: { size: 11 }, filter: it => !String(it.text).startsWith('_') && it.text !== 'Individual' },
        onClick: (e, item, legend) => {
            const ch = legend.chart, k = ch.data.datasets[item.datasetIndex]._gk;
            const hide = ch.isDatasetVisible(item.datasetIndex);
            ch.data.datasets.forEach((d, i) => { if (d._gk === k && d.label !== 'Individual') { d.hidden = hide; ch.getDatasetMeta(i).hidden = null; } });
            ch.update();
        } };
    const tt = opts.plugins.tooltip || {};
    tt.filter = item => !item.dataset._band;
    tt.callbacks = Object.assign({}, tt.callbacks, {
        label: ctx => ctx.dataset._avg ? `${ctx.dataset.label}: ${ctx.parsed.y} (n=${ctx.raw.n})` : `${(ctx.raw && ctx.raw.rid) || ''}  ${ctx.parsed.y}`
    });
    opts.plugins.tooltip = tt;
    if (opts.scales && opts.scales.y) opts.scales.y.title = { display: true, text: yTitle, font: { size: 11 } };
}

// 비교 대상(코호트 · 그룹 묶음 · 조건) 색 — 군 색(G1 초록 · G2 빨강 · G3 파랑)과 겹치지 않게 잉크 · 주황 · 남색 …
// 열 안의 그래프는 군 색, 맨 위 타임라인 · 겹쳐 보기는 대상 색이라 둘이 같으면 「빨강 = G2인지 A인지」 헷갈린다.
const CH_UNIT_COLORS = ['#23282E', '#B45309', '#2B5F8A', '#7B5AA6', '#00838F', '#AD1457'];

// 코호트 분석 결과 맨 위 섹션 바로가기 — 카드가 10개라 내려가며 찾지 않게
function chSecNav(resDiv, sfx) {
    if (sfx !== '_main' || !resDiv) return;
    const secs = [...resDiv.querySelectorAll('[data-sec]')];
    if (secs.length < 2) return;
    let nav = resDiv.querySelector('.ch-secnav');
    if (!nav) {
        nav = document.createElement('div');
        nav.className = 'ch-secnav';
        nav.setAttribute('role', 'navigation');
        nav.setAttribute('aria-label', '분석 섹션 바로가기');
        nav.addEventListener('click', e => {
            const b = e.target.closest('[data-sec-go]');
            const t = b && resDiv.querySelector(`[data-sec="${b.dataset.secGo}"]`);
            if (t) window.scrollTo({ top: t.getBoundingClientRect().top + window.scrollY - 108, behavior: 'smooth' });
        });
        resDiv.insertBefore(nav, resDiv.firstChild);
    }
    const names = (typeof COMP_SEC_NAME !== 'undefined') ? COMP_SEC_NAME : {};
    nav.innerHTML = secs.map(el => `<button type="button" class="ch-secnav-btn" data-sec-go="${el.dataset.sec}">${names[el.dataset.sec] || el.dataset.sec}</button>`).join('');
}

// 개체 ID가 담긴 클릭·체크를 인라인 onclick 대신 문서 위임으로 받는다.
// (따옴표 든 ID에 죽지 않고, 버튼이라 키보드로도 열린다)
if (!window.__chDelegationBound) {
    window.__chDelegationBound = true;
    document.addEventListener('click', e => {
        const el = e.target.closest('[data-rat-modal]');
        if (el && typeof openRatModal === 'function') { openRatModal(el.dataset.ratModal); return; }
        // 랫드 상세: 사망 정보 수정 (COD는 직접 입력 가능한 자유 텍스트라 인라인 onclick 에 못 넣는다)
        const cod = e.target.closest('[data-simple-cod]');
        if (cod) { openSimpleCod(cod.dataset.doc, cod.dataset.cod, cod.dataset.are, cod.dataset.death); return; }
        // 랫드 상세: MR 기록 삭제 / Infarction 기록
        const mrDel = e.target.closest('[data-mr-del]');
        if (mrDel) { removeMrDate(mrDel.dataset.doc, Number(mrDel.dataset.mrDel)); return; }
        const inf = e.target.closest('[data-infarct]');
        if (inf) { openInfarctModal(inf.dataset.doc, Number(inf.dataset.idx), inf.dataset.size, inf.dataset.loc); return; }
        // 랫드 명부: 개체 배지 → 상세보기 (인라인 onclick 대신 위임, 키보드 접근 가능)
        const gd = e.target.closest('[data-go-detail]');
        if (gd) { goToDetail(gd.dataset.goDetail); return; }
        // 랫드 상세: 사진 삭제 — 메모의 아포스트로피가 인라인 onclick 을 깨뜨리던 것을 위임으로 해결
        const del = e.target.closest('[data-del-photo]');
        if (del && window.currentRatPhotos) {
            const p = window.currentRatPhotos[Number(del.dataset.delPhoto)];
            if (p) deletePhoto(del.dataset.doc, encodeURIComponent(JSON.stringify(p)));
        }
    });
    document.addEventListener('change', e => {
        const el = e.target.closest('[data-ch-rat-vis]');
        if (el) { toggleRatVisibility(el.dataset.chart, el.dataset.chRatVis, el.checked); return; }
        const grp = e.target.closest('[data-grp-change]');
        if (grp) changeRatGroup(grp.dataset.doc, grp.dataset.rat, grp.value);
    });
    // 샘플 상세 모달: ESC로 닫기 (배경 클릭 닫기는 모달 자체에 있음)
    document.addEventListener('keydown', e => {
        if (e.key !== 'Escape') return;
        document.querySelectorAll('[id^="sample-modal-"]').forEach(m => {
            if (m.style.display === 'flex') m.style.display = 'none';
        });
    });
}

async function loadCohortDetail() {
    // 정의된 변수 이름을 selectedGroups로 통일합니다.
    const selectedGroups = getExpandedSelectedGroups('co-check-list');

    // 이 부분에서 checkboxes.length를 쓰면 에러가 납니다. selectedGroups로 고칩니다.
    if(selectedGroups.length === 0) return alert("분석할 코호트 그룹을 하나 이상 선택하세요.");

    await runCohortAnalysis(selectedGroups, 'cohort-res', '_main');
}


let globalLabels = [];
let globalMaxSbp = 0;
let globalMaxWt = 0;
let globalMaxPod = 0;
let globalMaxAge = 0; // 👈 이거 추가!

async function analyzeTrend() {
    const selectedGroups = getExpandedSelectedGroups('trend-cohort-list');
    if (selectedGroups.length === 0) return alert("코호트 그룹을 하나 이상 선택하세요.");

    const mode = document.querySelector('input[name="trend-mode"]:checked').value;

    const getCriteria = (grp) => ({
        useIncWt: document.getElementById(`inc-use-wt-${grp}`).checked, incWtTp: document.getElementById(`inc-wt-tp-${grp}`).value, incWtVal: Number(document.getElementById(`inc-wt-val-${grp}`).value) || 0, incWtDir: document.getElementById(`inc-wt-dir-${grp}`).value,
        useIncPod: document.getElementById(`inc-use-pod-${grp}`).checked, incPodVal: Number(document.getElementById(`inc-pod-val-${grp}`).value) || 0, incPodDir: document.getElementById(`inc-pod-dir-${grp}`).value,
        useIncCod: document.getElementById(`inc-use-cod-${grp}`).checked, incCodChks: Array.from(document.querySelectorAll(`.trend-cod-chk-inc-${grp}:checked`)).map(cb => cb.value),
        useIncAre: document.getElementById(`inc-use-are-${grp}`).checked, incAreChks: Array.from(document.querySelectorAll(`.inc-are-chk-${grp}:checked`)).map(cb => cb.value),
        useIncInf: document.getElementById(`inc-use-inf-${grp}`).checked, incInfTp: document.getElementById(`inc-inf-tp-${grp}`).value, incInfSz: document.getElementById(`inc-inf-sz-${grp}`).value,
        useExcWt: document.getElementById(`exc-use-wt-${grp}`).checked, excWtTp: document.getElementById(`exc-wt-tp-${grp}`).value, excWtVal: Number(document.getElementById(`exc-wt-val-${grp}`).value) || 0, excWtDir: document.getElementById(`exc-wt-dir-${grp}`).value,
        useExcPod: document.getElementById(`exc-use-pod-${grp}`).checked, excPodVal: Number(document.getElementById(`exc-pod-val-${grp}`).value) || 0, excPodDir: document.getElementById(`exc-pod-dir-${grp}`).value,
        useExcCod: document.getElementById(`exc-use-cod-${grp}`).checked, excCodChks: Array.from(document.querySelectorAll(`.trend-cod-chk-exc-${grp}:checked`)).map(cb => cb.value),
        useExcAre: document.getElementById(`exc-use-are-${grp}`).checked, excAreChks: Array.from(document.querySelectorAll(`.exc-are-chk-${grp}:checked`)).map(cb => cb.value),
        useExcInf: document.getElementById(`exc-use-inf-${grp}`).checked, excInfTp: document.getElementById(`exc-inf-tp-${grp}`).value, excInfSz: document.getElementById(`exc-inf-sz-${grp}`).value,
    });

    const critA = getCriteria('a');
    const critB = mode === 'cross' ? getCriteria('b') : null;

    const container = document.getElementById('trend-res-area');
    container.innerHTML = '<div class="loader"></div> 데이터 분석 중...';
    { const ov = document.getElementById('batch-overlay-wrapper'); if (ov) ov.remove(); }

    trendScatterCharts = { low: null, high: null };
    trendTimepointsCache = [];

    try {
        const targetCohorts = [...new Set(selectedGroups.map(v => v.split('||')[0]))];
        const ratPromises = targetCohorts.map(c => db.collection("rats").where("cohort", "==", c).get());
        const ratSnaps = await Promise.all(ratPromises);
        let allRats = [], allRatIds = []; const surgeryMap = {};

        ratSnaps.forEach(snap => {
            snap.forEach(d => {
                const r = d.data();
                const key = `${r.cohort}||${r.group || 'G1'}`;
                if (selectedGroups.includes(key)) { allRats.push(r); allRatIds.push(r.ratId); if(r.surgeryDate) surgeryMap[r.ratId] = r.surgeryDate; }
            });
        });

        if (allRats.length === 0) { container.innerHTML = "선택한 그룹에 데이터가 없습니다."; return; }

        const measByRat = await chFetchMeasByRatIds(allRatIds);

        let globalMaxSbp = 0, globalMaxWt = 0, globalMaxPod = 0;
        let globalMinSbp = 9999, globalMinWt = 9999;
        const stdPodMap = globalPodMap, tempColumns = [], labelSet = new Set();
        const measMap = {}; let globalMaxAge = 0, globalMinAge = 999;

        allRatIds.forEach(rid => {
            const rInfo = allRats.find(r => r.ratId === rid);
            if(rInfo) {
                const arrAge = rInfo.arrivalAge ? Number(rInfo.arrivalAge) : 6;
                if(arrAge < globalMinAge) globalMinAge = arrAge;
                let endAge = arrAge;
                if(rInfo.status === '사망' && rInfo.deathDate && rInfo.arrivalDate) endAge = arrAge + ((new Date(rInfo.deathDate) - new Date(rInfo.arrivalDate)) / (1000*60*60*24*7));
                else if (rInfo.arrivalDate) endAge = arrAge + (daysBetween(rInfo.arrivalDate) / 7);
                if(endAge > globalMaxAge) globalMaxAge = endAge;
            }
            const surgDate = surgeryMap[rid];
            if(!measMap[rid]) measMap[rid] = {};

            (measByRat[rid] || []).forEach(d => {
                if(d.timepoint) measMap[rid][d.timepoint] = d.weight;
                measMap[rid][d.date] = d.weight;
                if(d.sbp) { const s = Number(d.sbp); if(s > globalMaxSbp) globalMaxSbp = s; if(s < globalMinSbp) globalMinSbp = s; }
                if(d.weight) { const w = Number(d.weight); if(w > globalMaxWt) globalMaxWt = w; if(w < globalMinWt) globalMinWt = w; }
                if(surgDate && d.date) { const p = Math.floor((new Date(d.date) - new Date(surgDate))/86400000); if(p > globalMaxPod) globalMaxPod = p; }
                if (d.timepoint && stdPodMap.hasOwnProperty(d.timepoint)) { if (!labelSet.has(d.timepoint)) { labelSet.add(d.timepoint); tempColumns.push({ label: d.timepoint, sortVal: stdPodMap[d.timepoint] }); } }
            });
        });

        tempColumns.sort((a,b) => a.sortVal - b.sortVal);
        const globalLabels = tempColumns.map(c => c.label);
        trendTimepointsCache = globalLabels;

        const evaluateRat = (r, c) => {
            let isExcluded = false;
            let repAre = null;
            if (r.areList && Array.isArray(r.areList) && r.areList.length > 0) {
                const types = r.areList.map(a => a.type);
                if (types.includes('macro')) repAre = 'macro'; else if (types.includes('micro')) repAre = 'micro'; else repAre = '미확인';
            }

            if (c.useExcWt) { const w = measMap[r.ratId]?.[c.excWtTp]; if (w !== undefined) { if (c.excWtDir === 'up' && w >= c.excWtVal) isExcluded = true; if (c.excWtDir === 'down' && w < c.excWtVal) isExcluded = true; } }
            if (!isExcluded && c.useExcPod && r.surgeryDate) { const pod = daysBetween(r.surgeryDate, r.deathDate || getTodayStr()); if (c.excPodDir === 'up' && pod >= c.excPodVal) isExcluded = true; if (c.excPodDir === 'down' && pod < c.excPodVal) isExcluded = true; }
            if (!isExcluded && c.useExcCod && c.excCodChks.length > 0) { const myCod = r.cod || extractLegacyCod(r.codFull); if (c.excCodChks.includes(myCod)) isExcluded = true; }
            if (!isExcluded && c.useExcAre && c.excAreChks.length > 0) { if (repAre && c.excAreChks.includes(repAre)) isExcluded = true; }
            if (!isExcluded && c.useExcInf) { if (r.mrDates && Array.isArray(r.mrDates)) { const hasMatch = r.mrDates.some(mr => { if(!mr.date) return false; const matchTp = (c.excInfTp === 'all' || mr.timepoint === c.excInfTp); const sz = mr.infarctSize || 'None'; const matchSz = (c.excInfSz === 'all' && sz !== 'None') || (sz === c.excInfSz); return matchTp && matchSz; }); if (hasMatch) isExcluded = true; } }
            if (isExcluded) return 'excluded';

            let isTarget = true;
            if (c.useIncWt) { const w = measMap[r.ratId]?.[c.incWtTp]; if (w === undefined) isTarget = false; else { if (c.incWtDir === 'up' && w < c.incWtVal) isTarget = false; if (c.incWtDir === 'down' && w >= c.incWtVal) isTarget = false; } }
            if (isTarget && c.useIncPod) { if (!r.surgeryDate) isTarget = false; else { const pod = daysBetween(r.surgeryDate, r.deathDate || getTodayStr()); if (c.incPodDir === 'up' && pod < c.incPodVal) isTarget = false; if (c.incPodDir === 'down' && pod >= c.incPodVal) isTarget = false; } }
            if (isTarget && c.useIncCod) { const myCod = r.cod || extractLegacyCod(r.codFull); if (!c.incCodChks.includes(myCod)) isTarget = false; }
            if (isTarget && c.useIncAre) { if (!repAre || !c.incAreChks.includes(repAre)) isTarget = false; }
            if (isTarget && c.useIncInf) { if (!r.mrDates || !Array.isArray(r.mrDates) || r.mrDates.length === 0) isTarget = false; else { const hasMatch = r.mrDates.some(mr => { if (!mr.date) return false; const matchTp = (c.incInfTp === 'all' || mr.timepoint === c.incInfTp); const sz = mr.infarctSize || 'None'; const matchSz = (c.incInfSz === 'all' && sz !== 'None') || (sz === c.incInfSz); return matchTp && matchSz; }); if (!hasMatch) isTarget = false; } }
            return isTarget ? 'target' : 'control';
        };

        let groupTarget = [], groupControl = [];
        allRats.forEach(r => {
            const resA = evaluateRat(r, critA);
            if (mode === 'single') { if (resA === 'target') groupTarget.push(r); else if(resA === 'control') groupControl.push(r); }
            else { if (resA === 'target') groupTarget.push(r); else { const resB = evaluateRat(r, critB); if (resB === 'target') groupControl.push(r); } }
        });

        container.innerHTML = '';
        const splitBox = document.createElement('div'); splitBox.className = 'trend-container'; container.appendChild(splitBox);
        const divA = document.createElement('div'); divA.className = 'trend-half'; divA.id = 'trend-res-low'; splitBox.appendChild(divA);
        const divB = document.createElement('div'); divB.className = 'trend-half'; divB.id = 'trend-res-high'; splitBox.appendChild(divB);

        let globalMaxAreLoc = 0, globalMaxInfLoc = 0; const infTps = ['D2', 'W1', 'W4', 'W8', 'W12'];
        [groupTarget, groupControl].forEach(grp => {
            const locStats = {}; const infStats = {}; infTps.forEach(tp => infStats[tp] = 0);
            grp.forEach(r => {
                if (r.areList && Array.isArray(r.areList)) { r.areList.forEach(loc => { let locStr = loc.side; if (loc.side !== 'BA' && loc.art && loc.art !== '-') locStr += ' ' + loc.art; if (!locStats[locStr]) locStats[locStr] = 0; locStats[locStr]++; }); }
                const isSurgFail = (r.cod || extractLegacyCod(r.codFull)) === 'Surgical Failure';
                if (!isSurgFail && r.mrDates && Array.isArray(r.mrDates)) { r.mrDates.forEach(mr => { if (infTps.includes(mr.timepoint) && mr.date && mr.infarctSize && mr.infarctSize !== 'None') infStats[mr.timepoint]++; }); }
            });
            const maxAre = Math.max(0, ...Object.values(locStats)); if (maxAre > globalMaxAreLoc) globalMaxAreLoc = maxAre;
            const maxInf = Math.max(0, ...Object.values(infStats)); if (maxInf > globalMaxInfLoc) globalMaxInfLoc = maxInf;
        });

        // [하이브리드] 비교되는 두 그룹 전체의 평균 반입→수술 간격(avgGap)을 공유 기준으로 사용 (모든 차트 동기화)
        let gapSum = 0, gapCnt = 0;
        [groupTarget, groupControl].forEach(grp => grp.forEach(r => {
            if (r.arrivalDate && r.surgeryDate) { const g = Math.round((new Date(r.surgeryDate) - new Date(r.arrivalDate)) / 86400000); if (g > 0) { gapSum += g; gapCnt++; } }
        }));
        const avgGap = gapCnt > 0 ? Math.round(gapSum / gapCnt) : 7;

        const fixedOptions = { labels: globalLabels, minSbp: globalMinSbp, maxSbp: globalMaxSbp, minWt: globalMinWt, maxWt: globalMaxWt, maxPod: globalMaxPod, minAge: globalMinAge, maxAge: globalMaxAge, maxAreLoc: globalMaxAreLoc, maxInfLoc: globalMaxInfLoc, minX: -avgGap - 2, avgGap: avgGap };

        const getTitleStr = (c, grpName) => {
            let parts = [];
            if(c.useIncWt) parts.push(`${c.incWtTp} ${c.incWtDir==='up'?'≥':'<'}${c.incWtVal}g`); if(c.useIncPod) parts.push(`POD ${c.incPodDir==='up'?'≥':'<'}${c.incPodVal}일`);
            if(c.useIncCod && c.incCodChks.length) parts.push(`COD(${c.incCodChks.join(',')})`); if(c.useIncAre && c.incAreChks.length) parts.push(`ARE(${c.incAreChks.join(',')})`);
            if(c.useIncInf) parts.push(`Inf(${c.incInfTp}/${c.incInfSz})`);
            if(parts.length === 0) return `${grpName}: 조건 없음(전체)`;
            return `${grpName}: ` + parts.join(' & ');
        };

        let titleA = getTitleStr(critA, mode === 'single' ? 'Target' : 'Group A') + ` (n=${groupTarget.length})`;
        let titleB = (mode === 'single' ? `Control: 조건 미충족` : getTitleStr(critB, 'Group B')) + ` (n=${groupControl.length})`;

        const groupsData = [ { name: titleA, color: CH_UNIT_COLORS[0], rats: groupTarget }, { name: titleB, color: CH_UNIT_COLORS[1], rats: groupControl } ];
        renderUnifiedTimeline(groupsData, container);
        if (typeof ceUnitOverlay === 'function')
            ceUnitOverlay(container, [
                { key: 'A', label: mode === 'single' ? '조건 충족' : 'Group A', color: CH_UNIT_COLORS[0], rats: groupTarget },
                { key: 'B', label: mode === 'single' ? '조건 미충족' : 'Group B', color: CH_UNIT_COLORS[1], rats: groupControl }
            ], measByRat, '조건 겹쳐 보기', `${titleA} · ${titleB}.`);

        await runRatListAnalysis(groupTarget, 'trend-res-low', '_tr_low', titleA, fixedOptions, 'low');
        await runRatListAnalysis(groupControl, 'trend-res-high', '_tr_high', titleB, fixedOptions, 'high');

    } catch (e) { console.error(e); container.innerHTML = `<p style="color:red">분석 중 오류 발생: ${e.message}</p>`; }
}

async function loadGroupComparison() {
    { const ov = document.getElementById('batch-overlay-wrapper'); if (ov) ov.remove(); }
    compScatterCharts = {}; compScatterDataCache = {}; compFilterState = {};
    syncChartsSbp = []; syncChartsWt = []; activeCrosshairValSbp = null; activeCrosshairValWt = null;

    const getSelected = (id) => Array.from(document.querySelectorAll(`#${id} .grp-checkbox:checked`)).map(cb => cb.value);
    const grpA = getSelected('grp-list-a'); const grpB = getSelected('grp-list-b'); const grpC = getSelected('grp-list-c');

    const activeGroups = [];
    if(grpA.length > 0) activeGroups.push({ name: 'Group A', selectedVals: grpA });
    if(grpB.length > 0) activeGroups.push({ name: 'Group B', selectedVals: grpB });
    if(grpC.length > 0) activeGroups.push({ name: 'Group C', selectedVals: grpC });

    if(activeGroups.length < 2) return alert("비교를 위해 최소 2개 그룹을 세팅해주세요.");

    const container = document.getElementById('comp-res-area');
    container.innerHTML = '<div class="loader"></div> 그룹 데이터 범위 계산 중...';

    let globalLabels = []; let globalMaxSbp = 0, globalMaxWt = 0, globalMaxPod = 0; let globalMinSbp = 9999, globalMinWt = 9999;
    let allRatIds = []; let allRatsObj = []; let surgeryMap = {}; let globalMaxAge = 0, globalMinAge = 999;

    try {
        const allTargetVals = []; activeGroups.forEach(g => allTargetVals.push(...g.selectedVals));
        const targetCohorts = [...new Set(allTargetVals.map(v => v.split('||')[0]))];

        const ratPromises = targetCohorts.map(c => db.collection("rats").where("cohort", "==", c).get());
        const ratSnaps = await Promise.all(ratPromises);

        ratSnaps.forEach(snap => {
            snap.forEach(d => {
                const r = d.data(); const key = `${r.cohort}||${r.group || 'G1'}`;
                if (allTargetVals.includes(key)) {
                    allRatsObj.push(r); allRatIds.push(r.ratId); if(r.surgeryDate) surgeryMap[r.ratId] = r.surgeryDate;
                    const arrAge = r.arrivalAge ? Number(r.arrivalAge) : 6;
                    if(arrAge < globalMinAge) globalMinAge = arrAge;
                    let endAge = arrAge;
                    if(r.status === '사망' && r.deathDate && r.arrivalDate) endAge = arrAge + ((new Date(r.deathDate) - new Date(r.arrivalDate))/(1000*60*60*24*7));
                    else if(r.arrivalDate) endAge = arrAge + (daysBetween(r.arrivalDate) / 7);
                    if(endAge > globalMaxAge) globalMaxAge = endAge;
                    if(r.surgeryDate && r.deathDate) { const pod = Math.floor((new Date(r.deathDate) - new Date(r.surgeryDate))/(1000*60*60*24)); if(pod > globalMaxPod) globalMaxPod = pod; }
                }
            });
        });

        const measByRat = await chFetchMeasByRatIds(allRatIds);

        let globalMaxX = 0; const unionStandardTicks = new Set();
        allRatsObj.forEach(r => {
            (measByRat[r.ratId] || []).forEach(v => {
                let pod = null;
                if (v.timepoint === 'Arrival') pod = (r.arrivalDate && r.surgeryDate) ? Math.floor((new Date(r.arrivalDate) - new Date(r.surgeryDate)) / 86400000) : null;
                else if (globalPodMap.hasOwnProperty(v.timepoint)) pod = globalPodMap[v.timepoint];
                else if (r.surgeryDate && v.date) pod = Math.floor((new Date(v.date) - new Date(r.surgeryDate)) / 86400000);

                if (pod !== null) { if (pod > globalMaxX) globalMaxX = pod; }
                if (v.sbp) { const s = Number(v.sbp); if (s > globalMaxSbp) globalMaxSbp = s; if (s < globalMinSbp) globalMinSbp = s; }
                if (v.weight) { const w = Number(v.weight); if (w > globalMaxWt) globalMaxWt = w; if (w < globalMinWt) globalMinWt = w; }
                if (v.timepoint && globalPodMap.hasOwnProperty(v.timepoint)) unionStandardTicks.add(v.timepoint);
            });
        });

        // [하이브리드] 비교되는 모든 쥐 전체의 평균 반입→수술 간격(avgGap) 공유
        let gapSum = 0, gapCnt = 0;
        allRatsObj.forEach(r => {
            if (r.arrivalDate && r.surgeryDate) { const g = Math.round((new Date(r.surgeryDate) - new Date(r.arrivalDate)) / 86400000); if (g > 0) { gapSum += g; gapCnt++; } }
        });
        const avgGap = gapCnt > 0 ? Math.round(gapSum / gapCnt) : 7;

        const fixedOptions = { minX: -avgGap - 2, maxX: globalMaxX + 2, minSbp: globalMinSbp, maxSbp: globalMaxSbp, minWt: globalMinWt, maxWt: globalMaxWt, minAge: globalMinAge, maxAge: globalMaxAge, standardTicks: Array.from(unionStandardTicks), avgGap: avgGap };

        container.innerHTML = '';
        const grpColors = CH_UNIT_COLORS;
        const groupsData = activeGroups.map((g, i) => ({ name: g.name + ' · ' + g.selectedVals.map(v => 'C' + v.replace('||', ' ')).join(', '), color: grpColors[i % grpColors.length], rats: allRatsObj.filter(r => g.selectedVals.includes(`${r.cohort}||${r.group || 'G1'}`)) }));
        renderUnifiedTimeline(groupsData, container);
        if (typeof ceUnitOverlay === 'function')
            ceUnitOverlay(container, groupsData.map((g, i) => ({ key: 'u' + i, label: g.name, color: g.color, rats: g.rats })), measByRat, '그룹 겹쳐 보기');

        let globalMaxAreLoc = 0; let globalMaxInfLoc = 0; const infTps = ['D2', 'W1', 'W4', 'W8', 'W12'];

        activeGroups.forEach(g => {
            const ratsInGroup = allRatsObj.filter(r => g.selectedVals.includes(`${r.cohort}||${r.group || 'G1'}`));
            const locStats = {}; const infStats = {}; infTps.forEach(tp => infStats[tp] = 0);
            ratsInGroup.forEach(r => {
                if (r.areList && Array.isArray(r.areList)) { r.areList.forEach(loc => { let locStr = loc.side; if (loc.side !== 'BA' && loc.art && loc.art !== '-') locStr += ' ' + loc.art; if (!locStats[locStr]) locStats[locStr] = 0; locStats[locStr]++; }); }
                const isSurgFail = (r.cod || extractLegacyCod(r.codFull)) === 'Surgical Failure';
                if (!isSurgFail && r.mrDates && Array.isArray(r.mrDates)) { r.mrDates.forEach(mr => { if (infTps.includes(mr.timepoint) && mr.date && mr.infarctSize && mr.infarctSize !== 'None') infStats[mr.timepoint]++; }); }
            });
            const maxAre = Math.max(0, ...Object.values(locStats)); if (maxAre > globalMaxAreLoc) globalMaxAreLoc = maxAre;
            const maxInf = Math.max(0, ...Object.values(infStats)); if (maxInf > globalMaxInfLoc) globalMaxInfLoc = maxInf;
        });

        fixedOptions.maxAreLoc = globalMaxAreLoc; fixedOptions.maxInfLoc = globalMaxInfLoc;

        for(let i=0; i<activeGroups.length; i++) {
            const g = activeGroups[i];
            const colDiv = document.createElement('div'); colDiv.className = 'comp-col'; colDiv.id = `comp-res-grp-${i}`; container.appendChild(colDiv);
            const title = `${g.name} : ${g.selectedVals.map(v => v.replace('||', '(') + ')').join(', ')}`;
            await runCohortAnalysis(g.selectedVals, `comp-res-grp-${i}`, `_grp_${i}`, fixedOptions, title);
        }
        compAlignSoon();
    } catch(e) { console.error("Group Scale Calc Error", e); }
}

async function runCohortAnalysis(targetGroups, targetDivId, uniqueSuffix = '', fixedOptions = null, customTitle = null) {
    const resDiv = document.getElementById(targetDivId);
    let headerHtml = '';
    if (customTitle) { headerHtml = `<div style="position:sticky; top:60px; z-index:80; background:var(--sheet); padding:10px; border-bottom:2px solid var(--ink); margin-bottom:15px; text-align:center;"><span style="font-weight:bold; color:var(--ink); font-size:1rem;">${customTitle}</span></div>`; }
    resDiv.innerHTML = headerHtml + `<div class="loader"></div> 데이터 분석 중...`;

    try {
        const targetCohorts = [...new Set(targetGroups.map(g => g.split('||')[0]))];
        const ratPromises = targetCohorts.map(c => db.collection("rats").where("cohort", "==", c).get());
        const ratSnaps = await Promise.all(ratPromises);
        let rats = []; const ratInfoMap = {};

        ratSnaps.forEach(snap => { snap.forEach(d => { const r = d.data(); const key = `${r.cohort}||${r.group || 'G1'}`; if (targetGroups.includes(key) && (!(fixedOptions && fixedOptions.ratFilter) || fixedOptions.ratFilter(r))) { rats.push(r); ratInfoMap[r.ratId] = r; } }); });
        if (rats.length === 0) { resDiv.innerHTML = headerHtml + "<div style='padding:20px; text-align:center;'>선택한 그룹에 데이터가 없습니다.</div>"; return; }

        const deadRats = rats.filter(r => r.status === "사망");
        rats.sort((a, b) => a.ratId.localeCompare(b.ratId));
        const ratIds = rats.map(r => r.ratId);

        const measByRat = await chFetchMeasByRatIds(ratIds);

        // [하이브리드] 수술 후 = 실제 POD(수술일 기준), 수술 전 = 반입→수술 구간을 '전체 평균 간격(avgGap)'에 비율 정규화.
        // → Arrival(반입)은 모든 쥐가 x=-avgGap 한 점에, D0(수술)는 모두 x=0에 정렬됨. 개체별 간격 차이는 pre-op 구간에서 미세 변형으로만 흡수.
        let gapSum = 0, gapCnt = 0;
        rats.forEach(r => {
            if (r.arrivalDate && r.surgeryDate) { const g = Math.round((new Date(r.surgeryDate) - new Date(r.arrivalDate)) / 86400000); if (g > 0) { gapSum += g; gapCnt++; } }
        });
        const avgGap = (fixedOptions && fixedOptions.avgGap !== undefined) ? fixedOptions.avgGap : (gapCnt > 0 ? Math.round(gapSum / gapCnt) : 7);
        const dynamicArrivalPod = -avgGap;   // Arrival 앵커 위치 (틱/라벨용)
        const dynamicD00Pod = null;           // D00도 날짜대로 정규화되므로 평균 스냅 안 함

        let globalMinX = 9999, globalMaxX = -9999;
        const scatterDataWt = [], scatterDataSbp = []; const existTicksWt = new Set(), existTicksSbp = new Set(); const tickLabelMap = {};
        let maxDataPod = 0, minWt = 9999, maxWt = 0, minSbp = 9999, maxSbp = 0;

        rats.forEach(r => {
            const rid = r.ratId;
            const arrAge = r.arrivalAge ? Number(r.arrivalAge) : 6; const arrDt = r.arrivalDate ? new Date(r.arrivalDate) : null;

            (measByRat[rid] || []).forEach(d => {
                let labelText = d.timepoint; if (!labelText || labelText === 'Manual') labelText = d.date;

                let xVal = null;
                if (window.isAgeMode) {
                    if (arrDt && d.date) xVal = arrAge + (new Date(d.date) - arrDt) / (1000 * 60 * 60 * 24 * 7);
                } else if (d.timepoint === 'Arrival') {
                    xVal = dynamicArrivalPod; labelText = 'Arrival';
                } else {
                    const rawPod = getPodForLabel(d.timepoint, r.surgeryDate, d.date);
                    if (rawPod === null) { xVal = null; }
                    else if (rawPod >= 0) { xVal = rawPod; if (d.timepoint === 'Manual' || !d.timepoint) labelText = `D${rawPod}`; } // 수술 후: 실제 POD 그대로
                    else { // 수술 전: 반입 후 경과일(k)/개체 간격(g)로 [-avgGap, 0] 구간에 비율 정규화
                        const g = arrDt ? Math.round((new Date(r.surgeryDate) - arrDt) / 86400000) : 0;
                        const k = (arrDt && d.date) ? Math.round((new Date(d.date) - arrDt) / 86400000) : null;
                        if (arrDt && g > 0 && k !== null) { const kk = Math.max(0, Math.min(k, g)); xVal = -avgGap * (1 - kk / g); }
                        else { xVal = rawPod; }
                        if (d.timepoint === 'Manual' || !d.timepoint) labelText = `D${rawPod}`; // 툴팁엔 진짜 POD
                    }
                }

                if (xVal !== null) {
                    if (xVal > maxDataPod) maxDataPod = xVal; if (xVal < globalMinX) globalMinX = xVal; if (xVal > globalMaxX) globalMaxX = xVal;
                    const jitter = window.isAgeMode ? 0 : (Math.random() - 0.5) * 0.4; const groupX = window.isAgeMode ? Math.round(xVal * 7) / 7 : Math.round(xVal);

                    if (d.weight) { scatterDataWt.push({ x: xVal + jitter, y: d.weight, rid: rid, label: labelText, realX: xVal, gk: chGk(r) }); existTicksWt.add(groupX); if (d.weight < minWt) minWt = d.weight; if (d.weight > maxWt) maxWt = d.weight; }
                    if (d.sbp) { scatterDataSbp.push({ x: xVal + jitter, y: d.sbp, rid: rid, label: labelText, realX: xVal, gk: chGk(r) }); existTicksSbp.add(groupX); if (d.sbp < minSbp) minSbp = d.sbp; if (d.sbp > maxSbp) maxSbp = d.sbp; }
                    if (!window.isAgeMode && (!tickLabelMap[groupX] || globalPodMap.hasOwnProperty(labelText))) tickLabelMap[groupX] = labelText;
                }
            });
        });

        const actualMinX = (fixedOptions && fixedOptions.minX !== undefined) ? fixedOptions.minX : (Math.min(globalMinX, dynamicArrivalPod) - 2);

        const standardKeys = Object.keys(globalPodMap).filter(k => k === 'D0' || k === 'D2' || k.startsWith('W'));
        standardKeys.forEach(k => { tickLabelMap[globalPodMap[k]] = k; });

        const getColLabel = (val) => window.isAgeMode ? `${val.toFixed(1)}w` : (val === dynamicArrivalPod ? "Arrival" : (val < 0 ? `D${val}` : (tickLabelMap[val] || `D${val}`)));
        const podToLabel = (pod) => pod === dynamicArrivalPod ? "Arrival" : (pod < 0 ? `D${pod}` : (tickLabelMap[pod] || `D${pod}`));

        const getRangeX = (ticksSet) => { if (ticksSet.size === 0) return { min: actualMinX, max: 14 }; const arr = Array.from(ticksSet).sort((a, b) => a - b); const minVal = (arr[0] < actualMinX) ? (arr[0] - 2) : actualMinX; return { min: minVal, max: arr[arr.length - 1] + 2 }; };
        const rangeWtX = fixedOptions ? { min: fixedOptions.minX, max: fixedOptions.maxX } : getRangeX(existTicksWt);
        const rangeSbpX = fixedOptions ? { min: fixedOptions.minX, max: fixedOptions.maxX } : getRangeX(existTicksSbp);

        const calcYRange = (minVal, maxVal, defaultMin, defaultMax) => { if (minVal === 9999) return { min: defaultMin, max: defaultMax }; const diff = maxVal - minVal; const padding = diff === 0 ? 20 : diff * 0.12; const step = diff > 120 ? 20 : 10; return { min: Math.max(0, Math.floor((minVal - padding) / step) * step), max: Math.ceil((maxVal + padding) / step) * step }; };
        const rangeWtY = (fixedOptions && fixedOptions.maxWt !== undefined) ? calcYRange(fixedOptions.minWt !== undefined ? fixedOptions.minWt : minWt, fixedOptions.maxWt, 0, 500) : calcYRange(minWt, maxWt, 0, 500);
        const rangeSbpY = (fixedOptions && fixedOptions.maxSbp !== undefined) ? calcYRange(fixedOptions.minSbp !== undefined ? fixedOptions.minSbp : minSbp, fixedOptions.maxSbp, 0, 250) : calcYRange(minSbp, maxSbp, 0, 250);

        const avgsWt = {}, avgsSbp = {};
        const calcAvg = (dataset, targetObj, isInt) => { const map = {}; dataset.forEach(p => { const roundedX = window.isAgeMode ? (Math.round(p.realX * 7) / 7) : Math.round(p.realX); if (!map[roundedX]) map[roundedX] = { sum: 0, cnt: 0 }; map[roundedX].sum += p.y; map[roundedX].cnt++; }); Object.keys(map).forEach(x => { targetObj[x] = isInt ? Math.round(map[x].sum / map[x].cnt) : (map[x].sum / map[x].cnt).toFixed(1); }); };
        calcAvg(scatterDataWt, avgsWt, false); calcAvg(scatterDataSbp, avgsSbp, true);

        const avgLineWt = Object.keys(avgsWt).map(pod => ({ x: Number(pod), y: avgsWt[pod] })).sort((a, b) => a.x - b.x);
        const avgLineSbp = Object.keys(avgsSbp).map(pod => ({ x: Number(pod), y: avgsSbp[pod] })).sort((a, b) => a.x - b.x);

        let surgAgeSum = 0, surgAgeCnt = 0; let smpHist = 0, smpCast = 0, smpFail = 0, smpBlood = 0; const mrStats = {};
        const podDaysMap = { 'D00': -1, 'D0': 0, 'D2': 2, 'W1': 7, 'W2': 14, 'W3': 21, 'W4': 28, 'W5': 35, 'W6': 42, 'W7': 49, 'W8': 56, 'W9': 63, 'W10': 70, 'W11': 77, 'W12': 84 };
        let sampleModalRows = '';

        rats.forEach(r => {
            if(r.sampleType === 'Histology') smpHist++; else if(r.sampleType === 'Cast') smpCast++; else if(r.sampleType === 'Fail') smpFail++; if((r.bloodTests || []).length) smpBlood++;
            let mrDiffStr = '-';
            if(r.sampleDate && r.mrDates && r.mrDates.length > 0) { const validMr = r.mrDates.filter(m => m.date).sort((a,b) => new Date(a.date) - new Date(b.date)); if(validMr.length > 0) { const diff = Math.round((new Date(r.sampleDate) - new Date(validMr[validMr.length - 1].date)) / 86400000); mrDiffStr = diff >= 0 ? `+${diff}` : `${diff}`; } }
            sampleModalRows += `<tr style="border-bottom:1px solid #eee;"><td style="padding:8px; text-align:center;"><button class="ch-rat-link" data-rat-modal="${chEsc(r.ratId)}">${chEsc(r.ratId)}</button> <span style="font-size:0.75rem; color:${r.status==='생존'?'green':'var(--red)'};">(${r.status})</span></td><td style="padding:8px; text-align:center;"><span style="color:${r.sampleType==='Fail'?'var(--red)':'var(--navy)'}; font-weight:bold;">${chEsc(r.sampleType||'-')}</span></td><td style="padding:8px; text-align:center;">${r.sampleDate||'-'}</td><td style="padding:8px; text-align:center; color:#b45309; font-weight:bold;">${mrDiffStr !== '-' ? mrDiffStr + '일' : '-'}</td><td style="padding:8px; font-size:0.8rem;">${chEsc(typeof bloodTestsText === 'function' ? bloodTestsText(r.bloodTests) : '')}</td><td style="padding:8px;">${chEsc(r.sampleMemo||'')}</td></tr>`;

            if(r.arrivalDate && r.surgeryDate) { const diff = new Date(r.surgeryDate) - new Date(r.arrivalDate); surgAgeSum += (r.arrivalAge ? Number(r.arrivalAge) : 6) + (diff / 604800000); surgAgeCnt++; }
            if(r.surgeryDate && r.mrDates) {
                const arrAge = r.arrivalAge ? Number(r.arrivalAge) : 6; const surgDt = new Date(r.surgeryDate); const arrDt = r.arrivalDate ? new Date(r.arrivalDate) : null;
                r.mrDates.forEach(mr => {
                    if(mr.timepoint === 'Death') return;
                    const expDays = podDaysMap[mr.timepoint];
                    if(expDays !== undefined && mr.date) {
                        const mrDt = new Date(mr.date); if(isNaN(mrDt.getTime())) return;
                        if(!mrStats[mr.timepoint]) mrStats[mr.timepoint] = { sum:0, cnt:0, sumAge:0, ageCnt:0 };
                        if(!isNaN(surgDt.getTime())) { mrStats[mr.timepoint].sum += ((mrDt - surgDt) / 86400000) - expDays; mrStats[mr.timepoint].cnt++; }
                        let age = NaN; if(arrDt && !isNaN(arrDt.getTime())) age = arrAge + ((mrDt - arrDt) / 604800000); else if(!isNaN(surgDt.getTime())) age = 7.5 + ((mrDt - surgDt) / 604800000);
                        if(!isNaN(age)) { mrStats[mr.timepoint].sumAge += age; mrStats[mr.timepoint].ageCnt++; }
                    }
                });
            }
        });

        const avgSurgAge = surgAgeCnt > 0 ? (surgAgeSum/surgAgeCnt).toFixed(1) : '-';
        const mrKeys = Object.keys(mrStats).sort((a,b) => podDaysMap[a] - podDaysMap[b]);
        const mrHtml = mrKeys.length === 0 ? '<span style="color:var(--ink-soft);">데이터 없음</span>' : mrKeys.map(k => {
            const stat = mrStats[k]; let devStr = '-'; if(stat.cnt > 0) { const avgDev = (stat.sum / stat.cnt).toFixed(1); devStr = avgDev > 0 ? `+${avgDev}` : avgDev; }
            let ageStr = '-'; let printCnt = stat.cnt > 0 ? stat.cnt : stat.ageCnt; if(stat.ageCnt > 0) ageStr = (stat.sumAge / stat.ageCnt).toFixed(1);
            if (k === 'D00' || k === 'D0') return `<span class="mono" style="background:var(--sheet); border:1px solid var(--ink); padding:3px 8px; border-radius:2px; font-size:0.85rem;"><b>${k}</b>: ${ageStr}주령 (n=${printCnt})</span>`;
            else return `<span class="mono" style="background:var(--sheet); border:1px solid var(--ink); padding:3px 8px; border-radius:2px; font-size:0.85rem;"><b>${k}</b>: ${ageStr}주령 / 편차 ${devStr}일 (n=${printCnt})</span>`;
        }).join('');

        const infTps = ['D2', 'W1', 'W4', 'W8', 'W12'];
        const infStats = {}; infTps.forEach(tp => infStats[tp] = { validN: 0, hasData: 0, none: 0, small: 0, large: 0, locR: 0, locL: 0, locBoth: 0 });

        rats.forEach(r => {
            const isSurgFail = (r.cod || extractLegacyCod(r.codFull)) === 'Surgical Failure';
            if (isSurgFail) return;
            infTps.forEach(tp => infStats[tp].validN++);
            if (r.mrDates && Array.isArray(r.mrDates)) { r.mrDates.forEach(mr => { if (infTps.includes(mr.timepoint) && mr.date) { infStats[mr.timepoint].hasData++; if (mr.infarctSize === 'Small') infStats[mr.timepoint].small++; else if (mr.infarctSize === 'Large') infStats[mr.timepoint].large++; else infStats[mr.timepoint].none++; if (mr.infarctLoc === 'R') infStats[mr.timepoint].locR++; else if (mr.infarctLoc === 'L') infStats[mr.timepoint].locL++; else if (mr.infarctLoc === 'Both') infStats[mr.timepoint].locBoth++; } }); }
        });

        let surgFailN = 0, areO = 0, areX = 0, totalMicro = 0, totalMacro = 0, totalUnk = 0, areDetailRows = ''; const areLocStats = {};

        rats.forEach(r => {
            const cod = r.cod || extractLegacyCod(r.codFull) || '';
            if (cod === 'Surgical Failure') surgFailN++;
            let myMicro = 0, myMacro = 0, myUnk = 0, hasAre = false;
            if (r.are) {
                if (r.are.startsWith('O')) {
                    areO++; hasAre = true;
                    if (r.areCounts) { myMicro = Number(r.areCounts.micro) || 0; myMacro = Number(r.areCounts.macro) || 0; myUnk = Number(r.areCounts.unk) || 0; }
                    else { if(r.are.includes('micro')) myMicro = 1; else if(r.are.includes('macro')) myMacro = 1; else myUnk = 1; }
                    totalMicro += myMicro; totalMacro += myMacro; totalUnk += myUnk;
                    if (r.areList && Array.isArray(r.areList)) { r.areList.forEach(loc => { let locStr = loc.side; if (loc.side !== 'BA' && loc.art && loc.art !== '-') locStr += ' ' + loc.art; if (!areLocStats[locStr]) areLocStats[locStr] = { micro: 0, macro: 0, unk: 0 }; if (loc.type === 'micro') areLocStats[locStr].micro++; else if (loc.type === 'macro') areLocStats[locStr].macro++; else areLocStats[locStr].unk++; }); }
                } else if (r.are === 'X') { areX++; }
            }
            if (hasAre) { areDetailRows += `<tr style="border-bottom:1px solid #eee;"><td style="padding:8px; text-align:center;"><button class="ch-rat-link" data-rat-modal="${chEsc(r.ratId)}">${chEsc(r.ratId)}</button></td><td style="padding:8px; text-align:center;">${myMicro}</td><td style="padding:8px; text-align:center;">${myMacro}</td><td style="padding:8px; text-align:center;">${myUnk}</td><td style="padding:8px; text-align:center; font-weight:bold; color:var(--red);">총 ${myMicro + myMacro + myUnk}개</td></tr>`; }
        });

        const totalN = rats.length; const validN = totalN - surgFailN; const rateTotal = totalN > 0 ? ((areO / totalN) * 100).toFixed(1) : 0; const rateValid = validN > 0 ? ((areO / validN) * 100).toFixed(1) : 0; const totalAreCount = totalMicro + totalMacro + totalUnk; const areTableId = `areTable${uniqueSuffix}`; const areLocChartId = `areLocChart${uniqueSuffix}`;

        let finalHtml = headerHtml;
        finalHtml += `<div id="sample-modal-${uniqueSuffix}" role="dialog" aria-modal="true" aria-label="샘플 획득 상세 내역" onclick="if(event.target===this)this.style.display='none'" style="display:none; position:fixed; top:0; left:0; width:100%; height:100%; background:rgba(0,0,0,0.6); z-index:9999; justify-content:center; align-items:center;"><div style="background:var(--sheet); padding:20px; border-radius:2px; border:1px solid var(--ink); width:95%; max-width:700px; max-height:85vh; overflow-y:auto;"><div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid var(--ink); padding-bottom:10px; margin-bottom:15px;"><h3 style="margin:0; color:var(--ink);">샘플 획득 상세 내역 (총 <span class="mono">${rats.length}</span>마리)</h3><button class="btn-red btn-small" onclick="document.getElementById('sample-modal-${uniqueSuffix}').style.display='none'">닫기 ✖</button></div><table style="width:100%; border-collapse:collapse; font-size:0.9rem;"><thead><tr style="text-align:center;"><th style="padding:8px;">Rat ID</th><th style="padding:8px;">종류</th><th style="padding:8px;">채취일</th><th style="padding:8px;">마지막 MR 기준</th><th style="padding:8px;">혈액검사</th><th style="padding:8px;">메모</th></tr></thead><tbody>${sampleModalRows || '<tr><td colspan="6" style="text-align:center; padding:15px;">데이터가 없습니다.</td></tr>'}</tbody></table></div></div>`;
        finalHtml += `<div class="card" data-sec="info"><h4 style="margin-top:0; color:var(--ink); border-bottom:1px solid var(--ink); padding-bottom:6px;">기본 정보 요약</h4><div class="info-grid" style="grid-template-columns: repeat(2, 1fr); margin-bottom:10px;"><div class="info-item"><b>평균 수술 주령</b><br><span class="mono" style="color:var(--ink); font-size:1.2rem;">${avgSurgAge} 주</span></div><div class="info-item" style="cursor:pointer; background:var(--stock-canary-soft); border:1px solid #E3C55C;" onclick="document.getElementById('sample-modal-${uniqueSuffix}').style.display='flex'"><b>획득 샘플 수</b> <span style="font-size:0.75rem; color:var(--red);">(클릭하여 상세확인)</span><br><span style="font-size:0.9rem;">Histology: <b>${smpHist}</b> / Cast: <b>${smpCast}</b> / Fail: <b>${smpFail}</b> · 혈액검사: <b>${smpBlood}</b></span></div></div><div style="background:var(--paper); padding:10px; border-radius:2px; border:1px solid var(--rule);"><b style="font-size:0.9rem; color:var(--ink);">MR 촬영 편차 (수술일 기준)</b><div style="display:flex; flex-wrap:wrap; gap:8px; margin-top:5px;">${mrHtml}</div></div></div>`;
        finalHtml += `<div class="card" data-sec="are"><h4 style="margin-top:0; margin-bottom:10px; color:var(--ink); border-bottom:1px solid var(--ink); padding-bottom:6px;">ARE 발생률 (마리 수 기준)</h4><div style="background:var(--stock-blue-soft); padding:10px; border-radius:2px; margin-bottom:15px; border:1px solid var(--ink-blue);"><b style="color:var(--ink); font-size:1.05rem;">총 발견된 ARE: <span class="mono">${totalAreCount}</span>개</b> <span class="mono" style="font-size:0.85rem; color:var(--ink-soft); margin-left:5px;">(micro: <b>${totalMicro}</b>개 / macro: <b>${totalMacro}</b>개 / 미확인: <b>${totalUnk}</b>개)</span></div><div style="margin-bottom: 15px;"><div style="display:flex; justify-content:space-between; font-size:0.85rem; margin-bottom:5px; color:var(--ink-soft);"><span>전체 기준 (Total N = ${totalN})</span><span style="font-weight:bold; color:#333;">${areO} / ${totalN} (${rateTotal}%)</span></div><div style="width:100%; background:var(--rule); height:14px; border-radius:2px; overflow:hidden;"><div style="width:${rateTotal}%; background:var(--ink-blue); height:100%;"></div></div></div><div style="margin-bottom: 15px;"><div style="display:flex; justify-content:space-between; font-size:0.85rem; margin-bottom:5px; color:var(--ink-soft);"><span>Surgical Failure 제외 (Valid N = ${validN})</span><span style="font-weight:bold; color:#333;">${areO} / ${validN} (${rateValid}%)</span></div><div style="width:100%; background:var(--rule); height:14px; border-radius:2px; overflow:hidden;"><div style="width:${rateValid}%; background:var(--stock-canary); height:100%;"></div></div></div><div style="margin-top:20px; border-top:1px dashed var(--rule); padding-top:15px; margin-bottom:15px;"><div style="display:flex; gap:16px; flex-wrap:wrap; align-items:flex-start;"><div style="flex:3 1 300px; min-width:0;"><h5 style="text-align:center; color:var(--ink); margin:0 0 10px;">ARE 발생 부위별 분포</h5><div style="height:320px; position:relative;"><canvas id="${areLocChartId}"></canvas></div></div>${window.AreMap && AreMap.statsHtml(rats) ? `<div style="flex:2 1 220px; min-width:0;">${AreMap.statsHtml(rats)}</div>` : ''}</div></div><button class="data-toggle-btn" onclick="toggleDisplay('${areTableId}')" style="width:100%; margin-top:5px;">▼ ARE 발생 개체 상세 목록 보기</button><div id="${areTableId}" class="data-detail-box" style="display:none; margin-top:10px;"><table style="width:100%; border-collapse:collapse; font-size:0.85rem;"><thead><tr style="background:#f5f5f5;"><th style="padding:8px;">Rat ID</th><th style="padding:8px;">Micro 갯수</th><th style="padding:8px;">Macro 갯수</th><th style="padding:8px;">미확인 갯수</th><th style="padding:8px; color:var(--red);">발견합계</th></tr></thead><tbody>${areDetailRows || '<tr><td colspan="5" style="text-align:center; padding:15px; color:var(--ink-soft);">ARE 발생 개체가 없습니다.</td></tr>'}</tbody></table></div></div>`;

        const infSizeChartId = `infSizeChart${uniqueSuffix}`; const infLocChartId = `infLocChart${uniqueSuffix}`;
        finalHtml += `<div class="card" data-sec="inf"><h4 style="margin-top:0; margin-bottom:10px; color:var(--ink); border-bottom:1px solid var(--ink); padding-bottom:6px;">시점별 뇌경색(Infarction) 현황</h4><div style="font-size:0.8rem; color:var(--ink-soft); margin-bottom:10px;">* Surgical Failure를 제외한 Valid N 기준입니다. 막대에 마우스를 올리면 상세 수치가 나타납니다.</div><div style="display:flex; gap:20px; flex-wrap:wrap;"><div style="flex:1; min-width:300px;"><h5 style="text-align:center; color:var(--ink-soft); margin-bottom:5px;">Infarction 발생 비율 (크기별)</h5><div style="height:250px; position:relative;"><canvas id="${infSizeChartId}"></canvas></div></div><div style="flex:1; min-width:300px;"><h5 style="text-align:center; color:var(--ink-soft); margin-bottom:5px;">Infarction 발생 위치</h5><div style="height:250px; position:relative;"><canvas id="${infLocChartId}"></canvas></div></div></div></div>`;

        const sChartId = `survChart${uniqueSuffix}`, sTableId = `survTable${uniqueSuffix}`;
        const codChartId = `codChart${uniqueSuffix}`, areChartId = `areChart${uniqueSuffix}`;
        const bpChartId = `coChartSbp${uniqueSuffix}`, bpTableId = `coTableSbp${uniqueSuffix}`;
        const wtChartId = `coChartWt${uniqueSuffix}`, wtTableId = `coTableWt${uniqueSuffix}`;
        const chartHeight = "500px";

        if (deadRats.length > 0) {
            deadRats.sort((a, b) => { const cA = Number(a.cohort) || 0; const cB = Number(b.cohort) || 0; if (cA !== cB) return cA - cB; return a.ratId.localeCompare(b.ratId); });
            let survTable = `<table><tr><th>ID</th><th>사망일</th><th>시점</th></tr>`; let totalPod = 0, validPodCnt = 0;
            deadRats.forEach(r => { const pod = r.surgeryDate && r.deathDate ? Math.floor((new Date(r.deathDate) - new Date(r.surgeryDate)) / 86400000) : '?'; if (pod !== '?') { totalPod += pod; validPodCnt++; } const displayCod = r.cod || extractLegacyCod(r.codFull) || '미기록'; const secCodStr = (r.codSec && r.codSec.length > 0) ? ` <span style="color:#b45309; font-weight:bold;">(+${r.codSec.map(chEsc).join(', ')})</span>` : ''; survTable += `<tr><td><button class="ch-rat-link" data-rat-modal="${chEsc(r.ratId)}">${chEsc(r.ratId)}</button></td><td>${r.deathDate || '-'}</td><td>POD ${pod}<br><span style="font-size:0.8em; color:var(--ink-soft)">${chEsc(displayCod)}${secCodStr}</span></td></tr>`; });
            survTable += `</table>`; const avgPodStr = validPodCnt > 0 ? (totalPod / validPodCnt).toFixed(1) + '일' : '-';

            // 🔥 체크박스 UI 삽입
            const survHeaderHtml = `
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px; border-bottom:1px solid var(--ink); padding-bottom:6px;">
                    <h4 style="margin:0;">사망 분석 (${deadRats.length}) · 생존율 <span class="mono" style="font-size:0.8rem; color:var(--ink-soft); margin-left:10px; font-weight:normal;" id="surv-avg-txt${uniqueSuffix}">사망 개체 평균 POD ${avgPodStr.replace('일', '')}</span></h4>
                    <div style="display:flex; gap:15px; font-size:0.85rem;">
                        <label style="cursor:pointer; display:flex; align-items:center;"><input type="checkbox" id="chk-exc-surgfail${uniqueSuffix}" onchange="updateSurvivalChart('${uniqueSuffix}', '${sChartId}')" style="margin-right:5px;">Surgical Failure 제외</label>
                        <label style="cursor:pointer; display:flex; align-items:center;"><input type="checkbox" id="chk-exc-sac${uniqueSuffix}" onchange="updateSurvivalChart('${uniqueSuffix}', '${sChartId}')" style="margin-right:5px;">Sacrifice 제외</label>
                    </div>
                </div>
            `;

            finalHtml += `<div class="card" data-sec="surv">${survHeaderHtml}<div class="chart-area" style="height:250px;"><canvas id="${sChartId}"></canvas></div><button class="data-toggle-btn" onclick="toggleDisplay('${sTableId}')">▼ 상세 데이터</button><div id="${sTableId}" class="data-detail-box">${survTable}</div><div style="display:flex; gap:20px; margin-top:30px; border-top:1px solid #eee; padding-top:20px; flex-wrap:wrap;"><div style="flex:1; min-width:250px; text-align:center;"><h5 style="color:var(--navy); margin-bottom:10px;">사망 원인 (COD) 비율</h5><div style="height:220px;"><canvas id="${codChartId}"></canvas></div></div><div style="flex:1; min-width:250px; text-align:center;"><h5 style="color:var(--navy); margin-bottom:10px;">전체 ARE 비율 (O/X)</h5><div style="height:220px;"><canvas id="${areChartId}"></canvas></div></div></div></div>`;
        }

        const controlPanel = `<div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;"><button class="crosshair-toggle-btn" onclick="toggleCrosshair()" style="padding:4px 9px; border:1px solid ${isCrosshairEnabled ? 'var(--ink)' : 'var(--rule)'}; border-radius:2px; font-size:0.75rem; cursor:pointer; background:${isCrosshairEnabled ? 'var(--ink)' : 'var(--paper)'}; color:${isCrosshairEnabled ? 'var(--paper)' : 'var(--ink-soft)'}; transition:0.15s; font-weight:bold;">가이드선 ${isCrosshairEnabled ? 'ON' : 'OFF'}</button><button class="indiv-toggle-btn" onclick="toggleIndividual()" style="padding:4px 9px; border:1px solid ${isIndividualVisible ? 'var(--ink)' : 'var(--rule)'}; border-radius:2px; font-size:0.75rem; cursor:pointer; background:${isIndividualVisible ? 'var(--ink)' : 'var(--paper)'}; color:${isIndividualVisible ? 'var(--paper)' : 'var(--ink-soft)'}; transition:0.15s; font-weight:bold;">개별점 ${isIndividualVisible ? 'ON' : 'OFF'}</button><button class="axis-toggle-btn" onclick="toggleXAxisMode()" style="padding:4px 9px; border:none; border-radius:2px; font-size:0.75rem; cursor:pointer; background:var(--ink-blue); color:#fff; transition:0.15s; font-weight:bold;">${window.isAgeMode ? '주령(Age) 연속 보기' : '시점(POD) 보기'}</button><button style="font-size:0.75rem; color:var(--ink); background:var(--paper); border:1px solid var(--rule); padding:4px 9px; border-radius:2px; cursor:pointer; font-weight:bold;" onclick="Chart.getChart('${bpChartId}').resetZoom(); Chart.getChart('${wtChartId}').resetZoom();">줌 초기화</button></div>`;

        const sortedTicksSbp = Array.from(existTicksSbp).sort((a, b) => a - b);
        let bpTableHeaders = `<th style="width:40px;">Show</th><th>ID</th>` + sortedTicksSbp.map(pod => `<th style="min-width:60px; text-align:center; padding:5px;"><label style="cursor:pointer; display:flex; flex-direction:column; align-items:center;"><input type="checkbox" checked onchange="toggleTimepointVisibility('${bpChartId}', ${pod}, this.checked)" style="transform:scale(1.1); margin-bottom:4px;"><span style="line-height:1;">${getColLabel(pod)}</span></label></th>`).join('');
        let bpTable = `<div style="overflow-x:auto;"><table><tr>${bpTableHeaders}</tr>`;
        const avgSbpRow = sortedTicksSbp.map(pod => avgsSbp[pod] || '-');
        ratIds.forEach(id => { const rInfo = ratInfoMap[id]; const rData = scatterDataSbp.filter(d => d.rid === id); bpTable += `<tr><td style="text-align:center;"><input type="checkbox" checked data-ch-rat-vis="${chEsc(id)}" data-chart="${bpChartId}" aria-label="${chEsc(id)} 차트 표시" style="transform:scale(1.2); cursor:pointer;"></td><td><span aria-hidden="true">${rInfo.status === '사망' ? '💀' : '🟢'}</span> ${chEsc(id)}</td>`; sortedTicksSbp.forEach(pod => { const match = rData.find(d => { const checkX = window.isAgeMode ? (Math.round(d.realX * 7) / 7) : Math.round(d.realX); return Math.abs(checkX - pod) < 0.5; }); bpTable += `<td>${match ? match.y : '-'}</td>`; }); bpTable += `</tr>`; });
        bpTable += `<tr style="background:var(--stock-blue-soft); font-weight:bold;"><td>-</td><td>AVG</td>${avgSbpRow.map(v => `<td>${v}</td>`).join('')}</tr></table></div>`;
        finalHtml += `<div class="card" data-sec="bp"><div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; border-bottom:1px solid var(--ink); padding-bottom:6px; margin-bottom:8px;"><h4 style="margin:0;">혈압 (SBP)</h4>${controlPanel}</div><div class="chart-area" style="height:${chartHeight}"><canvas id="${bpChartId}"></canvas></div><button class="data-toggle-btn" onclick="toggleDisplay('${bpTableId}')">▼ 상세 데이터</button><div id="${bpTableId}" class="data-detail-box">${bpTable}</div></div>`;

        const sortedTicksWt = Array.from(existTicksWt).sort((a, b) => a - b);
        let wtTableHeaders = `<th style="width:40px;">Show</th><th>ID</th>` + sortedTicksWt.map(pod => `<th style="min-width:60px; text-align:center; padding:5px;"><label style="cursor:pointer; display:flex; flex-direction:column; align-items:center;"><input type="checkbox" checked onchange="toggleTimepointVisibility('${wtChartId}', ${pod}, this.checked)" style="transform:scale(1.1); margin-bottom:4px;"><span style="line-height:1;">${getColLabel(pod)}</span></label></th>`).join('');
        let wtTable = `<div style="overflow-x:auto;"><table><tr>${wtTableHeaders}</tr>`;
        const avgWtRow = sortedTicksWt.map(pod => avgsWt[pod] || '-');
        ratIds.forEach(id => { const rInfo = ratInfoMap[id]; const rData = scatterDataWt.filter(d => d.rid === id); wtTable += `<tr><td style="text-align:center;"><input type="checkbox" checked data-ch-rat-vis="${chEsc(id)}" data-chart="${wtChartId}" aria-label="${chEsc(id)} 차트 표시" style="transform:scale(1.2); cursor:pointer;"></td><td><span aria-hidden="true">${rInfo.status === '사망' ? '💀' : '🟢'}</span> ${chEsc(id)}</td>`; sortedTicksWt.forEach(pod => { const match = rData.find(d => { const checkX = window.isAgeMode ? (Math.round(d.realX * 7) / 7) : Math.round(d.realX); return Math.abs(checkX - pod) < 0.5; }); wtTable += `<td>${match ? match.y : '-'}</td>`; }); wtTable += `</tr>`; });
        wtTable += `<tr style="background:var(--stock-green-soft); font-weight:bold;"><td>-</td><td>AVG</td>${avgWtRow.map(v => `<td>${v}</td>`).join('')}</tr></table></div>`;
        finalHtml += `<div class="card" data-sec="wt"><div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; border-bottom:1px solid var(--ink); padding-bottom:6px; margin-bottom:8px;"><h4 style="margin:0;">체중 (Weight)</h4>${controlPanel}</div><div class="chart-area" style="height:${chartHeight}"><canvas id="${wtChartId}"></canvas></div><button class="data-toggle-btn" onclick="toggleDisplay('${wtTableId}')">▼ 상세 데이터</button><div id="${wtTableId}" class="data-detail-box">${wtTable}</div></div>`;

        // 섭취 · 투약 노출 (cohort_exposure.js) — 결과 카드 바로 아래에 노출과 교란 점검을 붙인다
        finalHtml += `<div id="coExpo${uniqueSuffix}"></div>`;
        resDiv.innerHTML = finalHtml;

        const areMaxY = fixedOptions && fixedOptions.maxAreLoc !== undefined ? Math.max(5, fixedOptions.maxAreLoc + 1) : undefined;
        const areLocLabels = Object.keys(areLocStats).sort();
        if(areLocLabels.length > 0) {
            const areLocMicro = areLocLabels.map(l => areLocStats[l].micro); const areLocMacro = areLocLabels.map(l => areLocStats[l].macro); const areLocUnk = areLocLabels.map(l => areLocStats[l].unk);
            chMakeChart(areLocChartId, { type: 'bar', data: { labels: areLocLabels, datasets: [ { label: 'Macro', data: areLocMacro, backgroundColor: '#8e24aa' }, { label: 'Micro', data: areLocMicro, backgroundColor: '#00897b' }, { label: '미확인', data: areLocUnk, backgroundColor: '#9e9e9e' } ] }, options: { maintainAspectRatio: false, scales: { x: { stacked: true }, y: { stacked: true, title: { display: true, text: '발생 갯수' }, ticks: { stepSize: 1 }, ...(areMaxY ? { max: areMaxY } : {}) } } } });
        } else { const canvasBox = document.getElementById(areLocChartId); if(canvasBox) canvasBox.parentElement.innerHTML = '<div style="text-align:center; color:var(--ink-soft); padding-top:40px;">저장된 상세 위치 데이터가 없습니다.</div>'; }

        const infLabels = infTps.map(tp => { if(infStats[tp].hasData === 0) return `${tp}\n(No Data)`; return `${tp}\n(n=${infStats[tp].validN})`; });
        const sizeDataSmall = infTps.map(tp => infStats[tp].validN > 0 ? (infStats[tp].small / infStats[tp].validN * 100).toFixed(1) : 0);
        const sizeDataLarge = infTps.map(tp => infStats[tp].validN > 0 ? (infStats[tp].large / infStats[tp].validN * 100).toFixed(1) : 0);
        chMakeChart(infSizeChartId, { type: 'bar', data: { labels: infLabels, datasets: [ { label: 'Large', data: sizeDataLarge, backgroundColor: '#d32f2f' }, { label: 'Small', data: sizeDataSmall, backgroundColor: '#ff9800' } ] }, options: { maintainAspectRatio: false, scales: { x: { stacked: true, ticks: { font: { size: 10 } } }, y: { stacked: true, max: 100, title: { display: true, text: '발생률 (%)' } } }, plugins: { tooltip: { callbacks: { label: function(ctx) { const tp = infTps[ctx.dataIndex]; const count = ctx.datasetIndex === 0 ? infStats[tp].large : infStats[tp].small; return `${ctx.dataset.label}: ${ctx.raw}% (${count}마리)`; } } } } } });

        const infMaxY = fixedOptions && fixedOptions.maxInfLoc !== undefined ? Math.max(5, fixedOptions.maxInfLoc + 1) : undefined;
        const locDataR = infTps.map(tp => infStats[tp].locR); const locDataL = infTps.map(tp => infStats[tp].locL); const locDataBoth = infTps.map(tp => infStats[tp].locBoth);
        chMakeChart(infLocChartId, { type: 'bar', data: { labels: infLabels, datasets: [ { label: 'R (우)', data: locDataR, backgroundColor: '#2196F3' }, { label: 'L (좌)', data: locDataL, backgroundColor: '#4CAF50' }, { label: 'Both (양측)', data: locDataBoth, backgroundColor: '#9C27B0' } ] }, options: { maintainAspectRatio: false, scales: { x: { stacked: true, ticks: { font: { size: 10 } } }, y: { stacked: true, title: { display: true, text: '발생 건수 (마리)' }, ticks: { stepSize: 1 }, ...(infMaxY ? { max: infMaxY } : {}) } } } });

        if (deadRats.length > 0) {
            // 전역에 원본 데이터 캐싱 (체크박스 토글 시 재계산용)
            if(!window.survDataCache) window.survDataCache = {};
            window.survDataCache[uniqueSuffix] = {
                allRats: rats, // 🌟 ratDataList -> rats 로 수정
                fixedOpt: fixedOptions
            };

            // 차트 렌더링 호출 (지연 실행)
            setTimeout(() => { updateSurvivalChart(uniqueSuffix, sChartId); }, 50);

            const codCounts = {}; deadRats.forEach(r => { const cod = r.cod || extractLegacyCod(r.codFull) || 'Unknown'; codCounts[cod] = (codCounts[cod] || 0) + 1; });
            const areCountsObj = { 'O':0, 'X':0, '미기록':0 }; rats.forEach(r => { const areMain = r.are ? r.are.split(' ')[0] : '미기록'; if(['O','X'].includes(areMain)) areCountsObj[areMain]++; else areCountsObj['미기록']++; }); // 🌟 ratDataList -> rats 로 수정
            const dOpt = { maintainAspectRatio: false, plugins: { legend: { position: 'right' }, tooltip: { callbacks: { label: (ctx) => { const total = ctx.dataset.data.reduce((a,b)=>a+b,0); return `${ctx.label}: ${ctx.raw} (${((ctx.raw/total)*100).toFixed(1)}%)`; } } } } };
            const codBgColors = Object.keys(codCounts).map(k => typeof codColors !== 'undefined' && codColors[k] ? codColors[k] : '#C9CBCF');
            chMakeChart(codChartId, { type: 'doughnut', data: { labels: Object.keys(codCounts), datasets: [{ data: Object.values(codCounts), backgroundColor: codBgColors }] }, options: dOpt });
            chMakeChart(areChartId, { type: 'doughnut', data: { labels: Object.keys(areCountsObj), datasets: [{ data: Object.values(areCountsObj), backgroundColor: ['#1565C0', '#4CAF50', '#9E9E9E'] }] }, options: dOpt });
        }

        const getStandardPodsInRange = (minX, maxX) => { const pods = []; ["D0", "D2"].forEach(k => { const v = globalPodMap[k]; if (v >= minX && v <= maxX) pods.push(v); }); for (let i = 1; i <= 12; i++) { const k = `W${i}`; const v = globalPodMap[k]; if (v >= minX && v <= maxX) pods.push(v); } pods.sort((a, b) => a - b); return Array.from(new Set(pods)); };
        const buildLinearTicks = (minX, maxX, step) => { const ticks = []; const start = Math.ceil(minX); const end = Math.floor(maxX); for (let v = start; v <= end; v += step) ticks.push(v); return ticks; };

        const createChartOptions = (minX, maxX, minY, maxY) => {
            if (window.isAgeMode) {
                return {
                    maintainAspectRatio: false, layout: { padding: { right: 10, bottom: 28 } },
                    scales: {
                        x: { type: 'linear', title: { display: true, text: 'Age (Weeks / 주령)', font: {weight: 'bold'} }, min: Math.floor(globalMinX) - 0.5, max: Math.ceil(globalMaxX) + 0.5, ticks: { stepSize: 1, callback: function(value) { return value + 'w'; } }, grid: { color: '#eee' } },
                        y: { min: minY, max: maxY, ticks: { maxTicksLimit: 8 } }
                    },
                    plugins: {
                        zoom: { zoom: { wheel: { enabled: true, modifierKey: 'ctrl' }, pinch: { enabled: true }, mode: 'xy' }, pan: { enabled: true, mode: 'xy', threshold: 10 }, limits: { x: { min: globalMinX - 2, max: globalMaxX + 5 }, y: { min: 0, max: maxY + 200 } } },
                        tooltip: { enabled: true, callbacks: { title: (items) => { if (!items || !items.length) return ''; const it = items[0]; return (it.raw && it.raw.label) ? it.raw.label + ` (${it.raw.realX.toFixed(1)}w)` : it.parsed.x.toFixed(1) + 'w'; } } }
                    }
                };
            } else {
                return { maintainAspectRatio: false, layout: { padding: { right: 10, bottom: 28 } }, scales: { x: { type: 'linear', min: actualMinX, max: maxX, afterBuildTicks: (scale) => { const range = scale.max - scale.min; if (range > 24) { scale.ticks = getStandardPodsInRange(scale.min, scale.max).map(v => ({ value: v })); if(!scale.ticks.some(t=>t.value===dynamicArrivalPod)) scale.ticks.push({value:dynamicArrivalPod}); if(dynamicD00Pod !== null && !scale.ticks.some(t=>t.value===dynamicD00Pod)) scale.ticks.push({value:dynamicD00Pod}); return; } const ticks = buildLinearTicks(scale.min, scale.max, range > 30 ? 2 : 1); getStandardPodsInRange(scale.min, scale.max).forEach(v => ticks.push(v)); ticks.push(dynamicArrivalPod); if(dynamicD00Pod !== null) ticks.push(dynamicD00Pod); ticks.sort((a, b) => a - b); scale.ticks = Array.from(new Set(ticks)).map(v => ({ value: v })); }, ticks: { minRotation: 0, maxRotation: 0, autoSkip: true, autoSkipPadding: 8, callback: function (value) { return podToLabel(value); } }, grid: { color: (ctx) => (tickLabelMap[ctx.tick.value] || ctx.tick.value === dynamicArrivalPod || ctx.tick.value === dynamicD00Pod) ? '#D8D4C6' : '#EFEDE6' } }, y: { min: minY, max: maxY, ticks: { maxTicksLimit: 8 } } }, plugins: { zoom: { zoom: { wheel: { enabled: true, modifierKey: 'ctrl' }, pinch: { enabled: true }, mode: 'xy' }, pan: { enabled: true, mode: 'xy', threshold: 10 }, limits: { x: { min: actualMinX, max: maxX + 50 }, y: { min: 0, max: maxY + 200 } } }, tooltip: { enabled: true, callbacks: { title: (items) => { if (!items || !items.length) return ''; const it = items[0]; const pod = Math.round(it.parsed.x); if (it.dataset && it.dataset.label === 'Average') return podToLabel(pod); return (it.raw && it.raw.label) ? it.raw.label : podToLabel(pod); } } } } };
            }
        };

        // 처치 세로선 (OVX · 고염식 · 결찰 · BAPN · 전환일 · 메트포민) — 섭취 그래프와 같은 목록을 이 축(하이브리드 POD · 주령)에 놓는다 (2026-11-05)
        let coEvents = [];
        const cfgBy = {};
        try { (await Promise.all(targetCohorts.map(c => getCohortConfig(c)))).forEach((cf, i) => { cfgBy[targetCohorts[i]] = cf || {}; }); } catch (e) { console.warn('코호트 설정 읽기 실패', e); }
        const gInfo = chGroupInfo(rats, cfgBy);
        try {
            const dOf = v => doseDateOf(v), days = (a, b) => Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 864e5);
            const relH = (r, day) => {
                if (!day) return null;
                const a = dOf(r.arrivalDate), sg = dOf(r.surgeryDate);
                if (window.isAgeMode) return a ? (r.arrivalAge ? Number(r.arrivalAge) : 6) + days(a, day) / 7 : null;
                if (!sg) return null;
                const pod = days(sg, day);
                if (pod >= 0 || !a) return pod;
                const g = days(a, sg), k = days(a, day);
                return g > 0 ? -avgGap * (1 - Math.max(0, Math.min(k, g)) / g) : pod;
            };
            if (typeof ceEventList === 'function') coEvents = ceEventList(rats, cfgBy, relH);
        } catch (e) { console.warn('처치 세로선 계산 실패', e); }
        const evPlugins = (typeof ceEventPlugin !== 'undefined') ? [ceEventPlugin] : [];

        const wtOpts = createChartOptions(rangeWtX.min, rangeWtX.max, rangeWtY.min, rangeWtY.max);
        wtOpts.plugins.ceEvents = { list: coEvents };
        chGroupOpts(wtOpts, '체중 (g)');
        const wtChart = chMakeChart(wtChartId, { type: 'scatter', data: { datasets: [...chGroupLineSets(scatterDataWt, gInfo), chIndivSet(scatterDataWt, gInfo)] }, options: wtOpts, plugins: [syncCrosshairPlugin, ratTrailPlugin, ...evPlugins] });
        document.getElementById(wtChartId).ondblclick = () => wtChart.resetZoom();

        const bpOpts = createChartOptions(rangeSbpX.min, rangeSbpX.max, rangeSbpY.min, rangeSbpY.max);
        bpOpts.plugins.ceEvents = { list: coEvents };
        chGroupOpts(bpOpts, 'SBP (mmHg)');
        const bpChart = chMakeChart(bpChartId, { type: 'scatter', data: { datasets: [...chGroupLineSets(scatterDataSbp, gInfo), chIndivSet(scatterDataSbp, gInfo)] }, options: bpOpts, plugins: [syncCrosshairPlugin, ratTrailPlugin, ...evPlugins] });
        document.getElementById(bpChartId).ondblclick = () => bpChart.resetZoom();

        const enableCompareSync = (uniqueSuffix && (uniqueSuffix.includes('_comp_') || uniqueSuffix.includes('_grp_')));
        wtChart._syncType = 'wt'; bpChart._syncType = 'sbp';

        if (enableCompareSync) {
            syncChartsWt = syncChartsWt.filter(c => c && !c._destroyed); syncChartsSbp = syncChartsSbp.filter(c => c && !c._destroyed);
            if (!syncChartsWt.includes(wtChart)) syncChartsWt.push(wtChart);
            if (!syncChartsSbp.includes(bpChart)) syncChartsSbp.push(bpChart);
            let __zoomSyncLock = false;
            function syncZoomPeers(source, peers) { if (__zoomSyncLock) return; __zoomSyncLock = true; const sx = source.scales.x; const sy = source.scales.y; peers.forEach(t => { if (!t || t === source || t._destroyed) return; if (t._syncType !== source._syncType) return; t.options.scales.x.min = sx.min; t.options.scales.x.max = sx.max; t.options.scales.y.min = sy.min; t.options.scales.y.max = sy.max; t.update('none'); }); __zoomSyncLock = false; }
            //wtChart.options.plugins.zoom.zoom.onZoomComplete = ({ chart }) => syncZoomPeers(chart, syncChartsWt); wtChart.options.plugins.zoom.pan.onPanComplete   = ({ chart }) => syncZoomPeers(chart, syncChartsWt);
            //bpChart.options.plugins.zoom.zoom.onZoomComplete = ({ chart }) => syncZoomPeers(chart, syncChartsSbp); bpChart.options.plugins.zoom.pan.onPanComplete   = ({ chart }) => syncZoomPeers(chart, syncChartsSbp);
            wtChart.update('none'); bpChart.update('none');
        }
        // 기다리지 않는다 — 급여 기록을 따로 읽으므로 위 카드들이 먼저 보이게 한다
        chSecNav(resDiv, uniqueSuffix);
        if (typeof coRenderExposure === 'function') Promise.resolve(coRenderExposure(`coExpo${uniqueSuffix}`, rats, uniqueSuffix)).then(() => chSecNav(resDiv, uniqueSuffix));
    } catch (e) { console.error(e); resDiv.innerHTML = `<p style="color:red">오류: ${e.message}</p>`; }
}

async function runRatListAnalysis(ratDataList, targetDivId, uniqueSuffix, customTitle, fixedOptions, groupKey) {
    const resDiv = document.getElementById(targetDivId);
    const headerHtml = `<div style="position:sticky; top:60px; z-index:90; background:var(--paper); padding:10px; border-bottom:1px solid var(--ink); margin-bottom:15px; text-align:center;"><span style="font-weight:bold; color:var(--ink); font-size:1rem;">${customTitle}</span></div>`;
    if (!ratDataList || ratDataList.length === 0) { resDiv.innerHTML = headerHtml + `<div style="padding:20px; text-align:center; color:var(--ink-soft);">해당 그룹에 포함된 개체가 없습니다.</div>`; return; }
    resDiv.innerHTML = headerHtml + `<div class="loader"></div> 로딩 중...`;

    try {
        const deadRats = ratDataList.filter(r => r.status === "사망");
        ratDataList.sort((a, b) => a.ratId.localeCompare(b.ratId));
        const ratIds = ratDataList.map(r => r.ratId);
        const ratInfoMap = {}; ratDataList.forEach(r => ratInfoMap[r.ratId] = r);

        const measByRat = await chFetchMeasByRatIds(ratIds);

        // [하이브리드] 수술 후 = 실제 POD, 수술 전 = 반입→수술 구간을 '전체 평균 간격(avgGap)'에 비율 정규화. (runCohortAnalysis와 동일)
        let gapSum = 0, gapCnt = 0;
        ratDataList.forEach(r => {
            if (r.arrivalDate && r.surgeryDate) { const g = Math.round((new Date(r.surgeryDate) - new Date(r.arrivalDate)) / 86400000); if (g > 0) { gapSum += g; gapCnt++; } }
        });
        const avgGap = (fixedOptions && fixedOptions.avgGap !== undefined) ? fixedOptions.avgGap : (gapCnt > 0 ? Math.round(gapSum / gapCnt) : 7);
        const dynamicArrivalPod = -avgGap;
        const dynamicD00Pod = null;

        let globalMinX = 9999, globalMaxX = -9999;
        const scatterDataWt = [], scatterDataSbp = []; const existTicksWt = new Set(), existTicksSbp = new Set(); const tickLabelMap = {};
        let minWt = 9999, maxWt = 0, minSbp = 9999, maxSbp = 0, maxDataPod = 0;

        ratDataList.forEach(r => {
            const rid = r.ratId;
            const arrAge = r.arrivalAge ? Number(r.arrivalAge) : 6; const arrDt = r.arrivalDate ? new Date(r.arrivalDate) : null;

            (measByRat[rid] || []).forEach(d => {
                let labelText = d.timepoint; if (!labelText || labelText === 'Manual') labelText = d.date;

                let xVal = null;
                if (window.isAgeMode) {
                    if (arrDt && d.date) xVal = arrAge + (new Date(d.date) - arrDt) / (1000 * 60 * 60 * 24 * 7);
                } else if (d.timepoint === 'Arrival') {
                    xVal = dynamicArrivalPod; labelText = 'Arrival';
                } else {
                    const rawPod = getPodForLabel(d.timepoint, r.surgeryDate, d.date);
                    if (rawPod === null) { xVal = null; }
                    else if (rawPod >= 0) { xVal = rawPod; if (d.timepoint === 'Manual' || !d.timepoint) labelText = `D${rawPod}`; } // 수술 후: 실제 POD
                    else { // 수술 전: 반입 후 경과일(k)/개체 간격(g)로 [-avgGap, 0]에 비율 정규화
                        const g = arrDt ? Math.round((new Date(r.surgeryDate) - arrDt) / 86400000) : 0;
                        const k = (arrDt && d.date) ? Math.round((new Date(d.date) - arrDt) / 86400000) : null;
                        if (arrDt && g > 0 && k !== null) { const kk = Math.max(0, Math.min(k, g)); xVal = -avgGap * (1 - kk / g); }
                        else { xVal = rawPod; }
                        if (d.timepoint === 'Manual' || !d.timepoint) labelText = `D${rawPod}`;
                    }
                }

                if (xVal !== null) {
                    if (xVal > maxDataPod) maxDataPod = xVal; if (xVal < globalMinX) globalMinX = xVal; if (xVal > globalMaxX) globalMaxX = xVal;
                    const jitter = window.isAgeMode ? 0 : (Math.random() - 0.5) * 0.4; const groupX = window.isAgeMode ? Math.round(xVal * 7) / 7 : Math.round(xVal);

                    if (d.weight) { scatterDataWt.push({ x: xVal + jitter, y: d.weight, rid: rid, label: labelText, realX: xVal, gk: chGk(r) }); existTicksWt.add(groupX); if (d.weight < minWt) minWt = d.weight; if (d.weight > maxWt) maxWt = d.weight; }
                    if (d.sbp) { scatterDataSbp.push({ x: xVal + jitter, y: d.sbp, rid: rid, label: labelText, realX: xVal, gk: chGk(r) }); existTicksSbp.add(groupX); if (d.sbp < minSbp) minSbp = d.sbp; if (d.sbp > maxSbp) maxSbp = d.sbp; }
                    if (!window.isAgeMode && (!tickLabelMap[groupX] || globalPodMap.hasOwnProperty(labelText))) tickLabelMap[groupX] = labelText;
                }
            });
        });

        const actualMinX = (fixedOptions && fixedOptions.minX !== undefined) ? fixedOptions.minX : (Math.min(globalMinX, dynamicArrivalPod) - 2);

        const standardKeys = Object.keys(globalPodMap).filter(k => k === 'D0' || k === 'D2' || k.startsWith('W'));
        standardKeys.forEach(k => { tickLabelMap[globalPodMap[k]] = k; });

        const getColLabel = (val) => window.isAgeMode ? `${val.toFixed(1)}w` : (val === dynamicArrivalPod ? "Arrival" : (val < 0 ? `D${val}` : (tickLabelMap[val] || `D${val}`)));
        const podToLabel = (pod) => pod === dynamicArrivalPod ? "Arrival" : (pod < 0 ? `D${pod}` : (tickLabelMap[pod] || `D${pod}`));

        const getRangeX = (ticksSet) => { if (ticksSet.size === 0) return { min: actualMinX, max: 14 }; const arr = Array.from(ticksSet).sort((a, b) => a - b); const minVal = (arr[0] < actualMinX) ? (arr[0] - 2) : actualMinX; return { min: minVal, max: arr[arr.length - 1] + 2 }; };
        const rangeWtX = getRangeX(existTicksWt); const rangeSbpX = getRangeX(existTicksSbp);
        const calcYRange = (minVal, maxVal, defaultMin, defaultMax) => { if (minVal === 9999) return { min: defaultMin, max: defaultMax }; const diff = maxVal - minVal; const padding = diff === 0 ? 20 : diff * 0.12; const step = diff > 120 ? 20 : 10; return { min: Math.max(0, Math.floor((minVal - padding) / step) * step), max: Math.ceil((maxVal + padding) / step) * step }; };
        const rangeWtY = (fixedOptions && fixedOptions.maxWt !== undefined) ? calcYRange(fixedOptions.minWt !== undefined ? fixedOptions.minWt : minWt, fixedOptions.maxWt, 0, 500) : calcYRange(minWt, maxWt, 0, 500);
        const rangeSbpY = (fixedOptions && fixedOptions.maxSbp !== undefined) ? calcYRange(fixedOptions.minSbp !== undefined ? fixedOptions.minSbp : minSbp, fixedOptions.maxSbp, 0, 250) : calcYRange(minSbp, maxSbp, 0, 250);

        const avgsWt = {}, avgsSbp = {};
        const calcAvg = (dataset, targetObj, isInt) => { const map = {}; dataset.forEach(p => { const roundedX = window.isAgeMode ? (Math.round(p.realX * 7) / 7) : Math.round(p.realX); if (!map[roundedX]) map[roundedX] = { sum: 0, cnt: 0 }; map[roundedX].sum += p.y; map[roundedX].cnt++; }); Object.keys(map).forEach(x => { targetObj[x] = isInt ? Math.round(map[x].sum / map[x].cnt) : (map[x].sum / map[x].cnt).toFixed(1); }); };
        calcAvg(scatterDataWt, avgsWt, false); calcAvg(scatterDataSbp, avgsSbp, true);
        const avgLineWt = Object.keys(avgsWt).map(pod => ({ x: Number(pod), y: avgsWt[pod] })).sort((a, b) => a.x - b.x);
        const avgLineSbp = Object.keys(avgsSbp).map(pod => ({ x: Number(pod), y: avgsSbp[pod] })).sort((a, b) => a.x - b.x);

        let surgAgeSum = 0, surgAgeCnt = 0; let smpHist = 0, smpCast = 0, smpFail = 0, smpBlood = 0; const mrStats = {};
        const podDaysMap = { 'D00': -1, 'D0': 0, 'D2': 2, 'W1': 7, 'W2': 14, 'W3': 21, 'W4': 28, 'W5': 35, 'W6': 42, 'W7': 49, 'W8': 56, 'W9': 63, 'W10': 70, 'W11': 77, 'W12': 84 };

        let sampleModalRows = '';
        ratDataList.forEach(r => {
            if(r.sampleType === 'Histology') smpHist++; else if(r.sampleType === 'Cast') smpCast++; else if(r.sampleType === 'Fail') smpFail++; if((r.bloodTests || []).length) smpBlood++;
            let mrDiffStr = '-';
            if(r.sampleDate && r.mrDates && r.mrDates.length > 0) { const validMr = r.mrDates.filter(m => m.date).sort((a,b) => new Date(a.date) - new Date(b.date)); if(validMr.length > 0) { const diff = Math.round((new Date(r.sampleDate) - new Date(validMr[validMr.length - 1].date)) / 86400000); mrDiffStr = diff >= 0 ? `+${diff}` : `${diff}`; } }
            sampleModalRows += `<tr style="border-bottom:1px solid #eee;"><td style="padding:8px; text-align:center;"><button class="ch-rat-link" data-rat-modal="${chEsc(r.ratId)}">${chEsc(r.ratId)}</button> <span style="font-size:0.75rem; color:${r.status==='생존'?'green':'var(--red)'};">(${r.status})</span></td><td style="padding:8px; text-align:center;"><span style="color:${r.sampleType==='Fail'?'var(--red)':'var(--navy)'}; font-weight:bold;">${chEsc(r.sampleType||'-')}</span></td><td style="padding:8px; text-align:center;">${r.sampleDate||'-'}</td><td style="padding:8px; text-align:center; color:#b45309; font-weight:bold;">${mrDiffStr !== '-' ? mrDiffStr + '일' : '-'}</td><td style="padding:8px; font-size:0.8rem;">${chEsc(typeof bloodTestsText === 'function' ? bloodTestsText(r.bloodTests) : '')}</td><td style="padding:8px;">${chEsc(r.sampleMemo||'')}</td></tr>`;

            if(r.arrivalDate && r.surgeryDate) { const diff = new Date(r.surgeryDate) - new Date(r.arrivalDate); surgAgeSum += (r.arrivalAge ? Number(r.arrivalAge) : 6) + (diff / 604800000); surgAgeCnt++; }
            if(r.surgeryDate && r.mrDates) {
                const arrAge = r.arrivalAge ? Number(r.arrivalAge) : 6; const surgDt = new Date(r.surgeryDate); const arrDt = r.arrivalDate ? new Date(r.arrivalDate) : null;
                r.mrDates.forEach(mr => {
                    if(mr.timepoint === 'Death') return;
                    const expDays = podDaysMap[mr.timepoint];
                    if(expDays !== undefined && mr.date) {
                        const mrDt = new Date(mr.date); if(isNaN(mrDt.getTime())) return;
                        if(!mrStats[mr.timepoint]) mrStats[mr.timepoint] = { sum:0, cnt:0, sumAge:0, ageCnt:0 };
                        if(!isNaN(surgDt.getTime())) { mrStats[mr.timepoint].sum += ((mrDt - surgDt) / 86400000) - expDays; mrStats[mr.timepoint].cnt++; }
                        let age = NaN; if(arrDt && !isNaN(arrDt.getTime())) age = arrAge + ((mrDt - arrDt) / 604800000); else if(!isNaN(surgDt.getTime())) age = 7.5 + ((mrDt - surgDt) / 604800000);
                        if(!isNaN(age)) { mrStats[mr.timepoint].sumAge += age; mrStats[mr.timepoint].ageCnt++; }
                    }
                });
            }
        });

        const avgSurgAge = surgAgeCnt > 0 ? (surgAgeSum/surgAgeCnt).toFixed(1) : '-';
        const mrKeys = Object.keys(mrStats).sort((a,b) => podDaysMap[a] - podDaysMap[b]);
        const mrHtml = mrKeys.length === 0 ? '<span style="color:var(--ink-soft);">데이터 없음</span>' : mrKeys.map(k => {
            const stat = mrStats[k]; let devStr = '-'; if(stat.cnt > 0) { const avgDev = (stat.sum / stat.cnt).toFixed(1); devStr = avgDev > 0 ? `+${avgDev}` : avgDev; }
            let ageStr = '-'; let printCnt = stat.cnt > 0 ? stat.cnt : stat.ageCnt; if(stat.ageCnt > 0) ageStr = (stat.sumAge / stat.ageCnt).toFixed(1);
            if (k === 'D00' || k === 'D0') return `<span class="mono" style="background:var(--sheet); border:1px solid var(--ink); padding:3px 8px; border-radius:2px; font-size:0.85rem;"><b>${k}</b>: ${ageStr}주령 (n=${printCnt})</span>`;
            else return `<span class="mono" style="background:var(--sheet); border:1px solid var(--ink); padding:3px 8px; border-radius:2px; font-size:0.85rem;"><b>${k}</b>: ${ageStr}주령 / 편차 ${devStr}일 (n=${printCnt})</span>`;
        }).join('');

        const infTps = ['D2', 'W1', 'W4', 'W8', 'W12'];
        const infStats = {}; infTps.forEach(tp => infStats[tp] = { validN: 0, hasData: 0, none: 0, small: 0, large: 0, locR: 0, locL: 0, locBoth: 0 });

        ratDataList.forEach(r => {
            const isSurgFail = (r.cod || extractLegacyCod(r.codFull)) === 'Surgical Failure';
            if (isSurgFail) return;
            infTps.forEach(tp => infStats[tp].validN++);
            if (r.mrDates && Array.isArray(r.mrDates)) { r.mrDates.forEach(mr => { if (infTps.includes(mr.timepoint) && mr.date) { infStats[mr.timepoint].hasData++; if (mr.infarctSize === 'Small') infStats[mr.timepoint].small++; else if (mr.infarctSize === 'Large') infStats[mr.timepoint].large++; else infStats[mr.timepoint].none++; if (mr.infarctLoc === 'R') infStats[mr.timepoint].locR++; else if (mr.infarctLoc === 'L') infStats[mr.timepoint].locL++; else if (mr.infarctLoc === 'Both') infStats[mr.timepoint].locBoth++; } }); }
        });

        let surgFailN = 0, areO = 0, areX = 0, totalMicro = 0, totalMacro = 0, totalUnk = 0, areDetailRows = ''; const areLocStats = {};

        ratDataList.forEach(r => {
            const cod = r.cod || extractLegacyCod(r.codFull) || '';
            if (cod === 'Surgical Failure') surgFailN++;
            let myMicro = 0, myMacro = 0, myUnk = 0, hasAre = false;
            if (r.are) {
                if (r.are.startsWith('O')) {
                    areO++; hasAre = true;
                    if (r.areCounts) { myMicro = Number(r.areCounts.micro) || 0; myMacro = Number(r.areCounts.macro) || 0; myUnk = Number(r.areCounts.unk) || 0; }
                    else { if(r.are.includes('micro')) myMicro = 1; else if(r.are.includes('macro')) myMacro = 1; else myUnk = 1; }
                    totalMicro += myMicro; totalMacro += myMacro; totalUnk += myUnk;
                    if (r.areList && Array.isArray(r.areList)) { r.areList.forEach(loc => { let locStr = loc.side; if (loc.side !== 'BA' && loc.art && loc.art !== '-') locStr += ' ' + loc.art; if (!areLocStats[locStr]) areLocStats[locStr] = { micro: 0, macro: 0, unk: 0 }; if (loc.type === 'micro') areLocStats[locStr].micro++; else if (loc.type === 'macro') areLocStats[locStr].macro++; else areLocStats[locStr].unk++; }); }
                } else if (r.are === 'X') { areX++; }
            }
            if (hasAre) { areDetailRows += `<tr style="border-bottom:1px solid #eee;"><td style="padding:8px; text-align:center;"><button class="ch-rat-link" data-rat-modal="${chEsc(r.ratId)}">${chEsc(r.ratId)}</button></td><td style="padding:8px; text-align:center;">${myMicro}</td><td style="padding:8px; text-align:center;">${myMacro}</td><td style="padding:8px; text-align:center;">${myUnk}</td><td style="padding:8px; text-align:center; font-weight:bold; color:var(--red);">총 ${myMicro + myMacro + myUnk}개</td></tr>`; }
        });

        const totalN = ratDataList.length; const validN = totalN - surgFailN; const rateTotal = totalN > 0 ? ((areO / totalN) * 100).toFixed(1) : 0; const rateValid = validN > 0 ? ((areO / validN) * 100).toFixed(1) : 0; const totalAreCount = totalMicro + totalMacro + totalUnk; const areTableId = `areTable${uniqueSuffix}`; const areLocChartId = `areLocChart${uniqueSuffix}`;

        let finalHtml = headerHtml;
        finalHtml += `<div id="sample-modal-${uniqueSuffix}" role="dialog" aria-modal="true" aria-label="샘플 획득 상세 내역" onclick="if(event.target===this)this.style.display='none'" style="display:none; position:fixed; top:0; left:0; width:100%; height:100%; background:rgba(0,0,0,0.6); z-index:9999; justify-content:center; align-items:center;"><div style="background:var(--sheet); padding:20px; border-radius:2px; border:1px solid var(--ink); width:95%; max-width:700px; max-height:85vh; overflow-y:auto;"><div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid var(--ink); padding-bottom:10px; margin-bottom:15px;"><h3 style="margin:0; color:var(--ink);">샘플 획득 상세 내역 (총 <span class="mono">${ratDataList.length}</span>마리)</h3><button class="btn-red btn-small" onclick="document.getElementById('sample-modal-${uniqueSuffix}').style.display='none'">닫기 ✖</button></div><table style="width:100%; border-collapse:collapse; font-size:0.9rem;"><thead><tr style="text-align:center;"><th style="padding:8px;">Rat ID</th><th style="padding:8px;">종류</th><th style="padding:8px;">채취일</th><th style="padding:8px;">마지막 MR 기준</th><th style="padding:8px;">혈액검사</th><th style="padding:8px;">메모</th></tr></thead><tbody>${sampleModalRows || '<tr><td colspan="6" style="text-align:center; padding:15px;">데이터가 없습니다.</td></tr>'}</tbody></table></div></div>`;
        finalHtml += `<div class="card" data-sec="info"><h4 style="margin-top:0; color:var(--ink); border-bottom:1px solid var(--ink); padding-bottom:6px;">기본 정보 요약</h4><div class="info-grid" style="grid-template-columns: repeat(2, 1fr); margin-bottom:10px;"><div class="info-item"><b>평균 수술 주령</b><br><span class="mono" style="color:var(--ink); font-size:1.2rem;">${avgSurgAge} 주</span></div><div class="info-item" style="cursor:pointer; background:var(--stock-canary-soft); border:1px solid #E3C55C;" onclick="document.getElementById('sample-modal-${uniqueSuffix}').style.display='flex'"><b>획득 샘플 수</b> <span style="font-size:0.75rem; color:var(--red);">(클릭하여 상세확인)</span><br><span style="font-size:0.9rem;">Histology: <b>${smpHist}</b> / Cast: <b>${smpCast}</b> / Fail: <b>${smpFail}</b> · 혈액검사: <b>${smpBlood}</b></span></div></div><div style="background:var(--paper); padding:10px; border-radius:2px; border:1px solid var(--rule);"><b style="font-size:0.9rem; color:var(--ink);">MR 촬영 편차 (수술일 기준)</b><div style="display:flex; flex-wrap:wrap; gap:8px; margin-top:5px;">${mrHtml}</div></div></div>`;
        finalHtml += `<div class="card" data-sec="are"><h4 style="margin-top:0; margin-bottom:10px; color:var(--ink); border-bottom:1px solid var(--ink); padding-bottom:6px;">ARE 발생률 (마리 수 기준)</h4><div style="background:var(--stock-blue-soft); padding:10px; border-radius:2px; margin-bottom:15px; border:1px solid var(--ink-blue);"><b style="color:var(--ink); font-size:1.05rem;">총 발견된 ARE: <span class="mono">${totalAreCount}</span>개</b> <span class="mono" style="font-size:0.85rem; color:var(--ink-soft); margin-left:5px;">(micro: <b>${totalMicro}</b>개 / macro: <b>${totalMacro}</b>개 / 미확인: <b>${totalUnk}</b>개)</span></div><div style="margin-bottom: 15px;"><div style="display:flex; justify-content:space-between; font-size:0.85rem; margin-bottom:5px; color:var(--ink-soft);"><span>전체 기준 (Total N = ${totalN})</span><span style="font-weight:bold; color:#333;">${areO} / ${totalN} (${rateTotal}%)</span></div><div style="width:100%; background:var(--rule); height:14px; border-radius:2px; overflow:hidden;"><div style="width:${rateTotal}%; background:var(--ink-blue); height:100%;"></div></div></div><div style="margin-bottom: 15px;"><div style="display:flex; justify-content:space-between; font-size:0.85rem; margin-bottom:5px; color:var(--ink-soft);"><span>Surgical Failure 제외 (Valid N = ${validN})</span><span style="font-weight:bold; color:#333;">${areO} / ${validN} (${rateValid}%)</span></div><div style="width:100%; background:var(--rule); height:14px; border-radius:2px; overflow:hidden;"><div style="width:${rateValid}%; background:var(--stock-canary); height:100%;"></div></div></div><div style="margin-top:20px; border-top:1px dashed var(--rule); padding-top:15px; margin-bottom:15px;"><div style="display:flex; gap:16px; flex-wrap:wrap; align-items:flex-start;"><div style="flex:3 1 300px; min-width:0;"><h5 style="text-align:center; color:var(--ink); margin:0 0 10px;">ARE 발생 부위별 분포</h5><div style="height:320px; position:relative;"><canvas id="${areLocChartId}"></canvas></div></div>${window.AreMap && AreMap.statsHtml(ratDataList) ? `<div style="flex:2 1 220px; min-width:0;">${AreMap.statsHtml(ratDataList)}</div>` : ''}</div></div><button class="data-toggle-btn" onclick="toggleDisplay('${areTableId}')" style="width:100%; margin-top:5px;">▼ ARE 발생 개체 상세 목록 보기</button><div id="${areTableId}" class="data-detail-box" style="display:none; margin-top:10px;"><table style="width:100%; border-collapse:collapse; font-size:0.85rem;"><thead><tr style="background:#f5f5f5;"><th style="padding:8px;">Rat ID</th><th style="padding:8px;">Micro 갯수</th><th style="padding:8px;">Macro 갯수</th><th style="padding:8px;">미확인 갯수</th><th style="padding:8px; color:var(--red);">발견합계</th></tr></thead><tbody>${areDetailRows || '<tr><td colspan="5" style="text-align:center; padding:15px; color:var(--ink-soft);">ARE 발생 개체가 없습니다.</td></tr>'}</tbody></table></div></div>`;

        const infSizeChartId = `infSizeChart${uniqueSuffix}`; const infLocChartId = `infLocChart${uniqueSuffix}`;
        finalHtml += `<div class="card" data-sec="inf"><h4 style="margin-top:0; margin-bottom:10px; color:var(--ink); border-bottom:1px solid var(--ink); padding-bottom:6px;">시점별 뇌경색(Infarction) 현황</h4><div style="font-size:0.8rem; color:var(--ink-soft); margin-bottom:10px;">* Surgical Failure를 제외한 Valid N 기준입니다. 막대에 마우스를 올리면 상세 수치가 나타납니다.</div><div style="display:flex; gap:20px; flex-wrap:wrap;"><div style="flex:1; min-width:300px;"><h5 style="text-align:center; color:var(--ink-soft); margin-bottom:5px;">Infarction 발생 비율 (크기별)</h5><div style="height:250px; position:relative;"><canvas id="${infSizeChartId}"></canvas></div></div><div style="flex:1; min-width:300px;"><h5 style="text-align:center; color:var(--ink-soft); margin-bottom:5px;">Infarction 발생 위치</h5><div style="height:250px; position:relative;"><canvas id="${infLocChartId}"></canvas></div></div></div></div>`;

        const sChartId = `survChart${uniqueSuffix}`, sTableId = `survTable${uniqueSuffix}`;
        const codChartId = `codChart${uniqueSuffix}`, areChartId = `areChart${uniqueSuffix}`;
        const bpChartId = `coChartSbp${uniqueSuffix}`, bpTableId = `coTableSbp${uniqueSuffix}`;
        const wtChartId = `coChartWt${uniqueSuffix}`, wtTableId = `coTableWt${uniqueSuffix}`;
        const chartHeight = "500px";

        if (deadRats.length > 0) {
            deadRats.sort((a, b) => { const cA = Number(a.cohort) || 0; const cB = Number(b.cohort) || 0; if (cA !== cB) return cA - cB; return a.ratId.localeCompare(b.ratId); });
            let survTable = `<table><tr><th>ID</th><th>사망일</th><th>시점</th></tr>`; let totalPod = 0, validPodCnt = 0;
            deadRats.forEach(r => { const pod = r.surgeryDate && r.deathDate ? Math.floor((new Date(r.deathDate) - new Date(r.surgeryDate)) / 86400000) : '?'; if (pod !== '?') { totalPod += pod; validPodCnt++; } const displayCod = r.cod || extractLegacyCod(r.codFull) || '미기록'; const secCodStr = (r.codSec && r.codSec.length > 0) ? ` <span style="color:#b45309; font-weight:bold;">(+${r.codSec.map(chEsc).join(', ')})</span>` : ''; survTable += `<tr><td><button class="ch-rat-link" data-rat-modal="${chEsc(r.ratId)}">${chEsc(r.ratId)}</button></td><td>${r.deathDate || '-'}</td><td>POD ${pod}<br><span style="font-size:0.8em; color:var(--ink-soft)">${chEsc(displayCod)}${secCodStr}</span></td></tr>`; });
            survTable += `</table>`; const avgPodStr = validPodCnt > 0 ? (totalPod / validPodCnt).toFixed(1) + '일' : '-';

            // 🔥 체크박스 UI 삽입
            const survHeaderHtml = `
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px; border-bottom:1px solid var(--ink); padding-bottom:6px;">
                    <h4 style="margin:0;">사망 분석 (${deadRats.length}) · 생존율 <span class="mono" style="font-size:0.8rem; color:var(--ink-soft); margin-left:10px; font-weight:normal;" id="surv-avg-txt${uniqueSuffix}">[평균 생존: POD ${avgPodStr}]</span></h4>
                    <div style="display:flex; gap:15px; font-size:0.85rem;">
                        <label style="cursor:pointer; display:flex; align-items:center;"><input type="checkbox" id="chk-exc-surgfail${uniqueSuffix}" onchange="updateSurvivalChart('${uniqueSuffix}', '${sChartId}')" style="margin-right:5px;">Surgical Failure 제외</label>
                        <label style="cursor:pointer; display:flex; align-items:center;"><input type="checkbox" id="chk-exc-sac${uniqueSuffix}" onchange="updateSurvivalChart('${uniqueSuffix}', '${sChartId}')" style="margin-right:5px;">Sacrifice 제외</label>
                    </div>
                </div>
            `;

            finalHtml += `<div class="card" data-sec="surv">${survHeaderHtml}<div class="chart-area" style="height:250px;"><canvas id="${sChartId}"></canvas></div><button class="data-toggle-btn" onclick="toggleDisplay('${sTableId}')">▼ 상세 데이터</button><div id="${sTableId}" class="data-detail-box">${survTable}</div><div style="display:flex; gap:20px; margin-top:30px; border-top:1px solid #eee; padding-top:20px; flex-wrap:wrap;"><div style="flex:1; min-width:250px; text-align:center;"><h5 style="color:var(--navy); margin-bottom:10px;">사망 원인 (COD) 비율</h5><div style="height:220px;"><canvas id="${codChartId}"></canvas></div></div><div style="flex:1; min-width:250px; text-align:center;"><h5 style="color:var(--navy); margin-bottom:10px;">전체 ARE 비율 (O/X)</h5><div style="height:220px;"><canvas id="${areChartId}"></canvas></div></div></div></div>`;
        }

        const controlPanel = `<div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;"><button class="crosshair-toggle-btn" onclick="toggleCrosshair()" style="padding:4px 9px; border:1px solid ${isCrosshairEnabled ? 'var(--ink)' : 'var(--rule)'}; border-radius:2px; font-size:0.75rem; cursor:pointer; background:${isCrosshairEnabled ? 'var(--ink)' : 'var(--paper)'}; color:${isCrosshairEnabled ? 'var(--paper)' : 'var(--ink-soft)'}; transition:0.15s; font-weight:bold;">가이드선 ${isCrosshairEnabled ? 'ON' : 'OFF'}</button><button class="indiv-toggle-btn" onclick="toggleIndividual()" style="padding:4px 9px; border:1px solid ${isIndividualVisible ? 'var(--ink)' : 'var(--rule)'}; border-radius:2px; font-size:0.75rem; cursor:pointer; background:${isIndividualVisible ? 'var(--ink)' : 'var(--paper)'}; color:${isIndividualVisible ? 'var(--paper)' : 'var(--ink-soft)'}; transition:0.15s; font-weight:bold;">개별점 ${isIndividualVisible ? 'ON' : 'OFF'}</button><button class="axis-toggle-btn" onclick="toggleXAxisMode()" style="padding:4px 9px; border:none; border-radius:2px; font-size:0.75rem; cursor:pointer; background:var(--ink-blue); color:#fff; transition:0.15s; font-weight:bold;">${window.isAgeMode ? '주령(Age) 연속 보기' : '시점(POD) 보기'}</button><button style="font-size:0.75rem; color:var(--ink); background:var(--paper); border:1px solid var(--rule); padding:4px 9px; border-radius:2px; cursor:pointer; font-weight:bold;" onclick="Chart.getChart('${bpChartId}').resetZoom(); Chart.getChart('${wtChartId}').resetZoom();">줌 초기화</button></div>`;

        const sortedTicksSbp = Array.from(existTicksSbp).sort((a, b) => a - b);
        let bpTableHeaders = `<th style="width:40px;">Show</th><th>ID</th>` + sortedTicksSbp.map(pod => `<th style="min-width:60px; text-align:center; padding:5px;"><label style="cursor:pointer; display:flex; flex-direction:column; align-items:center;"><input type="checkbox" checked onchange="toggleTimepointVisibility('${bpChartId}', ${pod}, this.checked)" style="transform:scale(1.1); margin-bottom:4px;"><span style="line-height:1;">${getColLabel(pod)}</span></label></th>`).join('');
        let bpTable = `<div style="overflow-x:auto;"><table><tr>${bpTableHeaders}</tr>`;
        const avgSbpRow = sortedTicksSbp.map(pod => avgsSbp[pod] || '-');
        ratIds.forEach(id => { const rInfo = ratInfoMap[id]; const rData = scatterDataSbp.filter(d => d.rid === id); bpTable += `<tr><td style="text-align:center;"><input type="checkbox" checked data-ch-rat-vis="${chEsc(id)}" data-chart="${bpChartId}" aria-label="${chEsc(id)} 차트 표시" style="transform:scale(1.2); cursor:pointer;"></td><td><span aria-hidden="true">${rInfo.status === '사망' ? '💀' : '🟢'}</span> ${chEsc(id)}</td>`; sortedTicksSbp.forEach(pod => { const match = rData.find(d => { const checkX = window.isAgeMode ? (Math.round(d.realX * 7) / 7) : Math.round(d.realX); return Math.abs(checkX - pod) < 0.5; }); bpTable += `<td>${match ? match.y : '-'}</td>`; }); bpTable += `</tr>`; });
        bpTable += `<tr style="background:var(--stock-blue-soft); font-weight:bold;"><td>-</td><td>AVG</td>${avgSbpRow.map(v => `<td>${v}</td>`).join('')}</tr></table></div>`;
        finalHtml += `<div class="card" data-sec="bp"><div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; border-bottom:1px solid var(--ink); padding-bottom:6px; margin-bottom:8px;"><h4 style="margin:0;">혈압 (SBP)</h4>${controlPanel}</div><div class="chart-area" style="height:${chartHeight}"><canvas id="${bpChartId}"></canvas></div><button class="data-toggle-btn" onclick="toggleDisplay('${bpTableId}')">▼ 상세 데이터</button><div id="${bpTableId}" class="data-detail-box">${bpTable}</div></div>`;

        const sortedTicksWt = Array.from(existTicksWt).sort((a, b) => a - b);
        let wtTableHeaders = `<th style="width:40px;">Show</th><th>ID</th>` + sortedTicksWt.map(pod => `<th style="min-width:60px; text-align:center; padding:5px;"><label style="cursor:pointer; display:flex; flex-direction:column; align-items:center;"><input type="checkbox" checked onchange="toggleTimepointVisibility('${wtChartId}', ${pod}, this.checked)" style="transform:scale(1.1); margin-bottom:4px;"><span style="line-height:1;">${getColLabel(pod)}</span></label></th>`).join('');
        let wtTable = `<div style="overflow-x:auto;"><table><tr>${wtTableHeaders}</tr>`;
        const avgWtRow = sortedTicksWt.map(pod => avgsWt[pod] || '-');
        ratIds.forEach(id => { const rInfo = ratInfoMap[id]; const rData = scatterDataWt.filter(d => d.rid === id); wtTable += `<tr><td style="text-align:center;"><input type="checkbox" checked data-ch-rat-vis="${chEsc(id)}" data-chart="${wtChartId}" aria-label="${chEsc(id)} 차트 표시" style="transform:scale(1.2); cursor:pointer;"></td><td><span aria-hidden="true">${rInfo.status === '사망' ? '💀' : '🟢'}</span> ${chEsc(id)}</td>`; sortedTicksWt.forEach(pod => { const match = rData.find(d => { const checkX = window.isAgeMode ? (Math.round(d.realX * 7) / 7) : Math.round(d.realX); return Math.abs(checkX - pod) < 0.5; }); wtTable += `<td>${match ? match.y : '-'}</td>`; }); wtTable += `</tr>`; });
        wtTable += `<tr style="background:var(--stock-green-soft); font-weight:bold;"><td>-</td><td>AVG</td>${avgWtRow.map(v => `<td>${v}</td>`).join('')}</tr></table></div>`;
        finalHtml += `<div class="card" data-sec="wt"><div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; border-bottom:1px solid var(--ink); padding-bottom:6px; margin-bottom:8px;"><h4 style="margin:0;">체중 (Weight)</h4>${controlPanel}</div><div class="chart-area" style="height:${chartHeight}"><canvas id="${wtChartId}"></canvas></div><button class="data-toggle-btn" onclick="toggleDisplay('${wtTableId}')">▼ 상세 데이터</button><div id="${wtTableId}" class="data-detail-box">${wtTable}</div></div>`;

        resDiv.innerHTML = finalHtml;

        const areMaxY = fixedOptions && fixedOptions.maxAreLoc !== undefined ? Math.max(5, fixedOptions.maxAreLoc + 1) : undefined;
        const areLocLabels = Object.keys(areLocStats).sort();
        if(areLocLabels.length > 0) {
            const areLocMicro = areLocLabels.map(l => areLocStats[l].micro); const areLocMacro = areLocLabels.map(l => areLocStats[l].macro); const areLocUnk = areLocLabels.map(l => areLocStats[l].unk);
            chMakeChart(areLocChartId, { type: 'bar', data: { labels: areLocLabels, datasets: [ { label: 'Macro', data: areLocMacro, backgroundColor: '#8e24aa' }, { label: 'Micro', data: areLocMicro, backgroundColor: '#00897b' }, { label: '미확인', data: areLocUnk, backgroundColor: '#9e9e9e' } ] }, options: { maintainAspectRatio: false, scales: { x: { stacked: true }, y: { stacked: true, title: { display: true, text: '발생 갯수' }, ticks: { stepSize: 1 }, ...(areMaxY ? { max: areMaxY } : {}) } } } });
        } else { const canvasBox = document.getElementById(areLocChartId); if(canvasBox) canvasBox.parentElement.innerHTML = '<div style="text-align:center; color:var(--ink-soft); padding-top:40px;">저장된 상세 위치 데이터가 없습니다.</div>'; }

        const infLabels = infTps.map(tp => { if(infStats[tp].hasData === 0) return `${tp}\n(No Data)`; return `${tp}\n(n=${infStats[tp].validN})`; });
        const sizeDataSmall = infTps.map(tp => infStats[tp].validN > 0 ? (infStats[tp].small / infStats[tp].validN * 100).toFixed(1) : 0);
        const sizeDataLarge = infTps.map(tp => infStats[tp].validN > 0 ? (infStats[tp].large / infStats[tp].validN * 100).toFixed(1) : 0);
        chMakeChart(infSizeChartId, { type: 'bar', data: { labels: infLabels, datasets: [ { label: 'Large', data: sizeDataLarge, backgroundColor: '#d32f2f' }, { label: 'Small', data: sizeDataSmall, backgroundColor: '#ff9800' } ] }, options: { maintainAspectRatio: false, scales: { x: { stacked: true, ticks: { font: { size: 10 } } }, y: { stacked: true, max: 100, title: { display: true, text: '발생률 (%)' } } }, plugins: { tooltip: { callbacks: { label: function(ctx) { const tp = infTps[ctx.dataIndex]; const count = ctx.datasetIndex === 0 ? infStats[tp].large : infStats[tp].small; return `${ctx.dataset.label}: ${ctx.raw}% (${count}마리)`; } } } } } });

        const infMaxY = fixedOptions && fixedOptions.maxInfLoc !== undefined ? Math.max(5, fixedOptions.maxInfLoc + 1) : undefined;
        const locDataR = infTps.map(tp => infStats[tp].locR); const locDataL = infTps.map(tp => infStats[tp].locL); const locDataBoth = infTps.map(tp => infStats[tp].locBoth);
        chMakeChart(infLocChartId, { type: 'bar', data: { labels: infLabels, datasets: [ { label: 'R (우)', data: locDataR, backgroundColor: '#2196F3' }, { label: 'L (좌)', data: locDataL, backgroundColor: '#4CAF50' }, { label: 'Both (양측)', data: locDataBoth, backgroundColor: '#9C27B0' } ] }, options: { maintainAspectRatio: false, scales: { x: { stacked: true, ticks: { font: { size: 10 } } }, y: { stacked: true, title: { display: true, text: '발생 건수 (마리)' }, ticks: { stepSize: 1 }, ...(infMaxY ? { max: infMaxY } : {}) } } } });

        if (deadRats.length > 0) {
            // 전역에 원본 데이터 캐싱 (체크박스 토글 시 재계산용)
            if(!window.survDataCache) window.survDataCache = {};
            window.survDataCache[uniqueSuffix] = {
                allRats: ratDataList,
                fixedOpt: fixedOptions
            };

            // 차트 렌더링 호출 (지연 실행)
            setTimeout(() => { updateSurvivalChart(uniqueSuffix, sChartId); }, 50);

            const codCounts = {}; deadRats.forEach(r => { const cod = r.cod || extractLegacyCod(r.codFull) || 'Unknown'; codCounts[cod] = (codCounts[cod] || 0) + 1; });
            const areCountsObj = { 'O':0, 'X':0, '미기록':0 }; ratDataList.forEach(r => { const areMain = r.are ? r.are.split(' ')[0] : '미기록'; if(['O','X'].includes(areMain)) areCountsObj[areMain]++; else areCountsObj['미기록']++; });
            const dOpt = { maintainAspectRatio: false, plugins: { legend: { position: 'right' }, tooltip: { callbacks: { label: (ctx) => { const total = ctx.dataset.data.reduce((a,b)=>a+b,0); return `${ctx.label}: ${ctx.raw} (${((ctx.raw/total)*100).toFixed(1)}%)`; } } } } };
            const codBgColors = Object.keys(codCounts).map(k => typeof codColors !== 'undefined' && codColors[k] ? codColors[k] : '#C9CBCF');
            chMakeChart(codChartId, { type: 'doughnut', data: { labels: Object.keys(codCounts), datasets: [{ data: Object.values(codCounts), backgroundColor: codBgColors }] }, options: dOpt });
            chMakeChart(areChartId, { type: 'doughnut', data: { labels: Object.keys(areCountsObj), datasets: [{ data: Object.values(areCountsObj), backgroundColor: ['#1565C0', '#4CAF50', '#9E9E9E'] }] }, options: dOpt });
        }

        const getStandardPodsInRange = (minX, maxX) => { const pods = []; ["D0", "D2"].forEach(k => { const v = globalPodMap[k]; if (v >= minX && v <= maxX) pods.push(v); }); for (let i = 1; i <= 12; i++) { const k = `W${i}`; const v = globalPodMap[k]; if (v >= minX && v <= maxX) pods.push(v); } pods.sort((a, b) => a - b); return Array.from(new Set(pods)); };
        const buildLinearTicks = (minX, maxX, step) => { const ticks = []; const start = Math.ceil(minX); const end = Math.floor(maxX); for (let v = start; v <= end; v += step) ticks.push(v); return ticks; };

        const createChartOptions = (minX, maxX, minY, maxY) => {
            if (window.isAgeMode) {
                return {
                    maintainAspectRatio: false, layout: { padding: { right: 10, bottom: 28 } },
                    scales: {
                        x: { type: 'linear', title: { display: true, text: 'Age (Weeks / 주령)', font: {weight: 'bold'} }, min: Math.floor(globalMinX) - 0.5, max: Math.ceil(globalMaxX) + 0.5, ticks: { stepSize: 1, callback: function(value) { return value + 'w'; } }, grid: { color: '#eee' } },
                        y: { min: minY, max: maxY, ticks: { maxTicksLimit: 8 } }
                    },
                    plugins: {
                        zoom: { zoom: { wheel: { enabled: true, modifierKey: 'ctrl' }, pinch: { enabled: true }, mode: 'xy' }, pan: { enabled: true, mode: 'xy', threshold: 10 }, limits: { x: { min: globalMinX - 2, max: globalMaxX + 5 }, y: { min: 0, max: maxY + 200 } } },
                        tooltip: { enabled: true, callbacks: { title: (items) => { if (!items || !items.length) return ''; const it = items[0]; return (it.raw && it.raw.label) ? it.raw.label + ` (${it.raw.realX.toFixed(1)}w)` : it.parsed.x.toFixed(1) + 'w'; } } }
                    }
                };
            } else {
                return { maintainAspectRatio: false, layout: { padding: { right: 10, bottom: 28 } }, scales: { x: { type: 'linear', min: actualMinX, max: maxX, afterBuildTicks: (scale) => { const range = scale.max - scale.min; if (range > 24) { scale.ticks = getStandardPodsInRange(scale.min, scale.max).map(v => ({ value: v })); if(!scale.ticks.some(t=>t.value===dynamicArrivalPod)) scale.ticks.push({value:dynamicArrivalPod}); if(dynamicD00Pod !== null && !scale.ticks.some(t=>t.value===dynamicD00Pod)) scale.ticks.push({value:dynamicD00Pod}); return; } const ticks = buildLinearTicks(scale.min, scale.max, range > 30 ? 2 : 1); getStandardPodsInRange(scale.min, scale.max).forEach(v => ticks.push(v)); ticks.push(dynamicArrivalPod); if(dynamicD00Pod !== null) ticks.push(dynamicD00Pod); ticks.sort((a, b) => a - b); scale.ticks = Array.from(new Set(ticks)).map(v => ({ value: v })); }, ticks: { minRotation: 0, maxRotation: 0, autoSkip: true, autoSkipPadding: 8, callback: function (value) { return podToLabel(value); } }, grid: { color: (ctx) => (tickLabelMap[ctx.tick.value] || ctx.tick.value === dynamicArrivalPod || ctx.tick.value === dynamicD00Pod) ? '#D8D4C6' : '#EFEDE6' } }, y: { min: minY, max: maxY, ticks: { maxTicksLimit: 8 } } }, plugins: { zoom: { zoom: { wheel: { enabled: true, modifierKey: 'ctrl' }, pinch: { enabled: true }, mode: 'xy' }, pan: { enabled: true, mode: 'xy', threshold: 10 }, limits: { x: { min: actualMinX, max: maxX + 50 }, y: { min: 0, max: maxY + 200 } } }, tooltip: { enabled: true, callbacks: { title: (items) => { if (!items || !items.length) return ''; const it = items[0]; const pod = Math.round(it.parsed.x); if (it.dataset && it.dataset.label === 'Average') return podToLabel(pod); return (it.raw && it.raw.label) ? it.raw.label : podToLabel(pod); } } } } };
            }
        };

        // 체중 · 혈압은 군별 선 (코호트 분석과 같은 규칙 · 같은 색). 조건끼리의 비교는 위 「겹쳐 보기」 카드가 맡는다.
        const cfgBy = {};
        const rlCohorts = [...new Set(ratDataList.map(r => String(r.cohort)))];
        try { (await Promise.all(rlCohorts.map(c => getCohortConfig(c)))).forEach((cf, i) => { cfgBy[rlCohorts[i]] = cf || {}; }); } catch (e) { console.warn('코호트 설정 읽기 실패', e); }
        const gInfo = chGroupInfo(ratDataList, cfgBy);
        const wtOpts = createChartOptions(rangeWtX.min, rangeWtX.max, rangeWtY.min, rangeWtY.max);
        chGroupOpts(wtOpts, '체중 (g)');
        const wtChart = chMakeChart(wtChartId, { type: 'scatter', data: { datasets: [...chGroupLineSets(scatterDataWt, gInfo), chIndivSet(scatterDataWt, gInfo)] }, options: wtOpts, plugins: [syncCrosshairPlugin, ratTrailPlugin] });
        document.getElementById(wtChartId).ondblclick = () => wtChart.resetZoom();

        const bpOpts = createChartOptions(rangeSbpX.min, rangeSbpX.max, rangeSbpY.min, rangeSbpY.max);
        chGroupOpts(bpOpts, 'SBP (mmHg)');
        const bpChart = chMakeChart(bpChartId, { type: 'scatter', data: { datasets: [...chGroupLineSets(scatterDataSbp, gInfo), chIndivSet(scatterDataSbp, gInfo)] }, options: bpOpts, plugins: [syncCrosshairPlugin, ratTrailPlugin] });
        document.getElementById(bpChartId).ondblclick = () => bpChart.resetZoom();

        wtChart._syncType = 'wt'; bpChart._syncType = 'sbp'; wtChart._syncScope = 'trend'; bpChart._syncScope = 'trend';
        syncChartsWt = syncChartsWt.filter(c => c && !c._destroyed); syncChartsSbp = syncChartsSbp.filter(c => c && !c._destroyed);
        if (!syncChartsWt.includes(wtChart)) syncChartsWt.push(wtChart);
        if (!syncChartsSbp.includes(bpChart)) syncChartsSbp.push(bpChart);
        let __zoomSyncLock = false;
        function syncZoomPeers(source, peers) { if (__zoomSyncLock) return; __zoomSyncLock = true; const sx = source.scales.x; const sy = source.scales.y; peers.forEach(t => { if (!t || t === source || t._destroyed) return; if (t._syncType !== source._syncType) return; if (t._syncScope !== source._syncScope) return; t.options.scales.x.min = sx.min; t.options.scales.x.max = sx.max; t.options.scales.y.min = sy.min; t.options.scales.y.max = sy.max; t.update('none'); }); __zoomSyncLock = false; }
        //wtChart.options.plugins.zoom.zoom.onZoomComplete = ({ chart }) => syncZoomPeers(chart, syncChartsWt); wtChart.options.plugins.zoom.pan.onPanComplete   = ({ chart }) => syncZoomPeers(chart, syncChartsWt);
        //bpChart.options.plugins.zoom.zoom.onZoomComplete = ({ chart }) => syncZoomPeers(chart, syncChartsSbp); bpChart.options.plugins.zoom.pan.onPanComplete   = ({ chart }) => syncZoomPeers(chart, syncChartsSbp);
        wtChart.update('none'); bpChart.update('none');

    } catch (e) { console.error(e); resDiv.innerHTML = headerHtml + `<p style="color:red">오류 발생: ${e.message}</p>`; }
}

// [공통] 필터 적용 로직 (개체 숨김 + 시점 숨김 동시 적용)
function applyChartFilters(chart) {
    chart.data.datasets.forEach(ds => {
        // 원본 데이터 캐싱 (최초 1회)
        if (!ds._originalData) {
            ds._originalData = [...ds.data];
        }

        ds.data = ds._originalData.filter(d => {
            // 1. 개체(Rat ID) 필터 확인 (Individual 점에만 해당)
            if (d.rid && chart._hiddenRats && chart._hiddenRats.has(d.rid)) {
                return false;
            }

            // 2. 시점(Timepoint) 필터 확인 (Average 선, Individual 점 모두 해당)
            // Scatter는 jitter가 있으므로 반올림하여 POD 비교
            const p = Math.round(d.x);
            if (chart._hiddenTimepoints && chart._hiddenTimepoints.has(p)) {
                return false;
            }

            return true;
        });
    });

    chart.update('none'); // 애니메이션 없이 즉시 반영
}



// [신규] 차트 데이터 표시/숨김 토글 함수 (테이블 체크박스 연동)
function toggleRatVisibility(chartId, ratId, isChecked) {
    const chart = Chart.getChart(chartId);
    if (!chart) return;

    // 숨겨진 랫드 목록 관리
    if (!chart._hiddenRats) chart._hiddenRats = new Set();

    if (isChecked) {
        chart._hiddenRats.delete(ratId);
    } else {
        chart._hiddenRats.add(ratId);
    }

    applyChartFilters(chart);
}

function toggleTimepointVisibility(chartId, pod, isChecked) {
    const chart = Chart.getChart(chartId);
    if (!chart) return;

    // 숨겨진 시점 목록 관리
    if (!chart._hiddenTimepoints) chart._hiddenTimepoints = new Set();

    if (isChecked) {
        chart._hiddenTimepoints.delete(pod);
    } else {
        chart._hiddenTimepoints.add(pod);
    }

    applyChartFilters(chart);
}

function updateCompScatter(filterTp, uniqueSuffix) {
// 1. 현재 차트의 필터 상태 업데이트
compFilterState[uniqueSuffix] = filterTp;

// 2. 버튼 스타일 업데이트 (수정된 부분)
// 기존: document.querySelectorAll('.comp-filter-btn-' + uniqueSuffix) -> 점(.) 오류 발생 가능
// 변경: id가 'btn-comp-SUFFIX-'로 시작하는 모든 요소를 찾음 -> 안전함
const btns = document.querySelectorAll(`[id^="btn-comp-${uniqueSuffix}-"]`);

btns.forEach(b => {
    b.classList.remove('btn-blue');
    b.classList.add('btn-white');
    b.style.border = '1px solid #ccc';
});

const activeBtn = document.getElementById(`btn-comp-${uniqueSuffix}-${filterTp}`);
if(activeBtn) {
    activeBtn.classList.remove('btn-white');
    activeBtn.classList.add('btn-blue');
    activeBtn.style.border = 'none';
}

// 3. 데이터 통합 및 스케일 계산 (기존 로직 동일)

Object.keys(compScatterDataCache).forEach(key => {
    const cache = compScatterDataCache[key];
    const currentFilter = compFilterState[key] || 'All';
    const filtered = (currentFilter === 'All') ? cache : cache.filter(pt => pt.tp === currentFilter);
    combinedData = combinedData.concat(filtered);
});


if (combinedData.length > 0) {
    combinedData.forEach(p => {
        if (p.y > maxW) maxW = p.y;
        if (p.y < minW) minW = p.y;
    });
} else { maxW = 500; minW = 0; }

const yMax = Math.ceil((maxW + 10) / 5) * 5;
const yMin = Math.max(0, Math.floor((minW - 10) / 5) * 5);

// 4. 차트 업데이트 (기존 로직 동일)
Object.keys(compScatterCharts).forEach(key => {
    const chart = compScatterCharts[key];
    const cache = compScatterDataCache[key];
    const currentFilter = compFilterState[key] || 'All';

    if(!chart || !cache) return;

    const filteredData = (currentFilter === 'All') ? cache : cache.filter(pt => pt.tp === currentFilter);
    chart.data.datasets[0].data = filteredData;

    const labels = chart.customLabels || [];
    if (currentFilter === 'All') {
            chart.data.datasets[1].data = [];
            chart.options.scales.x.min = -0.5;
            chart.options.scales.x.max = labels.length - 0.5;
    } else {
            if(filteredData.length > 0) {
                const sum = filteredData.reduce((acc, cur) => acc + cur.y, 0);
                const avg = sum / filteredData.length;
                const idx = labels.indexOf(currentFilter);
                const minX = idx - 0.5;
                const maxX = idx + 0.5;

                chart.data.datasets[1].data = [{ x: minX, y: avg }, { x: maxX, y: avg }];
                chart.options.scales.x.min = minX;
                chart.options.scales.x.max = maxX;
            } else {
                chart.data.datasets[1].data = [];
            }
    }

    chart.options.scales.y.max = yMax;
    chart.options.scales.y.min = yMin;
    chart.options.scales.y.ticks.stepSize = 5;

    chart.update();
});
}


// [수정] 개별 필터 업데이트 및 축 동기화
function updateTrendScatter(filterTp, groupKey) {
    // 1. 해당 그룹의 필터 상태 업데이트
    trendFilterState[groupKey] = filterTp;

    // 2. 해당 그룹의 버튼 스타일만 업데이트
    const btns = document.querySelectorAll(`.trend-filter-btn-${groupKey}`);
    btns.forEach(b => {
        b.classList.remove('btn-blue');
        b.classList.add('btn-white');
        b.style.border = '1px solid #ccc';
    });
    const activeBtn = document.getElementById(`btn-trend-${groupKey}-${filterTp}`);
    if(activeBtn) {
        activeBtn.classList.remove('btn-white');
        activeBtn.classList.add('btn-blue');
        activeBtn.style.border = 'none';
    }

    // 3. 축 통일을 위해 Low와 High 양쪽의 현재 표시 데이터(필터 적용됨)를 모두 가져와서 Min/Max 계산
    let combinedData = [];

    ['low', 'high'].forEach(key => {
        const currentFilter = trendFilterState[key];
        const cache = trendScatterDataCache[key];
        if(cache) {
            const filtered = (currentFilter === 'All') ? cache : cache.filter(pt => pt.tp === currentFilter);
            combinedData = combinedData.concat(filtered);
        }
    });

    // 통합 Y축 범위 계산
    let maxW = 0;
    let minW = 9999;
    if (combinedData.length > 0) {
        combinedData.forEach(p => {
            if (p.y > maxW) maxW = p.y;
            if (p.y < minW) minW = p.y;
        });
    } else { maxW = 500; minW = 0; }

    const yMax = maxW + 10;
    const yMin = Math.max(0, minW - 10);

    // 4. Low/High 차트 각각 업데이트 (각자의 필터 상태에 맞춰 데이터 갱신하되, 축은 위에서 계산한 값으로 통일)
    ['low', 'high'].forEach(key => {
        const chart = trendScatterCharts[key];
        const cache = trendScatterDataCache[key];
        const currentFilter = trendFilterState[key];

        if(!chart || !cache) return;

        const filteredData = (currentFilter === 'All') ? cache : cache.filter(pt => pt.tp === currentFilter);

        // 데이터 업데이트
        chart.data.datasets[0].data = filteredData;

        // 평균선 (가로 직선)
        if (currentFilter === 'All') {
            chart.data.datasets[1].data = [];
            chart.options.scales.x.min = -0.5;
            chart.options.scales.x.max = trendTimepointsCache.length - 0.5;
        } else {
            if (filteredData.length > 0) {
                const sum = filteredData.reduce((acc, cur) => acc + cur.y, 0);
                const avg = sum / filteredData.length;
                const idx = trendTimepointsCache.indexOf(currentFilter);
                const minX = idx - 0.5;
                const maxX = idx + 0.5;
                chart.data.datasets[1].data = [{ x: minX, y: avg }, { x: maxX, y: avg }];
                chart.options.scales.x.min = minX;
                chart.options.scales.x.max = maxX;
            } else {
                chart.data.datasets[1].data = [];
            }
        }

        // Y축 업데이트 (동기화된 값 적용 + 5단위)
        chart.options.scales.y.max = yMax;
        chart.options.scales.y.min = yMin;
        chart.options.scales.y.ticks.stepSize = 5; // 5단위 보장

        chart.update();
    });
}

function updateAreBarMulti(suffix) {
    const wrap = document.getElementById(`are-data-wrap-${suffix}`);
    if (!wrap) return;

    const totalN = Number(wrap.dataset.total);
    const validN = Number(wrap.dataset.valid);
    const chks = wrap.querySelectorAll('input[type="checkbox"]:checked');

    let targetCount = 0;
    chks.forEach(chk => {
        if(chk.value === 'micro') targetCount += Number(wrap.dataset.micro);
        if(chk.value === 'macro') targetCount += Number(wrap.dataset.macro);
        if(chk.value === '미확인') targetCount += Number(wrap.dataset.unk);
    });

    const rateTotal = totalN > 0 ? ((targetCount / totalN) * 100).toFixed(1) : 0;
    const rateValid = validN > 0 ? ((targetCount / validN) * 100).toFixed(1) : 0;

    document.getElementById(`are-text-total-${suffix}`).innerText = `${targetCount} / ${totalN} (${rateTotal}%)`;
    document.getElementById(`are-bar-total-${suffix}`).style.width = `${rateTotal}%`;
    document.getElementById(`are-text-valid-${suffix}`).innerText = `${targetCount} / ${validN} (${rateValid}%)`;
    document.getElementById(`are-bar-valid-${suffix}`).style.width = `${rateValid}%`;
}

function renderSankeyChart(ctxId, deadRats, colorsMap) {
    const ctx = document.getElementById(ctxId);
    if (!ctx) return;

    const flows = {};

    deadRats.forEach(r => {
        const cod = r.cod || extractLegacyCod(r.codFull) || "Unknown";
        const areFull = r.are || "Unknown";
        let areMain = areFull.split(' ')[0]; // 'O', 'X', '미확인' (괄호 제거용)

        // 1차 연결: All Dead -> COD (사망원인)
        flows[`Dead|${cod}`] = (flows[`Dead|${cod}`] || 0) + 1;

        // 2차 연결: COD -> ARE 여부
        // Surgical Failure 나 Sacrifice 는 보통 ARE와 무관하므로 제외합니다.
        if(cod !== "Surgical Failure" && cod !== "Sacrifice" && cod !== "Unknown") {
                flows[`${cod}|ARE: ${areMain}`] = (flows[`${cod}|ARE: ${areMain}`] || 0) + 1;
        }
    });

    const sankeyData = Object.keys(flows).map(key => {
        const [from, to] = key.split('|');
        return { from, to, flow: flows[key] };
    });

    const getNodeColor = (node) => {
        if (colorsMap && colorsMap[node]) return colorsMap[node];
        if (node.includes("ARE: O")) return "#d32f2f";
        if (node.includes("ARE: X")) return "#1565C0";
        return '#bdbdbd';
    };

    if (window._sankeyCharts && window._sankeyCharts[ctxId]) {
        try { window._sankeyCharts[ctxId].destroy(); } catch(e) {}
    }
    if (!window._sankeyCharts) window._sankeyCharts = {};

    window._sankeyCharts[ctxId] = new Chart(ctx, {
        type: 'sankey',
        data: {
            datasets: [{
                data: sankeyData,
                colorFrom: (c) => getNodeColor(c.dataset.data[c.dataIndex].from),
                colorTo: (c) => getNodeColor(c.dataset.data[c.dataIndex].to),
                borderWidth: 0,
                labels: sankeyData.reduce((acc, cur) => { acc[cur.from] = cur.from; acc[cur.to] = cur.to; return acc; }, {})
            }]
        },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }
    });
}

// ==========================================
// 랫드 상세 — 음수 · 사료 섭취 (+ 메트포민 도달량)
//  · 섭취는 케이지 단위로만 잰다. 그 개체가 들어 있던 구간(cageFeeding.ratIds)의 '마리당' 값이다
//  · 메트포민 도달량은 섭취량 화면과 같은 규칙(metDoseIntervals) — 물 안 간 날은 직전 농도가 이어진다
//  · 이상·처치일·재실변동·사망발생·주말 구간은 속 빈 점으로 그리고, 상세 표에 사유를 적는다
// ==========================================
let rdIntakeRows = [];
async function rdRenderIntake(rat) {
    const body = document.getElementById('rd-intake-body');
    if (!body) return;
    try {
        const snap = await db.collection('cageFeeding').where('cohort', '==', String(rat.cohort)).get();
        const all = snap.docs.map(d => d.data());
        const mine = all.filter(r => (r.ratIds || []).includes(rat.ratId));
        if (!mine.length) { body.innerHTML = '케이지 섭취 기록이 없습니다. (케이지별 입력을 쓰기 전 코호트)'; return; }

        // 메트포민 도달량: 케이지의 모든 기록으로 농도를 이어 계산한 뒤 이 개체 구간만 고른다
        const doseOf = new Map();
        [...new Set(mine.map(r => String(r.cageId)))].forEach(cid => {
            metDoseIntervals(all.filter(r => String(r.cageId) === cid)).forEach(iv => doseOf.set(iv.row, iv.dose));
        });
        const at = r => r.at?.toMillis?.() || new Date(r.dateStr + 'T12:00:00').getTime();
        rdIntakeRows = mine.slice().sort((a, b) => at(a) - at(b)).map(r => {
            const why = [...(r.flags || [])];
            if (typeof rowSpansWeekend === 'function' && rowSpansWeekend(r)) why.push('주말');
            return { date: r.dateStr, cage: r.cageId, n: r.ratCount, hours: Number(r.intervalHours) || null,
                     water: typeof r.waterPerCapita === 'number' && r.waterPerCapita > 0 ? r.waterPerCapita : null,
                     food: typeof r.foodPerCapita === 'number' && r.foodPerCapita > 0 ? r.foodPerCapita : null,
                     dose: doseOf.has(r) ? doseOf.get(r) : null, why };
        });
        const hasDose = rdIntakeRows.some(x => x.dose > 0);
        const chk = (id, label, color, on) => `<label style="cursor:pointer; display:flex; align-items:center; font-weight:bold; color:${color};"><input type="checkbox" id="${id}" ${on ? 'checked' : ''} onchange="rdDrawIntake()" style="margin-right:5px; width:auto; transform:scale(1.2);"> ${label}</label>`;
        body.innerHTML = `
            <div style="display:flex; justify-content:center; align-items:center; gap:15px; flex-wrap:wrap; margin-bottom:10px; background:var(--paper); border:1px solid var(--rule); padding:8px; border-radius:2px; color:var(--ink);">
                ${chk('chk-in-water', '물 (mL/마리·일)', '#1565C0', true)}
                ${chk('chk-in-food', '사료 (g/마리·일)', '#B45309', true)}
                ${hasDose ? chk('chk-in-dose', '메트포민 (mg/kg/일)', '#7B1FA2', false) : ''}
            </div>
            <div class="chart-area"><canvas id="rdIntakeChart"></canvas></div>
            <div style="font-size:0.78rem; color:var(--ink-soft); margin-top:6px;">케이지 단위로 잰 값을 마리 수로 나눈 것입니다(합사 중엔 같은 케이지 개체와 같은 값). 속 빈 점 = 이상·처치일·재실변동·사망발생·주말 구간.</div>
            <div style="margin-top:10px; text-align:center;"><button class="btn btn-blue btn-small" onclick="toggleDisplay('rd-intake-table')">Detail ▼</button></div>
            <div id="rd-intake-table" style="display:none; margin-top:10px;">
                <table><tr><th>날짜</th><th>케이지</th><th>마리</th><th>구간(h)</th><th>물</th><th>사료</th>${hasDose ? '<th>메트포민</th>' : ''}<th>제외 사유</th></tr>
                ${rdIntakeRows.slice().reverse().map(x => `<tr><td>${x.date}</td><td>${chEsc(x.cage)}번</td><td>${x.n ?? '-'}</td><td>${x.hours ? x.hours.toFixed(0) : '-'}</td>
                    <td>${x.water !== null ? x.water.toFixed(1) : '-'}</td><td>${x.food !== null ? x.food.toFixed(1) : '-'}</td>
                    ${hasDose ? `<td>${x.dose > 0 ? x.dose.toFixed(0) : '-'}</td>` : ''}<td>${chEsc(x.why.join(', '))}</td></tr>`).join('')}
                </table>
            </div>`;
        rdDrawIntake();
    } catch (e) {
        console.error(e);
        body.innerHTML = `<span style="color:var(--stamp);">섭취 기록을 불러오지 못했습니다: ${chEsc(e.message)}</span>`;
    }
}

function rdDrawIntake() {
    const rows = rdIntakeRows;
    const on = id => { const el = document.getElementById(id); return !!(el && el.checked); };
    const style = (color, key) => ({
        borderColor: color, backgroundColor: color, spanGaps: true, tension: 0.15,
        pointRadius: rows.map(x => x[key] !== null ? (x.why.length ? 4 : 3) : 0),
        pointBackgroundColor: rows.map(x => x.why.length ? '#fff' : color), pointBorderColor: color, pointBorderWidth: 1.5
    });
    const datasets = [];
    if (on('chk-in-water')) datasets.push({ label: '물 (mL/마리·일)', data: rows.map(x => x.water), yAxisID: 'yW', ...style('#1565C0', 'water') });
    if (on('chk-in-food')) datasets.push({ label: '사료 (g/마리·일)', data: rows.map(x => x.food), yAxisID: 'yF', ...style('#B45309', 'food') });
    if (on('chk-in-dose')) datasets.push({ label: '메트포민 (mg/kg/일)', data: rows.map(x => x.dose > 0 ? x.dose : null), yAxisID: 'yD', borderDash: [5, 3], ...style('#7B1FA2', 'dose') });
    chMakeChart('rdIntakeChart', {
        type: 'line',
        // 케이지를 옮긴 날은 같은 날짜가 두 번 나온다 — 뒤의 것에 케이지 번호를 붙여 구분
        data: { labels: rows.map((x, i) => (i > 0 && rows[i - 1].date === x.date) ? `${x.date} (${x.cage}번)` : x.date), datasets },
        options: {
            maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
            scales: {
                yW: { position: 'left', display: on('chk-in-water'), beginAtZero: true, title: { display: true, text: '물 mL' } },
                yF: { position: 'right', display: on('chk-in-food'), beginAtZero: true, grid: { drawOnChartArea: false }, title: { display: true, text: '사료 g' } },
                yD: { position: 'right', display: on('chk-in-dose'), beginAtZero: true, grid: { drawOnChartArea: false }, title: { display: true, text: 'mg/kg/일' } }
            },
            plugins: { tooltip: { callbacks: { footer: (items) => {
                const x = rows[items[0].dataIndex]; if (!x) return '';
                return [`${x.cage}번 · ${x.n ?? '?'}마리${x.hours ? ` · ${x.hours.toFixed(0)}시간` : ''}`, ...(x.why.length ? [`제외: ${x.why.join(', ')}`] : [])];
            } } } }
        }
    });
}

function renderBpChart() {
    if (bpChartInstance) bpChartInstance.destroy();
    const showSbp = document.getElementById('chk-sbp').checked;
    const showWt = document.getElementById('chk-wt').checked;
    const ctx = document.getElementById('bpChart');
    const datasets = [];
    if (showSbp) { datasets.push({ label: 'SBP', data: globalBpData.map(d => d.sbp), borderColor: '#d32f2f', yAxisID: 'y', spanGaps: true }); }
    if (showWt) { datasets.push({ label: 'WT', data: globalBpData.map(d => d.wt), borderColor: '#00c853', yAxisID: 'y1', spanGaps: true }); }

    bpChartInstance = new Chart(ctx, {
        type: 'line',
        data: { labels: globalBpData.map(d => (d.label && d.label !== d.date) ? `${d.date} (${d.label})` : d.date), datasets: datasets },
        options: { maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, scales: { y: { position: 'left', display: showSbp }, y1: { position: 'right', display: showWt, grid: { drawOnChartArea: false } } } }
    });
}

async function renderGroupSelectors() {
    const ratsData = await getRatsWithCache();

    const cohortMap = {};
    ratsData.forEach(d => {
        const c = d.cohort;
        const g = d.group || 'G1';
        if (!cohortMap[c]) cohortMap[c] = new Set();
        cohortMap[c].add(g);
    });
    const sorted = Object.keys(cohortMap).sort((a,b)=>Number(b)-Number(a));

    const createList = (id) => {
        const con = document.getElementById(id);
        con.innerHTML = '';

        // 상하 간격 줄이기
        con.style.display = 'flex';
        con.style.flexDirection = 'column';
        con.style.gap = '4px';

        sorted.forEach(c => {
            const sortedGroups = Array.from(cohortMap[c]).sort();
            const wrapper = document.createElement('div');
            wrapper.className = 'cohort-wrapper';
            // 그룹 비교 탭은 세로로 길어지지 않게 코호트 이름과 그룹들을 가로(Row)로 한 줄에 배치합니다.
            wrapper.style.cssText = "display:flex; align-items:center; flex-wrap:wrap; border-bottom:1px dashed #eee; padding-bottom:4px;";

            const mainLbl = document.createElement('label');
            mainLbl.style.cssText = "cursor:pointer; font-weight:bold; font-size:0.8rem; color:var(--navy); display:flex; align-items:center; margin:0 8px 0 0; white-space:nowrap;";
            mainLbl.innerHTML = `<input type="checkbox" class="co-main-cb" value="${c}" style="margin:0 4px 0 0; transform:scale(1.0);" onchange="
                const chks = this.closest('.cohort-wrapper').querySelectorAll('.grp-checkbox');
                chks.forEach(chk => chk.checked = this.checked);
            ">Cohort ${c}`;
            wrapper.appendChild(mainLbl);

            const grpBox = document.createElement('div');
            grpBox.style.cssText = "display:flex; flex-wrap:wrap; gap:4px;";
            sortedGroups.forEach(g => {
                const lbl = document.createElement('label');
                lbl.style.cssText = "cursor:pointer; font-size:0.8rem; color:var(--ink-soft); display:flex; align-items:center; background:var(--paper); padding:6px 9px; border-radius:2px; border:1px solid var(--rule); white-space:nowrap; min-height:24px;";
                lbl.innerHTML = `<input type="checkbox" class="grp-checkbox" value="${c}||${g}" style="margin:0 4px 0 0; transform:scale(1.1);" onchange="
                const wrap = this.closest('.cohort-wrapper');
                const mainCb = wrap.querySelector('.co-main-cb');
                if(this.checked) { mainCb.checked = false; }
                ">${g}`;
                grpBox.appendChild(lbl);
            });
            wrapper.appendChild(grpBox);
            con.appendChild(wrapper);
        });
    };
    createList('grp-list-a');
    createList('grp-list-b');
    createList('grp-list-c');
}

async function renderCohortCheckboxes(containerId) {
    const ratsData = await getRatsWithCache();

    // 코호트별 그룹(G1, G2 등) 매핑
    const cohortMap = {};
    ratsData.forEach(d => {
        const c = d.cohort;
        const g = d.group || 'G1';
        if (!cohortMap[c]) cohortMap[c] = new Set();
        cohortMap[c].add(g);
    });

    const sortedCohorts = Object.keys(cohortMap).sort((a,b)=>Number(b)-Number(a));
    const container = document.getElementById(containerId);
    container.innerHTML = '';

    if(sortedCohorts.length === 0) {
        container.innerHTML = '<div style="padding:10px; font-size:0.85rem; color:var(--ink-soft);">데이터가 없습니다.</div>';
        return;
    }

    // 컨테이너 간격 최소화
    container.style.display = 'flex';
    container.style.flexWrap = 'wrap';
    container.style.gap = '6px';

    sortedCohorts.forEach(c => {
        const sortedGroups = Array.from(cohortMap[c]).sort();
        const wrapper = document.createElement('div');
        wrapper.className = 'cohort-wrapper';
        wrapper.style.cssText = "border:1px solid var(--rule); padding:4px 6px; border-radius:2px; background:var(--sheet); display:flex; flex-direction:column; align-items:flex-start;";

        // 상위 코호트 체크박스
        const header = document.createElement('label');
        header.style.cssText = "cursor:pointer; font-weight:900; font-size:0.85rem; color:var(--navy); display:flex; align-items:center; border-bottom:1px solid #eee; padding-bottom:3px; margin-bottom:3px; width:100%; white-space:nowrap;";
        header.innerHTML = `<input type="checkbox" class="co-main-cb" value="${c}" style="margin:0 5px 0 0; transform:scale(1.15);" onchange="
            const wrap = this.closest('.cohort-wrapper');
            const chks = wrap.querySelectorAll('.grp-checkbox');
            if(this.checked) { chks.forEach(chk => chk.checked = false); }
        ">Cohort ${c}`;
        wrapper.appendChild(header);

        // 하위 그룹 컨테이너
        const grpContainer = document.createElement('div');
        grpContainer.style.cssText = "display:flex; flex-wrap:wrap; gap:4px; padding-left:2px;";

        sortedGroups.forEach(g => {
            const lbl = document.createElement('label');
            lbl.style.cssText = "cursor:pointer; font-size:0.8rem; color:var(--ink-soft); display:flex; align-items:center; background:var(--paper); padding:6px 9px; border-radius:2px; border:1px solid var(--rule); white-space:nowrap; min-height:24px;";

            // 👇 문제의 원인이었던 자동 체크 로직 제거 및 독립 작동으로 변경
            lbl.innerHTML = `<input type="checkbox" class="grp-checkbox" value="${c}||${g}" style="margin:0 4px 0 0; transform:scale(1.1);" onchange="
                const wrap = this.closest('.cohort-wrapper');
                const mainCb = wrap.querySelector('.co-main-cb');
                if(this.checked) { mainCb.checked = false; }
            ">${g}`;

            grpContainer.appendChild(lbl);
        });

        wrapper.appendChild(grpContainer);
        container.appendChild(wrapper);
    });
}

async function loadCohortComparison() {
    { const ov = document.getElementById('batch-overlay-wrapper'); if (ov) ov.remove(); }
    compScatterCharts = {};
    compScatterDataCache = {};
    compFilterState = {};

    syncChartsSbp = []; syncChartsWt = [];
    activeCrosshairValSbp = null; activeCrosshairValWt = null;

    // [수정] 통합(Cohort) 단위인지, 개별(Group) 단위인지 사용자 선택 감지
    const wrappers = document.querySelectorAll('#comp-check-list .cohort-wrapper');
    let comparisonUnits = []; // { type: 'cohort'|'group', val: '12'|'12||G1', expanded: ['12||G1', ...] }

    wrappers.forEach(wrap => {
        const mainCb = wrap.querySelector('.co-main-cb');
        const grpCbs = Array.from(wrap.querySelectorAll('.grp-checkbox'));

        if (mainCb && mainCb.checked) {
            comparisonUnits.push({ type: 'cohort', val: mainCb.value, expanded: grpCbs.map(cb => cb.value) });
        } else {
            grpCbs.filter(cb => cb.checked).forEach(cb => {
                comparisonUnits.push({ type: 'group', val: cb.value, expanded: [cb.value] });
            });
        }
    });

    if(comparisonUnits.length < 2) return alert("비교할 대상(코호트 또는 그룹)을 2개 이상 선택해주세요.");

    const container = document.getElementById('comp-res-area');
    container.innerHTML = '<div class="loader"></div> 데이터 범위 계산 중...';

    try {
        const allTargetVals = comparisonUnits.flatMap(u => u.expanded);
        const targetCohorts = [...new Set(allTargetVals.map(v => v.split('||')[0]))];
        const ratPromises = targetCohorts.map(c => db.collection("rats").where("cohort", "==", c).get());
        const ratSnaps = await Promise.all(ratPromises);

        let allRats = [];
        let globalMaxAge = 0, globalMinAge = 999;

        ratSnaps.forEach(snap => snap.forEach(d => {
            const r = d.data();
            const key = `${r.cohort}||${r.group || 'G1'}`;
            if (allTargetVals.includes(key)) {
                allRats.push(r);
                const arrAge = r.arrivalAge ? Number(r.arrivalAge) : 6;
                if(arrAge < globalMinAge) globalMinAge = arrAge;

                let endAge = arrAge;
                if(r.status === '사망' && r.deathDate && r.arrivalDate) endAge = arrAge + ((new Date(r.deathDate) - new Date(r.arrivalDate))/(1000*60*60*24*7));
                else if(r.arrivalDate) endAge = arrAge + (daysBetween(r.arrivalDate) / 7);
                if(endAge > globalMaxAge) globalMaxAge = endAge;
            }
        }));

        const measByRat = await chFetchMeasByRatIds(allRats.map(r => r.ratId));

        let globalMinX = 0, globalMaxX = 0, globalMaxSbp = 0, globalMaxWt = 0;
        let globalMinSbp = 9999, globalMinWt = 9999;
        const unionStandardTicks = new Set();

        allRats.forEach(r => {
            (measByRat[r.ratId] || []).forEach(v => {
                const pod = getPodForLabel(v.timepoint, r.surgeryDate, v.date);
                if (pod !== null) {
                    if (pod < globalMinX) globalMinX = pod;
                    if (pod > globalMaxX) globalMaxX = pod;
                }
                if (v.sbp) { const s = Number(v.sbp); if (s > globalMaxSbp) globalMaxSbp = s; if (s < globalMinSbp) globalMinSbp = s; }
                if (v.weight) { const w = Number(v.weight); if (w > globalMaxWt) globalMaxWt = w; if (w < globalMinWt) globalMinWt = w; }
                if (v.timepoint && globalPodMap.hasOwnProperty(v.timepoint)) unionStandardTicks.add(v.timepoint);
            });
        });

        // [하이브리드] 비교되는 모든 쥐 전체의 평균 반입→수술 간격(avgGap) 공유
        let gapSum = 0, gapCnt = 0;
        allRats.forEach(r => {
            if (r.arrivalDate && r.surgeryDate) { const g = Math.round((new Date(r.surgeryDate) - new Date(r.arrivalDate)) / 86400000); if (g > 0) { gapSum += g; gapCnt++; } }
        });
        const avgGap = gapCnt > 0 ? Math.round(gapSum / gapCnt) : 7;
        const actualMinX = -avgGap - 2;

        let globalMaxAreLoc = 0; let globalMaxInfLoc = 0; const infTps = ['D2', 'W1', 'W4', 'W8', 'W12'];

        comparisonUnits.forEach(unit => {
            const ratsInGrp = allRats.filter(r => unit.expanded.includes(`${r.cohort}||${r.group || 'G1'}`));
            const locStats = {}; const infStats = {}; infTps.forEach(tp => infStats[tp] = 0);

            ratsInGrp.forEach(r => {
                if (r.areList && Array.isArray(r.areList)) {
                    r.areList.forEach(loc => {
                        let locStr = loc.side;
                        if (loc.side !== 'BA' && loc.art && loc.art !== '-') locStr += ' ' + loc.art;
                        if (!locStats[locStr]) locStats[locStr] = 0;
                        locStats[locStr]++;
                    });
                }
                const isSurgFail = (r.cod || extractLegacyCod(r.codFull)) === 'Surgical Failure';
                if (!isSurgFail && r.mrDates && Array.isArray(r.mrDates)) {
                    r.mrDates.forEach(mr => { if (infTps.includes(mr.timepoint) && mr.date && mr.infarctSize && mr.infarctSize !== 'None') infStats[mr.timepoint]++; });
                }
            });
            const maxAre = Math.max(0, ...Object.values(locStats)); if (maxAre > globalMaxAreLoc) globalMaxAreLoc = maxAre;
            const maxInf = Math.max(0, ...Object.values(infStats)); if (maxInf > globalMaxInfLoc) globalMaxInfLoc = maxInf;
        });

        const fixedOptions = { minX: actualMinX, maxX: globalMaxX + 2, minSbp: globalMinSbp, maxSbp: globalMaxSbp, minWt: globalMinWt, maxWt: globalMaxWt, minAge: globalMinAge, maxAge: globalMaxAge, standardTicks: Array.from(unionStandardTicks), maxAreLoc: globalMaxAreLoc, maxInfLoc: globalMaxInfLoc, avgGap: avgGap };
        container.innerHTML = '';
        const colors = CH_UNIT_COLORS;

        const groupsData = comparisonUnits.map((unit, i) => {
            return {
                name: unit.type === 'cohort' ? `Cohort ${unit.val} (통합)` : `Cohort ${unit.val.replace('||', ' ')}`,
                color: colors[i % colors.length],
                rats: allRats.filter(r => unit.expanded.includes(`${r.cohort}||${r.group || 'G1'}`))
            };
        });
        renderUnifiedTimeline(groupsData, container);
        if (typeof ceUnitOverlay === 'function')
            ceUnitOverlay(container, groupsData.map((g, i) => ({ key: 'u' + i, label: g.name, color: g.color, rats: g.rats })), measByRat, '코호트 겹쳐 보기',
                          '코호트마다 처치 일정이 다르면 같은 POD라도 처치 단계가 다를 수 있습니다.');

        for(let i=0; i<comparisonUnits.length; i++) {
            const unit = comparisonUnits[i];
            const divId = `comp-res-${i}`;
            const colDiv = document.createElement('div');
            colDiv.className = 'comp-col';
            colDiv.id = divId;
            container.appendChild(colDiv);

            const title = unit.type === 'cohort' ? `Cohort ${unit.val} (전체 통합 비교)` : `Cohort ${unit.val.replace('||', ' ')}`;
            await runCohortAnalysis(unit.expanded, divId, `_comp_${i}`, fixedOptions, title);
            compAlignSoon();
        }
    } catch(e) { console.error("Comparison Error", e); container.innerHTML = `<p style="color:red">오류: ${e.message}</p>`; }
}

// ==========================================
// 조건 분석: 탭 UI 제어 및 분석 엔진
// ==========================================
window.switchTrendMode = function() {
    const mode = document.querySelector('input[name="trend-mode"]:checked').value;
    const btnA = document.getElementById('trend-tab-btn-a');
    const btnB = document.getElementById('trend-tab-btn-b');
    const warningMsg = document.getElementById('cross-mode-warning');

    if(mode === 'single') {
        btnB.style.display = 'none';
        if(warningMsg) warningMsg.style.display = 'none'; // 경고창 숨김
        btnA.innerText = '조건 세팅';
        switchTrendTab('a');
        btnA.style.cursor = 'default';
    } else {
        btnB.style.display = 'block';
        if(warningMsg) warningMsg.style.display = 'flex'; // 경고창 표시
        btnA.innerText = 'Group A 조건 세팅';
        switchTrendTab('a');
    }
};

window.switchTrendTab = function(grp) {
    const mode = document.querySelector('input[name="trend-mode"]:checked')?.value || 'single';
    const btnA = document.getElementById('trend-tab-btn-a');
    const btnB = document.getElementById('trend-tab-btn-b');

    if(grp === 'a') {
        document.getElementById('trend-panel-a').style.display = 'block';
        document.getElementById('trend-panel-b').style.display = 'none';

        btnA.style.cssText = `flex:1; padding:12px; font-size:1.05rem; font-weight:bold; border:1px solid var(--ink); background:var(--stock-blue-soft); color:var(--ink); border-radius:2px; ${mode === 'single' ? 'cursor:default;' : 'cursor:pointer;'}`;

        if(mode !== 'single') {
            btnB.style.cssText = "flex:1; padding:12px; font-size:1.05rem; font-weight:bold; border:1px dashed var(--rule); background:var(--paper); color:var(--ink-soft); border-radius:2px; cursor:pointer;";
        }
    } else {
        document.getElementById('trend-panel-a').style.display = 'none';
        document.getElementById('trend-panel-b').style.display = 'block';

        btnB.style.cssText = "flex:1; padding:12px; font-size:1.05rem; font-weight:bold; border:1px solid var(--ink); background:var(--stock-green-soft); color:var(--approve); border-radius:2px; cursor:pointer;";
        btnA.style.cssText = "flex:1; padding:12px; font-size:1.05rem; font-weight:bold; border:1px dashed var(--rule); background:var(--paper); color:var(--ink-soft); border-radius:2px; cursor:pointer;";
    }
};

window.toggleTrendInputs = function(grp) {
    ['inc', 'exc'].forEach(type => {
        const useWt = document.getElementById(`${type}-use-wt-${grp}`).checked;
        document.getElementById(`${type}-wt-tp-${grp}`).disabled = !useWt;
        document.getElementById(`${type}-wt-val-${grp}`).disabled = !useWt;
        document.getElementById(`${type}-wt-dir-${grp}`).disabled = !useWt;

        const usePod = document.getElementById(`${type}-use-pod-${grp}`).checked;
        document.getElementById(`${type}-pod-val-${grp}`).disabled = !usePod;
        document.getElementById(`${type}-pod-dir-${grp}`).disabled = !usePod;

        document.getElementById(`${type}-cod-area-${grp}`).style.display = document.getElementById(`${type}-use-cod-${grp}`).checked ? 'block' : 'none';
        document.getElementById(`${type}-are-area-${grp}`).style.display = document.getElementById(`${type}-use-are-${grp}`).checked ? 'flex' : 'none';
        document.getElementById(`${type}-inf-area-${grp}`).style.display = document.getElementById(`${type}-use-inf-${grp}`).checked ? 'flex' : 'none';
    });
};

async function loadTrendCodList() {
    const selectedGroups = getExpandedSelectedGroups('trend-cohort-list');

    // checkboxes -> selectedGroups로 변경
    if (selectedGroups.length === 0) return alert("코호트 그룹을 먼저 선택해주세요.");


    const areas = ['inc-a', 'exc-a', 'inc-b', 'exc-b'];
    areas.forEach(a => {
        const el = document.getElementById(`trend-cod-list-${a.split('-')[0]}-${a.split('-')[1]}`);
        if(el) el.innerHTML = '<div class="loader"></div>';
    });

    try {
        const targetCohorts = [...new Set(selectedGroups.map(v => v.split('||')[0]))];
        const promises = targetCohorts.map(c => db.collection("rats").where("cohort", "==", c).get());
        const snaps = await Promise.all(promises);
        const codSet = new Set();

        snaps.forEach(snap => {
            snap.forEach(doc => {
                const r = doc.data();
                const key = `${r.cohort}||${r.group || 'G1'}`;
                if(r.status === '사망' && selectedGroups.includes(key)) {
                    const c = r.cod || extractLegacyCod(r.codFull);
                    if(c && c !== "Unknown") codSet.add(c);
                }
            });
        });

        const createList = (set, targetContainer, isExc, grp) => {
            if(!targetContainer) return;
            if(set.size === 0) { targetContainer.innerHTML = '<span style="color:var(--ink-soft); font-size:0.85rem;">기록된 원인 없음</span>'; return; }
            targetContainer.innerHTML = '';
            const box = document.createElement('div');
            box.style.cssText = 'display:flex; flex-wrap:wrap; gap:8px;';

            Array.from(set).sort().forEach(val => {
                const label = document.createElement('label');
                label.className = 'chk-label';
                const chkClass = isExc ? `trend-cod-chk-exc-${grp}` : `trend-cod-chk-inc-${grp}`;
                label.innerHTML = `<input type="checkbox" class="${chkClass}" value="${val}"> ${val}`;
                box.appendChild(label);
            });
            targetContainer.appendChild(box);
        };

        createList(codSet, document.getElementById('trend-cod-list-inc-a'), false, 'a');
        createList(codSet, document.getElementById('trend-cod-list-exc-a'), true, 'a');
        createList(codSet, document.getElementById('trend-cod-list-inc-b'), false, 'b');
        createList(codSet, document.getElementById('trend-cod-list-exc-b'), true, 'b');

    } catch(e) { console.error(e); }
}

// 👇 [최종 기능] 그룹 통합 타임라인 (노란 점선 꿰매기 & 알파벳 마커 & Sham MR 표시) 👇
// ============================================================
//  배치 비교 (코호트 비교 → 배치 비교 탭, 2026-11-02)
//  배치 번호는 개체 번호에서 나온다(global.js getBatchNo, 코호트 14부터). 열마다 기존 코호트 비교와 같은 양식
//  (runCohortAnalysis — 기본 정보 · ARE · 뇌경색 · 사망 · 혈압 · 체중 · 섭취 · 노출)을 그 배치 개체로 돌리고,
//  위에 배치를 한 그래프에 겹쳐 보는 카드(cohort_exposure.js ceBatchOverlay)를 붙인다.
// ============================================================
const BAT_COLORS = ['#2E7D32', '#E65100', '#6A1B9A', '#00838F', '#AD1457', '#1565C0'];   // 계획서 달력의 배치 색
async function renderBatchSelectors() {
    const sel = document.getElementById('bat-cohort');
    if (!sel) return;
    const rats = await getRatsWithCache(true);
    const cohorts = [...new Set(rats.map(r => String(r.cohort)))].filter(c => Number(c) >= BATCH_FROM_COHORT).sort((a, b) => Number(b) - Number(a));
    sel.innerHTML = cohorts.length ? cohorts.map(c => `<option value="${chEsc(c)}">코호트 ${chEsc(c)}</option>`).join('') : '<option value="">배치가 있는 코호트 없음</option>';
    await renderBatchList();
}
async function renderBatchList() {
    const sel = document.getElementById('bat-cohort'), box = document.getElementById('bat-list');
    if (!sel || !box) return;
    const c = sel.value;
    if (!c) { box.innerHTML = ''; return; }
    const cfg = await getCohortConfig(c) || {};
    const size = Number((cfg.housing || {}).batchSize) || 12;
    const rats = (await getRatsWithCache()).filter(r => String(r.cohort) === c);
    const by = {};
    rats.forEach(r => { const b = getBatchNo(r, size); if (b) (by[b] = by[b] || []).push(r); });
    box.innerHTML = Object.keys(by).map(Number).sort((a, b) => a - b).map(b => {
        const alive = by[b].filter(r => r.status !== '사망').length;
        return `<label style="display:inline-flex; align-items:center; gap:6px; margin:4px 14px 4px 0; cursor:pointer;">
            <input type="checkbox" class="bat-cb" value="${b}" checked>
            <span style="display:inline-block; width:10px; height:10px; border-radius:2px; background:${BAT_COLORS[(b - 1) % BAT_COLORS.length]};"></span>
            <b>Batch ${b}</b> <span class="mono" style="color:var(--ink-soft); font-size:0.82rem;">${by[b].length}마리 · 생존 ${alive}</span></label>`;
    }).join('') || '<span style="color:var(--ink-soft);">배치를 정할 개체가 없습니다.</span>';
}

async function loadBatchComparison() {
    compScatterCharts = {}; compScatterDataCache = {}; compFilterState = {};
    syncChartsSbp = []; syncChartsWt = []; activeCrosshairValSbp = null; activeCrosshairValWt = null;
    const c = (document.getElementById('bat-cohort') || {}).value;
    const picked = Array.from(document.querySelectorAll('#bat-list .bat-cb:checked')).map(x => Number(x.value)).sort((a, b) => a - b);
    if (!c) return alert('코호트를 고르세요.');
    if (picked.length < 2) return alert('비교할 배치를 2개 이상 고르세요.');

    const container = document.getElementById('comp-res-area');
    container.innerHTML = '<div class="loader"></div> 배치 데이터 범위 계산 중...';
    try {
        const cfg = await getCohortConfig(c) || {};
        const size = Number((cfg.housing || {}).batchSize) || 12;
        const bOf = r => getBatchNo(r, size);
        const snap = await db.collection('rats').where('cohort', '==', c).get();
        const all = []; snap.forEach(d => { const r = d.data(); if (!r.archived) all.push(r); });
        const rats = all.filter(r => picked.includes(bOf(r)));
        const measByRat = await chFetchMeasByRatIds(rats.map(r => r.ratId));

        // 축 · 눈금 범위를 모든 열이 같이 쓴다 (그룹 비교와 같은 계산)
        let globalMaxSbp = 0, globalMaxWt = 0, globalMinSbp = 9999, globalMinWt = 9999, globalMaxAge = 0, globalMinAge = 999, globalMaxX = 0;
        const unionStandardTicks = new Set();
        rats.forEach(r => {
            const arrAge = r.arrivalAge ? Number(r.arrivalAge) : 6;
            if (arrAge < globalMinAge) globalMinAge = arrAge;
            let endAge = arrAge;
            if (r.status === '사망' && r.deathDate && r.arrivalDate) endAge = arrAge + ((new Date(r.deathDate) - new Date(r.arrivalDate)) / (1000 * 60 * 60 * 24 * 7));
            else if (r.arrivalDate) endAge = arrAge + (daysBetween(r.arrivalDate) / 7);
            if (endAge > globalMaxAge) globalMaxAge = endAge;
            (measByRat[r.ratId] || []).forEach(v => {
                let pod = null;
                if (v.timepoint === 'Arrival') pod = (r.arrivalDate && r.surgeryDate) ? Math.floor((new Date(r.arrivalDate) - new Date(r.surgeryDate)) / 86400000) : null;
                else if (globalPodMap.hasOwnProperty(v.timepoint)) pod = globalPodMap[v.timepoint];
                else if (r.surgeryDate && v.date) pod = Math.floor((new Date(v.date) - new Date(r.surgeryDate)) / 86400000);
                if (pod !== null && pod > globalMaxX) globalMaxX = pod;
                if (v.sbp) { const s = Number(v.sbp); if (s > globalMaxSbp) globalMaxSbp = s; if (s < globalMinSbp) globalMinSbp = s; }
                if (v.weight) { const w = Number(v.weight); if (w > globalMaxWt) globalMaxWt = w; if (w < globalMinWt) globalMinWt = w; }
                if (v.timepoint && globalPodMap.hasOwnProperty(v.timepoint)) unionStandardTicks.add(v.timepoint);
            });
        });
        let gapSum = 0, gapCnt = 0;
        rats.forEach(r => { if (r.arrivalDate && r.surgeryDate) { const g = Math.round((new Date(r.surgeryDate) - new Date(r.arrivalDate)) / 86400000); if (g > 0) { gapSum += g; gapCnt++; } } });
        const avgGap = gapCnt > 0 ? Math.round(gapSum / gapCnt) : 7;
        const fixedOptions = { minX: -avgGap - 2, maxX: globalMaxX + 2, minSbp: globalMinSbp, maxSbp: globalMaxSbp, minWt: globalMinWt, maxWt: globalMaxWt,
                               minAge: globalMinAge, maxAge: globalMaxAge, standardTicks: Array.from(unionStandardTicks), avgGap };
        let globalMaxAreLoc = 0, globalMaxInfLoc = 0; const infTps = ['D2', 'W1', 'W4', 'W8', 'W12'];
        picked.forEach(b => {
            const locStats = {}, infStats = {}; infTps.forEach(tp => infStats[tp] = 0);
            rats.filter(r => bOf(r) === b).forEach(r => {
                if (Array.isArray(r.areList)) r.areList.forEach(loc => { let k = loc.side; if (loc.side !== 'BA' && loc.art && loc.art !== '-') k += ' ' + loc.art; locStats[k] = (locStats[k] || 0) + 1; });
                const fail = (r.cod || extractLegacyCod(r.codFull)) === 'Surgical Failure';
                if (!fail && Array.isArray(r.mrDates)) r.mrDates.forEach(mr => { if (infTps.includes(mr.timepoint) && mr.date && mr.infarctSize && mr.infarctSize !== 'None') infStats[mr.timepoint]++; });
            });
            globalMaxAreLoc = Math.max(globalMaxAreLoc, ...Object.values(locStats), 0);
            globalMaxInfLoc = Math.max(globalMaxInfLoc, ...Object.values(infStats), 0);
        });
        fixedOptions.maxAreLoc = globalMaxAreLoc; fixedOptions.maxInfLoc = globalMaxInfLoc;

        container.innerHTML = '';
        const groupsData = picked.map(b => ({ name: `Batch ${b}`, color: BAT_COLORS[(b - 1) % BAT_COLORS.length], rats: rats.filter(r => bOf(r) === b) }));
        renderUnifiedTimeline(groupsData, container);
        ceBatchOverlay(container, c, rats, bOf, picked, BAT_COLORS, cfg);   // 기다리지 않는다 — 열이 먼저 보이게

        // 배치는 군과 무관 — 그 코호트의 모든 군 키를 주고 배치로 거른다
        const groupKeys = [...new Set(all.map(r => `${r.cohort}||${r.group || 'G1'}`))];
        for (let i = 0; i < picked.length; i++) {
            const b = picked[i];
            const colDiv = document.createElement('div'); colDiv.className = 'comp-col'; colDiv.id = `comp-res-bat-${i}`; container.appendChild(colDiv);
            const n = rats.filter(r => bOf(r) === b).length;
            await runCohortAnalysis(groupKeys, `comp-res-bat-${i}`, `_bat_${i}`, Object.assign({}, fixedOptions, { ratFilter: r => bOf(r) === b }),
                                    `Batch ${b} · 코호트 ${c} (${n}마리)`);
            compAlignSoon();
        }
    } catch (e) { console.error('Batch Compare Error', e); container.innerHTML = `<p style="color:red">오류: ${chEsc(e.message)}</p>`; }
}

// ============================================================
//  비교 화면 좌우 맞춤 — 같은 항목이 같은 높이에 오게 한다 (2026-11-02 사용자)
//  열마다 카드 길이가 다르거나(개체 수 · 표 길이) 한쪽에 없는 항목(사망 0이면 사망 분석 카드가 없음)이 있으면
//  아래 카드가 줄줄이 밀려 좌우를 나란히 볼 수 없었다. 카드에 data-sec 이름표를 붙여 두고,
//  ① 없는 항목은 같은 자리에 '데이터 없음' 칸을 넣고 ② 이름표마다 가장 긴 열의 높이로 맞춘다.
// ============================================================
const COMP_SEC_ORDER = ['info', 'are', 'inf', 'surv', 'bp', 'wt', 'ce-daily', 'ce-food', 'ce-met', 'ce-rats'];
const COMP_SEC_NAME = { info: '기본 정보 요약', are: 'ARE 발생률', inf: '시점별 뇌경색', surv: '사망 분석 · 생존율', bp: '혈압', wt: '체중',
                        'ce-daily': '물 · 사료 섭취 추이', 'ce-food': '사료 속 BAPN · NaCl', 'ce-met': '메트포민 누적 도달', 'ce-rats': '개체별 노출' };
function compAlign() {
    const area = document.getElementById('comp-res-area');
    if (!area) return;
    const cols = Array.from(area.querySelectorAll(':scope > .comp-col'));
    if (cols.length < 2) return;
    const present = new Set();
    cols.forEach(c => c.querySelectorAll('[data-sec]').forEach(el => present.add(el.dataset.sec)));
    const keys = COMP_SEC_ORDER.filter(k => present.has(k)).concat([...present].filter(k => !COMP_SEC_ORDER.includes(k)));
    cols.forEach(col => {
        keys.forEach((k, i) => {
            if (col.querySelector(`[data-sec="${k}"]`)) return;
            const ph = document.createElement('div');
            ph.className = 'card comp-ph'; ph.dataset.sec = k;
            ph.style.cssText = 'color:var(--ink-soft); font-size:0.85rem;';
            ph.innerHTML = `<h4 style="margin-top:0; color:var(--ink-soft); border-bottom:1px solid var(--rule); padding-bottom:6px;">${COMP_SEC_NAME[k] || k}</h4>이 비교 대상에는 해당 데이터가 없습니다.`;
            // 일반 카드는 열 바로 아래, 노출(ce-*) 카드는 열 안의 노출 상자(coExpo…) 안에 있다.
            // 같은 상자 안에서 순서상 다음 항목 앞에 넣고, 없으면 상자 끝(일반 카드는 노출 상자 앞)에 넣는다.
            const isCe = k.startsWith('ce-');
            const expo = col.querySelector(':scope > [id^="coExpo"]');
            const parent = isCe ? (expo || col) : col;
            const next = keys.slice(i + 1).filter(n => n.startsWith('ce-') === isCe)
                .map(n => parent.querySelector(`:scope > [data-sec="${n}"]`)).find(Boolean);
            if (next) parent.insertBefore(ph, next);
            else if (!isCe && expo) col.insertBefore(ph, expo);
            else parent.appendChild(ph);
        });
    });
    keys.forEach(k => {
        const els = cols.map(c => c.querySelector(`[data-sec="${k}"]`)).filter(Boolean);
        els.forEach(el => { el.style.minHeight = ''; });
        const h = Math.max(...els.map(el => el.offsetHeight));
        els.forEach(el => { el.style.minHeight = h + 'px'; el.style.boxSizing = 'border-box'; });
    });
    compSyncAxes();
}
// 비교 화면의 같은 그래프끼리 가로 · 세로 축을 똑같이 맞춘다 (2026-11-02 사용자: "가장 긴 축을 기준으로").
// 같은 그래프 = 캔버스 id에서 열 번호만 다른 것 (coChartWt_bat_0 · coChartWt_bat_1 …).
//  · 숫자 축: 모든 열의 최소 ~ 최대를 합친 범위
//  · 항목 축(막대 · 주별 선): 모든 열의 항목을 합쳐 같은 칸을 갖게 하고, 없는 칸은 비운다
//  · 도넛 · 원은 축이 없어 그대로
function compSyncAxes() {
    const area = document.getElementById('comp-res-area');
    if (!area || typeof Chart === 'undefined') return;
    const fam = {};
    area.querySelectorAll('.comp-col canvas[id]').forEach(cv => {
        const m = cv.id.match(/^(.*_(?:comp|grp|bat)_)\d+$/);
        const ch = Chart.getChart(cv);
        if (!m || !ch) return;
        (fam[m[1]] = fam[m[1]] || []).push(ch);
    });
    Object.values(fam).forEach(charts => {
        if (charts.length < 2) return;
        const type = charts[0].config.type;
        if (type === 'doughnut' || type === 'pie' || type === 'sankey') return;
        let changed = false;
        // 항목 축 — 칸 합치기
        const cat = charts.every(c => c.scales.x && c.scales.x.type === 'category' && Array.isArray(c.data.labels));
        if (cat) {
            const union = [];
            charts.forEach(c => c.data.labels.forEach(l => { if (!union.some(u => String(u) === String(l))) union.push(l); }));
            // 칸 이름에 숫자가 있으면 숫자 순(W1 · W2 …, 8주령 · 9주령 · 10주령 …) — 글자 순이면 10이 8보다 앞에 온다
            const num = l => { const m = String(l).match(/-?\d+(\.\d+)?/); return m ? Number(m[0]) : null; };
            const fixedOrder = union.some(l => /\n/.test(String(l)));   // 'W1\n(n=12)' 같은 칸은 원래 순서 그대로
            if (!fixedOrder && union.every(l => num(l) !== null)) union.sort((a, b) => num(a) - num(b));
            else if (!fixedOrder) union.sort((a, b) => String(a).localeCompare(String(b)));
            charts.forEach(c => {
                const old = c.data.labels.map(String);
                if (old.length === union.length && old.every((l, i) => l === String(union[i]))) return;
                c.data.datasets.forEach(ds => {
                    if (!Array.isArray(ds.data) || ds.data.some(v => v !== null && typeof v === 'object')) return;
                    const prev = ds.data.slice();
                    ds.data = union.map(l => { const i = old.indexOf(String(l)); return i >= 0 ? prev[i] : null; });
                });
                c.data.labels = union.slice();
                changed = true;
            });
        }
        // 숫자 축 — 가장 넓은 범위
        ['x', 'y'].forEach(k => {
            if (k === 'x' && cat) return;
            const sc = charts.map(c => c.scales[k]).filter(Boolean);
            if (sc.length !== charts.length || sc.some(s => s.type === 'category')) return;
            const lo = Math.min(...sc.map(s => s.min)), hi = Math.max(...sc.map(s => s.max));
            if (!isFinite(lo) || !isFinite(hi)) return;
            charts.forEach(c => {
                // c.options는 Chart.js가 풀어 놓은 사본(프록시)이라 거기에 쓰면 내부가 꼬인다 — 원래 설정(config.options)에 쓴다
                const raw = c.config.options; raw.scales = raw.scales || {};
                const o = raw.scales[k] = raw.scales[k] || {};
                if (o.min !== lo || o.max !== hi) { o.min = lo; o.max = hi; changed = true; }
            });
        });
        // update('none')는 축만 다시 그리고 점은 옛 축 기준 픽셀에 남겨 둔다(값이 몇 배로 보였다, 11/2 사용자 발견) — 일반 갱신으로
        if (changed) charts.forEach(c => c.update());
    });
}

let compAlignTimer = null;
window.addEventListener('resize', () => { clearTimeout(compAlignTimer); compAlignTimer = setTimeout(compAlign, 200); });
// 생존 곡선처럼 조금 늦게 그려지는 카드가 있어 한 번 맞춘 뒤 두 번 더 맞춘다
function compAlignSoon() { compAlign(); setTimeout(compAlign, 400); setTimeout(compAlign, 1500); }

function renderUnifiedTimeline(groupsData, container) {
    const existing = document.getElementById('unified-timeline-wrapper');
    if (existing) existing.remove();

    const wrapper = document.createElement('div');
    wrapper.id = 'unified-timeline-wrapper';
    wrapper.style.width = '100%';
    wrapper.style.boxSizing = 'border-box';
    wrapper.style.gridColumn = '1 / -1';
    wrapper.style.flex = '0 0 100%';
    wrapper.style.marginBottom = '25px';
    wrapper.style.background = 'var(--sheet)';
    wrapper.style.border = '1px solid var(--rule)';
    wrapper.style.borderRadius = '2px';
    wrapper.style.padding = '15px';

    const canvasId = 'unified-timeline-' + Date.now();

    wrapper.innerHTML = `
        <h4 style="margin:0 0 4px; color:var(--ink); border-bottom:1px solid var(--ink); padding-bottom:6px;">비교 대상 이벤트 타임라인</h4>
        <p style="margin:6px 0 10px; font-size:0.8rem; color:var(--ink-soft); line-height:1.5;">
            ● MR 촬영 · <b>H</b> Histology 샘플 · <b>C</b> Cast 샘플. 노란 점선은 대상마다 같은 이벤트가 처음 일어난 시점을 이은 선입니다.
        </p>
        <div style="position:relative; height:150px; width:100%;">
            <canvas id="${canvasId}"></canvas>
        </div>
    `;

    container.parentNode.insertBefore(wrapper, container);

    // 비교군 ARE 위치 지도 (타임라인 바로 아래, 군 색깔 그대로)
    const oldAreMap = document.getElementById('unified-are-map-wrapper');
    if (oldAreMap) oldAreMap.remove();
    const areMapHtml = window.AreMap ? AreMap.compareHtml(groupsData) : '';
    if (areMapHtml) {
        const areWrap = document.createElement('div');
        areWrap.id = 'unified-are-map-wrapper';
        areWrap.style.cssText = wrapper.style.cssText;
        areWrap.style.overflowX = 'auto';
        areWrap.innerHTML = areMapHtml;
        container.parentNode.insertBefore(areWrap, container);
    }

    const datasets = [];
    let minAge = 999;
    let maxAge = 0;
    const groupNames = groupsData.map(g => g.name);

    groupsData.forEach((g, groupIndex) => {
        const dataPoints = [];
        const laneY = groupNames.length - 1 - groupIndex;

        g.rats.forEach(r => {
            const arrAge = r.arrivalAge ? Number(r.arrivalAge) : 6;
            const arrDate = r.arrivalDate ? new Date(r.arrivalDate) : null;
            if(!arrDate) return;

            if(r.mrDates && r.mrDates.length > 0) {
                r.mrDates.forEach(mr => {
                    // 👇 [수정됨] mr.timepoint !== '-' 차단벽 제거! Sham 쥐 MR도 통과시킵니다.
                    if(mr.date && mr.timepoint !== 'Death') {
                        const age = arrAge + (new Date(mr.date) - arrDate) / (1000*60*60*24*7);
                        const evtLabel = mr.timepoint === '-' ? 'MR (시점 무관)' : 'MR ('+mr.timepoint+')';
                        // isShamMr: true 꼬리표를 달아서 노란 점선 긋기에서는 빠지도록 설정
                        dataPoints.push({ x: age, y: laneY, rId: r.ratId, event: evtLabel, type: 'MR', isShamMr: mr.timepoint === '-' });
                        if(age < minAge) minAge = age; if(age > maxAge) maxAge = age;
                    }
                });
            }

            if(r.sampleDate && r.sampleType && r.sampleType !== 'Fail') {
                const age = arrAge + (new Date(r.sampleDate) - arrDate) / (1000*60*60*24*7);
                dataPoints.push({ x: age, y: laneY, rId: r.ratId, event: 'Sample ('+r.sampleType+')', type: r.sampleType });
                if(age < minAge) minAge = age; if(age > maxAge) maxAge = age;
            }
        });

        datasets.push({
            label: g.name,
            data: dataPoints,
            backgroundColor: g.color + '90',
            borderColor: g.color,
            pointStyle: (ctx) => {
                const type = ctx.raw?.type;
                return type === 'MR' ? 'circle' : 'cross';
            },
            pointRadius: (ctx) => {
                const t = ctx.raw?.type;
                if (t === 'Cast' || t === 'Histology') return 0; // 샘플은 글자로 띄울 거라 도형 숨김
                return t === 'MR' ? 5 : 8; // MR 크기 5로 축소
            },
            pointHoverRadius: (ctx) => {
                const t = ctx.raw?.type;
                if (t === 'Cast' || t === 'Histology') return 0;
                return t === 'MR' ? 8 : 12;
            },
            hitRadius: 10,
            borderWidth: 1
        });
    });

    const finalMinX = Math.min(6, Math.floor(minAge));
    const finalMaxX = Math.max(30, Math.ceil(maxAge));

    // 👇 [플러그인 1] 알파벳 마커 그리기
    const textPlugin = {
        id: 'textPoints',
        afterDatasetsDraw: (chart) => {
            const ctx = chart.ctx;
            chart.data.datasets.forEach((meta, i) => {
                const ds = chart.getDatasetMeta(i);
                ds.data.forEach((point, index) => {
                    const raw = chart.data.datasets[i].data[index];
                    if (raw && (raw.type === 'Cast' || raw.type === 'Histology')) {
                        ctx.save();
                        ctx.fillStyle = chart.data.datasets[i].borderColor;
                        ctx.font = 'bold 15px Arial';
                        ctx.textAlign = 'center';
                        ctx.textBaseline = 'middle';
                        ctx.fillText(raw.type === 'Cast' ? 'C' : 'H', point.x, point.y);
                        ctx.restore();
                    }
                });
            });
        }
    };

    // 👇 [플러그인 2] 같은 시점 가장 앞선 점들 노란 점선 꿰매기 (Sham MR 제외)
    const connectLinePlugin = {
        id: 'connectTimepoints',
        beforeDatasetsDraw: (chart) => {
            const ctx = chart.ctx;
            const metaList = chart.data.datasets.map((ds, i) => chart.getDatasetMeta(i));

            const eventMap = {};
            chart.data.datasets.forEach((ds, i) => {
                ds.data.forEach((pt, j) => {
                    const raw = chart.data.datasets[i].data[j];
                    // 🌟 [수정됨] isShamMr(시점 무관)인 데이터는 노란 점선 연결에서 완벽하게 패스!
                    if (!raw || raw.type !== 'MR' || raw.isShamMr) return;

                    const ev = raw.event;
                    if (!ev || ev.includes('None')) return;
                    if (!eventMap[ev]) eventMap[ev] = [];

                    const chartPt = metaList[i].data[j];
                    if(chartPt) {
                        eventMap[ev].push({ x: chartPt.x, y: chartPt.y, rawX: raw.x, dsIndex: i });
                    }
                });
            });

            ctx.save();
            ctx.lineWidth = 1.5;
            ctx.strokeStyle = '#fbc02d'; // 눈에 띄는 노란색
            ctx.setLineDash([5, 5]);

            Object.keys(eventMap).forEach(ev => {
                const pts = eventMap[ev];
                const minPtsByGroup = {};

                pts.forEach(p => {
                    if (!minPtsByGroup[p.dsIndex] || p.rawX < minPtsByGroup[p.dsIndex].rawX) {
                        minPtsByGroup[p.dsIndex] = p;
                    }
                });

                const connectPts = Object.values(minPtsByGroup).sort((a, b) => a.y - b.y);

                if (connectPts.length > 1) {
                    ctx.beginPath();
                    ctx.moveTo(connectPts[0].x, connectPts[0].y);
                    for (let k = 1; k < connectPts.length; k++) {
                        ctx.lineTo(connectPts[k].x, connectPts[k].y);
                    }
                    ctx.stroke();
                }
            });
            ctx.restore();
        }
    };

    setTimeout(() => {
        new Chart(document.getElementById(canvasId), {
            type: 'scatter',
            data: { datasets: datasets },
            plugins: [textPlugin, connectLinePlugin],
            options: {
                maintainAspectRatio: false,
                scales: {
                    y: {
                        min: -0.5, max: groupsData.length - 0.5,
                        ticks: { stepSize: 1, callback: function(value) { return groupNames[groupNames.length - 1 - value] || ''; }, font: { weight: 'bold', size: 12 }, color: '#23282E' },
                        grid: { display: false, drawBorder: false }
                    },
                    x: {
                        title: { display: true, text: 'Age (Weeks / 주령)', color: '#333', font: { weight: 'bold', size: 14 } },
                        min: finalMinX, max: finalMaxX,
                        grid: { color: '#e0e0e0', tickLength: 10 },
                        ticks: { stepSize: 1, font: { size: 12 } }
                    }
                },
                plugins: {
                    tooltip: { callbacks: { label: (ctx) => ` [${ctx.raw.rId}] ${ctx.raw.event} : ${ctx.raw.x.toFixed(1)}주령` } },
                    legend: {
                        display: true,
                        position: 'top',
                        align: 'end',
                        labels: {
                            usePointStyle: true,
                            boxWidth: 8,
                            font: { size: 11, weight: 'bold' }
                        }
                    }
                }
            }
        });
    }, 50);
}

// 👇 [신규 추가] Sham 대조군 가상 기준일 자동 계산 및 저장 👇

// ====== Infarction 팝업 관련 신규 함수들 ======

// 1. 기존 MR 추가 함수 원상복구 (순수하게 날짜만 추가)
async function addMrDate(did) {
    const tp = document.getElementById('new-mr-tp').value;
    const dt = document.getElementById('new-mr-d').value;
    if(!dt) return alert("날짜를 선택하세요.");

    try {
        const docRef = db.collection("rats").doc(did);
        const doc = await docRef.get();
        const arr = doc.data().mrDates || [];
        arr.push({ timepoint: tp, date: dt }); // 기본 추가 시에는 사이즈/위치 없음

        arr.sort((a,b) => new Date(a.date) - new Date(b.date));

        await docRef.update({ mrDates: arr });
        clearRatsCache();
        loadDetailData();
    } catch(e) { console.error(e); alert("오류: " + e.message); }
}

// 2. [+ Infarct] 버튼 누르면 팝업 열기
function openInfarctModal(docId, mrIdx, currentSize, currentLoc) {
    document.getElementById('infarct-doc-id').value = docId;
    document.getElementById('infarct-mr-idx').value = mrIdx;
    document.getElementById('infarct-size-sel').value = currentSize || 'None';
    document.getElementById('infarct-loc-sel').value = currentLoc || '-';

    document.getElementById('infarct-modal').style.display = 'flex';
}

// 3. 팝업에서 [저장] 누르면 해당 MR에 내용 덮어쓰기
async function saveInfarctData() {
    const docId = document.getElementById('infarct-doc-id').value;
    const mrIdx = Number(document.getElementById('infarct-mr-idx').value);
    const size = document.getElementById('infarct-size-sel').value;
    const loc = document.getElementById('infarct-loc-sel').value;

    try {
        const docRef = db.collection("rats").doc(docId);
        const doc = await docRef.get();
        const arr = doc.data().mrDates || [];

        // 선택한 인덱스의 MR 데이터에 Infarction 정보 업데이트
        if(arr[mrIdx]) {
            arr[mrIdx].infarctSize = size;
            arr[mrIdx].infarctLoc = loc;
        }

        await docRef.update({ mrDates: arr });

        document.getElementById('infarct-modal').style.display = 'none';
        clearRatsCache();
        loadDetailData(); // 화면 새로고침 (타임라인 즉시 업데이트)
    } catch(e) {
        console.error(e);
        alert("저장 중 오류가 발생했습니다: " + e.message);
    }
}

// ====== 개체 상세보기 팝업창(모달) 생성 함수 ======
function openRatModal(ratId) {
    // 1. 모달 배경(Overlay)과 창이 없으면 동적으로 생성
    let modal = document.getElementById('rat-detail-modal-overlay');
    if (!modal) {
        modal = document.createElement('div');
        modal.id = 'rat-detail-modal-overlay';
        modal.style.cssText = 'position:fixed; top:0; left:0; width:100%; height:100%; background:rgba(0,0,0,0.6); z-index:99999; display:flex; justify-content:center; align-items:center;';

        modal.innerHTML = `
            <div style="background:var(--paper); width:95%; max-width:1100px; height:90%; border-radius:2px; border:1px solid var(--ink); display:flex; flex-direction:column; overflow:hidden;">
                <div style="background:var(--ink); color:white; padding:15px 20px; display:flex; justify-content:space-between; align-items:center;">
                    <h3 style="margin:0; font-size:1.2rem;">🐁 개체 상세보기 - <span id="rdm-title"></span></h3>
                    <button onclick="document.getElementById('rat-detail-modal-overlay').style.display='none'" style="background:none; border:none; color:white; font-size:1.8rem; cursor:pointer; line-height:1;">&times;</button>
                </div>
                <div id="rdm-content" style="flex:1; padding:20px; overflow-y:auto; position:relative; background:#f4f6f8;">
                    <div style="text-align:center; padding:50px; color:var(--ink-soft);">
                        <div class="loader" style="margin:0 auto 15px;"></div> 데이터를 불러오는 중...
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(modal);
    }

    // 2. 모달 열기 및 제목 설정
    document.getElementById('rdm-title').innerText = ratId;
    modal.style.display = 'flex';
    document.getElementById('rdm-content').innerHTML = '<div style="text-align:center; padding:50px; color:var(--ink-soft);"><div class="loader" style="margin:0 auto 15px;"></div> 데이터를 불러오는 중...</div>';

    // 3. 실제 데이터 로드 및 렌더링 호출
    loadDetailData(ratId);
}

// ==========================================
// 랫드 개체 상세보기 전용: 자유 메모장 저장
// ==========================================


// ==========================================
// 📈 생존율(Survival Rate) 차트 동적 업데이트 함수
// ==========================================
window.updateSurvivalChart = function(suffix, chartId) {
    const cache = window.survDataCache[suffix];
    if(!cache) return;
    // 비교 화면이면 다른 열의 같은 체크박스도 맞춰 같이 다시 그린다 — 열마다 제외 기준이 다르면 비교가 안 된다 (2026-11-02)
    const mm = String(suffix).match(/^(.*_(?:comp|grp|bat)_)\d+$/);
    if (mm && !window.__survMirror) {
        window.__survMirror = true;
        try {
            const sf = document.getElementById(`chk-exc-surgfail${suffix}`), sa = document.getElementById(`chk-exc-sac${suffix}`);
            Object.keys(window.survDataCache || {}).filter(k => k !== suffix && k.startsWith(mm[1]) && /^\d+$/.test(k.slice(mm[1].length))).forEach(k => {
                const a = document.getElementById(`chk-exc-surgfail${k}`), b2 = document.getElementById(`chk-exc-sac${k}`);
                if (!a || !b2) return;   // 다시 분석할 때 아직 안 그려진 열(이전 실행의 캐시만 남음) — 그 열은 자기 차례에 그린다
                if (a && sf) a.checked = sf.checked; if (b2 && sa) b2.checked = sa.checked;
                window.updateSurvivalChart(k, chartId.replace(suffix, k));
            });
        } finally { window.__survMirror = false; }
    }

    const sfBox = document.getElementById(`chk-exc-surgfail${suffix}`), saBox = document.getElementById(`chk-exc-sac${suffix}`);
    if (!sfBox || !saBox) return;
    const excSurgFail = sfBox.checked;
    const excSac = saBox.checked;

    // 필터링 적용 (해당 원인이면 전체 집단(N)에서 아예 배제)
    const validRats = cache.allRats.filter(r => {
        const cod = r.cod || extractLegacyCod(r.codFull) || '';
        if(excSurgFail && cod === 'Surgical Failure') return false;
        if(excSac && cod === 'Sacrifice') return false;
        return true;
    });

    let minAge = 999, maxAge = 0;
    const deathByAge = {};
    let totalPod = 0, validPodCnt = 0;

    validRats.forEach(r => {
        const arrAge = r.arrivalAge ? Number(r.arrivalAge) : 6;
        let endAge = arrAge;

        if (r.status === '사망' && r.deathDate) {
            if(r.arrivalDate) endAge = arrAge + ((new Date(r.deathDate) - new Date(r.arrivalDate)) / (1000 * 60 * 60 * 24 * 7));
            const w = Math.floor(endAge);
            deathByAge[w] = (deathByAge[w] || 0) + 1;

            if (r.surgeryDate) {
                const pod = Math.floor((new Date(r.deathDate) - new Date(r.surgeryDate)) / 86400000);
                totalPod += pod;
                validPodCnt++;
            }
        } else if (r.arrivalDate) {
            endAge = arrAge + (daysBetween(r.arrivalDate) / 7);
        }

        if(endAge < minAge) minAge = Math.floor(endAge);
        if(endAge > maxAge) maxAge = Math.ceil(endAge);
    });

    if(minAge === 999) minAge = 6;
    const targetMinAge = (cache.fixedOpt && cache.fixedOpt.minAge !== undefined) ? Math.floor(cache.fixedOpt.minAge) : minAge;
    const targetMaxAge = (cache.fixedOpt && cache.fixedOpt.maxAge !== undefined) ? Math.ceil(cache.fixedOpt.maxAge) : Math.ceil(maxAge);

    // 첫 칸은 100%에서 시작한다 — 예전엔 첫 주령의 사망을 빼고 시작해서 곡선이 84% 같은 데서 출발했다 (2026-12-02)
    const survLabels = [`${targetMinAge - 1}주령`], survData = [100];
    let currentAlive = validRats.length; // 필터링된 총 마리수(N)

    for (let w = targetMinAge; w <= targetMaxAge; w++) {
        survLabels.push(`${w}주령`);
        if (deathByAge[w]) currentAlive -= deathByAge[w];
        survData.push(validRats.length > 0 ? (currentAlive / validRats.length) * 100 : 0);
    }

    // 평균 생존 텍스트 갱신 (전체 N수 포함)
    const avgTxtEl = document.getElementById(`surv-avg-txt${suffix}`);
    if(avgTxtEl) {
        avgTxtEl.innerText = `사망 ${validPodCnt}마리 평균 POD ${validPodCnt > 0 ? (totalPod / validPodCnt).toFixed(1) : '-'} · 분석 N=${validRats.length}`;
    }

    // 차트 업데이트 로직
    let chartInstance = Chart.getChart(chartId);

    if (chartInstance) {
        chartInstance.data.labels = survLabels;
        chartInstance.data.datasets[0].data = survData;
        chartInstance.update();
        // 비교 화면이면 축을 다시 맞춘다 (chMakeChart를 거치지 않는 제자리 갱신)
        const cvS = document.getElementById(chartId);
        if (cvS && cvS.closest('.comp-col') && typeof compAlign === 'function') { clearTimeout(window.__compSyncTimer); window.__compSyncTimer = setTimeout(compAlign, 100); }
    } else {
        chMakeChart(chartId, {
            type: 'line',
            data: {
                labels: survLabels,
                datasets: [{ label: 'Survival Rate (%)', data: survData, borderColor: '#333', backgroundColor: 'rgba(0,0,0,0.1)', fill: true, stepped: true }]
            },
            options: { maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { min: 0, max: 100, title: { display: true, text: '생존율 (%)', font: { size: 11 } } } } }
        });
    }
};
