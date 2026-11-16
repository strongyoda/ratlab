// ==========================================
// 🚀 브라우저 스타일 탭 시스템 (Tab System)
// ==========================================
let appTabs = [];
let activeTabId = null;
let tabCounter = 0;

function initTabs() {
    if(appTabs.length === 0) createNewTab('home');   // 열면 대시보드부터
}

function createNewTab(view = 'blank') {
    // 이미 띄워져 있는 메뉴를 새 탭으로 열려고 시도하면, 그 탭으로 포커스만 이동 (중복 방지)
    if (view !== 'blank') {
        const existing = appTabs.find(t => t.view === view);
        if (existing) {
            switchTab(existing.id);
            return;
        }
    }

    tabCounter++;
    const tId = 'tab_' + tabCounter;
    
    // 빈 탭이면 제목을 '새 탭'으로 설정
    const title = view === 'blank' ? '새 탭' : getTitleForView(view);
    appTabs.push({ id: tId, view: view, title: title });
    
    const container = document.getElementById('tab-views-container');
    const viewDiv = document.createElement('div');
    viewDiv.id = 'view_' + tId;
    viewDiv.className = 'tab-view-content';
    viewDiv.style.display = 'none';
    viewDiv.style.width = '100%';
    viewDiv.style.minHeight = '100%';
    viewDiv.style.padding = '20px';
    viewDiv.style.boxSizing = 'border-box';
    
    // 👇 빈 탭일 경우 예쁜 안내 문구 표시
    if (view === 'blank') {
        viewDiv.innerHTML = `
            <div style="display:flex; flex-direction:column; height:80vh; align-items:center; justify-content:center; color:var(--ink-soft);">
                <i class="material-icons" style="font-size:4rem; margin-bottom:15px; color:var(--rule);">touch_app</i>
                <h2 style="margin:0 0 10px 0; color:var(--ink);">새 탭이 열렸습니다</h2>
                <p style="margin:0;">왼쪽(MENU) 메뉴에서 원하시는 작업을 선택해 주세요.</p>
            </div>`;
    }
    
    container.appendChild(viewDiv);
    
    renderTabs();
    switchTab(tId);
}

function renderTabs() {
    const tc = document.getElementById('app-tabs-container');
    tc.innerHTML = '';
    appTabs.forEach(t => {
        const isActive = (t.id === activeTabId);
        const tabEl = document.createElement('div');
        tabEl.className = 'app-tab' + (isActive ? ' active' : '');   // 모양은 style.css의 기록지 문법이 정한다
        tabEl.innerHTML = `
            <span onclick="switchTab('${t.id}')" style="flex:1;">${t.title}</span>
            ${appTabs.length > 1 ? `<span class="tab-close" onclick="closeTab('${t.id}', event)">&times;</span>` : ''}
        `;
        tc.appendChild(tabEl);
    });
}

function switchTab(tId) {
    activeTabId = tId;
    document.querySelectorAll('.tab-view-content').forEach(el => el.style.display = 'none');
    
    const targetView = document.getElementById('view_' + tId);
    if(targetView) targetView.style.display = 'block';
    
    renderTabs();
    
    // 내용이 비어있으면 초기 로드
    const tab = appTabs.find(t => t.id === tId);
    if (targetView && targetView.innerHTML.trim() === '') {
        go(tab.view, null, tId);
    } else if (targetView && tab && LIVE_VIEWS[tab.view] && typeof window[LIVE_VIEWS[tab.view]] === 'function') {
        // 대시보드·오늘·예외는 다른 탭에서 입력한 내용이 바로 반영돼야 한다. 처음 열 때 한 번만 계산하면
        // 케이지별 입력을 마치고 돌아와도 아침 숫자가 그대로 남아 두 화면의 조제 지시가 갈려 보였다.
        window[LIVE_VIEWS[tab.view]](targetView);
    }
}

function closeTab(tId, event) {
    if(event) event.stopPropagation();
    if(appTabs.length <= 1) return; 
    
    const idx = appTabs.findIndex(t => t.id === tId);
    appTabs.splice(idx, 1);
    
    const viewDiv = document.getElementById('view_' + tId);
    if(viewDiv) viewDiv.remove();
    
    if(activeTabId === tId) {
        const nextTab = appTabs[Math.max(0, idx - 1)];
        switchTab(nextTab.id);
    } else {
        renderTabs();
    }
}

// 탭으로 돌아올 때마다 다시 그리는 화면 (기록에서 계산한 '지금' 상태를 보여주는 것들)
const LIVE_VIEWS = { home: 'renderDashboardView', inbox: 'renderInboxView' };

function getTitleForView(view) {
    const map = { 'events':'사건 기록', 'inbox':'미처리', 'home':'대시보드', 'dash':'랫드 명부', 'detail':'랫드 상세', 'cohort':'코호트 분석', 'compare':'코호트 비교', 'trend':'조건분석', 'daily':'데일리', 'add':'신규등록', 'rec':'혈압/체중', 'bp':'BP계산기', 'admin':'데이터관리', 'cohortcfg':'코호트 설정', 'cages':'케이지 현황', 'cageinput':'케이지별 입력', 'intake':'섭취량·투여량', 'batch':'일괄 입력' };
    return map[view] || '새 탭';
}
// ==========================================

// [로그인 유지] 화면 전환을 한 곳으로 모음 (로그인 직후 / 세션 복원 둘 다 여기로)
let appEntered = false;

// 이 파일은 <head>에서 로드되므로, 화면을 건드리기 전에 DOM이 준비됐는지 확인해야 함
function onDomReady(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn, { once: true });
    else fn();
}

function enterApp() {
    if (appEntered) return;   // 중복 진입 방지 (initTabs가 두 번 돌지 않도록)
    appEntered = true;

    const splash = document.getElementById('auth-splash');
    const loginScreen = document.getElementById('login-screen');
    const mainApp = document.getElementById('main-app');
    if (splash) splash.style.display = 'none';
    if (loginScreen) loginScreen.style.display = 'none';
    if (mainApp) mainApp.style.display = 'block';
    const aiFab = document.getElementById('ai-chat-fab');
    if (aiFab) aiFab.style.display = 'block';
    setTimeout(() => initTabs(), 50);
}

function showLogin() {
    appEntered = false;

    const splash = document.getElementById('auth-splash');
    const loginScreen = document.getElementById('login-screen');
    const mainApp = document.getElementById('main-app');
    if (splash) splash.style.display = 'none';
    if (loginScreen) loginScreen.style.display = 'flex';
    if (mainApp) mainApp.style.display = 'none';
}

// [로그인 유지] 페이지가 열릴 때 저장된 세션이 있으면 로그인 화면을 건너뜀
let authResolved = false;
firebase.auth().onAuthStateChanged((user) => {
    authResolved = true;
    onDomReady(() => { if (user) enterApp(); else showLogin(); });
});

// 안전장치: 네트워크 문제 등으로 확인이 안 끝나면 로그인 화면이라도 띄움
setTimeout(() => { if (!authResolved) onDomReady(showLogin); }, 5000);

async function login() {
    const id = document.getElementById('uid').value.trim();
    const pw = document.getElementById('upw').value;

    try {
        await firebase.auth().signInWithEmailAndPassword(id, pw);
        enterApp();
    } catch (e) {
        console.error(e);
        alert('로그인 실패: ' + (e && e.message ? e.message : e));
    }
}

async function logout() {
    try {
        await firebase.auth().signOut();
        // 로그아웃 시 챗봇 플로팅 버튼 숨기기 및 채팅창 닫기
        const aiFab = document.getElementById('ai-chat-fab');
        const aiWindow = document.getElementById('ai-chat-window');
        if(aiFab) aiFab.style.display = 'none';
        if(aiWindow) aiWindow.style.display = 'none';
        location.reload();
    } catch (e) {
        console.error(e);
        alert('로그아웃 실패: ' + (e && e.message ? e.message : e));
    }
}

async function go(view, targetId = null, specificTabId = null) {
    // 🚨 1. 중복 탭 방지 로직 (이미 열린 메뉴를 누르면 거기로 점프)
    if (!specificTabId) {
        const existingTab = appTabs.find(t => t.view === view);
        if (existingTab) {
            // 이미 띄워진 탭이 있다면 포커스만 이동시키고 렌더링을 멈춤
            if (activeTabId !== existingTab.id) {
                switchTab(existingTab.id);
            }
            if(document.getElementById('sidebar').classList.contains('open')) toggleMenu();
            return; 
        }
    }

    // 🚨 2. 기존 화면(현재 탭) 내용 교체 (새로운 메뉴일 경우)
    const tId = specificTabId || activeTabId;
    if (!tId) return;
    const main = document.getElementById('view_' + tId);
    if (!main) return;
    
    // 탭 정보 업데이트
    const tabObj = appTabs.find(t => t.id === tId);
    if(tabObj) {
        tabObj.view = view;
        tabObj.title = getTitleForView(view);
        renderTabs();
    }

    if(document.getElementById('sidebar').classList.contains('open')) toggleMenu();

    // 🎯 가로 공간 제한 해제 (화면 전체 100% 사용)
    main.style.maxWidth = '100%';
    main.style.margin = '0';

    // 1. Condition Analysis (조건 분석 다중 필터 & 교차 비교 적용)
    if (view === 'trend') {
        // A와 B 탭의 HTML을 반복해서 쓰지 않도록 찍어내는 템플릿 함수
        const buildFilterUI = (grp) => `
            <div style="display: flex; gap: 20px; flex-wrap: wrap; margin-bottom: 10px;">
                <div class="filter-box inc">
                    <h5 class="filter-title">✅ Group ${grp.toUpperCase()} 포함 기준 (Target)</h5>
                    <div class="filter-row">
                        <label class="filter-label"><input type="checkbox" id="inc-use-wt-${grp}" onchange="toggleTrendInputs('${grp}')"> 체중</label>
                        <div class="filter-controls">
                            <select id="inc-wt-tp-${grp}" disabled><option value="D00">D00</option><option value="D0">D0</option><option value="D2">D2</option><option value="W1">W1</option><option value="W2">W2</option><option value="W4">W4</option><option value="W8">W8</option><option value="W12">W12</option></select>
                            <input type="number" id="inc-wt-val-${grp}" placeholder="기준값" disabled style="width:80px;">
                            <select id="inc-wt-dir-${grp}" disabled style="font-weight:bold;"><option value="up">이상</option><option value="down">미만</option></select>
                        </div>
                    </div>
                    <div class="filter-row">
                        <label class="filter-label"><input type="checkbox" id="inc-use-pod-${grp}" onchange="toggleTrendInputs('${grp}')"> 생존기간</label>
                        <div class="filter-controls">
                            <input type="number" id="inc-pod-val-${grp}" placeholder="기준일" disabled style="width:80px;">
                            <select id="inc-pod-dir-${grp}" disabled style="font-weight:bold;"><option value="up">이상</option><option value="down">미만</option></select>
                        </div>
                    </div>
                    <div class="filter-row">
                        <label class="filter-label"><input type="checkbox" id="inc-use-cod-${grp}" onchange="toggleTrendInputs('${grp}')"> 사망원인</label>
                        <div style="flex:1; min-width:180px;">
                            <div id="inc-cod-area-${grp}" style="display:none; padding-top:4px;">
                                <button type="button" class="btn-small btn-blue" onclick="loadTrendCodList()">사망원인 로드</button>
                                <div id="trend-cod-list-inc-${grp}" style="margin-top:10px; width:100%;"></div>
                            </div>
                        </div>
                    </div>
                    <div class="filter-row">
                        <label class="filter-label"><input type="checkbox" id="inc-use-are-${grp}" onchange="toggleTrendInputs('${grp}')"> ARE 발생</label>
                        <div style="flex:1; min-width:180px;">
                            <div id="inc-are-area-${grp}" class="filter-controls" style="display:none; padding-top:4px;">
                                <label class="chk-label"><input type="checkbox" class="inc-are-chk-${grp}" value="micro"> Micro</label>
                                <label class="chk-label"><input type="checkbox" class="inc-are-chk-${grp}" value="macro"> Macro</label>
                                <label class="chk-label"><input type="checkbox" class="inc-are-chk-${grp}" value="미확인"> 미확인</label>
                            </div>
                        </div>
                    </div>
                    <div class="filter-row">
                        <label class="filter-label"><input type="checkbox" id="inc-use-inf-${grp}" onchange="toggleTrendInputs('${grp}')"> 뇌경색</label>
                        <div style="flex:1; min-width:180px;">
                            <div id="inc-inf-area-${grp}" class="filter-controls" style="display:none; padding-top:4px;">
                                <select id="inc-inf-tp-${grp}"><option value="all">시점 전체</option><option value="D2">D2</option><option value="W1">W1</option><option value="W4">W4</option><option value="W8">W8</option><option value="W12">W12</option></select>
                                <select id="inc-inf-sz-${grp}"><option value="all">크기 전체(있음)</option><option value="Small">Small</option><option value="Large">Large</option><option value="None">없음(None)</option></select>
                            </div>
                        </div>
                    </div>
                </div>

                <div class="filter-box exc">
                    <h5 class="filter-title">❌ Group ${grp.toUpperCase()} 제외 기준 (배제)</h5>
                    <div class="filter-row">
                        <label class="filter-label"><input type="checkbox" id="exc-use-wt-${grp}" onchange="toggleTrendInputs('${grp}')"> 체중</label>
                        <div class="filter-controls">
                            <select id="exc-wt-tp-${grp}" disabled><option value="D00">D00</option><option value="D0">D0</option><option value="D2">D2</option><option value="W1">W1</option><option value="W2">W2</option><option value="W4">W4</option><option value="W8">W8</option><option value="W12">W12</option></select>
                            <input type="number" id="exc-wt-val-${grp}" placeholder="기준값" disabled style="width:80px;">
                            <select id="exc-wt-dir-${grp}" disabled style="font-weight:bold;"><option value="up">이상</option><option value="down">미만</option></select>
                        </div>
                    </div>
                    <div class="filter-row">
                        <label class="filter-label"><input type="checkbox" id="exc-use-pod-${grp}" onchange="toggleTrendInputs('${grp}')"> 생존기간</label>
                        <div class="filter-controls">
                            <input type="number" id="exc-pod-val-${grp}" placeholder="기준일" disabled style="width:80px;">
                            <select id="exc-pod-dir-${grp}" disabled style="font-weight:bold;"><option value="up">이상</option><option value="down">미만</option></select>
                        </div>
                    </div>
                    <div class="filter-row">
                        <label class="filter-label"><input type="checkbox" id="exc-use-cod-${grp}" onchange="toggleTrendInputs('${grp}')"> 사망원인</label>
                        <div style="flex:1; min-width:180px;">
                            <div id="exc-cod-area-${grp}" style="display:none; padding-top:4px;">
                                <button type="button" class="btn-small btn-red" onclick="loadTrendCodList()">사망원인 로드</button>
                                <div id="trend-cod-list-exc-${grp}" style="margin-top:10px; width:100%;"></div>
                            </div>
                        </div>
                    </div>
                    <div class="filter-row">
                        <label class="filter-label"><input type="checkbox" id="exc-use-are-${grp}" onchange="toggleTrendInputs('${grp}')"> ARE 발생</label>
                        <div style="flex:1; min-width:180px;">
                            <div id="exc-are-area-${grp}" class="filter-controls" style="display:none; padding-top:4px;">
                                <label class="chk-label"><input type="checkbox" class="exc-are-chk-${grp}" value="micro"> Micro</label>
                                <label class="chk-label"><input type="checkbox" class="exc-are-chk-${grp}" value="macro"> Macro</label>
                                <label class="chk-label"><input type="checkbox" class="exc-are-chk-${grp}" value="미확인"> 미확인</label>
                            </div>
                        </div>
                    </div>
                    <div class="filter-row">
                        <label class="filter-label"><input type="checkbox" id="exc-use-inf-${grp}" onchange="toggleTrendInputs('${grp}')"> 뇌경색</label>
                        <div style="flex:1; min-width:180px;">
                            <div id="exc-inf-area-${grp}" class="filter-controls" style="display:none; padding-top:4px;">
                                <select id="exc-inf-tp-${grp}"><option value="all">시점 전체</option><option value="D2">D2</option><option value="W1">W1</option><option value="W4">W4</option><option value="W8">W8</option><option value="W12">W12</option></select>
                                <select id="exc-inf-sz-${grp}"><option value="all">크기 전체(있음)</option><option value="Small">Small</option><option value="Large">Large</option><option value="None">없음(None)</option></select>
                            </div>
                        </div>
                    </div>
                </div>
            </div>`;

        main.innerHTML = `
        <div class="card">
            <h3 style="margin:0 0 20px 0; border-bottom:3px double var(--ink); padding-bottom:6px;">조건 분석 (다중 복합 필터)</h3>
            <div class="trend-opt-box">
                <div style="font-weight:bold; color:var(--ink); margin-bottom:10px; border-bottom:2px solid var(--ink); padding-bottom:5px;">1. 코호트 선택</div>
                <div id="trend-cohort-list" style="display:flex; flex-wrap:wrap; gap:15px; margin-bottom:15px;">로딩 중...</div>
            </div>

            <div class="trend-opt-box" style="padding-bottom:10px;">
                <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:2px solid var(--ink); padding-bottom:15px; margin-bottom:15px;">
                    <div style="font-weight:bold; color:var(--ink); font-size:1.05rem;">2. 분류 기준 설정</div>

                    <div style="display:flex; gap:20px; background:var(--paper); border:1px solid var(--rule); padding:8px 15px; border-radius:2px;">
                        <label style="font-weight:bold; cursor:pointer; color:var(--ink);">
                            <input type="radio" name="trend-mode" value="single" checked onchange="switchTrendMode()" style="transform:scale(1.2); margin-right:5px;"> 단일 조건 (A vs 나머지)
                        </label>
                        <label style="font-weight:bold; cursor:pointer; color:var(--ink);">
                            <input type="radio" name="trend-mode" value="cross" onchange="switchTrendMode()" style="transform:scale(1.2); margin-right:5px;"> 교차 비교 (A vs B)
                        </label>
                    </div>
                </div>

                <div id="cross-mode-warning" style="display:none; color:#7C2A30; font-weight:bold; font-size:0.9rem; margin-bottom:15px; background:var(--stock-pink-soft); padding:10px 15px; border-radius:2px; border:1px solid var(--stock-pink); align-items:center; gap:8px;">
                    <i class="material-icons" aria-hidden="true" style="font-size:1.2rem;">info</i>
                    <span>조건은 서로 겹치지 않게(배타적으로) 설정해 주세요. 양쪽 조건에 모두 해당되는 개체는 <b>Group A에 우선 배정</b>됩니다.</span>
                </div>

                <div id="trend-tabs" style="display:flex; gap:10px; margin-bottom: 20px;">
                    <button id="trend-tab-btn-a" onclick="switchTrendTab('a')" style="flex:1; padding:12px; font-size:1.05rem; font-weight:bold; border:2px solid var(--ink); background:var(--stock-blue-soft); color:var(--ink); border-radius:2px; cursor:pointer; transition:0.2s;">Group A 조건 세팅</button>
                    <button id="trend-tab-btn-b" onclick="switchTrendTab('b')" style="flex:1; padding:12px; font-size:1.05rem; font-weight:bold; border:1px dashed var(--rule); background:var(--paper); color:var(--ink-soft); border-radius:2px; cursor:pointer; transition:0.2s; display:none;">Group B 조건 세팅</button>
                </div>

                <div id="trend-panel-a">
                    ${buildFilterUI('a')}
                </div>
                <div id="trend-panel-b" style="display:none;">
                    ${buildFilterUI('b')}
                </div>
            </div>
            
            <button class="btn btn-blue" onclick="analyzeTrend()" style="font-size:1.1rem; padding:15px; width:100%;">설정된 조건으로 분석 시작</button>
        </div>
        <div id="trend-res-area" class="trend-container"></div>`;
        renderCohortCheckboxes('trend-cohort-list');
        return;
    }

    // 2. Admin (데이터 관리)
    if(view === 'admin') {
        const pw = prompt("관리자 비밀번호를 입력하세요");
        if(pw !== '1234') { alert("비밀번호 오류"); return; }
        main.innerHTML = `
        <div class="card">
            <h3 style="margin:0 0 14px 0; border-bottom:3px double var(--ink); padding-bottom:6px;">데이터 관리</h3>

            <div style="text-align:right; margin-bottom:10px;">
                <button id="btn-backup" class="btn btn-small" style="width:auto; background:var(--ink); color:var(--paper);" onclick="backupAllData()">전체 데이터 백업(JSON)</button>
            </div>

            <div class="tab-container">
                <div id="adm-del" class="tab active" onclick="admTab('del')">데이터 삭제</div>
                <div id="adm-edit" class="tab" onclick="admTab('edit')">데이터 수정</div>
                <div id="adm-logs" class="tab" onclick="admTab('logs')">로그 삭제</div>
                <div id="adm-up" class="tab" onclick="admTab('up')">업로드(CSV)</div>
                <div id="adm-ai" class="tab" onclick="admTab('ai')" style="background:var(--stock-blue-soft); color:var(--ink); font-weight:bold; border-bottom:3px solid var(--ink-blue);">AI 논문 추출</div>
            </div>
            
            <div id="tab-del">
                <div class="input-group">
                    <label>개별 랫드 삭제 (ID)</label>
                    <div style="display:flex; gap:10px;"><input type="text" id="del-id" placeholder="C1101"><button class="btn btn-red btn-small" onclick="deleteRat()">삭제</button></div>
                </div>
                <hr style="margin:20px 0; border:0; border-top:1px solid var(--rule);">
                <div class="input-group">
                    <label>코호트 전체 삭제 (Cohort No)</label>
                    <div style="display:flex; gap:10px;"><input type="number" id="del-cohort" placeholder="11"><button class="btn btn-red btn-small" onclick="deleteCohort()">전체 삭제</button></div>
                </div>
            </div>
            
            <div id="tab-edit" style="display:none;">
                <div class="tab-container" style="margin-bottom:10px;">
                    <div id="de-tab-rat" class="tab active" onclick="deSubTab('rat')">랫드 수정</div>
                    <div id="de-tab-cage" class="tab" onclick="deSubTab('cage')">케이지 수정</div>
                </div>

                <div id="de-pane-rat">
                    <div class="input-group">
                        <label>코호트를 고르면 개체 목록이 나옵니다</label>
                        <select id="de-rat-cohort" style="width:100%; padding:9px; border-radius:2px; border:1px solid #C9C5B8;">
                            <option value="">로딩 중...</option>
                        </select>
                    </div>
                    <div id="de-rat-list"></div>
                    <div id="edit-result" style="margin-top:12px;"></div>
                </div>

                <div id="de-pane-cage" style="display:none;">
                    <div class="input-group">
                        <label>코호트를 고르면 케이지 목록이 나옵니다</label>
                        <select id="de-cage-cohort" style="width:100%; padding:9px; border-radius:2px; border:1px solid #C9C5B8;">
                            <option value="">로딩 중...</option>
                        </select>
                    </div>
                    <div id="de-cage-check"></div>
                    <div id="de-cage-list"></div>
                    <div id="de-cage-records"></div>
                </div>
            </div>
            
            <div id="tab-logs" style="display:none;">
                <div class="input-group">
                    <label>랫드 ID 검색 (로그 불러오기)</label>
                    <div style="display:flex; gap:10px;"><input type="text" id="log-rat-id" placeholder="C1101"><button class="btn btn-blue btn-small" onclick="searchLogsDel()">로그 조회</button></div>
                </div>
                <div id="log-del-result" style="margin-top:15px;"></div>
            </div>

            <div id="tab-up" style="display:none;">
                <div style="background:var(--stock-canary-soft); padding:15px; border-radius:2px; border:1px solid #E3C55C; margin-bottom:15px; font-size:0.9rem; line-height:1.5; color:#6B571C;">
                    <b>🚨 엑셀 업로드 주의사항</b><br>
                    1. 엑셀 첫 줄 헤더 명칭을 정확히 일치시켜주세요. (Rat_ID 필수)<br>
                    2. 날짜는 YYYY-MM-DD (예: 2026-02-23) 형식으로 적어주세요.<br>
                    3. 메모 란에는 절대 <b>쉼표(,)</b>를 쓰지 마세요. 열려있는 파일 형식 문제로 에러가 납니다.<br>
                    4. 파일을 반드시 <b>[CSV UTF-8 (쉼표로 분리)]</b> 형식으로 저장 후 올려주세요.
                </div>
                <div class="input-group">
                    <label>CSV 파일 선택</label>
                    <input type="file" id="csv-upload-input" accept=".csv" onchange="parseRatUploadCSV(event)" style="border:2px dashed var(--navy); padding:15px; background:#f8f9fa;">
                </div>
                <div id="csv-preview-area" style="margin-top:15px; max-height: 400px; overflow-y:auto; font-size:0.85rem;"></div>
                <button id="btn-save-csv" class="btn btn-green" style="margin-top:15px; display:none; width:100%; font-size:1.1rem; padding:12px;" onclick="saveCsvToDB()">🚀 검토 완료: 데이터베이스에 덮어쓰기</button>
            </div>

            <div id="tab-ai" style="display:none;">
                <div style="background:var(--stock-blue-soft); padding:15px; border-radius:2px; border:1px solid var(--ink-blue); margin-bottom:15px; font-size:0.95rem; line-height:1.5; color:var(--ink);">
                    <b>🧠 AI 딥러닝 & 논문 초안 작성용 데이터 추출기</b><br>
                    - 코호트 조건(메모), 개체별 타임라인(수술/사망/MR/샘플 채취일), 혈압/체중 변화, ARE 발생 여부가 AI가 읽기 가장 좋은 형태로 정리됩니다.<br>
                    - 추출된 텍스트 파일을 <b>Gemini, ChatGPT, Claude</b>에 업로드하고 논문 주제나 초안 작성을 지시하세요.
                </div>
                
                <div style="display:flex; gap:10px; margin-top:20px;">
                    <button id="btn-extract-ai" class="btn" style="background:#8e24aa; color:white; font-size:1.1rem; padding:15px;" onclick="exportForAI()">📄 AI 프롬프트용 텍스트 데이터 추출 및 다운로드</button>
                </div>
                <div id="ai-extract-status" style="margin-top:15px; font-weight:bold; color:var(--navy); text-align:center;"></div>

                <div style="margin-top:28px; border-top:3px double var(--ink); padding-top:16px;">
                    <b style="font-size:1rem;">논문용 CSV</b>
                    <div style="font-size:0.85rem; color:var(--ink-soft); margin:6px 0 12px; line-height:1.6;">
                        엑셀·통계 프로그램에 바로 넣는 표입니다. 모든 표에 cohort · group · ratId가 있어 서로 붙일 수 있습니다.<br>
                        POD는 수술일 기준으로 다시 계산합니다(옛 코호트의 시점 라벨과 다를 수 있음). 숨김 처리된 개체는 빠집니다.
                    </div>
                    <div style="display:flex; gap:8px; align-items:center; margin-bottom:6px; font-size:0.85rem;">
                        <b>코호트</b>
                        <button type="button" class="btn-small" onclick="pcAll(true)">전체 선택</button>
                        <button type="button" class="btn-small" onclick="pcAll(false)">전체 해제</button>
                    </div>
                    <div id="pc-cohorts" style="font-size:0.9rem; margin-bottom:12px;">불러오는 중...</div>
                    <div style="display:flex; gap:10px; flex-wrap:wrap;">
                        <button type="button" class="btn btn-blue pc-btn" style="width:auto;" onclick="exportPaperCsv('simple')">간단 파일 받기
                            <span style="display:block; font-weight:normal; font-size:0.75rem;">한 장 · 1행 = 1마리 · 코드명·수술·ARE·MRA·샘플·사망·ARE위치</span></button>
                        <button type="button" class="btn pc-btn" style="width:auto;" onclick="exportPaperCsv('full')">자세한 파일 받기
                            <span style="display:block; font-weight:normal; font-size:0.75rem;">4개 · 개체표 · ARE 병변표 · 측정표(체중·혈압) · MR표</span></button>
                    </div>
                    <div id="pc-status" style="margin-top:10px; font-size:0.85rem;"></div>
                </div>
            </div>

        </div>`;
        return;
    }


    // 3. Cohort Analysis (코호트 분석)
    // 코호트 설정 (군 · 시점 · 사육 기본값 · 약물 프로토콜)
    if (view === 'cohortcfg') {
        await renderCohortConfigView(main);
        return;
    }

    // 케이지 현황 (배정 · 이동 · 추가/삭제)
    if (view === 'cages') {
        await renderCageStatusView(main);
        return;
    }

    // 사건 기록 · 예외
    if (view === 'events') { await renderEventsView(main); return; }
    if (view === 'inbox')  { await renderInboxView(main);  return; }

    // 대시보드 (사이트를 열면 처음 보이는 화면)
    if (view === 'home') {
        await renderDashboardView(main);
        return;
    }

    // 케이지별 입력 (매일 도는 루틴)
    if (view === 'cageinput') {
        await renderCageInputView(main);
        return;
    }

    // 일괄 입력 (수술 · MR)
    if (view === 'batch') {
        await renderBatchEntryView(main);
        return;
    }

    // 섭취량 · 투여량 분석
    if (view === 'intake') {
        await renderIntakeView(main);
        return;
    }

    if(view === 'cohort') {
        main.innerHTML = `
        <div class="card">
            <h3 style="margin:0 0 14px 0; border-bottom:3px double var(--ink); padding-bottom:6px;">코호트 분석 (통합 보기)</h3>
            <div id="co-check-list" style="display:flex; flex-wrap:wrap; gap:15px; margin-bottom:15px; padding:15px; background:var(--paper); border-radius:2px; border:1px solid var(--rule); max-height:150px; overflow-y:auto;">로딩 중...</div>

            <button class="btn btn-blue" onclick="loadCohortDetail()">분석 시작</button>
        </div>
        <div id="cohort-res"></div>`;
        await renderCohortCheckboxes('co-check-list');
        return;
    }
    
    // 4. Cohort Compare (코호트 비교)
    if (view === 'compare') {
        main.innerHTML = `
        <div class="card">
            <h3 style="margin:0 0 14px 0; border-bottom:3px double var(--ink); padding-bottom:6px;">코호트 비교</h3>
            <div class="tab-container">
                <div id="cp-tab-ind" class="tab active" onclick="switchCompTab('ind')">개별 비교</div>
                <div id="cp-tab-grp" class="tab" onclick="switchCompTab('grp')">그룹 비교</div>
                <div id="cp-tab-bat" class="tab" onclick="switchCompTab('bat')">배치 비교</div>
            </div>
            <div id="cp-ui-ind">
                <div id="comp-check-list" style="display:flex; flex-wrap:wrap; gap:15px; margin-bottom:15px; padding:15px; background:var(--paper); border-radius:2px; border:1px solid var(--rule); max-height:150px; overflow-y:auto;">로딩 중...</div>

                <button class="btn btn-blue" onclick="loadCohortComparison()">개별 비교 시작</button>
            </div>
            <div id="cp-ui-grp" style="display:none;">
                <div style="display:flex; gap:10px; margin-bottom:15px; flex-wrap:wrap;">
                    <div style="flex:1; min-width:200px; border:1px solid var(--rule); padding:10px; border-radius:2px; background:var(--paper);">
                        <div style="font-weight:bold; color:var(--ink); border-bottom:2px solid var(--ink); margin-bottom:5px; padding-bottom:5px;">Group A</div>
                        <div id="grp-list-a" style="max-height:150px; overflow-y:auto;"></div>
                    </div>
                    <div style="flex:1; min-width:200px; border:1px solid var(--rule); padding:10px; border-radius:2px; background:var(--paper);">
                        <div style="font-weight:bold; color:var(--ink); border-bottom:2px solid var(--ink); margin-bottom:5px; padding-bottom:5px;">Group B</div>
                        <div id="grp-list-b" style="max-height:150px; overflow-y:auto;"></div>
                    </div>
                    <div style="flex:1; min-width:200px; border:1px solid var(--rule); padding:10px; border-radius:2px; background:var(--paper);">
                        <div style="font-weight:bold; color:var(--ink); border-bottom:2px solid var(--ink); margin-bottom:5px; padding-bottom:5px;">Group C (Optional)</div>
                        <div id="grp-list-c" style="max-height:150px; overflow-y:auto;"></div>
                    </div>
                </div>

                <button class="btn btn-blue" onclick="loadGroupComparison()">그룹 비교 시작</button>
            </div>
            <div id="cp-ui-bat" style="display:none;">
                <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap; margin-bottom:10px;">
                    <label style="font-weight:bold; color:var(--ink);">코호트</label>
                    <select id="bat-cohort" onchange="renderBatchList()" style="padding:8px; border-radius:2px; border:1px solid #C9C5B8; min-width:140px;"><option>로딩 중...</option></select>
                    <span style="font-size:0.8rem; color:var(--ink-soft);">군을 합쳐 배치끼리 봅니다 (배치 × 군으로 쪼개지 않음)</span>
                </div>
                <div id="bat-list" style="padding:10px; background:var(--paper); border:1px solid var(--rule); border-radius:2px; margin-bottom:15px;"></div>
                <button class="btn btn-blue" onclick="loadBatchComparison()">배치 비교 시작</button>
            </div>
        </div>
        <div id="comp-res-area" class="comp-grid"></div>`;
        await renderCohortCheckboxes('comp-check-list');
        await renderGroupSelectors();
        if (typeof renderBatchSelectors === 'function') await renderBatchSelectors();
        return;
    }

    // 5. Other Views
    if(view === 'dash') { main.innerHTML = `<div id="dash-container">로딩 중...</div>`; loadDashboard(targetId); }
    else if(view === 'detail') {
        main.innerHTML = `
        <div class="card">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px;">
                <h3 style="margin:0;">랫드 상세</h3>
                <button type="button" class="btn-small db-tap" onclick="backToRatList()"
                        style="width:auto; padding:6px 12px; background:var(--paper); color:var(--ink); outline:1px solid var(--rule); border:none; border-radius:2px; cursor:pointer; font-weight:bold;">
                    <i class="material-icons" aria-hidden="true" style="font-size:1rem; vertical-align:text-bottom;">arrow_back</i> 랫드 명부</button>
            </div>
            <div style="display:flex; gap:10px;">
                <div style="flex:1;">
                    <label style="font-size:0.85rem; font-weight:bold; color:var(--navy);">코호트 선택</label>
                    <select id="dt-cohort-sel" onchange="updateRatList()" style="width:100%; padding:10px;">
                        <option value="">로딩 중...</option>
                    </select>
                </div>
                <div style="flex:1;">
                    <label style="font-size:0.85rem; font-weight:bold; color:var(--navy);">번호(ID) 선택</label>
                    <div style="display:flex; gap:6px;">
                        <select id="dt-rat-sel" onchange="loadDetailData()" style="flex:1; min-width:0; padding:10px;">
                            <option value="">-</option>
                        </select>
                        <button type="button" class="btn-small" onclick="stepDetailRat(-1)" title="윗번호" aria-label="윗번호로" style="padding:0 12px; border:1px solid var(--ink); background:var(--sheet); color:var(--ink); border-radius:2px; cursor:pointer; font-weight:bold;">▲</button>
                        <button type="button" class="btn-small" onclick="stepDetailRat(1)" title="아랫번호" aria-label="아랫번호로" style="padding:0 12px; border:1px solid var(--ink); background:var(--sheet); color:var(--ink); border-radius:2px; cursor:pointer; font-weight:bold;">▼</button>
                    </div>
                </div>
            </div>
        </div>
        <div id="detail-view"></div>`; 
        await initDetailSelectors(targetId);
    }
else if(view === 'daily') {
        currentScores = { act: 0, fur: 0, eye: 0 };
        main.innerHTML = `
            <div class="card" style="padding: 15px;">
                <h3 style="margin:0 0 20px 0; color:var(--ink); border-bottom:3px double var(--ink); padding-bottom:6px;">상태 & 체중 통합 기록</h3>

                <div style="background:var(--paper); padding:15px; border-radius:2px; margin-bottom:15px; display:inline-flex; gap:12px; flex-wrap:wrap; border:1px solid var(--rule); align-items:center;">
                    <div style="display:flex; gap:6px; align-items:center;">
                        <input type="number" id="dc-c" placeholder="코호트" aria-label="코호트 번호" oninput="mkId('dc')" style="width:80px; padding:8px; border-radius:2px; border:1px solid #C9C5B8; text-align:center; outline:none;">
                        <input type="number" id="dc-r" placeholder="번호" aria-label="개체 번호" oninput="mkId('dc')" style="width:80px; padding:8px; border-radius:2px; border:1px solid #C9C5B8; text-align:center; outline:none;">
                        <select id="dc-g" onchange="mkId('dc')" aria-label="그룹" style="width:65px; padding:8px 4px; border-radius:2px; border:1px solid #C9C5B8; outline:none; cursor:pointer;">
                            <option value="0">G0</option><option value="1">G1</option><option value="2">G2</option><option value="3">G3</option>
                            <option value="4">G4</option><option value="5">G5</option>
                        </select>
                    </div>
                    <input type="text" id="dc-id" readonly placeholder="ID 결과" aria-label="생성된 개체 ID" class="mono" style="width:130px; padding:8px; background:var(--stock-canary-soft); border:1px solid #E3C55C; border-radius:2px; text-align:center; font-weight:bold; color:var(--ink);">
                    <input type="date" id="dc-date" aria-label="기록일" style="width:150px; padding:8px; border-radius:2px; border:1px solid #C9C5B8; outline:none; cursor:pointer;">
                </div>

                <div class="combined-record-container" style="display:flex; gap:15px;">
                    <div style="flex:1; padding:15px; border:1px solid var(--rule); border-radius:2px; background:var(--sheet);">
                        <h4 style="margin-top:0; border-bottom:2px solid var(--ink); padding-bottom:5px;"><i class="material-icons" aria-hidden="true" style="font-size:18px; vertical-align:middle;">assignment</i> 상태 (Daily)</h4>
                        ${['act','fur','eye'].map(k => `
                        <div class="input-group">
                            <label style="font-size:0.8rem;">${k.toUpperCase()}</label>
                            <div class="rating-box">${[1,2,3,4,5].map(n => `<button class="rate-btn" onclick="score('${k}', ${n}, this)">${n}</button>`).join('')}</div>
                        </div>`).join('')}
                        <div id="score-res" class="status-box">선택 필요</div>
                        <textarea id="dc-note" rows="2" placeholder="메모" style="width:100%; margin-top:10px;"></textarea>
                        <div style="margin-top:10px;"><input type="checkbox" id="is-dead" style="width:auto;"> <label style="display:inline; color:var(--red);">사망 시 체크</label></div>
                    </div>

                    <div style="flex:1; padding:15px; border:1px solid var(--ink-blue); border-radius:2px; background:var(--stock-blue-soft);">
                        <h4 style="margin-top:0; color:var(--ink); border-bottom:2px solid var(--ink); padding-bottom:5px;"><i class="material-icons" aria-hidden="true" style="font-size:18px; vertical-align:middle;">monitor_weight</i> 체중 (Weight)</h4>
                        <div class="input-group">
                            <label>시점 선택</label>
                            <select id="dc-tp" class="mono" style="width:100%; padding:10px; border-radius:2px; border:1px solid #C9C5B8;">
                                <option value="Manual">Manual (수기 입력)</option>
                                <option value="D00">D00</option><option value="D0">D0</option><option value="D2">D2</option>
                                <option value="W1">W1</option><option value="W2">W2</option><option value="W4">W4</option>
                                <option value="W8">W8</option><option value="W12">W12</option>
                            </select>
                        </div>
                        <div class="input-group" style="margin-top:15px;">
                            <label>체중 (g)</label>
                            <input type="number" id="dc-wt" inputmode="decimal" placeholder="체중 입력" class="mono" style="width:100%; padding:10px; border:1px solid #C9C5B8;">
                        </div>
                    </div>
                </div>

                <button class="btn btn-green" onclick="saveDaily()" style="margin-top:20px; width:100%; height:50px; font-size:1.1rem;">데이터 통합 저장</button>
            </div>
        `;
        document.getElementById('dc-date').value = getTodayStr();
    }
    else if(view === 'add') { 
        main.innerHTML = `<div class="card"><h3 style="margin:0 0 14px 0; border-bottom:3px double var(--ink); padding-bottom:6px;">대량 등록</h3><div style="display:flex; gap:10px; margin-bottom:10px;"><div class="input-group" style="flex:1;"><label>코호트</label><input type="number" id="add-c"></div><div class="input-group" style="flex:1;"><label>그룹</label><select id="add-g" style="width:100%; padding:8px; border-radius:2px; border:1px solid #C9C5B8;"><option value="0">G0</option><option value="1">G1</option><option value="2">G2</option><option value="3">G3</option><option value="4">G4</option><option value="5">G5</option></select></div></div><div style="display:flex; gap:10px;"><input type="number" id="add-s" placeholder="시작번호"><input type="number" id="add-e" placeholder="끝번호"></div><div style="display:flex; gap:10px; margin-top:10px;"><div class="input-group" style="flex:1;"><label>반입일</label><input type="date" id="add-d"></div><div class="input-group" style="flex:1;"><label>반입주령</label><select id="add-age" style="width:100%; padding:8px; border-radius:2px; border:1px solid #C9C5B8;"><option value="">선택</option>${[5,6,7,8,9,10].map(v => `<option value="${v}">${v}주령</option>`).join('')}</select></div></div><button class="btn btn-green" onclick="saveBulk()">등록</button></div>`; 
        document.getElementById('add-d').value = getTodayStr(); 
    }
    else if(view === 'rec') { 
        let timeOpts = `<option>Manual</option><option>Arrival</option><option>D00</option><option>D0</option><option>D2</option>`;
        for(let i=1; i<=30; i++) { timeOpts += `<option>W${i}</option>`; }
        main.innerHTML = `
        <div class="card">
            <h3>혈압/체중 기록</h3>
            <div style="display:flex; gap:10px;">
                <input type="number" id="re-c" placeholder="C" oninput="mkId('re')">
                <input type="number" id="re-r" placeholder="N" oninput="mkId('re')">
                <select id="re-g" onchange="mkId('re')" style="padding:5px; border-radius:2px; border:1px solid #C9C5B8;"><option value="0">G0</option><option value="1">G1</option><option value="2">G2</option><option value="3">G3</option><option value="4">G4</option><option value="5">G5</option></select>
            </div>
            <input type="text" id="re-id" readonly class="mono" style="background:var(--stock-canary-soft); border:1px solid #E3C55C; margin:10px 0;">
            <label style="font-size:0.8rem; font-weight:bold; color:var(--navy);">시점 선택</label>
            <select id="re-tp" style="margin-bottom:10px;">${timeOpts}</select>
            <input type="date" id="re-date" style="margin-top:5px;">
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-top:10px;">
                <input type="number" id="re-s" placeholder="SBP" oninput="calM()">
                <input type="number" id="re-d" placeholder="DBP" oninput="calM()">
            </div>
            <input type="number" id="re-m" placeholder="Mean" readonly style="background:#eee; margin-top:10px;">
            <input type="number" id="re-w" placeholder="WT(g)" step="0.1" style="margin-top:10px;">
            <button class="btn btn-green" onclick="saveRec()" style="margin-top:15px;">저장</button>
        </div>`; 
        document.getElementById('re-date').value = getTodayStr(); 
    }
    else if(view === 'bp') { 
        main.innerHTML = `<div class="card"><h3 style="margin:0 0 14px 0; border-bottom:3px double var(--ink); padding-bottom:6px;">BP Analyzer (PC Ver.)</h3><div class="bp-controls" style="background:var(--paper); padding:15px; border-radius:2px; border:1px solid var(--rule);"><label><input type="radio" name="bp-mode" value="control" checked> Control</label><label style="margin-left:20px;"><input type="radio" name="bp-mode" value="induction"> Induction</label><br><input type="file" id="bp-file-input" accept=".csv" multiple style="margin-top:15px; width:100%; border:2px dashed var(--ink); padding:10px; box-sizing:border-box;"></div><div id="bp-output" style="margin-top:20px;"></div></div>`; 
        document.getElementById('bp-file-input').addEventListener('change', loadBPFiles); 
    }
}


function toggleMenu() {
    const nav = document.getElementById('sidebar');
    const ol = document.getElementById('overlay');
    nav.classList.toggle('open');
    ol.style.display = nav.classList.contains('open') ? 'block' : 'none';
}

// 간단한 토글 헬퍼 함수 (script 태그 내 아무데나 추가해주세요)
function toggleDisplay(id) {
    const el = document.getElementById(id);
    const show = (el.style.display === 'none' || el.style.display === '');
    el.style.display = show ? 'block' : 'none';
    // 비교 화면이면 다른 열의 같은 상세 칸도 같이 열고 닫는다 — 한쪽만 길어져 좌우 줄이 어긋나지 않게 (2026-11-02)
    const m = String(id).match(/^(.*_(?:comp|grp|bat)_)\d+$/);
    if (m && el.closest('.comp-col')) {
        document.querySelectorAll(`#comp-res-area [id^="${m[1]}"]`).forEach(x => { if (/^\d+$/.test(x.id.slice(m[1].length))) x.style.display = show ? 'block' : 'none'; });
        if (typeof compAlign === 'function') compAlign();
    }
}


function toggleDetails(detailId, btnId) {
    const el = document.getElementById(detailId);
    const btn = document.getElementById(btnId);
    if(el.style.display === 'none') {
        el.style.display = 'block';
        btn.innerText = '▲ 상세 데이터 접기';
        btn.classList.replace('btn-blue', 'btn-red');
    } else {
        el.style.display = 'none';
        btn.innerText = '▼ 상세 데이터 보기 (Detail)';
        btn.classList.replace('btn-red', 'btn-blue');
    }
}

// 데이터 수정 안의 하위 탭 (랫드 / 케이지)
function deSubTab(mode) {
    ['rat', 'cage'].forEach(m => {
        const btn = document.getElementById('de-tab-' + m);
        const pane = document.getElementById('de-pane-' + m);
        if (btn) btn.classList.toggle('active', m === mode);
        if (pane) pane.style.display = (m === mode) ? 'block' : 'none';
    });
    if (mode === 'rat') deInitRatEdit(); else deInitCageEdit();
}

function admTab(mode) {
    // 1. 모든 탭 버튼의 활성화(active) 상태 해제
    document.querySelectorAll('.tab-container .tab').forEach(t => t.classList.remove('active'));
    
    // 2. 클릭한 탭 버튼만 활성화
    const btn = document.getElementById('adm-' + mode);
    if(btn) btn.classList.add('active');
    
    // 3. 내용 화면 숨기기/보이기 제어 (여기에 'up', 'ai'가 추가되어야 겹치지 않습니다)
    ['del', 'edit', 'logs', 'up', 'ai'].forEach(m => {
        const el = document.getElementById('tab-' + m);
        if(el) {
            el.style.display = (m === mode) ? 'block' : 'none';
        }
    });

    // 수정 탭을 열면 코호트 목록을 채워둔다
    if (mode === 'edit') deSubTab('rat');
    // 논문용 CSV의 코호트 목록
    if (mode === 'ai' && typeof initPaperCsv === 'function') initPaperCsv();
}


// --- Group Comparison Helpers ---
function switchCompTab(mode) {
    ['ind', 'grp', 'bat'].forEach(m => {
        const t = document.getElementById(`cp-tab-${m}`), u = document.getElementById(`cp-ui-${m}`);
        if (t) t.className = mode === m ? 'tab active' : 'tab';
        if (u) u.style.display = mode === m ? 'block' : 'none';
    });
}


function toggleDailyLog() { const t = document.getElementById('daily-detail-table'); t.style.display = t.style.display === 'none' ? 'block' : 'none'; }
function toggleBpLog() { const t = document.getElementById('bp-detail-table'); t.style.display = t.style.display === 'none' ? 'block' : 'none'; }// JavaScript source code