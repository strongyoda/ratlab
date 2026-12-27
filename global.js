const firebaseConfig = {
    apiKey: "AIzaSyCOrTBAQZ4WgFTT5Qk96k0Z_aTTVjKKQeI",
    authDomain: "nidd-lab.firebaseapp.com",
    projectId: "nidd-lab",
    storageBucket: "nidd-lab.firebasestorage.app",
    messagingSenderId: "959472997584",
    appId: "1:959472997584:web:d749f452f2cfc25e3d3ad5"
};
firebase.initializeApp(firebaseConfig);
const db = firebase.firestore();
console.log("🔥 파이어베이스 초기화 성공!"); // <- 이 줄을 추가!

// [로그인 유지] 세션을 기기에 저장 → 탭이 닫히거나 폰이 잠겨도 로그인 상태 유지
firebase.auth().setPersistence(firebase.auth.Auth.Persistence.LOCAL)
    .catch(e => console.error("로그인 유지 설정 실패:", e));

// ============================================================
//  군(group) 공용 헬퍼
//  군은 '쥐'의 속성이다. 케이지는 군을 소유하지 않는다.
//  (케이지 문서에 박아둔 group은 쥐의 군이 바뀌면 그대로 낡아버려,
//   같은 군의 쥐인데도 '군이 다르다'며 배정이 막히는 사고가 났었다)
// ============================================================

// 'G0' / 0 / '0' 을 모두 'G0'으로 맞춘다.
// 0을 falsy로 보고 기본값을 넣던 코드가 대조군(G0)을 G1으로 둔갑시켰다.
function normGroupKey(v) {
    if (v === null || v === undefined || v === '') return null;
    const s = String(v).trim().replace(/^[Gg]/, '');
    if (s === '') return null;
    return 'G' + (/^\d+$/.test(s) ? String(Number(s)) : s);
}

// 케이지의 군 = 지금 그 안에 있는 쥐들의 군.
// 아무도 없을 때만 케이지 문서에 남은 값을 참고값으로 쓴다.
function cageGroupKey(occupants, cageDoc) {
    for (const r of (occupants || [])) {
        const g = normGroupKey(r && r.group);
        if (g) return g;
    }
    return normGroupKey(cageDoc && cageDoc.group);
}

// ---------- 급여 기록(cageFeeding)의 군 표기 재계산 ----------
// 급여 기록에는 그 시점의 군을 박아둔다(케이지가 비면 케이지의 군은 풀리므로).
// 그런데 개체의 군을 나중에 정정하면 이미 박힌 표기는 옛 군 그대로 남는다.
// 재실 이력(ratHousing)으로 '그 시각에 그 케이지에 있던 개체'를 찾아 다시 계산한다.
async function feedingGroupFixes(cohort) {
    const [feedSnap, houseSnap, rats] = await Promise.all([
        db.collection('cageFeeding').where('cohort', '==', String(cohort)).get(),
        db.collection('ratHousing').get(),
        getRatsWithCache()
    ]);

    const groupOf = {};
    rats.forEach(r => { groupOf[r.ratId] = normGroupKey(r.group); });

    const house = [];
    houseSnap.forEach(d => house.push(d.data()));

    const ms = v => (v && v.toMillis) ? v.toMillis() : null;
    const fixes = [];

    feedSnap.forEach(d => {
        const v = d.data();
        // 기록 시각이 없으면 그 날의 끝으로 본다 (하루 한 번 도는 라운드라 충분)
        const at = ms(v.at) || (v.dateStr ? new Date(v.dateStr + 'T23:59:59').getTime() : null);
        if (at === null) return;

        const groups = new Set();
        house.forEach(h => {
            if (String(h.cageId) !== String(v.cageId)) return;
            const from = ms(h.from), to = ms(h.to);
            if (from === null || from > at) return;      // 아직 들어오기 전
            if (to !== null && to < at) return;          // 이미 나간 뒤
            const g = groupOf[h.ratId];
            if (g) groups.add(g);
        });

        if (groups.size !== 1) return;                   // 비었거나 섞였으면 손대지 않는다
        const want = Array.from(groups)[0];
        const have = normGroupKey(v.group);
        if (have === want) return;
        // C14부터 G0 = 배정 전(미배정). 전환 전 기록의 G0는 그때 사실이라 고치면 안 된다 —
        // 지금 군으로 바꾸면 공통 처치 기간 섭취가 메트포민군으로 집계된다 (2026-10-26 점검)
        if (have === 'G0' && Number(cohort) >= 14) return;
        fixes.push({ id: d.id, cageId: String(v.cageId), dateStr: v.dateStr || '', from: have, to: want });
    });

    fixes.sort((a, b) => String(a.dateStr).localeCompare(String(b.dateStr))
                      || Number(a.cageId) - Number(b.cageId));
    return fixes;
}

// 되돌릴 수 있게 '바꾸기 전 값'을 먼저 파일로 떨어뜨린다.
function feedingGroupBackup(fixes) {
    try {
        const blob = new Blob([JSON.stringify(fixes, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `backup_feedgroup_${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (e) { console.error('백업 파일 저장 실패:', e); }
}

async function applyFeedingGroupFixes(fixes) {
    for (let i = 0; i < fixes.length; i += 400) {
        const batch = db.batch();
        fixes.slice(i, i + 400).forEach(f => {
            batch.set(db.collection('cageFeeding').doc(f.id), { group: f.to }, { merge: true });
        });
        await batch.commit();
    }
    return fixes.length;
}

let currentScores = { act: 0, fur: 0, eye: 0 };
let allBPData = [];
let bpChartInstance = null;
let globalBpData = [];
let allRatsForDetail = [];
// [전역 변수 추가] 분석된 데이터를 임시 저장할 공간
let currentAnalyzedData = {};
// [추가] 데이터 절약을 위한 캐시 변수
let cachedRatsList = null;      // 쥐 목록 캐시
let lastCacheTime = 0;          // 마지막으로 불러온 시간
const CACHE_DURATION = 1000 * 60 * 5; // 5분 동안은 다시 안 불러옴 (시간 조절 가능)

// COD Global States
let codTargetDocId = null;  // For Detail Page (Direct DB Save)
let codTargetInputId = null; // For Admin Page (Input Update only)
let codTempData = { type: '', secondary: '', causes: [] };
// [신규] 차트 간 마우스 동기화(Crosshair)를 위한 전역 변수
let syncChartsSbp = []; // SBP 차트들 모음
let syncChartsWt = [];  // WT 차트들 모음
let activeCrosshairValSbp = null; // 현재 마우스가 가리키는 SBP 값
let activeCrosshairValWt = null;  // 현재 마우스가 가리키는 WT 값
// [최종] 십자선(Crosshair) 기능: X축 연동 + Y축 표시 + On/Off 제어
let activeCrosshairPoint = null; // 현재 마우스 위치
// [최종 보정] 가이드선 동기화 + 라벨 잘림 방지 + X축 라벨 추가
// [오류 해결] Chart.instances 객체 처리 및 라벨 잘림 방지 로직
// [최종] 가로선(Y축) 수치 기반 동기화 및 타입별 필터링
let isCrosshairEnabled = true;
let sharedXValue = null;
let sharedYValue = null; // 공유 데이터 수치(Y)
let sourceSyncType = null; // sbp 또는 wt
let activeChartId = null;
// [전역 상태] 개별 데이터 표시 여부
let isIndividualVisible = false;
let activeCodRatId = null;
let stagedPhotos = [];
// 전역 변수: 차트/데이터 캐시 및 필터 상태 관리
let trendScatterCharts = { low: null, high: null };
let trendScatterDataCache = { low: [], high: [] };
let trendTimepointsCache = [];
// [추가] 각 그룹별 현재 필터 상태 저장 (기본값 All)
let trendFilterState = { low: 'All', high: 'All' };
// [1단계] 비교 분석용 전역 변수 추가 (스크립트 상단 전역변수 모음 쪽에 붙여넣으세요)
let compScatterCharts = {};      // 차트 인스턴스 저장
let compScatterDataCache = {};   // 원본 데이터 저장
let compFilterState = {};        // 필터 상태 저장
let combinedData = [];
let maxW = 0;
let minW = 9999;


// --- 프레젠테이션 & 데이터 ---
let csvUploadData = [];
let bpAllData = [];

// --- 사진 뷰어(Photo Viewer) 드래그 관련 전역 변수들 ---
// (중복되지 않게 한 번만 선언합니다!)
let pvDragging = false;
let pvStartX = 0;
let pvStartY = 0;
let pvTranslateX = 0;
let pvTranslateY = 0;
let pvScale = 1;
let pvTransX = 0;
let pvTransY = 0;

// [추가] 차트 X축 모드 (시점 vs 주령 연속) 토글 전역 상태
window.isAgeMode = false;

// [추가] 하이브리드 시간축 모드 (수술 전=달력, 수술 후=POD)
//        localStorage 에 저장해서 새로고침/재접속 후에도 마지막 상태 유지
try {
    window.isHybridMode = localStorage.getItem('rlm_hybrid_mode') === 'true';
} catch (e) {
    window.isHybridMode = false;
}

window.toggleHybridMode = function() {
    window.isHybridMode = !window.isHybridMode;
    try { localStorage.setItem('rlm_hybrid_mode', String(window.isHybridMode)); } catch (e) {}
    // 단일 코호트 분석 화면일 때만 다시 그리기
    const view = appTabs.find(t => t.id === activeTabId)?.view;
    if (view === 'cohort') loadCohortDetail();
};

window.toggleXAxisMode = function() {
    window.isAgeMode = !window.isAgeMode;
    
    // 현재 열려있는 탭을 확인해서 차트를 다시 그림
    const view = appTabs.find(t => t.id === activeTabId)?.view;
    if (view === 'cohort') loadCohortDetail();
    else if (view === 'compare') {
        if (document.getElementById('cp-ui-grp').style.display === 'block') loadGroupComparison();
        else loadCohortComparison();
    }
    else if (view === 'trend') analyzeTrend();
};


// globals.js 에 있는 코드를 이 코드로 덮어씌워 주세요.
window.observer = new MutationObserver(() => {
    const dropzone = document.querySelector('[id^="photo-dropzone-"]');
    if (dropzone) {
        window.currentRatDocId = dropzone.id.replace('photo-dropzone-', '');
    } else {
        window.currentRatDocId = null;
        window.stagedPhotos = [];
    }
});
window.addEventListener('DOMContentLoaded', () => {
    window.observer.observe(document.body, { childList: true, subtree: true });
});

// [1] 전역 변수: 모든 시점의 POD(수술 후 경과일) 수치화 정의
// Arrival을 -5로 설정하여 D00(-1)보다 확실히 앞에 오게 함
const globalPodMap = {
           // 수술 전 베이스라인 (통합 마커)
    "D0": 0,         // 수술 당일 (기준점 0)
    "D1": 1,         // 수술 후 1일
    "D2": 2,         // 수술 후 2일
    "D3": 3,         // 수술 후 3일
    "D4": 4,
};
// W1 ~ W50 자동 생성 (7일 간격)
for (let i = 1; i <= 50; i++) {
    globalPodMap[`W${i}`] = i * 7;
}

// Define Custom Color Palette for Clarity
// [수정됨] 색상 팔레트: 대비 강화 및 Aneurysm O/X 구분 확실화
// [필수] COD 차트 색상 매핑 (3차 분류 색상 포함)
const codColors = {
    // 1차 분류
    "Neurological": "#1565C0",      // 진한 파랑
    "Non-Neurological": "#D32F2F",  // 진한 빨강
    "Unknown": "#424242",           // 진한 회색

    // 2차 분류
    "Aneurysm(O)": "#C2185B",       // 진한 핑크
    "Aneurysm (O)": "#C2185B",
    "Aneurysm(X)": "#00897B",       // 청록색
    "Aneurysm (X)": "#00897B",
    "Surgical Failure": "#F57C00",  // 주황
    "Unknown (Sec)": "#E57373",     // 연한 빨강
    "Sacrifice (Sec)": "#FFB300",   // 호박색

    // 3차 분류 (Detail) - 여기가 회색으로 나오지 않도록 정의
    "SAH": "#64B5F6",               // 밝은 파랑
    "Infarction": "#26C6DA",        // 시안(Cyan)
    "Vasospasm": "#AB47BC",         // 보라
    "Sacrifice": "#FFF176",         // 노랑
    "Unknown (3rd)": "#EEEEEE",     // 연회색
    "None": "transparent"
};

// 약어 매핑 (기존 유지)
const codAbbrMap = {
    "Non-Neurological": "Non-Neuro",
    "Neurological": "Neuro",
    "Aneurysm(O)": "Aneurysm(O)", // 약어도 그대로 표시하여 혼동 방지
    "Aneurysm (O)": "Aneurysm(O)",
    "Aneurysm(X)": "Aneurysm(X)",
    "Aneurysm (X)": "Aneurysm(X)",
    "Infarction": "Infarc",
    "Vasospasm": "CVS",
    "Sacrifice": "Sacrifice",
    "Procedure related": "Proc. related",
    "Unknown": "Unknown",
    "None": "-"
};

// [신규] 쥐 목록 가져오기 (캐싱 적용됨 - 읽기 횟수 획기적 감소)
async function getRatsWithCache(forceRefresh = false) {
    const now = Date.now();
    // 1. 캐시가 있고, 5분이 안 지났고, 강제 새로고침이 아니면 -> 저장된 거 씀 (읽기 0회)
    if (cachedRatsList && (now - lastCacheTime < CACHE_DURATION) && !forceRefresh) {
        console.log("💾 캐시된 데이터 사용 (Firestore 읽기 절약)");
        return cachedRatsList;
    }

    // 2. 아니면 진짜로 불러옴 (읽기 발생)
    console.log("🔥 Firestore에서 데이터 로드 중...");
    const snap = await db.collection("rats").orderBy("ratId").get();

    // 결과 변수에 저장 (숨김 처리된 개체는 목록에서 제외. 데이터는 지워지지 않음)
    cachedRatsList = [];
    snap.forEach(doc => { const d = doc.data(); if (!d.archived) cachedRatsList.push(d); });
    lastCacheTime = now;

    return cachedRatsList;
}

// [추가] 데이터 변경 시 호출할 캐시 삭제 함수
function clearRatsCache() {
    cachedRatsList = null;
    lastCacheTime = 0;
    console.log("♻️ 데이터 변경 감지: 캐시가 초기화되었습니다.");
}


function getTodayStr() {
    const now = new Date();
    const offset = now.getTimezoneOffset() * 60000;
    const kstDate = new Date(now.getTime() - offset);
    return kstDate.toISOString().split('T')[0];
}

// 'YYYY-MM-DD'를 로컬 자정으로 파싱한다.
// new Date('2026-08-25')는 UTC 자정으로 해석되어 한국시간으로는 오전 9시가 된다.
// 그래서 이 값을 '지금'과 빼면 오전 9시 이전에는 하루가 모자라게 나온다.
function parseDateLocal(v) {
    if (!v) return null;
    if (v instanceof Date) return v;
    if (v.toDate) return v.toDate();
    const d = new Date(String(v).slice(0, 10) + 'T00:00:00');
    return isNaN(d.getTime()) ? null : d;
}

// 달력 기준 일수 차이. to를 생략하면 오늘.
function daysBetween(from, to) {
    const a = parseDateLocal(from);
    const b = to ? parseDateLocal(to) : parseDateLocal(getTodayStr());
    if (!a || !b) return null;
    return Math.round((b - a) / 86400000);
}

// 열린 재실 기록을 전부 닫는다. 사망·희생을 기록하는 모든 화면이 이걸 불러야
// 죽은 개체가 마리·일(animal_days)에 계속 잡혀 섭취량이 낮게 계산되는 걸 막는다.
// 비게 된 케이지는 군 배정도 풀어준다 — 안 풀면 빈 케이지가 예전 군에 묶여
// 다음 배정이 '군이 다릅니다'로 영영 차단된다.
async function closeOpenHousing(ratId, endReason) {
    try {
        const now = firebase.firestore.Timestamp.now();
        const hs = await db.collection('ratHousing')
            .where('ratId', '==', ratId).where('to', '==', null).get();
        if (hs.empty) return 0;

        const cages = new Set();
        const batch = db.batch();
        hs.forEach(d => {
            cages.add(String(d.data().cageId));
            batch.update(d.ref, { to: now, endReason: endReason || '종료' });
        });
        await batch.commit();

        for (const cid of cages) {
            const remain = await db.collection('ratHousing')
                .where('cageId', '==', cid).where('to', '==', null).get();
            if (remain.empty) {
                await db.collection('cages').doc(cid).set({ group: null, cohort: null }, { merge: true });
            }
        }
        return hs.size;
    } catch (e) {
        console.error('재실 종료 실패:', ratId, e);
        return -1;
    }
}

// [수정] 라벨 -> POD 변환 헬퍼 (최종 정석 버전)
function getPodForLabel(label, surgeryDate, recordDate) {
    // 🚨 Arrival을 여기서 빼야 합니다! 
    // Arrival을 빼면, 아래 1번 로직을 타서 개별 날짜가 달라도 무조건 '-50'이라는 하나의 위치로 묶이게 됩니다.
    const dynamicLabels = ['Surgery', 'Sacrifice', 'Death']; 
    
    // 1. Arrival이나 W1, D2 같은 정기 표준 시점은 기존처럼 예쁘게 고정 위치 사용
    if (label && globalPodMap.hasOwnProperty(label) && !dynamicLabels.includes(label)) {
        return globalPodMap[label];
    }

    // 2. 수기(Manual) 입력이거나 유동적 라벨인 경우 수술일 기준 '실제 날짜 차이(POD)' 계산
    if (surgeryDate && recordDate) {
        return Math.floor((new Date(recordDate) - new Date(surgeryDate)) / (1000 * 60 * 60 * 24));
    }

    // 3. 기록 날짜가 누락되었는데 라벨만 있는 경우 최후의 수단
    if (label && globalPodMap.hasOwnProperty(label)) {
        return globalPodMap[label];
    }

    return null; // 계산 불가
}

// ---------- 배치 ----------
// 반입 순서 번호(num)로 배치가 자동으로 갈린다. 12마리씩이면 1~12 = B1, 13~24 = B2 …
// 새 필드도 마이그레이션도 필요 없다.
//
// 코호트 14부터만 적용한다. 그 이전 코호트는 배치를 군(G1/G2…)으로 나눠 쓴 곳이 있어
// 같은 규칙을 적용하면 없는 배치가 생겨 오히려 헷갈린다.
const BATCH_FROM_COHORT = 14;

function getBatchNo(rat, batchSize) {
    if (!rat) return null;
    const c = Number(rat.cohort);
    if (!(c >= BATCH_FROM_COHORT)) return null;
    const n = Number(rat.num);
    const size = Number(batchSize) > 0 ? Number(batchSize) : 12;
    if (!(n > 0)) return null;
    return Math.ceil(n / size);
}

// 어디서나 같은 모양으로 쓰는 회색 칩. 해당 없으면 빈 문자열이라 그냥 끼워 넣으면 된다.
function batchChipHtml(rat, batchSize, opts) {
    const b = getBatchNo(rat, batchSize);
    if (!b) return '';
    const o = opts || {};
    return `<span title="Batch ${b} (반입 ${b}차)" style="display:inline-block; padding:1px 6px;
        background:var(--paper); color:var(--ink-soft); border:1px solid var(--rule); border-radius:2px; font-size:${o.size || '0.72rem'};
        font-weight:bold; white-space:nowrap; vertical-align:middle;">B${b}</span>`;
}

function extractLegacyCod(fullStr) {
    if (!fullStr || fullStr === '미기록') return 'Unknown';
    const lower = fullStr.toLowerCase();

    // 1. 핵심 3차 원인 키워드를 '먼저' 찾아서 최우선으로 빼냅니다.
    if (lower.includes('sah') || lower.includes('subarachnoid')) return 'SAH';
    if (lower.includes('infarction')) return 'Infarction';
    if (lower.includes('vasospasm')) return 'Vasospasm';
    if (lower.includes('sacrifice')) return 'Sacrifice';
    if (lower.includes('surgical failure')) return 'Surgical Failure';

    // 2. 만약 SAH 등이 없고, 'None-neurological'이 아닌 
    // 순수 'Neurological' (수술 실패 등)만 적혀있을 경우에만 Surgical Failure로 분류
    if (lower.includes('neurological') && !lower.includes('none-neurological')) {
        return 'Surgical Failure';
    }

    return 'Unknown';
}

// [추가] 대시보드 DOM 강제 새로고침 (데이터 변경 시 빨간불 등 즉시 반영)
function invalidateDashboardDom() {
    if (typeof appTabs === 'undefined' || !Array.isArray(appTabs)) return;
    const dashTab = appTabs.find(t => t.view === 'dash');
    if (!dashTab) return;
    const viewDiv = document.getElementById('view_' + dashTab.id);
    if (!viewDiv) return;

    if (typeof activeTabId !== 'undefined' && dashTab.id === activeTabId) {
        viewDiv.innerHTML = `<div id="dash-container">로딩 중...</div>`;
        if (typeof loadDashboard === 'function') loadDashboard();
    } else {
        viewDiv.innerHTML = '';
    }
}

// ============================================================
//  구간이 주말에 걸쳤는지 · 최근 마리당 섭취량
//  케이지별 입력과 대시보드가 같은 값을 써야 '오늘 만들 원액'이 두 곳에서
//  다르게 나오지 않는다. 예전에 한쪽은 주말 구간을 넣고 한쪽은 빼서 갈렸다.
// ============================================================
function spansWeekend(startMs, endMs) {
    if (!(startMs > 0) || !(endMs > startMs)) return false;
    const d = new Date(startMs); d.setHours(0, 0, 0, 0);
    const last = new Date(endMs); last.setHours(0, 0, 0, 0);
    for (; d <= last; d.setDate(d.getDate() + 1)) {
        const w = d.getDay();
        if (w === 0 || w === 6) return true;   // 일 · 토
    }
    return false;
}

// 급여 기록의 물 구간 끝 시각(ms). 보통은 저장 시각(at)이다.
// MR일 기록(2026-11-30~)은 물을 MR실에 내려가기 전에 재므로 그 시각이 waterAt 에 따로 있다 —
// 그 기록의 intervalHours · animalDays · kgDays · waterPerCapita 는 물 구간(… → waterAt) 기준이고,
// 사료는 저장 시각까지라 foodIntervalHours · foodAnimalDays · foodKgDays 에 따로 있다 (feedFoodSpan).
// 다음 구간은 여전히 at(새 통을 건 때)에서 시작한다.
function feedWaterEndMs(row) {
    if (row && row.waterAt && row.waterAt.toMillis) return row.waterAt.toMillis();
    return (row && row.at && row.at.toMillis) ? row.at.toMillis() : null;
}
// 사료 구간의 마리·일 · kg·일 · 시간. 따로 없으면 물과 같은 구간이다.
function feedFoodSpan(row) {
    const own = Number(row.foodAnimalDays) > 0;
    const animalDays = own ? Number(row.foodAnimalDays) : Number(row.animalDays);
    let kgDays;
    if (Number(row.foodKgDays) > 0) kgDays = Number(row.foodKgDays);
    else if (own) kgDays = Number(row.sumBW) > 0 ? (Number(row.sumBW) / 1000) * animalDays / (Number(row.ratCount) || 1) : 0;
    else kgDays = rowKgDays(row);
    return { animalDays, kgDays, hours: Number(row.foodIntervalHours) || Number(row.intervalHours) || null };
}

// 저장된 기록의 구간이 주말에 걸쳤는지. 구간 길이를 함께 저장해두므로 소급해서도 판정된다.
function rowSpansWeekend(row) {
    const h = Number(row.intervalHours);
    const end = feedWaterEndMs(row);
    if (!(h > 0) || !end) return false;
    return spansWeekend(end - h * 3600000, end);
}

// 최근 마리당 섭취량 (mL/마리·일). 다음 회차 메트포민 농도를 정하는 기준값.
//
// 평균이 아니라 '최근에 보인 최대'를 쓴다. 아파서 덜 마시는 구간의 낮은 값에
// 농도를 맞추면, 그 쥐가 회복하는 순간 물을 정상만큼 마시면서 목표의 몇 배를
// 삼키게 된다 (파일럿에서 마리당 25 mL 에 맞춘 농도로 73.9 mL 를 마시면 3배였다).
// 최대값을 쓰면 이런 일이 없다.
//  · 정상적으로 크는 동안에는 최근 값이 곧 최대라 사실상 최근값과 같다
//  · 아플 때만 하한처럼 작동해 농도가 올라가지 않게 막는다
//  · 덜 마시는 동안에는 약도 덜 들어간다. 목표를 넘기는 것보다 낫다
// 잘못 잰 큰 값이 섞였으면 그 구간에 「이상」을 체크해 빼면 된다.
//
//  · 이상 플래그가 붙은 구간은 뺀다
//  · 주말이 낀 구간은 밤낮 비중이 달라 마리당 값이 왜곡되므로 기본에서 뺀다
//  · opts.windowDays 를 주면 오늘로부터 그 일수 안의 구간만 본다 (코호트 설정 housing.doseWindowDays).
//    최댓값이 한 번 걸리면 창 길이만큼 안 풀린다 — 파일럿에서 14일 창은 급성기 피크(329)를
//    2주 내내 기억해 그 케이지가 30%만 받았다. 10일이면 같은 안전성(램프 최악 232 mg 동일)에
//    회복이 2~5일 빠르다. 7일은 결찰일 스파이크를 놓쳐 램프에서 993 mg — 절벽이 있으니 8일 미만 금지.
function recentWaterPc(rows, opts) {
    const o = opts || {};
    let clean = (rows || []).filter(r => !(r.flags || []).length
        && typeof r.waterPerCapita === 'number' && r.waterPerCapita > 0);
    const win = Number(o.windowDays);
    if (win > 0 && o.today) {
        const t = new Date(o.today + 'T00:00:00').getTime();
        clean = clean.filter(r => r.dateStr && (t - new Date(r.dateStr + 'T00:00:00').getTime()) / 864e5 <= win);
    }
    const list = o.includeWeekend ? clean : clean.filter(r => !rowSpansWeekend(r));
    return list.length ? Math.max(...list.map(r => r.waterPerCapita)) : null;
}

// 부족분 이득 보정. 최댓값 기준은 구조적으로 목표의 70~80%만 전달한다(실제/최대 < 1).
// 최근 구간에서 덜 들어간 만큼을 다음 농도에 얹되, 상한(rule.gainCap)으로 묶는다 —
// 상한 × 기준값 대비 폭음 배수가 최악 구간을 정한다. 9/18 파일럿 30번이 기준값의 1.5배를
// 마셔서 "가드 뒤 폭음은 1.1배 이내"라던 9/17 가정이 깨졌다. 지금 설정(이득 2.5 · 장부 28일 ·
// 농도 상한 350)의 파일럿 시뮬: 결찰+14일 이후 누적 150, 최악 1구간 421, 275 초과 3/31구간.
// 방어 논리는 13주 랫드 독성시험 — 평균 150 < 무독성량 200, 최악 421 < 이상반응 시작 600.
// 이득을 얹으면 안 되는 채움이 있다(opts.hold 에 사유를 넘기면 이득 1로 간다):
//  · 결찰 직후 램프(rule.rampDays 안) — 섭취가 몇 배로 뛰어 보정 없이도 150%까지 간다
//  · BP·처치·수술일 채움 — 다음 구간에 몰아 마신다(파일럿 BP 다음 1.9배). 여기에 1.7을 곱하면 485 mg
//  · 도착 시 물통이 바닥나 있던 채움 — 갈증 반동이 온다(파일럿 1.4배)
// 셋 다 '이번에 채운 물이 반동 구간에 마셔진다'는 뜻이라, 이득 없이 최댓값 규칙만으로 간다.
// 달성률은 케이지 기준: 구간 시작 시점의 물통 농도 × 마신 양 ÷ 케이지 총체중 ÷ 마리·일.
// 물 안 간 날은 직전 농도가 그대로 남아 있다 (intake_analysis 와 같은 추적).
function doseGainFor(rows, rule, opts) {
    const o = opts || {};
    const cap = Number(rule && rule.gainCap) || 1;
    const none = why => ({ gain: 1, cap, deficitDays: 0, n: 0, why });
    if (!(cap > 1)) return none('보정 없음');
    if (o.hold) return none(o.hold);
    const target = Number(rule.value) || 0;
    if (!(target > 0) || !rows || !rows.length) return none('기록 없음');

    const asc = rows.slice().sort((a, b) => String(a.dateStr).localeCompare(String(b.dateStr))
        || ((a.at?.toMillis?.() || 0) - (b.at?.toMillis?.() || 0)));
    // 장부를 며칠치 기억하나. 농도 기준 창(windowDays)과는 따로 둔다.
    // 10일만 기억하면 그보다 오래된 적자를 버리므로, 이득을 아무리 올려도 누적이
    // 목표에 못 붙는다(파일럿 시뮬: 장부 10일이면 이득 3.0에서도 누적 127).
    // 28일이면 오래된 적자까지 갚아 이득 2.5·농도 상한 350에서 누적 150 (2026-09-23 결정).
    const win = Number(o.ledgerDays) || Number(o.windowDays) || 14;
    const t0 = o.today ? new Date(o.today + 'T00:00:00').getTime() : Date.now();

    let conc = 0, deficit = 0, n = 0;
    asc.forEach(r => {
        // 이 구간에 마신 물의 농도 = 직전 방문이 끝났을 때의 통 농도
        const cAtStart = conc;
        const kept = (r.noWater !== undefined && r.noWater !== null) ? !!r.noWater : !!r.noRefill;
        if (!kept && Number(r.waterGiven) > 0) {
            const totalVol = (typeof r.fillWater === 'number') ? Number(r.waterGiven)
                                                               : Number(r.waterGiven) + (Number(r.doseCc) || 0);
            conc = (Number(r.doseMg) || 0) / totalVol;
        }
        const age = (t0 - new Date(String(r.dateStr) + 'T00:00:00').getTime()) / 864e5;
        if (age > win || age < 0) return;
        // 주말이 낀 구간도 장부에는 넣는다. 마리당 섭취량은 밤낮 비중이 달라 왜곡되지만
        // (그래서 recentWaterPc 의 기준값에서는 여전히 뺀다), 여기서 쓰는 도달량은
        // '농도 × 실제 마신 양 ÷ 체중 ÷ 마리·일'이라 구간이 길어도 정확하다.
        // 빼두면 주 2회꼴(금→월)로 부족분이 통째로 사라져 이득이 실제보다 빨리 풀린다.
        // (2026-09-21 사용자 결정)
        // MR일은 MR실 내려가기 전에 물통을 정상 측정해 waterAt 으로 끊은 금→월 3일치 구간이라
        // 장부에 포함한다. BP일(가열·단수·추가 탈착)·수술일·이상·재실변동·사망발생 등은 그대로 제외 (2026-12-09).
        if ((r.flags || []).some(f => f !== 'MR일')) return;
        // 고염식 중단 전환 주에 끝난 구간은 장부에 넣지 않는다 (doseDietWindow 주석). skip = { after, through }
        if (o.skip && r.dateStr > o.skip.after && r.dateStr <= o.skip.through) return;
        const kgd = rowKgDays(r);
        if (!(cAtStart > 0) || !(r.waterConsumed > 0) || !(kgd > 0) || !(r.animalDays > 0)) return;
        const days = r.animalDays / (r.ratCount || 1);
        const achieved = cAtStart * r.waterConsumed / kgd / target;   // 1 = 목표
        deficit += days * (1 - achieved);      // 넘친 구간은 부족분을 깎는다 (순부족)
        n++;
    });
    if (!n) return none('달성률을 낼 구간이 없음');
    deficit = Math.max(0, deficit);
    // 부족분을 다음 하루에 얹는다. 상한이 최악 구간을 묶으므로 빨리 갚아도 안전 범위는 같다.
    const gain = Math.min(cap, 1 + deficit);
    return { gain: Number(gain.toFixed(2)), cap, deficitDays: Number(deficit.toFixed(2)), n,
             why: gain > 1 ? `최근 ${n}구간 부족분 ${deficit.toFixed(1)}일치` : `최근 ${n}구간 부족분 없음` };
}

// 농도 상한의 기준 섭취량 (mL/마리·일).
// 아파서 덜 마시던 쥐가 회복하면 평소만큼 마신다. 그때 기준값(최근 10일 최대)은 아픈 동안의
// 낮은 값으로 내려가 있고 부족분 이득은 상한까지 차 있어서, 회복 첫 구간에 목표의 몇 배가 들어간다
// (파일럿 30번 9/29 추정: 기준 48에 이득 1.7, 100 마시면 530 mg/kg/일).
// 그래서 농도 위를 따로 막는다: 결찰+rampDays 이후, 최근 28일 안의 평일 클린 구간 최대를
// 마셨을 때 딱 rule.ceilingDose 가 되는 농도를 넘기지 않는다.
//  · 결찰 후 전체가 아니라 28일로 자르는 이유 — 90일 동안 처치일 반동 같은 스파이크가 쌓이면
//    기준이 올라가기만 해서 건강한 케이지까지 누르게 된다
//  · 램프 구간을 빼는 이유 — 급성기 폭음(329 등)은 '평소'가 아니다
//  · 이 상한은 예고 없는 폭음(기준값보다 더 마시는 날)은 못 막는다. 그건 이득 상한의 몫이다
// opts.since: 이 날짜(YYYY-MM-DD) 이후 구간만 본다 — 케이지 개체들의 결찰일+램프 중 가장 늦은 날
const DOSE_CEIL_WINDOW_DAYS = 28;

// 투약 계산에 쓸 급여 기록을 며칠치 불러오나 (케이지별 입력 · 대시보드 공통).
// 부족분 장부(doseLedgerDays 28)와 농도 상한 창(28)을 다 덮고, 그 첫 구간의 농도를 알려면
// 그 앞 채움까지 있어야 하므로(물 안 간 날이 끼면 최대 사흘 전) 여유를 둔다.
// 예전엔 두 화면 다 14일치만 받아서, 28일로 정한 장부와 상한이 조용히 14일로 잘려 돌았다(2026-09-23 발견).
const DOSE_HISTORY_DAYS = 35;
function doseCeilingRef(rows, opts) {
    const o = opts || {};
    if (!o.since) return null;
    const t = o.today ? new Date(o.today + 'T00:00:00').getTime() : Date.now();
    const vals = (rows || []).filter(r => !(r.flags || []).length
            && typeof r.waterPerCapita === 'number' && r.waterPerCapita > 0
            && !rowSpansWeekend(r) && r.dateStr && r.dateStr >= o.since
            && (t - new Date(r.dateStr + 'T00:00:00').getTime()) / 864e5 <= DOSE_CEIL_WINDOW_DAYS)
        .map(r => r.waterPerCapita);
    return vals.length ? Math.max(...vals) : null;
}

// ============================================================
//  오늘 만들 원액 — 라운드 전 추정 (대시보드 · 케이지별 입력 공통)
//  두 화면의 「조제 지시 · 사육실 가기 전」 카드가 같은 숫자를 내려면 같은 함수를 써야 한다.
//  예전엔 케이지별 입력 쪽이 부족분 보정·농도 상한 없이 목표 그대로 계산해서,
//  보정을 넣은 9/18 이후 대시보드보다 적게 만들라고 했다 (2026-09-23 발견 — 원액이 모자라는 방향).
// ============================================================
function doseDateOf(v) {
    if (!v) return null;
    if (typeof v === 'string') return v.slice(0, 10);
    if (v.toDate) { const d = v.toDate();
        return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
    return null;
}
function doseShift(dateStr, days) {
    const d = new Date(dateStr + 'T00:00:00');
    d.setDate(d.getDate() + days);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
function doseTpDays(label) {
    const m = String(label).match(/^([WD])(\d+)$/);
    return m ? (m[1] === 'W' ? Number(m[2]) * 7 : Number(m[2])) : null;
}

// 케이지 하나의 조제 계수 k (mg/mL — 채우는 물 1 mL 당 넣을 약). 기록이 없거나 섭취가 비정상이면 k = null.
// ctx: { rule, cfg(코호트 설정 전체), occ(케이지 개체 — surgeryDate 필요), rows(급여 기록, DOSE_HISTORY_DAYS),
//        bw(최근 기록의 케이지 총체중), today }
// 라운드 전이라 오늘 잰 체중·구간·도착 시 물통 바닥은 모른다. 케이지별 입력의 조제 카드는 그것까지 넣어
// 다시 계산하므로 같거나 조금 낮게 나온다(방금 잰 구간이 기준값·상한 기준을 올리기만 하니까).
function prepCoefFor(ctx) {
    const { rule, cfg, occ, rows, bw, today } = ctx;
    const h = (cfg && cfg.housing) || {};
    const n = (occ || []).length;
    const winOpt = { windowDays: Number(h.doseWindowDays) || 0, today };
    // 고염식을 끊은 케이지는 끊은 뒤 구간만 기준으로 (doseBaseRows). 부족분 장부는 그대로 rows.
    const base = doseBaseRows(rows, cfg, occ, today);
    let pc = recentWaterPc(base.rows, winOpt) ?? recentWaterPc(base.rows, Object.assign({ includeWeekend: true }, winOpt));
    // 고염식 중단 전환 주(끊은 다음 날부터 7일)는 케이지별 입력과 같은 기준 — 끊은 뒤 최대와 하한(끊기 전 중앙값 ¼, 12/3까지 ½) 중 큰 것.
    // (예전엔 끊은 다음 날 원액 미리보기만 옛 기준의 1/4로 잡았다. 실제 조제도 같은 기준이 되었으니 맞춘다)
    const dw = doseDietWindow(rows, cfg, occ, today);
    const dietGuess = !!(dw && dw.pc);
    if (dietGuess) pc = dw.pc;

    const rampDays = Number(rule.rampDays) || 0;
    const surgs = occ.map(r => doseDateOf(r.surgeryDate));
    const rampActive = rampDays > 0 && surgs.some(s => s && doseShift(s, rampDays) > today);
    // 오늘 BP/MR 이 예정된 케이지는 반동 대비로 이득 없이 조제
    const tps = (cfg && cfg.timepoints) || {};
    const handlingToday = surgs.some(s => s && ['mr', 'bp'].some(kind => (tps[kind] || []).some(tp => {
        const d = doseTpDays(tp); return d !== null && doseShift(s, d) === today; })));
    const hold = rampActive ? '결찰 직후 램프 구간 — 보정 유예'
               : dw ? '고염식 중단 직후 7일 — 보정 유예'
               : handlingToday ? '오늘 BP/MR 예정 — 반동 구간 대비 유예' : null;
    const gi = doseGainFor(rows, rule, { windowDays: Number(h.doseWindowDays) || 14,
                                         ledgerDays: Number(h.doseLedgerDays) || 0, today, hold,
                                         skip: doseDietSkip(cfg, occ, today) });

    const ceilDose = Number(rule.ceilingDose) || 0;
    const maxConc = Number(rule.maxConc) || 0;
    const sinces = surgs.filter(Boolean).map(s => doseShift(s, rampDays));
    const ceilSince = (sinces.length && sinces.length === n) ? sinces.sort().pop() : null;
    const ceilRef = ceilDose > 0 ? doseCeilingRef(doseRowsAfterDiet(rows, base.since), { since: ceilSince, today }) : null;

    // '7일치' 판정은 평소 통(500·700) 기준으로 한다. 1000 통까지 넣으면 2마리가 마리당 70 mL 아래일 때
    // 전부 '비정상'으로 빠져 라운드 전 원액 추정이 통째로 사라진다 (C14 램프 구간, 상한 기준이 아직 없을 때).
    // 실제 조제(ciUpdateDose)는 그날 채우는 양으로 판정하므로 여기만 맞춘다.
    const stdOpts = fillOptions({ waterFill: h.waterFill, waterFillLong: h.waterFillLong });
    const maxFill = Math.max(...(stdOpts.length ? stdOpts : fillOptions(h).length ? fillOptions(h) : [700]));
    const out = { pc, bw, n, gain: gi.gain, k: null, capped: false, concCapped: false };
    // 농도 상한이 걸리면 7일치 판정을 건너뛴다 — 한 마리 남은 케이지가 '비정상'으로 빠지지 않게 (케이지별 입력과 같은 판정)
    if (pc && bw && n && (pcUsableForPrep(pc, n, maxFill) || (ceilDose > 0 && ceilRef > 0) || maxConc > 0 || dietGuess)) {
        out.k = Number(rule.value) * gi.gain * (bw / 1000) / (pc * n);
        if (ceilRef > 0) {
            const kCap = ceilDose * (bw / 1000) / (ceilRef * n);
            if (out.k > kCap) { out.k = kCap; out.capped = true; }
        }
        // 물통 농도 천장(mg/mL) — 고농도 기호성 저하(음수 기피, Hernandez 2026 ≥2.5 mg/mL) 방지 (2026-12-09)
        if (maxConc > 0 && out.k > maxConc) {
            out.k = maxConc; out.concCapped = true;
        }
    }
    return out;
}

// 조제 계산에 쓸 케이지 총체중 (g).
// 케이지 마지막 급여 기록의 sumBW 는 '그때' 있던 개체의 합이라, 그 뒤 합사·분리·사망이 있으면 틀린다.
// (2026-10-02 발견: 합사하려고 라운드 전에 미리 옮기면 한 마리 체중을 두 마리로 나눠 조제량이 크게 모자랐다.
//  사망 다음 날에도 죽은 개체 체중이 남아 조제량이 넘쳤다.)
// 그래서 지금 케이지에 있는 개체마다 최근 체중(latestW: ratId → g)을 더한다.
// 한 마리라도 최근 체중이 없으면 마지막 기록을 마리 수 비례로 고친다.
function prepCageBW(occ, lastFeed, latestW) {
    const n = (occ || []).length;
    const ws = (occ || []).map(r => Number(latestW && latestW[r.ratId]) || 0);
    if (n && ws.every(w => w > 0)) return ws.reduce((a, b) => a + b, 0);
    const bw = lastFeed ? Number(lastFeed.sumBW) : 0, n0 = lastFeed ? Number(lastFeed.ratCount) : 0;
    if (bw > 0 && n0 > 0 && n && n0 !== n) return bw / n0 * n;
    return bw || undefined;
}
// 체중 기록 목록 → 개체별 가장 최근 체중
function latestWeights(meas) {
    const out = {}, at = {};
    (meas || []).forEach(m => {
        const w = Number(m.weight), d = String(m.date || '').slice(0, 10);
        if (!(w > 0) || !d || !m.ratId) return;
        if (!at[m.ratId] || d >= at[m.ratId]) { at[m.ratId] = d; out[m.ratId] = w; }
    });
    return out;
}

// 계수를 모아 채울 물 후보마다 필요량과 만들 양을 낸다.
// 케이지마다 조제 카드와 같은 식(원액 부피까지 물통 총량에 넣어 푼 것)으로 구해 더한다.
// 기록이 없는 케이지는 아는 케이지 평균으로 메운다.
function prepPlans(items, stock, housing) {
    const known = items.filter(it => it.k > 0);
    const unknown = items.filter(it => !(it.k > 0));
    if (!known.length || !stock) return null;
    const avgK = known.reduce((a, it) => a + it.k, 0) / known.length;
    const mgFor = (k, fill) => (k < stock) ? (k * fill) / (1 - k / stock) : k * fill;
    const opts = fillOptions(housing);
    const fills = opts.length ? opts : [700];
    const plans = fills.map(fill => {
        const mg = known.reduce((a, it) => a + mgFor(it.k, fill), 0) + unknown.length * mgFor(avgK, fill);
        return { fill, needCc: mg / stock, makeCc: makeVolume(mg / stock) };
    });
    return { plans, fills, known, unknown };
}

// 구간의 kg·일 — 개체별 체중 × 그 개체가 구간에 실제로 있던 일수의 합.
// 2026-10-07부터 케이지별 입력이 저장 때 kgDays 로 남긴다. 없는 옛 기록은 예전 식
// (저장 시점 거주자 총체중 × 마리당 일수)으로 되돌려 같은 값을 낸다.
// 왜 바꿨나: 합사·사망·이동이 낀 구간은 '총체중'(저장 시점 거주자)과 '마리·일'(실제 재실)의
// 기준이 달라서 도달량이 틀어졌다 (2026-10-02 29번: 03G0 혼자 마신 물을 두 마리 체중으로 나눠 +25%).
function rowKgDays(r) {
    if (Number(r.kgDays) > 0) return Number(r.kgDays);
    const days = Number(r.animalDays) / (Number(r.ratCount) || 1);
    return (Number(r.sumBW) > 0 && days > 0) ? (Number(r.sumBW) / 1000) * days : 0;
}

// 케이지 급여 기록 → 구간별 메트포민 도달량 (mg/kg/일).
// 섭취량·투여량 화면의 누적 평균선과 같은 규칙이다:
//  · 도달량 = 구간 시작 시점의 물통 농도 × 마신 양 ÷ 케이지 총체중 ÷ 마리·일
//  · 물을 안 간 날은 직전에 탄 농도가 통 안에 그대로 이어진다
//  · usable 은 그 화면의 통계 기준 — 이상·처치일·재실변동·사망발생 구간은 뺀다
// start/end 는 구간의 시각(ms). 개체가 케이지를 옮겼거나 죽었을 때 겹친 만큼만 세려고 둔다.
const MET_DOSE_DROP = ['이상', '처치일', '재실변동', '사망발생'];
function metDoseIntervals(rows) {
    const asc = (rows || []).slice().sort((a, b) => String(a.dateStr).localeCompare(String(b.dateStr))
        || ((a.at?.toMillis?.() || 0) - (b.at?.toMillis?.() || 0)));
    let conc = 0;
    const out = [];
    asc.forEach(r => {
        const c0 = conc;
        const kept = (r.noWater !== undefined && r.noWater !== null) ? !!r.noWater : !!r.noRefill;
        if (!kept && Number(r.waterGiven) > 0) {
            const totalVol = (typeof r.fillWater === 'number') ? Number(r.waterGiven)
                                                               : Number(r.waterGiven) + (Number(r.doseCc) || 0);
            conc = (Number(r.doseMg) || 0) / totalVol;
        }
        const days = r.animalDays / (r.ratCount || 1);
        const kgd = rowKgDays(r);
        if (!(c0 > 0) || typeof r.waterConsumed !== 'number' || !(kgd > 0) || !(days > 0)) return;
        const end = feedWaterEndMs(r) || new Date(r.dateStr + 'T12:00:00').getTime();
        const start = end - (Number(r.intervalHours) || days * 24) * 3600000;
        out.push({ dateStr: r.dateStr, start, end, days, row: r,
                   dose: c0 * r.waterConsumed / kgd,
                   usable: typeof r.waterPerCapita === 'number' && r.waterPerCapita > 0
                           && !(r.flags || []).some(f => MET_DOSE_DROP.includes(f)) });
    });
    return out;
}

// ============================================================
//  오늘 이 케이지의 특이사항 — 설정(투약 규칙·처치 시점)과 개체 날짜에서 계산한다.
//  케이지별 입력의 목록·폼에 뜨고, 처치 예정일에는 「BP일/처치일」 표시를 미리 켜는 근거가 된다.
//  사료 교체일에 물을 안 갈아 투약 시작이 어긋나거나, BP일 표시를 빼먹어 반동값이 농도 기준에
//  걸리는 사고는 전부 '그 케이지를 열 때 몰라서' 난다. 없으면 [] = 평소대로.
//  face: green(오늘 시작) · canary(표시할 것) · pink(막힘·부족) · ink(참고)
// ============================================================
function doseAnchorDate(rule, r) {
    return doseDateOf(rule.startAnchor === 'ovx' ? r.ovxDate : rule.startAnchor === 'arrival' ? r.arrivalDate : r.surgeryDate);
}
function doseAnchorOf(anchor, r) {
    return doseDateOf(anchor === 'ovx' ? r.ovxDate : anchor === 'arrival' ? r.arrivalDate
                    : anchor === 'ligation' ? r.surgeryDate : null);
}

// 규칙 하나가 이 케이지에 들어가는 기간. start = 첫날, end = 빠지는 첫날(그날부터 안 들어감), 끝까지면 null.
// 사료·물은 케이지 공용이라 한 마리라도 시작하면 시작이고, 전부 끝나야 끝이다.
// endAnchor 가 'end' 가 아니면 '기준 + endOffset' 일까지 들어간다 (cage_input.js ciDoseWindow 와 같은 판정).
function doseRuleWindow(rule, occ) {
    let start = null, end = null, missing = 0, endMissing = 0;
    const ends = rule.endAnchor && rule.endAnchor !== 'end';
    // 고염식은 개체에 직접 적은 날짜(랫드 상세 · 일괄 입력 · 사건 기록의 「고염식 시작 / 고염식 중단」)가 설정보다 우선이다.
    // 설정은 계획, 개체 날짜는 실제다 — 계획에 없던 중단(13.5 연습군 10/23)이나 하루 밀린 전환도 그대로 반영된다 (2026-11-05)
    const isSalt = rule.medium === 'food' && /NaCl|염/i.test(rule.substance || '');
    let ownEnd = 0;
    (occ || []).forEach(r => {
        const ownS = isSalt ? doseDateOf(r.naclStartDate) : null, ownE = isSalt ? doseDateOf(r.naclEndDate) : null;
        const b = ownS || doseAnchorOf(rule.startAnchor || 'ligation', r);
        if (!b) { missing++; return; }
        const s = ownS || doseShift(b, Number(rule.startOffset) || 0);
        if (!start || s < start) start = s;
        if (ownE) { ownEnd++; if (!end || ownE > end) end = ownE; return; }
        if (!ends) return;
        const e = doseAnchorOf(rule.endAnchor, r);
        if (!e) { endMissing++; return; }
        const off = doseShift(e, (Number(rule.endOffset) || 0) + 1);
        if (!end || off > end) end = off;
    });
    if ((ends && endMissing) || (!ends && ownEnd && ownEnd < (occ || []).length)) end = null;   // 끝을 모르는 개체가 있으면 계속 들어가는 것으로
    return { start, end, missing };
}
function doseRuleOnDate(rule, occ, day) {
    const w = doseRuleWindow(rule, occ);
    return !!w.start && w.start <= day && !(w.end && day >= w.end);
}
// 사료 1 g 속 약물 (mg). 8% = 80 mg/g. 염 형태로 넣은 것(BAPN fumarate 0.12% → free base 0.066%)은
// rule.freeBaseFraction 으로 free base 환산 — 전환 전후 BAPN 노출을 같은 단위로 잇기 위해서다.
function foodRuleMgPerG(rule) {
    return Number(rule.value) * 10 * (Number(rule.freeBaseFraction) || 1);
}
// 급여 구간의 가운데 날짜 (YYYY-MM-DD). 사료 규칙이 그 구간에 들어가 있었는지 판정한다.
// 사료는 라운드에서 바뀌므로 전환일 아침에 끝나는 구간(금→월)은 가운데가 주말 → 옛 사료, 다음 구간부터 새 사료.
function feedRowMidDate(row) {
    const end = row.at?.toMillis?.() || (row.dateStr ? new Date(row.dateStr + 'T12:00:00').getTime() : null);
    if (!end) return null;
    const h = feedFoodSpan(row).hours || 24;       // 사료 구간 (MR일은 물보다 길다)
    const d = new Date(end - h * 1800000);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

// 고염식이 끝나는 날 (C14 G3 = 고염식 중단 + 메트포민, 2026-10-20 교수님 결정).
// 고염식을 끊으면 물 섭취가 고염식 전 수준(마리당 17~24 mL)으로 1/3~1/4이 된다. 그 전 기록(75~90 mL)이
// 메트포민 농도 기준값·농도 상한에 남아 있으면 끊은 뒤 2주 가까이 목표의 1/3~1/2만 들어간다
// (10/08 시뮬: 리셋 없으면 전환 후 2주 70~110 mg/kg/일, 누적 129~146 — G2와 용량 차가 비교에 섞인다).
// 이 날 이후에 끝난 구간만 기준으로 쓴다(doseRowsAfterDiet). 오늘 이전에 끝난 경우만 돌려준다.
function doseDietResetDate(cfg, occ, today) {
    const gkey = cageGroupKey(occ);
    let out = null;
    ((cfg && cfg.dosing) || []).forEach(rule => {
        if (rule.medium !== 'food' || !/NaCl|염/i.test(rule.substance || '')) return;
        // 끝은 설정에서도, 개체에 적은 고염식 중단일에서도 나온다(doseRuleWindow) — 계획에 없던 중단도 메트포민 기준을 리셋한다
        if (!(rule.groups || []).includes(gkey)) return;
        const w = doseRuleWindow(rule, occ);
        if (w.end && w.end <= today && (!out || w.end > out)) out = w.end;
    });
    return out;
}
// 식이가 바뀐 날(since) 이후에 끝난 구간만. since 당일 기록은 그 전 구간(고염식 시절)이라 뺀다.
function doseRowsAfterDiet(rows, since) {
    if (!since) return rows || [];
    return (rows || []).filter(r => r.dateStr && r.dateStr > since);
}
// 농도 기준값(recentWaterPc)에 쓸 기록. 전환 뒤 구간이 아직 없으면(전환 당일 채움) 옛 기록으로 간다 —
// 옛 기준이 더 커서 농도가 낮게 잡히는 쪽이라 안전하다. 다음 날부터는 전환 뒤 구간만 본다.
// 반환: { rows, since, weak } — weak = 리셋할 날인데 전환 뒤 구간이 없어 옛 기록을 쓰는 중
function doseBaseRows(rows, cfg, occ, today) {
    const since = doseDietResetDate(cfg, occ, today);
    if (!since) return { rows: rows || [], since: null, weak: false };
    const post = doseRowsAfterDiet(rows, since);
    const usable = post.some(r => !(r.flags || []).length && typeof r.waterPerCapita === 'number' && r.waterPerCapita > 0);
    return usable ? { rows: post, since, weak: false } : { rows: rows || [], since, weak: true };
}

// ── 고염식 중단 직후 7일 (전환 주) ── 2026-11-30
// B1 G3(4번, 11/24 중단)에서 생긴 일: 끊은 다음 날 물이 마리당 106 → 29 mL로 떨어졌고, 끊은 뒤 기록이 그 하루뿐이라
// 그 값으로 1.50 mg/mL를 탔다. 그 뒤 46 → 60 mL로 다시 늘어 312 · 417 mg/kg/일이 들어갔다(목표 200).
// 게다가 끊은 날 고염식 기준으로 탄 통(0.28 mg/mL)이 첫 구간에 38만 넣은 걸 장부가 '부족'으로 잡아 금요일에 ×1.37을 얹었다.
// 파일럿 13.5 G1은 끊은 뒤 28~37로 평평했다 — 전환 직후 섭취는 케이지마다 평평할 수도, 다시 오를 수도 있다.
// 그래서 끊은 다음 날부터 7일 동안은:
//  · 예상 섭취량 = 끊은 뒤 잰 값의 최대(주말 · BP · MR 구간도 넣는다 — 많이 마신 값은 농도를 낮추는 쪽이라 안전)와
//    하한(끊기 전 10일 평일 중앙값의 ¼ — 12/3까지 ½, DOSE_DIET_FLOOR_FRAC 주석) 중 큰 것. 하한 때문에 첫날 줄어든 값 하나로 진하게 타지 않는다.
//    B1 4번에 적용했으면 1.50 대신 0.77 mg/mL → 161 · 216. 파일럿처럼 ⅓로 평평하면 목표의 절반쯤 들어간다(덜 들어가는 쪽).
//  · 부족분 보정은 걸지 않는다(이득 1) — 이 주의 과 · 부족은 전환이 만든 것이다.
//  · 이 주에 끝난 구간은 부족분 장부에서도 뺀다(doseGainFor skip) — 8일째에 전환 주 부족분을 몰아 갚는 튐을 막는다.
//    대가: 전환 주에 덜(더) 들어간 만큼은 메워지지 않는다. 실제 도달량은 장부와 따로 정확히 기록된다(metDoseIntervals).
// 끊은 날 당일 채움은 예전대로(끊은 뒤 기록이 없어 고염식 기준 = 농도 낮은 쪽, doseBaseRows weak).
const DOSE_DIET_SWITCH_DAYS = 7;
// 부족분 장부에서 뺄 전환 주 (끊은 날 다음 ~ +7일). 끊은 적이 없으면 null
function doseDietSkip(cfg, occ, today) {
    const since = doseDietResetDate(cfg, occ, today);
    return since ? { after: since, through: doseShift(since, DOSE_DIET_SWITCH_DAYS) } : null;
}
// 하한 비율 — 2026-12-03 ½ → ¼. B2 G3 8번(11/30 중단)·10번(12/1 중단)이 끊은 뒤 첫 구간에 둘 다
// 끊기 전 평일 중앙값의 17%만 마셨다(8번 130.5 → 22.7, 10번 215 → 37.1). 체중은 늘고 사료도 평소대로 —
// 소금이 빠진 정상 섭취였다. ½ 하한이면 전환 주 내내 목표의 ⅓(약 70 mg/kg/일)만 들어간다.
// ¼이면 그 섭취에서 약 130~140, ½까지 다시 늘어도 약 400으로 상한(467) 아래다.
// (B1 4번처럼 첫날 값이 ¼보다 높으면 하한은 안 걸리고 끊은 뒤 최대를 그대로 쓴다 — 그 경우는 ½일 때와 같다)
const DOSE_DIET_FLOOR_FRAC = 0.25;
const DOSE_DIET_FLOOR_LABEL = '¼';
function doseDietWindow(rows, cfg, occ, today) {
    const since = doseDietResetDate(cfg, occ, today);
    if (!since || !(today > since)) return null;
    const until = doseShift(since, DOSE_DIET_SWITCH_DAYS);
    if (today > until) return null;
    const t0 = new Date(since + 'T00:00:00').getTime();
    const pre = (rows || []).filter(r => r.dateStr && r.dateStr <= since
            && (t0 - new Date(r.dateStr + 'T00:00:00').getTime()) / 864e5 <= 10
            && !(r.flags || []).length && typeof r.waterPerCapita === 'number' && r.waterPerCapita > 0
            && !rowSpansWeekend(r))
        .map(r => r.waterPerCapita).sort((a, b) => a - b);
    const med = pre.length ? (pre.length % 2 ? pre[(pre.length - 1) / 2] : (pre[pre.length / 2 - 1] + pre[pre.length / 2]) / 2) : null;
    const floor = med ? med * DOSE_DIET_FLOOR_FRAC : null;
    const post = (rows || []).filter(r => r.dateStr && r.dateStr > since && r.dateStr < today
            && !(r.flags || []).includes('이상') && typeof r.waterPerCapita === 'number' && r.waterPerCapita > 0)
        .map(r => r.waterPerCapita);
    const postMax = post.length ? Math.max(...post) : null;
    const pc = Math.max(postMax || 0, floor || 0) || null;
    const day = Math.round((new Date(today + 'T00:00:00') - t0) / 864e5);
    return { since, until, day, preMedian: med, floor, postMax, pc };
}

function cageTodayItems(cage, occ, cfg, rows, today) {
    const out = [];
    if (!cfg || !occ || !occ.length || !today) return out;
    const gkey = cageGroupKey(occ, cage);
    const dow = new Date(today + 'T00:00:00').getDay();
    const diff = (a, b) => Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 864e5);
    const rules = cfg.dosing || [];

    // 군 배정 전(G0)인데 투약(물) 시작일이 왔다 — 전환일. 배정 → 라운드 순서가 깨지면 G3 케이지에 고염 사료가,
    // 메트포민 군에 맨물이 들어간다. 이 케이지의 사료·투약 안내는 배정 뒤 군으로 다시 봐야 하므로 여기서 멈춘다.
    if (gkey === 'G0') {
        const sw = rules.filter(x => x.medium === 'water' && Number(x.value) > 0)
            .map(x => doseRuleWindow(x, occ).start).filter(Boolean).sort()[0];
        if (sw && sw <= today) {
            out.push({ kind: 'unassigned', face: 'pink', text: sw === today
                ? '군 배정 전 — 오늘이 전환일입니다. 「사건 기록 → 군 배정」을 먼저 하고 이 케이지를 다시 여세요'
                : `군 배정 전 — 전환일(${sw})이 지났습니다. 「사건 기록 → 군 배정」부터` });
            return out;
        }
    }

    let foodToday = false;
    rules.forEach(rule => {
        if (!(rule.groups || []).includes(gkey) || !(Number(rule.value) > 0)) return;
        const { start, missing } = doseRuleWindow(rule, occ);
        if (!start) {
            // 전원이 비어 있으면 아직 안 한 처치(결찰 전 BAPN 등) — 반입부터 3주 내내 빨간 칸이 뜨면 정작 누락을 못 본다.
            // 참고(ink)로만 두고, 일부만 빈 확실한 누락은 아래에서 빨갛게 (대시보드 dbAlerts 와 같은 구분).
            const an = { ovx: 'OVX', arrival: '반입' }[rule.startAnchor] || '결찰';
            if (missing) out.push({ kind: 'nodate', face: 'ink', text: `${rule.substance} — ${an} 후 시작` });
            return;
        }
        if (missing) out.push({ kind: 'nodate', face: 'pink', text: `${rule.substance} — ${missing}마리 ${{ ovx: 'OVX', arrival: '반입' }[rule.startAnchor] || '결찰'} 날짜 비어 있음 (입력 누락)` });
        const dd = diff(today, start);
        if (dd === 0) {
            if (rule.medium === 'food') foodToday = true;
            else out.push({ kind: 'dose', face: 'green', text: `${rule.substance} 투약 시작 — 오늘 채우는 물부터 조제` });
        } else if (dd > 0 && dd <= 3) {
            out.push({ kind: 'soon', face: 'canary', text: `${rule.substance} D-${dd}` });
        } else if (dd < 0 && dd >= -7) {
            // 시작일을 놓쳤다(라운드·군 배정이 하루 늦음). 그날 뒤로 사료를 간 기록 · 약을 넣은 기록이 없으면 계속 알린다.
            // 안 알리면 G3에 고염 사료가 그대로 남거나 메트포민이 빠진 채 지나간다 (2026-10-26 점검)
            const after = (rows || []).filter(r => r.dateStr && r.dateStr >= start && r.dateStr < today);
            const done = rule.medium === 'food'
                ? after.some(r => !((r.noFood !== undefined && r.noFood !== null) ? r.noFood : r.noRefill))
                : after.some(r => Number(r.doseMg) > 0);
            if (!done) {
                if (rule.medium === 'food') foodToday = true;
                out.push({ kind: 'missed', face: 'pink', text: rule.medium === 'food'
                    ? `${rule.substance} 사료 시작일(${start})이 지났는데 그 뒤 사료를 간 기록이 없습니다 — 오늘 바꾸세요`
                    : `${rule.substance} 투약 시작일(${start})이 지났는데 약을 넣은 기록이 없습니다 — 오늘부터 조제` });
            }
        }
    });

    // 사료가 바뀌는 날: 오늘부터 넣을 사료를 이름으로 적는다. 사료 전환일엔 군마다 넣을 포대가 다르다
    // (C14: G1·G2 BAPN fumarate + 고염, G3 BAPN fumarate + 일반 염도). 고염식이 오늘 끝나는 케이지는 따로 빨갛게.
    // 사료 교체일은 물까지 통째로 가는 날 — 투약 시작이 사료와 같은 날이어야 한다(2026-08-14).
    const mine = rules.filter(x => x.medium === 'food' && (x.groups || []).includes(gkey) && Number(x.value) > 0);
    const saltEnds = mine.some(x => {
        if (!/NaCl|염/i.test(x.substance || '')) return false;
        const e = doseRuleWindow(x, occ).end;
        // 놓친 전환(위 'missed')이면 며칠 지나서도 고염식 중단을 같이 알린다
        return e === today || (foodToday && e && e < today && diff(e, today) <= 7);
    });
    const anyEnds = mine.some(x => doseRuleWindow(x, occ).end === today);
    if (foodToday || anyEnds) {
        const on = mine.filter(x => doseRuleOnDate(x, occ, today));
        const names = on.map(x => `${x.substance} ${x.value}%`);
        if (!on.some(x => /NaCl|염/i.test(x.substance || '')) && mine.some(x => /NaCl|염/i.test(x.substance || ''))) names.push('일반 염도');
        out.push({ kind: 'food', face: 'green', text: `사료 교체 → ${names.join(' + ') || '일반 사료'} — 물까지 통째로 간다` });
    }
    if (saltEnds) out.push({ kind: 'saltstop', face: 'pink', text: '고염식 중단 — 오늘부터 일반 염도 사료. 고염 포대 쓰지 말 것' });

    // 라운드는 수술 전에 돈다 — 수술 당일에 재는 구간은 수술 전이고, 마취로 덜 마신 건 다음 라운드에 재는 구간이다.
    // 그래서 「수술일」은 '지난 기록 이후 수술이 있었던' 구간에 켠다(다음 평일, 주말이 끼면 월요일).
    // 수술 당일 라운드를 수술 뒤에 돌았다면 그날은 직접 켜고, 다음 날 자동 표시는 끄면 된다 (2026-10-29 사용자)
    const surgDays = occ.flatMap(r => [doseDateOf(r.surgeryDate), doseDateOf(r.ovxDate)]).filter(Boolean);
    const lastRow = (rows || []).map(r => r.dateStr).filter(d => d && d < today).sort().pop() || null;
    if (surgDays.some(d => d < today && diff(d, today) <= 7 && (!lastRow || d >= lastRow)))
        out.push({ kind: 'surgery', face: 'canary', text: '지난 라운드 뒤 수술 — 「수술일」 표시 (마취로 덜 마신 구간)' });
    else if (surgDays.includes(today))
        out.push({ kind: 'surgeryToday', face: 'ink', text: '오늘 수술 — 이 구간은 수술 전이라 표시 안 함 (다음 라운드에 자동)' });

    // 처치 시점(BP·MR) = 수술일 + 설정 시점. 그날 표시를 켜야 반동 구간이 농도 기준에서 빠진다.
    const tps = cfg.timepoints || {};
    const ev = {};
    occ.forEach(r => {
        const surg = doseDateOf(r.surgeryDate);
        if (!surg) return;
        ['bp', 'mr'].forEach(kind => (tps[kind] || []).forEach(tp => {
            const d = doseTpDays(tp);
            if (d !== null && doseShift(surg, d) === today) (ev[kind] = ev[kind] || new Set()).add(tp);
        }));
    });
    if (ev.bp) out.push({ kind: 'bp', face: 'canary', text: `BP ${[...ev.bp].join('·')} — 「BP일」 표시` });
    if (ev.mr) out.push({ kind: 'mr', face: 'canary', text: `MR ${[...ev.mr].join('·')} — 「처치일」 표시` });

    // 주말 · 연휴 물: 목·금, 또는 오늘 채운 물이 3일 넘게 버텨야 하는 날(연휴 앞). 제일 큰 통으로도 못 넘기면 중간 보충이 필요하다.
    const gapToday = labNextVisitGap(today);
    if (dow === 4 || dow === 5 || gapToday >= 3) {
        const o = weekendWaterOutlook(rows, occ.length, cfg.housing, today);
        if (o && o.short) out.push({ kind: 'weekend', face: 'pink', text: `${o.need}일 버틸 물 ${o.days.toFixed(1)}일치 — ${o.fill} mL로도 부족, 중간 보충 필요` });
        else if (gapToday >= 3 && o) out.push({ kind: 'friday', face: 'ink', text: `다음 방문까지 ${gapToday}일 — 큰 통 (${o.fill} mL면 ${o.days.toFixed(1)}일)` });
    }
    if (occ.length === 1) out.push({ kind: 'single', face: 'ink', text: '1마리 케이지' });
    return out;
}

// 지금 이 케이지에 들어가는 것 — 군 · 사료 · 물. 바뀌는 날만 알려 주는 cageTodayItems 와 달리 매일 보여 준다.
// 전환일(C14 POD 21)부터 군마다 사료 포대·물이 달라져서, 케이지를 열 때마다 "이 케이지가 뭐였더라"를 확인해야 했다 (2026-11-23 사용자).
// 사료는 라운드에서 바꾸므로 '오늘 넣을 사료' = 오늘 들어가는 규칙. 어제와 다르면 오늘 교체, 내일과 다르면 내일 교체.
function cageRegimen(cage, occ, cfg, today) {
    if (!cfg || !occ || !occ.length || !today) return null;
    const gkey = cageGroupKey(occ, cage);
    const g = (cfg.groups || []).find(x => x.key === gkey);
    const rules = (cfg.dosing || []).filter(x => (x.groups || []).includes(gkey) && Number(x.value) > 0);
    const isSalt = x => /NaCl|염/i.test(x.substance || '');
    const foodRules = rules.filter(x => x.medium === 'food');
    const foodOn = day => {
        const on = foodRules.filter(x => doseRuleOnDate(x, occ, day))
            .sort((a, b) => (isSalt(b) ? 1 : 0) - (isSalt(a) ? 1 : 0));          // 염도를 앞에
        const names = on.map(x => isSalt(x) ? `고염 ${x.substance} ${x.value}%` : `${x.substance} ${x.value}%`);
        if (!on.some(isSalt) && foodRules.some(isSalt)) names.unshift('일반 염도');
        return names.length ? names : ['일반 사료'];
    };
    const diff = (a, b) => Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 864e5);
    const tomorrow = doseShift(today, 1), yesterday = doseShift(today, -1);
    const fT = foodOn(today), fY = foodOn(yesterday), fN = foodOn(tomorrow);
    const food = { names: fT, changedToday: fT.join() !== fY.join(), nextNames: fN.join() !== fT.join() ? fN : null };

    const water = { on: false, text: '맨물 — 투약 없음', sub: '' };
    const wr = rules.filter(x => x.medium === 'water');
    const won = wr.find(x => doseRuleOnDate(x, occ, today));
    if (won) {
        const d = diff(doseRuleWindow(won, occ).start, today);
        water.on = true;
        water.text = `${won.substance} · 목표 ${won.value} mg/kg/일`;
        water.sub = d === 0 ? '오늘 시작' : `D+${d}`;
    } else if (wr.length) {
        const next = wr.map(x => doseRuleWindow(x, occ).start).filter(s => s && s > today).sort()[0];
        const x = wr[0];
        if (next) {
            const n = diff(today, next);
            water.text = '맨물';
            water.sub = n === 1 ? `${x.substance} 내일부터` : `${x.substance} D-${n}`;
        } else water.text = '맨물 — 투약 종료';
    }
    return { gkey, gname: g ? g.name : '', food, water };
}

// ============================================================
//  화면 사이 이동 (사건 기록 · 예외 · 사망 가드 공용)
// ============================================================
// 케이지별 입력을 새 탭에 열고 그 케이지로 바로 들어간다. 사망 개체를 넘기면 체크까지 켜 둔다.
// 이미 열린 케이지별 입력 탭이 있으면 그 탭을 쓴다 — 전역 상태(ciForm)를 두 탭이 나눠 쓰면 서로 덮어쓴다.
async function wfOpenCage(cohort, cageId, dead) {
    const existing = appTabs.find(t => t.view === 'cageinput');
    if (existing) {
        switchTab(existing.id);
        await ciJumpTo(cohort, cageId, dead || []);
    } else {
        ciPending = { cohort: String(cohort), cageId: String(cageId), dead: dead || [] };
        createNewTab('blank');
        await go('cageinput', null, activeTabId);
    }
}
// 개체 상세를 새 탭에 연다 (지금 보던 화면은 그대로 둔다)
// 개체를 하나 고를 때마다 목록을 다시 그리는데, 그때 위에서 고른 날짜·시점이 초기값(오늘·W4)으로 돌아갔다.
// 다시 그리기 전 값을 되돌려 놓는다 (사건 기록 · 일괄 입력, 2026-12-27)
function keepFormValues(ids, draw) {
    const v = {};
    ids.forEach(id => { const el = document.getElementById(id); if (el) v[id] = el.value; });
    draw();
    ids.forEach(id => { const el = document.getElementById(id); if (el && id in v) el.value = v[id]; });
}

function wfOpenDetail(ratId) {
    createNewTab('blank');
    go('detail', ratId, activeTabId);
}
const wfDow = ['일', '월', '화', '수', '목', '금', '토'];

// 사망은 케이지별 입력에서만 저장한다 — 물·사료 잔량, 체중과 같은 저장에 묶여야 마지막 구간이 남고
// 재실이 제때 닫힌다. 다른 화면(개체 상세 사인 창 · 상태&체중 · 데이터 수정)이 케이지에 살아 있는
// 개체의 사망을 저장하려 하면 막고 그 케이지 입력으로 보낸다. 소급 입력은 현실적으로 불가능하다
// (파일럿 02G0 10/2 · 06G0 9/29가 이 길로 마지막 잔량을 잃었다, 2026-10-19).
// 이미 사망 상태(정정)거나 케이지 배정이 없는 개체는 막지 않는다. true = 막았음 → 호출자는 저장을 중단.
// 예외 — 라운드 뒤 사망 (2026-12-02 사용자, C1439G0 BP 중 사망): 사망일에 그 케이지 라운드가 이미 저장돼 있고
// 그 기록에 이 개체가 살아 있는 것으로 들어 있으면 마지막 구간은 이미 남았다. 그때는 deathDate 를 넘긴 호출자
// (개체 상세 사인 창 · 상태&체중 — 둘 다 재실을 닫고 lastAliveDate 를 남긴다)에서 사망을 받는다.
async function deathBlocked(ratId, deathDate) {
    if (!ratId) return false;
    const hs = await db.collection('ratHousing').where('ratId', '==', ratId).where('to', '==', null).get();
    if (hs.empty) return false;
    const h = hs.docs[0].data();
    let cohort = h.cohort;
    if (!cohort) {
        const rs = await db.collection('rats').where('ratId', '==', ratId).get();
        rs.forEach(d => { cohort = d.data().cohort; });
    }
    const cg = await db.collection('cages').doc(String(h.cageId)).get();
    const number = cg.exists ? cg.data().number : h.cageId;
    const dd = String(deathDate || '').slice(0, 10);
    if (dd) {
        const fs = await db.collection('cageFeeding').where('dateStr', '==', dd).get();
        let row = null;
        fs.forEach(d => { const v = d.data(); if (String(v.cageId) === String(h.cageId)) row = v; });
        if (row && (row.ratIds || []).includes(ratId) && !(row.flags || []).includes('사망발생')) {
            const at = row.at && row.at.toDate
                ? row.at.toDate().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }) : '시각 모름';
            if (confirm(`${number}번 케이지는 ${dd} ${at} 라운드가 이미 저장돼 있고, ${ratId}은(는) 그때 살아 있었습니다.\n\n` +
                `라운드 뒤에 죽은 것이면 여기서 사망을 저장합니다 — 라운드 기록은 그대로 두고, 재실을 닫고, 마지막 생존 확인일은 ${dd}로 남깁니다.\n\n` +
                `라운드 때 이미 죽어 있었으면 「취소」하고 케이지별 입력에서 저장하세요.`)) return false;
        }
    }
    const ok = confirm(`${ratId}은(는) ${number}번 케이지에 살아 있는 개체입니다.\n\n` +
        `사망은 「케이지별 입력」에서 물·사료 잔량, 체중과 함께 저장합니다 — 그래야 마지막 구간이 남고 재실이 제때 닫힙니다. ` +
        `여기서는 저장하지 않습니다.\n\n${number}번 케이지 입력을 지금 열까요?`);
    if (ok && typeof wfOpenCage === 'function') wfOpenCage(cohort || '', h.cageId, [ratId]);
    return true;
}

// 채울 수 있는 물의 양 후보. 평일 구간과 긴 구간(주말·연휴 앞)의 두 가지다.
// 앱은 달력을 모르므로 어느 쪽인지 추측하지 않는다. 조제 카드에 둘 다 적어두고
// 물을 채우는 사람이 고른다. (요일로 판정하면 연휴가 낀 주에 틀린다)
// 1000 통을 쓰는 코호트면 그 채움량(bigFill)도 후보에 넣는다 — 주말 물 예보는 제일 큰 값으로 본다.
function fillOptions(housing) {
    const h = housing || {};
    const v = [Number(h.waterFill) || 0, Number(h.waterFillLong) || 0, Number(h.bigFill) || 0].filter(x => x > 0);
    return [...new Set(v)].sort((a, b) => a - b);
}

// 물통이 며칠 버티는지 (주말 물 예보). 케이지별 입력과 대시보드가 같은 값을 쓴다.
// 기준은 최근 클린 평일 3구간의 '평균' — 대시보드 「마를 수 있음」과 같은 통계다.
// 중앙값을 쓰던 때 28번이 월→수 실측 2.3일을 2.8일로 예보했다: 바닥나서 잘린 181.8을
// 중앙값이 걸러버린 탓. 바닥난 구간의 값은 반동이 아니라 하한이라 걸러내면 안 된다.
// 달력은 보지 않는다 — 채움량으로 며칠인지만 계산하고, 오늘이 금요일인지는 사람이 안다.
const OUTLOOK_MIN_DAYS = 3;   // 금요일 오후 → 월요일 오전 ≈ 2.8일. 이보다 짧으면 주말을 못 넘긴다

// 사육실에 아무도 안 가는 날 = 토 · 일 + 공휴일. 연휴 앞이면 다음 방문까지 4~5일이라 '3일'로 판정하면
// 목요일(12/24 · 12/31)이나 설 앞 금요일(2/5)에 "전 케이지 3일 이상"이 떠도 물이 마른다 (2026-10-26 점검).
// C14 기간(2026-10 ~ 2027-03) 공휴일. 기간이 바뀌면 여기에 더한다.
const LAB_HOLIDAYS = new Set(['2026-12-25', '2027-01-01', '2027-02-06', '2027-02-07', '2027-02-08', '2027-02-09', '2027-03-01']);
function labDayOff(ds) {
    const w = new Date(ds + 'T00:00:00').getDay();
    return w === 0 || w === 6 || LAB_HOLIDAYS.has(ds);
}
// 오늘 채운 물로 버텨야 하는 일수 = 다음 출근일까지 (평일 1, 금 → 월 3, 12/24 목 → 12/28 월 4, 2/5 금 → 2/10 수 5)
function labNextVisitGap(ds) {
    let n = 1;
    while (n < 10 && labDayOff(doseShift(ds, n))) n++;
    return n;
}
// 처치 날짜 검사 (일괄 입력 · 사건 기록 · 데이터 수정 · 신규 등록 공용, 2026-10-26 점검).
// 결찰일 하나가 틀리면 BAPN · 사료 전환 · 메트포민 · 군 배정 날짜가 전부 따라 틀린다.
// rat: 지금 개체, patch: 새로 넣을 날짜들 { arrivalDate, ovxDate, surgeryDate, deathDate, sampleDate }
// 반환 { errors: [막을 것], warns: [확인받을 것] }
function checkRatDates(rat, patch, today) {
    const t = today || getTodayStr();
    const d = v => doseDateOf(v);
    const m = Object.assign({}, rat || {}, patch || {});
    const name = { arrivalDate: '반입일', ovxDate: 'OVX', surgeryDate: '결찰일', deathDate: '사망일', sampleDate: '희생일',
                   naclStartDate: '고염식 시작', naclEndDate: '고염식 중단' };
    const errors = [], warns = [];
    Object.keys(patch || {}).forEach(k => {
        const v = d(patch[k]);
        if (!v || !name[k]) return;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) { errors.push(`${name[k]} 형식이 이상합니다 (${v})`); return; }
        if (v > t) errors.push(`${name[k]} ${v}가 오늘(${t})보다 뒤입니다`);
        else if ((new Date(t + 'T00:00:00') - new Date(v + 'T00:00:00')) / 864e5 > 30) warns.push(`${name[k]} ${v}는 30일도 더 전입니다`);
    });
    const order = ['arrivalDate', 'ovxDate', 'surgeryDate'];
    for (let i = 0; i < order.length; i++) for (let j = i + 1; j < order.length; j++) {
        const a = d(m[order[i]]), b = d(m[order[j]]);
        if (a && b && a > b && (order[i] in (patch || {}) || order[j] in (patch || {})))
            errors.push(`${name[order[i]]}(${a})이 ${name[order[j]]}(${b})보다 뒤입니다`);
    }
    // 고염식 중단은 고염식 시작 · OVX보다 뒤여야 한다
    const ne = d(m.naclEndDate);
    if (ne && 'naclEndDate' in (patch || {})) ['naclStartDate', 'ovxDate'].forEach(o => { const a = d(m[o]); if (a && a >= ne) errors.push(`고염식 중단(${ne})이 ${name[o]}(${a})보다 앞이거나 같습니다`); });
    ['deathDate', 'sampleDate'].forEach(k => {
        const v = d(m[k]);
        if (!v || !(k in (patch || {}))) return;
        order.forEach(o => { const a = d(m[o]); if (a && a > v) errors.push(`${name[k]}(${v})이 ${name[o]}(${a})보다 앞입니다`); });
    });
    return { errors, warns };
}

function weekendWaterOutlook(rows, n, housing, today) {
    const clean = (rows || []).filter(r => !(r.flags || []).length
        && typeof r.waterPerCapita === 'number' && r.waterPerCapita > 0 && !rowSpansWeekend(r))
        .slice().sort((a, b) => String(b.dateStr).localeCompare(String(a.dateStr)));   // 최신순
    if (clean.length < 2 || !(n > 0)) return null;
    const v = clean.slice(0, 3).map(r => r.waterPerCapita);
    const pc = v.reduce((a, b) => a + b, 0) / v.length;
    const opts = fillOptions(housing);
    const fill = Math.max(...(opts.length ? opts : [700]));   // 제일 큰 물통 기준
    const days = fill / (pc * n);
    // 목요일엔 다음 날(금) 채움이 버틸 일수를 미리 본다. 오늘 채운 물이 연휴를 넘겨야 하면 그 일수.
    let need = OUTLOOK_MIN_DAYS;
    if (today) {
        const w = new Date(today + 'T00:00:00').getDay();
        const ahead = w === 4 && !labDayOff(doseShift(today, 1)) ? doseShift(today, 1) : today;
        need = Math.max(OUTLOOK_MIN_DAYS, labNextVisitGap(ahead));
    }
    return { pc, fill, days, need, short: days < need };
}

// ── 오늘 이 케이지 물을 갈아야 하나 (2026-12-03 사용자 요청) ──
// 요즘은 월수금 고정이 아니라 물이 많이 남았으면 그냥 둔다. 라운드 전에 대시보드에서
// "오늘 갈 케이지가 몇 개인가 → 원액을 만들지, 빈손으로 갈지"를 정하려고 쓴다. 판정은 어림이다.
//  · must  (갈아야 함) — ① 남았을 물(마지막에 달아 둔 양 − 그 뒤 마셨을 양)로 다음 출근일까지 못 버팀
//                        (필요량 = 마리당 최근 최대 × 마리 × 일수 × 여유 1.3 + 바닥 50 mL, cage_input.js 채울 물 추천과 같은 식)
//                        ② 다음 출근일이면 마지막으로 간 지 4일을 넘김 (위생 — 금요일엔 월요일까지 친다)
//                        ③ 투약 중인데 통에 약이 없음 (투약 시작일 등)
//  · better (가는 게 좋음) — 마지막 구간 도달량이 목표의 60% 미만(또는 150% 초과)이고, 오늘 새로 타면
//                        농도가 지금 통보다 25% 이상 움직이는 케이지. 안 갈면 지금 농도가 그대로 이어지고
//                        부족분 보정도 물을 갈 때만 들어간다.
//  · skip  (그냥 둬도 됨)
// ctx: { rows(이 케이지 급여 기록), baseRows(농도 기준 행 — doseBaseRows, 없으면 rows), n(마리), today,
//        housing, target(mg/kg/일), newK(오늘 새로 탈 농도 mg/mL — prepCoefFor 의 k), dosed(기본 true) }
const WATER_MAX_AGE_DAYS = 4;
const WATER_REC_MARGIN = 1.3, WATER_REC_RESERVE = 50;
const WATER_DOSE_LOW = 0.6, WATER_DOSE_HIGH = 1.5, WATER_CONC_MOVE = 1.25;
function waterChangeVerdict(ctx) {
    const { rows, baseRows, n, today, housing, target, newK, dailyRefresh } = ctx || {};
    const days = (a, b) => Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 864e5);
    const atMs = r => (r.at && r.at.toMillis ? r.at.toMillis() : 0) || new Date(r.dateStr + 'T12:00:00').getTime();
    const asc = (rows || []).filter(r => r.dateStr && r.dateStr < today).sort((a, b) => atMs(a) - atMs(b));
    if (!asc.length || !(n > 0)) return null;
    const kept = r => (r.noWater !== undefined && r.noWater !== null) ? !!r.noWater : !!r.noRefill;
    const latest = asc[asc.length - 1];
    const lastFill = asc.slice().reverse().find(r => !kept(r) && Number(r.waterGiven) > 0) || null;
    const gap = labNextVisitGap(today);
    const age = lastFill ? days(lastFill.dateStr, today) : null;

    const pc = recentWaterPc(baseRows || asc, { includeWeekend: true, today,
        windowDays: Number((housing || {}).doseWindowDays) || 0 });
    const have = Number(latest.waterGiven) || 0;
    const left = pc ? have - pc * n * days(latest.dateStr, today) : null;
    const need = pc ? pc * n * gap * WATER_REC_MARGIN + WATER_REC_RESERVE : null;

    // 지금 통 농도 = 마지막으로 채운 통 (metDoseIntervals 와 같은 부피 기준)
    let conc = null;
    if (lastFill) {
        const vol = (typeof lastFill.fillWater === 'number') ? Number(lastFill.waterGiven)
                                                             : Number(lastFill.waterGiven) + (Number(lastFill.doseCc) || 0);
        conc = vol > 0 ? (Number(lastFill.doseMg) || 0) / vol : null;
    }
    const iv = metDoseIntervals(asc).filter(x => x.usable);
    const lastDose = iv.length ? iv[iv.length - 1].dose : null;
    const ratio = (lastDose !== null && target > 0) ? lastDose / target : null;
    const move = (conc > 0 && newK > 0) ? newK / conc : null;

    const must = [], better = [];
    if (left !== null && left < need) must.push(`남았을 물 약 ${Math.max(0, left).toFixed(0)} mL — 다음 출근까지 ${need.toFixed(0)} mL 필요`);
    if (age !== null && age + gap > WATER_MAX_AGE_DAYS) must.push(gap > 1 ? `간 지 ${age}일 — 안 갈면 다음 출근 때 ${age + gap}일` : `간 지 ${age}일`);
    // dosed === false: 투약 안 하는 케이지 — 물통 개수만 셀 때 (대시보드 「챙길 물통」)
    const dosed = ctx.dosed !== false;
    if (dosed && !(conc > 0)) must.push('통에 약이 없음');
    if (dosed && dailyRefresh && !must.length) must.push('매일 교체 (고염식 중단군)');
    if (dosed && !must.length && ratio !== null && move !== null) {
        if (ratio < WATER_DOSE_LOW && move >= WATER_CONC_MOVE)
            better.push(`지난 구간 목표의 ${(ratio * 100).toFixed(0)}% — 새로 타면 농도 ×${move.toFixed(1)}`);
        else if (ratio > WATER_DOSE_HIGH && move <= 1 / WATER_CONC_MOVE)
            better.push(`지난 구간 목표의 ${(ratio * 100).toFixed(0)}% — 새로 타면 농도 ×${move.toFixed(2)}`);
    }
    const kind = must.length ? 'must' : better.length ? 'better' : 'skip';
    // 남은 물 여유 (작을수록 아슬아슬) — '그냥 둬도 됨' 중 여분을 챙길 케이지를 고르는 데 쓴다
    const slack = (left !== null && need > 0) ? left / need : null;
    // 오늘 갈 때 추천 통과 채움 (다음 출근일까지) — waterBottleFor
    const b = waterBottleFor(need, housing, pc ? pc * n * gap : null);
    return { kind, reasons: must.length ? must : better, pc, left, need, have, age, gap, conc, lastDose, ratio, move, slack,
             recFill: b.fill, bottle: b.bottle, short: b.short };
}

// 필요한 물(mL) → 걸 통과 채울 양. 700 통으로 모자라면 1000 통 (2026-12-04 사용자 요청).
// 700에서 잘라 두던 때는 금요일에 2번(3일 1097 mL)·7번(1460 mL)도 700으로 셈해서
// 대시보드 원액이 3.5 g으로 나왔다 — 실제로 1000 통에 채우면 4.1 g이 든다.
// short = 1000 통으로도 모자람 (쉬는 날 들러 볼 케이지) — 여유(×1.3 + 50) 없이 최근 최대로 마실 양(bare)이
// 통을 넘을 때만. 여유까지 넣어 판정하면 금요일에 7개 케이지가 다 걸려 경고가 의미가 없었다.
// need 가 없으면(기록 없음) 700 통 가득.
const WATER_BOTTLE_STD = 700;
function waterBottleFor(need, housing, bare) {
    const big = Number((housing || {}).bigFill) || 1000;
    if (!(need > 0)) return { bottle: WATER_BOTTLE_STD, fill: WATER_BOTTLE_STD, short: false };
    const raw = Math.ceil(need / 10) * 10;
    const bottle = raw > WATER_BOTTLE_STD ? 1000 : WATER_BOTTLE_STD;
    const cap = bottle === 1000 ? big : WATER_BOTTLE_STD;
    return { bottle, fill: Math.min(cap, raw), short: (bare > 0 ? bare : need) > cap };
}

// 조제 어림에서 케이지 하나의 예측 섭취량이 너무 낮으면 (채우는 물이 7일치를
// 넘게 남을 값이면) 그 케이지의 계수를 버리고 다른 케이지 평균으로 메운다.
// 계수는 섭취량의 역수라, 거부 케이지(마리당 1.3 mL) 하나가 전체 조제량을
// 수십 배로 끌어올린다 — 실제로 가루 27 g 지시가 나온 적이 있다.
const FILL_DAYS_CAP = 7;
function pcUsableForPrep(pc, n, maxFill) {
    return pc > 0 && (maxFill / (pc * n)) <= FILL_DAYS_CAP;
}

// 15% 여유를 얹고 1 mL 단위로 올린다. 최소 3 mL (2026-12-18: 기존 30% + 여분 2케이지 과다 조제 절감).
function makeVolume(needCc) {
    return Math.max(3, Math.ceil(needCc * 1.15));
}


// ============================================================
//  마지막 생존 확인일 (사망일 규칙: 사망일 = 발견일, 2026-10-07 사용자 결정)
//  주말에 죽으면 발견일이 월요일로 몰린다. 그래서 '마지막으로 살아 있던 게 확인된 날'을
//  같이 남겨 분석에서는 [마지막 생존 확인 ~ 발견] 구간(또는 중간값)으로 다룬다.
//  증거: 체중(>0) · 상태 점수(>0) · 그 개체가 든 케이지 급여 기록. 모두 사망일 '전날까지'만 —
//  사망 당일 기록은 사체 무게일 수도 있고(C1321 사례), 급여 행은 죽은 개체도 ratIds에 들어간다.
//  예외: 사망 당일 급여 행에 「사망발생」이 없으면 라운드 때 살아 있다가 그 뒤에 죽은 것이다
//  (케이지별 입력에서 사망을 같이 저장하면 그 행에 반드시 붙는다) → 사망일 당일이 마지막 생존 확인일 (2026-12-02).
// ============================================================
async function lastAliveDateFor(ratId, deathDate) {
    const d = String(deathDate || '').slice(0, 10);
    if (!ratId || !d) return null;
    let best = null;
    const take = v => { const x = String(v || '').slice(0, 10); if (x && x < d && (!best || x > best)) best = x; };
    const [ms, ls, fs] = await Promise.all([
        db.collection('measurements').where('ratId', '==', ratId).get(),
        db.collection('dailyLogs').where('ratId', '==', ratId).get(),
        db.collection('cageFeeding').where('ratIds', 'array-contains', ratId).get()
    ]);
    ms.forEach(x => { const v = x.data(); if (Number(v.weight) > 0) take(v.date); });
    ls.forEach(x => { const v = x.data(); if (Number(v.totalScore) > 0) take(v.date); });
    fs.forEach(x => {
        const v = x.data();
        // 10/19 전(파일럿)은 다른 화면에서도 사망을 저장해 그날 행에 표시가 없을 수 있어 예외를 안 쓴다
        if (String(v.dateStr || '').slice(0, 10) === d && d >= '2026-10-19' && !(v.flags || []).includes('사망발생')) best = d;
        else take(v.dateStr);
    });
    return best;
}

// ============================================================
//  뒤로가기 · 창 닫힘 막기 (2026-11-09 사용자: 입력 중 폰 뒤로가기에 창이 닫혀 입력이 다 날아갔다)
//  이 앱은 화면을 바꿔도 주소가 그대로라 브라우저 기록이 한 칸뿐이다 → 뒤로가기 = 앱을 떠남.
//  저장 안 한 입력이 생기면(입력 이벤트 = 사용자 동작이라 크롬이 건너뛰지 않는다) 기록을 한 칸 끼워 두고,
//  뒤로가기가 그 칸을 빼면(popstate) 정말 나갈지 묻는다. 끝내 페이지를 떠나면 beforeunload 가 한 번 더 막는다.
//  각 화면은 registerUnsavedCheck(() => '무엇이 저장 안 됐는지' | null) 로 등록한다.
// ============================================================
const appUnsavedChecks = [];
function registerUnsavedCheck(fn) { appUnsavedChecks.push(fn); }
function appUnsavedReason() {
    for (const f of appUnsavedChecks) { try { const r = f(); if (r) return r; } catch (e) { /* 화면이 아직 안 열림 */ } }
    return null;
}
let appBackArmed = false, appLeaving = false;
function appArmBack() {
    if (appBackArmed) return;
    try { history.pushState({ rlmGuard: Date.now() }, ''); appBackArmed = true; } catch (e) { /* 무시 */ }
}
['input', 'change', 'click'].forEach(t => document.addEventListener(t, () => {
    // 입력이 반영된 뒤에 판정한다 (같은 이벤트 안에서는 아직 폼 값이 안 바뀌었을 수 있다)
    setTimeout(() => { if (appUnsavedReason()) appArmBack(); }, 0);
}, true));
window.addEventListener('popstate', () => {
    appBackArmed = false;
    const why = appUnsavedReason();
    if (!why) { appLeaving = true; history.back(); return; }   // 저장을 마친 뒤의 뒤로가기는 그대로 나간다
    if (confirm(`${why}\n\n뒤로 가면 입력한 값이 사라집니다. 정말 나갈까요?\n(취소 → 이 화면에 그대로 남습니다)`)) {
        appLeaving = true; history.back();
    } else {
        appArmBack();
    }
});
window.addEventListener('beforeunload', e => {
    if (appLeaving || !appUnsavedReason()) return;
    e.preventDefault(); e.returnValue = '';
});
