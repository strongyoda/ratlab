// ============================================================
//  케이지별 입력 (Daily Cage Round)
//  - 작업 순서 그대로: 1 잔량 재기 → 2 물·사료 갈지 + 새 통 빈 무게 → 3 쥐 체중·상태(채우는 동안) → 4 채운 무게 → 원액 (2026-11-09)
//  - 저장 1회에 물/사료(cageFeeding) + 체중(measurements) + 상태(dailyLogs)로 갈라 저장
//
//  [기록 구조] 방문 1회 = 행 1개.
//  섭취량은 연속한 두 방문을 짝지어 계산한다.
//    섭취 = 지난방문.채운양 − 이번방문.잔량 − 로스(증발·탈착)
//  이러면 주말처럼 하루 건너뛰어도 자동으로 맞는다.
// ============================================================

let ciCohort = null;
let ciConfig = null;
let ciCages = [];        // 이 코호트 쥐가 들어있는 케이지만
let ciHousing = [];
let ciAllHousing = [];   // 끝난 재실 포함 (구간 중 변동을 반영하려면 필요)
let ciRats = [];
let ciLastFeed = {};     // cageId -> 직전 방문 기록 (오늘 것일 수도 있음)
let ciLatestW = {};      // ratId -> 최근 체중 (조제 카드용)
let ciPrevFeed = {};     // cageId -> 오늘 이전의 마지막 기록 (오늘 재입력 시 비교 기준)
let ciRecentPc = {};     // cageId -> 최근 마리당 섭취량(mL/day). 주말 낀 구간은 뺀 값
let ciRecentPcAny = {};  // 위와 같되 주말 구간도 포함. 평일 기록이 아예 없을 때만 쓴다
let ciCageRows = {};     // cageId -> 최근 기록(신→구). 직접 입력할 때 근거를 보여주려고 남긴다
let ciDietWin = {};      // cageId -> doseDietWindow 결과 — 고염식 중단 직후 7일(전환 주)이면 그 기준, 아니면 null
let ciDietBase = {};     // cageId -> doseBaseRows 결과 { rows, since, weak } — 고염식을 끊은 케이지의 기준 구간
let ciWeighDates = {};   // cageId -> Set('YYYY-MM-DD'). 체중을 잰 날 = 그날 케이지를 열었다는 뜻
let ciTodayMeas = {};    // ratId -> 오늘 저장된 체중 (다시 열었을 때 되살리기 위함)
let ciTodayLogs = {};    // ratId -> 오늘 저장된 상태 점수·메모
let ciSaving = false;    // 저장 중. 후임이 여러 번 눌러 다음 케이지까지 저장되던 것을 막는다
let ciCurrent = null;    // 지금 입력 중인 케이지 id
let ciDoneToday = new Set();
let ciForm = {};         // 입력 중인 값
let ciLastSaved = null;  // 방금 저장한 케이지의 조제 지시 (다음 케이지로 넘어가도 계속 보이게)
let ciDate = null;       // 작업일. 기본은 오늘이고, 어제 것을 오늘 넣을 때 바꾼다
// 작업일을 사람이 직접 골랐나. 안 골랐으면 자정을 넘긴 화면이 어제 날짜로 저장하지 않도록 오늘로 되돌린다 (2026-10-26)
let ciDatePicked = false;
let ciPrevW = {};        // ratId -> 작업일 이전의 최근 체중 (오타 검사 기준 — 오늘 잘못 넣은 값과 비교하지 않도록)
let ciLaterFeed = {};    // cageId -> 작업일보다 뒤의 첫 기록 (소급 입력일 때만 생긴다)
let ciViewToken = 0;     // 화면을 다시 연 횟수. 전역 상태를 공유하므로 옛 화면의 저장을 막는다
// 다른 화면(사건 기록 · 미처리)이 "이 코호트의 이 케이지를 열고, 이 개체를 사망으로 체크해 둬라"고
// 부탁할 때 쓴다. 화면이 새로 그려질 때 한 번 소비된다. (global.js 가 아니라 여기 두는 이유: 이 화면 전용)
let ciPending = null;    // { cohort, cageId, dead: [ratId] }

// 작업일 기준 시각(ms). 오늘이면 지금, 과거 날짜면 '그날의 지금 시각'.
// 구간 길이와 기록 순서가 여기서 나온다.
function ciWorkMs() {
    const d = ciDate || getTodayStr();
    if (d === getTodayStr()) return Date.now();
    const midnightToday = parseDateLocal(getTodayStr()).getTime();
    return parseDateLocal(d).getTime() + (Date.now() - midnightToday);
}
function ciIsBackdated() { return (ciDate || getTodayStr()) !== getTodayStr(); }

// 개체번호·메모 같은 기록값이 HTML 속성의 따옴표를 깨뜨리지 않게 한다.
// 메모에 " 가 들어가면 value="..." 가 거기서 잘려, 재렌더 때 뒷부분이 조용히 사라졌다.
const ciEsc = s => String(s ?? '').replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 개체 ID가 들어가는 클릭·입력은 인라인 onclick 대신 여기서 한 번에 받는다.
// (따옴표 든 ID 하나에 그 버튼이 죽는 것을 막고, 키보드 접근도 유지된다)
function ciOnClick(e) {
    const sc = e.target.closest('[data-ci-score]');
    if (sc) { ciScore(sc.dataset.rat, sc.dataset.key, Number(sc.dataset.n)); ciMarkDirty(); return; }
    const bl = e.target.closest('[data-ci-blood]');
    if (bl) { ciToggleBlood(bl.dataset.rat); ciMarkDirty(); return; }
    const op = e.target.closest('[data-ci-open]');
    if (op) ciOpen(op.dataset.ciOpen);
}
function ciOnInput(e) {
    const el = e.target.closest('[data-ci-rat-input]');
    if (el) ciSetRat(el.dataset.rat, el.dataset.key, el.value);
}
function ciOnChange(e) {
    const el = e.target.closest('[data-ci-rat-check]');
    if (el) ciSetRat(el.dataset.rat, 'dead', el.checked);
}

// ---------- 저장 안 한 입력 지키기 (2026-11-09 사용자: 폰 뒤로가기에 창이 닫혀 입력이 날아갔다) ----------
// ① global.js 뒤로가기 막기에 '저장 안 함' 여부를 알려 준다.
// ② 입력할 때마다 이 기기(localStorage)에 임시로 적어 둔다. 창이 끝내 닫혀도 다시 열면 「이어서 하기」로 되살린다.
//    한 칸만 둔다(지금 입력 중인 케이지). 저장에 성공하거나 「버리기」를 누르면 지운다. 다른 기기와는 공유되지 않는다.
const CI_DRAFT_KEY = 'rlm-ci-draft';
const CI_DRAFT_FIELDS = ['waterScale', 'waterRemaining', 'foodRemaining', 'fillScale', 'waterGiven', 'foodGiven', 'bottleCount',
                         'noWater', 'noFood', 'newTare', 'bottleSize', 'handlings', 'manualPc', 'note', 'flags', '_fillManual',
                         'waterTime'];
let ciDraftTimer = null;
function ciMarkDirty() {
    if (!ciCurrent || !ciForm || !ciForm.rats) return;
    ciForm._dirty = true;
    clearTimeout(ciDraftTimer);
    ciDraftTimer = setTimeout(ciDraftSave, 300);
}
function ciDraftSave() {
    if (!ciCurrent || !ciForm || !ciForm._dirty) return;
    const form = {};
    CI_DRAFT_FIELDS.forEach(k => { form[k] = ciForm[k]; });
    form.rats = ciForm.rats;
    try {
        localStorage.setItem(CI_DRAFT_KEY, JSON.stringify({
            cohort: String(ciCohort), cageId: String(ciCurrent), date: ciDate || getTodayStr(), savedAt: Date.now(), form }));
    } catch (e) { /* 사생활 모드 등 — 임시 저장 없이 진행 */ }
}
function ciDraftGet() { try { return JSON.parse(localStorage.getItem(CI_DRAFT_KEY) || 'null'); } catch (e) { return null; } }
function ciDraftClear() { clearTimeout(ciDraftTimer); try { localStorage.removeItem(CI_DRAFT_KEY); } catch (e) { /* 무시 */ } }
// 지금 코호트 · 작업일의 임시 입력 (cageId 를 주면 그 케이지 것만). 하루 넘은 것은 버린다
function ciDraftFor(cageId) {
    const d = ciDraftGet();
    if (!d || !d.form || String(d.cohort) !== String(ciCohort) || d.date !== (ciDate || getTodayStr())) return null;
    if (Date.now() - Number(d.savedAt) > 24 * 3600e3) return null;
    if (cageId !== undefined && String(d.cageId) !== String(cageId)) return null;
    return d;
}
function ciDraftTime(d) { return new Date(Number(d.savedAt)).toTimeString().slice(0, 5); }
function ciDraftRestore() {
    const d = ciDraftFor(ciCurrent);
    if (!d) return;
    CI_DRAFT_FIELDS.forEach(k => { if (d.form[k] !== undefined) ciForm[k] = d.form[k]; });
    Object.entries(d.form.rats || {}).forEach(([id, f]) => { if (ciForm.rats[id]) Object.assign(ciForm.rats[id], f); });   // 지금 재실한 개체만
    ciForm._dirty = true;
    ciForm._draftOffer = null;
    ciRenderForm();
}
function ciDraftDiscard() {
    if (!confirm('임시로 남아 있던 입력을 버릴까요?')) return;
    ciDraftClear();
    ciForm._draftOffer = null;
    ciRenderForm();
}
// 목록의 「이어서 하기」
function ciDraftResume(cageId) { ciOpen(cageId); ciDraftRestore(); window.scrollTo(0, 0); }
if (typeof registerUnsavedCheck === 'function') {
    registerUnsavedCheck(() => {
        if (!ciCurrent || !ciForm || !ciForm._dirty) return null;
        const cg = ciCages.find(c => String(c.id) === String(ciCurrent));
        return `케이지별 입력(${cg ? cg.number + '번' : ''})에 저장 안 한 입력이 있습니다.`;
    });
}

// ---------- 진입점 ----------
async function renderCageInputView(main) {
    // 이 화면은 전역 상태(ciCurrent·ciForm)를 쓰므로 두 탭에서 동시에 열면 서로 덮어쓴다.
    // 새로 열 때마다 토큰을 올려 옛 화면에서의 저장을 막는다.
    const myToken = ++ciViewToken;
    ciDate = getTodayStr();
    ciDatePicked = false;

    main.innerHTML = `
    <div class="card">
        <h3 style="margin:0 0 14px 0; border-bottom:3px double var(--ink); padding-bottom:6px;">케이지별 입력</h3>
        <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap;">
            <label for="ci-cohort-sel" style="font-weight:bold; color:var(--ink);">코호트</label>
            <select id="ci-cohort-sel" style="width:auto; min-width:130px; padding:8px; border-radius:2px; border:1px solid #C9C5B8;">
                <option>로딩 중...</option>
            </select>
            <label for="ci-date-sel" style="font-weight:bold; color:var(--ink); margin-left:6px;">작업일</label>
            <input type="date" id="ci-date-sel" value="${ciDate}" max="${getTodayStr()}"
                   onchange="ciSetDate(this.value)"
                   style="width:auto; padding:7px; border-radius:2px; border:1px solid #C9C5B8;">
            <button class="btn-small btn-blue" onclick="ciLoad(${myToken})">시작</button>
        </div>
        <div id="ci-date-note" style="font-size:0.8rem; color:var(--ink-soft); margin-top:7px;">
            오늘 기록하면 그대로 두세요. 어제 것을 지금 넣어야 하면 날짜를 바꾸면 됩니다.
        </div>
    </div>
    <div id="ci-body"></div>`;

    // 개체 ID가 담긴 클릭·입력을 위임으로 받는다 (ci-body는 화면을 열 때마다 새로 만들어진다)
    const bodyEl = document.getElementById('ci-body');
    bodyEl.addEventListener('click', ciOnClick);
    bodyEl.addEventListener('input', ciOnInput);
    bodyEl.addEventListener('change', ciOnChange);
    // 입력이 하나라도 생기면 '저장 안 함' 표시 + 임시 저장 (뒤로가기·창 닫힘 대비)
    bodyEl.addEventListener('input', ciMarkDirty);
    bodyEl.addEventListener('change', ciMarkDirty);

    const sel = document.getElementById('ci-cohort-sel');
    try {
        const rats = await getRatsWithCache();
        const nums = Array.from(new Set(rats.map(r => String(r.cohort)).filter(Boolean)))
            .sort((a, b) => Number(b) - Number(a));
        sel.innerHTML = nums.map(n => `<option value="${n}">코호트 ${n}</option>`).join('');
    } catch (e) { sel.innerHTML = '<option value="">불러오기 실패</option>'; }

    // 다른 화면이 특정 케이지를 열어 달라고 했으면 바로 거기로
    if (ciPending) { const p = ciPending; ciPending = null; await ciJumpTo(p.cohort, p.cageId, p.dead, myToken); }
}

// 특정 케이지로 바로 들어간다. 코호트가 다르면 목록부터 다시 읽는다.
// 사망 개체(dead)를 넘기면 그 개체의 사망 체크를 미리 켜 둔다 — 「사건 기록」의 사망은 이 길로만 온다.
// 사망을 잔량·체중과 같은 저장에 묶어야 마지막 구간이 남고 재실이 제때 닫힌다.
async function ciJumpTo(cohort, cageId, dead, token) {
    const sel = document.getElementById('ci-cohort-sel');
    if (!sel) return;
    if (String(ciCohort) !== String(cohort) || !ciCages.length) {
        sel.value = String(cohort);
        if (sel.value !== String(cohort)) return alert(`코호트 ${cohort}를 찾을 수 없습니다.`);
        await ciLoad(token !== undefined ? token : ciViewToken);
    }
    if (!cageId) return;
    if (!ciCages.some(c => String(c.id) === String(cageId))) {
        return alert('그 케이지는 지금 이 코호트 목록에 없습니다. (이미 비었거나 재실이 닫혔을 수 있습니다)');
    }
    ciOpen(cageId);
    (dead || []).forEach(id => { if (ciForm.rats && ciForm.rats[id]) ciForm.rats[id].dead = true; });
    if ((dead || []).length) ciRenderForm();
    window.scrollTo(0, 0);
}

// 작업일 변경. 이미 목록을 불러왔으면 그 날짜 기준으로 다시 읽는다.
function ciSetDate(val) {
    ciDate = val || getTodayStr();
    ciDatePicked = ciDate !== getTodayStr();   // 오늘을 고른 것은 '오늘 따라가기'와 같다
    const note = document.getElementById('ci-date-note');
    if (note) {
        note.innerHTML = ciIsBackdated()
            ? `<b style="color:#b45309;">${ciDate} 자로 기록합니다.</b> 시각은 그날의 지금 시각(${
                new Date().toTimeString().slice(0,5)})으로 들어갑니다.`
            : '오늘 기록하면 그대로 두세요. 어제 것을 지금 넣어야 하면 날짜를 바꾸면 됩니다.';
    }
    if (ciCohort) ciLoad(ciViewToken);
}

async function ciLoad(token) {
    if (token !== undefined && token !== ciViewToken) return;   // 옛 탭에서 온 호출
    const sel = document.getElementById('ci-cohort-sel');
    if (!sel || !sel.value) return alert('코호트를 먼저 선택하세요.');
    ciCohort = sel.value;
    // 화면을 켜둔 채 자정을 넘기면 작업일이 어제로 남아 어제 기록을 덮어썼다. 직접 고른 날짜가 아니면 오늘로.
    if (!ciDate || (!ciDatePicked && ciDate !== getTodayStr())) ciDate = getTodayStr();
    const dateEl = document.getElementById('ci-date-sel');
    if (dateEl) { dateEl.max = getTodayStr(); dateEl.value = ciDate; }
    ciCurrent = null; ciForm = {}; ciDoneToday = new Set();

    const body = document.getElementById('ci-body');
    body.innerHTML = '<div class="card">불러오는 중...</div>';

    try {
        const [cageSnap, houseSnap, rats, cfg] = await Promise.all([
            db.collection('cages').get(),
            db.collection('ratHousing').where('to', '==', null).get(),
            getRatsWithCache(true),   // 다른 기기에서 군 배정으로 개체번호가 바뀌면 5분 캐시에선 목록에서 사라진다
            getCohortConfig(ciCohort)
        ]);

        ciConfig = cfg;
        ciRats = rats.filter(r => String(r.cohort) === String(ciCohort));

        ciHousing = [];
        houseSnap.forEach(d => {
            const v = d.data();
            if (ciRats.some(r => r.ratId === v.ratId)) ciHousing.push(v);
        });

        // 끝난 재실까지 포함해서 받아둔다.
        // 구간 도중에 죽거나 옮겨간 경우를 animal_days에 정확히 반영하려면 필요하다.
        const allSnap = await db.collection('ratHousing').where('cohort', '==', String(ciCohort)).get();
        ciAllHousing = [];
        allSnap.forEach(d => ciAllHousing.push(d.data()));

        const usedCages = new Set(ciHousing.map(h => String(h.cageId)));
        ciCages = [];
        cageSnap.forEach(d => { if (usedCages.has(d.id)) ciCages.push(Object.assign({ id: d.id }, d.data())); });
        ciCages.sort((a, b) => Number(a.number) - Number(b.number));

        await ciLoadHistory();
        ciRenderList();
    } catch (e) {
        console.error(e);
        body.innerHTML = `<div class="card" style="color:red">불러오기 실패: ${e.message}</div>`;
    }
}

// 케이지별 직전 방문 + 최근 마리당 섭취량
// 마리당으로 기억해야 케이지를 합치거나 개체가 죽어도 예상치가 어긋나지 않는다.
// 금요일에 채운 물이 월요일까지 가는 구간은 마리당 섭취량이 평일 구간과 다르다.
// 그 값으로 다음 회차 농도를 정하면 어긋나므로 예상 섭취량 계산에서 뺀다.
// 기록 자체는 그대로 남는다 (계획서 9항).
// 주말 판정은 대시보드와 같은 값을 써야 하므로 global.js 로 옮겼다
const ciSpansWeekend = spansWeekend;

// 랫드는 야행성이라 밤에 몰아 마신다. 구간이 24시간의 배수에서 벗어나면
// 밤낮 비중이 치우쳐 '시간당 × 24' 로 낸 하루치가 부풀거나 줄어든다.
// 라운드를 매일 오후 2시쯤 도는 것을 전제로, 몇 시간까지는 그대로 쓴다.
function ciOffFrom24(hours) {
    if (!(hours > 0)) return 0;
    return Math.abs(hours - Math.max(1, Math.round(hours / 24)) * 24);
}
const CI_SPAN_TOL_H = 3;   // 24시간 배수에서 이만큼까지는 이번 구간을 그대로 쓴다
// 채우는 물이 예상 섭취의 이 일수를 넘으면 계산을 멈추고 손으로 받는다.
// 정상은 2.7~4.7일치다 (물 500~700, 고염식 마리당 74~91).
// 5로 잡으면 물 700 을 채울 때 마리당 70 미만이 전부 막혀 정상 케이지도 걸린다.
// 7이면 50 미만에서만 걸리는데, 그 정도로 안 마시는 케이지는 사람이 봐야 하는 게 맞다.
const CI_DAYS_CAP = 7;

// 마리당 물 섭취가 갑자기 튀면 현장에서 바로 되묻는다.
// 절대 상한(고정 80 mL)으로 잡던 첫 버전은 하루 만에 틀렸다 — 결찰 모델은
// 진행되면서 진짜로 마리당 100~330 mL 를 마신다 (9/3, 깔짚 전체가 젖는 다뇨로 확인).
// 그래서 '그 케이지의 최근 기록 대비 몇 배'로만 잡는다. 병으로 서서히 늘면
// 기준도 같이 올라가 안 걸리고, 하루아침에 배로 튀는 것(누수·엎어짐·오입력)만 걸린다.
// 절대 상한은 비교할 최근 기록이 아예 없을 때의 안전망으로만 쓴다.
const CI_PC_ABS_MAX = 80;    // mL/마리·일 — 기준 기록이 없을 때만
const CI_PC_JUMP = 2;        // 최근 평일 최대의 몇 배부터 의심하나

// 이번 구간의 마리당 물 섭취가 의심스러우면 이유를 돌려준다. 정상이면 null.
function ciWaterPcSuspect(c) {
    if (!c || c.tooShort || typeof c.waterPc !== 'number' || !(c.waterPc > 0)) return null;
    // 고염식 중단 직후 7일(전환 주)은 끊기 전 평일 중앙값과 비교한다. 끊은 뒤 최대(첫날 29 mL 같은 바닥값)와 비교하면
    // 정상 반등(29 → 60)에도 「2배 초과」가 떠서, 그걸 보고 「이상」을 누르면 그 값이 빠져 농도가 진하게 유지됐다 (2026-11-30 검토)
    const dw = ciDietWin[ciCurrent] || null;
    const base = (dw && dw.preMedian) ? Math.max(dw.preMedian, ciRecentPc[ciCurrent] || 0) : (ciRecentPc[ciCurrent] || null);
    if (base) {
        if (c.waterPc > base * CI_PC_JUMP)
            return { pc: c.waterPc, why: (dw && dw.preMedian)
                ? `고염식을 끊기 전 이 케이지 평일 중앙값(${base.toFixed(0)} mL)의 ${(c.waterPc / base).toFixed(1)}배입니다`
                : `최근 이 케이지 평일 최대(${base.toFixed(0)} mL)의 ${(c.waterPc / base).toFixed(1)}배입니다` };
        return null;
    }
    if (c.waterPc > CI_PC_ABS_MAX)
        return { pc: c.waterPc, why: `비교할 최근 기록이 없는데 통상 범위(~${CI_PC_ABS_MAX} mL)를 크게 넘습니다` };
    return null;
}

const ciRowSpansWeekend = rowSpansWeekend;

async function ciLoadHistory() {
    ciLastFeed = {}; ciPrevFeed = {}; ciRecentPc = {}; ciRecentPcAny = {}; ciWeighDates = {}; ciCageRows = {}; ciDietBase = {}; ciDietWin = {};
    ciTodayMeas = {}; ciTodayLogs = {}; ciPrevW = {}; ciLaterFeed = {};
    const todayStr = ciDate || getTodayStr();

    // 케이지별로 따로 조회하면 복합 인덱스가 필요하고 읽기 횟수도 많아진다.
    // 최근 며칠치를 한 번에 받아 화면에서 케이지별로 나눈다 (단일 필드 조회라 인덱스 불필요).
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 14);   // 대시보드와 같은 범위
    const cutoffStr = cutoff.toISOString().slice(0, 10);

    // 체중을 잰 날은 그날 케이지를 열었다는 뜻이고, 케이지를 열려면 물통을 뗀다.
    // 물 안 가는 날 체중은 「상태 & 체중 기록」으로 들어가 cageFeeding 행이 안 생기므로,
    // 탈착 횟수는 여기서 따로 세야 한다. (주말은 잰 기록이 없어 자동으로 0이 된다)
    const measSnap = await db.collection('measurements').where('date', '>=', cutoffStr).get();
    ciLatestW = latestWeights(measSnap.docs.map(d => d.data()));   // 조제 카드: 지금 있는 개체의 최근 체중 합
    // 체중 오타 검사의 기준. 작업일 당일 값은 빼야 오늘 잘못 넣은 2450 이 다시 열었을 때 기준이 되지 않는다
    ciPrevW = latestWeights(measSnap.docs.map(d => d.data()).filter(m => String(m.date || '').slice(0, 10) < todayStr));
    const weighByRat = {};
    measSnap.forEach(d => {
        const v = d.data();
        if (!v.weight || !v.date) return;
        const day = String(v.date).slice(0, 10);
        (weighByRat[v.ratId] = weighByRat[v.ratId] || new Set()).add(day);
        // 오늘 저장한 값은 케이지를 다시 열었을 때 그대로 되살린다
        if (day === todayStr) ciTodayMeas[v.ratId] = v.weight;
    });

    // 상태 점수도 같이 되살려야 '내가 넣은 게 맞나' 확인이 된다
    const logSnap = await db.collection('dailyLogs').where('date', '==', todayStr).get();
    logSnap.forEach(d => {
        const v = d.data();
        ciTodayLogs[v.ratId] = { scores: v.scores || {}, note: v.note || '' };
    });

    // 급여 기록은 체중보다 길게 받는다 — 부족분 장부·농도 상한이 28일을 본다 (global.js DOSE_HISTORY_DAYS).
    // 이 기록을 쓰는 다른 곳은 전부 '최근 몇 개'나 날짜 창으로 거르므로 길게 받아도 바뀌지 않는다.
    const feedCutoff = new Date();
    feedCutoff.setDate(feedCutoff.getDate() - DOSE_HISTORY_DAYS);
    const feedCutoffStr = feedCutoff.toISOString().slice(0, 10);
    const snap = await db.collection('cageFeeding').where('dateStr', '>=', feedCutoffStr).get();
    const byCage = {};
    snap.forEach(d => {
        const v = Object.assign({ id: d.id }, d.data());
        // 케이지 번호는 코호트가 바뀌면 다시 쓰인다(파일럿 13.5의 26~30번 → C14 Batch 5).
        // 번호로만 묶으면 옛 코호트의 마지막 채움이 새 첫 구간의 기준이 되어 섭취량·조제가 틀린다 (2026-10-26)
        if (String(v.cohort) !== String(ciCohort)) return;
        (byCage[String(v.cageId)] = byCage[String(v.cageId)] || []).push(v);
    });

    ciCages.forEach(cage => {
        // 이 케이지 개체들이 체중을 잰 날을 모아둔다 (개체가 여럿이면 합집합)
        const days = new Set();
        ciOccupants(cage.id).forEach(r => {
            (weighByRat[r.ratId] || new Set()).forEach(d => days.add(d));
        });
        ciWeighDates[cage.id] = days;

        const all = byCage[String(cage.id)];
        if (!all || !all.length) return;
        all.sort((a, b) => (b.at?.toMillis?.() || 0) - (a.at?.toMillis?.() || 0));
        // 소급 입력: 작업일보다 뒤의 기록은 기준·조제 계산에서 뺀다. 넣으면 미래 기록이 '직전 방문'이 되어
        // 구간이 음수가 되고 투약 장부가 앞날 것을 센다. 뒤 기록은 저장할 때 경고하려고만 남긴다.
        const rows = all.filter(r => !r.dateStr || r.dateStr <= todayStr);
        const later = all.filter(r => r.dateStr && r.dateStr > todayStr);
        if (later.length) ciLaterFeed[cage.id] = later[later.length - 1];
        if (!rows.length) return;

        ciCageRows[cage.id] = rows;
        ciLastFeed[cage.id] = rows[0];
        // 오늘 기록을 다시 여는 경우, 섭취량은 '오늘 이전 마지막 기록'과 비교해야 한다.
        // 오늘 자신과 비교하면 몇 분짜리 구간이 되어 계산이 통째로 빠지고,
        // 덮어쓰기 시 낡은 파생값이 남는다.
        const prevRow = rows.find(r => r.dateStr !== todayStr);
        if (prevRow) ciPrevFeed[cage.id] = prevRow;
        if (rows[0].dateStr === todayStr) ciDoneToday.add(String(cage.id));

        // 예상 섭취량은 '마리당'으로 기억 → 합치거나 죽어도 어긋나지 않음.
        // 대시보드와 같은 값을 써야 '오늘 만들 원액'이 두 곳에서 갈리지 않는다.
        const winOpt = { windowDays: (ciConfig && ciConfig.housing && Number(ciConfig.housing.doseWindowDays)) || 0,
                         today: todayStr };
        // 고염식을 끊은 케이지(C14 G3)는 끊은 뒤 구간만 기준으로 (global.js doseBaseRows)
        // 작업일 당일 기록(다시 여는 경우)은 빼야 재저장 때 첫 저장과 같은 기준으로 계산된다 — 자기 자신과 비교하지 않게
        const base = doseBaseRows(rows.filter(r => r.dateStr !== todayStr), ciConfig, ciOccupants(cage.id), todayStr);
        ciDietBase[cage.id] = base;
        ciDietWin[cage.id] = doseDietWindow(rows.filter(r => r.dateStr !== todayStr), ciConfig, ciOccupants(cage.id), todayStr);
        const weekday = recentWaterPc(base.rows, winOpt);
        const any = recentWaterPc(base.rows, Object.assign({ includeWeekend: true }, winOpt));
        if (weekday !== null) ciRecentPc[cage.id] = weekday;
        if (any !== null) ciRecentPcAny[cage.id] = any;
    });
}

// ---------- 케이지 목록 ----------
function ciRenderList() {
    const body = document.getElementById('ci-body');
    if (!ciCages.length) {
        body.innerHTML = `<div class="card" style="color:var(--ink-soft);">
            이 코호트의 쥐가 배정된 케이지가 없습니다. <b>케이지 현황</b>에서 먼저 배정해주세요.</div>`;
        return;
    }

    const done = ciCages.filter(c => ciDoneToday.has(String(c.id))).length;
    const states = {};
    ciCages.forEach(c => { states[c.id] = ciCageDoseState(c.id); });

    body.innerHTML = `
    ${ciLastSavedBanner()}
    ${ciPrepPreviewCard()}
    ${ciWeekendOutlookLine()}
    ${ciDoseAlertBanner(states)}
    <div class="card">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px; border-bottom:3px double var(--ink); padding-bottom:6px;">
            <h4 style="margin:0; color:var(--ink);">오늘 진행</h4>
            <div style="display:flex; align-items:center; gap:10px;">
                ${done ? `<button class="btn-small btn-blue" onclick="ciShowPrepSheet()">조제 지시 (${done})</button>` : ''}
                <b class="mono" style="color:${done === ciCages.length ? 'var(--approve)' : 'var(--ink)'};">${done} / ${ciCages.length}</b>
            </div>
        </div>
        <div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(120px,1fr)); gap:8px;">
            ${ciCages.map(c => {
                const isDone = ciDoneToday.has(String(c.id));
                const n = ciOccupants(c.id).length;
                const gk = cageGroupKey(ciOccupants(c.id), c);   // 배정 뒤에만 표시 (G0 = 전부 같아서 정보가 없다)
                const st = states[c.id];
                // 오늘 특이사항 (사료 교체·투약 시작·BP/MR·주말 물). 참고용(ink)은 목록에선 뺀다
                const todays = cageTodayItems(c, ciOccupants(c.id), ciConfig, ciCageRows[c.id] || [], ciDate || getTodayStr())
                    .filter(i => i.face !== 'ink');
                // 오늘 시작이거나 날짜가 비어 있으면 테두리로 눈에 띄게 한다
                const urgent = st && (st.key === 'nodate' || st.today);
                return `<button data-ci-open="${ciEsc(c.id)}" class="db-tap"
                    style="padding:10px 6px; border-radius:2px; cursor:pointer; font-size:0.95rem; line-height:1.35;
                           border:${urgent ? '2px' : '1px'} solid ${urgent ? st.color : (isDone ? 'var(--approve)' : 'var(--rule)')};
                           background:${isDone ? 'var(--stock-green-soft)' : 'var(--sheet)'}; color:${isDone ? 'var(--approve)' : 'var(--ink)'};">
                    <b class="mono">${ciEsc(c.number)}번</b>${gk && gk !== 'G0' ? ` <span class="mono" style="font-size:0.78rem; font-weight:700;">${ciEsc(gk)}</span>` : ''}<br>
                    <span style="font-size:0.75rem;">${isDone ? '입력 완료' : n + '마리'}</span>
                    ${st ? `<br><span style="display:inline-block; margin-top:3px;
                                 font-size:0.68rem; font-weight:bold; color:${st.color};">
                        ${st.label}${st.partial ? ' ⚠' : ''}</span>` : ''}
                    ${todays.length ? `<br><span style="display:inline-block; margin-top:3px; font-size:0.68rem; font-weight:bold;
                                 color:${todays.some(i => i.face === 'pink') ? 'var(--stamp)' : todays.some(i => i.face === 'green') ? 'var(--approve)' : '#7A5C00'};">
                        ${todays.map(i => ciEsc(i.text.split(' — ')[0])).join(' · ')}</span>` : ''}
                </button>`;
            }).join('')}
        </div>
    </div>
    ${done === ciCages.length ? `
    <div class="card" style="background:var(--stock-green-soft); border:1px solid var(--approve);">
        <b class="stamp-in" style="display:inline-block; color:var(--approve); border:2px solid var(--approve); padding:2px 9px; border-radius:2px;">오늘 입력이 모두 끝났습니다.</b>
    </div>` : ''}`;

    // 창이 닫혀 저장 못 한 입력이 남아 있으면 목록 맨 위에서 이어서 하게 한다
    const d = ciDraftFor();
    const dc = d && ciCages.find(c => String(c.id) === String(d.cageId));
    if (dc) body.insertAdjacentHTML('afterbegin', `
    <div class="card" style="background:var(--stock-canary-soft); border:1px solid #E3C55C; color:#6B571C; display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
        <div style="flex:1; min-width:180px;"><b>${ciEsc(dc.number)}번 케이지에 저장 못 한 입력이 있습니다</b>
            <span class="mono" style="font-size:0.8rem;">(${ciDraftTime(d)} 입력)</span></div>
        <button type="button" class="btn-small" onclick="ciDraftResume('${ciEsc(dc.id)}')" style="background:var(--ink); color:var(--paper);">이어서 하기</button>
    </div>`);
}

// ---------- 주말 물 예보 ----------
// 제일 큰 물통으로 며칠 버티는지. 조제 카드와 같은 계산(global.js 공용).
// 목·금에만 띄운다. 평일에는 대시보드 '마를 수 있음'(실제 잔량 기준)이 같은 판정을
// 더 정확히 하므로 중복이 된다. 목·금은 "다 채워도 주말을 넘기나"라 질문이 다르다.
// 연휴 앞날(다음 출근까지 3일 이상)도 띄운다 — 12/24 목 · 2/5 금처럼 4~5일 버텨야 하는 날 (global.js labNextVisitGap)
function ciWeekendOutlookLine() {
    const today = ciDate || getTodayStr();
    const list = [];
    ciCages.forEach(cage => {
        const o = weekendWaterOutlook(ciCageRows[cage.id], ciOccupants(cage.id).length, ciConfig && ciConfig.housing, today);
        if (o) list.push({ number: cage.number, days: o.days, fill: o.fill, short: o.short, need: Number(o.need) || 3 });
    });
    if (!list.length) return '';
    list.sort((a, b) => a.days - b.days);
    const short = list.filter(x => x.short);
    const wd = new Date(today + 'T00:00:00').getDay();
    const eve = typeof labNextVisitGap === 'function' && labNextVisitGap(today) >= 3;
    if (wd !== 4 && wd !== 5 && !eve) return '';
    const fill = list[0].fill;
    const need = list[0].need;
    const cell = x => `<span class="mono" style="display:inline-block; padding:2px 8px; background:var(--sheet);
        border:1px solid var(--ink); border-radius:2px; font-size:0.8rem; font-weight:600; color:#7A5C00;">${ciEsc(x.number)}번 ${x.days.toFixed(1)}일</span>`;
    return `
    <div style="padding:8px 2px 10px; margin-bottom:10px; border-bottom:1px solid var(--rule); font-size:0.82rem; color:var(--ink-soft);
                display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
        <b style="color:var(--ink);">주말 물</b>
        ${short.length
            ? short.map(cell).join('') + `<span><span class="mono">${fill}</span> mL로 <span class="mono">${need}</span>일을 못 넘깁니다 · 최근 평일 섭취 기준</span>`
            : `<span><span class="mono">${fill}</span> mL면 전 케이지 <span class="mono">${need}</span>일 이상 (최소 <span class="mono">${list[0].days.toFixed(1)}</span>일)</span>`}
    </div>`;
}

// ---------- 오늘 조제량 미리보기 ----------
// 사육실에 가기 전 벤치에서 만들어야 하므로, 라운드를 돌기 전에 필요량을 알아야 한다.
// 지난 라운드의 체중(sumBW)과 마리당 섭취량으로 추정한다. 정확할 수는 없으니 여유를 얹는다.
function ciPrepPlan() {
    const items = [];
    let stock = null;
    const today = ciDate || getTodayStr();

    ciCages.forEach(cage => {
        if (ciDoneToday.has(String(cage.id))) return;      // 이미 넣은 케이지는 뺀다
        const st = ciCageDoseState(cage.id);
        if (!st || st.key !== 'on') return;

        stock = Number(st.rule.stockConc) || stock;
        // 계수 계산은 대시보드와 같은 함수 하나로 (global.js prepCoefFor).
        // 예전엔 여기만 부족분 보정·농도 상한 없이 목표 그대로 계산해서 대시보드보다 적게 나왔다.
        const c = prepCoefFor({ rule: st.rule, cfg: ciConfig, occ: ciOccupants(cage.id),
                                rows: ciCageRows[cage.id] || [], bw: prepCageBW(ciOccupants(cage.id), ciLastFeed[cage.id], ciLatestW), today });
        items.push(Object.assign({ number: cage.number }, c));
    });
    return { items, stock };
}

// 내일 투약을 시작하는 케이지 (C14: 화요일 결찰 케이지는 월요일 배정 다음 날 시작).
// 오늘 원액을 만들 때 내일 몫까지 같이 만들지 고를 수 있게 양만 보여 준다. 계산은 내일 날짜 기준 같은 함수.
function ciPrepTomorrow() {
    const items = [];
    const tm = ciShiftDate(ciDate || getTodayStr(), 1);
    ciCages.forEach(cage => {
        const st = ciCageDoseState(cage.id);
        if (!st || st.key !== 'before') return;
        const occ = ciOccupants(cage.id);
        const ds = occ.map(r => ciDaysFromStart(r, st.rule)).filter(v => v !== null);
        if (!ds.length || Math.max(...ds) !== -1) return;
        const c = prepCoefFor({ rule: st.rule, cfg: ciConfig, occ, rows: ciCageRows[cage.id] || [],
                                bw: prepCageBW(occ, ciLastFeed[cage.id], ciLatestW), today: tm });
        items.push(Object.assign({ number: cage.number }, c));
    });
    return items;
}

function ciPrepPreviewCard() {
    const { items, stock } = ciPrepPlan();
    const plan = prepPlans(items, stock, ciConfig && ciConfig.housing);
    if (!plan) return '';
    const tmItems = ciPrepTomorrow();
    const both = tmItems.length ? prepPlans(items.concat(tmItems), stock, ciConfig && ciConfig.housing) : null;
    const bothFor = f => both && both.plans.find(p => p.fill === f);
    const { known, unknown } = plan;
    const rows = items;
    const need = f => { const x = plan.plans.find(p => p.fill === f); return { cc: x.needCc, make: x.makeCc }; };
    const list = plan.fills;

    return `
    <div class="card" style="background:var(--ink); color:var(--paper); border-color:var(--ink); padding:14px 16px;">
        <div style="font-size:0.72rem; letter-spacing:0.14em; font-weight:700; opacity:0.8;">조제 지시 · 사육실 가기 전 · 오늘 만들 원액</div>
        ${list.map(f => {
            const n = need(f);
            return `<div style="display:flex; flex-wrap:wrap; align-items:baseline; column-gap:10px; row-gap:2px; margin:8px 0; border-bottom:1px solid rgba(250,249,245,0.18); padding-bottom:8px;">
                <span style="font-size:0.9rem; opacity:0.85; min-width:110px;">물 <span class="mono">${f}</span> mL 채우면</span>
                <b class="mono" style="font-size:1.3rem; color:var(--stock-canary); white-space:nowrap;">가루 ${(n.make * stock / 1000).toFixed(1)} g</b>
                <span style="font-size:0.85rem; opacity:0.9;">· 총 <span class="mono">${n.make}</span> mL 눈금까지</span>
                ${bothFor(f) ? `<span style="flex-basis:100%; font-size:0.78rem; opacity:0.8;">내일 시작 케이지 몫까지 같이 만들면 → 가루
                    <span class="mono">${(bothFor(f).makeCc * stock / 1000).toFixed(1)}</span> g · 총 <span class="mono">${bothFor(f).makeCc}</span> mL</span>` : ''}
            </div>`;
        }).join('')}
        <div style="font-size:0.78rem; opacity:0.9; margin-top:6px;">
            투약 케이지 <span class="mono">${rows.length}</span>개 · 원액 <span class="mono">${stock}</span> mg/mL · 30% 여유 포함
            ${unknown.length ? ` · ${unknown.length}개(${unknown.map(u => ciEsc(u.number) + '번').join(', ')})는 기록이 없거나 최근 섭취가 비정상이라 평균으로 추정` : ''}
            ${tmItems.length ? `<br>「내일 시작 케이지 몫까지」 = 내일 시작하는 <span class="mono">${tmItems.map(t => ciEsc(t.number) + '번').join(', ')}</span>을 오늘 같이 만들 때 (그 케이지도 같은 양을 채운다고 보고)` : ''}
        </div>
        <div style="font-size:0.73rem; opacity:0.72; margin-top:5px;">
            오늘 물을 얼마나 채울지에 따라 골라서 만드세요. 주말·연휴 앞이면 많이 채웁니다.
            물에 녹이는 게 아니라 가루를 넣고 눈금까지 채웁니다.
        </div>
    </div>`;
}

// 목록 맨 위에 오늘 챙겨야 할 것만 모아 띄운다.
// 케이지를 하나씩 열어봐야 알 수 있으면 놓치기 쉬운 것들이다.
function ciDoseAlertBanner(states) {
    const pick = fn => ciCages.filter(c => states[c.id] && fn(states[c.id]))
                              .map(c => ciEsc(c.number) + '번');
    const noDate = pick(s => s.key === 'nodate' || s.noDateMixed);
    const today  = pick(s => s.today);
    const soon   = pick(s => s.soon);

    if (!noDate.length && !today.length && !soon.length) return '';

    const row = (color, bg, bd, title, list, desc) => !list.length ? '' : `
        <div style="padding:9px 11px; border-radius:2px; background:${bg}; border:1px solid ${bd}; margin-bottom:6px;">
            <b style="color:${color}; font-size:0.88rem;">${title} · <span class="mono">${list.join(', ')}</span></b>
            <div style="font-size:0.76rem; color:${color}; opacity:0.88; margin-top:2px;">${desc}</div>
        </div>`;

    return `
    <div class="card" style="padding:12px 13px;">
        <div style="font-size:0.72rem; letter-spacing:0.14em; font-weight:700; color:var(--ink-soft); margin-bottom:7px;">투약 알림</div>
        ${row('#7C2A30', 'var(--stock-pink-soft)', 'var(--stock-pink)', '기준 날짜 없음', noDate,
              '수술일이 비어 있어 투약이 시작되지 않습니다. 날짜를 먼저 넣으세요.')}
        ${row('var(--ink)', 'var(--stock-blue-soft)', 'var(--ink-blue)', '오늘 투약 시작', today,
              '오늘부터 물에 원액을 넣습니다.')}
        ${row('#6B571C', 'var(--stock-canary-soft)', '#E3C55C', '곧 시작', soon,
              '3일 이내에 시작합니다. 원액을 미리 준비하세요.')}
    </div>`;
}

// 방금 끝낸 케이지의 조제 지시. 다음 케이지를 입력하는 동안에도 계속 떠 있어야
// 바로 다음 작업으로 넘어갈 수 있다.
function ciLastSavedBanner() {
    if (!ciLastSaved) return '';
    const s = ciLastSaved;
    return `
    <div class="card" style="background:var(--ink); color:var(--paper); border-color:var(--ink); padding:14px 16px;">
        <div style="font-size:0.72rem; letter-spacing:0.14em; font-weight:700; opacity:0.8;">방금 완료</div>
        <div class="mono stamp-in" style="font-size:1.3rem; font-weight:bold; margin:5px 0;">
            ${ciEsc(s.number)}번 · 물 ${s.water} mL${s.cc ? ` + 원액 <span style="color:var(--stock-canary);">${s.cc.toFixed(1)} cc</span>` : ''}
        </div>
        <div style="font-size:0.8rem; opacity:0.85;">
            사료 <span class="mono">${s.food}</span> g${s.cc ? ` · 원액 <span class="mono">${s.stock}</span> mg/mL` : ' · 원액 없음'}
        </div>
        ${s.stamped ? `<div style="font-size:0.8rem; margin-top:4px; color:var(--stock-canary);">개체 날짜 자동 기록 · ${ciEsc(s.stamped)}</div>` : ''}
        ${s.blood ? `<div style="font-size:0.8rem; margin-top:4px; color:var(--stock-canary);">채혈 <span class="mono">${s.blood}</span>마리 기록 · 결과값은 개체 상세에서</div>` : ''}
        <button class="btn-small" onclick="ciLastSaved=null; ciCurrent ? ciRenderForm() : ciRenderList();"
                style="background:rgba(255,255,255,0.2); color:#fff; margin-top:8px; padding:3px 10px; font-size:0.75rem;">닫기</button>
    </div>`;
}

// 번호 오름차순으로 돌려준다. 재실 기록이 읽힌 순서(배정한 순서)를 그대로 쓰면
// 화면에서 개체가 뒤죽박죽 나와 체중을 잘못된 칸에 넣기 쉽다.
// 정렬 키는 ratId 문자열이 아니라 num(숫자)이다 — 군이 다르면 문자열 순서가 어긋난다.
function ciOccupants(cageId) {
    return ciHousing.filter(h => String(h.cageId) === String(cageId))
        .map(h => ciRats.find(r => r.ratId === h.ratId))
        .filter(r => r && r.status !== '사망')
        .sort((a, b) => (Number(a.num) || 0) - (Number(b.num) || 0)
                     || String(a.ratId).localeCompare(String(b.ratId)));
}

// 섭취량 계산의 비교 기준 기록.
// 최신 기록이 오늘 것이면(재입력) 오늘 이전 기록을 쓴다 — 오늘 방문을 '교체'하는 의미.
function ciBaseline(cageId) {
    const last = ciLastFeed[cageId];
    if (last && last.dateStr === (ciDate || getTodayStr())) return ciPrevFeed[cageId] || null;
    return last || null;
}

// ---------- 입력 폼 ----------
function ciOpen(cageId) {
    const cage = ciCages.find(c => String(c.id) === String(cageId));
    if (!cage) {   // 다른 곳에서 케이지가 삭제되었거나 목록이 낡은 경우
        alert('해당 케이지를 찾을 수 없습니다. 목록을 새로 불러옵니다.');
        ciCurrent = null;
        ciLoad();
        return;
    }
    ciCurrent = String(cageId);
    const h = (ciConfig && ciConfig.housing) || {};
    const last = ciLastFeed[ciCurrent];

    ciForm = {
        waterRemaining: '', foodRemaining: '',
        waterGiven: last ? (last.waterGiven ?? h.waterFill ?? 600) : (h.waterFill ?? 600),
        // 사료는 매번 설정값으로 리셋한다. 직전 기록을 물려받으면 251.1 같은 실측값이
        // 다음 회차 기본값으로 흘러가 케이지마다 제각각이 된다.
        foodGiven: h.foodFill ?? 250,
        bottleCount: last ? (last.bottleCount ?? h.bottleCount ?? 1) : (h.bottleCount ?? 1),
        note: '', flags: [], noWater: false, noFood: false, waterScale: '',
        waterTime: '',              // MR일: 내려가기 전에 물통을 잰 시각 (HH:MM). 비면 MR 전 측정 없음
        fillScale: '',              // 물 채운 통 무게(원액 넣기 전). 여기서 부피를 구한다
        handlings: '',              // 비우면 체중 잰 날 기준으로 자동
        manualPc: '',               // 쓸 만한 섭취 기록이 없을 때 손으로 넣는 예상 섭취량
        // 물을 가는 날 = 새 통을 거는 날 (사용자 2026-11-09: 물통을 갈았다 = 물을 채웠다).
        // 그래서 700 · 1000 가리지 않고 새로 거는 통의 빈 무게를 2단계에서 매번 받는다.
        // 비어 있으면 등록된 값(700 = 이 자리 · 1000 = 코호트 설정)으로 빼고, 저장할 때 한 번 묻는다.
        newTare: '',
        // 오늘 걸 물통 크기. 평소엔 700 통, 주말·연휴처럼 오래 버텨야 할 때만 1000 통을 고른다.
        // 그래서 직전 기록을 물려받지 않고 늘 700에서 시작한다 (금요일 1000이 월요일로 넘어오면 틀린다).
        bottleSize: CI_BOTTLE_STD,
        rats: {}
    };
    ciOccupants(cageId).forEach(r => ciEnsureRatForm(r.ratId));

    // 오늘 이 케이지의 특이사항 (global.js cageTodayItems). 처치 예정일이면 표시를 미리 켠다 —
    // 빼먹으면 반동값이 농도 기준 최댓값에 걸쇠로 걸린다. 오늘 저장한 기록을 다시 여는 경우는 그때 표시를 따른다.
    const todayStr = ciDate || getTodayStr();
    ciForm._today = cageTodayItems(cage, ciOccupants(cageId), ciConfig, ciCageRows[ciCurrent] || [], todayStr);
    ciForm._autoFlags = [];
    if (!(last && last.dateStr === todayStr)) {
        const kinds = new Set(ciForm._today.map(i => i.kind));
        const auto = kinds.has('mr') ? '처치일' : kinds.has('bp') ? 'BP일' : kinds.has('surgery') ? '수술일' : null;
        if (auto) { ciForm.flags.push(auto); ciForm._autoFlags.push(auto); }
    }

    // 오늘 이미 저장한 케이지면 그때 넣은 값을 그대로 되살린다.
    // '입력 완료'만 뜨고 값을 다시 볼 수 없어, 물·사료처럼 개체 상세로도 확인이
    // 안 되는 항목은 제대로 들어갔는지 확인할 길이 아예 없었다.
    if (last && last.dateStr === (ciDate || getTodayStr())) ciRestoreToday(last);
    // 오늘 이 화면에서 저장한 채혈 줄이 있으면 「채혈」을 켠 채로 되살린다 (지우려면 끄고 다시 저장)
    ciOccupants(cageId).forEach(r => {
        const b = ciBloodRowOf(r, todayStr);
        if (!b) return;
        Object.assign(ciEnsureRatForm(r.ratId), { blood: true, bloodTime: b.time || '', bloodTube: b.tube || '', _bloodSaved: true });
    });

    // 이 케이지에 저장 못 하고 남은 임시 입력이 있으면 맨 위에서 묻는다 (ciDraftRestore)
    ciForm._draftOffer = ciDraftFor(cageId);

    ciRenderForm();
}

// 오늘 저장된 기록 → 입력 폼. 저장할 때 쓴 값만 되살리고, 저장 시점에 자동으로
// 붙는 값(재실변동·사망발생 플래그, 파생 계산값)은 되살리지 않는다 — 다시 저장하면 또 붙는다.
function ciRestoreToday(row) {
    const num = v => (v === null || v === undefined) ? '' : String(v);

    ciForm.waterScale     = num(row.waterScale);
    ciForm.waterRemaining = num(row.waterRemaining);
    ciForm.foodRemaining  = num(row.foodRemaining);
    ciForm.fillScale      = num(row.fillScale);
    // waterGiven 은 원액까지 더한 값이라, 물만 담은 fillWater 를 쓴다
    ciForm.waterGiven     = Number(row.fillWater ?? row.waterGiven) || 0;
    ciForm.foodGiven      = Number(row.foodGiven) || ciForm.foodGiven;
    ciForm.bottleCount    = Number(row.bottleCount) || 1;
    // 옛 기록은 noRefill 하나로 물·사료를 묶어 저장했다
    ciForm.noWater        = row.noWater !== undefined ? !!row.noWater : !!row.noRefill;
    ciForm.noFood         = row.noFood  !== undefined ? !!row.noFood  : !!row.noRefill;
    ciForm.note           = row.note || '';
    ciForm.handlings      = row.handlings ? String(row.handlings) : '';
    ciForm.manualPc       = row.manualPerCapita ? String(row.manualPerCapita) : '';
    // 「MR일」 = MR 전 물을 재 두고 저장한 처치일. 폼에서는 처치일(MR 촬영) 체크로 되살린다
    ciForm.flags          = (row.flags || []).map(f => f === 'MR일' ? '처치일' : f)
                                             .filter(f => ['이상', '처치일', '수술일', 'BP일'].includes(f));
    ciForm.waterTime      = (row.waterAt && row.waterAt.toDate)
        ? row.waterAt.toDate().toTimeString().slice(0, 5) : '';

    // 새 통 빈 무게: 지금 방식은 newBottleTare 에 남는다. 예전 1000 통 기록은 fillBottleTare 에만 있다.
    if (!ciForm.noWater) {
        if (Number(row.newBottleTare) > 0) ciForm.newTare = String(row.newBottleTare);
        else if (ciIsBig(row) && Number(row.fillBottleTare) > 0) ciForm.newTare = String(row.fillBottleTare);
    }
    // 통을 간 날은 자리에 등록된 무게가 이미 새 통으로 바뀌어 있다.
    // 잔량은 그날 쓴 옛 통 무게로 계산해야 하므로 그 값을 그대로 물려준다.
    if (Number(row.bottleTare) > 0) ciForm._tareOverride = Number(row.bottleTare);
    ciForm.bottleSize = ciIsBig(row) ? CI_BOTTLE_BIG : CI_BOTTLE_STD;
    // 그때 저장한 행. 채운 물을 안 바꾸고 다시 저장하면 이미 넣은 원액(doseCc)을 그대로 둔다 (ciUpdateDose)
    ciForm._savedRow = row;
    // 저울 없이 채운 양을 직접 넣었던 기록이면 그 값이 곧 채운 양이다 — 다시 묻거나 '계산 대기'로 막지 않는다
    if (!ciForm.noWater && (row.fillScale === null || row.fillScale === undefined) && Number(row.fillWater) > 0)
        ciForm._fillManual = true;

    ciOccupants(ciCurrent).forEach(r => {
        const f = ciEnsureRatForm(r.ratId);
        if (ciTodayMeas[r.ratId] !== undefined) f.weight = String(ciTodayMeas[r.ratId]);
        const lg = ciTodayLogs[r.ratId];
        if (lg) {
            f.act = Number(lg.scores.activity) || 0;
            f.fur = Number(lg.scores.fur) || 0;
            f.eye = Number(lg.scores.eye) || 0;
            f.note = lg.note || '';
        }
    });
    ciForm._restored = true;
}

// 오늘 이 케이지에서 할 일 (ciOpen 에서 계산). 스톡 컬러는 칩이 아니라 면 — soft 배경 + 진한 테두리 + 그 면의 어두운 잉크
const CI_TODAY_FACE = {
    green:  'background:var(--stock-green-soft); border:1px solid var(--approve); color:var(--approve);',
    canary: 'background:var(--stock-canary-soft); border:1px solid #E3C55C; color:#6B571C;',
    pink:   'background:var(--stock-pink-soft); border:1px solid var(--stock-pink); color:#7C2A30;',
    ink:    'background:var(--sheet); border:1px solid var(--rule); color:var(--ink-soft);'
};
// 군 · 사료 · 물을 원장 3행으로. 군 배정 전 전환일이면(unassigned) 보여 주지 않는다 — G0 기준 사료가 뜨면 틀린 포대를 넣는다.
function ciRegimenRows(items) {
    if (items.some(i => i.kind === 'unassigned')) return '';
    const cage = ciCages.find(c => String(c.id) === ciCurrent);
    const rg = cageRegimen(cage, ciOccupants(ciCurrent), ciConfig, ciDate || getTodayStr());
    if (!rg) return '';
    const row = (label, value, note, face) => `
        <div style="display:flex; align-items:baseline; gap:10px; padding:7px 8px; border-bottom:1px solid var(--rule); ${face || ''}">
            <span style="min-width:2.6em; font-size:0.72rem; font-weight:700; letter-spacing:0.1em; opacity:0.8;">${label}</span>
            <span style="flex:1; font-size:0.95rem; font-weight:700;">${value}${note ? `<div style="font-size:0.75rem; font-weight:600; margin-top:1px;">${note}</div>` : ''}</span>
        </div>`;
    const f = rg.food;
    const foodNote = f.changedToday ? '오늘 교체 — 이 사료로 바꾸고 물까지 통째로 간다'
                   : f.nextNames ? `<span style="color:#7A5C00;">내일부터 → ${f.nextNames.map(ciEsc).join(' + ')}</span>` : '';
    const w = rg.water;
    return `
    <div style="border-top:2px solid var(--ink); margin-bottom:8px;">
        ${row('군', `<span class="mono">${ciEsc(rg.gkey)}</span>${rg.gname ? ' · ' + ciEsc(rg.gname) : ''}`, '', 'color:var(--ink);')}
        ${row('사료', f.names.map(ciEsc).join(' + '), foodNote,
              f.changedToday ? CI_TODAY_FACE.green : 'color:var(--ink);')}
        ${row('물', ciEsc(w.text), w.sub ? (w.on ? ciEsc(w.sub) : `<span style="color:#7A5C00;">${ciEsc(w.sub)}</span>`) : '',
              w.on && w.sub === '오늘 시작' ? CI_TODAY_FACE.green : w.on ? 'color:var(--approve);' : 'color:var(--ink-soft);')}
    </div>`;
}
function ciTodayCard() {
    const items = ciForm._today || [];
    const regimen = ciRegimenRows(items);
    if (!items.length && !regimen) return '';
    const auto = ciForm._autoFlags || [];
    // 사료 교체일에 「물 안 감」이면 투약 시작이 사료와 어긋난다 — 저장 때도 한 번 더 묻는다
    const foodNoWater = items.some(i => i.kind === 'food') && ciForm.noWater;
    return `
    <div class="card" style="padding-top:10px; padding-bottom:10px;">
        <div class="mono" style="font-size:0.72rem; letter-spacing:0.1em; color:var(--ink); font-weight:700; margin-bottom:6px;">오늘 이 케이지</div>
        ${regimen}
        ${items.filter(i => !(regimen && (i.kind === 'food' || i.kind === 'soon'))).map(i => `<span style="display:inline-block; padding:2px 8px; margin:2px 4px 2px 0; border-radius:2px; font-size:0.8rem; font-weight:600; ${CI_TODAY_FACE[i.face] || CI_TODAY_FACE.ink}">${ciEsc(i.text)}</span>`).join('')}
        ${auto.length ? `<div style="font-size:0.77rem; color:var(--ink-soft); margin-top:4px;">
            「${auto.map(ciEsc).join('·')}」 표시를 미리 켜 두었습니다. 실제로 안 했으면 아래 1단계에서 끄세요.</div>` : ''}
        ${foodNoWater ? `<div style="margin-top:6px; padding:6px 9px; border-radius:2px; background:var(--stock-pink-soft); border:1px solid var(--stock-pink); color:#7C2A30; font-size:0.8rem;">
            <b>사료를 바꾸는 날은 물도 같이 갈아야 합니다.</b> 투약 시작이 사료 시작과 같은 날이어야 하는 규칙입니다 — 「물 안 감」을 끄세요.</div>` : ''}
    </div>`;
}

// MR일 1단계 (2026-11-30 사용자). MR은 늘 월요일이라 금→월 사흘치가 이 구간에 걸린다.
// MR실을 오간 물통은 흔들리고 흘러 그때 잰 잔량은 쓸 수 없지만, 내려가기 전에 재 두면 금→월 아침 구간은 멀쩡하다.
// 그래서 물은 '내려가기 전 무게 + 그 시각'까지, 사료는 지금 잰 잔량으로 구간을 따로 잡는다 (ciComputeIntake).
// 둘 다 비우면 예전처럼 이 구간은 계산에서 빠진다.
function ciMrBlock(tare, tareIsOwn, lastBig) {
    const lab = 'width:52px; font-size:0.9rem; color:var(--ink-soft);';
    const unit = 'font-size:0.85rem; color:var(--ink-soft); width:52px;';
    const water = tare > 0 ? `
        <div style="display:flex; align-items:center; gap:10px; margin-bottom:4px;">
            <span style="${lab}">물</span>
            <input type="number" inputmode="decimal" id="ci-ws" value="${ciEsc(ciForm.waterScale)}"
                   oninput="ciSetScale(this.value)" placeholder="내려가기 전 물통째" aria-label="MR 내려가기 전 물통째 무게 (그램)"
                   style="flex:1; height:44px; font-size:1.05rem;">
            <span style="${unit}">g 통째</span>
        </div>
        <div style="font-size:0.8rem; color:${tareIsOwn ? 'var(--ink-soft)' : 'var(--stamp)'}; margin:0 0 8px 62px;">
            ${lastBig ? '<b>1000 통</b> ' : ''}빈 통 <span class="mono">${tare}</span> g 제외 → 물 <b id="ci-ws-out" class="mono">${ciForm.waterRemaining === '' ? '-' : ciForm.waterRemaining} g</b>
            ${tareIsOwn ? '' : '<br>이 자리의 물통 무게가 등록되지 않아 <b>코호트 기본값</b>을 씁니다.'}
        </div>` : `
        <div style="display:flex; align-items:center; gap:10px; margin-bottom:8px;">
            <span style="${lab}">물</span>
            <input type="number" inputmode="decimal" id="ci-wr" value="${ciEsc(ciForm.waterRemaining)}"
                   oninput="ciSet('waterRemaining', this.value)" placeholder="내려가기 전 잔량" aria-label="MR 내려가기 전 물 잔량 (그램)"
                   style="flex:1; height:44px; font-size:1.05rem;">
            <span style="${unit}">g 잔량</span>
        </div>`;
    return `
        <div style="font-size:0.8rem; color:var(--ink-soft); margin-bottom:8px;">
            물은 <b>MR실에 내려가기 전에 잰 값과 그 시각</b>, 사료는 <b>지금 잰 잔량</b>을 넣습니다.
            안 쟀으면 비워 두세요 — 이 구간만 계산에서 빠집니다.
        </div>
        ${water}
        <div style="display:flex; align-items:center; gap:10px; margin-bottom:10px;">
            <span style="${lab}">잰 시각</span>
            <input type="time" id="ci-wt" value="${ciEsc(ciForm.waterTime)}"
                   oninput="ciSet('waterTime', this.value)" aria-label="MR 내려가기 전 물통을 잰 시각"
                   style="flex:1; height:44px; font-size:1.05rem;">
            <span style="${unit}">물</span>
        </div>
        <div style="display:flex; align-items:center; gap:10px;">
            <span style="${lab}">사료</span>
            <input type="number" inputmode="decimal" id="ci-fr" value="${ciEsc(ciForm.foodRemaining)}"
                   oninput="ciSet('foodRemaining', this.value)" placeholder="지금 잔량" aria-label="사료 잔량, 지금 잰 값 (그램)"
                   style="flex:1; height:44px; font-size:1.05rem;">
            <span style="${unit}">g 잔량</span>
        </div>`;
}

function ciRenderForm() {
    const body = document.getElementById('ci-body');
    const cage = ciCages.find(c => String(c.id) === ciCurrent);
    if (!cage) { ciCurrent = null; ciRenderList(); return; }
    const occ = ciOccupants(ciCurrent);
    occ.forEach(r => ciEnsureRatForm(r.ratId));   // 폼과 재실 목록을 항상 맞춰둔다
    const last = ciBaseline(ciCurrent);           // 오늘 재입력이면 어제 기록이 기준
    const redo = ciDoneToday.has(String(ciCurrent));
    const h = (ciConfig && ciConfig.housing) || {};
    const showBottle = Number(ciForm.bottleCount) > 1 || Number(h.bottleCount || 1) > 1;
    // 빈 물통 무게가 설정돼 있으면 저울에 올린 값을 그대로 받고 물 양은 앱이 뺀다
    const tare = ciTareOf(ciCurrent);
    const lastBig = ciIsBig(ciBaseline(ciCurrent));   // 지난번에 1000 통을 걸었나 — 지금 떼어낸 통
    const tareIsOwn = lastBig || Number(cage.bottleTare) > 0;   // 이 자리 실측값인지, 코호트 기본값인지

    const idx = ciCages.findIndex(c => String(c.id) === ciCurrent);
    const next = ciCages[idx + 1];

    const lastStr = last && last.at && last.at.toDate
        ? last.at.toDate().toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
        : '이전 기록 없음';

    // 물통 탈착 횟수 기본값 (체중을 잰 날 기준)
    const autoHandlings = last ? ciCountHandlings(ciCurrent, last.dateStr) : 1;
    // 지난 기록 이후 있었던 일. 둘의 성격이 다르다.
    //  · 수술일 : 물통을 우리가 다뤘으므로 측정과 로스 상수가 그대로 유효하다.
    //             마취 때문에 덜 마셨을 뿐이라, 기록은 남기고 약물 산정에서만 뺀다.
    //  · MR·BP  : 물통을 남이 다뤄 로스 상수가 성립하지 않는다. 잔량을 재도 쓸 수 없다.
    const proc = ciForm.flags.includes('처치일');
    const bpDay = ciForm.flags.includes('BP일');
    // 이 케이지의 첫 기록이면 뺄 잔량이 없다. 잰 값을 넣을 칸이 보이면
    // 채운 통 무게를 거기에 적게 되므로(실제로 그런 일이 있었다) 아예 감춘다.
    const first = !last;
    const surg = ciForm.flags.includes('수술일');
    // 물을 가는 날은 잔량(떼어낸 옛 통)과 채움(새로 거는 통)의 빈 통 무게가 다르다
    const newTareIn = !ciForm.noWater && Number(ciForm.newTare) > 0;
    const fillTare = ciFillTareOf();

    const dOffer = ciForm._draftOffer;
    body.innerHTML = `
    ${ciLastSavedBanner()}
    ${dOffer ? `<div class="card" style="background:var(--stock-canary-soft); border:1px solid #E3C55C; color:#6B571C;">
        <b>저장하지 못한 입력이 남아 있습니다</b> <span class="mono" style="font-size:0.8rem;">(${ciDraftTime(dOffer)} 입력)</span>
        <div style="font-size:0.8rem; margin-top:3px;">창이 닫히거나 뒤로가기로 나가기 전에 넣던 값입니다.</div>
        <div style="display:flex; gap:8px; margin-top:8px;">
            <button type="button" class="btn-small" onclick="ciDraftRestore()" style="background:var(--ink); color:var(--paper);">불러오기</button>
            <button type="button" class="btn-small" onclick="ciDraftDiscard()" style="background:var(--paper); color:var(--ink); outline:1px solid var(--rule);">버리기</button>
        </div>
    </div>` : ''}
    <div class="db-sheet">
    <div class="card" style="padding-bottom:6px;">
        <div style="display:flex; justify-content:space-between; align-items:center;">
            <button class="btn-small db-tap" onclick="ciBackToList()" style="background:var(--paper); color:var(--ink); outline:1px solid var(--rule);">← 목록</button>
            <b style="font-size:1.15rem; color:var(--ink);"><span class="mono">${ciEsc(cage.number)}번</span> 케이지</b>
            <span class="mono" style="font-size:0.8rem; color:var(--ink-soft);">${idx + 1} / ${ciCages.length}</span>
        </div>
        <div style="font-size:0.8rem; color:var(--ink-soft); margin-top:6px;">
            ${occ.length}마리 · 지난 급여 <span class="mono">${lastStr}</span>
            ${last ? `· 물 <span class="mono">${last.waterGiven}</span>mL / 사료 <span class="mono">${last.foodGiven}</span>g 채움` : ''}
        </div>
        ${redo ? `<div style="margin-top:6px; padding:6px 9px; background:var(--stock-canary-soft); border:1px solid #E3C55C; border-radius:2px; font-size:0.78rem; color:#7a5c00;">
            <b>오늘 저장한 값을 그대로 불러왔습니다.</b> 확인하거나 고칠 수 있습니다.
            다시 저장하면 오늘 기록을 <b>교체</b>하며, 섭취량은
            ${ciPrevFeed[ciCurrent] ? ciPrevFeed[ciCurrent].dateStr + ' 기록' : '직전 기록'}과 비교해 다시 계산됩니다.
            채운 물을 바꾸지 않으면 이미 넣은 원액 양은 그대로 둡니다.
        </div>` : ''}
    </div>
    ${ciTodayCard()}

    <div class="card">
        <div class="mono" style="font-size:0.72rem; letter-spacing:0.1em; color:var(--ink); font-weight:700; margin-bottom:10px; border-bottom:3px double var(--ink); padding-bottom:5px;">1 · 꺼내서 무게 재기</div>

        <div style="margin-bottom:10px; padding:9px 11px; border-radius:2px;
                    background:${(proc || surg || bpDay) ? 'var(--stock-canary-soft)' : 'var(--paper)'};
                    border:1px solid ${(proc || surg || bpDay) ? '#E3C55C' : 'var(--rule)'};">
            <div style="font-size:0.78rem; color:var(--ink-soft); margin-bottom:6px;">
                ${last ? `${lastStr} 이후` : '지난 기록 이후'}에 있었던 일
            </div>
            <label style="display:block; font-size:0.88rem; cursor:pointer;">
                <input type="checkbox" ${surg ? 'checked' : ''}
                       onchange="ciToggleSurgery(this.checked)" style="width:auto;">
                <b>수술 (OVX · Ligation)</b>
                <div style="font-size:0.77rem; color:var(--ink-soft); margin:3px 0 0 22px;">
                    물통을 우리가 다뤘으므로 <b>잔량은 평소대로 재서 기록</b>합니다.
                    마취로 덜 마신 값이라 <b>약물 지시량 계산에서만</b> 빠집니다.
                </div>
            </label>
            <label style="display:block; font-size:0.88rem; cursor:pointer; margin-top:7px;
                          padding-top:7px; border-top:1px dashed #E3C55C;">
                <input type="checkbox" ${ciForm.flags.includes('BP일') ? 'checked' : ''}
                       onchange="ciToggleBP(this.checked)" style="width:auto;">
                <b>혈압 측정 (BP)</b>
                <div style="font-size:0.77rem; color:var(--ink-soft); margin:3px 0 0 22px;">
                    물통은 우리가 다루므로 <b>잔량은 평소대로 재서 기록</b>합니다.
                    재는 동안 몇 시간 물을 못 마셔 낮게 나온 값이라 <b>약물 지시량 계산에서만</b> 빠집니다.
                </div>
            </label>
            <label style="display:block; font-size:0.88rem; cursor:pointer; margin-top:7px;
                          padding-top:7px; border-top:1px dashed #E3C55C;">
                <input type="checkbox" ${proc ? 'checked' : ''}
                       onchange="ciToggleProcedure(this.checked)" style="width:auto;">
                <b>MR 촬영</b>
                <div style="font-size:0.77rem; color:var(--ink-soft); margin:3px 0 0 22px;">
                    MR실을 오간 물통은 흘려서 잔량을 쓸 수 없습니다.
                    <b>내려가기 전에 물통을 재 뒀으면</b> 그 무게와 시각을, 사료는 지금 잰 잔량을 넣습니다.
                </div>
            </label>
        </div>

        ${first ? `
        <div style="padding:9px 11px; background:var(--stock-green-soft); border:1px solid var(--approve); border-radius:2px; font-size:0.82rem; color:var(--approve);">
            이 케이지의 <b>첫 기록</b>입니다. 뺄 지난 채움이 없어 잔량은 재지 않습니다.
            아래 <b>2단계 새 통 빈 무게</b> · <b>3단계 체중</b> · <b>4단계 채운 무게</b>만 넣으세요.
            <br>새 통에 물을 채워 저울에 올린 값은 <b>4단계</b>에 넣습니다.
        </div>` : proc ? ciMrBlock(tare, tareIsOwn, lastBig) : `
        ${tare > 0 ? `
        <div style="display:flex; align-items:center; gap:10px; margin-bottom:4px;">
            <span style="width:52px; font-size:0.9rem; color:var(--ink-soft);">물</span>
            <input type="number" inputmode="decimal" id="ci-ws" value="${ciEsc(ciForm.waterScale)}"
                   oninput="ciSetScale(this.value)" placeholder="물통째 무게" aria-label="물통째 무게 (그램)"
                   style="flex:1; height:44px; font-size:1.05rem;">
            <span style="font-size:0.85rem; color:var(--ink-soft); width:52px;">g 통째</span>
        </div>
        <div style="font-size:0.8rem; color:${tareIsOwn ? 'var(--ink-soft)' : 'var(--stamp)'}; margin:0 0 10px 62px;">
            ${lastBig ? '<b>1000 통</b> ' : ''}빈 통 <span class="mono">${tare}</span> g 제외 → 물 <b id="ci-ws-out" class="mono">${ciForm.waterRemaining === '' ? '-' : ciForm.waterRemaining} g</b>
            ${tareIsOwn ? '' : '<br>이 자리의 물통 무게가 등록되지 않아 <b>코호트 기본값</b>을 씁니다. 케이지 현황에서 실측값을 넣어주세요.'}
        </div>` : `
        <div style="display:flex; align-items:center; gap:10px; margin-bottom:10px;">
            <span style="width:52px; font-size:0.9rem; color:var(--ink-soft);">물</span>
            <input type="number" inputmode="decimal" id="ci-wr" value="${ciEsc(ciForm.waterRemaining)}"
                   oninput="ciSet('waterRemaining', this.value)" placeholder="잔량" aria-label="물 잔량 (그램)"
                   style="flex:1; height:44px; font-size:1.05rem;">
            <span style="font-size:0.85rem; color:var(--ink-soft); width:52px;">g 잔량</span>
        </div>`}
        <div style="display:flex; align-items:center; gap:10px;">
            <span style="width:52px; font-size:0.9rem; color:var(--ink-soft);">사료</span>
            <input type="number" inputmode="decimal" id="ci-fr" value="${ciEsc(ciForm.foodRemaining)}"
                   oninput="ciSet('foodRemaining', this.value)" placeholder="잔량" aria-label="사료 잔량 (그램)"
                   style="flex:1; height:44px; font-size:1.05rem;">
            <span style="font-size:0.85rem; color:var(--ink-soft); width:52px;">g 잔량</span>
        </div>

        ${(Number(h.lossPerHandling) > 0 && last) ? `
        <div style="display:flex; align-items:center; gap:10px; margin-top:10px;">
            <span style="width:52px; font-size:0.9rem; color:var(--ink-soft);">탈착</span>
            <input type="number" inputmode="numeric" min="1" value="${ciEsc(ciForm.handlings)}"
                   oninput="ciSet('handlings', this.value)" placeholder="${autoHandlings} (자동)" aria-label="물통 탈착 횟수"
                   style="flex:1; height:38px; font-size:0.95rem;">
            <span style="font-size:0.85rem; color:var(--ink-soft); width:52px;">회</span>
        </div>
        <div style="font-size:0.75rem; color:var(--ink-soft); margin:4px 0 0 62px;">
            지난 기록 이후 물통을 뗐다 낀 횟수. 비워두면 <b>체중을 잰 날</b> 기준으로 ${autoHandlings}회로 잡습니다.
            (주말처럼 아무도 안 간 날은 세지 않습니다)
        </div>` : ''}
        `}

        <div id="ci-consume" style="margin-top:10px;"></div>
    </div>

    <div class="card">
        <div class="mono" style="font-size:0.72rem; letter-spacing:0.1em; color:var(--ink); font-weight:700; margin-bottom:10px; border-bottom:3px double var(--ink); padding-bottom:5px;">2 · 물 · 사료 갈기 — 새 물통</div>
        <div style="display:flex; gap:16px; flex-wrap:wrap; margin-bottom:10px; font-size:0.88rem;">
            <label style="cursor:pointer;">
                <input type="checkbox" ${ciForm.noWater ? 'checked' : ''}
                       onchange="ciToggleNoWater(this.checked)" style="width:auto;">
                물 그대로 둠
            </label>
            <label style="cursor:pointer;">
                <input type="checkbox" ${ciForm.noFood ? 'checked' : ''}
                       onchange="ciToggleNoFood(this.checked)" style="width:auto;">
                사료 그대로 둠
            </label>
            <label style="cursor:pointer; padding-left:10px; border-left:1px solid var(--rule);">
                <input type="checkbox" ${(ciForm.noWater && ciForm.noFood) ? 'checked' : ''}
                       onchange="ciToggleNoBoth(this.checked)" style="width:auto;">
                <b>둘 다 그대로 둠</b> <span style="color:var(--ink-soft); font-size:0.8rem;">(체중만 재는 날)</span>
            </label>
            <span style="color:var(--ink-soft); font-size:0.8rem; flex-basis:100%;">
                잰 것을 그대로 다시 넣습니다. 사료만 갈 날은 <b>물 그대로 둠</b>만 켜세요.
            </span>
        </div>
        ${tare > 0 ? ciBottleSizeRow(lastBig) : ''}
        ${(ciForm.noWater || ciForm.noFood) ? `
        <div style="margin-top:8px; padding:8px 10px; background:var(--paper); border:1px dashed var(--rule); border-radius:2px; font-size:0.8rem; color:var(--ink-soft);">
            ${ciForm.noWater ? `물은 잰 통(<b id="ci-nr-wr" class="mono">${ciForm.waterRemaining || '-'} g</b>)을 그대로 다시 답니다. 약도 넣지 않습니다.<br>` : ''}
            ${ciForm.noFood ? `사료는 잰 것(<b id="ci-nr-fr" class="mono">${ciForm.foodRemaining || '-'} g</b>)을 그대로 다시 넣습니다.<br>` : ''}
            그대로 둔 쪽은 <b>오늘 잔량</b>이 다음 구간의 기준이 되므로 섭취량은 끊기지 않습니다.
        </div>` : ''}
    </div>

    <div class="card">
        <div class="mono" style="font-size:0.72rem; letter-spacing:0.1em; color:var(--ink); font-weight:700; margin-bottom:10px; border-bottom:3px double var(--ink); padding-bottom:5px;">3 · 쥐 체중과 상태</div>
        ${occ.map(r => ciRatBlock(r)).join('')}
    </div>

    ${(ciForm.noWater && ciForm.noFood) ? '' : `
    <div class="card">
        <div class="mono" style="font-size:0.72rem; letter-spacing:0.1em; color:var(--ink); font-weight:700; margin-bottom:10px; border-bottom:3px double var(--ink); padding-bottom:5px;">${ciForm.noWater ? '4 · 채운 사료 무게' : '4 · 채운 무게 → 약 넣을 양'}</div>
        <div style="display:flex; gap:10px; flex-wrap:wrap;">
            ${ciForm.noWater ? '' : `
            <div style="flex:1; min-width:170px;">
            ${tare > 0 ? `
                <div style="font-size:0.78rem; color:var(--ink-soft); margin-bottom:3px;">물 채운 통 무게 (g)</div>
                <input type="number" step="any" inputmode="decimal" id="ci-fs" value="${ciEsc(ciForm.fillScale)}"
                       oninput="ciSetFillScale(this.value)" placeholder="원액 넣기 전" aria-label="물 채운 통 무게 (그램)"
                       style="width:100%; height:42px;">
                <div style="font-size:0.75rem; color:var(--ink-soft); margin-top:4px;">
                    ${ciForm.bottleSize === CI_BOTTLE_BIG ? '<b>1000 통</b> ' : ''}빈 통 <b id="ci-fs-tare" class="mono">${fillTare} g</b> 제외 → 물
                    <b id="ci-fs-out" class="mono" style="color:var(--ink);">${ciForm.fillScale === '' ? '-' : Number(ciForm.waterGiven).toFixed(0)} mL</b>
                    <span style="color:var(--ink-soft);">· ${ciFillHint()} mL면 <span id="ci-fs-near" class="mono">${(fillTare + ciFillHint()).toFixed(0)}</span> g 근처</span>
                    <div id="ci-fs-tarenote" style="color:var(--stamp); margin-top:2px;" ${newTareIn ? 'hidden' : ''}>
                        2단계에 새 통 빈 무게를 안 넣어 등록된 값으로 뺍니다.</div>
                </div>` : `
                <div style="font-size:0.78rem; color:var(--ink-soft); margin-bottom:3px;">물 (mL)</div>
                <input type="number" inputmode="decimal" value="${ciEsc(ciForm.waterGiven)}"
                       oninput="ciSet('waterGiven', this.value)" aria-label="채울 물 (밀리리터)" style="width:100%; height:42px;">`}
                <div id="ci-fs-rec">${ciFillAdviceHtml()}</div>
            </div>
            ${showBottle ? `
            <div style="width:100px;">
                <div style="font-size:0.78rem; color:var(--ink-soft); margin-bottom:3px;">물통 개수</div>
                <input type="number" value="${ciEsc(ciForm.bottleCount)}" oninput="ciSet('bottleCount', this.value)"
                       aria-label="물통 개수" style="width:100%; height:42px;">
            </div>` : ''}`}
            ${ciForm.noFood ? `
            <div style="flex:1; min-width:140px; padding:8px 10px; background:var(--paper); border:1px dashed var(--rule); border-radius:2px; font-size:0.8rem;">
                <div style="color:var(--ink-soft); margin-bottom:2px;">사료 그대로 둠</div>
                <div>
                    내일 기준 <b id="ci-s4-fr" class="mono" style="color:${ciForm.foodRemaining === '' ? 'var(--stamp)' : 'var(--ink)'};">${ciForm.foodRemaining === '' ? '미입력 (저장 불가)' : ciForm.foodRemaining + ' g'}</b>
                </div>
                <button type="button" onclick="ciToggleNoFood(false)"
                        style="margin-top:6px; padding:4px 8px; background:var(--sheet); color:var(--ink-blue); border:1px solid var(--ink-blue); border-radius:2px; font-size:0.75rem; font-weight:700; cursor:pointer;">
                    사료 리필 입력으로 전환
                </button>
            </div>` : `
            <div style="flex:1; min-width:120px;">
                <div style="font-size:0.78rem; color:var(--ink-soft); margin-bottom:3px;">채운 사료 (g)</div>
                <input type="number" inputmode="decimal" value="${ciEsc(ciForm.foodGiven)}"
                       oninput="ciSet('foodGiven', this.value)" aria-label="채운 사료 (그램)" style="width:100%; height:42px;">
            </div>`}
        </div>
        ${ciForm.noWater ? '' : `
        <div style="font-size:0.75rem; color:var(--ink-soft); margin-top:8px;">
            채운 통을 저울에 올리면 바로 아래에 넣을 원액이 나옵니다. 원액은 <b>무게를 잰 뒤에</b> 넣습니다.
        </div>`}
    </div>`}

    <div id="ci-dose"></div>

    <div class="card">
        <div style="font-size:0.78rem; color:var(--ink-soft); margin-bottom:5px;">케이지 메모 (선택)</div>
        <input type="text" value="${ciEsc(ciForm.note)}" oninput="ciSet('note', this.value)"
               placeholder="예: 물통에서 물 샘" aria-label="케이지 메모" style="width:100%; height:40px;">
        <label style="display:block; margin-top:8px; font-size:0.85rem; color:var(--red);">
            <input type="checkbox" ${ciForm.flags.includes('이상') ? 'checked' : ''}
                   onchange="ciToggleFlag('이상', this.checked)" style="width:auto;">
            누수·엎어짐 등 이상 있었음 (이 구간은 계산에서 제외)
            <div style="font-size:0.75rem; color:var(--ink-soft); margin:3px 0 0 22px;">
                잰 값은 그대로 기록에 남기고 계산에서만 뺍니다.
                MR·BP 때문이라면 위쪽 체크를 쓰세요 — 사유를 나눠 집계합니다.
            </div>
        </label>
    </div>
    </div>

    <button class="btn btn-green" onclick="ciSave()"
            style="width:100%; height:52px; font-size:1.05rem; margin:14px 0 30px;">
        저장하고 ${next ? next.number + '번으로 →' : '목록으로'}
    </button>`;

    ciUpdateCalc();
}

// 개체별 입력칸의 기본 모양. 폼과 재실 목록이 어긋나도 화면이 죽지 않도록
// 없으면 만들어 준다 (예전에 저장이 통째로 실패하던 원인이 이 어긋남이었다).
function ciEnsureRatForm(ratId) {
    if (!ciForm.rats) ciForm.rats = {};
    // blood · bloodTime · bloodTube: 3단계 「채혈」 (ciBloodBlock). 평소엔 꺼져 있다
    if (!ciForm.rats[ratId]) ciForm.rats[ratId] = { weight: '', act: 0, fur: 0, eye: 0, note: '', dead: false,
                                                     blood: false, bloodTime: '', bloodTube: '' };
    return ciForm.rats[ratId];
}

function ciRatBlock(rat) {
    const f = ciEnsureRatForm(rat.ratId);
    const rid = ciEsc(rat.ratId);
    const scoreRow = (key, label) => `
        <div style="display:flex; gap:6px; align-items:center; margin-top:5px;">
            <span style="font-size:0.72rem; color:var(--ink-soft); width:28px;">${label}</span>
            ${[1, 2, 3, 4, 5].map(n => `
                <button class="ci-score-btn mono" data-ci-score data-rat="${rid}" data-key="${key}" data-n="${n}"
                        aria-label="${rid} ${label} ${n}점" aria-pressed="${f[key] === n}"
                        style="border:1px solid ${f[key] === n ? 'var(--ink)' : 'var(--rule)'};
                               background:${f[key] === n ? 'var(--ink)' : 'var(--sheet)'};
                               color:${f[key] === n ? 'var(--paper)' : 'var(--ink-soft)'};">${n}</button>`).join('')}
        </div>`;

    const total = f.act + f.fur + f.eye;
    return `
    <div id="ci-rat-${rid}" style="border:1px solid ${f.dead ? 'var(--stock-pink)' : 'var(--rule)'}; border-radius:2px; padding:10px; margin-bottom:8px;
                ${f.dead ? 'background:var(--stock-pink-soft);' : ''}">
        <div style="display:flex; align-items:center; gap:8px;">
            <b class="mono" style="flex:1; font-size:0.95rem;">${rid}
                ${typeof batchChipHtml === 'function'
                    ? batchChipHtml(rat, ciConfig && ciConfig.housing && ciConfig.housing.batchSize) : ''}</b>
            <input type="number" inputmode="decimal" value="${ciEsc(f.weight)}"
                   data-ci-rat-input data-rat="${rid}" data-key="weight" placeholder="체중"
                   aria-label="${rid} 체중 (그램)"
                   style="width:82px; height:38px; font-size:1rem;">
            <span style="font-size:0.8rem; color:var(--ink-soft);">g</span>
        </div>
        ${scoreRow('act', 'ACT')}
        ${scoreRow('fur', 'FUR')}
        ${scoreRow('eye', 'EYE')}
        <div style="display:flex; align-items:center; gap:8px; margin-top:6px;">
            <span class="mono" style="font-size:0.75rem; color:${total ? 'var(--ink)' : 'var(--ink-soft)'};">총점 ${total || '-'}</span>
            <input type="text" value="${ciEsc(f.note)}" data-ci-rat-input data-rat="${rid}" data-key="note"
                   placeholder="메모" aria-label="${rid} 메모" style="flex:1; height:32px; font-size:0.85rem;">
            <label style="font-size:0.78rem; color:var(--red); white-space:nowrap;">
                <input type="checkbox" ${f.dead ? 'checked' : ''}
                       data-ci-rat-check data-rat="${rid}" style="width:auto;"> 사망
            </label>
        </div>
        ${ciBloodBlock(f, rid)}
    </div>`;
}

// ---------- 채혈 (2026-12-08 사용자: 메트포민 혈중 농도 — 채혈 12/22 · 1/8 오전) ----------
// 채혈은 라운딩보다 먼저 한다. 물통 무게는 그날 라운드 잔량을 그대로 쓰므로 따로 받지 않고,
// 시각과 튜브 ID만 받는다. 시각이 있어야 어느 급여 구간(지난 라운드 → 오늘 라운드)의 도달량과 짝지을지 정해진다.
// 저장하면 rats.bloodTests 에 결과값이 빈 한 줄(test 'Metformin', source 'cageInput')이 생기고,
// 결과가 나오면 개체 상세 혈액검사에서 그 줄에 수치를 채운다.
const CI_BLOOD_TEST = 'Metformin';
function ciBloodRowOf(rat, dateStr) {
    return ((rat && rat.bloodTests) || []).find(b => b && b.date === dateStr && b.source === 'cageInput') || null;
}
function ciBloodBlock(f, rid) {
    if (!f.blood) return `
        <div style="margin-top:6px; text-align:right;">
            <button type="button" class="btn-small" data-ci-blood data-rat="${rid}" aria-expanded="false"
                    aria-label="${rid} 채혈 기록 열기"
                    style="background:var(--paper); color:var(--ink-soft); outline:1px solid var(--rule); font-size:0.75rem; padding:3px 9px;">+ 채혈</button>
        </div>`;
    const chk = ciBloodTimeCheck(f.bloodTime);
    const warn = chk && chk.err ? chk.err : (!f.bloodTime ? '채혈 시각을 넣어야 저장됩니다' : '');
    return `
        <div style="margin-top:8px; padding:8px 10px; background:var(--stock-blue-soft); border:1px solid var(--rule); border-radius:2px;">
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                <b style="font-size:0.8rem; color:var(--ink); width:36px;">채혈</b>
                <input type="time" value="${ciEsc(f.bloodTime)}" data-ci-rat-input data-rat="${rid}" data-key="bloodTime"
                       aria-label="${rid} 채혈 시각" style="width:150px; height:38px; font-size:1rem;">
                <input type="text" value="${ciEsc(f.bloodTube)}" data-ci-rat-input data-rat="${rid}" data-key="bloodTube"
                       placeholder="튜브 ID" aria-label="${rid} 튜브 ID" autocomplete="off"
                       style="flex:1; min-width:90px; height:38px; font-size:0.95rem;" class="mono">
                <button type="button" class="btn-small" data-ci-blood data-rat="${rid}" aria-expanded="true"
                        aria-label="${rid} 채혈 기록 접기${f._bloodSaved ? ' (저장된 줄은 다시 저장하면 지워집니다)' : ''}"
                        style="background:var(--paper); color:var(--stamp); outline:1px solid var(--rule);">✕</button>
            </div>
            <div id="ci-blood-msg-${rid}" style="font-size:0.75rem; margin-top:4px; color:${warn ? '#6B571C' : 'var(--ink-soft)'};">
                ${warn ? ciEsc(warn) : `${CI_BLOOD_TEST} · 결과값은 나중에 개체 상세에서 채웁니다`}
            </div>
        </div>`;
}
function ciToggleBlood(ratId) {
    const f = ciEnsureRatForm(ratId);
    f.blood = !f.blood;
    const rat = ciOccupants(ciCurrent).find(r => r.ratId === ratId);
    const el = document.getElementById('ci-rat-' + ratId);
    if (rat && el) el.outerHTML = ciRatBlock(rat); else ciRenderForm();
    if (f.blood) {
        const t = document.querySelector(`#ci-rat-${CSS.escape(ratId)} input[data-key="bloodTime"]`);
        if (t) t.focus();
    }
}
// 채혈 시각 → { ms } · { err } · null(안 넣음). 작업일의 그 시각으로 읽고,
// 그날 라운드 구간(지난 기록 → 지금) 안에 들어가는지 본다 — 채혈은 라운딩 전에 하므로 지금보다 늦을 수 없다.
function ciBloodTimeCheck(t) {
    t = String(t || '');
    if (!/^\d{1,2}:\d{2}$/.test(t)) return null;
    const [hh, mm] = t.split(':').map(Number);
    const d = parseDateLocal(ciDate || getTodayStr());
    d.setHours(hh, mm, 0, 0);
    const ms = d.getTime();
    const last = ciBaseline(ciCurrent);
    if (ms > ciWorkMs() + 60000) return { err: `채혈 시각 ${t}이 지금보다 늦습니다` };
    if (last && last.at && last.at.toDate && ms <= last.at.toDate().getTime())
        return { err: `채혈 시각 ${t}이 지난 라운드(${last.at.toDate().toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })})보다 이릅니다 — 이번 구간 밖입니다` };
    return { ms };
}
function ciBloodMsgRefresh(ratId) {
    const f = ciEnsureRatForm(ratId);
    const el = document.getElementById('ci-blood-msg-' + ratId);
    if (!el || !f.blood) return;
    const chk = ciBloodTimeCheck(f.bloodTime);
    const warn = chk && chk.err ? chk.err : (!f.bloodTime ? '채혈 시각을 넣어야 저장됩니다' : '');
    el.style.color = warn ? '#6B571C' : 'var(--ink-soft)';
    el.textContent = warn || `${CI_BLOOD_TEST} · 결과값은 나중에 개체 상세에서 채웁니다`;
}
// 저장 전 확인. 막을 사유(문자열 배열)를 돌려준다
function ciBloodIssues(occ) {
    const out = [];
    occ.forEach(r => {
        const f = (ciForm.rats || {})[r.ratId];
        if (!f || !f.blood) return;
        const chk = ciBloodTimeCheck(f.bloodTime);
        if (!chk) out.push(`${r.ratId}: 채혈 시각이 없습니다`);
        else if (chk.err) out.push(`${r.ratId}: ${chk.err}`);
    });
    return out;
}
// 저장할 bloodTests 목록. 바뀔 게 없으면 null
function ciBloodNextList(curList, f, dateStr) {
    const cur = Array.isArray(curList) ? curList : [];
    const idx = cur.findIndex(b => b && b.date === dateStr && b.source === 'cageInput');
    if (f && f.blood) {
        const time = String(f.bloodTime || '').trim(), tube = String(f.bloodTube || '').trim();
        const base = idx >= 0 ? cur[idx]
            : { date: dateStr, test: CI_BLOOD_TEST, value: '', unit: '', memo: '', source: 'cageInput' };
        const row = Object.assign({}, base, { time });
        if (tube) row.tube = tube; else delete row.tube;
        const next = cur.slice();
        if (idx >= 0) next[idx] = row; else next.push(row);
        return next;
    }
    // 「채혈」을 껐다: 오늘 이 화면이 만든 줄은 결과값이 아직 없을 때만 지운다
    if (idx >= 0) {
        const v = cur[idx].value;
        if (v === '' || v === null || v === undefined) return cur.filter((_, i) => i !== idx);
    }
    return null;
}

// ---------- 입력 반영 + 실시간 계산 ----------
// 예상 섭취량을 손으로 넣는 칸.
// oninput으로 두면 한 글자마다 지시 카드가 다시 그려져 입력칸이 사라진다
// (예전에 저울 칸에서 겪은 것과 같은 문제). 다 쓰고 칸을 벗어날 때 반영한다.
function ciSetManualPc(val) {
    ciForm.manualPc = val;
    ciUpdateCalc();
}

function ciSet(key, val) {
    ciForm[key] = val;
    // 새 통 무게를 고치면 그 통에 채운 양도 따라 바뀐다
    if (key === 'newTare') ciRecalcFill();
    // 그대로 두는 쪽은 '준 양'이 곧 지금 남은 양이므로 같이 따라가야 한다
    if (ciForm.noWater && key === 'waterRemaining') ciForm.waterGiven = val === '' ? 0 : Number(val);
    if (ciForm.noFood  && key === 'foodRemaining')  ciForm.foodGiven  = val === '' ? 0 : Number(val);
    ciUpdateCalc();
}
// 빈 물통 무게는 통마다 다르다. 그 자리에 등록된 값이 우선이고,
// 없으면 코호트 기본값으로 넘어간다.
function ciTareOf(cageId) {
    // 오늘 기록을 다시 열었으면 그때 쓴 값을 그대로 쓴다 (통을 간 날은 자리 값이 이미 바뀌어 있다)
    if (ciForm && ciForm._tareOverride > 0 && String(cageId) === String(ciCurrent))
        return Number(ciForm._tareOverride);
    // 지난번에 1000 통을 걸었으면 지금 떼어낸 것도 그 통이다. 자리에 등록된 무게는 700 통 것이다.
    const last = ciBaseline(cageId);
    if (ciIsBig(last)) return Number(last.fillBottleTare) || ciBigTareDefault();
    const cage = ciCages.find(c => String(c.id) === String(cageId));
    if (cage && Number(cage.bottleTare) > 0) return Number(cage.bottleTare);
    return Number((ciConfig && ciConfig.housing && ciConfig.housing.bottleTare) || 0);
}

// 물을 채운 통을 저울에 올린 값 → 실제 부피.
// 700 mL를 정확히 맞춰 붓는 대신 대충 채우고 무게로 부피를 확정한다.
// 원액은 아직 넣기 전이어야 한다 (넣은 뒤면 약까지 물로 세어진다).
// 통을 간 날은 한 기록 안에서 빈 통 무게가 둘로 갈린다.
// 1단계에서 잰 건 떼어낸 '옛 통'이고, 2단계에서 물을 채워 다는 건 '새 통'이다.
// 여기를 옛 무게로 빼면 채운 양이 그 차이만큼 어긋나고,
// 채운 양은 다음 구간 섭취량의 기준이라 오차가 그대로 넘어간다.
function ciFillTareOf() {
    if (ciForm.noWater) return ciTareOf(ciCurrent);       // 같은 통을 다시 건다
    if (Number(ciForm.newTare) > 0) return Number(ciForm.newTare);   // 2단계에서 잰 새 통
    if (ciForm.bottleSize === CI_BOTTLE_BIG) return ciBigFallbackTare();
    // 지난번 1000 통이었으면 ciTareOf 는 그 통 무게를 돌려준다. 오늘 거는 700 통은 자리에 등록된 통이다.
    if (ciIsBig(ciBaseline(ciCurrent))) return ciStdTareOf(ciCurrent);
    return ciTareOf(ciCurrent);
}

// ---------- 물통 크기 (700 · 1000) ----------
// 1000 통은 꽂을 때마다 처음에 새다가 멈춘다. 2026-09-21~23 빈 케이지 실측:
// 5~10초 꽂았다 빼기 3회 4.4·4.2·4.3 g, 좀 오래 두면 10.7 g, 걸어둔 하루 11.6 g.
// 하루 11.6 g 에서 증발(700 통과 같은 0.0625 g/시간 × 24 = 1.5)을 빼면 한 번 걸 때 약 10 g.
// 로스는 '그 구간 동안 걸려 있던 통' 기준이다 — 지난번에 채워 건 통.
const CI_BOTTLE_STD = 700;
const CI_BOTTLE_BIG = 1000;
function ciIsBig(row) { return !!row && Number(row.bottleSize) === CI_BOTTLE_BIG; }
// 1000 통을 걸면서 빈 무게를 비워 둔 경우. 통이 모자란 날은 쓰던 통을 비워 다시 채운다(2026-11-30 사용자) —
// 지난번에도 1000 통이었으면 그 통의 실측 무게를, 아니면 코호트 기본값을 쓴다. 700 통이 자리에 등록된 무게
// (= 지난번에 건 통)로 되돌아가는 것과 같은 규칙이다. 다른 1000 통으로 바꿨으면 2단계에 그 통 무게를 넣어야 한다.
function ciBigFallbackTare() {
    const last = ciBaseline(ciCurrent);
    return (ciIsBig(last) && Number(last.fillBottleTare) > 0) ? Number(last.fillBottleTare) : ciBigTareDefault();
}
function ciBigTareDefault() {
    return Number((ciConfig && ciConfig.housing && ciConfig.housing.bigBottleTare) || 0);
}
// 자리에 등록된 700 통 무게 (1000 통 판정 없이)
function ciStdTareOf(cageId) {
    const cage = ciCages.find(c => String(c.id) === String(cageId));
    if (cage && Number(cage.bottleTare) > 0) return Number(cage.bottleTare);
    return Number((ciConfig && ciConfig.housing && ciConfig.housing.bottleTare) || 0);
}
// 이 구간(지난 기록 → 지금)에 쓸 로스 상수. 1000 통 값이 설정에 없으면 700 통 값으로 가되 표시한다.
function ciLossConsts(last) {
    const h = (ciConfig && ciConfig.housing) || {};
    const std = { evap: Number(h.evapPerHour) || 0, hand: Number(h.lossPerHandling) || 0, big: false, unset: false };
    if (!ciIsBig(last)) return std;
    const hasBig = Number(h.bigLossPerHandling) > 0;
    return {
        evap: Number(h.bigEvapPerHour) > 0 ? Number(h.bigEvapPerHour) : std.evap,
        hand: hasBig ? Number(h.bigLossPerHandling) : std.hand,
        big: true, unset: !hasBig
    };
}
function ciSetBottleSize(size) {
    // 통 크기를 바꾸면 다른 통이다 — 앞 크기로 적은 빈 무게를 그대로 두면 틀린 값으로 뺀다
    if (ciForm.bottleSize !== size) ciForm.newTare = '';
    ciForm.bottleSize = size;
    ciMarkDirty();
    ciRecalcFill();
    ciRenderForm();
}
// 새로 거는 통의 빈 무게. 한 글자마다 다시 그리면 커서가 빠지므로 보이는 값만 고친다
function ciSetNewTare(val) {
    ciForm.newTare = val;
    ciRecalcFill();
    ciUpdateCalc();   // → ciSyncDerived 가 4단계의 빈 통 · 물 양을 고친다
    const w = document.getElementById('ci-newtare-warn'); if (w) w.hidden = Number(val) > 0;
}
// 채움 무게 안내에 쓸 물 양: 1000 통이면 설정의 1000 통 채움량, 아니면 700
function ciFillHint() {
    const h = (ciConfig && ciConfig.housing) || {};
    return ciForm.bottleSize === CI_BOTTLE_BIG ? (Number(h.bigFill) || CI_BOTTLE_BIG) : CI_BOTTLE_STD;
}

// ---------- 채울 물 추천 (2026-12-03, 메트포민 아끼기) ----------
// 원액은 채운 물에 비례해 들어가므로, 다음에 물 갈 때까지 마실 만큼만 채우면 원액이 덜 든다.
// 강제하지 않는다 — 4단계 칸 아래에 참고로만 보여 주고 사람이 대충 맞춘다. 조제 지시는 실제 채운 양으로 그대로 계산된다.
// 모자라면 물이 마르므로 넉넉하게 잡는다.
//  · 마리당 섭취 = 최근 최대(ciRecentPcAny — 주말 구간 포함, 고염식 끊은 케이지는 끊은 뒤 구간만)와
//    방금 잰 이번 구간 중 큰 값
//  · 여유 ×1.3. BP·처치·수술일 채움, 도착 때 물통 바닥, 고염식 끊은 주는 ×1.8
//    (반동: 파일럿 BP 다음 구간 1.9배, B1 4번 끊은 뒤 29 → 60 mL)
//  · 바닥 여유 50 mL를 더하고 10 mL 단위로 올림, 통 용량을 넘으면 용량까지
//  · 두 갈래: 다음 출근일에 갈 때 / 그다음 출근일에 갈 때 (주말·공휴일은 global.js labNextVisitGap)
const CI_REC_MARGIN = 1.3, CI_REC_MARGIN_HI = 1.8, CI_REC_RESERVE = 50;
function ciFillAdvice() {
    if (ciForm.noWater) return null;
    const rule = ciGetMetforminRule();
    const occ = ciOccupants(ciCurrent);
    if (!rule || !occ.length || !occ.some(r => ciDoseWindow(r, rule) === 'on')) return null;
    return ciWaterNeed();
}
// 다음 출근일까지 필요한 물 — 투약 여부와 상관없이 모든 케이지 (물통 고르기 안내에도 쓴다, 2026-12-04)
function ciWaterNeed() {
    if (ciForm.noWater) return null;
    const occ = ciOccupants(ciCurrent);
    if (!occ.length) return null;
    const n = occ.filter(r => !((ciForm.rats && ciForm.rats[r.ratId]) || {}).dead).length;
    if (!n) return null;
    const c = ciComputeIntake();
    const flags = ciForm.flags || [];
    const nowPc = (c && !c.tooShort && c.waterPc > 0 && !flags.includes('이상')) ? c.waterPc : 0;
    const pc = Math.max(ciRecentPcAny[ciCurrent] || 0, ciRecentPc[ciCurrent] || 0, nowPc);
    if (!(pc > 0)) return null;
    const hi = flags.some(f => ['BP일', '처치일', '수술일'].includes(f))
            || (ciForm.waterRemaining !== '' && Number(ciForm.waterRemaining) < 30)
            || !!ciDietWin[ciCurrent];
    const m = hi ? CI_REC_MARGIN_HI : CI_REC_MARGIN;
    const today = ciDate || getTodayStr();
    const cap = ciFillHint();
    const opt = days => {
        const raw = pc * n * days * m + CI_REC_RESERVE;
        return { days, until: doseShift(today, days), mL: Math.min(cap, Math.ceil(raw / 10) * 10), short: raw > cap };
    };
    const d1 = labNextVisitGap(today);
    const d2 = d1 + labNextVisitGap(doseShift(today, d1));
    return { pc, n, m, hi, cap, opts: [opt(d1), opt(d2)], need1: pc * n * d1 * m + CI_REC_RESERVE, bare1: pc * n * d1 };
}
// 새 통 고르기 안내 — 다음 출근일까지 마실 양이 700 통을 넘으면 1000 통 (2026-12-04 사용자 요청: 금요일에 어느 케이지가 1000인지)
// 대시보드 「챙길 물통」과 같은 식(global.js waterBottleFor). 단 여기선 방금 잰 이번 구간·반동 여유 1.8도 들어가서
// 대시보드보다 조금 클 수 있다 — 사육실에서 보는 이쪽이 최신이다.
function ciBottleRecHtml() {
    const a = ciWaterNeed();
    if (!a) return '';
    const b = waterBottleFor(a.need1, ciConfig && ciConfig.housing, a.bare1);
    const o = a.opts[0];
    const wd = ['일', '월', '화', '수', '목', '금', '토'];
    const until = `${wd[new Date(o.until + 'T00:00:00').getDay()]} ${Number(o.until.slice(5, 7))}/${Number(o.until.slice(8, 10))}`;
    const picked = ciForm.bottleSize === CI_BOTTLE_BIG ? 1000 : 700;
    const wrong = b.bottle === 1000 && picked !== 1000;
    return `<div style="font-size:0.78rem; margin:-4px 0 10px 62px; color:${wrong ? 'var(--stamp)' : 'var(--ink-soft)'};">
        ${until}까지 ${o.days}일 약 <b class="mono">${Math.ceil(a.need1 / 10) * 10}</b> mL →
        <b>${b.bottle} 통</b>${wrong ? ' 쓰세요' : (b.bottle === 700 ? '으로 충분' : '')}
        ${b.short ? ` <span style="color:var(--stamp);">· 1000 통 가득도 모자랄 수 있음 — ${o.days > 1 ? '쉬는 날 들러 볼 것' : '내일 일찍 볼 것'}</span>` : ''}
        <span style="color:var(--ink-soft);">(마리당 ${a.pc.toFixed(0)} mL × ${a.n}마리 × 여유 ${a.m} + ${CI_REC_RESERVE})</span>
    </div>`;
}
function ciFillAdviceHtml() {
    const a = ciFillAdvice();
    if (!a) return '';
    const tare = ciTareOf(ciCurrent) > 0 ? ciFillTareOf() : 0;
    const wd = ['일', '월', '화', '수', '목', '금', '토'];
    const day = ds => `${wd[new Date(ds + 'T00:00:00').getDay()]} ${Number(ds.slice(5, 7))}/${Number(ds.slice(8, 10))}`;
    const cell = o => `<span style="white-space:nowrap;">${day(o.until)}에 갈 거면 <b class="mono" style="color:var(--ink);">${o.mL}</b> mL` +
        (tare > 0 ? ` <span class="mono">(${(tare + o.mL).toFixed(0)} g)</span>` : '') +
        (o.short ? ` <span style="color:var(--stamp);">${a.cap} mL로 모자람${ciForm.bottleSize === CI_BOTTLE_BIG ? '' : ' — 1000 통'}</span>` : '') + `</span>`;
    return `<div style="margin-top:6px; padding:6px 8px; background:var(--paper); border:1px dashed var(--rule); border-radius:2px;
                font-size:0.76rem; color:var(--ink-soft); line-height:1.6;">
        <b style="color:var(--ink);">추천 채움</b> ${a.opts.map(cell).join(' · ')}<br>
        마리당 <span class="mono">${a.pc.toFixed(0)}</span> mL/일 × ${a.n}마리 × 여유 ${a.m}${a.hi ? ' (반동 대비)' : ''} + 바닥 ${CI_REC_RESERVE} mL · 참고용, 원액은 실제 채운 양으로 계산
    </div>`;
}
function ciBottleSizeRow(lastBig) {
    const h = (ciConfig && ciConfig.housing) || {};
    const big = ciForm.bottleSize === CI_BOTTLE_BIG;
    if (ciForm.noWater) return `
        <div style="margin-bottom:10px; font-size:0.8rem; color:var(--ink-soft);">
            물통 <b>${lastBig ? '1000' : '700'} 통</b> 그대로 (지난번에 건 통)
        </div>`;
    const btn = (size, label) => `
        <button type="button" class="btn-small" onclick="ciSetBottleSize(${size})" aria-pressed="${ciForm.bottleSize === size}"
                style="min-width:84px; ${ciForm.bottleSize === size
                    ? 'background:var(--ink); color:var(--paper);'
                    : 'background:var(--paper); color:var(--ink); outline:1px solid var(--rule);'}">${label}</button>`;
    // 비어 있을 때 대신 쓰는 값: 700 = 이 자리에 등록된 통(= 지난번 새 통), 1000 = 코호트 설정
    const fallback = big ? ciBigFallbackTare() : ciStdTareOf(ciCurrent);
    return `
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:10px;">
            <span style="font-size:0.85rem; color:var(--ink-soft); width:52px;">새 통</span>
            ${btn(CI_BOTTLE_STD, '700 통')}${btn(CI_BOTTLE_BIG, '1000 통')}
            <span style="font-size:0.75rem; color:var(--ink-soft);">주말·연휴처럼 오래 버텨야 할 때 1000</span>
        </div>
        <div id="ci-bottle-rec">${ciBottleRecHtml()}</div>
        <div style="display:flex; align-items:center; gap:10px; margin:0 0 4px;">
            <span style="width:52px; font-size:0.85rem; color:var(--ink-soft);">빈 통</span>
            <input type="number" step="any" inputmode="decimal" id="ci-newtare" value="${ciEsc(ciForm.newTare)}"
                   oninput="ciSetNewTare(this.value)" placeholder="${big ? '1000' : '700'} 통 빈 무게${fallback > 0 ? ` (지난 값 ${fallback})` : ''}"
                   aria-label="새로 거는 물통 빈 무게 (그램)"
                   style="flex:1; height:42px; font-size:1rem;">
            <span style="font-size:0.85rem; color:var(--ink-soft); width:52px;">g</span>
        </div>
        <div id="ci-newtare-warn" style="font-size:0.76rem; color:var(--stamp); margin:0 0 10px 62px;" ${Number(ciForm.newTare) > 0 ? 'hidden' : ''}>
            ${fallback > 0
                ? `새로 거는 통을 비운 채 저울에 올려 넣으세요. ` + ((big ? lastBig : !lastBig)
                    ? `쓰던 통을 비워 다시 채웠으면 비워 둬도 됩니다 — 그 통 무게 <span class="mono">${fallback}</span> g으로 뺍니다.`
                    : `비우면 ${big ? '코호트 기본값' : '등록된'} <span class="mono">${fallback}</span> g으로 뺍니다.`)
                : `${big ? '1000 통' : '이 자리'} 빈 무게가 등록돼 있지 않습니다 — 넣어야 채운 양이 계산됩니다.`}
        </div>
        <div style="font-size:0.75rem; color:var(--ink-soft); margin:-6px 0 10px 62px;">
            ${ciBaseline(ciCurrent) ? `1단계에서 잰 잔량은 떼어낸 통(<span class="mono">${ciTareOf(ciCurrent)}</span> g) 기준입니다.` : ''}
            ${big ? '' : '새 통 무게는 저장할 때 이 자리에 등록되어 다음 회차 잔량 계산에 쓰입니다.'}
        </div>
        ${(big && !(Number(h.bigLossPerHandling) > 0)) ? `
        <div style="font-size:0.78rem; color:#7a5c00; margin:-4px 0 10px 62px;">
            코호트 설정에 1000 통 탈착 로스가 없어 다음 회차 계산은 700 통 값으로 됩니다.
        </div>` : ''}`;
}

// 빈 통 무게가 바뀌면(통 교체 체크·새 통 무게 수정) 채운 양을 다시 구해야 한다
function ciRecalcFill() {
    const v = ciForm.fillScale;
    if (v === '' || v === undefined || isNaN(Number(v))) return;
    const w = Math.round((Number(v) - ciFillTareOf()) * 10) / 10;
    ciForm.waterGiven = w > 0 ? w : 0;
}

function ciSetFillScale(val) {
    ciForm.fillScale = val;
    ciForm._fillManual = false;   // 저울값을 쓰기 시작했으면 직접 넣은 채운 양은 버린다
    const tare = ciFillTareOf();
    const v = (val === '' || isNaN(Number(val))) ? 0 : Math.round((Number(val) - tare) * 10) / 10;
    ciForm.waterGiven = v > 0 ? v : 0;
    ciUpdateCalc();   // 한 글자 칠 때마다 화면을 다시 그리면 입력칸에서 커서가 빠진다
}

// 저울에 올린 값(물통째)에서 빈 통 무게를 빼 물 양을 구한다
function ciSetScale(val) {
    ciForm.waterScale = val;
    const tare = ciTareOf(ciCurrent);
    const water = (val === '' || isNaN(Number(val))) ? '' : Math.round((Number(val) - tare) * 10) / 10;
    ciForm.waterRemaining = water === '' ? '' : String(water);
    if (ciForm.noWater) ciForm.waterGiven = water === '' ? 0 : water;
    ciUpdateCalc();
}

// 무게 → 부피처럼 입력을 받아 다른 곳에 보여주는 값들만 갱신한다.
// 폼 전체를 다시 그리지 않으므로 입력 중인 칸의 포커스가 유지된다.
function ciSyncDerived() {
    const set = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
    set('ci-ws-out', ciForm.waterRemaining === '' ? '- g' : ciForm.waterRemaining + ' g');
    set('ci-fs-out', ciForm.fillScale === '' ? '- mL' : Number(ciForm.waterGiven).toFixed(0) + ' mL');
    set('ci-fs-tare', ciFillTareOf() + ' g');
    set('ci-fs-near', (ciFillTareOf() + ciFillHint()).toFixed(0));
    const tn = document.getElementById('ci-fs-tarenote'); if (tn) tn.hidden = Number(ciForm.newTare) > 0;
    // 채울 물 추천 — 1단계 잔량(이번 구간)·체중 입력에 따라 바뀐다
    const rec = document.getElementById('ci-fs-rec'); if (rec) rec.innerHTML = ciFillAdviceHtml();
    const brec = document.getElementById('ci-bottle-rec'); if (brec) brec.innerHTML = ciBottleRecHtml();
    set('ci-nr-wr', (ciForm.waterRemaining || '-') + ' g');
    set('ci-nr-fr', (ciForm.foodRemaining || '-') + ' g');
    const s4fr = document.getElementById('ci-s4-fr');
    if (s4fr) {
        s4fr.textContent = ciForm.foodRemaining === '' ? '미입력 (저장 불가)' : ciForm.foodRemaining + ' g';
        s4fr.style.color = ciForm.foodRemaining === '' ? 'var(--stamp)' : 'var(--ink)';
    }
}

function ciSetRat(ratId, key, val) {
    ciEnsureRatForm(ratId)[key] = val;
    if (key === 'dead') ciRenderForm();
    else if (key === 'bloodTime' || key === 'bloodTube') ciBloodMsgRefresh(ratId);   // 섭취·투약 계산과 무관
    else ciUpdateCalc();
}
function ciScore(ratId, key, n) {
    const f = ciEnsureRatForm(ratId);
    f[key] = (f[key] === n) ? 0 : n;
    // 점수는 다른 카드에 영향이 없으므로 이 개체 블록만 다시 그린다.
    // (폼 전체를 다시 그리면 점수 하나 누를 때마다 화면 전체가 재구성된다)
    const rat = ciOccupants(ciCurrent).find(r => r.ratId === ratId);
    const el = document.getElementById('ci-rat-' + ratId);
    if (rat && el) el.outerHTML = ciRatBlock(rat);
    else ciRenderForm();
}
// 물·사료를 안 갈고 그대로 두는 날: 다음 구간의 '준 양'은 지금 남아있는 양이 된다.
// 사료도 물과 같은 날 함께 채우므로 물만 처리하면 다음 구간 섭취량이 부풀려진다.
// 물과 사료를 따로 둔다.
// 고염식·BAPN 시작일이 물 교체일과 어긋날 때, 사료만 갈고 물은 재서 그대로 넣으면 된다.
// 케이지를 열려면 물통을 어차피 떼므로 그 김에 재두면 구간이 끊기지 않는다.
function ciToggleNoWater(on) {
    ciForm.noWater = on;
    const h = (ciConfig && ciConfig.housing) || {};
    const last = ciBaseline(ciCurrent);
    if (on) {
        ciForm.waterGiven = ciForm.waterRemaining === '' ? 0 : Number(ciForm.waterRemaining);
        ciForm.fillScale  = '';
    } else {
        ciForm.waterGiven = last ? (last.waterGiven ?? h.waterFill ?? 600) : (h.waterFill ?? 600);
    }
    ciRenderForm();
}

// 체중만 재는 날. 물·사료를 한 번에 켜고 끈다.
function ciToggleNoBoth(on) {
    ciForm.noWater = on; ciForm.noFood = on;
    const h = (ciConfig && ciConfig.housing) || {};
    const last = ciBaseline(ciCurrent);
    if (on) {
        ciForm.waterGiven = ciForm.waterRemaining === '' ? 0 : Number(ciForm.waterRemaining);
        ciForm.foodGiven  = ciForm.foodRemaining  === '' ? 0 : Number(ciForm.foodRemaining);
        ciForm.fillScale  = '';
    } else {
        ciForm.waterGiven = last ? (last.waterGiven ?? h.waterFill ?? 600) : (h.waterFill ?? 600);
        ciForm.foodGiven  = h.foodFill ?? 250;
    }
    ciRenderForm();
}

function ciToggleNoFood(on) {
    ciForm.noFood = on;
    const h = (ciConfig && ciConfig.housing) || {};
    if (on) ciForm.foodGiven = ciForm.foodRemaining === '' ? 0 : Number(ciForm.foodRemaining);
    else    ciForm.foodGiven = h.foodFill ?? 250;   // 사료는 항상 설정값으로 리셋
    ciRenderForm();
}

// MR·BP가 낀 구간. 물통을 우리 절차대로 다루지 않아 로스 상수가 성립하지 않는다.
// 어차피 버릴 구간이라 잔량을 재지 않고, 오늘 채운 양만 남겨 다음 구간의 기준으로 쓴다.
// (다음 구간은 '오늘 채운 양'에서 출발하므로 잔량이 없어도 사슬이 끊기지 않는다)
// 수술일. 측정은 유효하므로 잔량 칸을 그대로 두고, 플래그만 붙여 약물 산정에서 뺀다.
function ciToggleSurgery(on) {
    ciToggleFlag('수술일', on);
    if (on) { ciToggleFlag('처치일', false); ciToggleFlag('BP일', false); }
    ciRenderForm();
}

// BP 측정일. 물통은 우리가 다루므로 측정은 유효하다 — 수술일과 같은 취급.
// 다만 재는 동안 몇 시간 물을 못 마셔 마리당 값이 낮게 나오므로 농도 산정에서만 뺀다.
// (MR과 묶어 '잔량을 재지 않는' 처치일로 취급하던 것을 분리했다 — 멀쩡한 측정을 버리고 있었다)
function ciToggleBP(on) {
    ciToggleFlag('BP일', on);
    if (on) { ciToggleFlag('처치일', false); ciToggleFlag('수술일', false); }
    ciRenderForm();
}

function ciToggleProcedure(on) {
    ciToggleFlag('처치일', on);
    if (on) {
        const h = (ciConfig && ciConfig.housing) || {};
        const last = ciBaseline(ciCurrent);
        ciToggleFlag('수술일', false);
        ciToggleFlag('BP일', false);
        // MR일은 물만 내려가기 전 값으로 따로 받는다. 사료는 저녁 라운딩 때 정상적으로 재므로
        // 이미 입력해 둔 사료 잔량은 지우지 않는다 (2026-12-09).
        ciForm.waterRemaining = '';
        ciForm.waterScale = ''; ciForm.handlings = '';
        if (ciForm.noWater) {
            ciForm.noWater = false;      // 안 채우면 다음 구간의 기준이 사라진다
            ciForm.waterGiven = last ? (last.waterGiven ?? h.waterFill ?? 600) : (h.waterFill ?? 600);
        }
        if (ciForm.noFood && ciForm.foodRemaining === '') {
            ciForm.noFood = false;       // 빈 잔량 + 그대로 둠이면 foodGiven=0 으로 저장돼 다음 날 마이너스가 된다
            ciForm.foodGiven = h.foodFill ?? 250;
        }
    }
    ciForm.waterTime = '';
    ciRenderForm();
}

function ciToggleFlag(flag, on) {
    if (on) { if (!ciForm.flags.includes(flag)) ciForm.flags.push(flag); }
    else ciForm.flags = ciForm.flags.filter(f => f !== flag);
    ciUpdateCalc();
}

// 마신 양 = 지난번 채운 양 − 이번 잔량 − 로스
// 기준은 ciBaseline: 오늘 재입력이면 오늘 이전 기록과 비교해 파생값을 새로 만든다.
// 지난 기록 다음날부터 어제까지 체중을 잰 날 수 + 오늘 이 방문 1회.
// 오늘 체중은 아직 저장 전이라 DB에 없으므로 날짜로 세지 않고 상수 1로 더한다.
function ciCountHandlings(cageId, prevDateStr) {
    const today = ciDate || getTodayStr();
    let n = 1;                                  // 지금 이 방문에서 뗀 것
    const days = ciWeighDates[cageId];
    if (days && prevDateStr) {
        days.forEach(d => { if (d > prevDateStr && d < today) n++; });
    }
    return n;
}

// MR일에 물통을 잰 시각 → ms. { ms } · { err } · null(시각 안 넣음).
// 작업일의 그 시각으로 읽는다. 지난 기록보다 이르거나 지금보다 늦으면 입력 실수다.
function ciMrWaterTime() {
    const t = String(ciForm.waterTime || '');
    if (!/^\d{1,2}:\d{2}$/.test(t)) return null;
    const [hh, mm] = t.split(':').map(Number);
    const d = parseDateLocal(ciDate || getTodayStr());
    d.setHours(hh, mm, 0, 0);
    const ms = d.getTime();
    const last = ciBaseline(ciCurrent);
    if (ms > ciWorkMs() + 60000) return { err: `잰 시각 ${t}이 지금보다 늦습니다` };
    if (last && last.at && ms <= last.at.toDate().getTime())
        return { err: `잰 시각 ${t}이 지난 기록(${last.at.toDate().toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })})보다 이릅니다` };
    return { ms };
}
// MR일에 물을 넣었는데 시각이 없거나 틀렸으면 그 사유. 문제 없으면 null.
function ciMrTimeIssue() {
    if (!(ciForm.flags || []).includes('처치일') || ciForm.waterRemaining === '') return null;
    const tw = ciMrWaterTime();
    if (!tw) return '물통을 잰 시각을 넣어야 섭취량이 계산됩니다';
    return tw.err || null;
}

function ciComputeIntake() {
    const last = ciBaseline(ciCurrent);
    if (!last) return null;

    const wr = Number(ciForm.waterRemaining);
    const fr = Number(ciForm.foodRemaining);
    if (ciForm.waterRemaining === '' || isNaN(wr)) return null;

    // 구간: 지난번 채운 때(t0) → 지금(tNow).
    // MR일은 물만 '내려가기 전에 잰 시각'(tW)에서 끊는다. 그 뒤로 물통은 MR실을 오가며 흘려 셀 수 없고,
    // 지금 새 통을 걸므로 다음 구간은 지금부터다. 사료는 지금까지 그대로 센다 (ciMrBlock).
    const t0 = last.at.toDate().getTime();
    const tNow = ciWorkMs();
    let tW = tNow, mr = false;
    if ((ciForm.flags || []).includes('처치일')) {
        const tw = ciMrWaterTime();
        if (!tw || tw.err) return null;     // 사유는 ciMrTimeIssue 가 화면·저장에서 알린다
        tW = tw.ms; mr = true;
    }
    const hours = (tW - t0) / 3600000;
    // 같은 케이지를 방금 또 저장한 경우(수정 등) 몇 분을 한 구간으로 계산하면
    // 마리당 값이 터무니없이 커진다. 너무 짧은 구간은 계산하지 않는다.
    if (hours < 4) return { tooShort: true, hours };
    const lc = ciLossConsts(last);          // 지난번에 건 통(700 · 1000) 기준
    const evapPerHour = lc.evap;
    const lossPerHandling = lc.hand;
    const bottles = Number(last.bottleCount) || 1;

    // 물통을 뗐다 낄 때마다 로스가 난다.
    // 경과일수로 잡으면 아무도 안 가는 토·일까지 세어 금→월 구간이 3회가 됐다.
    // 실제로는 금요일에 꽂고 월요일에 뽑는 게 전부라 1회다.
    // 그래서 '체중을 잰 날'을 센다 — 체중이 있다는 건 케이지를 열었다는 뜻이고,
    // 주말·공휴일은 잰 기록이 없어 저절로 빠진다.
    // (MR일에 내려가기 전 물통을 뗀 것이 '이 방문 1회'다)
    const autoHandlings = ciCountHandlings(ciCurrent, last.dateStr);
    const handlings = (ciForm.handlings === '' || ciForm.handlings === undefined)
        ? autoHandlings : Math.max(1, Number(ciForm.handlings) || 1);

    const evapLoss = evapPerHour * hours * bottles;
    const handLoss = lossPerHandling * handlings * bottles;
    const loss = evapLoss + handLoss;
    const water = Number(last.waterGiven) - wr - loss;
    const food = (ciForm.foodRemaining === '' || isNaN(fr)) ? null : Number(last.foodGiven) - fr;

    // animal-days: 구간과 각 개체의 재실 기간이 겹친 시간을 모두 더한다.
    // (구간 도중에 죽거나 옮겨가도 그만큼만 세어짐)
    // 구간 양 끝에서 이 정도 안쪽으로 들고 난 것은 '구간 중 변동'으로 치지 않는다.
    // 사망은 급여 기록과 같은 저장 버튼에서 처리되는데 재실 기록이 몇 초 늦게 닫힌다.
    // 그걸 변동으로 보면 사망 다음 구간이 통째로 '재실변동'으로 빠졌다
    // (2026-09-26 파일럿 04G0: 급여 11:22:10, 재실 종료 11:22:11 → 9/28 구간이 1초 겹쳐 제외됨).
    const EDGE_MS = 30 * 60000;
    // kg·일: 개체별 체중 × 그 개체의 재실 시간. 오늘 잰 체중이 있으면 그것, 없으면(오늘 죽었거나 안 잼) 최근 체중.
    // 한 마리라도 체중을 모르면 kgDays 를 남기지 않는다 — 계산식이 옛 방식(총체중)으로 되돌아간다.
    const wOf = id => { const f = ciForm.rats && ciForm.rats[id]; const w = Number(f && f.weight); return w > 0 ? w : (Number(ciLatestW[id]) || 0); };
    const occupancy = t1 => {
        let animalHours = 0, kgHours = 0, kgKnown = true, changed = false;
        ciAllHousing.forEach(h => {
            if (String(h.cageId) !== String(ciCurrent)) return;
            const from = h.from && h.from.toMillis ? h.from.toMillis() : 0;
            const to = h.to && h.to.toMillis ? h.to.toMillis() : t1;
            const ov = Math.min(t1, to) - Math.max(t0, from);
            if (ov > EDGE_MS) {
                animalHours += ov / 3600000;
                const w = wOf(h.ratId); if (w > 0) kgHours += ov / 3600000 * w / 1000; else kgKnown = false;
                if (from > t0 + EDGE_MS || to < t1 - EDGE_MS) changed = true;   // 구간 중간에 들어오거나 나감
            }
        });
        return { animalDays: animalHours / 24, kgDays: kgKnown && kgHours > 0 ? kgHours / 24 : null, changed };
    };
    const occW = occupancy(tW);
    const occF = mr ? occupancy(tNow) : occW;      // 사료 구간 (MR일만 물과 다르다)
    const days = hours / 24;
    const animalDays = occW.animalDays;
    const n = ciOccupants(ciCurrent).length;

    return {
        hours, days, loss, evapLoss, handLoss, handlings, autoHandlings,
        evapPerHour, lossPerHandling, bigBottle: lc.big, bigUnset: lc.unset,
        water, food, n, animalDays, housingChanged: occW.changed || occF.changed,
        kgDays: occW.kgDays,
        spansWeekend: ciSpansWeekend(t0, tW),
        waterPc: animalDays > 0 ? water / animalDays : null,
        foodPc: (food !== null && occF.animalDays > 0) ? food / occF.animalDays : null,
        // MR일: 물 구간 끝(waterAt)과 사료 구간. 평소엔 mr=false 이고 물·사료 구간이 같다.
        mr, waterEndMs: tW,
        foodHours: (tNow - t0) / 3600000, foodAnimalDays: occF.animalDays, foodKgDays: occF.kgDays,
        lossKnown: (evapPerHour > 0 || lossPerHandling > 0)
    };
}

function ciUpdateCalc() {
    const box = document.getElementById('ci-consume');
    if (!box) return;
    const c = ciComputeIntake();
    const mrIssue = ciMrTimeIssue();
    const proc = (ciForm.flags || []).includes('처치일');

    if (mrIssue) {
        box.innerHTML = `<div style="padding:8px 10px; background:var(--stock-canary-soft); border:1px solid #E3C55C; border-radius:2px; font-size:0.82rem; color:#6B571C;">
            <b>${ciEsc(mrIssue)}.</b> 물은 MR실에 내려가기 전에 잰 값이라, 그때 시각까지만 구간으로 셉니다.
        </div>`;
    } else if (!c && proc && ciLastFeed[ciCurrent]) {
        box.innerHTML = `<div style="padding:8px 10px; background:var(--paper); border:1px dashed var(--rule); border-radius:2px; font-size:0.82rem; color:var(--ink-soft);">
            내려가기 전 물을 안 쟀으면 비워 두세요. 이 구간은 계산에서 빠지고, 오늘 채운 양부터 다음 구간이 시작됩니다.
            아래 <b>2단계 새 통</b> · <b>3단계 체중</b> · <b>4단계 채운 무게</b>는 꼭 넣습니다.
        </div>`;
    } else if (c && c.tooShort) {
        box.innerHTML = `<div style="padding:8px 10px; background:var(--stock-canary-soft); border:1px solid #E3C55C; border-radius:2px; font-size:0.82rem; color:#7a5c00;">
            직전 기록이 ${c.hours.toFixed(1)}시간 전이라 섭취량을 계산하지 않습니다.
            오늘 이미 입력한 케이지라면 저장할 때 <b>덮어쓰기</b>됩니다.
        </div>`;
    } else if (!c) {
        box.innerHTML = `<div style="padding:8px 10px; background:var(--paper); border:1px dashed var(--rule); border-radius:2px; font-size:0.82rem; color:var(--ink-soft);">
            ${ciLastFeed[ciCurrent] ? '잔량을 입력하면 섭취량이 계산됩니다.' : '이 케이지의 첫 기록입니다. 오늘 채운 양만 저장됩니다.'}
        </div>`;
    } else {
        const bad = c.water < 0;
        // 「이상」을 이미 체크했으면 본인이 알고 있는 것이므로 다시 묻지 않는다
        const susp = ciForm.flags.includes('이상') ? null : ciWaterPcSuspect(c);
        box.innerHTML = `
        <div style="padding:9px 11px; border-radius:2px; font-size:0.85rem;
                    background:${bad ? 'var(--stock-pink-soft)' : susp ? 'var(--stock-canary-soft)' : 'var(--stock-green-soft)'};
                    border:1px solid ${bad ? 'var(--stock-pink)' : susp ? '#E3C55C' : 'var(--approve)'};
                    color:${bad ? '#7C2A30' : susp ? '#6B571C' : 'var(--approve)'};">
            섭취 · 물 <b class="mono">${c.water.toFixed(0)} mL</b>
            ${c.food !== null ? ` / 사료 <b class="mono">${c.food.toFixed(0)} g</b>` : ''}
            &nbsp;·&nbsp; 마리당 <b class="mono">${c.waterPc ? c.waterPc.toFixed(0) : '-'} mL/day</b>
            <div style="font-size:0.75rem; opacity:0.85; margin-top:3px;">
                ${c.mr ? `물 ${c.hours.toFixed(1)}시간(내려가기 전 ${ciEsc(ciForm.waterTime)}까지) · 사료 ${c.foodHours.toFixed(1)}시간(지금까지)<br>`
                       : `${c.hours.toFixed(1)}시간 · `}${c.animalDays.toFixed(2)} 마리·일
                ${c.lossKnown ? `· 로스 ${c.loss.toFixed(1)}g
                    <span style="opacity:0.8;">(${c.bigBottle ? '1000 통 · ' : ''}증발 ${c.evapLoss.toFixed(1)} + 탈착 ${c.handLoss.toFixed(1)}, ${c.handlings}회)</span>`
                    : '· <b>로스 상수 미설정</b>'}
                ${c.bigUnset ? '<br><b>1000 통 탈착 로스가 코호트 설정에 없어 700 통 값으로 계산했습니다.</b>' : ''}
                ${c.housingChanged ? '<br>구간 중 재실 변동이 있어 이 구간은 예상치 계산에서 제외됩니다.' : ''}
                ${c.spansWeekend ? '<br>주말이 낀 구간이라 투약 농도 산정에는 쓰지 않고, 최근 평일 값으로 계산합니다. 섭취량 기록 자체는 그대로 남습니다.' : ''}
                ${(!c.spansWeekend && ciOffFrom24(c.hours) > CI_SPAN_TOL_H)
                    ? `<br>구간이 24시간 배수에서 ${ciOffFrom24(c.hours).toFixed(1)}시간 벗어났습니다. 밤낮 비중이 치우쳐 하루치가 ${c.hours < 24 ? '부풀' : '줄'}었을 수 있어, 투약 농도는 최근 평일 값으로 계산합니다.` : ''}
                ${bad ? '<br><b>잔량이 채운 양보다 많습니다. 입력을 확인하세요.</b>' : ''}
                ${susp ? `<br><b style="color:var(--stamp);">⚠ 마리당 ${susp.pc.toFixed(0)} mL/일 — ${susp.why}.</b><br>
                    지금 물통 누수·엎어짐·저울값·빈 통 무게, 깔짚 젖은 자국을 확인하세요.
                    누수·오입력이면 아래 <b>「이상」</b>을 체크하세요 (조제 계산도 최근 값으로 바뀝니다).
                    다음(多飮)이 심해지거나 BP 다음날 몰아 마셔서 실제일 수도 있습니다 — 확인했고 맞으면 그대로 저장하면 됩니다.` : ''}
            </div>
        </div>`;
    }
    ciSyncDerived();
    ciUpdateDose();
}

// ---------- 메트포민 지시량 ----------
// 물에 타므로 '마신 양'만큼 들어간다 → 안 마시고 버려지는 몫까지 감안해 진하게 탄다
function ciGetMetforminRule(cageId) {
    if (!ciConfig || !ciConfig.dosing) return null;
    const id = String(cageId === undefined ? ciCurrent : cageId);
    const cage = ciCages.find(c => String(c.id) === id);
    const occ = ciOccupants(id);
    if (!cage || !occ.length) return null;
    const gkey = cageGroupKey(occ, cage);   // 군은 케이지가 아니라 안에 있는 쥐가 정한다

    return ciConfig.dosing.find(d =>
        d.medium === 'water' && (d.groups || []).includes(gkey) && Number(d.value) > 0) || null;
}

// 'YYYY-MM-DD' 문자열끼리 비교한다.
// new Date('2026-08-25')는 UTC 자정으로 파싱되어 KST로는 오전 9시가 된다.
// 아침에 도는 라운드가 시작일 당일인데도 '시작 전'으로 나오던 원인.
function ciDateStr(v) {
    if (!v) return null;
    if (typeof v === 'string') return v.slice(0, 10);
    if (v.toDate) {
        const d = v.toDate();
        return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().split('T')[0];
    }
    return null;
}
function ciShiftDate(dateStr, days) {
    const d = new Date(dateStr + 'T00:00:00');           // 로컬 자정으로 고정
    d.setDate(d.getDate() + (Number(days) || 0));
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().split('T')[0];
}

// 기준 이벤트 + 오프셋으로 개체별 투약 구간을 판정한다.
// 'nodate' 기준 날짜가 비어 있음 | 'before' 시작 전 | 'on' 투약 중 | 'after' 종료됨
function ciDoseWindow(rat, rule) {
    if (!rule) return 'nodate';
    const pick = a => ciDateStr(a === 'ligation' ? rat.surgeryDate
                             : a === 'ovx'      ? rat.ovxDate
                             : a === 'arrival'  ? rat.arrivalDate : null);

    const base = pick(rule.startAnchor);
    if (!base) return 'nodate';

    const today = ciDate || getTodayStr();
    if (today < ciShiftDate(base, rule.startOffset)) return 'before';

    // endAnchor가 'end'면 실험 종료까지 계속 투약한다
    if (rule.endAnchor && rule.endAnchor !== 'end') {
        const eb = pick(rule.endAnchor);
        if (eb && today > ciShiftDate(eb, rule.endOffset)) return 'after';
    }
    return 'on';
}

// ---------- 투약 상태 (목록·랫드 상세에서 공용) ----------
// 상태를 따로 저장하지 않는다. ligation 날짜 + 코호트 설정 오프셋으로 매번 계산한다.
// 저장해두면 수술일을 고치거나 설정을 바꿨을 때 조용히 어긋난다.

// 오늘이 투약 시작일로부터 며칠째인가. 음수면 아직 시작 전.
function ciDaysFromStart(rat, rule) {
    if (!rule) return null;
    const base = ciDateStr(rule.startAnchor === 'ligation' ? rat.surgeryDate
                         : rule.startAnchor === 'ovx'      ? rat.ovxDate
                         : rule.startAnchor === 'arrival'  ? rat.arrivalDate : null);
    if (!base) return null;
    const start = ciShiftDate(base, rule.startOffset);
    return Math.round((new Date((ciDate || getTodayStr()) + 'T00:00:00') - new Date(start + 'T00:00:00')) / 86400000);
}

// 케이지 단위 상태. 한 케이지에 여러 상태가 섞이면 급한 쪽을 대표로 삼는다.
function ciCageDoseState(cageId, rats) {
    const occ = rats || ciOccupants(cageId);
    const rule = ciGetMetforminRule(cageId);
    if (!occ.length || !rule) return null;

    const wins = occ.map(r => ciDoseWindow(r, rule));
    const days = occ.map(r => ciDaysFromStart(r, rule)).filter(v => v !== null);
    const partial = !wins.every(w => w === wins[0]);

    // 한 마리라도 투약 중이면 물통을 공유하므로 케이지 전체가 투약된다.
    // 날짜 없는 개체가 섞여 있어도 '오늘 할 일'은 투약이므로 이쪽이 우선이다.
    // (날짜 누락 자체는 위쪽 알림 배너에서 따로 짚는다)
    if (wins.includes('on')) {
        const d = Math.max(...days);
        // 상태 표시에 잉크 블루를 쓰면 링크색과 충돌한다(DESIGN.md Don't) — 잉크·주의색 계열로
        return { key:'on', today: d === 0, rule, partial,
                 noDateMixed: wins.includes('nodate'),
                 label: d === 0 ? '오늘 투약 시작' : `투약 중 D+${d}`,
                 color: d === 0 ? '#7A5C00' : 'var(--ink)', bg: d === 0 ? 'var(--stock-canary-soft)' : 'var(--stock-blue-soft)' };
    }

    if (wins.includes('nodate'))
        return { key:'nodate', label:'날짜 없음', color:'var(--stamp)', bg:'var(--stock-pink-soft)', rule, partial };

    if (wins.every(w => w === 'after'))
        return { key:'after', label:'투약 종료', color:'var(--ink-soft)', bg:'var(--paper)', rule, partial:false };

    const d = Math.max(...days);                 // 시작 전이므로 음수, 가장 임박한 개체
    const soon = d >= -3;
    return { key:'before', soon, rule, partial,
             label:`투약 시작 D${d}`, color: soon ? '#7A5C00' : 'var(--ink-soft)', bg: soon ? 'var(--stock-canary-soft)' : 'var(--paper)' };
}

// 예상 섭취량을 직접 넣어야 할 때, 아무 근거 없이 숫자를 요구하면 넣을 수가 없다.
// 옆 케이지가 지금 얼마인지, 이 케이지의 지난 구간은 왜 빠졌는지, 넣으면 얼마가 되는지를
// 같이 보여준다. (실제로 새 케이지 첫 회차에 빈 칸만 덩그러니 뜬 적이 있다)
function ciManualPcBox(rule, sumBW, aliveN, fill, stock) {
    const why = r => {
        const f = (r.flags || []).join(' · ');
        if (f) return f;
        if (ciRowSpansWeekend(r)) return '주말 낌';
        if (!(r.waterPerCapita > 0)) return '섭취량 없음';
        return '';
    };
    // 같은 코호트 다른 케이지가 지금 쓰는 값
    const others = ciCages
        .filter(c => String(c.id) !== ciCurrent && ciRecentPc[c.id])
        .map(c => `${ciEsc(c.number)}번 <b>${ciRecentPc[c.id].toFixed(1)}</b>`);

    // 이 케이지의 지난 기록과 못 쓰는 이유
    const mine = (ciCageRows[ciCurrent] || []).filter(r => r.dateStr !== (ciDate || getTodayStr()))
        .slice(0, 4)
        .map(r => `${r.dateStr.slice(5)} ${r.waterPerCapita > 0 ? r.waterPerCapita.toFixed(1) : '–'}` +
                  `${why(r) ? ` <span style="opacity:0.75;">(${why(r)})</span>` : ''}`);

    const v = Number(ciForm.manualPc);
    const preview = (v > 0) ? (() => {
        const k = Number(rule.value) * (sumBW / 1000) / (v * aliveN);
        const mg = (k < stock) ? (k * fill) / (1 - k / stock)
                               : Number(rule.value) * (sumBW / 1000) * (fill / (v * aliveN));
        return `넣으면 → 원액 <b>${(mg / stock).toFixed(1)} cc</b> · 물통 농도 ${(mg / fill).toFixed(3)} mg/mL`;
    })() : '값을 넣으면 원액 양이 여기에 나옵니다.';

    return `
    <div style="margin-top:9px; padding-top:9px; border-top:1px dashed #E3C55C;">
        <div style="font-size:0.8rem; color:#7a5c00; margin-bottom:6px;">
            예상 섭취량을 직접 넣으면 그 값으로 계산합니다. 손으로 넣었다는 것이 기록에 남습니다.
        </div>
        <div style="font-size:0.78rem; color:#7a5c00; background:var(--sheet); border:1px solid #E3C55C; border-radius:2px;
                    padding:7px 9px; margin-bottom:7px; line-height:1.6;">
            ${others.length ? `오늘 다른 케이지 · ${others.join(' &nbsp; ')}<br>` : ''}
            ${mine.length ? `이 케이지 지난 기록 · ${mine.join(' &nbsp; ')}` :
                            '이 케이지는 지난 기록이 없습니다. 다른 케이지 값을 보고 넣으세요.'}
        </div>
        <div style="display:flex; align-items:center; gap:8px;">
            <input type="number" inputmode="decimal" value="${ciEsc(ciForm.manualPc || '')}"
                   onchange="ciSetManualPc(this.value)" placeholder="마리당 mL/day"
                   aria-label="예상 섭취량 직접 입력 (마리당 mL/일)" style="width:150px; height:38px;">
            <span style="font-size:0.8rem; color:#7a5c00;">mL / 마리 / 일</span>
        </div>
        <div style="font-size:0.78rem; color:#7a5c00; margin-top:6px;">${preview}</div>
    </div>`;
}

// ---------- 입력값 오타 검사 ----------
// 체중 245 를 2450 으로, 채운 통 791.5 를 7915 로 치면 원액 지시량이 그 배수만큼 튄다.
// 범위 밖이거나 직전 체중과 크게 다르면 지시량 계산을 멈추고, 저장도 확인을 받아야 된다.
// 채운 물이 통 용량을 넘는 것은 확인으로도 못 넘긴다 — 물리적으로 불가능하다.
const CI_W_MIN = 100, CI_W_MAX = 700;   // g
const CI_W_JUMP = 0.15;                 // 직전 체중 대비 이 비율 넘게 다르면 되묻는다
const CI_FILL_MIN = 50;                 // mL — 물을 가는 날 이보다 적으면 되묻는다
const CI_FILL_OVER = 1.05;              // 통 용량의 이 배를 넘으면 막는다 (700 → 735 · 1000 → 1050)

// 채운 양을 실제로 알고 있나 (채운 통을 저울에 올렸거나, 직접 넣었거나, 저울을 안 쓰는 설정)
function ciFillKnown() {
    return ciForm.fillScale !== '' || !!ciForm._fillManual || !(ciFillTareOf() > 0) || !ciBaseline(ciCurrent);
}

// [{ msg, hard, rat?, val?, lowFill? }] — hard 는 확인으로 못 넘긴다
function ciSanityIssues() {
    const out = [];
    const ok = ciForm._okW || {};
    ciOccupants(ciCurrent).forEach(r => {
        const f = (ciForm.rats || {})[r.ratId];
        if (!f || f.weight === '' || !(Number(f.weight) > 0)) return;
        if (ok[r.ratId] !== undefined && String(ok[r.ratId]) === String(f.weight)) return;   // 이 값으로 확인받음
        const w = Number(f.weight), ref = Number(ciPrevW[r.ratId]) || 0;
        if (w < CI_W_MIN || w > CI_W_MAX)
            out.push({ rat: r.ratId, val: f.weight, msg: `${r.ratId} 체중 ${w} g — 범위(${CI_W_MIN}~${CI_W_MAX} g) 밖입니다` });
        else if (!f.dead && ref > 0 && Math.abs(w - ref) / ref > CI_W_JUMP)
            out.push({ rat: r.ratId, val: f.weight,
                       msg: `${r.ratId} 체중 ${w} g — 직전 ${ref} g보다 ${Math.abs((w - ref) / ref * 100).toFixed(0)}% ${w > ref ? '많습니다' : '적습니다'}` });
    });
    // 저울을 쓰는 케이지인데 새로 거는 통의 빈 무게를 하나도 모르면(1000 통 기본값 미설정 등)
    // 채운 통 무게가 통째로 물로 잡힌다. 통 용량 초과로 나오기 전에 원인을 바로 말한다.
    const noFillTare = !ciForm.noWater && ciTareOf(ciCurrent) > 0 && !(ciFillTareOf() > 0);
    if (noFillTare)
        out.push({ hard: true, msg: `새로 거는 ${ciForm.bottleSize === CI_BOTTLE_BIG ? '1000' : '700'} 통의 빈 무게가 없습니다 — 2단계에 넣으세요` });
    if (!ciForm.noWater && ciFillKnown() && !noFillTare) {
        const fill = Number(ciForm.waterGiven) || 0;
        const big = ciForm.bottleSize === CI_BOTTLE_BIG;
        const cap = (big ? CI_BOTTLE_BIG : CI_BOTTLE_STD) * CI_FILL_OVER;
        if (fill > cap) {
            out.push({ hard: true, msg: big
                ? `채운 물 ${fill.toFixed(0)} mL — 1000 통에 들어갈 수 있는 양(${cap.toFixed(0)} mL)을 넘습니다. 채운 통 무게(소수점)를 다시 확인하세요`
                : `채운 물 ${fill.toFixed(0)} mL — 700 통 최대(${cap.toFixed(0)} mL)를 넘습니다. 1000 통을 걸었으면 2단계에서 「1000 통」을 고르세요. 아니면 채운 통 무게 오타(예: 7915 → 791.5)를 확인하세요` });
        } else if (fill < CI_FILL_MIN && String(ciForm._okLowFill) !== String(fill)) {
            out.push({ lowFill: true, val: fill, msg: `채운 물 ${fill.toFixed(0)} mL — 물을 가는 날인데 ${CI_FILL_MIN} mL 미만입니다` });
        }
    }
    return out;
}

// 확인받은 값을 기억한다. 값을 다시 고치면 다시 검사된다.
function ciMarkSane(list) {
    ciForm._okW = ciForm._okW || {};
    list.forEach(x => {
        if (x.rat) ciForm._okW[x.rat] = x.val;
        if (x.lowFill) ciForm._okLowFill = x.val;
    });
}

// 조제 카드의 「값이 맞습니다」 버튼 — 아파서 체중이 실제로 크게 빠진 개체는 확인하고 계산을 이어간다
function ciConfirmSanity() {
    const soft = ciSanityIssues().filter(x => !x.hard);
    if (!soft.length) { ciUpdateDose(); return; }
    if (!confirm('평소와 크게 다른 값입니다.\n\n· ' + soft.map(x => x.msg).join('\n· ') +
                 '\n\n오타가 아니라 실제로 잰 값이 맞습니까?\n(확인 → 이 값으로 지시량을 계산합니다)')) return;
    ciMarkSane(soft);
    ciUpdateDose();
}

function ciUpdateDose() {
    const box = document.getElementById('ci-dose');
    if (!box) return;
    // 저장 직전 검사용: 투약해야 하는 케이지인가 · 계산 대기 사유
    ciForm._doseNeed = false; ciForm._doseWait = null; ciForm._doseKept = false;

    const rule = ciGetMetforminRule();
    const occ = ciOccupants(ciCurrent);
    if (!rule || !occ.length) { ciForm._doseCc = 0; box.innerHTML = ''; return; }
    ciForm._doseSub = rule.substance;

    // 물을 안 갈면 약도 새로 넣지 않는다
    if (ciForm.noWater) {
        ciForm._doseCc = 0;
        box.innerHTML = `<div class="card" style="background:var(--paper);">
            <b style="color:var(--ink-soft);">물을 그대로 두므로 ${ciEsc(rule.substance)}도 추가하지 않습니다.</b>
        </div>`;
        return;
    }

    const win = new Map(occ.map(r => [r.ratId, ciDoseWindow(r, rule)]));
    const started = occ.filter(r => win.get(r.ratId) === 'on');
    if (!started.length) {
        ciForm._doseCc = 0;
        // 기준 날짜가 비어 있으면 영영 시작되지 않는다. '시작 전'과 구분해서 알린다.
        const noDate = occ.filter(r => win.get(r.ratId) === 'nodate');
        if (noDate.length) {
            box.innerHTML = `<div class="card" style="background:var(--stock-canary-soft); border:1px solid #E3C55C;">
                <b style="color:#7a5c00;">${ciEsc(rule.substance)} 투약 시작일을 판정할 수 없습니다</b>
                <div style="font-size:0.8rem; color:#7a5c00; margin-top:4px;">
                    ${noDate.map(r => ciEsc(r.ratId)).join(', ')} 의 ${ciEsc(rule.startAnchor)} 날짜가 비어 있습니다.<br>
                    날짜를 넣기 전까지 투약이 시작되지 않습니다.
                </div>
            </div>`;
        } else if (occ.every(r => win.get(r.ratId) === 'after')) {
            box.innerHTML = `<div class="card" style="background:var(--paper);">
                <b style="color:var(--ink-soft);">${ciEsc(rule.substance)} 투약 종료</b>
                <div style="font-size:0.8rem; color:var(--ink-soft); margin-top:4px;">물만 채우세요.</div>
            </div>`;
        } else {
            box.innerHTML = `<div class="card" style="background:var(--paper);">
                <b style="color:var(--ink-soft);">${ciEsc(rule.substance)} 아직 시작 전</b>
                <div style="font-size:0.8rem; color:var(--ink-soft); margin-top:4px;">물만 채우세요.</div>
            </div>`;
        }
        return;
    }

    // 지금 채우는 물은 앞으로 며칠간 마실 물이다.
    // 오늘 사망으로 표시한 개체는 그 물을 마시지 않으므로 계산에서 뺀다.
    const alive = occ.filter(r => !((ciForm.rats && ciForm.rats[r.ratId]) || {}).dead);
    if (!alive.length) {
        ciForm._doseCc = 0; ciForm._doseMg = 0;
        box.innerHTML = `<div class="card" style="background:var(--paper);">
            <b style="color:var(--ink-soft);">이 케이지에 남는 개체가 없어 ${ciEsc(rule.substance)}을 넣지 않습니다.</b>
        </div>`;
        return;
    }
    ciForm._doseNeed = true;

    // 오늘 이미 저장한 케이지를 다시 연 경우: 채운 물이 그대로면 원액은 이미 물통에 들어가 있다.
    // 다시 계산하면 오늘 행까지 섞인 기록으로 다른 값이 나와, 실제로 넣은 양이 덮어써졌다 (2026-10-26).
    const sv = ciForm._savedRow;
    if (sv && Number(sv.doseCc) > 0 && Math.abs((Number(ciForm.waterGiven) || 0) - Number(sv.fillWater)) < 0.05) {
        ciForm._doseCc = Number(sv.doseCc); ciForm._doseMg = Number(sv.doseMg) || 0;
        ciForm._doseGain = Number(sv.doseGain) || 1; ciForm._doseCeilRef = sv.doseCeilRef || null;
        ciForm._stockConc = Number(sv.stockConc) || Number(rule.stockConc) || null;
        ciForm._doseKept = true;
        box.innerHTML = `
        <div class="card" style="background:var(--ink); color:var(--paper); border-color:var(--ink);">
            <div style="font-size:0.72rem; letter-spacing:0.14em; font-weight:700; opacity:0.8;">조제 · 이미 넣은 양</div>
            <div class="mono" style="font-size:1.3rem; font-weight:bold; margin:5px 0;">
                물 ${Number(sv.fillWater).toFixed(0)} mL + ${ciEsc(rule.substance)} 원액 <span style="color:var(--stock-canary);">${Number(sv.doseCc).toFixed(1)} cc</span>
            </div>
            <div style="font-size:0.75rem; opacity:0.88;">
                ${ciEsc(sv.dateStr || '')} 저장 때 넣은 양입니다. 채운 물을 바꾸지 않았으므로 다시 계산하지 않고 그대로 남깁니다.
                원액을 더 넣지 마세요.
            </div>
        </div>`;
        return;
    }

    // 체중은 오늘 입력한 값 우선, 없으면 계산 불가
    let sumBW = 0, missing = [];
    alive.forEach(r => {
        const w = Number(((ciForm.rats && ciForm.rats[r.ratId]) || {}).weight);
        if (w > 0) sumBW += w; else missing.push(r.ratId);
    });

    const c = ciComputeIntake();

    // 예상 섭취량은 평일 구간에서만 가져온다. 주말이 낀 구간은 마리당 값이 달라
    // 그대로 쓰면 다음 회차 농도가 어긋난다 (계획서 9항).
    // 월요일 라운드가 바로 이 경우다 — 방금 잰 금→월 구간 대신 최근 평일 최대를 쓴다.
    // 이상·처치일로 표시한 구간은 방금 쟀더라도 쓰지 않는다.
    // 표시는 저장 뒤 '다음' 회차부터 걸러졌기 때문에, 정작 오늘 넣을 원액이
    // 그 못 쓸 값으로 계산되고 있었다. (누수면 섭취량이 부풀어 약이 적게 들어간다)
    const flagged = (ciForm.flags || []).length > 0;

    // 구간이 24시간 배수에서 크게 벗어나면 이번 값은 밤낮 비중에 치우쳐 있다.
    // 그런 날만 최근 평일 최대로 넘긴다. 평소에는 최신 값을 그대로 쓴다.
    const spanOff = c && !c.tooShort ? ciOffFrom24(c.hours) : 0;
    const spanOdd = spanOff > CI_SPAN_TOL_H;

    let expectedPc = null, pcSource = '';
    if (Number(ciForm.manualPc) > 0) {
        expectedPc = Number(ciForm.manualPc); pcSource = '손으로 입력';
    } else if (c && c.waterPc > 0 && !c.spansWeekend && !flagged && !spanOdd) {
        expectedPc = c.waterPc; pcSource = '이번 구간';
    } else if (ciRecentPc[ciCurrent]) {
        expectedPc = ciRecentPc[ciCurrent];
        const why = (c && c.spansWeekend) ? '주말이 껴서'
                  : (ciForm.flags || []).includes('수술일') ? '수술일이라'
                  : (ciForm.flags || []).includes('BP일') ? 'BP를 재느라 물을 몇 시간 못 마셔서'
                  : (ciForm.flags || []).includes('처치일') ? 'MR이 껴서'
                  : (ciForm.flags || []).includes('이상')   ? '이상이 있어서'
                  : spanOdd ? `구간이 24h에서 ${spanOff.toFixed(1)}h 벗어나서` : null;
        // 값은 평균이 아니라 최근 평일 '최대'다 (global.js recentWaterPc) — 화면 문구가 평균이라 해서 판단을 헷갈리게 했다 (2026-11-30 검토)
        pcSource = why ? `최근 평일 최대 (이번 구간은 ${why} 제외)` : '최근 평일 최대';
    } else if (ciRecentPcAny[ciCurrent]) {
        // 평일 기록이 아직 하나도 없으면 투약을 막는 것보다 주말 값이라도 쓰는 편이 낫다
        expectedPc = ciRecentPcAny[ciCurrent];
        pcSource = '주말 포함 구간 (평일 기록이 아직 없음)';
    }

    // 통을 다시 채우는 날인데 채운 통을 아직 저울에 안 올렸으면, 채울 물 칸에는
    // 지난번 채운 양이 기본값으로 들어 있을 뿐이다. 그 값으로 원액을 지시하면
    // 실제 채운 양과 농도가 어긋난다 (9/8 30번: 실제 500을 채웠는데 어제 값 311로 조제됨).
    if (!ciForm.noWater && !ciFillKnown()) {
        ciForm._doseCc = 0; ciForm._doseMg = 0;
        ciForm._doseWait = '물 채운 통 무게 미입력';
        box.innerHTML = `<div class="card" style="background:var(--stock-canary-soft); border:1px solid #E3C55C;">
            <b style="color:#7a5c00;">${ciEsc(rule.substance)} 지시량 계산 대기</b>
            <div style="font-size:0.8rem; color:#7a5c00; margin-top:4px;">
                <b>물 채운 통 무게를 먼저 넣으세요.</b> 지금 채울 물 값(${Number(ciForm.waterGiven).toFixed(0)} mL)은
                지난번 채운 양이 자동으로 들어온 것이라, 그대로 조제하면 농도가 틀립니다.
            </div>
        </div>`;
        return;
    }

    // 체중·채운 물 오타면 지시량도 그 배수로 튄다. 확인받기 전에는 계산하지 않는다.
    const insane = ciSanityIssues();
    if (insane.length) {
        ciForm._doseCc = 0; ciForm._doseMg = 0;
        ciForm._doseWait = insane.map(x => x.msg).join(' / ');
        const soft = !insane.some(x => x.hard);   // 전부 확인으로 넘길 수 있는 것일 때만 버튼
        box.innerHTML = `<div class="card" style="background:var(--stock-pink-soft); border:1px solid var(--stock-pink);">
            <b style="color:#7C2A30;">${ciEsc(rule.substance)} 지시량 계산 대기 · 입력값 확인</b>
            <div style="font-size:0.8rem; color:#7C2A30; margin-top:4px; line-height:1.55;">
                ${insane.map(x => '· ' + ciEsc(x.msg)).join('<br>')}<br>
                오타면 값을 고치세요. ${soft ? '실제로 잰 값이 맞으면 아래 버튼으로 확인하고 계산합니다.' : '이 항목은 확인으로 넘길 수 없습니다 — 값을 넣거나 고치세요.'}
            </div>
            ${soft ? `<button type="button" class="btn-small" onclick="ciConfirmSanity()"
                    style="margin-top:8px; background:var(--paper); color:#7C2A30; outline:1px solid var(--stock-pink);">값이 맞습니다 — 계산</button>` : ''}
        </div>`;
        return;
    }

    const fill = Number(ciForm.waterGiven) || 0;
    const stock = Number(rule.stockConc) || 0;

    // 하한 : 아파서 덜 마신 값으로 농도를 잡으면 회복하는 순간 과다투여가 된다.
    // 대비책 경로뿐 아니라 '이번 구간' 값에도 걸어야 한다.
    // (파일럿에서 이번 구간 마리당 1.5 mL 가 그대로 쓰여 원액 194 cc 가 나온 적이 있다)
    // 단, 고염식을 끊은 다음 날 처음 재는 구간(전환 뒤 첫 구간)은 하한을 옛 고염식 기준값으로 걸지 않는다 —
    // 끊어서 줄어든 게 정상인데 옛 값(마리당 80)으로 하한을 걸면 하루 더 1/3만 들어간다.
    // 고염식 중단 직후 7일(전환 주)은 따로 (global.js doseDietWindow): 끊은 뒤 잰 값의 최대 — 방금 잰 이번 구간도,
    // 주말 · BP · MR 구간도 넣는다(많이 마신 값은 농도를 낮추는 쪽) — 와 하한(끊기 전 평일 중앙값의 ¼, global.js DOSE_DIET_FLOOR_FRAC) 중 큰 것.
    const dietWin = ciDietWin[ciCurrent] || null;
    if (dietWin && !(Number(ciForm.manualPc) > 0)) {
        const nowPc = (c && !c.tooShort && c.waterPc > 0 && !(ciForm.flags || []).includes('이상')) ? c.waterPc : 0;
        const postMax = Math.max(dietWin.postMax || 0, nowPc);
        const pick = Math.max(postMax, dietWin.floor || 0);
        if (pick > 0) {
            expectedPc = pick;
            pcSource = `고염식 중단 ${dietWin.day}일째 — 끊은 뒤 최대 ${postMax > 0 ? postMax.toFixed(1) : '없음'}` +
                (dietWin.floor ? ` · 하한 ${dietWin.floor.toFixed(1)}(끊기 전 중앙값 ${dietWin.preMedian.toFixed(1)}의 ${DOSE_DIET_FLOOR_LABEL})` : '') + ' 중 큰 값';
        }
    }
    const dietNow = ciDietBase[ciCurrent] || {};
    const firstPost = !dietWin && dietNow.weak && dietNow.since && (ciDate || getTodayStr()) > dietNow.since && pcSource === '이번 구간';
    const floorPc = (firstPost || dietWin) ? 0 : (ciRecentPc[ciCurrent] || 0);
    if (firstPost) pcSource = '이번 구간 (고염식 중단 뒤 첫 구간)';
    if (!(Number(ciForm.manualPc) > 0) && floorPc > expectedPc) {
        expectedPc = floorPc;
        pcSource = '최근 최대 (이번 구간이 그보다 낮아 하한 적용)';
    }

    // 채우는 물이 예상 섭취의 몇 일치인가. 평일 3일치 · 금요일 4~5일치가 정상이다.
    // 섭취량이 비정상적으로 낮게 잡히면 이 값이 수십~수백 일치로 튀고, 그대로 두면
    // 물통 하나에 몇 g 을 타라는 지시가 나온다. 그때는 계산을 멈추고 손으로 받는다.
    const todayStr = ciDate || getTodayStr();
    const podOf = r => { const s = ciDateStr(r.surgeryDate);
        return s ? Math.round((new Date(todayStr + 'T00:00:00') - new Date(s + 'T00:00:00')) / 864e5) : null; };
    const rampDays = Number(rule.rampDays) || 0;

    // 농도 상한 (global.js doseCeilingRef). 결찰+램프가 모두 지난 뒤부터 최근 28일의 평일 최대를
    // 마셨을 때 rule.ceilingDose 가 되는 농도를 넘기지 않는다 — 아팠다 회복하는 첫 구간 대비.
    // 방금 잰 이번 구간도 넣는다(기준이 올라가기만 하니 안전 쪽).
    const ceilDose = Number(rule.ceilingDose) || 0;
    const maxConc = Number(rule.maxConc) || 0;
    const sinceDates = alive.map(r => ciDateStr(r.surgeryDate)).filter(Boolean)
        .map(s => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + rampDays);
                    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); });
    const ceilSince = sinceDates.length === alive.length ? sinceDates.sort().pop() : null;
    const dietBase = ciDietBase[ciCurrent] || { since: null, weak: false };
    if (dietBase.since && !(Number(ciForm.manualPc) > 0) && !firstPost && !dietWin) pcSource += dietBase.weak
        ? ' · 고염식 중단 당일 — 끊은 뒤 구간이 아직 없어 고염식 시절 기록 기준(농도 낮은 쪽)'
        : ` · 고염식 중단(${dietBase.since}) 뒤 구간만`;
    // 작업일 당일 행(다시 저장하는 경우)은 뺀다 — 첫 저장 때는 없던 행이라, 넣으면 재저장 지시량이 달라진다
    const histRows = (ciCageRows[ciCurrent] || []).filter(r => r.dateStr !== todayStr);
    let ceilRef = ceilDose > 0 ? doseCeilingRef(doseRowsAfterDiet(histRows, dietBase.since), { since: ceilSince, today: todayStr }) : null;
    if (ceilDose > 0 && ceilSince && todayStr >= ceilSince && c && c.waterPc > 0 && !c.spansWeekend && !flagged)
        ceilRef = Math.max(ceilRef || 0, c.waterPc);

    const daysWorth = (expectedPc > 0) ? fill / (expectedPc * alive.length) : Infinity;
    // 농도 상한이 걸리는 케이지는 7일치 장치를 건너뛴다. 상한이 최근 4주 최대 섭취 기준으로
    // 농도 위를 이미 막으므로, 섭취가 낮게 잡혀도 농도가 폭주하지 않는다.
    // 7일치 장치는 2마리 기준이라 한 마리만 남은 케이지에선 정상 섭취여도 700 mL가 8~13일치로 잡혀
    // 조제를 멈췄다 — 파일럿 29번이 04G0 사망 뒤 9/26부터 약 없이 물만 들어갔다(2026-09-29 발견).
    // 결찰 직후처럼 상한 기준이 아직 없을 때만 예전대로 막는다.
    const ceilOn = (ceilDose > 0 && ceilRef > 0) || maxConc > 0;
    const wild = daysWorth > CI_DAYS_CAP && !ceilOn;

    if (missing.length || !expectedPc || !stock || !fill || wild) {
        // 계산 못 하면 지시량도 0으로 — 이전 계산값이 남은 채 저장되면
        // 화면엔 지시가 없었는데 기록에는 투약한 것으로 남는다
        ciForm._doseCc = 0; ciForm._doseMg = 0;
        ciForm._doseWait = [missing.length ? '체중 미입력 ' + missing.join(', ') : '', !expectedPc ? '예상 섭취량 없음' : '',
                            !stock ? '원액 농도 미설정' : '', wild ? '예상 섭취량이 너무 낮음' : ''].filter(Boolean).join(' / ') || '계산 불가';
        box.innerHTML = `<div class="card" style="background:var(--stock-canary-soft); border:1px solid #E3C55C;">
            <b style="color:#7a5c00;">${ciEsc(rule.substance)} 지시량 계산 대기</b>
            <div style="font-size:0.8rem; color:#7a5c00; margin-top:4px;">
                ${missing.length ? `체중 미입력: ${missing.map(ciEsc).join(', ')}<br>` : ''}
                ${!expectedPc ? (flagged
                    ? '이 구간을 계산에서 뺐고, 대신 쓸 최근 기록도 없습니다.<br>'
                    : '이전 섭취 기록이 없어 예상 섭취량을 알 수 없습니다.<br>') : ''}
                ${!stock ? '코호트 설정에 원액 농도가 없습니다.<br>' : ''}
                ${wild ? `예상 섭취량이 마리당 <b>${(expectedPc || 0).toFixed(1)} mL/일</b>로 너무 낮습니다.
                    이대로 계산하면 채우는 물이 <b>${daysWorth.toFixed(0)}일치</b>가 되어
                    물통 하나에 원액을 몇십 cc씩 넣으라는 지시가 나옵니다.
                    쥐가 실제로 마실 만한 값을 손으로 넣으세요.<br>` : ''}
            </div>
            ${((!expectedPc || wild) && !missing.length && stock && fill) ? ciManualPcBox(rule, sumBW, alive.length, fill, stock) : ''}
        </div>`;
        return;
    }

    // 예상 섭취량은 '마리당 × 앞으로 남는 마리수' → 합치거나 죽어도 자동으로 맞음
    const expectedIntake = expectedPc * alive.length;

    // 부족분 이득 보정 (global.js doseGainFor). 결찰 후 rule.rampDays 안이면 유예.
    const rampActive = rampDays > 0 && alive.some(r => { const p = podOf(r); return p !== null && p < rampDays; });
    // 이번에 채운 물이 반동 구간에 마셔질 채움이면 이득을 얹지 않는다 (global.js doseGainFor 주석).
    // 플래그는 오늘 폼의 것, 잔량은 도착해서 잰 값 — 둘 다 이 화면만 안다. 대시보드는 예정된 BP/MR로만 판정한다.
    const handlingToday = (ciForm.flags || []).some(f => ['BP일', '처치일', '수술일'].includes(f));
    const ranDry = ciForm.waterRemaining !== '' && Number(ciForm.waterRemaining) < 30;
    const hold = rampActive    ? '결찰 직후 램프 구간 — 보정 유예'
               : dietWin       ? '고염식 중단 직후 7일 — 보정 유예'
               : handlingToday ? 'BP·처치·수술일 채움 — 반동 구간 대비 유예'
               : ranDry        ? '도착 시 물통 바닥 — 반동 구간 대비 유예' : null;
    const housingCfg = (ciConfig && ciConfig.housing) || {};
    const gi = doseGainFor(histRows, rule, {
        windowDays: Number(housingCfg.doseWindowDays) || 14,
        ledgerDays: Number(housingCfg.doseLedgerDays) || 0,
        today: todayStr, hold, skip: doseDietSkip(ciConfig, occ, todayStr) });
    const targetValue = Number(rule.value) * gi.gain;

    // 물통 안 총 부피 = 물 + 넣을 원액. 약도 그 안에 녹아 있으므로 농도는 총 부피 기준이다.
    // needMg = k × (물 + needMg/원액농도)  →  풀면 아래.  (원액 부피를 빼먹으면 약 1% 적게 들어간다)
    let k = targetValue * (sumBW / 1000) / expectedIntake;
    const kCap = (ceilDose > 0 && ceilRef > 0) ? ceilDose * (sumBW / 1000) / (ceilRef * alive.length) : Infinity;
    const capped = k > kCap;
    if (capped) k = kCap;
    // 물통 농도 천장(mg/mL) — 고농도 음수 기피 방지 (2026-12-09)
    const concCapped = maxConc > 0 && k > maxConc;
    if (concCapped) k = maxConc;
    const effTarget = k * expectedIntake / (sumBW / 1000);   // 예상대로 마시면 실제로 들어갈 양
    const needMg = (k < stock) ? (k * fill) / (1 - k / stock) : k * fill;
    const cc = needMg / stock;
    const totalVol = fill + cc;
    ciForm._doseCc = Number(cc.toFixed(1));
    ciForm._doseMg = Number(needMg.toFixed(1));
    ciForm._stockConc = stock;
    ciForm._doseGain = gi.gain;
    ciForm._doseCeilRef = (capped && !concCapped) ? Number(ceilRef.toFixed(1)) : null;

    const deadNow = occ.length - alive.length;
    const partial = started.filter(r => !((ciForm.rats && ciForm.rats[r.ratId]) || {}).dead).length !== alive.length;
    box.innerHTML = `
    <div class="card" style="background:var(--ink); color:var(--paper); border-color:var(--ink);">
        <div style="font-size:0.72rem; letter-spacing:0.14em; font-weight:700; opacity:0.8;">조제 지시 · 오늘 이 케이지</div>
        <div class="mono stamp-in" style="font-size:1.3rem; font-weight:bold; margin:5px 0;">
            물 ${fill.toFixed(0)} mL + ${ciEsc(rule.substance)} 원액 <span style="color:var(--stock-canary);">${cc.toFixed(1)} cc</span>
        </div>
        <div style="font-size:0.75rem; opacity:0.88;">
            총체중 <span class="mono">${sumBW.toFixed(0)}</span>g · 목표 <span class="mono">${rule.value}</span> mg/kg/day${gi.gain > 1
                ? ` × 이득 <span class="mono" style="color:var(--stock-canary);">${gi.gain.toFixed(2)}</span> = <span class="mono">${targetValue.toFixed(0)}</span><span style="opacity:0.8;"> (${ciEsc(gi.why)}, 상한 ${gi.cap})</span>`
                : (gi.cap > 1 ? `<span style="opacity:0.8;"> · 이득 1.00 (${ciEsc(gi.why)})</span>` : '')}${concCapped
                ? `<br><span style="color:var(--stock-canary);">최대 농도 상한 적용</span> — 음수 기피 방지를 위해 통 농도를 <span class="mono">${maxConc}</span> mg/mL로 제한했습니다. 예상대로 마시면 <span class="mono">${effTarget.toFixed(0)}</span> mg/kg/day<br>`
                : (capped
                ? `<br><span style="color:var(--stock-canary);">농도 상한 적용</span> — 최근 4주 최대 <span class="mono">${ceilRef.toFixed(0)}</span>mL/마리를 마셔도 <span class="mono">${ceilDose}</span>을 넘지 않게 낮췄습니다. 예상대로 마시면 <span class="mono">${effTarget.toFixed(0)}</span>mg/kg/day<br>`
                : '')} · 통 농도 <span class="mono">${k.toFixed(2)}</span> mg/mL · 필요 <span class="mono">${needMg.toFixed(0)}</span>mg
            · 예상섭취 <span class="mono">${expectedIntake.toFixed(0)}</span>mL<span style="opacity:0.8;"> (${pcSource})</span>
            · 채우는 물은 <b class="mono">${daysWorth.toFixed(1)}일치</b>${daysWorth > 5 ? ' ⚠' : ''}
            · 원액 <span class="mono">${stock}</span>mg/mL · 통 안 총량 <span class="mono">${totalVol.toFixed(0)}</span>mL
            ${deadNow ? `<br>사망 표시한 ${deadNow}마리는 빼고 ${alive.length}마리 기준으로 계산했습니다.` : ''}
        </div>
        ${partial ? `<div style="font-size:0.78rem; color:var(--stock-pink); margin-top:6px;">
            ⚠️ 같은 케이지인데 투약 구간이 아닌 개체가 있습니다 (투약 중 ${started.filter(r => !((ciForm.rats && ciForm.rats[r.ratId]) || {}).dead).length}/${alive.length}).
            ${alive.filter(r => win.get(r.ratId) !== 'on').map(r => `${ciEsc(r.ratId)}(${
                { before: '시작 전', after: '종료', nodate: '날짜 없음' }[win.get(r.ratId)]
            })`).join(', ')}<br>
            물통을 공유하므로 전원에게 들어갑니다.</div>` : ''}
    </div>`;
}

// ---------- 저장 ----------
// 저장은 쓰기가 여러 번 일어나 한두 초 걸린다. 그동안 화면이 그대로라
// 멈춘 줄 알고 다시 누르면 다음 케이지로 넘어가 그 케이지까지 저장돼 버렸다.
// 화면을 덮어 터치를 막고, 지금 뭘 하는 중인지 보여준다.
function ciBusy(on, msg) {
    let el = document.getElementById('ci-busy');
    if (!on) { if (el) el.remove(); return; }
    if (!el) {
        el = document.createElement('div');
        el.id = 'ci-busy';
        el.style.cssText = 'position:fixed; inset:0; z-index:99998; background:rgba(255,255,255,0.92);'
            + 'display:flex; flex-direction:column; align-items:center; justify-content:center;'
            + 'gap:16px; touch-action:none;';
        el.addEventListener('touchstart', e => e.preventDefault(), { passive: false });
        document.body.appendChild(el);
    }
    el.innerHTML = `
        <div style="width:54px; height:54px; border:5px solid var(--rule); border-top-color:var(--ink);
                    border-radius:50%; animation:ci-spin 0.8s linear infinite;"></div>
        <div style="font-size:1.15rem; font-weight:bold; color:var(--ink);">${msg || '저장 중입니다'}</div>
        <div style="font-size:0.9rem; color:var(--ink-soft);">끝나면 다음 케이지로 넘어갑니다. 누르지 말고 기다려주세요.</div>`;
}

function ciBackToList() { ciCurrent = null; ciRenderList(); }

// 투약·식이 날짜 자동 기록 (2026-11-23 사용자 요청).
// 규칙의 시작·끝은 설정이 계산하지만, 개체 문서의 날짜(랫드 상세 일정 · 논문 내보내기 · 노출 표)는
// 사건 기록·일괄 입력에서 손으로 넣어야 했다 — 전환일에 할 일이 많아 빠뜨리기 쉽다 (11/23 C1403·1404 투약 시작 누락).
// 실제로 한 날, 비어 있는 칸만 채운다 (이미 적힌 날짜는 손대지 않는다):
//   원액을 넣었다                                   → 투약(물) 시작 doseStartDate
//   사료를 갈았고, 고염 규칙이 어제는 없다가 오늘 들어감     → 고염식 시작 naclStartDate (OVX 다음날)
//   사료를 갈았고, 고염 규칙이 어제까지 들어가다 오늘 빠짐   → 고염식 중단 naclEndDate (C14 G3)
//   사료를 갈았고, BAPN 규칙이 어제는 없다가 오늘 들어감    → BAPN 시작 bapnStartDate
//     (free base → fumarate 전환일은 어제도 BAPN이 있었으므로 해당 없음)
// naclEndDate 는 doseRuleWindow 에서 설정보다 우선하지만, 설정이 '오늘 빠짐'이라 판정한 날을 그대로 적으므로 결과가 같다.
function ciDateStamps(occ, feed, dateStr, cageId) {
    const out = {};
    if (!occ || !occ.length || !dateStr) return out;
    const put = (k) => occ.forEach(r => { if (!r[k]) (out[r.ratId] = out[r.ratId] || {})[k] = dateStr; });
    if (Number(feed.doseMg) > 0) put('doseStartDate');
    const cfg = ciConfig;
    if (feed.noFood || !cfg) return out;
    const cage = ciCages.find(x => String(x.id) === String(cageId));
    const gkey = cageGroupKey(occ, cage);
    const rules = (cfg.dosing || []).filter(x => x.medium === 'food' && (x.groups || []).includes(gkey) && Number(x.value) > 0);
    const yday = doseShift(dateStr, -1);
    const on = (list, day) => list.some(x => doseRuleOnDate(x, occ, day));
    const salt = rules.filter(x => /NaCl|염/i.test(x.substance || ''));
    const bapn = rules.filter(x => /BAPN/i.test(x.substance || ''));
    if (salt.length && !on(salt, yday) && on(salt, dateStr)) put('naclStartDate');
    if (salt.length && on(salt, yday) && !on(salt, dateStr)) put('naclEndDate');
    if (bapn.length && !on(bapn, yday) && on(bapn, dateStr)) put('bapnStartDate');
    return out;
}
const CI_STAMP_NAME = { doseStartDate: '투약(물) 시작', naclStartDate: '고염식 시작', naclEndDate: '고염식 중단', bapnStartDate: 'BAPN 시작' };

async function ciSave() {
    if (!ciCurrent) return;
    if (ciSaving) return;              // 이미 저장 중 — 두 번째 누름은 무시한다
    // 화면을 켜둔 채 자정을 넘겼다. 작업일이 어제로 남아 있어 그대로 저장하면 어제 기록에 들어가거나 덮어쓴다.
    if (!ciDatePicked && ciDate && ciDate !== getTodayStr()) {
        const cageId = ciCurrent, was = ciDate;
        alert(`날짜가 바뀌었습니다 (${was} → ${getTodayStr()}).\n\n` +
              `이 화면은 ${was} 기준으로 열려 있어 그대로 저장하면 ${was} 기록에 들어갑니다.\n` +
              `작업일을 오늘로 바꾸고 다시 불러옵니다. 케이지를 다시 열었으니 값을 다시 넣고 저장하세요.\n` +
              `(${was} 자로 넣으려던 것이면 작업일을 직접 ${was}로 고르세요)`);
        await ciLoad(ciViewToken);    // 작업일을 오늘로 되돌린다
        if (ciCages.some(c => String(c.id) === String(cageId))) ciOpen(cageId);
        return;
    }
    ciSaving = true;
    const savingCage = ciCurrent;
    // 누르는 순간 화면에 보이던 지시량. 저장 중에 「이상」·채운 양 직접 입력 등으로 다시 계산되면 이것과 비교한다
    const shownDose = { cc: Number(ciForm._doseCc) || 0, mg: ciForm._doseMg, gain: ciForm._doseGain,
                        ceil: ciForm._doseCeilRef, stock: ciForm._stockConc };
    const savingNumber = (ciCages.find(x => String(x.id) === savingCage) || {}).number || savingCage;
    ciBusy(true, `${savingNumber}번 케이지 저장 중`);
    try {

    // 화면을 열어둔 사이에 케이지 현황에서 쥐를 옮기면 개체 목록과 입력 폼이 어긋난다.
    // 그대로 저장하면 ciForm.rats[개체]가 없어 저장이 통째로 실패했다. 먼저 맞춰본다.
    const fresh = await db.collection('ratHousing').where('to', '==', null).get();
    const nowIds = [], deadOpen = [];
    fresh.forEach(d => {
        const v = d.data();
        if (String(v.cageId) !== String(savingCage)) return;
        const rat = ciRats.find(r => r.ratId === v.ratId);
        if (!rat) return;
        // 사망 저장 뒤 재실 종료가 실패하면 재실이 열린 채 남는다. 비교에 넣으면 '재실이 바뀌었습니다'가 끝없이 뜬다
        if (rat.status === '사망') { deadOpen.push(v.ratId); return; }
        nowIds.push(v.ratId);
    });
    if (deadOpen.length && confirm(
        `사망 처리된 개체의 재실이 아직 열려 있습니다: ${deadOpen.join(', ')}\n\n` +
        `열린 채 두면 죽은 개체가 마리·일에 계속 잡혀 섭취량이 낮게 계산됩니다. 지금 닫을까요?`)) {
        const fail = [];
        for (const id of deadOpen) {
            if (await closeOpenHousing(id, '사망') < 0) fail.push(id);
            else ciAllHousing.forEach(h => { if (h.ratId === id && !h.to) h.to = firebase.firestore.Timestamp.now(); });
        }
        if (fail.length) alert(`재실 종료 실패: ${fail.join(', ')}\n「케이지 현황」에서 재실을 닫아주세요. 이 케이지 저장은 계속합니다.`);
    }
    const formIds = Object.keys(ciForm.rats || {});
    const changed = nowIds.length !== formIds.length || nowIds.some(id => !formIds.includes(id));
    if (changed) {
        alert(`이 케이지의 재실이 화면을 연 뒤에 바뀌었습니다.\n\n` +
              `화면: ${formIds.join(', ') || '없음'}\n지금: ${nowIds.join(', ') || '없음'}\n\n` +
              `최신 상태로 다시 불러옵니다. 입력값을 확인하고 다시 저장해주세요.`);
        ciSaving = false; ciBusy(false);
        await ciLoad(ciViewToken);
        ciOpen(savingCage);
        return;
    }

    const occ = ciOccupants(savingCage);
    const c = ciComputeIntake();

    // MR일에 내려가기 전 물을 넣었으면 그 시각이 있어야 구간을 끊을 수 있다
    {
        const mrIssue = ciMrTimeIssue();
        if (mrIssue) {
            alert(`${mrIssue}.

1단계 「잰 시각」에 MR실로 내려가기 전 물통을 잰 시각을 넣으세요.
` +
                  `안 쟀으면 물 칸을 비우고 저장하면 됩니다 (이 구간만 계산에서 빠집니다).`);
            ciSaving = false; ciBusy(false);
            return;
        }
    }

    // 채혈: 시각이 그날 라운드 구간 안에 있어야 도달량과 짝지을 수 있다. 튜브 ID는 비면 한 번 묻는다
    {
        const issues = ciBloodIssues(occ);
        if (issues.length) {
            alert('채혈 기록을 확인해주세요.\n\n· ' + issues.join('\n· ') +
                  '\n\n채혈은 라운딩 전에 하므로 지난 라운드 뒤 · 지금 전 시각이어야 합니다.\n채혈하지 않았으면 그 개체의 「채혈」을 ✕로 접으세요.');
            ciSaving = false; ciBusy(false);
            return;
        }
        const noTube = occ.filter(r => { const f = (ciForm.rats || {})[r.ratId]; return f && f.blood && !String(f.bloodTube || '').trim(); });
        if (noTube.length && !confirm(`튜브 ID 없이 채혈을 저장합니다: ${noTube.map(r => r.ratId).join(', ')}\n\n나중에 개체 상세에서 넣을 수 있습니다. 계속할까요?`)) {
            ciSaving = false; ciBusy(false);
            return;
        }
    }

    // 잔량이 지난번 채운 양보다 많으면 마신 양이 음수가 된다. 물리적으로 불가능하므로
    // 측정이나 입력이 틀린 것이다 — 저울 영점, 사료 흘림 주워 담김, 통 짝 바뀜 등.
    // 소량(측정 오차 범위)은 조용히 넘어가고, 그 이상이면 저장 전에 알린다.
    // (실제로 사료 '마심'이 -3 g 으로 저장돼 섭취량 평균을 끌어내린 일이 있다)
    if (c && !c.tooShort) {
        const probs = [];
        // 물은 로스 추정이 섞여 있어 -5 mL 까지는 추정 오차로 본다.
        // 사료는 보정이 없으므로 저울 흔들림(-2 g)을 넘는 음수는 전부 이상하다.
        if (typeof c.water === 'number' && c.water < -5)
            probs.push(`물 마심이 ${c.water.toFixed(0)} mL — 잔량(${ciForm.waterRemaining} g)이 지난번 채운 양보다 많습니다`);
        if (typeof c.food === 'number' && c.food !== null && c.food < -2)
            probs.push(`사료 마심이 ${c.food.toFixed(1)} g — 잔량(${ciForm.foodRemaining} g)이 지난번 채운 양(전 회차)보다 많습니다`);
        if (probs.length && !confirm(
            '측정값이 앞뒤가 맞지 않습니다.\n\n· ' + probs.join('\n· ') +
            '\n\n저울값을 다시 확인해주세요. 이대로 저장하면 음수 섭취량이 기록에 남습니다.' +
            '\n\n그래도 저장할까요?')) {
            ciSaving = false; ciBusy(false);
            return;
        }
    }

    // 큰 쪽 이상값도 저장 전에 한 번 더 잡는다 — 화면의 경고를 못 보고 지나쳤을 때의
    // 마지막 그물. 긴가민가한 값이 표시 없이 저장되면 나중엔 아무도 판정 못 한다.
    if (c && !c.tooShort && !ciForm.flags.includes('이상')) {
        const susp = ciWaterPcSuspect(c);
        if (susp) {
            const really = confirm(
                `물 섭취가 마리당 ${susp.pc.toFixed(0)} mL/일로 비정상적으로 큽니다.\n(${susp.why})\n\n` +
                `물통 누수·엎어짐·저울값·빈 통 무게를 지금 확인해주세요.\n\n` +
                `실제로 이만큼 마신 게 맞습니까?\n(맞으면 확인 → 그대로 저장)`);
            if (!really) {
                if (confirm(
                    `이 구간에 「이상」을 표시하고 저장할까요?\n` +
                    `잰 값은 그대로 남고, 섭취량 기준·조제 계산에서만 빠집니다.\n\n` +
                    `(취소하면 저장하지 않습니다 — 값을 고친 뒤 다시 저장하세요)`)) {
                    ciForm.flags.push('이상');
                } else {
                    ciSaving = false; ciBusy(false);
                    return;
                }
            }
        }
    }

    // 전환일인데 군 배정 전(G0) — 사료·투약이 배정 뒤 군을 봐야 한다 (global.js cageTodayItems)
    if ((ciForm._today || []).some(i => i.kind === 'unassigned') &&
        !confirm('이 케이지는 아직 군 배정 전(G0)인데 사료 전환일이 왔습니다.\n「사건 기록 → 군 배정」을 먼저 해야 이 케이지에 넣을 사료(고염/일반 염도)와 메트포민이 정해집니다.\n\n그래도 지금 저장할까요?')) {
        ciSaving = false; ciBusy(false);
        return;
    }

    // 사료 교체일(= 투약 시작일)에 물을 안 갈면 투약 시작이 사료와 어긋난다 (global.js cageTodayItems)
    if ((ciForm._today || []).some(i => i.kind === 'food') && ciForm.noWater &&
        !confirm('오늘은 사료 교체일이라 물도 같이 갈아야 합니다 (투약 시작이 사료 시작과 같은 날이어야 합니다).\n\n그래도 물을 안 갈고 저장할까요?')) {
        ciSaving = false; ciBusy(false);
        return;
    }

    const now = firebase.firestore.Timestamp.fromDate(new Date(ciWorkMs()));
    const dateStr = ciDate || getTodayStr();
    const by = (firebase.auth().currentUser && firebase.auth().currentUser.email) || null;

    // 잰 값(잔량·체중)이 없어도 '채운 양'만 있는 날은 정상적인 기록이다.
    // 첫 급여처럼 비교할 지난 기록이 없으면 잴 잔량 자체가 없다.
    const measured = ciForm.waterRemaining !== '' || ciForm.foodRemaining !== '' ||
                     ciForm.waterScale !== '' ||
                     Object.values(ciForm.rats).some(f => f.weight !== '');
    const filled = !ciForm.noWater &&
                   (ciForm.fillScale !== '' || !ciBaseline(savingCage));

    // 물 · 사료를 하나도 안 재고 사망만 표시한 저장 → 사망만 기록한다 (2026-11-09 사용자).
    // 파일럿 13.5처럼 측정을 멈춘 케이지는 「입력된 값이 없습니다」에 막혀 죽은 개체를 기록할 길이 없었다.
    // 급여 기록(cageFeeding)은 만들지 않는다 — 잔량 없는 행이 생기면 다음 구간 섭취량이 엉뚱한 기준에서 시작한다.
    const deadPicked = occ.filter(r => ((ciForm.rats || {})[r.ratId] || {}).dead);
    const noFeedInput = ciForm.waterRemaining === '' && ciForm.foodRemaining === '' && ciForm.waterScale === ''
                     && ciForm.fillScale === '' && !ciForm._fillManual;
    if (deadPicked.length && noFeedInput) {
        const bloodPicked = occ.filter(r => ((ciForm.rats || {})[r.ratId] || {}).blood);
        if (bloodPicked.length) {
            alert(`채혈(${bloodPicked.map(r => r.ratId).join(', ')})은 물 · 사료 잔량과 함께 저장해야 구간이 정해집니다.\n잔량을 넣고 저장하거나, 「채혈」을 접고 사망만 저장하세요.`);
            ciSaving = false; ciBusy(false);
            return;
        }
        const lastFeed = ciBaseline(savingCage);
        if (!confirm(`${deadPicked.map(r => r.ratId).join(', ')} 사망만 저장합니다.\n\n` +
                     `사망일 ${dateStr}${ciIsBackdated() ? ` (오늘 ${getTodayStr()} 아님 — 작업일로 고른 날)` : ''}\n` +
                     `물 · 사료를 재지 않았으므로 급여 기록은 만들지 않습니다.` +
                     (lastFeed ? `\n이 케이지 섭취량 기록은 마지막으로 잰 ${lastFeed.dateStr}에서 끝납니다.` : '') +
                     `\n\n날짜가 다르면 취소하고, 목록 화면 맨 위 「작업일」을 사망을 발견한 날로 바꾼 뒤 다시 저장하세요.\n계속할까요?`)) return;
        await ciSaveDeathOnly(savingCage, occ, deadPicked, dateStr, now, by);
        return;
    }

    if (!measured && !filled) {
        ciSaving = false; ciBusy(false);
        return alert('입력된 값이 없습니다.');
    }

    // ── 다음 구간 기준(물·사료 채움)이 0으로 굳는 사고 차단 (2026-12-09) ──
    // 12/7 MR일(10번 케이지)처럼 '사료 그대로 둠' + 빈 잔량 → foodGiven=0 이 무경고 저장되면
    // 다음 라운딩 섭취량이 마이너스로 깨진다. 전원 사망으로 케이지가 비는 경우만 예외.
    const allDead = occ.length > 0 && deadPicked.length === occ.length;
    if (!allDead) {
        if (ciForm.noFood && ciForm.foodRemaining === '') {
            ciSaving = false; ciBusy(false);
            return alert('「사료 그대로 둠」이 켜져 있는데 1단계 사료 잔량이 비어 있습니다.\n\n' +
                         '이대로 저장하면 채운 사료가 0 g으로 기록되어 다음 라운딩 섭취량이 마이너스가 됩니다.\n\n' +
                         '· 사료를 그대로 두려면 1단계에 지금 사료 잔량을 입력하세요.\n' +
                         '· 사료를 새로 채웠으면 2단계 「사료 그대로 둠」을 끄고 4단계 채운 사료를 입력하세요.');
        }
        if (ciForm.noWater && ciForm.waterRemaining === '') {
            ciSaving = false; ciBusy(false);
            return alert('「물 그대로 둠」이 켜져 있는데 1단계 물 잔량이 비어 있습니다.\n\n' +
                         '이대로 저장하면 채운 물이 0 mL로 기록되어 다음 라운딩 섭취량·투약 계산이 깨집니다.\n\n' +
                         '· 물을 그대로 두려면 1단계에 물 잔량을 입력하세요.\n' +
                         '· 물을 새로 갈았으면 2단계 「물 그대로 둠」을 끄세요.');
        }
        if (!ciForm.noFood && !(Number(ciForm.foodGiven) > 0)) {
            ciSaving = false; ciBusy(false);
            return alert('4단계 「채운 사료」가 0 g 이하이거나 비어 있습니다.\n\n' +
                         '이대로 저장하면 다음 라운딩 사료 섭취량이 마이너스가 됩니다. 채운 사료 무게(g)를 입력한 뒤 저장하세요.');
        }
        if (ciForm.noFood && !(Number(ciForm.foodGiven) > 0)) {
            if (!confirm('사료 잔량이 0 g인데 「사료 그대로 둠」이 켜져 있습니다.\n\n' +
                         '실제로 사료를 새로 채웠다면 취소하고 「사료 그대로 둠」을 끈 뒤 채운 사료를 입력하세요.\n' +
                         '정말 사료 없이 그대로 둘까요?')) {
                ciSaving = false; ciBusy(false);
                return;
            }
        }
    }

    // 물을 가는 날은 새 통을 건다 (2026-11-09 사용자). 그 통의 빈 무게를 안 넣었으면 등록된 값으로 뺀 것이라 한 번 묻는다.
    // 통마다 빈 무게가 몇 g씩 달라 채운 양 · 다음 구간 섭취량이 그만큼 어긋난다.
    if (!ciForm.noWater && ciTareOf(savingCage) > 0 && ciForm.fillScale !== '' && !(Number(ciForm.newTare) > 0)
        && ciFillTareOf() > 0) {
        if (!confirm(`2단계 「새 통 빈 무게」가 비어 있습니다.\n\n` +
                     `등록된 ${ciFillTareOf()} g을 빼서 채운 물을 ${Number(ciForm.waterGiven).toFixed(0)} mL로 계산했습니다.\n` +
                     `새로 건 통의 빈 무게가 이와 다르면 그만큼 채운 양이 틀립니다.\n\n` +
                     `이대로 저장할까요?\n(취소 → 2단계에 빈 무게를 넣고 다시 저장)`)) return;
    }

    // 채운 통 무게 없이 저장되면 채울 물 칸의 기본값(지난번 채운 양)이 오늘 채운 양으로 굳는다.
    // 9/8 30번이 그렇게 이틀 연속 311.6으로 남았다 — 실제로는 500을 채웠는데.
    // 채운 양은 다음 구간 섭취량의 기준이라 틀리면 내일 계산까지 같이 틀어진다.
    if (!ciForm.noWater && !ciFillKnown()) {
        const manual = prompt(
            `물 채운 통 무게가 비어 있습니다.\n\n` +
            `지금 채울 물 값 ${Number(ciForm.waterGiven).toFixed(0)} mL는 지난번 채운 양이 자동으로 들어온 것입니다. ` +
            `이대로 저장하면 오늘 채운 양이 틀리게 남고 내일 섭취량 계산이 어긋납니다.\n\n` +
            `채운 통을 저울에 올려 입력하는 것이 정확합니다. 저울을 쓸 수 없으면 채운 양(mL)을 여기 직접 넣으세요. ` +
            `취소하면 저장하지 않습니다.`, '');
        if (manual === null || !(Number(manual) > 0)) { ciSaving = false; ciBusy(false); return; }
        ciForm.waterGiven = Number(manual);
        ciForm._fillManual = true;
        ciForm.note = (ciForm.note ? ciForm.note + ' / ' : '') + `채운 양 ${Number(manual)} mL 저울 미측정, 직접 입력`;
    }

    // 체중·채운 물 오타 검사 (ciSanityIssues). 통 용량 초과는 막고, 나머지는 확인받는다.
    {
        const insane = ciSanityIssues();
        const hard = insane.filter(x => x.hard), soft = insane.filter(x => !x.hard);
        if (hard.length) {
            alert('저장할 수 없습니다.\n\n· ' + hard.map(x => x.msg).join('\n· ') + '\n\n값을 고친 뒤 다시 저장하세요.');
            return;
        }
        if (soft.length) {
            if (!confirm('평소와 크게 다른 값이 있습니다.\n\n· ' + soft.map(x => x.msg).join('\n· ') +
                         '\n\n오타가 아니라 실제로 잰 값이 맞습니까?\n(확인 → 이 값으로 저장 · 취소 → 저장하지 않음)')) return;
            ciMarkSane(soft);
        }
    }

    // 「이상」 표시·채운 양 직접 입력·값 확인으로 지시량이 바뀌었을 수 있다. 다시 계산해 화면과 맞춘다.
    // (예전엔 다시 계산하지 않아 낡은 값이나 0이 저장됐다 — 0이면 그 회차 메트포민이 기록에서 통째로 빠진다)
    ciUpdateDose();
    {
        const nowCc = Number(ciForm._doseCc) || 0;
        const tol = Math.max(0.2, shownDose.cc * 0.03);   // 몇 분 사이 구간 길이 변화로 생기는 소수점 차이는 무시
        if (shownDose.cc > 0 && nowCc > 0 && Math.abs(nowCc - shownDose.cc) <= tol) {
            // 화면에 보인 양을 넣었으므로 그 값을 그대로 남긴다
            ciForm._doseCc = shownDose.cc; ciForm._doseMg = shownDose.mg; ciForm._doseGain = shownDose.gain;
            ciForm._doseCeilRef = shownDose.ceil; ciForm._stockConc = shownDose.stock;
        } else if (nowCc > 0 && Math.abs(nowCc - shownDose.cc) > tol && !ciForm._doseKept) {
            if (!confirm(`${savingNumber}번 원액 지시량이 바뀌었습니다.\n\n` +
                         `화면에 보이던 값: ${shownDose.cc > 0 ? shownDose.cc.toFixed(1) + ' cc' : '없음(계산 대기)'}\n` +
                         `다시 계산한 값: ${nowCc.toFixed(1)} cc\n\n` +
                         `물통에 원액 ${nowCc.toFixed(1)} cc를 넣었거나 지금 넣을 것이면 확인 → 이 값으로 저장합니다.\n` +
                         `취소하면 저장하지 않고 화면에 새 지시를 보여줍니다.`)) {
                ciSaving = false; ciBusy(false);
                ciRenderForm();
                return;
            }
        }
        // 투약 케이지에 물을 가는데 원액 0 으로 저장되면 그 회차가 장부에서 빠진다. 계산 대기일 때만, 확인받고 넘긴다.
        if (ciForm._doseNeed && !(Number(ciForm._doseCc) > 0)) {
            if (!ciForm._doseWait) {
                alert('원액 지시량이 0으로 계산됐습니다. 저장하지 않습니다.\n화면의 조제 지시를 확인하고 다시 저장하세요.');
                ciSaving = false; ciBusy(false);
                ciRenderForm();
                return;
            }
            if (!confirm(`${ciForm._doseSub || '메트포민'} 지시량이 「계산 대기」입니다.\n사유: ${ciForm._doseWait}\n\n` +
                         `메트포민 없이 저장할까요?\n(이번에 채운 물에는 원액이 들어가지 않은 것으로 기록됩니다)`)) return;
        }
    }

    // 소급 입력은 날짜를 보여주고 늘 확인받는다. 뒤에 이미 기록이 있으면 그 기록은 이 구간을 모른 채 계산돼 있다.
    if (ciIsBackdated()) {
        const later = ciLaterFeed[savingCage] || null;
        if (!confirm(
            `${dateStr} 자로 기록합니다 (오늘은 ${getTodayStr()}).\n\n` +
            (later ? `이 케이지에는 이후 기록(${later.dateStr})이 이미 있습니다.\n` +
                     `그 기록의 섭취량은 이 구간을 모른 채 계산되어 있어 자동으로 고쳐지지 않습니다.\n\n` : '') +
            `계속할까요?`)) return;
    }

    {
        // 계산에 쓴 상수를 그 기록에 함께 남긴다 → 나중에 설정을 바꿔도 과거가 변하지 않음
        const cageDoc = ciCages.find(x => String(x.id) === ciCurrent);
        const feed = {
            cageId: String(ciCurrent), cohort: String(ciCohort),
            // 군을 기록 자체에 박아둔다. 케이지가 비면 케이지의 군은 해제되므로
            // 분석이 '현재 케이지 상태'에 기대면 코호트가 끝난 순간 과거가 전부 미지정이 된다.
            group: cageGroupKey(occ, cageDoc),
            at: now, dateStr: dateStr,
            waterRemaining: ciForm.waterRemaining === '' ? null : Number(ciForm.waterRemaining),
            foodRemaining: ciForm.foodRemaining === '' ? null : Number(ciForm.foodRemaining),
            // waterGiven = 물통에 실제로 들어간 총 액체량(물 + 원액).
            // 다음 구간의 섭취량이 여기서 잔량을 빼므로 원액 부피도 포함해야 맞다.
            waterGiven: Number(ciForm.waterGiven) + (ciForm.noWater ? 0 : (Number(ciForm._doseCc) || 0)),
            fillWater: Number(ciForm.waterGiven),                                  // 물만
            fillScale: ciForm.fillScale === '' ? null : Number(ciForm.fillScale),  // 물 채운 통 무게 원본
            foodGiven: Number(ciForm.foodGiven),
            bottleCount: Number(ciForm.bottleCount) || 1,
            noWater: !!ciForm.noWater,
            noFood: !!ciForm.noFood,
            noRefill: !!(ciForm.noWater && ciForm.noFood),   // 옛 화면 호환
            ratCount: occ.length,
            ratIds: occ.map(r => r.ratId),
            // 이 구간 계산에 실제로 쓴 상수 (지난번에 건 통 기준 — 1000 통이면 그 값)
            evapPerHour: ciLossConsts(ciBaseline(ciCurrent)).evap,
            lossPerHandling: ciLossConsts(ciBaseline(ciCurrent)).hand,
            // 오늘 채워 건 통. 물을 그대로 두면 지난번 통이 그대로 걸려 있다.
            bottleSize: ciForm.noWater ? (ciIsBig(ciBaseline(ciCurrent)) ? CI_BOTTLE_BIG : CI_BOTTLE_STD)
                                       : (ciForm.bottleSize === CI_BOTTLE_BIG ? CI_BOTTLE_BIG : CI_BOTTLE_STD),
            // 저울에 찍힌 원본값과 그때 쓴 빈 통 무게를 같이 남긴다.
            // 나중에 빈 통 무게가 틀린 걸로 밝혀져도 원본이 있으면 되돌려 계산할 수 있다.
            waterScale: ciForm.waterScale === '' ? null : Number(ciForm.waterScale),
            bottleTare: ciTareOf(ciCurrent),        // 잔량을 잰 통(= 떼어낸 옛 통)의 빈 무게
            // 통을 간 날은 채워서 다는 게 새 통이라 빈 무게가 다르다.
            // 두 값을 따로 남겨야 나중에 저울 원본값에서 되돌려 계산할 수 있다.
            fillBottleTare: ciFillTareOf(),
            flags: ciForm.flags.concat(
                (c && !c.tooShort && c.housingChanged) ? ['재실변동'] : [],
                Object.values(ciForm.rats).some(f => f.dead) ? ['사망발생'] : []),
            note: ciForm.note || '',
            by: by
        };
        if (c && !c.tooShort) {
            feed.handlings = c.handlings;
            feed.lossTotal = Number(c.loss.toFixed(2));
            feed.intervalHours = Number(c.hours.toFixed(2));
            // 도달량 분모 (global.js rowKgDays). 못 구했으면 null — 덮어쓸 때 옛 값이 merge 로 남지 않게
            feed.kgDays = c.kgDays > 0 ? Number(c.kgDays.toFixed(3)) : null;
            feed.waterConsumed = Number(c.water.toFixed(1));
            feed.foodConsumed = c.food === null ? null : Number(c.food.toFixed(1));
            feed.animalDays = Number(c.animalDays.toFixed(3));
            feed.waterPerCapita = c.waterPc === null ? null : Number(c.waterPc.toFixed(1));
            feed.foodPerCapita = c.foodPc === null ? null : Number(c.foodPc.toFixed(1));
        } else {
            // 계산 못 한 저장(잔량 미입력 등)이 오늘 기록을 덮어쓸 때,
            // merge로 이전 파생값이 살아남으면 실제 입력과 어긋난 값이 남는다. 명시적으로 비운다.
            feed.handlings = null; feed.lossTotal = null; feed.intervalHours = null;
            feed.waterConsumed = null; feed.foodConsumed = null; feed.animalDays = null;
            feed.waterPerCapita = null; feed.foodPerCapita = null; feed.kgDays = null;
        }
        // MR일 (2026-11-30): 물은 내려가기 전에 잰 시각(waterAt)까지 — intervalHours · animalDays · kgDays 가 그 구간이다.
        // 사료는 지금까지라 구간을 따로 남긴다 (foodPerCapita 는 이미 그 구간으로 나눈 값).
        // 측정이 멀쩡하므로 「처치일」(통째로 제외) 대신 「MR일」로 남긴다 — BP일처럼 기록·통계에는 들어가고
        // 플래그가 있어 농도 기준값에서만 빠진다. 평소 기록은 null — 덮어쓸 때 옛 값이 merge 로 남지 않게.
        const mrRow = !!(c && !c.tooShort && c.mr);
        feed.waterAt = mrRow ? firebase.firestore.Timestamp.fromDate(new Date(c.waterEndMs)) : null;
        feed.foodIntervalHours = mrRow ? Number(c.foodHours.toFixed(2)) : null;
        feed.foodAnimalDays = mrRow ? Number(c.foodAnimalDays.toFixed(3)) : null;
        feed.foodKgDays = (mrRow && c.foodKgDays > 0) ? Number(c.foodKgDays.toFixed(3)) : null;
        if (mrRow) feed.flags = feed.flags.map(f => f === '처치일' ? 'MR일' : f);
        // 투약량도 항상 이번 화면이 계산한 값으로 쓴다 (0이면 0으로 — 낡은 값 잔존 방지)
        feed.doseCc = Number(ciForm._doseCc) || 0;
        feed.doseMg = Number(ciForm._doseMg) || 0;
        feed.doseGain = feed.doseCc > 0 ? (Number(ciForm._doseGain) || 1) : null;   // 부족분 보정 배수 (1 = 없음)
        // 농도 상한이 걸렸으면 그 기준 섭취량(mL/마리·일). 안 걸렸으면 null — 나중에 상한이 얼마나 자주 걸렸는지 본다
        feed.doseCeilRef = feed.doseCc > 0 ? (ciForm._doseCeilRef || null) : null;
        feed.stockConc = feed.doseCc > 0 ? (ciForm._stockConc || null) : null;
        // 예상 섭취량을 손으로 넣었으면 남긴다 — 나중에 이상값을 만났을 때 판단 근거가 된다
        feed.manualPerCapita = Number(ciForm.manualPc) > 0 ? Number(ciForm.manualPc) : null;
        // 다음 라운드 조제량을 미리 계산하려면 체중이 필요하다.
        // 투약을 아직 안 하는 케이지도 남겨둬야 '이번에 새로 시작하는 케이지'까지 예측된다.
        // 오늘 사망한 개체는 다음 구간에 없으므로 예측용 합계에서 뺀다.
        // (개체별 체중은 measurements에 그대로 남으므로 기록이 사라지진 않는다)
        const fv = r => (ciForm.rats && ciForm.rats[r.ratId]) || {};
        const aliveNow = occ.filter(r => !fv(r).dead);
        const bwSum = aliveNow.reduce((a, r) => a + (Number(fv(r).weight) || 0), 0);
        const bwAll = occ.reduce((a, r) => a + (Number(fv(r).weight) || 0), 0);
        feed.sumBW = bwSum > 0 ? Number(bwSum.toFixed(0)) : null;           // 없으면 null — 덮어쓸 때 옛 값 잔존 방지
        feed.sumBWMeasured = bwAll > 0 ? Number(bwAll.toFixed(0)) : null;   // 그날 실제로 잰 전체 합

        // 새로 건 통: 빈 무게를 기록에 남기고, 700 통이면 이 자리에 등록해 '다음 회차 잔량'에 쓴다.
        // 오늘 잔량은 위에서 이미 떼어낸 옛 통 무게로 계산됐다. 1000 통은 다음 회차에 fillBottleTare 로 읽는다.
        // (예전엔 「오늘 물통을 새것으로 갈았음」을 따로 켰다 — 물을 가는 날이 곧 통을 가는 날이라 합쳤다)
        let swapTo = null;
        const nt = Number(ciForm.newTare);
        feed.newBottleTare = (!ciForm.noWater && nt > 0) ? nt : null;
        if (!ciForm.noWater && nt > 0 && ciForm.bottleSize !== CI_BOTTLE_BIG) swapTo = nt;
        feed.bottleSwapped = !!swapTo;

        // 오늘 이미 입력한 케이지면 새로 만들지 않고 덮어쓴다.
        // (두 줄이 생기면 다음 구간이 '몇 분짜리'로 잡혀 섭취량 계산이 망가짐)
        const todaySnap = await db.collection('cageFeeding').where('dateStr', '==', dateStr).get();
        let existing = null;
        todaySnap.forEach(d => { if (String(d.data().cageId) === String(ciCurrent) && String(d.data().cohort) === String(ciCohort)) existing = d; });

        const ex = existing ? existing.data() : null;
        let restoreTare = null;     // 물통 교체를 취소한 재저장 → 자리 무게를 옛 통으로 되돌린다
        if (ex) {
            // 두 사람이 같은 케이지를 따로 넣는 경우를 잡으려고 누가·언제·무슨 값을 넣었는지 보여준다
            const exAt = ex.at && ex.at.toDate
                ? ex.at.toDate().toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '시각 모름';
            const v = x => (x === null || x === undefined || x === '') ? '-' : x;
            // 라운드를 저장한 뒤 죽은 개체(BP 중 사망 등)를 여기서 다시 저장하면 라운드 기록의 시각이 사망 시각으로 바뀌고
            // 「사망발생」이 붙어 살아 있던 구간이 통계에서 빠진다 (2026-12-02 C1439G0). 그런 사망은 개체 상세에서 저장한다.
            const deadNow = Object.entries(ciForm.rats || {}).filter(([, f]) => f.dead).map(([id]) => id)
                .filter(id => (ex.ratIds || []).includes(id));
            if (deadNow.length && !(ex.flags || []).includes('사망발생')) {
                if (confirm(`${deadNow.join(', ')}은(는) ${exAt}에 저장한 라운드 기록에 살아 있는 것으로 들어 있습니다.\n\n` +
                    `라운드 뒤에 죽었으면 「확인」 — 라운드 기록은 그대로 두고 개체 상세를 엽니다. 초록 「생존」 버튼을 눌러 사망일과 사인을 저장하세요.\n\n` +
                    `라운드 때 이미 죽어 있었으면 「취소」 — 이 화면에서 덮어써 사망을 저장합니다.`)) {
                    ciDraftClear();
                    if (typeof wfOpenDetail === 'function') wfOpenDetail(deadNow[0]);
                    return;
                }
            }
            if (!confirm(`${savingNumber}번은 ${dateStr === getTodayStr() ? '오늘' : dateStr} 이미 입력했습니다.\n\n` +
                `기존 기록 · ${ex.by || '입력자 모름'} · ${exAt}\n` +
                `  잔량  물 ${v(ex.waterRemaining)} g / 사료 ${v(ex.foodRemaining)} g\n` +
                `  채움  물 ${v(ex.fillWater ?? ex.waterGiven)} mL / 사료 ${v(ex.foodGiven)} g${Number(ex.doseCc) > 0 ? ` · 원액 ${ex.doseCc} cc` : ''}\n\n` +
                `덮어쓸까요?`)) return;
            if ((ex.by || null) !== (by || null) && !confirm(
                `이 기록은 다른 사람(${ex.by || '입력자 모름'})이 ${exAt}에 저장한 것입니다.\n` +
                `같은 케이지를 두 사람이 따로 넣고 있지 않은지 확인하세요.\n\n정말 덮어쓸까요?`)) return;

            // 이미 넣은 원액은 다시 계산한 값으로 덮지 않는다. 채운 물이 같으면 그대로, 바뀌었으면 실제로 넣은 양을 묻는다.
            if (Number(ex.doseCc) > 0 && !ciForm.noWater) {
                const fillNow = Number(ciForm.waterGiven) || 0;
                if (Math.abs(fillNow - Number(ex.fillWater)) < 0.05) {
                    feed.doseCc = Number(ex.doseCc); feed.doseMg = Number(ex.doseMg) || 0;
                    feed.doseGain = ex.doseGain ?? null; feed.doseCeilRef = ex.doseCeilRef ?? null;
                    feed.stockConc = ex.stockConc ?? feed.stockConc;
                    feed.waterGiven = Number(ex.waterGiven) || (fillNow + feed.doseCc);
                } else {
                    const ans = prompt(
                        `${savingNumber}번은 원액 ${ex.doseCc} cc를 넣은 것으로 저장돼 있는데, ` +
                        `채운 물이 ${v(ex.fillWater)} → ${fillNow.toFixed(0)} mL로 바뀌었습니다.\n\n` +
                        `원액을 이미 넣었습니까? 실제로 넣은 양(cc)을 적으세요.\n` +
                        `(지금 화면 지시량 ${feed.doseCc.toFixed(1)} cc · 아직 안 넣었으면 그 값을 적고 저장한 뒤 그만큼 넣으세요)`,
                        String(ex.doseCc));
                    if (ans === null) return;
                    const put = Number(Number(ans).toFixed(1));
                    if (String(ans).trim() === '' || !(put >= 0)) { alert('넣은 양을 숫자(cc)로 적어야 합니다. 저장하지 않습니다.'); return; }
                    if (Math.abs(put - feed.doseCc) >= 0.05) {
                        const st = Number(ciForm._stockConc) || Number(ex.stockConc) || 0;
                        feed.note = (feed.note ? feed.note + ' / ' : '') + `원액 실제 투입 ${put} cc 직접 입력 (지시 ${feed.doseCc.toFixed(1)} cc)`;
                        feed.doseCc = put;
                        feed.doseMg = Number((put * st).toFixed(1));
                        feed.stockConc = put > 0 ? (st || null) : null;
                        feed.doseGain = put > 0 ? (Number(ciForm._doseGain) || Number(ex.doseGain) || 1) : null;
                        if (!(put > 0)) feed.doseCeilRef = null;
                    }
                    feed.waterGiven = fillNow + put;
                }
            }

            // 사망이 있던 날 다시 저장하면 죽은 개체가 ratIds·ratCount 에서 빠지고 사망발생·재실변동 표시가 사라졌다
            // (merge 는 배열을 통째로 바꾼다). 그날 처음 저장한 재실 기준을 그대로 둔다.
            if ((ex.flags || []).includes('사망발생')) {
                feed.ratIds = Array.from(new Set((ex.ratIds || []).concat(feed.ratIds)));
                feed.ratCount = Number(ex.ratCount) || feed.ratIds.length;
                ['사망발생', '재실변동'].forEach(f => {
                    if ((ex.flags || []).includes(f) && !feed.flags.includes(f)) feed.flags.push(f);
                });
                if (Number(ex.animalDays) > 0 && typeof feed.animalDays === 'number') {
                    feed.animalDays = Number(ex.animalDays);
                    feed.kgDays = Number(ex.kgDays) > 0 ? Number(ex.kgDays) : null;
                    feed.waterPerCapita = typeof feed.waterConsumed === 'number' ? Number((feed.waterConsumed / feed.animalDays).toFixed(1)) : null;
                    feed.foodPerCapita = typeof feed.foodConsumed === 'number' ? Number((feed.foodConsumed / feed.animalDays).toFixed(1)) : null;
                }
                if (Number(ex.sumBWMeasured) > (Number(feed.sumBWMeasured) || 0)) feed.sumBWMeasured = Number(ex.sumBWMeasured);
            }

            // 물통 교체를 끄고 다시 저장: 교체 표시를 지우고, 자리에 등록했던 새 통 무게를 옛 통 무게로 되돌린다
            if (ex.bottleSwapped && !feed.bottleSwapped) {
                // 떼어낸 통이 1000 통이었으면 ex.bottleTare 는 1000 통 무게라 자리(700 통) 값으로 쓸 수 없다
                restoreTare = ciIsBig(ciBaseline(ciCurrent)) ? null : (Number(ex.bottleTare) || null);
                if (!restoreTare) alert(`물통 교체 표시는 지웁니다. 다만 이 자리의 빈 통 무게(지금 ${v(ex.newBottleTare)} g)를 되돌릴 값을 몰라 그대로 둡니다.\n「케이지 현황」에서 빈 통 무게를 확인해주세요.`);
            }
        }

        // 체중 → measurements, 상태 → dailyLogs (기존 구조 그대로)
        // 같은 날 다시 입력하면 줄이 쌓이지 않도록, 이 화면이 만든 오늘 기록은 덮어쓴다.
        // (source로 구분하므로 '상태 & 체중 기록' 화면에서 따로 넣은 값은 건드리지 않는다)
        const todayMeas = await db.collection('measurements').where('date', '==', dateStr).get();
        const todayLogs = await db.collection('dailyLogs').where('date', '==', dateStr).get();
        const findMine = (snap, ratId) => {
            let hit = null;
            snap.forEach(d => { const v = d.data(); if (v.ratId === ratId && v.source === 'cageInput') hit = d; });
            return hit;
        };

        // 점수·사망이 있는 개체의 rats 문서를 한 번에 찾아둔다.
        // (예전엔 개체마다 where 쿼리를 따로 날렸다 — 읽기 낭비에 저장도 그만큼 느렸다)
        const fvOf = r => (ciForm.rats && ciForm.rats[r.ratId]) || null;
        // 살아 있는 개체만 날짜를 찍는다 (오늘 사망 처리하는 개체는 제외)
        const stamps = ciDateStamps(occ.filter(r => !(fvOf(r) || {}).dead), feed, dateStr, ciCurrent);
        const needRatDoc = occ.filter(r => { const f = fvOf(r); return f && (f.dead || (f.act + f.fur + f.eye) > 0 || stamps[r.ratId] || f.blood || f._bloodSaved); })
                              .map(r => r.ratId);
        const ratRefs = {}, ratDocs = {};
        for (let i = 0; i < needRatDoc.length; i += 10) {    // 'in' 조건은 한 번에 10개까지
            const rs = await db.collection('rats').where('ratId', 'in', needRatDoc.slice(i, i + 10)).get();
            rs.forEach(d => { ratRefs[d.data().ratId] = d.ref; ratDocs[d.data().ratId] = d.data(); });
        }
        // 채혈 줄은 방금 읽은 문서의 bloodTests 에 더한다 (화면 캐시가 낡아 개체 상세에서 채운 값을 덮지 않도록)
        const bloodNext = {};
        occ.forEach(r => {
            const f = fvOf(r);
            if (!f || !ratRefs[r.ratId] || !(f.blood || f._bloodSaved)) return;
            const next = ciBloodNextList((ratDocs[r.ratId] || {}).bloodTests, f, dateStr);
            if (next) bloodNext[r.ratId] = next;
        });

        // 모든 문서 쓰기를 한 배치로 묶는다 — 전부 성공하거나 전부 실패한다.
        // 예전처럼 하나씩 기다리면 도중에 끊겼을 때 급여만 저장되고 체중은 없는
        // 반쪽 기록이 남았다. 배치는 그걸 막고, 왕복이 줄어 저장도 빠르다.
        const batch = db.batch();
        batch.set(existing ? existing.ref : db.collection('cageFeeding').doc(), feed, { merge: true });

        const deadRats = [], pendingMeas = {}, pendingLogs = {};
        for (const r of occ) {
            const f = fvOf(r);
            if (!f) continue;
            if (f.weight !== '' && Number(f.weight) > 0) {
                const payload = {
                    ratId: r.ratId, weight: Number(f.weight), date: dateStr,
                    timepoint: 'Manual', source: 'cageInput', cageId: String(ciCurrent),
                    timestamp: firebase.firestore.FieldValue.serverTimestamp()
                };
                const prev = findMine(todayMeas, r.ratId);
                batch.set(prev ? prev.ref : db.collection('measurements').doc(), payload, { merge: true });
                pendingMeas[r.ratId] = Number(f.weight);
            }
            const total = f.act + f.fur + f.eye;
            if (total > 0 || f.note || f.dead) {
                const payload = {
                    ratId: r.ratId, date: dateStr, timestamp: new Date().toLocaleTimeString(),
                    scores: { activity: f.act, fur: f.fur, eye: f.eye },
                    totalScore: total, note: f.note || '',
                    source: 'cageInput', cageId: String(ciCurrent),
                    createdAt: firebase.firestore.FieldValue.serverTimestamp()
                };
                const prev = findMine(todayLogs, r.ratId);
                batch.set(prev ? prev.ref : db.collection('dailyLogs').doc(), payload, { merge: true });
                pendingLogs[r.ratId] = { scores: payload.scores, note: payload.note };
            }
            if (f.dead) {
                deadRats.push(r);
                if (ratRefs[r.ratId])
                    batch.update(ratRefs[r.ratId], Object.assign({ status: '사망', deathDate: dateStr, deathFoundAt: now },
                                                                 bloodNext[r.ratId] ? { bloodTests: bloodNext[r.ratId] } : {}));
            } else if (ratRefs[r.ratId]) {
                const upd = Object.assign({}, stamps[r.ratId] || {});
                if (total > 0) upd.lastScore = total;
                if (bloodNext[r.ratId]) upd.bloodTests = bloodNext[r.ratId];
                if (Object.keys(upd).length) batch.update(ratRefs[r.ratId], upd);
            }
        }
        if (swapTo) batch.set(db.collection('cages').doc(String(ciCurrent)), { bottleTare: swapTo }, { merge: true });
        else if (restoreTare) batch.set(db.collection('cages').doc(String(ciCurrent)), { bottleTare: restoreTare }, { merge: true });

        await batch.commit();
        ciDraftClear();   // 저장됐으니 임시 입력은 필요 없다

        // 커밋이 끝난 뒤에만 메모리 캐시를 채운다 — 실패했는데 화면만 저장된 척하지 않도록.
        // (다시 열었을 때 되살리기용. 예전엔 화면을 처음 열 때만 채워서, 저장 후 다시 열면
        //  체중 칸이 비었고 그대로 저장하면 투약 지시량이 0으로 덮어써졌다)
        Object.assign(ciTodayMeas, pendingMeas);
        Object.assign(ciTodayLogs, pendingLogs);
        // 찍은 날짜를 화면의 개체에도 반영 (같은 날 재저장 때 다시 찍지 않도록) · 완료 배너에 한 줄로 알린다
        const stampKinds = new Set();
        Object.entries(stamps).forEach(([id, upd]) => {
            if (!ratRefs[id]) return;
            const rat = ciRats.find(x => x.ratId === id);
            if (rat) Object.assign(rat, upd);
            Object.keys(upd).forEach(k => stampKinds.add(k));
        });
        // 채혈 줄도 화면의 개체에 반영 — 같은 날 다시 열면 켠 채로 되살아나고, 다시 저장해도 줄이 늘지 않는다
        Object.entries(bloodNext).forEach(([id, list]) => {
            const rat = ciRats.find(x => x.ratId === id);
            if (rat) rat.bloodTests = list;
            const f = (ciForm.rats || {})[id];
            if (f) f._bloodSaved = !!f.blood;
        });
        const bloodN = Object.keys(bloodNext).filter(id => ((ciForm.rats || {})[id] || {}).blood).length;
        const stampText = [...stampKinds].map(k => `${CI_STAMP_NAME[k] || k} ${dateStr.slice(5).replace('-', '/')}`).join(' · ');
        if (swapTo || restoreTare) {
            const cg = ciCages.find(x => String(x.id) === ciCurrent);
            if (cg) cg.bottleTare = swapTo || restoreTare;
        }

        // 재실 종료는 공용 헬퍼로 (자체 배치) — 죽은 개체가 animal_days에 계속 잡히지 않게.
        // 상태 기록·급여는 위 배치로 이미 원자적으로 저장됐고, 여기가 끊겨도
        // 다음 저장이나 케이지 현황에서 재실만 다시 정리하면 된다.
        // 실패(-1)를 그냥 넘기면 재실이 열린 채 남아, 다음 저장 때 재실 비교가 계속 어긋났다
        const housingFail = [];
        for (const r of deadRats) { if (await closeOpenHousing(r.ratId, '사망') < 0) housingFail.push(r.ratId); }
        if (housingFail.length) alert(
            `사망과 급여 기록은 저장됐지만 ${housingFail.join(', ')}의 재실 종료가 실패했습니다 (네트워크 등).\n\n` +
            `그대로 두면 죽은 개체가 이 케이지 재실에 남아 마리·일이 부풀고 섭취량이 낮게 계산됩니다.\n` +
            `이 케이지를 다시 저장하면 닫을지 묻습니다 — 그때 확인을 누르거나, 「케이지 현황」에서 재실을 닫아주세요.`);
        // 사망일 = 발견일(오늘). 마지막 생존 확인일을 같이 남긴다 (global.js lastAliveDateFor)
        for (const r of deadRats) {
            try {
                const la = await lastAliveDateFor(r.ratId, dateStr);
                if (ratRefs[r.ratId]) await ratRefs[r.ratId].update({ lastAliveDate: la || null });
            } catch (e) { console.warn('lastAliveDate 저장 실패', r.ratId, e); }
        }

        clearRatsCache();
        // 오늘 이전 기록은 재입력의 비교 기준으로 계속 필요하다 — 오늘 것으로 덮기 전에 보존
        const lf = ciLastFeed[ciCurrent];
        if (lf && lf.dateStr !== dateStr) ciPrevFeed[ciCurrent] = lf;
        ciLastFeed[ciCurrent] = feed;
        ciDoneToday.add(String(ciCurrent));

        // 방금 계산한 지시량을 다음 케이지로 넘어가도 볼 수 있게 남긴다
        const savedCage = ciCages.find(x => String(x.id) === ciCurrent);
        ciLastSaved = {
            number: savedCage ? savedCage.number : ciCurrent,
            water: feed.waterGiven, food: feed.foodGiven,
            cc: feed.doseCc || 0, stock: feed.stockConc || null,
            stamped: stampText,
            blood: bloodN
        };

        const idx = ciCages.findIndex(x => String(x.id) === ciCurrent);
        const next = ciCages[idx + 1];

        // 사망 처리가 있었으면 재실 목록을 새로 읽는다
        if (Object.values(ciForm.rats).some(f => f.dead)) {
            const houseSnap = await db.collection('ratHousing').where('to', '==', null).get();
            ciHousing = [];
            houseSnap.forEach(d => { const v = d.data(); if (ciRats.some(r => r.ratId === v.ratId)) ciHousing.push(v); });
            const rats = await getRatsWithCache(true);
            ciRats = rats.filter(r => String(r.cohort) === String(ciCohort));
        }

        if (next) { ciOpen(next.id); window.scrollTo(0, 0); }
        else { ciBackToList(); window.scrollTo(0, 0); }

        // 사망 저장 → 사인 입력으로 이어준다. 라운드는 이 탭에 그대로 두고 상세는 새 탭에 연다.
        // 미루면 「미처리」 목록에 '사인 없음'으로 남아 잊히지 않는다.
        if (deadRats.length && typeof createNewTab === 'function'
            && confirm(`${deadRats.map(r => r.ratId).join(', ')} 사망으로 저장했습니다.\n\n지금 사인(COD)을 입력할까요?\n취소하면 「미처리」 목록에 남습니다.`)) {
            createNewTab('blank');
            go('detail', deadRats[0].ratId, activeTabId);
        }
    }
    } catch (e) {
        console.error(e);
        alert('저장 실패: ' + e.message);
    } finally {
        ciSaving = false;
        ciBusy(false);
    }
}

// 사망만 저장 (ciSave 에서 물 · 사료 입력이 하나도 없고 사망 표시만 있을 때).
// 개체 상태 · 사망일 · 그날 잰 체중 · 메모를 한 배치로 쓰고, 재실을 닫고, 마지막 생존 확인일을 남긴다.
// cageFeeding 행은 만들지 않는다. ciSave 의 try/finally 안에서 불리므로 저장 중 표시는 거기서 걷힌다.
async function ciSaveDeathOnly(cageId, occ, dead, dateStr, now, by) {
    const fv = r => (ciForm.rats && ciForm.rats[r.ratId]) || {};
    const ids = dead.map(r => r.ratId);
    const ratRefs = {};
    for (let i = 0; i < ids.length; i += 10) {
        const rs = await db.collection('rats').where('ratId', 'in', ids.slice(i, i + 10)).get();
        rs.forEach(d => { ratRefs[d.data().ratId] = d.ref; });
    }
    const missing = ids.filter(id => !ratRefs[id]);
    if (missing.length) { alert(`개체 문서를 찾지 못했습니다: ${missing.join(', ')}\n저장하지 않습니다.`); return; }

    const batch = db.batch();
    for (const r of occ) {
        const f = fv(r);
        // 체중을 쟀으면 남긴다 (사체 무게 포함) — 산 개체도 같이
        if (f.weight !== '' && Number(f.weight) > 0) {
            batch.set(db.collection('measurements').doc(), {
                ratId: r.ratId, weight: Number(f.weight), date: dateStr, timepoint: 'Manual',
                source: 'cageInput', cageId: String(cageId), timestamp: firebase.firestore.FieldValue.serverTimestamp()
            });
        }
        const total = (f.act || 0) + (f.fur || 0) + (f.eye || 0);
        if (total > 0 || f.note) {
            batch.set(db.collection('dailyLogs').doc(), {
                ratId: r.ratId, date: dateStr, timestamp: new Date().toLocaleTimeString(),
                scores: { activity: f.act || 0, fur: f.fur || 0, eye: f.eye || 0 }, totalScore: total, note: f.note || '',
                source: 'cageInput', cageId: String(cageId), createdAt: firebase.firestore.FieldValue.serverTimestamp()
            });
        }
    }
    dead.forEach(r => batch.update(ratRefs[r.ratId], { status: '사망', deathDate: dateStr, deathFoundAt: now }));
    await batch.commit();
    ciDraftClear();

    const housingFail = [];
    for (const r of dead) { if (await closeOpenHousing(r.ratId, '사망') < 0) housingFail.push(r.ratId); }
    if (housingFail.length) alert(`사망은 저장됐지만 ${housingFail.join(', ')}의 재실 종료가 실패했습니다.\n「케이지 현황」에서 재실을 닫아주세요.`);
    for (const r of dead) {
        try { await ratRefs[r.ratId].update({ lastAliveDate: (await lastAliveDateFor(r.ratId, dateStr)) || null }); }
        catch (e) { console.warn('lastAliveDate 저장 실패', r.ratId, e); }
    }

    clearRatsCache();
    if (typeof invalidateDashboardDom === 'function') invalidateDashboardDom();
    const houseSnap = await db.collection('ratHousing').where('to', '==', null).get();
    const rats = await getRatsWithCache(true);
    ciRats = rats.filter(r => String(r.cohort) === String(ciCohort));
    ciHousing = [];
    houseSnap.forEach(d => { const v = d.data(); if (ciRats.some(r => r.ratId === v.ratId)) ciHousing.push(v); });

    // 산 개체가 남았으면 같은 케이지를 다시 열고, 비었으면 목록으로
    if (ciOccupants(cageId).length) ciOpen(cageId);
    else { ciCurrent = null; await ciLoad(ciViewToken); }   // 빈 케이지는 목록에서 빠지게 새로 읽는다
    window.scrollTo(0, 0);

    if (typeof createNewTab === 'function'
        && confirm(`${ids.join(', ')} 사망(${dateStr})으로 저장했습니다.\n\n지금 사인(COD)을 입력할까요?\n취소하면 「미처리」 목록에 남습니다.`)) {
        createNewTab('blank');
        go('detail', ids[0], activeTabId);
    }
}

// (사망 처리는 ciSave의 저장 배치 + closeOpenHousing 으로 옮겨졌다.
//  상태 갱신이 다른 기록과 같은 배치에 묶여야 반쪽 저장이 안 생긴다.)

// ---------- 조제 지시 요약 ----------
async function ciShowPrepSheet() {
    const todayStr = ciDate || getTodayStr();
    // 오늘치를 한 번에 받아 케이지별로 나눈다 (복합 인덱스 불필요)
    const snap = await db.collection('cageFeeding').where('dateStr', '==', todayStr).get();
    const todayByCage = {};
    snap.forEach(d => { const v = d.data(); if (String(v.cohort) === String(ciCohort)) todayByCage[String(v.cageId)] = v; });

    const rows = [];
    ciCages.forEach(cage => {
        const v = todayByCage[String(cage.id)];
        if (!v) return;
        rows.push({ n: cage.number, water: v.waterGiven, food: v.foodGiven, cc: v.doseCc || 0, stock: v.stockConc });
    });
    rows.sort((a, b) => a.n - b.n);

    const dosed = rows.filter(r => r.cc > 0);
    const plain = rows.filter(r => !r.cc);
    const stock = dosed.length ? dosed[0].stock : null;

    const body = document.getElementById('ci-body');
    body.innerHTML = `
    <div class="card">
        <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:3px double var(--ink); padding-bottom:6px;">
            <h4 style="margin:0; color:var(--ink);">오늘 조제 지시</h4>
            <button class="btn-small db-tap" onclick="ciRenderList()" style="background:var(--paper); color:var(--ink); outline:1px solid var(--rule);">← 목록</button>
        </div>
        <div style="font-size:0.82rem; color:var(--ink-soft); margin:8px 0 12px;">
            <span class="mono">${todayStr}</span>${stock ? ` · 원액 <span class="mono">${stock}</span> mg/mL` : ''}
        </div>
        ${dosed.map(r => `
            <div style="display:flex; justify-content:space-between; padding:9px 4px; border-bottom:1px solid var(--rule);">
                <b class="mono">${ciEsc(r.n)}번</b>
                <span class="mono">물 ${r.water} mL &nbsp;+&nbsp; <b style="color:var(--ink);">원액 ${r.cc.toFixed(1)} cc</b></span>
            </div>`).join('')}
        ${plain.length ? `
        <div style="margin-top:12px; padding-top:10px; border-top:2px solid var(--ink);">
            ${plain.map(r => `
            <div style="display:flex; justify-content:space-between; padding:7px 4px; color:var(--ink-soft);">
                <b class="mono">${ciEsc(r.n)}번</b><span class="mono">물 ${r.water} mL <span style="font-size:0.8rem; font-family:var(--font-ui);">(원액 없음)</span></span>
            </div>`).join('')}
        </div>` : ''}
        <div style="margin-top:14px; padding:9px 11px; background:var(--paper); border:1px solid var(--rule); border-radius:2px; font-size:0.85rem;">
            ${(() => {
                // 케이지마다 실제로 넣은 무게가 다르다. 첫 케이지 값을 '전 케이지'로 단정하면
                // 나머지가 전부 그 값인 것처럼 보인다.
                const fed = rows.filter(r => typeof r.food === 'number');
                if (!fed.length) return '사료: 기록 없음';
                const uniq = [...new Set(fed.map(r => r.food))];
                if (uniq.length === 1) return `사료: 전 케이지 ${uniq[0]} g으로 리셋`;
                return `사료 (케이지마다 실제로 넣은 무게)<div style="margin-top:5px; color:var(--ink-soft);">`
                    + fed.map(r => `${ciEsc(r.n)}번 ${r.food} g`).join(' · ') + '</div>';
            })()}
        </div>
        ${ciStockSummary(dosed, stock)}
    </div>`;
}

// 원액은 사육실에 가기 전에 만들어야 하는데, 정확한 필요량은 그날 체중을 재봐야 안다.
// 그래서 오늘 쓴 양을 보여주고 그걸 기준으로 다음 교체일에 만들 양을 제안한다.
// 조제는 '물 N mL에 녹이기'가 아니라 '눈금 N mL까지 채우기'다.
// 가루가 부피를 차지하므로 전자는 농도가 몇 % 묽어진다.
function ciStockSummary(dosed, stock) {
    if (!dosed.length || !stock) return '';
    const usedCc = dosed.reduce((a, r) => a + r.cc, 0);
    const usedG = usedCc * stock / 1000;
    const suggestCc = Math.ceil((usedCc * 1.3) / 10) * 10;   // 30% 여유 후 10cc 단위로 올림
    const suggestG = suggestCc * stock / 1000;

    return `
    <div style="margin-top:10px; padding:11px 13px; background:var(--stock-green-soft); border:1px solid var(--approve); border-radius:2px;">
        <div style="font-size:0.85rem; color:var(--approve);">
            오늘 쓴 원액 <b class="mono">${usedCc.toFixed(1)} cc</b> (가루 <span class="mono">${usedG.toFixed(2)}</span> g)
        </div>
        <div style="font-size:0.85rem; color:var(--approve); margin-top:6px;">
            다음 교체일 조제 &nbsp;·&nbsp; 가루 <b class="mono">${suggestG.toFixed(1)} g</b>
            &nbsp;+&nbsp; 증류수로 <b>총 <span class="mono">${suggestCc}</span> mL 눈금까지</b>
            <span style="font-size:0.75rem; opacity:0.85;">(오늘보다 30% 여유)</span>
        </div>
        <div style="font-size:0.75rem; color:var(--approve); margin-top:5px; opacity:0.9;">
            물 ${suggestCc} mL에 녹이는 게 아니라, 가루를 넣고 눈금 ${suggestCc} mL까지 채웁니다.
        </div>
    </div>`;
}
