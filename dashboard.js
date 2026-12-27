// ============================================================
//  대시보드 — 사이트를 열면 처음 보이는 화면
//  "지금 뭘 해야 하나"와 "조용히 망가지고 있는 게 없나"에 답한다.
//
//  일정 데이터는 앱에 없다. 그래서 여기 뜨는 것은 전부
//  이미 있는 기록에서 계산해낸 것이다 —
//  수술일 + 코호트 설정의 시점/투약 규칙, 그리고 최근 급여·체중 기록.
// ============================================================

let dbData = null;      // 한 번 읽어 화면 전체가 나눠 쓴다

const DB_WATCH_DROP_PCT = 5;    // 최근 체중이 이만큼 넘게 빠지면 살펴볼 개체
const DB_WATCH_DAYS     = 3;    // 체중을 이 일수 넘게 안 쟀으면 알림
const DB_INTAKE_DROP_PCT = 25;  // 섭취가 이만큼 줄면 알린다 (동물 상태 신호라 민감하게)
const DB_INTAKE_RISE_PCT = 40;  // 늘어난 쪽은 고염식처럼 예정된 변화가 많아 느슨하게
const DB_MIN_WATER_PC = 5;      // 마리당 mL/day. 이 아래면 비율과 무관하게 짚는다
const DB_MIN_FOOD_PC  = 2;      // 마리당 g/day
const DB_STAGE_ECHO_DAYS = 3;   // 처치 시작 며칠까지는 '예상된 변화'로 안내

// 개체번호·물질명 같은 기록값이 HTML 속 따옴표·꺾쇠로 화면을 깨뜨리지 않게 한다
const dbEsc = s => String(s).replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 클릭은 한 곳에서 받는다. 버튼에 기록값을 인라인 onclick 으로 박으면
// 따옴표 든 개체번호 하나에 그 줄이 조용히 죽는다.
function dbOnClick(e) {
    const el = e.target.closest('[data-db-action]');
    if (!el) return;
    switch (el.dataset.dbAction) {
        case 'detail': go('detail', el.dataset.rat); break;
        case 'toggle': dbToggleRow(el.dataset.idx); break;
        case 'ask':    dbAiAsk(el.dataset.q); break;
        case 'go':     go(el.dataset.view); break;
        case 'refresh': renderDashboardView(document.getElementById('view_' + activeTabId)); break;
    }
}

async function renderDashboardView(main) {
    main.innerHTML = `<div class="card">불러오는 중...</div>`;
    try {
        await dbLoad();
        dbRender(main);
    } catch (e) {
        console.error(e);
        main.innerHTML = `<div class="card" style="color:var(--red)">불러오기 실패: ${e.message}</div>`;
    }
}

// ---------- 데이터 ----------
async function dbLoad() {
    const today = getTodayStr();
    const cutoff = dbShift(today, -14);

    const [rats, cageSnap, houseSnap, feedSnap, measSnap, cfgSnap] = await Promise.all([
        // 다른 기기에서 군 배정(ID 변경)을 하면 5분 캐시의 옛 ID로는 재실 개체를 못 찾아 케이지가 빈 것으로 보이고
        // 오늘 만들 원액에서 빠진다 — 대시보드는 항상 새로 읽는다 (2026-10-26 점검)
        getRatsWithCache(true),
        db.collection('cages').get(),
        db.collection('ratHousing').where('to', '==', null).get(),
        // 급여 기록은 투약 계산용으로 길게 한 번 받고(global.js DOSE_HISTORY_DAYS), 나머지 기능에는
        // 예전처럼 14일치만 넘긴다 — '진행 중 코호트'나 군별 최근 평균이 바뀌지 않게
        db.collection('cageFeeding').where('dateStr', '>=', dbShift(today, -DOSE_HISTORY_DAYS)).get(),
        db.collection('measurements').where('date', '>=', cutoff).get(),
        db.collection('cohortConfigs').get()
    ]);

    // 실험실 예약은 병원 내부망 서버가 Firestore 로 올려준다. 그 서버가 꺼져 있어도
    // 대시보드 전체가 죽으면 안 되므로 여기만 따로 감싼다. null = 오늘 문서가 없음.
    let labSched = null;
    try {
        const doc = await db.collection('labSchedule').doc(today).get();
        if (doc.exists) labSched = doc.data();
    } catch (e) { console.warn('실험실 예약 읽기 실패', e); }

    const cages = [];   cageSnap.forEach(d => cages.push(Object.assign({ id: d.id }, d.data())));
    const housing = []; houseSnap.forEach(d => housing.push(d.data()));
    const allFeeds = [];    feedSnap.forEach(d => allFeeds.push(d.data()));
    const meas = [];    measSnap.forEach(d => meas.push(d.data()));
    const configs = {}; cfgSnap.forEach(d => { configs[d.id] = d.data(); });
    // 케이지 번호는 코호트가 바뀌거나 같은 코호트 후속 배치(B7–B9)에서 다시 쓰인다.
    // 번호로만 묶으면 옛 배치의 마지막 채움·부족분 장부가 새 배치로 흘러든다 (2026-10-26 · 2026-12-27).
    // 지금 개체가 있는 케이지는 그 개체의 코호트(C14+는 배치까지)와 맞는 기록만 남긴다. 빈 케이지 기록은 그대로.
    const ratById = Object.fromEntries(rats.map(r => [r.ratId, r]));
    const cageCohort = {}, cageBatches = {};
    housing.forEach(h => {
        if (h.cageId == null || h.cohort == null) return;
        const cid = String(h.cageId), c = String(h.cohort);
        cageCohort[cid] = c;
        if (Number(c) >= 14 && typeof getBatchNo === 'function') {
            const bSize = Number((configs[c] && configs[c].housing && configs[c].housing.batchSize) || 12);
            const b = getBatchNo(ratById[h.ratId], bSize);
            if (b) (cageBatches[cid] = cageBatches[cid] || new Set()).add(b);
        }
    });
    const doseFeeds = allFeeds.filter(f => {
        const cid = String(f.cageId), c = cageCohort[cid];
        if (c && String(f.cohort) !== c) return false;
        const bs = cageBatches[cid];
        if (bs && bs.size && Array.isArray(f.ratIds) && f.ratIds.length) {
            const bSize = Number((configs[c] && configs[c].housing && configs[c].housing.batchSize) || 12);
            const rowBs = f.ratIds.map(id => getBatchNo(ratById[id], bSize)).filter(Boolean);
            if (rowBs.length && !rowBs.some(b => bs.has(b))) return false;
        }
        return true;
    });
    const feeds = doseFeeds.filter(f => String(f.dateStr) >= cutoff);

    // '진행 중' = 설정이 있고, 최근 2주 안에 급여 기록이 있는 코호트.
    // 끝난 코호트에 생존으로 남아 있는 개체까지 세면 경고가 옛 개체로 뒤덮인다.
    const recentCohorts = new Set(allFeeds.filter(f => String(f.dateStr) >= cutoff).map(f => String(f.cohort)));
    const notDead = rats.filter(r => r.status !== '사망');
    const active = [...new Set(notDead.map(r => String(r.cohort)))]
        .filter(c => configs[c] && recentCohorts.has(c))
        .sort((a, b) => Number(b) - Number(a));

    // 화면 전체가 쓰는 alive 는 진행 중 코호트로 한정한다
    const alive = notDead.filter(r => active.includes(String(r.cohort)));

    dbData = { today, rats, alive, cages, housing, feeds, doseFeeds, meas, configs, active, labSched };
}

function dbShift(dateStr, days) {
    const d = new Date(dateStr + 'T00:00:00');
    d.setDate(d.getDate() + days);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
function dbDiffDays(a, b) {
    return Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 86400000);
}
function dbDateOf(v) {
    if (!v) return null;
    if (typeof v === 'string') return v.slice(0, 10);
    if (v.toDate) { const d = v.toDate();
        return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
    return null;
}

// 이 케이지에 지금 있는 개체
function dbOccupants(cageId) {
    return dbData.housing.filter(h => String(h.cageId) === String(cageId))
        .map(h => dbData.alive.find(r => r.ratId === h.ratId))
        .filter(Boolean)
        .sort((a, b) => (Number(a.num) || 0) - (Number(b.num) || 0));
}

// 코호트 설정의 W4 · D2 같은 라벨을 결찰 후 일수로 바꾼다
function dbTpDays(label) {
    const m = String(label).match(/^([WD])(\d+)$/);
    if (!m) return null;
    return m[1] === 'W' ? Number(m[2]) * 7 : Number(m[2]);
}

// ---------- 화면 ----------
function dbRender(main) {
    if (!main.dbBound) { main.addEventListener('click', dbOnClick); main.dbBound = true; }
    const todo    = dbTodo();
    const alerts  = dbAlerts();
    const watch   = dbWatchList();
    const intake  = dbIntakeIssues();
    const cohorts = dbCohortSummary();
    const prep    = dbPrep();
    const bottles = dbBottles(prep);

    const dow = ['일', '월', '화', '수', '목', '금', '토'][new Date(dbData.today + 'T00:00:00').getDay()];
    const cohortTxt = dbData.active.length
        ? dbData.active.map(c => 'Cohort ' + dbEsc(c)).join(' · ') + ' 진행 중'
        : '진행 중 코호트 없음';

    // 2026-12-02 덜어내기: 경보 출처가 넷(짚어야 할 것·살펴볼 개체·섭취량 점검·주말 물)이라
    // 같은 무게로 24줄이 쌓였다. 손이 가야 하는 것만 「확인 필요」로 모으고,
    // 기준은 넘었지만 예정된 변화일 수 있는 것은 「참고」에 종류별로 묶는다.
    const issues = dbIssueItems(alerts, watch, intake.filter(x => x.kind === 'bad'));
    const notes  = intake.filter(x => x.kind !== 'bad');

    main.innerHTML = `
    <div class="dbx">
        <div class="dbx-head">
            <div>
                <h1 class="dbx-date"><span class="mono">${dbData.today}</span> ${dow}요일</h1>
                <div class="dbx-meta">${cohortTxt} · 생존 <b class="mono">${dbData.alive.length}</b>마리</div>
            </div>
            <div class="dbx-actions">
                <button class="btn-small btn-blue db-tap" onclick="go('cageinput')">케이지별 입력</button>
                <button class="db-btn db-tap dbx-link" data-db-action="go" data-view="dash">랫드 명부</button>
                <button class="db-btn db-tap dbx-link" data-db-action="refresh">새로고침</button>
            </div>
        </div>
        <div class="dbx-grid">
            <div class="dbx-col">
                ${dbIssueSection(issues)}
                ${dbTodoSection(todo, bottles)}
                ${dbPrepSection(prep)}
            </div>
            <div class="dbx-col">
                ${dbLabSection(dbData.labSched)}
                ${dbCohortSection(cohorts)}
                ${dbNoteSection(notes)}
                ${dbAiSection()}
            </div>
        </div>
    </div>`;
}

// 섹션 머리: 제목 + 오른쪽 작은 설명
function dbHead(title, aside) {
    return `<div class="dbx-h"><h2>${title}</h2>${aside ? `<span class="dbx-aside">${aside}</span>` : ''}</div>`;
}

// 접히는 줄. 머리는 진짜 button, 펼친 내용은 근거 문장들.
function dbFoldRow(id, head, detailHtml) {
    return `
    <div class="dbx-item">
        <button id="db-row-${id}" class="db-btn db-tap dbx-row" data-db-action="toggle" data-idx="${id}"
                aria-expanded="false" aria-controls="db-detail-${id}">
            ${head}
            <svg class="db-caret" aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
                <path d="M2 4l4 4 4-4" stroke="var(--ink-soft)" stroke-width="1.6" stroke-linecap="square"/>
            </svg>
        </button>
        <div id="db-detail-${id}" class="db-fold"><div class="db-fold-inner"><div class="dbx-detail">${detailHtml}</div></div></div>
    </div>`;
}

// ---------- ⓪ 오늘 실험실 예약 ----------
// 이 데이터만은 기록에서 계산한 게 아니다. 병원 내부망의 예약 서버가
// ARIS 에서 긁어 Firestore 에 올려둔 것을 그대로 읽는다 (labSchedule/날짜).
// 그래서 '없음'과 '못 받아옴'을 반드시 구분해서 보여준다 — 빈 화면이
// 예약이 없다는 뜻인지 서버가 죽었다는 뜻인지 모르면 쓸모가 없다.
const DB_LAB_STALE_MIN = 180;   // 이만큼 지난 데이터면 몇 시 기준인지 밝힌다

function dbLabTimeNote(s) {
    const t = new Date(String(s.pushedAt || s.fetchedAt || ''));
    if (isNaN(t)) return '';
    const min = Math.round((Date.now() - t.getTime()) / 60000);
    const hhmm = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
    return min > DB_LAB_STALE_MIN
        ? `<span style="color:var(--stamp);">${hhmm} 기준 · ${Math.floor(min / 60)}시간째 갱신 없음</span>`
        : `${hhmm} 기준`;
}

function dbLabRow(it, now) {
    const live = it.start <= now && now < it.end;
    const detail = [...(it.tables || []), ...(it.equip || [])].join(' · ');
    return `
    <div class="dbx-lab${it.mine ? ' mine' : ''}">
        <span class="mono dbx-lab-time">${dbEsc(it.start)}–${dbEsc(it.end)}</span>
        <span class="dbx-lab-name"><b>${dbEsc(it.labName)}</b>${detail ? ` <span class="dbx-soft">${dbEsc(detail)}</span>` : ''}</span>
        <span class="dbx-soft dbx-lab-who">${live ? '<b class="dbx-live">진행 중</b> · ' : ''}${dbEsc(it.who)}</span>
    </div>`;
}

function dbLabSection(s) {
    const head = dbHead('실험실 예약', s ? dbLabTimeNote(s) : '');
    if (!s) return `
    <section class="dbx-sec">
        ${head}
        <div class="dbx-empty">오늘 일정이 올라오지 않았습니다 — 내부망 예약 서버가 꺼져 있거나 아직 안 돌았습니다.</div>
    </section>`;

    const items = s.items || [];
    const mine = items.filter(i => i.mine);
    const others = items.filter(i => !i.mine);
    const d = new Date();
    const now = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

    return `
    <section class="dbx-sec">
        ${head}
        ${mine.length
            ? mine.map(i => dbLabRow(i, now)).join('')
            : `<div class="dbx-empty">오늘 우리 과제로 잡은 실험실이 없습니다.</div>`}
        ${others.length ? dbFoldRow('lab',
            `<span class="dbx-text dbx-soft">같은 층 다른 예약 <span class="mono">${others.length}</span>건</span>`,
            others.map(i => dbLabRow(i, now)).join('')) : ''}
    </section>`;
}

// ---------- ① 오늘 할 일 ----------
function dbTodo() {
    const { today, cages, feeds, configs } = dbData;
    const doneToday = new Set(feeds.filter(f => f.dateStr === today).map(f => String(f.cageId)));

    // 쥐가 들어 있는 케이지만 대상
    const used = cages.filter(c => dbOccupants(c.id).length > 0);
    // 번호순으로. 문서 ID 순서 그대로 두면 10, 11, …, 2, 20 처럼 섞여 나왔다
    const pending = used.filter(c => !doneToday.has(String(c.id)))
        .sort((a, b) => (Number(a.number) || 0) - (Number(b.number) || 0));

    // 오늘 투약이 시작되는 케이지 (수술일 + 오프셋으로 계산)
    const doseToday = [], doseSoon = [];
    used.forEach(cage => {
        const occ = dbOccupants(cage.id);
        if (!occ.length) return;
        const cfg = configs[String(occ[0].cohort)];
        if (!cfg || !cfg.dosing) return;
        const gkey = cageGroupKey(occ, cage);
        // 배정 전(G0) 케이지는 군이 없어 투약 규칙이 안 맞는다 — 군과 상관없이 물 투약이 시작되는 날(전환일)을 예고한다
        if (gkey === 'G0') {
            const sw = cfg.dosing.filter(x => x.medium === 'water' && Number(x.value) > 0)
                .map(x => doseRuleWindow(x, occ).start).filter(Boolean).sort()[0];
            const dd = sw ? dbDiffDays(today, sw) : null;
            if (dd !== null && dd > 0 && dd <= 3) doseSoon.push({ n: cage.number, sub: '전환일 · 군 배정 필요', d: dd });
            return;
        }
        const rule = cfg.dosing.find(x => x.medium === 'water'
            && (x.groups || []).includes(gkey) && Number(x.value) > 0);
        if (!rule) return;

        let best = null;
        occ.forEach(r => {
            const base = dbDateOf(rule.startAnchor === 'ovx' ? r.ovxDate
                       : rule.startAnchor === 'arrival' ? r.arrivalDate : r.surgeryDate);
            if (!base) return;
            const start = dbShift(base, Number(rule.startOffset) || 0);
            const dd = dbDiffDays(today, start);
            if (best === null || dd < best) best = dd;
        });
        if (best === null) return;
        if (best === 0) doseToday.push({ n: cage.number, sub: rule.substance });
        else if (best > 0 && best <= 3) doseSoon.push({ n: cage.number, sub: rule.substance, d: best });
    });

    // 오늘 예정된 MR · BP (결찰일 + 시점 라벨)
    const events = [];
    dbData.alive.forEach(r => {
        const cfg = configs[String(r.cohort)];
        const surg = dbDateOf(r.surgeryDate);
        if (!cfg || !cfg.timepoints || !surg) return;
        ['mr', 'bp'].forEach(kind => {
            (cfg.timepoints[kind] || []).forEach(tp => {
                const days = dbTpDays(tp);
                if (days === null) return;
                if (dbShift(surg, days) === today) events.push({ kind, tp, rat: r.ratId });
            });
        });
    });
    const evMr = events.filter(e => e.kind === 'mr');
    const evBp = events.filter(e => e.kind === 'bp');

    // 주말 물 — 제일 큰 물통으로 며칠 버티는지 (케이지별 입력과 같은 계산, global.js)
    const weekend = [];
    used.forEach(cage => {
        const occ = dbOccupants(cage.id);
        const cfg = configs[String(occ[0].cohort)];
        const rows = feeds.filter(f => String(f.cageId) === String(cage.id));
        const o = weekendWaterOutlook(rows, occ.length, cfg && cfg.housing, today);
        if (o) weekend.push({ n: cage.number, days: o.days, fill: o.fill, short: o.short, need: o.need });
    });
    weekend.sort((a, b) => a.days - b.days);
    // 주말·연휴 바로 전 출근일(목요일 등)에만 띄운다 — "내일 다 채워도 주말을 넘기나".
    // 평일에는 아래 dbIntakeIssues 의 '마를 수 있음'이 통에 실제로 남은 양으로 같은 판정을 더 정확하게 한다.
    // 금요일(다음 출근까지 3일 이상)은 「챙길 물통」이 케이지마다 오늘 걸 통을 직접 말하므로 띄우지 않는다 —
    // 둘이 같이 뜨면 기준(최근 평균 · 최근 최대)이 달라 "전 케이지 3일 이상"과 "1000 통으로도 모자람"이 엇갈렸다 (2026-12-04).
    const weekendDay = labNextVisitGap(today) < 3 && labNextVisitGap(dbShift(today, labNextVisitGap(today))) >= 3;

    return { pending, usedCount: used.length, doneCount: doneToday.size, doseToday, doseSoon, evMr, evBp, weekend, weekendDay };
}

function dbTodoSection(t, bottles) {
    // 한 줄 = 이름 | 내용. 태그 상자를 줄줄이 늘어놓지 않고 번호는 글줄로 쓴다.
    const kv = (k, v) => `<div class="dbx-kv"><span class="dbx-k">${k}</span><div>${v}</div></div>`;
    const nums = list => list.map(x => `<span class="mono">${dbEsc(x)}</span>`).join(' <span class="dbx-sep">·</span> ');
    const rows = [];

    if (t.usedCount) {
        const left = t.pending.length;
        rows.push(kv('케이지 입력', left
            ? `<span class="mono dbx-big">${t.doneCount}<span class="dbx-soft"> / ${t.usedCount}</span></span>
               <div class="dbx-sub">남은 케이지 ${nums(t.pending.map(c => c.number))}</div>`
            : `<span class="mono dbx-big dbx-done">${t.doneCount} / ${t.usedCount}</span> <span class="dbx-done">모두 입력됨</span>`));
    }

    if (t.doseToday.length) rows.push(kv('투약 시작',
        t.doseToday.map(x => `<span class="mono">${dbEsc(x.n)}번</span> ${dbEsc(x.sub)}`).join(' <span class="dbx-sep">·</span> ')
        + ' <span class="dbx-soft">오늘</span>'));

    if (t.doseSoon.length) rows.push(kv('곧 투약',
        t.doseSoon.map(x => `<span class="mono">${dbEsc(x.n)}번 D-${x.d}</span> <span class="dbx-soft">${String(x.sub || '').includes('군 배정') ? '군 배정 필요' : dbEsc(x.sub || '')}</span>`)
            .join(' <span class="dbx-sep">·</span> ')));

    if (t.evMr.length || t.evBp.length) rows.push(kv('오늘 측정', [
        t.evMr.length ? `MR <span class="mono">${t.evMr.length}</span>마리 <span class="dbx-soft">${[...new Set(t.evMr.map(e => dbEsc(e.tp)))].join(',')}</span>` : '',
        t.evBp.length ? `BP <span class="mono">${t.evBp.length}</span>마리 <span class="dbx-soft">${[...new Set(t.evBp.map(e => dbEsc(e.tp)))].join(',')}</span>` : ''
    ].filter(Boolean).join(' <span class="dbx-sep">·</span> ') + `<div class="dbx-sub">결찰일 + 코호트 설정 시점으로 계산</div>`));

    if (t.weekend && t.weekend.length && t.weekendDay) {
        const short = t.weekend.filter(w => w.short);
        const fill = t.weekend[0].fill, need = t.weekend[0].need || 3;
        rows.push(kv('주말 물', short.length
            ? `<span class="dbx-warn-txt">${short.length}개 케이지가 <span class="mono">${fill}</span> mL로 ${need}일을 못 넘김</span>
               <div class="dbx-sub">${short.map(w => `<span class="mono">${dbEsc(w.n)}번 ${w.days.toFixed(1)}일</span>`).join(' <span class="dbx-sep">·</span> ')} — 중간에 들러 볼 케이지</div>`
            : `<span class="mono">${fill}</span> mL면 전 케이지 ${need}일 이상 <span class="dbx-soft">(최소 <span class="mono">${t.weekend[0].days.toFixed(1)}</span>일)</span>`));
    }

    const bottleRow = dbBottleRow(bottles);
    if (bottleRow) rows.push(kv('챙길 물통', bottleRow));

    return `
    <section class="dbx-sec">
        ${dbHead('오늘 할 일')}
        ${rows.length ? `<div class="dbx-list">${rows.join('')}</div>` : `<div class="dbx-empty">오늘 예정된 일이 없습니다.</div>`}
    </section>`;
}

// 「챙길 물통」 한 줄 — 1000 통 N개 · 700 통 M개, 아래에 번호
function dbBottleRow(b) {
    if (!b || !(b.big.length + b.std.length + b.skip.length + b.unknown.length)) return '';
    const sep = ' <span class="dbx-sep">·</span> ';
    const nums = list => list.map(x => `<span class="mono">${dbEsc(x.number)}</span>`).join(sep);
    const until = dbShift(dbData.today, b.gap);
    const wd = ['일', '월', '화', '수', '목', '금', '토'][new Date(until + 'T00:00:00').getDay()];
    const go = b.big.length + b.std.length;
    const head = go
        ? `1000 통 <b class="mono dbx-big">${b.big.length}</b>개 <span class="dbx-sep">·</span> 700 통 <b class="mono dbx-big">${b.std.length}</b>개`
        : `<b>오늘 갈 케이지 없음</b>`;
    const lines = [
        b.big.length ? `1000 통 ${nums(b.big)}` : '',
        b.std.length ? `700 통 ${nums(b.std)}` : '',
        b.skip.length ? `그대로 둘 듯 ${nums(b.skip)}` : '',
        b.unknown.length ? `기록 없음 ${nums(b.unknown)} <span class="dbx-soft">— 가서 보고</span>` : ''
    ].filter(Boolean);
    const warn = b.short.length
        ? `<div class="dbx-warn-txt" style="margin-top:2px;">${nums(b.short)}번은 최근 제일 많이 마신 날처럼 마시면 1000 통도 모자람 — ${b.gap > 1 ? '쉬는 날 들러 볼 케이지' : '내일 일찍 볼 케이지'}</div>`
        : '';
    return `${head}
        <div class="dbx-sub">${lines.join('<br>')}</div>
        ${warn}
        <div class="dbx-sub">${wd} ${Number(until.slice(5, 7))}/${Number(until.slice(8, 10))}까지 ${b.gap}일치 — 마리당 최근 최대 × 여유 1.3 + 50 mL가 700을 넘으면 1000 통</div>`;
}

// ---------- ①-2 오늘 만들 원액 ----------
// 케이지별 입력 화면의 파란 카드와 같은 계산을 여기서도 한다.
// 사육실 가기 전에 실험실에서 만들어야 하므로, 첫 화면에 있어야 한다.
function dbPrep() {
    const { today, cages, feeds, doseFeeds, configs, meas } = dbData;
    const latestW = latestWeights(meas);   // 합사·사망 뒤에도 '지금 있는 개체'의 체중으로 조제한다
    const doneToday = new Set(feeds.filter(f => f.dateStr === today).map(f => String(f.cageId)));
    const lastFeed = {};
    feeds.forEach(f => {
        const k = String(f.cageId);
        if (!lastFeed[k] || f.dateStr > lastFeed[k].dateStr) lastFeed[k] = f;
    });

    let stock = null, sub = '원액', housing = null;
    const items = [];

    cages.forEach(cage => {
        if (doneToday.has(String(cage.id))) return;        // 이미 오늘 넣은 케이지는 뺀다
        const occ = dbOccupants(cage.id);
        if (!occ.length) return;
        const cfg = configs[String(occ[0].cohort)];
        if (!cfg || !cfg.dosing) return;

        const gkey = cageGroupKey(occ, cage);
        const rule = cfg.dosing.find(x => x.medium === 'water'
            && (x.groups || []).includes(gkey) && Number(x.value) > 0);
        if (!rule) return;

        // 오늘이 투약 구간 안인가 (한 마리라도 시작했으면 물통을 공유하므로 전원에게 들어간다)
        const started = occ.some(r => {
            const base = dbDateOf(rule.startAnchor === 'ovx' ? r.ovxDate
                       : rule.startAnchor === 'arrival' ? r.arrivalDate : r.surgeryDate);
            if (!base) return false;
            return dbShift(base, Number(rule.startOffset) || 0) <= today;
        });
        if (!started) return;

        stock = Number(rule.stockConc) || stock;
        sub = rule.substance || sub;
        housing = cfg.housing || housing;

        // 계수 계산은 케이지별 입력과 같은 함수 하나로 (global.js prepCoefFor)
        const rows = (doseFeeds || feeds).filter(f => String(f.cageId) === String(cage.id));
        const bw = prepCageBW(occ, lastFeed[String(cage.id)], latestW);
        const c = prepCoefFor({ rule, cfg, occ, rows, bw, today });
        // 오늘 이 케이지 물을 갈아야 하나 (global.js waterChangeVerdict) — 원액을 만들지 정하는 데 쓴다
        // 고염식 중단군(G3 등, doseDietResetDate 있음)은 섭취량 도달·신선도 유지를 위해 매일 교체에 자동 포함 (2026-12-18)
        const dailyRefresh = !!doseDietResetDate(cfg, occ, today);
        const v = waterChangeVerdict({ rows, baseRows: doseBaseRows(rows, cfg, occ, today).rows, n: occ.length, today,
                                       housing: cfg.housing, target: Number(rule.value) || 0, newK: c.k, dailyRefresh });
        items.push(Object.assign({ id: cage.id, number: cage.number, verdict: v }, c));
    });

    const plan = prepPlans(items, stock, housing);
    if (!plan) return { items };
    return Object.assign({ items, sub, stock, at: new Date(), today: dbPrepToday(items, stock) }, plan);
}

// 오늘 챙길 물통 — 1000 통 몇 개, 700 통 몇 개 (2026-12-04 사용자 요청).
// 투약 케이지는 위 dbPrep 판정을 그대로 쓰고, 나머지 케이지도 같은 식(waterChangeVerdict, 약 조건만 뺌)으로
// 「오늘 갈 케이지」와 「다음 출근일까지 필요한 물 → 통」을 낸다. 금요일이면 월요일까지 3일치.
function dbBottles(prep) {
    const { today, cages, feeds, doseFeeds, configs } = dbData;
    const doneToday = new Set(feeds.filter(f => f.dateStr === today).map(f => String(f.cageId)));
    const dosed = {};
    ((prep && prep.items) || []).forEach(it => { dosed[String(it.id)] = it.verdict; });
    const list = [];
    cages.forEach(cage => {
        if (doneToday.has(String(cage.id))) return;
        const occ = dbOccupants(cage.id);
        if (!occ.length) return;
        let v = dosed[String(cage.id)];
        if (v === undefined) {
            const cfg = configs[String(occ[0].cohort)];
            const rows = (doseFeeds || feeds).filter(f => String(f.cageId) === String(cage.id));
            v = waterChangeVerdict({ rows, baseRows: cfg ? doseBaseRows(rows, cfg, occ, today).rows : rows,
                                     n: occ.length, today, housing: cfg && cfg.housing, dosed: false });
        }
        list.push({ number: cage.number, v });
    });
    if (!list.length) return null;
    const go = list.filter(x => x.v && x.v.kind !== 'skip');
    const byNo = a => a.slice().sort((x, y) => Number(x.number) - Number(y.number));
    return {
        big: byNo(go.filter(x => x.v.bottle === 1000)),
        std: byNo(go.filter(x => x.v.bottle !== 1000)),
        skip: byNo(list.filter(x => x.v && x.v.kind === 'skip')),
        unknown: byNo(list.filter(x => !x.v)),
        short: byNo(go.filter(x => x.v.short)),
        gap: labNextVisitGap(today)
    };
}

// 오늘 갈 케이지만 추천 채움량으로 갈 때 만들 양 (2026-12-18 개선: G3 매일 교체 자동 반영 + 여분 2케이지 제거 + 15% 여유).
const DB_PREP_SPARE = 0;
function dbPrepToday(items, stock) {
    if (!stock || !items.length) return null;
    const known = items.filter(it => it.k > 0);
    const avgK = known.length ? known.reduce((a, it) => a + it.k, 0) / known.length : 0;
    if (!(avgK > 0)) return null;
    const mgFor = (k, fill) => (k < stock) ? (k * fill) / (1 - k / stock) : k * fill;
    const kOf = it => it.k > 0 ? it.k : avgK;
    const fillOf = it => (it.verdict && it.verdict.recFill) || 700;
    const withCc = items.map(it => Object.assign({}, it, { estCc: mgFor(kOf(it), fillOf(it)) / stock }));
    const pick = kind => withCc.filter(it => (it.verdict ? it.verdict.kind : 'must') === kind);
    const must = pick('must'), better = pick('better'), skip = pick('skip');
    const go = must.concat(better);
    const spare = DB_PREP_SPARE > 0
        ? skip.slice().sort((a, b) => (a.verdict.slack ?? 9) - (b.verdict.slack ?? 9)).slice(0, DB_PREP_SPARE)
        : [];
    const needCc = go.reduce((a, it) => a + it.estCc, 0);
    const spareCc = spare.reduce((a, it) => a + it.estCc, 0);
    const cc = needCc + spareCc;
    return { must, better, skip, spare, needCc, spareCc,
             makeCc: cc > 0 ? makeVolume(cc) : 0 };
}

function dbPrepSection(p) {
    // 투약이 없는 날도 칸을 비워두지 않는다. 자리가 사라지면 '오늘은 없는' 것인지
    // '화면이 잘못된' 것인지 구분이 안 된다.
    if (!p || !p.plans) return `
    <section class="dbx-sec">
        ${dbHead('오늘 만들 원액')}
        <div class="dbx-empty">투약 구간에 들어간 케이지가 없습니다 — 만들 원액 없음.</div>
    </section>`;
    const hhmm = `${String(p.at.getHours()).padStart(2, '0')}:${String(p.at.getMinutes()).padStart(2, '0')}`;
    // 만들 양은 하나만 (2026-12-04): 「오늘 갈 케이지 × 추천 채움」이 있으면 그것만 보이고,
    // 판정할 기록이 없을 때만 예전 「채울 물 양별」 표로 대신한다. 둘을 같이 두면 숫자가 두 개라 헷갈렸다.
    const body = p.today ? dbPrepTodayBlock(p) : `
        <table class="dbx-prep-table">
            <thead><tr><th>물 채울 양</th><th>가루</th><th>눈금</th></tr></thead>
            <tbody>${p.plans.map(x => `
            <tr><td class="mono">${x.fill} mL</td>
                <td class="mono dbx-prep-g">${(x.makeCc * p.stock / 1000).toFixed(1)} g</td>
                <td class="mono">${x.makeCc} mL</td></tr>`).join('')}
            </tbody>
        </table>`;
    return `
    <section class="dbx-sec dbx-prep">
        <div class="dbx-h"><h2>오늘 만들 ${dbEsc(p.sub)} 원액</h2><span class="dbx-aside">사육실 가기 전</span></div>
        ${body}
        <div class="dbx-prep-note">
            가루를 넣고 눈금까지 채웁니다.${p.today ? '' : ' 주말·연휴 앞이면 많이 채우는 줄로.'}
            <br><span class="mono">${hhmm}</span> 계산 · 투약 케이지 <span class="mono">${p.known.length + p.unknown.length}</span>개 · 원액 <span class="mono">${p.stock}</span> mg/mL · 15% 여유
            ${p.unknown.length ? `<br>${p.unknown.map(u => dbEsc(u.number) + '번').join(', ')}은 기록이 없거나 최근 섭취가 비정상이라 평균으로 추정` : ''}
        </div>
    </section>`;
}

// 「오늘 물 갈 케이지 예상」 — 원액을 만들지, 빈손으로 갈지 (global.js waterChangeVerdict)
function dbPrepTodayBlock(p) {
    const t = p.today;
    if (!t) return '';
    const kv = (k, v) => `<div class="dbx-kv"><span class="dbx-k">${k}</span><div>${v}</div></div>`;
    const sep = ' <span class="dbx-sep">·</span> ';
    // 케이지마다 걸 통과 채울 양 + 예상 원액(cc) — 만들 양이 이 합이다
    const fill = it => it.verdict
        ? ` <b class="mono">${it.verdict.bottle === 1000 ? '1000 통 ' : ''}${it.verdict.recFill} mL</b>`
          + (it.estCc > 0 ? ` <span class="mono" style="color:var(--ink-blue); font-weight:700;">(${it.estCc.toFixed(1)} cc)</span>` : '')
          + (it.verdict.short ? ' <span class="dbx-warn-txt">모자랄 수 있음</span>' : '')
        : '';
    const why = it => `<span class="mono">${dbEsc(it.number)}번</span>${fill(it)}` +
        (it.verdict && it.verdict.reasons.length ? ` <span class="dbx-soft">${it.verdict.reasons.map(dbEsc).join(', ')}</span>` : '');
    const nums = list => list.map(it => `<span class="mono">${dbEsc(it.number)}</span>`).join(sep);
    const go = t.must.length + t.better.length, all = go + t.skip.length;
    const g = cc => (cc * p.stock / 1000).toFixed(1);
    const rows = [
        kv('만들 양', t.makeCc > 0
            ? `${go ? '' : '<b>안 만들어도 됩니다.</b> 챙기려면 '}가루 <b class="mono dbx-big">${g(t.makeCc)} g</b> · 눈금 <b class="mono dbx-big">${t.makeCc} mL</b>
               <span class="dbx-sub">${go ? `아래 갈 케이지를 적힌 양만큼 채울 때 ${t.needCc.toFixed(1)} mL` : ''}${t.spare.length
                   ? `${go ? ' + ' : ''}여분 ${nums(t.spare)}번분 ${t.spareCc.toFixed(1)} mL` : ''} · 15% 여유</span>`
            : `<b>안 만들어도 됩니다.</b>`),
        kv('오늘 물 갈기', `<span class="mono dbx-big">${go}<span class="dbx-soft"> / ${all}</span></span>
            <span class="dbx-soft">투약 케이지 중 갈 것으로 예상</span>`),
        t.must.length ? kv('갈아야 함', t.must.map(why).join('<br>')) : '',
        t.better.length ? kv('가는 게 좋음', t.better.map(why).join('<br>')) : '',
        t.skip.length ? kv('둬도 됨', nums(t.skip) + `<span class="dbx-sub">가서 잔량을 재고 「물 그대로 둠」으로 저장</span>`) : ''
    ].filter(Boolean);
    return `<div class="dbx-list" style="margin-bottom:8px;">${rows.join('')}</div>`;
}

// ---------- ② 조용히 망가지는 것 ----------
function dbAlerts() {
    const { alive, cages, configs, feeds, meas, today } = dbData;
    const out = [];

    // 전환일이 왔는데 군 배정 전(G0)인 개체 — 아래 「오늘 만들 원액」도 배정 뒤 군을 봐야 맞다.
    // 배정 → 원액 → 라운드 순서. 배정 전에 원액을 만들면 메트포민 케이지가 빠진 양이 나온다.
    const unassigned = {};
    alive.forEach(r => {
        if (cageGroupKey([r]) !== 'G0') return;
        const cfg = configs[String(r.cohort)];
        const sw = ((cfg && cfg.dosing) || []).filter(x => x.medium === 'water' && Number(x.value) > 0)
            .map(x => doseRuleWindow(x, [r]).start).filter(Boolean).sort()[0];
        if (sw && sw <= today) (unassigned[sw] = unassigned[sw] || []).push(r.ratId);
    });
    Object.entries(unassigned).forEach(([sw, ids]) => out.push({
        level: 'red',
        head: `군 배정 전 ${ids.length}마리 — 전환일 ${sw}${sw === today ? ' (오늘)' : ''}`,
        body: `「사건 기록 → 군 배정」을 먼저 하세요. 배정 전에는 사료(고염/일반 염도)·메트포민 안내와 오늘 만들 원액이 틀립니다. ${ids.slice(0, 12).map(dbEsc).join(', ')}${ids.length > 12 ? ' 외' : ''}`
    }));

    // 기준일이 비어 있으면 투약 시작일을 판정할 수 없다.
    // 약물마다 따로 알리면 같은 사실이 여러 번 뜨므로 기준일 단위로 묶는다.
    // 전부 비어 있으면 아직 안 한 처치일 수 있고, 일부만 비어 있으면 확실한 누락이다.
    // 배치마다 처치 날이 다르므로(C14: 매주 한 배치) 같은 배치 안에서만 비교한다. 코호트 전체로 세면
    // B1이 결찰하는 순간 아직 차례가 안 된 B2~B6가 몇 주 내내 '입력 누락'으로 빨갛게 떠서 진짜 경보를 가린다 (2026-10-26 점검)
    const anchorMap = {};   // anchor|배치 -> { missing:[], total:0, subs:Set }
    alive.forEach(r => {
        const cfg = configs[String(r.cohort)];
        if (!cfg || !cfg.dosing) return;
        const bno = getBatchNo(r, Number((cfg.housing || {}).batchSize) || 12);
        const gkey = 'G' + String(r.group || 1).replace(/^G/, '');
        const anchors = {};
        (cfg.dosing || []).forEach(rule => {
            if (!(rule.groups || []).includes(gkey)) return;
            (anchors[rule.startAnchor] = anchors[rule.startAnchor] || new Set()).add(rule.substance);
        });
        Object.entries(anchors).forEach(([anchor, subs]) => {
            const key = `${anchor}|${r.cohort}|${bno || ''}`;
            const e = anchorMap[key] = anchorMap[key] || { anchor, bno, missing: [], total: 0, subs: new Set() };
            e.total++;
            subs.forEach(x => e.subs.add(x));
            const have = anchor === 'ovx' ? r.ovxDate : anchor === 'arrival' ? r.arrivalDate : r.surgeryDate;
            if (!have) e.missing.push(r.ratId);
            else { const hd = dbDateOf(have); if (hd && (!e.last || hd > e.last)) e.last = hd; }
        });
    });
    Object.values(anchorMap).forEach(e => {
        if (!e.missing.length) return;
        const anchor = e.anchor;
        const name = (e.bno ? `Batch ${e.bno} ` : '') + ({ ovx: 'OVX일', arrival: '반입일', ligation: '수술일' }[anchor] || anchor);
        const subs = [...e.subs].map(dbEsc).join(' · ');
        const all = e.missing.length === e.total;
        // 결찰은 월(01~06) · 화(07~12)로 나뉜다 — 같은 배치의 다른 개체가 어제·오늘 했으면 아직 진행 중이다
        const inProgress = !all && e.last && dbDiffDays(e.last, today) <= 1;
        out.push({
            level: (all || inProgress) ? 'orange' : 'red',
            head: `${name}이 비어 있는 개체 ${e.missing.length}마리${all ? '' : ` (${e.total}마리 중)`}`,
            body: all
                ? `아직 하지 않은 처치일 수 있습니다. 이미 했다면 「사건 기록」에서 넣으세요 — 넣기 전까지 ${subs} 투약이 시작되지 않습니다.`
                : `같은 조건인데 일부만 비어 있습니다. 입력 누락으로 보입니다 — ${subs} 투약이 시작되지 않습니다. ${e.missing.slice(0, 10).map(dbEsc).join(', ')}${e.missing.length > 10 ? ' 외' : ''}`
        });
    });

    // 빈 통 무게 미등록 자리
    const noTare = cages.filter(c => dbOccupants(c.id).length && !(Number(c.bottleTare) > 0));
    if (noTare.length) out.push({ level: 'orange', head: `빈 통 무게가 없는 자리 ${noTare.length}개`,
        body: `코호트 기본값으로 계산되어 그 자리의 섭취량이 한 방향으로 어긋납니다. — ${noTare.map(c => dbEsc(c.number) + '번').join(', ')}` });

    // 로스 상수 미설정 코호트
    dbData.active.forEach(c => {
        const h = (configs[c] || {}).housing || {};
        if (!(Number(h.evapPerHour) > 0) || !(Number(h.lossPerHandling) > 0))
            out.push({ level: 'orange', head: `코호트 ${c} 로스 상수 미설정`,
                body: '증발·탈착 보정 없이 섭취량이 계산됩니다.' });
    });

    // 며칠째 체중을 안 잰 개체
    const lastW = {};
    meas.forEach(m => { if (!m.weight) return;
        const d = String(m.date).slice(0, 10);
        if (!lastW[m.ratId] || d > lastW[m.ratId]) lastW[m.ratId] = d; });
    const stale = alive.filter(r => {
        const d = lastW[r.ratId];
        return !d || dbDiffDays(d, today) > DB_WATCH_DAYS;
    });
    if (stale.length) out.push({ level: 'orange', head: `체중 기록이 ${DB_WATCH_DAYS}일 넘게 없는 개체 ${stale.length}마리`,
        body: stale.slice(0, 12).map(r => dbEsc(r.ratId)).join(', ') + (stale.length > 12 ? ' 외' : '') });

    // 오래 입력이 없는 케이지
    const lastFeed = {};
    feeds.forEach(f => { const k = String(f.cageId);
        if (!lastFeed[k] || f.dateStr > lastFeed[k]) lastFeed[k] = f.dateStr; });
    const idle = cages.filter(c => dbOccupants(c.id).length)
        .map(c => ({ c, d: lastFeed[String(c.id)] }))
        .filter(x => !x.d || dbDiffDays(x.d, today) > 4);
    if (idle.length) out.push({ level: 'orange', head: `4일 넘게 급여 기록이 없는 케이지 ${idle.length}개`,
        body: idle.map(x => `${dbEsc(x.c.number)}번(${x.d || '기록 없음'})`).join(', ') });

    return out;
}

// ---------- 확인 필요 : 기록 누락 · 체중 급감 · 섭취 이상을 한 목록으로 ----------
// 손이 가야 하는 순서대로: 빨강(지금 확인) → 주황(챙겨 볼 것).
function dbIssueItems(alerts, watch, intakeBad) {
    const out = [];
    alerts.forEach(a => out.push({ sev: a.level === 'red' ? 'bad' : 'warn', key: '', title: a.head, detail: [a.body] }));
    watch.forEach(w => out.push({ sev: 'bad', rat: w.id, key: w.id,
        title: '체중 감소', val: `${w.pct.toFixed(1)}%`,
        sub: `${w.from.toFixed(0)} → ${w.to.toFixed(0)} g · 최근 ${DB_WATCH_DAYS}일 최고치 대비` }));
    intakeBad.forEach(x => out.push({ sev: 'bad', key: `${x.n}번`, title: x.title, val: x.val,
        detail: [x.rate, x.span, x.base, x.caution] }));
    const rank = { bad: 0, warn: 1 };
    return out.sort((a, b) => rank[a.sev] - rank[b.sev]);
}

function dbIssueSection(list) {
    if (!list.length) return `
    <section class="dbx-sec">
        ${dbHead('확인 필요')}
        <div class="dbx-ok">이상 없음 — 기록 누락 · 체중 급감 · 섭취 이상 모두 기준 안입니다.</div>
    </section>`;

    const bad = list.filter(x => x.sev === 'bad').length;
    const rows = list.map((x, i) => {
        const head = `
            <span class="dbx-mark ${x.sev}" aria-label="${x.sev === 'bad' ? '확인' : '주의'}"></span>
            ${x.key ? `<span class="mono dbx-key">${dbEsc(x.key)}</span>` : ''}
            <span class="dbx-text">${x.title}${x.sub ? `<span class="dbx-sub">${x.sub}</span>` : ''}</span>
            ${x.val ? `<span class="mono dbx-val ${x.sev}">${x.val}</span>` : ''}`;
        // 개체는 누르면 상세로, 나머지는 근거가 펼쳐진다
        if (x.rat) return `
            <div class="dbx-item"><button class="db-btn db-tap dbx-row" data-db-action="detail" data-rat="${dbEsc(x.rat)}"
                    title="${dbEsc(x.rat)} 상세보기">${head}<svg class="dbx-go" aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M4 2l4 4-4 4" stroke="var(--ink-soft)" stroke-width="1.6" stroke-linecap="square"/></svg></button></div>`;
        return dbFoldRow('i' + i, head,
            (x.detail || []).filter(Boolean).map(t => `<div>${t}</div>`).join(''));
    }).join('');

    return `
    <section class="dbx-sec">
        ${dbHead(`확인 필요 <span class="mono dbx-count${bad ? ' bad' : ''}">${list.length}</span>`, '줄을 누르면 근거')}
        <div class="dbx-items">${rows}</div>
    </section>`;
}

// ---------- ③ 유심히 볼 개체 ----------
function dbWatchList() {
    const { alive, meas, today } = dbData;
    const byRat = {};
    meas.forEach(m => { if (!m.weight) return;
        (byRat[m.ratId] = byRat[m.ratId] || []).push({ d: String(m.date).slice(0, 10), w: Number(m.weight) }); });

    const out = [];
    alive.forEach(r => {
        const rows = (byRat[r.ratId] || []).sort((a, b) => a.d.localeCompare(b.d));
        if (rows.length < 2) return;
        const cur = rows[rows.length - 1];
        // 최근 3일 안의 최고치와 비교한다 (수술 후 감소를 잡기 위함)
        const window = rows.filter(x => dbDiffDays(x.d, cur.d) <= DB_WATCH_DAYS);
        const peak = window.reduce((a, b) => (b.w > a.w ? b : a), window[0]);
        if (peak.w <= 0 || peak.d === cur.d) return;
        const pct = (cur.w - peak.w) / peak.w * 100;
        if (pct <= -DB_WATCH_DROP_PCT)
            out.push({ id: r.ratId, cohort: r.cohort, pct, from: peak.w, to: cur.w, date: cur.d });
    });
    out.sort((a, b) => a.pct - b.pct);
    return out;
}

// 이 값이 어느 시각부터 어느 시각까지의 기록인지 그대로 보여준다.
// 마리당 값은 '시간당 속도 × 24' 라, 구간이 어디를 담았는지 모르면 해석할 수 없다.
function dbSpan(row) {
    // 물 구간 끝 — MR일 기록은 내려가기 전에 잰 시각(waterAt)이다 (global.js feedWaterEndMs)
    const tm = feedWaterEndMs(row);
    const t = tm ? new Date(tm) : null;
    if (!t || !(row.intervalHours > 0)) return '';
    const s = new Date(t.getTime() - row.intervalHours * 3600000);
    const f = d => `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    return `${f(s)} → ${f(t)} · ${row.intervalHours.toFixed(1)}h`;
}

// 랫드는 야행성이라 밤에 몰아 마신다. 구간이 24시간의 배수에서 벗어나면
// 밤낮 비중이 치우쳐 하루치 환산이 부풀거나 줄어든다.
function dbOffFrom24(h) {
    if (!(h > 0)) return 0;
    return Math.abs(h - Math.max(1, Math.round(h / 24)) * 24);
}
const DB_SPAN_TOL_H = 3;    // 24시간 배수에서 이만큼 넘게 벗어나면 해석에 주의

// 섭취량 비교에서 빼는 사유. '수술일'은 여기 없다 — 측정이 유효하므로 최신 값으로 쓴다.
// (섭취량 분석 화면의 IA_DROP 과 같은 기준. 어긋나면 옛 경고가 최신인 척 남는다)
const DB_DROP = ['이상', '처치일', '재실변동', '사망발생'];
const dbUsableRow = r => !(r.flags || []).some(f => DB_DROP.includes(f));

// ---------- ④ 섭취량 이상 · 주말 대비 ----------
function dbIntakeIssues() {
    const { feeds, cages, today } = dbData;
    const out = [];

    const byCage = {};
    feeds.forEach(f => (byCage[String(f.cageId)] = byCage[String(f.cageId)] || []).push(f));

    Object.entries(byCage).forEach(([cid, rows]) => {
        rows.sort((a, b) => b.dateStr.localeCompare(a.dateStr));
        const cage = cages.find(c => String(c.id) === cid);
        if (!cage || !dbOccupants(cid).length) return;

        // ── 측정·기록 오류 ──────────────────────────────
        const neg = rows.find(r => typeof r.waterConsumed === 'number' && r.waterConsumed < 0);
        if (neg) out.push({ n: cage.number, kind: 'bad', type: 'neg',
            title: '물 섭취량이 음수 — 누수·입력 확인', val: `${neg.waterConsumed.toFixed(1)} mL`,
            span: dbSpan(neg) });

        // ── 물·사료 각각 : 평소와 얼마나 다른가 ──────────
        const stages = dbCageStages(cid);
        [['물',  '물을',  '마시지', 'waterPerCapita', 'mL', DB_MIN_WATER_PC],
         ['사료', '사료를', '먹지',   'foodPerCapita',  'g',  DB_MIN_FOOD_PC]
        ].forEach(([name, subj, verb, key, unit, floor]) => {
            const clean = rows.filter(r => dbUsableRow(r) && typeof r[key] === 'number' && r[key] >= 0);
            if (clean.length < 3) return;
            const curRow = clean[0], cur = curRow[key];
            // 고염식을 끊은 케이지(C14 G3)는 물이 1/3~1/4로 줄어든 게 정상이다. 끊기 전 구간을 평소값에 넣으면
            // 전환 뒤 몇 주 내내 −70% 경보가 떠서 진짜 감소(파열 전 신호)를 가린다 (2026-10-26 점검)
            const occNow = dbOccupants(cid);
            const dietSince = doseDietResetDate(dbData.configs[String((occNow[0] || {}).cohort)], occNow, today);
            const prevPool = (dietSince && curRow.dateStr > dietSince) ? clean.filter(r => r.dateStr > dietSince) : clean;
            const prevRows = prevPool.filter(r => r !== curRow).slice(0, 5).filter(r => r[key] > 0);
            if (!prevRows.length) return;
            const base = prevRows.reduce((a, b) => a + b[key], 0) / prevRows.length;
            if (!(base > 0)) return;

            const dev = (cur - base) / base * 100;
            const off = dbOffFrom24(curRow.intervalHours);
            const near = dbNearStage(stages, curRow);      // 처치 시작 직후인가

            let kind = null, type = null, title = null, val = null;
            if (cur < floor) {
                // 절대 기준. 거의 안 먹거나 안 마시는 건 비율과 무관하게 봐야 한다.
                kind = 'bad'; type = key + '-floor';
                title = `${subj} 거의 ${verb} 않음`;
                val = `${cur.toFixed(1)} ${unit}`;
            } else if (dev <= -DB_INTAKE_DROP_PCT) {
                kind = 'bad'; type = key + '-drop';
                title = `${name} 섭취 감소`;
                val = `${dev.toFixed(0)}%`;
            } else if (dev >= DB_INTAKE_RISE_PCT) {
                kind = 'warn'; type = key + '-rise';
                title = `${name} 섭취 증가`;
                val = `+${dev.toFixed(0)}%`;
            }
            if (!title) return;

            out.push({ n: cage.number, kind, type, title, val,
                rate: `마리당 ${cur.toFixed(1)} ${unit}/day · 평소 ${base.toFixed(1)}`,
                span: dbSpan(curRow) + ((curRow.flags || []).includes('수술일') ? ' · 수술일 구간' : ''),
                base: `비교 기준 : ${prevRows.map(r => r[key].toFixed(1)).join(' · ')} 의 평균`,
                caution: [
                    near ? `${near} 직후 구간입니다 — 예상된 변화일 수 있습니다` : '',
                    (off > DB_SPAN_TOL_H && name === '물')
                        ? `구간이 24h에서 ${off.toFixed(1)}h 벗어났습니다. 랫드는 밤에 몰아 마시므로 하루치 환산이 ${curRow.intervalHours < 24 ? '부풀' : '줄'}었을 수 있습니다` : ''
                ].filter(Boolean).join(' · ') });
        });

        // ── 주말 대비 : 채운 물로 다음 방문까지 버티는가 ──
        const latest = rows[0];
        let wclean = rows.filter(r => dbUsableRow(r) && r.waterPerCapita > 0);
        // 고염식을 끊은 케이지는 끊은 뒤 구간만 (위 섭취 감소 판정과 같은 이유). 끊기 전 마리당 130~215 mL로
        // 어림하면 끊은 뒤 20~40 mL만 마시는 G3 케이지가 매일 '마를 수 있음'으로 떴다 (2026-12-03, B2 8·10번)
        const occD = dbOccupants(cid);
        const dietD = doseDietResetDate(dbData.configs[String((occD[0] || {}).cohort)], occD, today);
        if (dietD && latest && latest.dateStr > dietD) {
            const post = wclean.filter(r => r.dateStr > dietD);
            if (post.length) wclean = post;
        }
        if (latest && wclean.length) {
            const dow = new Date(latest.dateStr + 'T00:00:00').getDay();
            // 다음 방문까지 버틸 일수 + 그다음 정규 교체까지. 연휴 앞이면 4~5일 (global.js labNextVisitGap)
            const gap = Math.max(dow === 5 ? 3 : 2, labNextVisitGap(latest.dateStr));
            const occ = dbOccupants(cid).length;
            const src = wclean.slice(0, 3);
            const recent = src.reduce((a, b) => a + b.waterPerCapita, 0) / src.length;
            const need = recent * occ * gap;
            const have = Number(latest.waterGiven) || 0;
            // 물을 안 간 날은 waterGiven 이 '채운 양'이 아니라 '통에 남아 있던 양'이다.
            // 그 물로 다음 방문까지 버텨야 하는 건 같으므로 판정은 그대로 두고 말만 바꾼다.
            const kept = (latest.noWater !== undefined && latest.noWater !== null)
                ? !!latest.noWater : !!latest.noRefill;
            // 판정은 '예상이 통 양의 90%를 넘으면'이다. 예상이 통보다 적은데 '>'로 적어 틀린 식이 보였다 (2026-12-02)
            if (have > 0 && need > have * 0.9) out.push({ n: cage.number, kind: dow === 5 ? 'bad' : 'warn', type: 'dry',
                title: '물이 다음 방문 전에 마를 수 있음',
                val: `${need.toFixed(0)} / ${have.toFixed(0)} mL`,
                rate: `${gap}일치 예상 ${need.toFixed(0)} mL · ${kept ? '남은' : '채운'} 물 ${have.toFixed(1)} mL`
                    + (need >= have ? ' — 예상이 더 많습니다' : ` — 여유 ${((have - need) / have * 100).toFixed(0)}%뿐`),
                span: `${latest.dateStr} ${kept ? '잔량 확인(물 안 감)' : '채움'} · 마리당 ${recent.toFixed(1)} mL/day × ${occ}마리 × ${gap}일`,
                base: `추정에 쓴 값 : ${src.map(r => r.waterPerCapita.toFixed(1)).join(' · ')}` });
        }
    });

    out.sort((a, b) => (a.kind === b.kind ? Number(a.n) - Number(b.n) : (a.kind === 'bad' ? -1 : 1)));
    return out;
}

// 이 케이지에 처치가 언제 시작됐는지 (고염식·BAPN·메트포민)
function dbCageStages(cageId) {
    const occ = dbOccupants(cageId);
    if (!occ.length) return [];
    const cfg = dbData.configs[String(occ[0].cohort)];
    if (!cfg || !cfg.dosing) return [];
    const cage = dbData.cages.find(c => String(c.id) === String(cageId)) || {};
    const gkey = cageGroupKey(occ, cage);

    const out = [];
    cfg.dosing.forEach(rule => {
        if (!(rule.groups || []).includes(gkey)) return;
        let start = null;
        occ.forEach(r => {
            const base = dbDateOf(rule.startAnchor === 'ovx' ? r.ovxDate
                       : rule.startAnchor === 'arrival' ? r.arrivalDate : r.surgeryDate);
            if (!base) return;
            const d = dbShift(base, Number(rule.startOffset) || 0);
            if (!start || d < start) start = d;
        });
        if (start) out.push({ date: start, label: `${rule.substance} 시작` });
        // 끝나는 규칙(G3 고염식 중단 · BAPN free base 종료)도 섭취가 바뀌는 처치 시점이다
        const end = (rule.endAnchor && rule.endAnchor !== 'end') ? doseRuleWindow(rule, occ).end : null;
        if (end) out.push({ date: end, label: `${rule.substance} 종료` });
    });
    return out;
}

// 이 구간이 처치 시점(시작·종료)을 품고 있거나 그 직후인가.
// 고염식을 막 넣은 날 섭취가 흔들리는 건 이상이 아니라 예정된 일이다.
// 아직 오지 않은 처치일은 제외한다 — 예전 식은 미래 날짜도 차이가 음수라 통과해서
// 12/2 화면에 'BAPN 종료(12/14) 직후'처럼 떴다 (2026-12-02)
function dbNearStage(stages, row) {
    if (!stages.length || !row.dateStr) return null;
    const from = row.intervalHours
        ? dbShift(row.dateStr, -Math.ceil(row.intervalHours / 24)) : row.dateStr;
    const lo = from < dbShift(row.dateStr, -DB_STAGE_ECHO_DAYS) ? from : dbShift(row.dateStr, -DB_STAGE_ECHO_DAYS);
    const hit = stages.filter(st => st.date <= row.dateStr && st.date >= lo)
        .sort((a, b) => b.date.localeCompare(a.date))[0];
    return hit ? `${hit.label}(${hit.date})` : null;
}

// ---------- 참고 : 기준은 넘었지만 예정된 변화일 수 있는 것 ----------
// 같은 종류(사료 증가 등)는 한 줄로 묶는다. 전환일처럼 여러 케이지가 한꺼번에 바뀌는 날
// 케이지마다 한 줄씩 24줄이 쌓이던 것을 3~4줄로.
function dbNoteSection(list) {
    if (!list.length) return '';
    const groups = {};
    list.forEach(x => (groups[x.type] = groups[x.type] || { title: x.title, items: [] }).items.push(x));
    const rows = Object.entries(groups).map(([type, g]) => {
        const head = `
            <span class="dbx-mark warn" aria-hidden="true"></span>
            <span class="dbx-text">${g.title}
                <span class="dbx-sub">${g.items.map(x => `<span class="mono">${dbEsc(x.n)}</span>`).join(' <span class="dbx-sep">·</span> ')}번</span></span>
            <span class="mono dbx-val">${g.items.length}<span class="dbx-unit">개</span></span>`;
        const detail = g.items.map(x => `
            <div class="dbx-note-line">
                <span class="mono dbx-key">${dbEsc(x.n)}번</span>
                <span class="mono dbx-val warn">${x.val}</span>
                <span>${[x.rate, x.caution].filter(Boolean).join(' · ')}</span>
            </div>`).join('');
        return dbFoldRow('n-' + type, head, detail);
    }).join('');
    return `
    <section class="dbx-sec">
        ${dbHead(`참고 <span class="mono dbx-count">${list.length}</span>`, '기준은 넘었지만 대개 예정된 변화 · 종류별로 묶음')}
        <div class="dbx-items">${rows}</div>
    </section>`;
}

// 접기: display 토글 대신 접혔다 펼쳐지는 높이 전환
function dbToggleRow(i) {
    const d = document.getElementById('db-detail-' + i);
    const b = document.getElementById('db-row-' + i);
    if (!d) return;
    const open = d.classList.toggle('open');
    if (b) b.setAttribute('aria-expanded', String(open));
}

// ---------- ⑤-1 코호트가 어디까지 왔나 ----------
// 굵직한 단계를 기록에서 뽑아낸다. OVX·결찰은 개체의 날짜에서,
// 고염식·BAPN·메트포민은 그 날짜 + 코호트 설정의 오프셋에서 계산한다.
function dbStages(cohort) {
    const { alive, configs, today } = dbData;
    const cfg = configs[cohort] || {};
    const mine = alive.filter(r => String(r.cohort) === cohort);
    if (!mine.length) return [];

    const out = [];
    const anchorDate = (r, anchor) => dbDateOf(
        anchor === 'ovx' ? r.ovxDate : anchor === 'arrival' ? r.arrivalDate : r.surgeryDate);

    // 수술 단계 : 날짜가 채워졌는지로 판단
    [['ovx', 'OVX'], ['ligation', '결찰']].forEach(([anchor, label]) => {
        const done = mine.filter(r => anchorDate(r, anchor));
        if (!done.length) { out.push({ label, state: 'wait', text: '예정' }); return; }
        const first = done.map(r => anchorDate(r, anchor)).sort()[0];
        const partial = done.length < mine.length;
        out.push({ label, state: partial ? 'partial' : 'done',
            text: partial ? `${done.length}/${mine.length}마리 · ${first}` : `완료 ${first}` });
    });

    // 투여 단계 : 군마다 규칙이 다르면 따로 보여준다
    const bySub = {};
    (cfg.dosing || []).forEach(rule => (bySub[rule.substance] = bySub[rule.substance] || []).push(rule));
    Object.entries(bySub).forEach(([sub, rules]) => {
        rules.forEach(rule => {
            const gs = rule.groups || [];
            const target = mine.filter(r => gs.includes('G' + String(r.group || 1).replace(/^G/, '')));
            if (!target.length) return;
            // 가장 먼저 시작하는 개체 기준
            let start = null;
            target.forEach(r => {
                const base = anchorDate(r, rule.startAnchor);
                if (!base) return;
                const d = dbShift(base, Number(rule.startOffset) || 0);
                if (!start || d < start) start = d;
            });
            const label = rules.length > 1 ? `${sub} ${gs.join('·')}` : sub;
            if (!start) {
                // 기준이 되는 처치를 아직 안 했을 뿐인 경우가 대부분이다
                const an = { ovx: 'OVX', arrival: '반입', ligation: '결찰' }[rule.startAnchor] || rule.startAnchor;
                out.push({ label, state: 'wait', text: `${an} 후 시작` });
                return;
            }
            const diff = dbDiffDays(start, today);
            // 끝이 있는 규칙(C14 BAPN free base · G3 고염식)은 끝난 뒤 '진행 중'이 계속 오르면 안 된다
            const end = (rule.endAnchor && rule.endAnchor !== 'end') ? doseRuleWindow(rule, target).end : null;
            if (end && today >= end) { out.push({ label, state: 'done', text: `종료 ${end}` }); return; }
            out.push(diff >= 0
                ? { label, state: 'on',   text: `진행 중 D+${diff}` }
                : { label, state: 'wait', text: `D${diff} (${start})` });
        });
    });
    return out;
}

// ---------- ⑤ 진행 중 코호트 ----------
function dbCohortSummary() {
    const { rats, alive, feeds, configs, active, today } = dbData;
    return active.map(c => {
        const all = rats.filter(r => String(r.cohort) === c);
        const liveOnes = alive.filter(r => String(r.cohort) === c);
        const cfg = configs[c] || {};

        // POD 범위 (수술일이 있는 개체 기준)
        const pods = liveOnes.map(r => dbDateOf(r.surgeryDate))
            .filter(Boolean).map(d => dbDiffDays(d, today));
        const podTxt = pods.length ? (Math.min(...pods) === Math.max(...pods)
            ? `POD ${Math.min(...pods)}` : `POD ${Math.min(...pods)}~${Math.max(...pods)}`) : '수술 전';

        // 군별 최근 마리당 음수·사료
        const rows = feeds.filter(f => String(f.cohort) === c
            && !(f.flags || []).some(x => ['이상', '처치일', '재실변동', '사망발생'].includes(x)));
        const byGroup = {};
        rows.forEach(f => {
            const g = f.group || '미지정';
            (byGroup[g] = byGroup[g] || { w: [], f: [] });
            if (typeof f.waterPerCapita === 'number' && f.waterPerCapita > 0) byGroup[g].w.push(f.waterPerCapita);
            if (typeof f.foodPerCapita === 'number' && f.foodPerCapita > 0) byGroup[g].f.push(f.foodPerCapita);
        });
        const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
        const groups = Object.entries(byGroup).sort().map(([g, v]) => ({
            g, water: avg(v.w), food: avg(v.f), n: v.w.length
        }));

        return { cohort: c, total: all.length, alive: liveOnes.length, podTxt,
                 memo: cfg.memo || '', groups, stages: dbStages(c) };
    });
}

function dbCohortSection(list) {
    if (!list.length) return '';
    const stateTxt = { on: '진행 중', done: '완료', partial: '일부', wait: '대기' };
    return list.map(c => `
    <section class="dbx-sec">
        <div class="dbx-h">
            <h2><button class="db-btn dbx-titlelink" data-db-action="go" data-view="cohort" title="코호트 분석 열기">Cohort ${dbEsc(c.cohort)}</button></h2>
            <span class="dbx-aside mono">생존 ${c.alive}/${c.total} · ${c.podTxt}</span>
        </div>
        ${c.stages.length ? `
        <div class="dbx-stages">
            ${c.stages.map(st => `
            <div class="dbx-stage ${st.state}">
                <span class="dbx-stage-name">${dbEsc(st.label)}</span>
                <span class="dbx-stage-txt" title="${stateTxt[st.state] || ''}">${dbEsc(st.text)}</span>
            </div>`).join('')}
        </div>` : ''}
        ${c.groups.length ? `
        <table class="dbx-gtable">
            <thead><tr><th>군</th><th>물 <span>mL</span></th><th>사료 <span>g</span></th></tr></thead>
            <tbody>${c.groups.map(g => `
            <tr><td>${dbEsc(g.g)}</td>
                <td class="mono">${g.water !== null ? g.water.toFixed(1) : '–'}</td>
                <td class="mono">${g.food !== null ? g.food.toFixed(1) : '–'}</td></tr>`).join('')}
            </tbody>
        </table>
        <div class="dbx-sub">마리당 하루 · 최근 2주 · 이상·MR/BP·재실변동·사망 구간 제외</div>`
        : `<div class="dbx-empty">최근 급여 기록이 없습니다.</div>`}
    </section>`).join('');
}


// ---------- 어시스턴트 ----------
// 떠 있는 챗봇 버튼은 아무도 안 눌렀다. 매일 여는 첫 화면에 칸으로 상주시킨다.
// 파이프라인은 ai_assistant.js 그대로 — 데이터 조회 + 운영지침 근거 절차 답변.
function dbAiSection() {
    if (typeof sendAiMessageFrom !== 'function') return '';
    const ask = q => `<button class="db-btn dbx-ask" data-db-action="ask" data-q="${dbEsc(q)}">${dbEsc(q)}</button>`;
    return `
    <section class="dbx-sec">
        ${dbHead('어시스턴트', '기록 찾기 · 운영지침 질문 (투약량 계산은 위 원액 표)')}
        <div id="db-ai-messages" class="dbx-ai-log"></div>
        <div class="dbx-ai-bar">
            <input type="text" id="db-ai-input" placeholder="예: 최근 체중 많이 빠진 애"
                   onkeypress="if(event.key==='Enter') sendAiMessageFrom('db-ai-input','db-ai-messages')">
            <button class="btn-small btn-blue" onclick="sendAiMessageFrom('db-ai-input','db-ai-messages')">질문</button>
        </div>
        <div class="dbx-asks">
            ${ask('체중 많이 빠진 애 5마리')}${ask('사료는 언제 갈아?')}${ask('물통 번호가 지워졌어')}${ask('체중만 재는 날 뭐 체크해?')}
        </div>
    </section>`;
}

function dbAiAsk(q) {
    const inp = document.getElementById('db-ai-input');
    if (!inp) return;
    inp.value = q;
    sendAiMessageFrom('db-ai-input', 'db-ai-messages');
}
