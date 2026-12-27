// ============================================================
//  미처리 — 받은편지함. "지금 틀어진 것"만 모아서, 처리하면 사라진다.
//  규칙을 코드로 막는 대신(사람은 안내문을 안 읽는다) 빠진 것을 매일 보이게 한다.
//  10/7 백필 때 손으로 하던 점검(사망일 급여 기록·마지막 생존일·재실 열림·사인)을 상시로 돌린다.
//  데이터는 대시보드와 같은 한 번 읽기(dbLoad). 사망 뒤 급여 기록 점검은 그 범위(35일) 안에서만 본다.
// ============================================================

async function renderInboxView(main) {
    main.innerHTML = `<div class="card">불러오는 중...</div>`;
    try {
        await dbLoad();
        ibRender(main);
    } catch (e) {
        console.error(e);
        main.innerHTML = `<div class="card" style="color:var(--stamp)">불러오기 실패: ${dbEsc(e.message)}</div>`;
    }
}

function ibOnClick(e) {
    const el = e.target.closest('[data-ib-action]');
    if (!el) return;
    switch (el.dataset.ibAction) {
        case 'cage':   wfOpenCage(el.dataset.cohort, el.dataset.cage); break;
        case 'detail': wfOpenDetail(el.dataset.rat); break;
        case 'go':     go(el.dataset.view); break;
        case 'refresh': renderInboxView(document.getElementById('view_' + activeTabId)); break;
        case 'closehousing': ibCloseHousing(el.dataset.rat); break;
    }
}

// 사망 개체의 재실이 열려 있으면 닫는다 — 섭취량 마리·일에 죽은 개체가 계속 잡히는 걸 막는다
async function ibCloseHousing(ratId) {
    if (!confirm(`${ratId}의 케이지 재실을 '사망'으로 닫을까요?\n(케이지가 비면 그 케이지의 군 배정도 풀립니다)`)) return;
    const n = await closeOpenHousing(ratId, '사망');
    if (n < 0) return alert('실패했습니다. 콘솔을 확인하세요.');
    alert(n ? '닫았습니다.' : '열린 재실이 없었습니다.');
    renderInboxView(document.getElementById('view_' + activeTabId));
}

// ---------- 점검 ----------
// item: { group, level: 'red'|'orange'|'gray', head, body, note?, actions:[{label, action, ...data}] }
// 같은 group · level · body 인 것은 화면에서 한 줄로 묶인다 → 개체마다 다른 값(날짜·일수)은 body 가 아니라 note 에 넣는다
function ibItems() {
    const { today, rats, alive, cages, housing, feeds, doseFeeds, meas, configs, active } = dbData;
    const out = [];
    const cageOf = {};  cages.forEach(c => { cageOf[String(c.id)] = c; });
    const openHousing = {}; housing.forEach(h => { openHousing[h.ratId] = String(h.cageId); });
    const cohortRats = rats.filter(r => active.includes(String(r.cohort)));
    const detailBtn = r => ({ label: '개체 상세', action: 'detail', rat: r.ratId });
    const cageBtn = (cohort, cageId) => ({ label: `${(cageOf[String(cageId)] || {}).number ?? cageId}번 입력`, action: 'cage', cohort, cage: cageId });

    // ── 1. 사망 처리 미완 ───────────────────────────────
    const histCutoff = dbShift(today, -DOSE_HISTORY_DAYS);
    cohortRats.filter(r => r.status === '사망' || r.deathDate).forEach(r => {
        const dd = dbDateOf(r.deathDate);
        const sac = !!r.sampleDate;
        const probs = [];
        if (openHousing[r.ratId]) probs.push({ level: 'red', text: '케이지 재실이 아직 열려 있음 — 섭취량 마리·일에 계속 잡힙니다',
            actions: [{ label: '재실 닫기', action: 'closehousing', rat: r.ratId }] });
        if (!dd) probs.push({ level: 'red', text: '사망일이 비어 있음', actions: [detailBtn(r)] });
        else if (!sac && dd >= histCutoff) {
            // 사망일에 그 개체가 든 케이지의 급여 기록이 있어야 마지막 구간(잔량)이 남는다
            const row = doseFeeds.find(f => f.dateStr === dd && (f.ratIds || []).includes(r.ratId));
            if (!row) probs.push({ level: 'orange', note: dd.slice(5), text: '사망일 급여 기록에 없음 — 마지막 잔량이 안 남았습니다. 그날 케이지 입력을 소급해 넣으세요',
                actions: openHousing[r.ratId] ? [] : [{ label: '케이지별 입력', action: 'go', view: 'cageinput' }] });
        }
        if (dd && !r.lastAliveDate && !sac) probs.push({ level: 'gray', text: '마지막 생존 확인일 없음 — 사인 창에서 사망일을 다시 저장하면 채워집니다', actions: [detailBtn(r)] });
        if (!(r.cod || r.codFull)) probs.push({ level: 'orange', text: '사인(COD) 없음', actions: [detailBtn(r)] });
        else if (!r.are) probs.push({ level: 'gray', text: 'ARE 미판정 (cast 뒤)', actions: [detailBtn(r)] });
        probs.forEach(p => out.push({ group: '사망 처리', level: p.level, head: r.ratId, body: p.text, note: p.note, actions: p.actions }));
    });

    // ── 2. 재실 ────────────────────────────────────────
    alive.filter(r => !openHousing[r.ratId]).forEach(r => out.push({ group: '재실', level: 'orange',
        head: r.ratId, body: '케이지 배정이 없음 — 급여 기록과 투약에서 빠져 있습니다',
        actions: [{ label: '케이지 현황', action: 'go', view: 'cages' }] }));

    // (라운드 누락 점검은 두지 않는다 — 1번부터 순서대로 돌아 케이지를 빠뜨릴 일이 없다, 사용자 2026-10-19)

    // ── 3. 투약 ────────────────────────────────────────
    cages.forEach(cage => {
        const occ = dbOccupants(cage.id);
        if (!occ.length) return;
        const cohort = String(occ[0].cohort);
        const cfg = configs[cohort];
        if (!active.includes(cohort) || !cfg || !cfg.dosing) return;
        const gkey = cageGroupKey(occ, cage);
        const rule = cfg.dosing.find(x => x.medium === 'water' && (x.groups || []).includes(gkey) && Number(x.value) > 0);
        if (!rule) return;
        let start = null;
        occ.forEach(r => { const b = doseAnchorDate(rule, r); if (b) { const d = dbShift(b, Number(rule.startOffset) || 0); if (!start || d < start) start = d; } });
        if (!start || start > today) return;
        const rows = doseFeeds.filter(f => String(f.cageId) === String(cage.id)).sort((a, b) => b.dateStr.localeCompare(a.dateStr));
        const fill = rows.find(r => !((r.noWater !== undefined && r.noWater !== null) ? r.noWater : r.noRefill));
        if (fill && fill.dateStr >= start && !(Number(fill.doseMg) > 0))
            out.push({ group: '투약', level: 'red', head: `${cage.number}번`,
                body: `${dbEsc(rule.substance)} 투약 중인데 마지막 채움에 약이 0 — 투약이 끊겨 있습니다 (계산 대기로 막혔거나 조제를 건너뜀)`, note: fill.dateStr.slice(5),
                actions: [cageBtn(cohort, cage.id)] });
        if (fill && dbDiffDays(fill.dateStr, today) > 4)
            out.push({ group: '투약', level: 'orange', head: `${cage.number}번`,
                body: '물을 4일 넘게 안 갈았음 — 농도가 그대로 남아 있고 잔량이 바닥났을 수 있습니다', note: `${dbDiffDays(fill.dateStr, today)}일`,
                actions: [cageBtn(cohort, cage.id)] });
    });

    // ── 4. 기록 누락 ────────────────────────────────────
    const lastW = {};
    meas.forEach(m => { if (!(Number(m.weight) > 0)) return; const d = String(m.date).slice(0, 10); if (!lastW[m.ratId] || d > lastW[m.ratId]) lastW[m.ratId] = d; });
    alive.forEach(r => {
        const d = lastW[r.ratId];
        const gap = d ? dbDiffDays(d, today) : null;
        if (gap === null || gap > DB_WATCH_DAYS)
            out.push({ group: '기록 누락', level: 'orange', head: r.ratId,
                body: d ? `체중이 ${DB_WATCH_DAYS}일 넘게 없음 — kg당 계산이 옛 체중으로 돕니다` : '체중 기록이 최근 2주 안에 없음', note: d ? `${gap}일` : '',
                actions: openHousing[r.ratId] ? [cageBtn(String(r.cohort), openHousing[r.ratId])] : [detailBtn(r)] });
    });
    // 기준일 누락 · 빈 통 무게 · 로스 상수 (대시보드와 같은 판정)
    // 고치는 곳이 경보마다 다르다 — 빈 통 무게를 눌렀는데 사건 기록이 열리면 안 된다
    const fixAt = h => /빈 통/.test(h) ? { label: '케이지 현황', view: 'cages' } : /로스 상수/.test(h) ? { label: '코호트 설정', view: 'cohortcfg' }
        : /급여 기록|체중 기록/.test(h) ? { label: '케이지별 입력', view: 'cageinput' } : { label: '사건 기록', view: 'events' };
    dbAlerts().forEach(a => out.push({ group: '설정 · 기준일', level: a.level === 'red' ? 'red' : 'orange', head: '설정',
        body: `<b>${a.head}</b> — ${a.body}`, actions: [Object.assign({ action: 'go' }, fixAt(a.head))] }));

    // ── 5. 관찰 (오늘 섭취 이상) ───────────────────────
    dbIntakeIssues().filter(x => x.kind === 'bad').forEach(x => {
        const cage = cages.find(c => String(c.number) === String(x.n));
        const occ = cage ? dbOccupants(cage.id) : [];
        const headTxt = [x.title, x.val].filter(Boolean).join(' ');
        const detail = [headTxt || x.msg || '섭취 이상', x.rate].filter(Boolean).join(' · ');
        out.push({ group: '관찰', level: 'orange', head: `${x.n}번`,
            body: `${dbEsc(detail)}${x.span ? ` <span style="opacity:0.75;">(${dbEsc(x.span)})</span>` : ''}`,
            actions: cage && occ.length ? [cageBtn(String(occ[0].cohort), cage.id)] : [] });
    });

    const rank = { red: 0, orange: 1, gray: 2 };
    out.sort((a, b) => rank[a.level] - rank[b.level] || String(a.head).localeCompare(String(b.head)));
    return out;
}

// ---------- 화면 ----------
const IB_GROUPS = ['사망 처리', '재실', '투약', '기록 누락', '설정 · 기준일', '관찰'];
const IB_MARK = { red: 'var(--stamp)', orange: 'var(--stock-canary)', gray: '#B9B4A5' };

// 같은 일은 한 줄로 — 문장은 한 번만 쓰고 개체는 단추로 늘어놓는다
function ibRows(items) {
    const m = new Map();
    items.forEach(i => {
        const k = `${i.level}|${i.body}`;
        if (!m.has(k)) m.set(k, { level: i.level, body: i.body, list: [] });
        m.get(k).list.push(i);
    });
    return [...m.values()];
}
function ibBtn(a, html) {
    const data = Object.entries(a).filter(([k]) => k !== 'label' && k !== 'action')
        .map(([k, v]) => `data-${k}="${dbEsc(v)}"`).join(' ');
    return `<button type="button" class="ib-btn db-tap" data-ib-action="${a.action}" ${data} title="${dbEsc(a.label)}">${html}</button>`;
}
function ibRow(row) {
    const shared = {};   // 화면 이동(go)은 개체마다 같으므로 줄 끝에 하나만
    const heads = row.list.map(i => {
        const own = (i.actions || []).filter(a => a.action !== 'go');
        (i.actions || []).filter(a => a.action === 'go').forEach(a => { shared[a.view] = a; });
        if (i.head === '설정') return '';
        const name = `<span class="mono">${dbEsc(i.head)}</span>${i.note ? ` <span class="ib-note">${dbEsc(i.note)}</span>` : ''}`;
        if (!own.length) return `<span class="ib-head">${name}</span>`;
        // 저장이 일어나는 단추(재실 닫기)는 무엇을 하는지 글자로 보여준다
        return own.map(a => ibBtn(a, name + (a.action === 'closehousing' ? ` ${dbEsc(a.label)}` : ''))).join('');
    }).join('');
    const tail = Object.values(shared).map(a => ibBtn(a, dbEsc(a.label) + ' 열기')).join('');
    return `
    <div class="pg-row">
        <span class="pg-mark" style="background:${IB_MARK[row.level]};"></span>
        <div class="pg-row-main">${row.body}${row.list.length > 1 ? ` <b class="mono">${row.list.length}</b>` : ''}
            ${heads || tail ? `<div class="ib-btns">${heads}${tail}</div>` : ''}</div>
    </div>`;
}

function ibRender(main) {
    if (!main.ibBound) { main.addEventListener('click', ibOnClick); main.ibBound = true; }
    const items = ibItems();
    const n = { red: 0, orange: 0, gray: 0 };
    items.forEach(i => n[i.level]++);
    const legend = (level, label, desc) => !n[level] ? '' :
        `<span title="${desc}"><span class="pg-mark" style="display:inline-block; background:${IB_MARK[level]}; margin-right:5px;"></span>${label} <b class="mono" style="color:var(--ink);">${n[level]}</b></span>`;

    main.innerHTML = `
    <div class="card">
        <div class="pg-head"><h3>미처리 <span class="mono" style="font-weight:600; font-size:0.9rem; color:var(--ink-soft);">${items.length || ''}</span></h3>
            <span class="pg-note" style="display:inline-flex; align-items:baseline; gap:14px; flex-wrap:wrap;">
                ${legend('red', '지금 막힘', '데이터가 틀어지는 중인 것')}
                ${legend('orange', '빠진 기록', '넣어야 할 기록')}
                ${legend('gray', '나중에', '때가 되면 할 것')}
                <button type="button" class="pg-linkbtn" data-ib-action="refresh">새로고침</button>
            </span></div>
        ${!items.length ? `
        <div style="color:var(--approve); font-weight:700;">미처리가 없습니다</div>
        <div class="pg-note" style="margin-top:4px;">진행 중 코호트의 사망 처리 · 재실 · 투약 · 체중 · 기준일 · 오늘 섭취를 점검했습니다.</div>`
        : IB_GROUPS.filter(g => items.some(i => i.group === g)).map(g => `
        <section class="ib-sec">
            <h4>${dbEsc(g)}</h4>
            ${ibRows(items.filter(i => i.group === g)).map(ibRow).join('')}
        </section>`).join('')}
    </div>`;
}
