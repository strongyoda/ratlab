
// [안전장치] 삭제는 되돌릴 수 없다. 확인창 한 번으로 코호트가 통째로 날아가던 것을 막는다.
// 기본은 '숨김(보관)'이고, 진짜 삭제는 대상을 직접 타이핑해야 진행된다.

async function deleteRat() {
    const id = (document.getElementById('del-id').value || '').trim();
    if (!id) return alert('랫드 ID를 입력하세요.');

    const snap = await db.collection('rats').where('ratId', '==', id).get();
    if (snap.empty) return alert(`'${id}' 개체를 찾을 수 없습니다.`);

    const counts = {};
    for (const c of ['dailyLogs', 'doseLogs', 'measurements']) {
        counts[c] = (await db.collection(c).where('ratId', '==', id).get()).size;
    }
    const summary = `측정 ${counts.measurements}건 · 일일기록 ${counts.dailyLogs}건 · 투약 ${counts.doseLogs}건`;

    const mode = prompt(
        `'${id}' 처리 방법을 고르세요.\n\n` +
        `연결된 데이터: ${summary}\n\n` +
        `  숨김  → 목록에서만 감춤 (되돌릴 수 있음)\n` +
        `  삭제  → 영구 삭제 (되돌릴 수 없음)\n\n` +
        `'숨김' 또는 '삭제'를 입력하세요.`, '숨김');
    if (mode === null) return;

    if (mode.trim() === '숨김') {
        for (const d of snap.docs) await d.ref.update({ archived: true, archivedAt: firebase.firestore.FieldValue.serverTimestamp() });
        // 숨긴 개체가 케이지에 남아 있으면 마리·일에 계속 잡혀 섭취량이 어긋난다
        await closeOpenHousing(id, '숨김');
        clearRatsCache();
        return alert(`'${id}'를 숨김 처리했습니다. 데이터는 그대로 있습니다.`);
    }
    if (mode.trim() !== '삭제') return alert('취소되었습니다.');

    const typed = prompt(`영구 삭제를 진행하려면 랫드 ID를 그대로 입력하세요.\n\n삭제 대상: ${id}\n${summary}`);
    if (typed === null) return;
    if (typed.trim() !== id) return alert('입력이 일치하지 않아 취소되었습니다.');

    try {
        for (const c of ['dailyLogs', 'doseLogs', 'measurements']) {
            const s = await db.collection(c).where('ratId', '==', id).get();
            for (const d of s.docs) await d.ref.delete();
        }
        const hs = await db.collection('ratHousing').where('ratId', '==', id).get();
        for (const d of hs.docs) await d.ref.delete();
        for (const d of snap.docs) await d.ref.delete();
        clearRatsCache();
        alert(`'${id}' 및 연결 데이터를 삭제했습니다.`);
    } catch (e) { console.error(e); alert('삭제 실패: ' + e.message); }
}

async function deleteCohort() {
    const c = (document.getElementById('del-cohort').value || '').trim();
    if (!c) return alert('코호트 번호를 입력하세요.');

    const snap = await db.collection('rats').where('cohort', '==', c).get();
    if (snap.empty) return alert(`코호트 ${c}에 개체가 없습니다.`);

    const mode = prompt(
        `코호트 ${c} 처리 방법을 고르세요.\n\n` +
        `대상 개체: ${snap.size}마리\n\n` +
        `  숨김  → 목록에서만 감춤 (되돌릴 수 있음)\n` +
        `  삭제  → 영구 삭제 (되돌릴 수 없음)\n\n` +
        `'숨김' 또는 '삭제'를 입력하세요.`, '숨김');
    if (mode === null) return;

    if (mode.trim() === '숨김') {
        for (const d of snap.docs) {
            await d.ref.update({ archived: true, archivedAt: firebase.firestore.FieldValue.serverTimestamp() });
            if (d.data().ratId) await closeOpenHousing(d.data().ratId, '숨김');
        }
        clearRatsCache();
        return alert(`코호트 ${c} (${snap.size}마리)를 숨김 처리했습니다.`);
    }
    if (mode.trim() !== '삭제') return alert('취소되었습니다.');

    const typed = prompt(
        `코호트 ${c}의 개체 ${snap.size}마리를 영구 삭제합니다.\n되돌릴 수 없습니다.\n\n` +
        `진행하려면 아래를 그대로 입력하세요:\n\n코호트 ${c} 삭제`);
    if (typed === null) return;
    if (typed.trim() !== `코호트 ${c} 삭제`) return alert('입력이 일치하지 않아 취소되었습니다.');

    try {
        // 재실 기록을 먼저 지운다 — 안 지우면 열린 재실이 영구히 남아
        // 같은 케이지를 다음 코호트가 쓸 때 마리·일 계산을 오염시킨다
        const hs = await db.collection('ratHousing').where('cohort', '==', String(c)).get();
        for (const d of hs.docs) await d.ref.delete();
        for (const d of snap.docs) await d.ref.delete();
        clearRatsCache();
        alert(`코호트 ${c} 개체 ${snap.size}마리와 재실 기록 ${hs.size}건을 삭제했습니다.\n(측정·일일기록 등 로그는 남아 있습니다)`);
    } catch (e) { console.error(e); alert('삭제 실패: ' + e.message); }
}



// 행 삭제 표시 함수
function markRowDel(btn) {
    const row = btn.closest('tr');
    if(row.classList.contains('row-del')) {
        row.classList.remove('row-del');
        btn.innerText = '삭제';
        btn.style.background = 'var(--red)';
    } else {
        row.classList.add('row-del');
        btn.innerText = '복구';
        btn.style.background = 'gray';
    }
}

async function searchForEdit(ratId) {
    // 목록에서 누르면 ID가 넘어오고, 예전처럼 검색창을 쓰면 거기서 읽는다
    const inp = document.getElementById('edit-id');
    const id = (ratId || (inp ? inp.value : '') || '').trim();
    if(!id) return alert("수정할 개체를 선택하세요");
    const resDiv = document.getElementById('edit-result');
    resDiv.innerHTML = '<div class="loader"></div> 데이터를 불러오는 중...';
    try {
        const ratQ = db.collection("rats").where("ratId", "==", id).get();
        const dailyQ = db.collection("dailyLogs").where("ratId", "==", id).orderBy("date").get();
        const measQ = db.collection("measurements").where("ratId", "==", id).orderBy("date").get();
        const [rSnap, dSnap, mSnap] = await Promise.all([ratQ, dailyQ, measQ]);
        if(rSnap.empty) { resDiv.innerHTML = "해당 ID의 랫드를 찾을 수 없습니다."; return; }
        const ratDoc = rSnap.docs[0];
        const rData = ratDoc.data();
        
        // 사인이 없으면 비워 둔다 — extractLegacyCod('')가 'Unknown'을 돌려줘서 생존 개체에 사인이 저장되던 문제 (2026-10-26)
        const currentCod = rData.cod || ((rData.codFull && rData.codFull !== '미기록') ? extractLegacyCod(rData.codFull) : '');
        const currentCodSec = rData.codSec || []; // 부원인 로드
        const currentAre = rData.are || '';
        let areMain = currentAre.split(' ')[0] || '';
        
        let cMicro = 0, cMacro = 0, cUnk = 0;
        if (rData.areCounts) {
            cMicro = rData.areCounts.micro || 0;
            cMacro = rData.areCounts.macro || 0;
            cUnk = rData.areCounts.unk || 0;
        } else {
            let areSub = currentAre.split(' ')[1] ? currentAre.split(' ')[1].replace(/[()]/g, '') : '';
            if(areSub === 'micro') cMicro = 1;
            else if(areSub === 'macro') cMacro = 1;
            else if(areSub === '미확인') cUnk = 1;
        }
        const mrOpts = ['-','D00','D0','D2','W1','W2','W3','W4','W5','W6','W7','W8','W9','W10','W11','W12','Death'];

        const standardCods = ['SAH', 'Infarction', 'Vasospasm', 'Sacrifice', 'Symptomatic Sacrifice', 'Abdominal Aorta Rupture', 'Thoracic Aorta Rupture', 'Surgical Failure', 'Protocol Deviation', 'Unknown'];
        const isOtherCod = currentCod && !standardCods.includes(currentCod) && currentCod !== '-' && currentCod !== '미기록';

        let html = `
        <div class="edit-container">
            <h3 style="color:var(--navy); border-bottom:2px solid var(--navy); padding-bottom:10px;">📝 통합 데이터 수정 (${rData.ratId})</h3>
            <div class="edit-section-title">기본 정보</div>
            <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
                <div class="input-group"><label>상태</label><select id="ed-status" style="padding:5px;"><option value="생존" ${rData.status==='생존'?'selected':''}>생존</option><option value="사망" ${rData.status==='사망'?'selected':''}>사망</option></select></div>
                <div class="input-group">
                    <label>사망 원인 (Primary COD)</label>
                    <select id="ed-cod" style="padding:5px; width:100%; box-sizing:border-box;" onchange="document.getElementById('ed-cod-other-wrap').style.display = this.value==='Other' ? 'block' : 'none';">
                        <option value="">-</option>
                        ${standardCods.map(c => `<option value="${c}" ${currentCod===c?'selected':''}>${c}</option>`).join('')}
                        <option value="Other" ${isOtherCod?'selected':''}>기타 (직접 입력)</option>
                    </select>
                    <div id="ed-cod-other-wrap" style="display:${isOtherCod?'block':'none'}; margin-top:5px;">
                        <input type="text" id="ed-cod-other" value="${isOtherCod ? currentCod : ''}" placeholder="사망 원인을 직접 입력하세요" style="width:100%; padding:5px; box-sizing:border-box;">
                    </div>
                    
                    <label style="margin-top:10px; display:block;">부원인 / 동반 (Secondary COD)</label>
                    <div style="display:flex; gap:5px; flex-wrap:wrap; background:var(--paper); padding:8px; border-radius:2px; border:1px solid var(--rule);">
                        ${['SAH', 'Infarction', 'Vasospasm', 'Bleeding', 'Seizure'].map(sec => `
                            <label style="cursor:pointer; font-size:0.8rem; display:flex; align-items:center;"><input type="checkbox" class="ed-cod-sec-chk" value="${sec}" ${currentCodSec.includes(sec)?'checked':''}> ${sec}</label>
                        `).join('')}
                    </div>
                </div>
                <div class="input-group">
                    <label>ARE 유무 및 갯수</label>
                    <div style="display:flex; gap:5px; flex-wrap:wrap; align-items:center;">
                        <select id="ed-are-main" style="padding:5px; width:60px;" onchange="document.getElementById('ed-are-counts').style.display = this.value==='O' ? 'flex' : 'none';">
                            <option value="">-</option>
                            <option value="O" ${areMain==='O'?'selected':''}>O</option>
                            <option value="X" ${areMain==='X'?'selected':''}>X</option>
                        </select>
                        <div id="ed-are-counts" style="display:${areMain==='O'?'flex':'none'}; gap:8px; align-items:center; background:var(--paper); padding:4px 8px; border-radius:2px;">
                            <label style="font-size:0.8rem; display:flex; align-items:center; margin:0;">mi <input type="number" id="ed-are-micro" value="${cMicro}" style="width:40px; margin-left:4px; padding:2px;"></label>
                            <label style="font-size:0.8rem; display:flex; align-items:center; margin:0;">ma <input type="number" id="ed-are-macro" value="${cMacro}" style="width:40px; margin-left:4px; padding:2px;"></label>
                            <label style="font-size:0.8rem; display:flex; align-items:center; margin:0;">미확인 <input type="number" id="ed-are-unk" value="${cUnk}" style="width:40px; margin-left:4px; padding:2px;"></label>
                        </div>
                    </div>
                </div>
                <div class="input-group"><label>사망일</label><input type="date" id="ed-death" value="${rData.deathDate||''}"></div>
                <div class="input-group"><label>반입일</label><input type="date" id="ed-arrival" value="${rData.arrivalDate||''}"></div>
                <div class="input-group"><label>수술일</label><input type="date" id="ed-surgery" value="${rData.surgeryDate||''}"></div>
                <div class="input-group"><label>투약시작일</label><input type="date" id="ed-dose-start" value="${rData.doseStartDate||''}"></div>
                <div class="input-group">
                    <label>반입주령</label>
                    <select id="ed-arrival-age" style="padding:5px;">
                        ${rData.arrivalAge ? '' : '<option value="" selected>- (미입력)</option>'}${[5,6,7,8,9,10].map(v => `<option value="${v}" ${rData.arrivalAge==v?'selected':''}>${v}주</option>`).join('')}
                    </select>
                </div>
                <div class="input-group"><label>OVX일자</label><input type="date" id="ed-ovx" value="${rData.ovxDate||''}"></div>
                
                <div class="input-group" style="grid-column: span 2;">
                    <label>샘플 (종류 & 날짜 & 메모)</label>
                    <div style="display:flex; gap:5px; flex-wrap:wrap;">
                        <select id="ed-sample-tp" style="padding:5px; width:100px;">
                            <option value="">-</option>
                            <option value="Histology" ${rData.sampleType==='Histology'?'selected':''}>Histology</option>
                            <option value="Cast" ${rData.sampleType==='Cast'?'selected':''}>Cast</option>
                            <option value="Fail" ${rData.sampleType==='Fail'?'selected':''}>못함</option>
                        </select>
                        <input type="date" id="ed-sample-date" value="${rData.sampleDate||''}" style="padding:5px; width:130px;">
                        <input type="text" id="ed-sample-memo" value="${rData.sampleMemo||''}" placeholder="샘플 특이사항 메모" style="padding:5px; flex:1; min-width:150px;">
                    </div>
                </div>
                
                <div class="input-group" style="grid-column: span 2;">
                    <label>MR 촬영 이력 (Infarction 관찰 포함)</label>
                    <div id="ed-mr-list" style="background:var(--paper); padding:10px; border-radius:2px; border:1px solid var(--rule);">
                        ${(rData.mrDates || []).map(mr => `
                            <div class="ed-mr-row" style="display:flex; gap:5px; margin-bottom:5px;">
                                <select class="ed-mr-tp" style="width:90px; padding:5px;">
                                    ${mrOpts.map(opt => `<option value="${opt}" ${mr.timepoint===opt?'selected':''}>${opt}</option>`).join('')}
                                </select>
                                <input type="date" class="ed-mr-dt" value="${mr.date}" style="padding:5px;">
                                <select class="ed-mr-sz" style="width:80px; padding:5px;">
                                    <option value="" ${!mr.infarctSize?'selected':''}>-</option>
                                    <option value="None" ${mr.infarctSize==='None'?'selected':''}>None</option>
                                    <option value="Small" ${mr.infarctSize==='Small'?'selected':''}>Small</option>
                                    <option value="Large" ${mr.infarctSize==='Large'?'selected':''}>Large</option>
                                </select>
                                <select class="ed-mr-loc" style="width:60px; padding:5px;">
                                    <option value="-" ${mr.infarctLoc==='-'||!mr.infarctLoc?'selected':''}>-</option>
                                    <option value="R" ${mr.infarctLoc==='R'?'selected':''}>R</option>
                                    <option value="L" ${mr.infarctLoc==='L'?'selected':''}>L</option>
                                    <option value="Both" ${mr.infarctLoc==='Both'?'selected':''}>Both</option>
                                </select>
                                <button class="btn-red btn-small" onclick="this.parentElement.remove()">X</button>
                            </div>
                        `).join('')}
                    </div>
                    <button class="btn-small btn-blue" onclick="addEdMrRow()" style="margin-top:5px;">+ MR 추가</button>
                </div>
            </div>

            <div class="edit-section-title">혈압/체중 <button class="btn btn-blue btn-small" style="float:right;" onclick="addTableRow('meas-tbody')">+ 추가</button></div>
            <table class="full-edit-table"><thead><tr><th>날짜</th><th>시점</th><th>SBP</th><th>DBP</th><th>Mean</th><th>WT</th><th>삭제</th></tr></thead><tbody id="meas-tbody">`;
        
        mSnap.forEach(doc => {
            const d = doc.data();
            html += `<tr data-id="${doc.id}" data-coll="measurements"><td><input type="date" class="row-date" value="${d.date}"></td><td><input type="text" class="row-tp" value="${d.timepoint||''}"></td><td><input type="number" class="row-sbp" value="${d.sbp||''}"></td><td><input type="number" class="row-dbp" value="${d.dbp||''}"></td><td><input type="number" class="row-mean" value="${d.mean||''}"></td><td><input type="number" class="row-wt" value="${d.weight||''}"></td><td><button class="del-btn" onclick="markRowDel(this)">삭제</button></td></tr>`;
        });
        html += `</tbody></table><div class="edit-section-title">데일리 체크 <button class="btn btn-blue btn-small" style="float:right;" onclick="addTableRow('daily-tbody')">+ 추가</button></div><table class="full-edit-table"><thead><tr><th>날짜</th><th>Act</th><th>Fur</th><th>Eye</th><th>Memo</th><th>삭제</th></tr></thead><tbody id="daily-tbody">`;
        dSnap.forEach(doc => {
            const d = doc.data();
            const actVal = (d.scores?.activity !== undefined) ? d.scores.activity : (d.scores?.act || 0);
            html += `<tr data-id="${doc.id}" data-coll="dailyLogs"><td><input type="date" class="row-date" value="${d.date}"></td><td><input type="number" class="row-act" value="${actVal}" style="width:40px"></td><td><input type="number" class="row-fur" value="${d.scores?.fur||0}" style="width:40px"></td><td><input type="number" class="row-eye" value="${d.scores?.eye||0}" style="width:40px"></td><td><input type="text" class="row-note" value="${d.note||''}"></td><td><button class="del-btn" onclick="markRowDel(this)">삭제</button></td></tr>`;
        });
        html += `</tbody></table><div style="height:60px;"></div> <button class="btn btn-green float-save-btn" onclick="saveTotalEdit('${ratDoc.id}','${rData.ratId}')">💾 전체 저장</button></div>`;
        resDiv.innerHTML = html;
    } catch(e) { console.error(e); resDiv.innerHTML = `<p style="color:red">오류: ${e.message}</p>`; }
}

// 입력칸이 불러올 때 값에서 바뀌었나 (input은 defaultValue, select는 처음 selected 옵션, 체크는 defaultChecked)
function edChanged(el) {
    if (!el) return false;
    if (el.type === 'checkbox' || el.type === 'radio') return el.checked !== el.defaultChecked;
    if (el.tagName === 'SELECT') {
        const o = [...el.options].find(x => x.defaultSelected) || el.options[0];
        return !!o && el.value !== o.value;
    }
    return el.value !== el.defaultValue;
}

async function saveTotalEdit(ratDocId, ratIdArg) {
    if(!confirm("모든 변경사항을 저장하시겠습니까?")) return;
    
    const batch = db.batch();
    const ratRef = db.collection("rats").doc(ratDocId);
    
    const mrRows = document.querySelectorAll('.ed-mr-row');
    const mrDatesArr = [];
    mrRows.forEach(row => {
        const tp = row.querySelector('.ed-mr-tp').value;
        const dt = row.querySelector('.ed-mr-dt').value;
        const sz = row.querySelector('.ed-mr-sz').value;
        const loc = row.querySelector('.ed-mr-loc').value;
        if(tp && dt) mrDatesArr.push({ timepoint: tp, date: dt, infarctSize: sz, infarctLoc: loc });
    });

    let codVal = document.getElementById('ed-cod').value;
    if (codVal === 'Other') {
        const otherInput = document.getElementById('ed-cod-other');
        if (otherInput) codVal = otherInput.value.trim();
        if (!codVal) return alert("기타 사망 원인을 입력해주세요.");
    }

    // 부원인(Secondary) 배열 추출
    const edSecChks = document.querySelectorAll('.ed-cod-sec-chk:checked');
    const codSecVal = Array.from(edSecChks).map(cb => cb.value);

    const areMain = document.getElementById('ed-are-main').value;
    let areVal = '';
    let areCounts = { micro: 0, macro: 0, unk: 0 };
    
    if (areMain === 'O') {
        areCounts.micro = Number(document.getElementById('ed-are-micro').value) || 0;
        areCounts.macro = Number(document.getElementById('ed-are-macro').value) || 0;
        areCounts.unk = Number(document.getElementById('ed-are-unk').value) || 0;
        areVal = `O (micro:${areCounts.micro}, macro:${areCounts.macro}, 미확인:${areCounts.unk})`;
    } else if (areMain === 'X') {
        areVal = 'X';
    }

    // 🌟 [수정] 데일리 로그 변경 시 rats.lastScore 자동 동기화를 위해
    //          rat 업데이트를 즉시 batch 에 넣지 않고 객체로 보관해뒀다가
    //          데일리 로그 순회 후 lastScore 합쳐서 한 번에 batch.update.
    // 바뀐 칸만 쓴다 — 불러올 때 값(defaultValue)과 비교. 안 건드린 칸까지 다시 쓰면 생존 개체에 사인
    // 'Unknown'이 박히고 MR infarct 빈칸이 'None'이 되는 식으로 오염됐다 (2026-10-26 점검)
    const elv = id => document.getElementById(id);
    const changed = id => edChanged(elv(id));
    const curSnap = await ratRef.get();
    if (!curSnap.exists) return alert('개체를 찾을 수 없습니다.');
    const old = curSnap.data();
    const ratUpdate = {};
    if (changed('ed-status')) ratUpdate.status = elv('ed-status').value;
    const dateIds = { 'ed-arrival': 'arrivalDate', 'ed-surgery': 'surgeryDate', 'ed-dose-start': 'doseStartDate',
                      'ed-death': 'deathDate', 'ed-ovx': 'ovxDate', 'ed-sample-date': 'sampleDate' };
    Object.entries(dateIds).forEach(([id, k]) => { if (changed(id)) ratUpdate[k] = elv(id).value; });
    if (changed('ed-arrival-age') && Number(elv('ed-arrival-age').value) > 0) ratUpdate.arrivalAge = Number(elv('ed-arrival-age').value);
    if (changed('ed-sample-tp')) ratUpdate.sampleType = elv('ed-sample-tp').value;
    if (changed('ed-sample-memo')) ratUpdate.sampleMemo = elv('ed-sample-memo').value;
    const mrNorm = a => JSON.stringify((a || []).map(m => [m.timepoint || '', m.date || '', m.infarctSize || '', (m.infarctLoc && m.infarctLoc !== '-') ? m.infarctLoc : '']));
    if (mrNorm(mrDatesArr) !== mrNorm(old.mrDates)) ratUpdate.mrDates = mrDatesArr;

    // 사인 · ARE: 손댄 부분만
    const codTouched = changed('ed-cod') || changed('ed-cod-other');
    const secTouched = codSecVal.slice().sort().join('|') !== (old.codSec || []).slice().sort().join('|');
    const areTouched = changed('ed-are-main') || (areMain === 'O' && (changed('ed-are-micro') || changed('ed-are-macro') || changed('ed-are-unk')));
    if (codTouched) ratUpdate.cod = codVal;
    if (secTouched) ratUpdate.codSec = codSecVal; // 🌟 DB에 Secondary Array 별도 저장
    if (areTouched) { ratUpdate.are = areVal; ratUpdate.areCounts = areCounts; }
    if (codTouched || areTouched) ratUpdate.codFull = `${codTouched ? codVal : (old.cod || codVal)} / ARE: ${areTouched ? areVal : (old.are || '')}`;

    // 사망: 상태를 사망으로 바꾸거나 사망일을 새로 넣으면(상태를 생존으로 둔 채여도) 케이지에 살아 있는 개체는
    // 여기서 막는다 — 케이지별 입력으로 (global.js deathBlocked). 이미 사망인 개체의 정정은 통과.
    const nowDead = (ratUpdate.status || old.status) === '사망';
    const becameDead = nowDead && old.status !== '사망';
    const deathNew = ('deathDate' in ratUpdate) ? ratUpdate.deathDate : (old.deathDate || '');
    const deathNewlySet = !!ratUpdate.deathDate && !old.deathDate;
    if ((becameDead || deathNewlySet) && old.status !== '사망') {
        if (await deathBlocked(old.ratId)) return;
        if (typeof deathBlockedRecentMove === 'function' && await deathBlockedRecentMove(old.ratId)) return;
    }
    if (becameDead && !deathNew) return alert('상태를 사망으로 바꾸려면 사망일도 넣으세요.');
    if (deathNewlySet && !nowDead && !confirm('사망일을 넣었는데 상태는 「생존」입니다. 이대로 저장할까요?')) return;

    // 날짜 검사 (global.js checkRatDates): 고친 날짜만
    const datePatch = {};
    ['arrivalDate', 'ovxDate', 'surgeryDate', 'deathDate', 'sampleDate'].forEach(k => { if (k in ratUpdate) datePatch[k] = ratUpdate[k] || null; });
    if (Object.keys(datePatch).length && typeof checkRatDates === 'function') {
        const dc = checkRatDates(old, datePatch);
        if (dc.errors.length) return alert('저장하지 않았습니다 — 날짜를 확인하세요:\n\n· ' + dc.errors.join('\n· '));
        if (dc.warns.length && !confirm('확인해주세요:\n\n· ' + dc.warns.join('\n· ') + '\n\n계속할까요?')) return;
    }
    // 사망일이 바뀌면 마지막 생존 확인일도 다시 (global.js lastAliveDateFor)
    if ('deathDate' in ratUpdate) {
        try { ratUpdate.lastAliveDate = deathNew ? await lastAliveDateFor(old.ratId, deathNew) : null; }
        catch (e) { console.warn('lastAliveDate 계산 실패', e); }
    }

    const tables = ['meas-tbody', 'daily-tbody'];
    // 목록 선택 방식으로 바뀌면서 edit-id 입력창이 사라졌다 → 인자로 받은 값을 우선 사용
    const idInp = document.getElementById('edit-id');
    const ratIdStr = ratIdArg || (idInp ? idInp.value : '');

    // 🌟 [신규] 가장 최근 데일리 점수 추적기 (대시보드 색상 동기화용)
    let latestDailyScore = null;
    let latestDailyDate = '';
    tables.forEach(tbodyId => {
        const rows = document.querySelectorAll(`#${tbodyId} tr`);
        rows.forEach(row => {
            const coll = row.dataset.coll;
            const docId = row.dataset.id;
            const isDel = row.classList.contains('row-del');
            const isNew = row.dataset.isNew === "true";
            const date = row.querySelector('.row-date').value;

            if (isDel && !isNew) {
                const ref = db.collection(coll).doc(docId);
                batch.delete(ref);
            } else if (!isDel) {
                let data = {};
                if (coll === 'measurements') {
                    const sbp = row.querySelector('.row-sbp').value;
                    const dbp = row.querySelector('.row-dbp').value;
                    const mean = row.querySelector('.row-mean').value;
                    const wt = row.querySelector('.row-wt').value;
                    const tp = row.querySelector('.row-tp').value;
                    if(!date) return; 
                    data = {
                        ratId: ratIdStr, date: date, timepoint: tp,
                        sbp: sbp ? Number(sbp) : null,
                        dbp: dbp ? Number(dbp) : null,
                        mean: mean ? Number(mean) : null,
                        weight: wt ? Number(wt) : null
                    };
                } else if (coll === 'dailyLogs') {
                    const act = Number(row.querySelector('.row-act').value);
                    const fur = Number(row.querySelector('.row-fur').value);
                    const eye = Number(row.querySelector('.row-eye').value);
                    const note = row.querySelector('.row-note').value;
                    if(!date) return;
                    const totalScore = act + fur + eye;
                    data = {
                        ratId: ratIdStr, date: date,
                        scores: { activity: act, fur: fur, eye: eye },
                        totalScore: totalScore,
                        note: note
                    };
                    // 🌟 [신규] 활성(비삭제) 데일리 로그 중 가장 최근 점수 추적
                    if (!latestDailyDate || date > latestDailyDate) {
                        latestDailyDate = date;
                        latestDailyScore = totalScore;
                    }
                }

                if (isNew) {
                    const newRef = db.collection(coll).doc();
                    batch.set(newRef, data);
                } else if ([...row.querySelectorAll('input')].some(edChanged)) {   // 안 바뀐 행은 다시 쓰지 않는다
                    const ref = db.collection(coll).doc(docId);
                    batch.update(ref, data);
                }
            }
        });
    });

    // 🌟 [신규] 추적된 최신 데일리 점수가 있으면 ratUpdate 에 lastScore 합치기
    //          → 대시보드 빨간/노란/초록불이 편집 즉시 동기화됨
    if (latestDailyScore !== null) {
        ratUpdate.lastScore = latestDailyScore;
    }
    if (Object.keys(ratUpdate).length) batch.update(ratRef, ratUpdate);

    try {
        await batch.commit();
        clearRatsCache();
        invalidateDashboardDom(); // 🌟 대시보드 색상 즉시 반영
        alert("성공적으로 저장되었습니다.");
        if (ratIdStr) searchForEdit(ratIdStr);
    } catch(e) {
        console.error(e);
        alert("저장 중 오류 발생: " + e.message);
    }
}

// 행 추가 함수
function addTableRow(tbodyId) {
    const tbody = document.getElementById(tbodyId);
    const tr = document.createElement('tr');
    tr.dataset.isNew = "true"; // 신규 행 표시
    
    if(tbodyId === 'meas-tbody') {
        tr.dataset.coll = "measurements";
        tr.innerHTML = `
            <td><input type="date" class="row-date" value="${getTodayStr()}"></td>
            <td><input type="text" class="row-tp" placeholder="W1.."></td>
            <td><input type="number" class="row-sbp" placeholder="SBP"></td>
            <td><input type="number" class="row-dbp" placeholder="DBP"></td>
            <td><input type="number" class="row-mean" placeholder="Mean"></td>
            <td><input type="number" class="row-wt" placeholder="WT"></td>
            <td><button class="del-btn" onclick="this.closest('tr').remove()">취소</button></td>`;
    } else if(tbodyId === 'daily-tbody') {
        tr.dataset.coll = "dailyLogs";
        tr.innerHTML = `
            <td><input type="date" class="row-date" value="${getTodayStr()}"></td>
            <td><input type="number" class="row-act" value="0"></td>
            <td><input type="number" class="row-fur" value="0"></td>
            <td><input type="number" class="row-eye" value="0"></td>
            <td><input type="text" class="row-note" placeholder="메모"></td>
            <td><button class="del-btn" onclick="this.closest('tr').remove()">취소</button></td>`;
    }
    tbody.insertBefore(tr, tbody.firstChild);
}

async function searchLogsDel() {
    const id = document.getElementById('log-rat-id').value.trim();
    if(!id) return alert("ID를 입력하세요");

    const resDiv = document.getElementById('log-del-result');
    resDiv.innerHTML = '<div class="loader"></div> 로그 검색 중...';

    try {
        // Daily Logs와 Dose Logs를 동시에 조회
        const [dSnap, dsSnap] = await Promise.all([
            db.collection("dailyLogs").where("ratId", "==", id).orderBy("date", "desc").get(),
            db.collection("doseLogs").where("ratId", "==", id).orderBy("date", "desc").get()
        ]);

        if(dSnap.empty && dsSnap.empty) {
            resDiv.innerHTML = "<p>해당 ID의 로그 데이터가 없습니다.</p>";
            return;
        }

        let html = `<div style="text-align:right; margin-bottom:10px;">
                        <button class="btn btn-red btn-small" onclick="deleteSelectedLogs()">선택 항목 삭제하기</button>
                    </div>`;

        // 1. Daily Logs Table
        if(!dSnap.empty) {
            html += `<h4 style="margin-top:20px; color:var(--navy);">📝 데일리 체크 로그 (${dSnap.size}개)</h4>
            <label style="font-size:0.85rem; cursor:pointer; display:block; margin-bottom:5px;">
                <input type="checkbox" onchange="toggleAllLogs(this, 'chk-daily')"> 전체 선택
            </label>
            <div style="max-height:250px; overflow-y:auto; border:1px solid var(--rule);">
                <table style="font-size:0.85rem;">
                    <thead><tr><th width="30">✔</th><th>날짜</th><th>점수</th><th>메모</th></tr></thead>
                    <tbody>`;
            dSnap.forEach(doc => {
                const d = doc.data();
                html += `<tr>
                    <td><input type="checkbox" class="chk-daily" value="${doc.id}" data-coll="dailyLogs"></td>
                    <td>${d.date}</td>
                    <td>${d.totalScore}</td>
                    <td>${d.note || '-'}</td>
                </tr>`;
            });
            html += `</tbody></table></div>`;
        }

        // 2. Dose Logs Table
        if(!dsSnap.empty) {
            html += `<h4 style="margin-top:20px; color:var(--navy);">💊 투약 기록 로그 (${dsSnap.size}개)</h4>
            <label style="font-size:0.85rem; cursor:pointer; display:block; margin-bottom:5px;">
                <input type="checkbox" onchange="toggleAllLogs(this, 'chk-dose')"> 전체 선택
            </label>
            <div style="max-height:250px; overflow-y:auto; border:1px solid var(--rule);">
                <table style="font-size:0.85rem;">
                    <thead><tr><th width="30">✔</th><th>날짜</th><th>체중</th><th>용량(ml)</th></tr></thead>
                    <tbody>`;
            dsSnap.forEach(doc => {
                const d = doc.data();
                html += `<tr>
                    <td><input type="checkbox" class="chk-dose" value="${doc.id}" data-coll="doseLogs"></td>
                    <td>${d.date}</td>
                    <td>${d.weight}g</td>
                    <td>${d.volMl ? d.volMl.toFixed(2) : '-'}ml</td>
                </tr>`;
            });
            html += `</tbody></table></div>`;
        }

        resDiv.innerHTML = html;

    } catch(e) {
        console.error(e);
        resDiv.innerHTML = `<p style="color:red">오류 발생: ${e.message}</p>`;
    }
}


async function deleteSelectedLogs() {
    const dailies = document.querySelectorAll('.chk-daily:checked');
    const doses = document.querySelectorAll('.chk-dose:checked');
    const total = dailies.length + doses.length;

    if(total === 0) return alert("삭제할 항목을 선택해주세요.");
    if(!confirm(`총 ${total}개의 로그를 정말 삭제하시겠습니까?\n(삭제 후 복구 불가)`)) return;

    const batch = db.batch();
    let count = 0;

    // Firestore Batch Limit is 500. 간단한 처리를 위해 500개 미만 가정.
    // 만약 500개가 넘으면 나눠서 처리해야 하지만, 일반적인 사용 패턴상 이정도면 충분합니다.
    
    dailies.forEach(cb => {
        const ref = db.collection("dailyLogs").doc(cb.value);
        batch.delete(ref);
        count++;
    });

    doses.forEach(cb => {
        const ref = db.collection("doseLogs").doc(cb.value);
        batch.delete(ref);
        count++;
    });

    try {
        await batch.commit();

        // 🌟 [신규] 삭제된 데일리 로그가 있으면 해당 쥐의 lastScore 재계산
        //          (searchLogsDel은 단일 쥐 범위라 log-rat-id 인풋에서 ID 가져옴)
        if (dailies.length > 0) {
            const ratIdInput = document.getElementById('log-rat-id');
            const ratId = ratIdInput ? ratIdInput.value.trim() : '';
            if (ratId) {
                const [remainSnap, ratSnap] = await Promise.all([
                    db.collection('dailyLogs').where('ratId', '==', ratId).orderBy('date', 'desc').limit(1).get(),
                    db.collection('rats').where('ratId', '==', ratId).get()
                ]);
                if (!ratSnap.empty) {
                    const ratRef = ratSnap.docs[0].ref;
                    if (remainSnap.empty) {
                        await ratRef.update({ lastScore: firebase.firestore.FieldValue.delete() });
                    } else {
                        await ratRef.update({ lastScore: remainSnap.docs[0].data().totalScore });
                    }
                }
            }
        }

        clearRatsCache();
        invalidateDashboardDom(); // 🌟 대시보드 색상 즉시 반영
        alert(`${count}개의 로그가 삭제되었습니다.`);
        searchLogsDel(); // 목록 갱신
    } catch(e) {
        console.error(e);
        alert("삭제 중 오류 발생: " + e.message);
    }
}   


// [데이터 백업 기능] 모든 데이터를 JSON 파일로 다운로드
async function backupAllData() {
    if(!confirm("전체 데이터를 백업(다운로드) 하시겠습니까?\n데이터 양에 따라 시간이 걸릴 수 있습니다.")) return;
    
    const backupBtn = document.getElementById('btn-backup');
    const originalText = backupBtn.innerText;
    backupBtn.innerText = "데이터 수집 중...";
    backupBtn.disabled = true;

    try {
        const collections = ["rats", "measurements", "dailyLogs", "doseLogs", "cohortNotes"];
        const allData = {};

        // 모든 컬렉션 데이터 가져오기
        for (const col of collections) {
            const snapshot = await db.collection(col).get();
            allData[col] = [];
            snapshot.forEach(doc => {
                allData[col].push({ _id: doc.id, ...doc.data() });
            });
        }

        // 날짜 기반 파일명 생성
        const today = new Date();
        const dateStr = today.getFullYear() + "-" + (today.getMonth()+1) + "-" + today.getDate();
        const fileName = `RAT_LAB_BACKUP_${dateStr}.json`;

        // JSON 파일 생성 및 다운로드 링크 트리거
        const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(allData, null, 2));
        const downloadAnchorNode = document.createElement('a');
        downloadAnchorNode.setAttribute("href", dataStr);
        downloadAnchorNode.setAttribute("download", fileName);
        document.body.appendChild(downloadAnchorNode);
        downloadAnchorNode.click();
        downloadAnchorNode.remove();

        alert("백업 파일이 다운로드되었습니다.\nPC에 안전하게 보관하세요.");
    } catch (e) {
        console.error(e);
        alert("백업 중 오류 발생: " + e.message);
    } finally {
        backupBtn.innerText = originalText;
        backupBtn.disabled = false;
    }
} 



function loadBPFiles(e) {
    bpAllData = [];
    const files = Array.from(e.target.files);
    const mode = document.querySelector('input[name="bp-mode"]:checked').value;
    let loaded = 0;
    files.forEach(file => { const reader = new FileReader(); reader.onload = () => { parseBPCSV(reader.result, file.name); loaded++; if (loaded === files.length) analyzeBP(mode); }; reader.readAsText(file); });
}


function parseBPCSV(text, filename) {
    const rows = text.trim().split("\n").map(r => r.split(","));
    const header = rows.shift();
    // 헤더 공백 제거 후 인덱스 찾기 (더 안전함)
    const idx = n => header.findIndex(h => h && h.trim() === n);

    rows.forEach(r => {
        if (r.length < 5) return; 
        // 값의 앞뒤 공백을 제거하고 비교 (핵심 수정)
        bpAllData.push({ 
            file: filename, 
            time: r[idx("Time")], 
            specimen: r[idx("Specimen Name")], 
            regular: (r[idx("Regular Cycle")] || "").trim().toUpperCase() === "TRUE", 
            accepted: (r[idx("Accepted")] || "").trim().toUpperCase() === "TRUE",
            sbp: Number(r[idx("Systolic")]), 
            dbp: Number(r[idx("Diastolic")]), 
            mean: Number(r[idx("Mean")]), 
            volume: Number(r[12] || r[idx("Volume")]) // Volume 인덱스 안전 처리
        });
    });
}



function analyzeBP(mode) {
    const output = document.getElementById("bp-output");
    output.innerHTML = "";
    const grouped = {};
    currentAnalyzedData = {}; // 초기화

    // 데이터 그룹화
    bpAllData.forEach(r => {
        const match = r.specimen.match(/\(([^)]+)\)/);
        const ratId = match ? match[1].trim() : r.specimen.trim();
        if (!grouped[ratId]) grouped[ratId] = {};
        if (!grouped[ratId][r.file]) grouped[ratId][r.file] = [];
        grouped[ratId][r.file].push(r);
    });

    // "선택한 값 저장하기" 버튼 추가
    const actionDiv = document.createElement("div");
    actionDiv.innerHTML = `<button onclick="openBatchModal()" style="padding:10px 20px; background:#00c853; color:white; border:none; border-radius:2px; font-weight:bold; cursor:pointer; margin-bottom:20px;">✅ 선택한 값 DB 저장하기</button>`;
    output.appendChild(actionDiv);

    Object.keys(grouped).sort().forEach(ratId => {
        const box = document.createElement("div");
        box.className = "bp-rat-box";
        box.innerHTML = `<div class="bp-rat-title">🐀 개체 ID: ${ratId}</div>`;
        const table = document.createElement("table");
        
        // [변경] 맨 앞에 '선택' 헤더 추가
        table.innerHTML = `<tr><th>선택</th><th>File</th><th>n</th><th>SBP</th><th>DBP</th><th>Mean</th><th>Volume</th><th>상태</th></tr>`;

        Object.entries(grouped[ratId]).forEach(([file, rows], idx) => {
            // 1. Regular & Accepted 체크 (대소문자 무시)
            const valid = rows.filter(r => (String(r.regular).toUpperCase() === 'TRUE') && (String(r.accepted).toUpperCase() === 'TRUE'));
            
            let sbps = valid.map(r => r.sbp);
            let maxSBP = sbps.length ? Math.max(...sbps) : 0;
            let minSBP = sbps.length ? Math.min(...sbps) : 0;

            const judged = rows.map(r => {
                let reason = "✅ Accepted";
                // [대소문자 수정 적용됨]
                const isReg = String(r.regular).toUpperCase() === 'TRUE';
                const isAcc = String(r.accepted).toUpperCase() === 'TRUE';

                if (!isReg || !isAcc) { reason = "❌ Regular/Accepted"; } 
                else if (sbps.length > 0 && r.sbp === maxSBP) { reason = "❌ SBP = MAX"; } 
                else if (sbps.length > 0 && r.sbp === minSBP) { reason = "❌ SBP = MIN"; } 
                else {
                    const diff = r.sbp - r.dbp;
                    if (mode === "control" && (diff < 20 || diff > 60)) reason = "❌ Pulse diff";
                    if (mode === "induction" && (diff < 25 || diff > 80)) reason = "❌ Pulse diff";
                }
                return { ...r, reason };
            });

            const passed = judged.filter(r => r.reason === "✅ Accepted");
            const avgFloor = key => Math.floor(passed.reduce((s, r) => s + r[key], 0) / passed.length);
            
            const nVal = passed.length;
            const sbpVal = nVal > 0 ? avgFloor("sbp") : '-';
            const dbpVal = nVal > 0 ? avgFloor("dbp") : '-';
            const meanVal = nVal > 0 ? avgFloor("mean") : '-';
            const volVal = nVal > 0 ? avgFloor("volume") : '-';

            // 데이터를 전역 변수에 저장 (나중에 저장 버튼 누를 때 사용)
            const rowId = `${ratId}__${idx}`; 
            currentAnalyzedData[rowId] = {
                ratId: ratId,
                file: file,
                sbp: sbpVal, dbp: dbpVal, mean: meanVal, volume: volVal,
                date: rows[0].time.split(' ')[0], // 날짜 추출
                originalRows: passed
            };

            // [변경] 라디오 버튼 추가 (name을 ratId로 묶어서 쥐 한 마리당 하나만 선택되게 함)
            // 데이터가 없으면(n=0) 선택 불가능하게 disabled 처리
            const radioHtml = nVal > 0 
                ? `<input type="radio" name="bp_choice_${ratId}" value="${rowId}" style="transform:scale(1.5); cursor:pointer;">` 
                : `<input type="radio" disabled>`;

            const logId = `bp_log_${ratId.replace(/[^a-z0-9]/gi, '_')}_${idx}`;
            
            table.innerHTML += `
                <tr>
                    <td style="text-align:center;">${radioHtml}</td>
                    <td style="color:#7A5C00; font-weight:500;">${file}</td>
                    <td>${nVal > 0 ? nVal : `<span style="color:red">0</span>`}</td>
                    <td>${sbpVal}</td>
                    <td>${dbpVal}</td>
                    <td>${meanVal}</td>
                    <td>${volVal}</td>
                    <td><button class="bp-toggle-btn" onclick="toggleBPLog('${logId}')">로그 확인</button></td>
                </tr>
                <tr id="${logId}" style="display:none;">
                    <td colspan="8">
                        <table class="bp-log-table">
                            <tr><th>Time</th><th>SBP</th><th>DBP</th><th>Mean</th><th>Volume</th><th>Reason</th></tr>
                            ${judged.map(r => `<tr style="${r.reason!=='✅ Accepted'?'color:var(--ink-soft)':''}"><td>${r.time}</td><td>${r.sbp}</td><td>${r.dbp}</td><td>${r.mean}</td><td>${r.volume}</td><td>${r.reason}</td></tr>`).join("")}
                        </table>
                    </td>
                </tr>`;
        });
        box.appendChild(table);
        output.appendChild(box);
    });
}


// 장비에 적힌 이름 → 실제 있는 Rat ID.
// 예전 정규식 /C\d{4}/는 C1401G2를 C1401로 잘라 없는 ID로 혈압이 저장됐다 (고아 기록, 2026-10-26 점검).
//  1) ' - '나 공백 앞 토큰이 그대로 있는 ID면 그것
//  2) 아니면 C+숫자(13.5 코호트의 C13.511 같은 점 포함) 접두가 맞는 개체가 딱 하나면 그것
//  3) 아니면 적힌 그대로 두고 ok=false (빨간 칸)
function bpResolveRatId(raw, ids) {
    const s = String(raw || '').trim();
    const tok = s.split(/\s+-\s+|\s+/)[0] || s;
    const exact = ids.find(id => id.toUpperCase() === tok.toUpperCase());
    if (exact) return { id: exact, ok: true };
    const m = s.match(/C\d+(?:\.\d+)?/i);
    if (m) {
        const p = m[0].toUpperCase();
        const hits = ids.filter(id => id.toUpperCase().startsWith(p) && !/^\d/.test(id.slice(p.length)));
        if (hits.length === 1) return { id: hits[0], ok: true };
    }
    return { id: tok, ok: false };
}
function bpMarkId(input, ok) {
    input.style.borderColor = ok ? '#00c853' : 'var(--red, #d32f2f)';
    input.style.background = ok ? '' : '#ffebee';
    input.title = ok ? '' : '없는 Rat ID입니다 — 고쳐 넣으세요';
}

async function openBatchModal() {
    // 체크된 항목 가져오기
    const inputs = document.querySelectorAll('input[type="radio"]:checked');
    if (inputs.length === 0) return alert("저장할 데이터를 하나 이상 선택해주세요.");
    let ratIds = [];
    try { ratIds = (await getRatsWithCache(true)).map(r => String(r.ratId || '')).filter(Boolean); }
    catch (e) { console.error(e); return alert('개체 목록을 불러오지 못했습니다: ' + e.message); }
    window._bpRatIds = new Set(ratIds);

    const tbody = document.getElementById("bpBatchList");
    tbody.innerHTML = "";

    // ✅ 시점 옵션: Manual + D00 + D0 + D2 + W1~W12
    let timeOptions = `<option value="Manual">Manual</option>
                    <option value="D00">D00</option>
                    <option value="D0">D0</option>
                    <option value="D2">D2</option>`;
    for (let i = 1; i <= 12; i++) {
        timeOptions += `<option value="W${i}">W${i}</option>`;
    }

    inputs.forEach((input, idx) => {
        const data = currentAnalyzedData[input.value];
        if (!data) return;

        // Rat ID: 장비 이름 "C1401G2 - 4" → 실제 있는 ID (bpResolveRatId). 못 찾으면 빨간 칸
        const resolved = bpResolveRatId(data.ratId, ratIds);
        const formattedId = resolved.id;

        const row = `
            <tr style="border-bottom:1px solid #eee;">
                <td style="padding:10px; color:var(--ink-soft); font-size:0.8rem;">${data.ratId}</td>
                
                <td style="padding:10px;">
                    <div style="font-weight:bold; color:#d32f2f;">SBP: ${data.sbp}</div>
                    <div style="font-size:12px;">DBP: ${data.dbp} / Mean: ${data.mean}</div>
                </td>
                
                <td style="padding:10px;">
                    <input type="date" id="save_date_${idx}" value="${data.date}" style="padding:5px; border:1px solid var(--rule); border-radius:2px;">
                </td>
                
                <td style="padding:10px;">
                    <input type="text" id="save_id_${idx}" value="${formattedId}"
                        style="padding:6px; width:120px; border:2px solid ${resolved.ok ? '#00c853' : 'var(--red, #d32f2f)'}; ${resolved.ok ? '' : 'background:#ffebee;'} border-radius:2px; font-weight:bold; font-size:14px;"
                        ${resolved.ok ? '' : 'title="없는 Rat ID입니다 — 고쳐 넣으세요"'}>
                </td>
                
                <td style="padding:10px; display:flex; align-items:center; gap:5px;">
                    <select id="save_time_${idx}" style="padding:6px; border:1px solid var(--ink); border-radius:2px; font-weight:bold;">
                        <option value="">--선택--</option>
                        ${timeOptions}
                    </select>
                    <input type="text" id="save_time_manual_${idx}" placeholder="직접입력" 
                        style="padding:6px; width:80px; border:1px solid var(--rule); border-radius:2px;">
                </td>
                
                <input type="hidden" id="save_data_${idx}" value='${JSON.stringify(data)}'>
            </tr>
        `;
        tbody.innerHTML += row;
    });

    // ✅ UX: 드롭다운 선택 시 직접입력 비활성화, 직접입력 타이핑 시 드롭다운 비우기
    inputs.forEach((_, idx) => {
        const sel = document.getElementById(`save_time_${idx}`);
        const manual = document.getElementById(`save_time_manual_${idx}`);
        const idInp = document.getElementById(`save_id_${idx}`);
        if (idInp) idInp.addEventListener('input', () => bpMarkId(idInp, window._bpRatIds.has(idInp.value.trim())));
        if (!sel || !manual) return;

        const setManualEnabled = (enabled) => {
            manual.disabled = !enabled;
            manual.style.opacity = enabled ? "1" : "0.45";
            manual.style.background = enabled ? "#fff" : "#f3f3f3";
            manual.style.cursor = enabled ? "text" : "not-allowed";
        };

        // 초기 상태: 드롭다운이 비어있으면 직접입력 ON
        setManualEnabled(sel.value === '');

        sel.addEventListener('change', () => {
            // 드롭다운에서 뭐든 선택하면(Manual 포함) -> 직접입력 OFF + 초기화
            if (sel.value !== '') {
                manual.value = '';
                setManualEnabled(false);
            } else {
                // --선택-- 로 돌아가면 -> 직접입력 ON
                setManualEnabled(true);
                manual.focus();
            }
        });

        manual.addEventListener('input', () => {
            // 직접입력에 뭔가 쓰기 시작하면 -> 드롭다운은 비움(--선택--)
            const hasText = manual.value.trim().length > 0;
            if (hasText && sel.value !== '') {
                sel.value = '';
                setManualEnabled(true);
            }
        });
    });

    document.getElementById("bpBatchModal").style.display = "flex";
}


function closeBatchModal() {
    document.getElementById("bpBatchModal").style.display = "none";
}

async function saveBatchToDB() {
    const tbody = document.getElementById("bpBatchList");
    const rows = tbody.querySelectorAll("tr"); 
    const batchPromises = [];
    let savedCount = 0;

    if (rows.length === 0) return alert("저장할 데이터가 없습니다.");

    // 1단계: 전부 검사하고 나서 쓴다. 예전엔 중간 행에서 막혀도 앞 행들은 이미 쓰고 있었다.
    // 없는 Rat ID는 고아 기록이 되므로 한 건이라도 있으면 아무것도 쓰지 않는다 (2026-10-26 점검)
    let known;
    try { known = new Set((await getRatsWithCache(true)).map(r => String(r.ratId || ''))); }
    catch (e) { console.error(e); return alert('개체 목록을 불러오지 못했습니다: ' + e.message); }
    const jobs = [], missing = [];
    for (const row of rows) {
        const idInput = row.querySelector('input[id^="save_id_"]');
        const dateInput = row.querySelector('input[id^="save_date_"]'); // 새 데이터일 때만 사용
        const timeSelect = row.querySelector('select[id^="save_time_"]');
        const timeManual = row.querySelector('input[id^="save_time_manual_"]');
        const hiddenData = row.querySelector('input[id^="save_data_"]');

        if (!idInput || !hiddenData) continue;

        const ratId = idInput.value.trim();
        const inputDate = dateInput.value;
        const timepoint = (timeManual.value.trim()) || timeSelect.value;

        let sourceData;
        try { sourceData = JSON.parse(hiddenData.value); } catch (e) { continue; }

        if (!ratId) { bpMarkId(idInput, false); alert(`Rat ID가 비어있는 행이 있습니다.`); return; }
        if (!timepoint) { alert(`[${ratId}]의 시점(Timepoint)을 선택해주세요.`); return; }
        if (!inputDate) { alert(`[${ratId}]의 측정 날짜를 넣어주세요.`); return; }
        if (!known.has(ratId)) { bpMarkId(idInput, false); missing.push(`${ratId}  (장비: ${sourceData.ratId || '-'})`); continue; }
        bpMarkId(idInput, true);
        jobs.push({ ratId, inputDate, timepoint, sourceData });
    }
    if (missing.length) return alert(`없는 Rat ID가 ${missing.length}건 있어 아무것도 저장하지 않았습니다 (빨간 칸):\n\n${missing.join('\n')}\n\n고친 뒤 다시 저장하세요.`);

    if (!confirm(`${jobs.length}건의 데이터를 데이터베이스에 저장하시겠습니까?\n(같은 날짜 · 같은 시점 기록이 있으면 그 기록에 혈압 값만 합쳐지고, 없으면 새로 만들어집니다.)`)) return;

    for (const { ratId, inputDate, timepoint, sourceData } of jobs) {

        // ---------------------------------------------------------
        // 기존 데이터 확인 후 병합(Merge) 로직
        // 같은 개체 · 같은 시점 · **같은 날짜**의 기록에만 합친다.
        // 예전엔 날짜를 안 봐서, 일일 체중 기록이 전부 'Manual'인 개체에 Manual로 올리면
        // 문서 ID 순 첫 기록(아무 날짜)에 붙었다 (2026-10-16 C13.5 03·11·12 → 8/24·9/29·9/28).
        // 같은 날 기록이 없으면 새로 만든다.
        // ---------------------------------------------------------
        const docRef = db.collection("measurements").where("ratId", "==", ratId).where("timepoint", "==", timepoint);

        const promise = docRef.get().then(async (snapshot) => {
            const sameDay = snapshot.docs.filter(d => d.data().date === inputDate);
            if (sameDay.length) {
                // [Case A] 같은 날 · 같은 시점 데이터가 있음 -> 혈압만 덮어씀 (체중 · 메모 유지)
                const existingDoc = sameDay[0];
                await db.collection("measurements").doc(existingDoc.id).update({
                    sbp: Number(sourceData.sbp),
                    dbp: Number(sourceData.dbp),
                    mean: Number(sourceData.mean),
                    // 기존에 있던 weight, memo 등은 그대로 유지됨
                    timestamp: firebase.firestore.FieldValue.serverTimestamp() // 수정 시간 갱신
                });
                console.log(`[Update] ${ratId} - ${timepoint} 병합 완료`);
            } else {
                // [Case B] 그날 · 그 시점 데이터가 없음 -> 입력받은 측정일로 새로 생성
                await db.collection("measurements").add({
                    ratId: ratId,
                    timepoint: timepoint,
                    date: inputDate, // 새 데이터일 때만 날짜 저장
                    sbp: Number(sourceData.sbp),
                    dbp: Number(sourceData.dbp),
                    mean: Number(sourceData.mean),
                    weight: null,
                    memo: `Batch upload from ${sourceData.file}`,
                    timestamp: firebase.firestore.FieldValue.serverTimestamp()
                });
                console.log(`[Create] ${ratId} - ${timepoint} 신규 생성 완료`);
            }
            savedCount++;
        }).catch(err => {
            console.error(`[Error] ${ratId} 저장 실패:`, err);
        });

        batchPromises.push(promise);
    }

    if (batchPromises.length === 0) return alert("처리할 데이터가 없습니다.");

    try {
        await Promise.all(batchPromises);
        alert(`총 ${savedCount}건의 처리가 완료되었습니다!`);
        closeBatchModal();
        // location.reload(); // 필요 시 새로고침
    } catch (e) {
        console.error(e);
        alert("저장 중 오류가 발생했습니다.");
    }
}


function toggleBPLog(id) { const el = document.getElementById(id); el.style.display = el.style.display === "none" ? "table-row" : "none"; }

function parseRatUploadCSV(e) {
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = function(event) {
        const text = event.target.result;
        // 맥/윈도우 줄바꿈 호환 처리
        const rows = text.trim().split(/\r?\n/);
        if (rows.length < 2) return alert("데이터가 비어있습니다.");

        const headers = rows[0].split(',').map(h => h.trim());
        const idIdx = headers.indexOf('Rat_ID');
        if (idIdx === -1) return alert("엑셀 첫 줄에 'Rat_ID' 열이 반드시 있어야 합니다.");

        csvUploadData = [];
        let previewHtml = '<table style="width:100%; border-collapse:collapse; white-space:nowrap;"><thead><tr style="background:var(--paper);">';
        headers.forEach(h => previewHtml += `<th style="border:1px solid var(--rule); padding:5px;">${h}</th>`);
        previewHtml += '</tr></thead><tbody>';

        for (let i = 1; i < rows.length; i++) {
            const cols = rows[i].split(',');
            if (cols.length < headers.length) continue; // 빈 줄 무시

            let rowData = {};
            previewHtml += '<tr>';
            headers.forEach((h, idx) => {
                const val = cols[idx] ? cols[idx].trim() : '';
                rowData[h] = val;
                previewHtml += `<td style="border:1px solid var(--rule); padding:5px;">${val}</td>`;
            });
            previewHtml += '</tr>';
            csvUploadData.push(rowData);
        }
        previewHtml += '</tbody></table>';
        
        document.getElementById('csv-preview-area').innerHTML = 
            `<p style="color:var(--navy); font-weight:bold; font-size:1rem; margin-bottom:10px;">
                ✅ 총 ${csvUploadData.length}마리의 데이터가 인식되었습니다. 표를 확인하시고 이상이 없으면 아래 저장 버튼을 누르세요.
            </p>` + previewHtml;
        
        document.getElementById('btn-save-csv').style.display = 'block';
    };
    // UTF-8로 읽어서 한글 깨짐 방지
    reader.readAsText(file, "UTF-8"); 
}

async function saveCsvToDB() {
    if (!csvUploadData.length) return;
    if (!confirm(`총 ${csvUploadData.length}마리의 데이터를 데이터베이스에 업데이트하시겠습니까?\n(기존 데이터에 덮어씌워지며 빈 칸은 안전하게 무시됩니다.)`)) return;

    const btn = document.getElementById('btn-save-csv');
    btn.innerText = "데이터 저장 중... 화면을 끄지 마세요!";
    btn.disabled = true;

    let successCount = 0;
    let failCount = 0;
    const csvSkipped = [];   // 무시한 칸 (사망일 등)

    try {
        // 직렬화 처리 (안정성을 위해 한 마리씩 순차 업데이트)
        for (const row of csvUploadData) {
            const ratId = row['Rat_ID'];
            if (!ratId) continue;

            const rSnap = await db.collection("rats").where("ratId", "==", ratId).get();
            if (rSnap.empty) {
                console.warn(`[${ratId}] 해당 쥐를 DB에서 찾을 수 없습니다.`);
                failCount++;
                continue;
            }
            
            const docRef = rSnap.docs[0].ref;
            const existingData = rSnap.docs[0].data();
            let updates = {};

            // 1. 단일 데이터 매핑
            // 사망일은 이미 사망인 개체의 정정만 받는다 — 살아 있는 개체의 사망은 케이지별 입력에서만 (재실·마지막 잔량)
            if (row['Death_Date']) {
                const dd = String(row['Death_Date']).trim();
                if (existingData.status !== '사망') csvSkipped.push(`${ratId}: 생존 개체라 사망일(${dd}) 무시 — 케이지별 입력에서`);
                else if (!/^\d{4}-\d{2}-\d{2}$/.test(dd)) csvSkipped.push(`${ratId}: 사망일 형식이 YYYY-MM-DD가 아님 (${dd})`);
                else if (dd !== String(existingData.deathDate || '')) {
                    updates.deathDate = dd;
                    try { updates.lastAliveDate = await lastAliveDateFor(ratId, dd); } catch (e) { console.warn('lastAliveDate 계산 실패', ratId, e); }
                }
            }
            if (row['OVX_Date']) updates.ovxDate = row['OVX_Date'];
            if (row['Sample_Type']) updates.sampleType = row['Sample_Type'];
            if (row['Sample_Date']) updates.sampleDate = row['Sample_Date'];
            if (row['Sample_Memo']) updates.sampleMemo = row['Sample_Memo'];

            // 2. 사망 원인(COD) 및 ARE 논리 매핑
            const cod = row['COD'];
            const areMain = row['ARE_Main'];
            const areSub = row['ARE_Sub'];
            
            let finalCod = cod || existingData.cod;
            let finalAreStr = existingData.are; 

            if (areMain === 'O') finalAreStr = `O (${areSub || '미확인'})`;
            else if (areMain === 'X') finalAreStr = 'X';

            if (cod || areMain) {
                if (finalCod) updates.cod = finalCod;
                if (finalAreStr) updates.are = finalAreStr;
                // 호환성을 위한 codFull 통합 저장
                if (finalCod && finalAreStr) updates.codFull = `${finalCod} / ARE: ${finalAreStr}`;
                else if (finalCod) updates.codFull = finalCod;
            }

            // 3. MR 촬영 시점 매핑 (기존 배열과 병합)
            let mrArr = existingData.mrDates || [];
            let hasNewMr = false;

            Object.keys(row).forEach(key => {
                if (key.startsWith('MR_') && row[key]) {
                    hasNewMr = true;
                    const timepoint = key.replace('MR_', '');
                    const newDate = row[key];
                    
                    // 기존 배열에 해당 시점이 이미 있다면 날짜만 덮어쓰고, 없다면 새로 밀어넣음
                    const existingIdx = mrArr.findIndex(m => m.timepoint === timepoint);
                    if (existingIdx > -1) {
                        mrArr[existingIdx].date = newDate;
                    } else {
                        mrArr.push({ timepoint: timepoint, date: newDate });
                    }
                }
            });

            if (hasNewMr) {
                // 시간 순서대로 예쁘게 정렬 후 업데이트
                mrArr.sort((a,b) => new Date(a.date) - new Date(b.date));
                updates.mrDates = mrArr;
            }

            // 업데이트 할 내용이 하나라도 있다면 DB 전송
            if (Object.keys(updates).length > 0) {
                await docRef.update(updates);
                successCount++;
            }
        }

        // 완료 후 캐시 비우고 알림
        clearRatsCache();
        alert(`✨ 대량 업데이트가 완료되었습니다!\n\n- 성공: ${successCount}건\n- 실패(없는 ID 등): ${failCount}건` +
            (csvSkipped.length ? `\n- 무시한 칸 ${csvSkipped.length}건:\n${csvSkipped.slice(0, 15).join('\n')}${csvSkipped.length > 15 ? `\n… 외 ${csvSkipped.length - 15}건` : ''}` : ''));
        
        // UI 초기화
        document.getElementById('csv-preview-area').innerHTML = '';
        btn.style.display = 'none';
        document.getElementById('csv-upload-input').value = '';

    } catch (e) {
        console.error(e);
        alert("저장 중 시스템 오류가 발생했습니다: " + e.message);
    } finally {
        btn.innerText = "🚀 검토 완료: 데이터베이스에 덮어쓰기";
        btn.disabled = false;
    }
}


function openCodFlow(docId, inputId = null) {
    // Reset state
    codTargetDocId = docId;
    codTargetInputId = inputId;
    codTempData = { type: '', secondary: '', causes: [] };
    
    // Clear checks
    document.querySelectorAll('input[name="cod-check"]').forEach(cb => cb.checked = false);

    document.getElementById('cod-modal').style.display = 'flex';
    showCodStep(1);
}

function closeCod() {
    document.getElementById('cod-modal').style.display = 'none';
}

function showCodStep(step) {
    document.querySelectorAll('.cod-step-container').forEach(el => el.classList.remove('active'));
    // step can be '1', '2-neuro', '2-non-neuro', '3'
    document.getElementById(`cod-step-${step}`).classList.add('active');
}

function selectCodType(type) {
    codTempData.type = type;
    if(type === 'Neurological') {
        showCodStep('2-neuro');
    } else {
        showCodStep('2-non-neuro');
    }
}

// Neuro Path
function selectCodAn(anStatus) {
    codTempData.secondary = anStatus;
    showCodStep(3);
}

// Non-Neuro Path
function selectCodNonNeuroCause(cause) {
    // For Non-Neuro, secondary is the cause (Unknown or Surgical Failure or Sacrifice)
    codTempData.secondary = cause;
    // No Step 3. Save immediately.
    codTempData.causes = []; // Empty causes means no 3rd level
    saveCodFinal();
}

function codBack(toStep) {
    // toStep: 1, 'neuro-2', etc.
    if(toStep === 1) showCodStep(1);
    else if(toStep === 'neuro-2') showCodStep('2-neuro');
}

async function saveCodFinal() {
    // If Neuro path, collect checkboxes
    if(codTempData.type === 'Neurological') {
        const checkedBoxes = document.querySelectorAll('input[name="cod-check"]:checked');
        if(checkedBoxes.length === 0) return alert("하나 이상의 세부 원인을 선택해주세요.");
        codTempData.causes = Array.from(checkedBoxes).map(cb => cb.value);
    }

    // Construct Final String
    let finalStr = `${codTempData.type}`;
    
    // Format: Type (Secondary) - Causes...
    if(codTempData.secondary) {
        finalStr += ` (${codTempData.secondary})`;
    }
    
    if(codTempData.causes.length > 0) {
        finalStr += ' - ' + codTempData.causes.join(', ');
    }

    // Save Logic
    if(codTargetInputId) {
        document.getElementById(codTargetInputId).value = finalStr;
        closeCod();
    } else if(codTargetDocId) {
        try {
            // 케이지에 살아 있는 개체의 사망은 여기서 저장하지 않는다 — 케이지별 입력으로 (global.js deathBlocked)
            const cur = await db.collection("rats").doc(codTargetDocId).get();
            if (cur.exists && cur.data().status !== '사망' && await deathBlocked(cur.data().ratId)) { closeCod(); return; }
            if (cur.exists && cur.data().status !== '사망' && typeof deathBlockedRecentMove === 'function' && await deathBlockedRecentMove(cur.data().ratId)) { closeCod(); return; }
            // 사망일 없는 '사망'은 POD·생존 분석에서 빠지고 마지막 생존 확인일도 못 남긴다
            if (!cur.exists || !cur.data().deathDate) {
                alert('사망일이 없어 저장하지 않았습니다.\n\n살아 있던 개체면 「케이지별 입력」에서 사망을 먼저 저장하고, 이미 사망 처리된 개체면 「데이터 수정」에서 사망일을 넣은 뒤 다시 하세요.');
                closeCod(); return;
            }
            await db.collection("rats").doc(codTargetDocId).update({
                codFull: finalStr,
                status: '사망',

            });
            // 사망 처리 시 케이지 재실도 닫는다
            const rdoc = await db.collection("rats").doc(codTargetDocId).get();
            if (rdoc.exists && rdoc.data().ratId) await closeOpenHousing(rdoc.data().ratId, '사망');
            alert(`저장됨: ${finalStr}`);
            closeCod();
            loadDetailData(); 
        } catch(e) {
            console.error(e);
            alert("저장 실패");
        }
    }
}

// ============================================================
//  AI 논문 작성용 풀-컨텍스트 데이터 추출 (Full Coverage Edition)
//  ✨ 추가됨: generalMemo, areList(혈관 위치), refAge, group, 코호트 그룹별 메모,
//             mrConfig/mrChecks(코호트 MR 스케줄), 사진 메타데이터
// ============================================================
async function exportForAI() {
    const btn = document.getElementById('btn-extract-ai');
    const statusText = document.getElementById('ai-extract-status');
    
    if(!confirm("모든 데이터를 분석하여 AI가 읽기 좋은 텍스트 파일로 추출하시겠습니까?\n(주령/POD/메모 등 홈페이지에 기록된 모든 데이터가 풀 컨텍스트로 추출됩니다.)")) return;

    btn.disabled = true;
    btn.style.background = '#ccc';
    statusText.innerHTML = '<div class="loader"></div> 데이터를 구조화하는 중...';

    try {
        const [rSnap, mSnap, cSnap, dailySnap, doseSnap] = await Promise.all([
            db.collection("rats").get(),
            db.collection("measurements").get(),
            db.collection("cohortNotes").get(),
            db.collection("dailyLogs").get(),
            db.collection("doseLogs").get()
        ]);

        // 🌟 코호트 노트 전체를 그대로 보관 (memo, memo_G1~Gn, mrConfig, mrChecks 모두)
        const cohortNotes = {};
        cSnap.forEach(doc => { cohortNotes[doc.id] = doc.data() || {}; });

        const measData = {};
        mSnap.forEach(doc => { const d = doc.data(); if (!measData[d.ratId]) measData[d.ratId] = []; measData[d.ratId].push(d); });
        
        const dailyData = {};
        dailySnap.forEach(doc => { const d = doc.data(); if (!dailyData[d.ratId]) dailyData[d.ratId] = []; dailyData[d.ratId].push(d); });

        const doseData = {};
        doseSnap.forEach(doc => { const d = doc.data(); if (!doseData[d.ratId]) doseData[d.ratId] = []; doseData[d.ratId].push(d); });

        let aiText = `[SYSTEM PROMPT & STRICT CONTEXT]\n`;
        aiText += `당신은 세계 최고 수준의 신경외과 및 기초의학(Animal Model) 연구원입니다. 아래 제공되는 데이터는 뇌동맥류(Cerebral Aneurysm, ARE) 동물 모델(Rat)의 Raw Data입니다.\n\n`;
        aiText += `[🚨 매우 중요한 분석 지침 - 반드시 준수할 것]\n`;
        aiText += `1. **주령(Age in weeks, w)의 절대적 중요성**: 쥐의 주령은 뇌동맥류 발생 및 파열(사망)에 결정적인 생리학적 요인입니다. 단순히 W1, W2 같은 시점만 보지 말고, 각 측정 데이터에 함께 각인된 '주령(예: 10.2w)'을 집중적으로 추적하십시오.\n`;
        aiText += `2. **시간축의 이중 이해 (Age & POD)**: 모든 개별 데이터에는 '(주령, POD/Ref.D)' 형태의 시간표시가 붙어있습니다. POD를 통해 질병 유도 후의 시간을 파악하고, Age를 통해 노화 상태를 교차 분석하십시오.\n`;
        aiText += `3. **대조군(Sham/Naïve) 해석 주의**: 'Reference Date'가 기재된 개체는 수술을 받지 않은 대조군입니다. 이들의 surgeryDate는 그래프 정렬용 가상 날짜이며, 실제 수술은 수행되지 않았습니다.\n`;
        aiText += `4. **데이터 환각(Hallucination) 절대 금지**: 데이터가 없으면 주변 개체값으로 유추하여 채우지 말고 '분석 불가'로 명시하십시오.\n`;
        aiText += `5. **복합 사인 인지 (Primary & Secondary COD)**: 'Cause of Death' 항목이 Primary와 Secondary로 나뉘어 제공됩니다. Secondary(부원인/동반질환)에 기재된 질환(예: SAH, Infarction 등)도 해당 개체에서 확실히 발생한 것으로 간주하여 발생률 통계 및 교차 분석에 반드시 포함시키십시오.\n`;
        aiText += `6. **메모 절대 무시 금지**: General Memo, Daily Memo, Sample Memo, Photo Memo 등에는 수치로 환원되지 않는 핵심 임상 관찰(이상 행동, 출혈, 체중 급감 원인 등)이 적혀있습니다. 이 자유 서술 메모를 수치 데이터와 반드시 교차 참조하여 분석하십시오.\n`;
        aiText += `7. **ARE 위치 정보 활용**: ARE List에 기재된 동맥(BA, A-com, ICA, MCA 등) 및 좌우(L/R) 정보는 동맥류 호발 부위 통계에 핵심입니다.\n\n`;
        aiText += `=================================================\n\n`;
        
        aiText += `[1. COHORT EXPERIMENTAL CONDITIONS (코호트별 실험 조건)]\n`;
        
        const ratsByCohort = {};
        rSnap.forEach(doc => { const r = doc.data(); if (!ratsByCohort[r.cohort]) ratsByCohort[r.cohort] = []; ratsByCohort[r.cohort].push(r); });
        const sortedCohorts = Object.keys(ratsByCohort).sort((a,b) => Number(a) - Number(b));

        sortedCohorts.forEach(c => {
            const note = cohortNotes[c] || {};
            aiText += `\n- Cohort ${c}:\n`;
            aiText += `    * 전체 메모: ${note.memo || '메모 없음'}\n`;

            // 🌟 [신규] 그룹별(G1, G2, ...) 메모 추출
            const grpMemoKeys = Object.keys(note).filter(k => k.startsWith('memo_G')).sort();
            if (grpMemoKeys.length > 0) {
                grpMemoKeys.forEach(k => {
                    const grp = k.replace('memo_', ''); // "G1"
                    if (note[k]) aiText += `    * 그룹 ${grp} 메모: ${note[k]}\n`;
                });
            }

            // 🌟 [신규] MR 촬영 스케줄(예정) + 실제 촬영 체크 여부
            if (note.mrConfig && note.mrConfig.length > 0) {
                aiText += `    * MR 촬영 예정 시점: [${note.mrConfig.join(', ')}]\n`;
            }
            if (note.mrChecks) {
                const checkedTps = Object.keys(note.mrChecks).filter(tp => note.mrChecks[tp]);
                if (checkedTps.length > 0) {
                    aiText += `    * MR 촬영 완료(Cohort 단위 체크): [${checkedTps.join(', ')}]\n`;
                }
            }
        });
        aiText += `\n=================================================\n\n`;

        aiText += `[2. RAT TIMELINES & ALL HIGH-DENSITY LOGS]\n`;

        sortedCohorts.forEach(c => {
            aiText += `\n### COHORT ${c} ###\n`;
            const rats = ratsByCohort[c].sort((a, b) => a.ratId.localeCompare(b.ratId));

            rats.forEach(r => {
                aiText += `\n▶ Rat ID: ${r.ratId}`;
                if (r.group) aiText += ` (Group: ${r.group})`; // 🌟 [신규] 명시적 group 출력
                aiText += `\n`;
                
                const arrAge = r.arrivalAge ? Number(r.arrivalAge) : 6;
                const arrDate = r.arrivalDate;
                
                const getTemporalStr = (targetDateStr) => {
                    if(!targetDateStr) return '';
                    let res = [];
                    const target = new Date(targetDateStr);
                    
                    if(arrDate) {
                        const baseArr = new Date(arrDate);
                        if(!isNaN(target) && !isNaN(baseArr)) {
                            const age = arrAge + ((target - baseArr) / (1000*60*60*24*7));
                            res.push(`${age.toFixed(1)}w`);
                        }
                    }
                    
                    if(r.surgeryDate) {
                        const baseSurg = new Date(r.surgeryDate);
                        if(!isNaN(target) && !isNaN(baseSurg)) {
                            const pod = Math.floor((target - baseSurg) / (1000*60*60*24));
                            res.push(r.isNonInduction ? `Ref.D ${pod}` : `POD ${pod}`);
                        }
                    }
                    
                    if(res.length > 0) return ` (${res.join(', ')})`;
                    return '';
                };

                const cod = r.cod || (r.codFull ? extractLegacyCod(r.codFull) : '-');
                const codSecStr = (r.codSec && r.codSec.length > 0) ? r.codSec.join(', ') : 'None';
                
                const deathTempStr = r.deathDate ? getTemporalStr(r.deathDate) : '';
                aiText += `  - Status: ${r.status} ${r.deathDate ? `(Death Date: ${r.deathDate}${deathTempStr})` : ''}\n`;
                aiText += `  - Cause of Death: Primary [${cod}] / Secondary [${codSecStr}]\n`;
                
                // 🌟 [개선] ARE 요약 (counts) + 위치 상세 리스트 (areList) 둘 다 출력
                let areStr = r.are || '-';
                if (r.areCounts) {
                    areStr += ` (Micro: ${r.areCounts.micro || 0}, Macro: ${r.areCounts.macro || 0}, Unknown: ${r.areCounts.unk || 0})`;
                }
                aiText += `  - Aneurysm (ARE) Summary: ${areStr}\n`;

                if (r.areList && r.areList.length > 0) {
                    const areLocStr = r.areList.map(a => {
                        const loc = (a.side === 'BA' || a.side === 'A-com') ? a.side : `${a.side || '-'} ${a.art && a.art !== '-' ? a.art : ''}`.trim();
                        return `${a.type || '?'}(${loc})`;
                    }).join(', ');
                    aiText += `  - Aneurysm (ARE) Locations: [${areLocStr}]\n`;
                }

                aiText += `  - Timeline Events:\n`;
                aiText += `    * Arrival: ${r.arrivalDate || '-'} (Age: ${arrAge.toFixed(1)}w)\n`;
                if (r.ovxDate) aiText += `    * OVX (Ovariectomy): ${r.ovxDate}${getTemporalStr(r.ovxDate)}\n`;
                
                if (r.isNonInduction) {
                    // 🌟 [개선] sham 개체의 refAge 명시
                    const refAgeStr = r.refAge ? ` [Ref.Age: ${r.refAge}w]` : '';
                    aiText += `    * Reference Date (Sham/Naïve, NO Ligation): ${r.surgeryDate || '-'}${getTemporalStr(r.surgeryDate)}${refAgeStr}\n`;
                } else {
                    aiText += `    * Ligation Surgery (Day 0): ${r.surgeryDate || '-'}${getTemporalStr(r.surgeryDate)}\n`;
                }
                
                if (r.doseStartDate) {
                    aiText += `    * Dose Started: ${r.doseStartDate}${getTemporalStr(r.doseStartDate)}\n`;
                }

                if (r.mrDates && r.mrDates.length > 0) {
                    const mrStr = r.mrDates.sort((a,b) => new Date(a.date) - new Date(b.date))
                                    .map(m => {
                                        let infInfo = '';
                                        if(m.infarctSize && m.infarctSize !== 'None') {
                                            infInfo = ` [Infarct: ${m.infarctSize}(${m.infarctLoc||'-'})]`;
                                        }
                                        return `${m.timepoint} on ${m.date}${getTemporalStr(m.date)}${infInfo}`;
                                    }).join(' | ');
                    aiText += `    * MR Scans: ${mrStr}\n`;
                } else { aiText += `    * MR Scans: None\n`; }

                if (r.sampleType && r.sampleType !== 'Fail') {
                    aiText += `    * Sample Acquired: ${r.sampleType} on ${r.sampleDate || '-'}${getTemporalStr(r.sampleDate)} (Memo: ${r.sampleMemo || 'None'})\n`;
                } else if (r.sampleType === 'Fail') { aiText += `    * Sample Acquired: Failed\n`; }
                // 혈액검사는 샘플 종류와 별개 (Cast · Histology와 같이 있을 수 있다)
                if ((r.bloodTests || []).length && typeof bloodTestsText === 'function')
                    aiText += `    * Blood Tests: ${bloodTestsText(r.bloodTests)}\n`;

                // 🌟 [신규] General Memo (상세페이지의 노란 자유서술 메모) 출력
                if (r.generalMemo && r.generalMemo.trim()) {
                    // 줄바꿈을 ' / '로 치환하여 한 줄로 압축 (AI 파싱 효율 향상)
                    const compactMemo = r.generalMemo.replace(/\r?\n+/g, ' / ').trim();
                    aiText += `  - 🟡 General Memo (실험 중 특이사항 자유서술): ${compactMemo}\n`;
                }

                const ratMeas = measData[r.ratId] || [];
                if (ratMeas.length > 0) {
                    ratMeas.sort((a, b) => new Date(a.date) - new Date(b.date));
                    let measStrArr = ratMeas.map(m => {
                        const tp = m.timepoint || m.date;
                        let str = `[${tp}${getTemporalStr(m.date)}]`;
                        if (m.sbp) str += ` SBP:${m.sbp}`;
                        if (m.dbp) str += ` DBP:${m.dbp}`;
                        if (m.mean) str += ` Mean:${m.mean}`;
                        if (m.weight) str += ` WT:${m.weight}g`;
                        return str;
                    });
                    aiText += `  - Measurements (BP/WT): ${measStrArr.join(' | ')}\n`;
                } else { aiText += `  - Measurements (BP/WT): No data\n`; }

                const ratDaily = dailyData[r.ratId] || [];
                if (ratDaily.length > 0) {
                    ratDaily.sort((a, b) => new Date(a.date) - new Date(b.date));
                    let dailyStrArr = ratDaily.map(d => {
                        const act = d.scores?.activity !== undefined ? d.scores.activity : (d.scores?.act || 0);
                        const fur = d.scores?.fur || 0;
                        const eye = d.scores?.eye || 0;
                        return `[${d.date}${getTemporalStr(d.date)}] Score:${d.totalScore}(A${act}/F${fur}/E${eye}) Memo:${d.note || '-'}`;
                    });
                    aiText += `  - Daily Checks: ${dailyStrArr.join(' | ')}\n`;
                }

                const ratDose = doseData[r.ratId] || [];
                if (ratDose.length > 0) {
                    ratDose.sort((a, b) => new Date(a.date) - new Date(b.date));
                    let doseStrArr = ratDose.map(d => {
                        return `[${d.date}${getTemporalStr(d.date)}] WT:${d.weight}g Dose:${Number(d.doseMg).toFixed(2)}mg Vol:${Number(d.volMl).toFixed(2)}ml`;
                    });
                    aiText += `  - Dosing History: ${doseStrArr.join(' | ')}\n`;
                }

                // 🌟 [개선] 사진 메모를 시점/날짜와 함께 출력 (메타데이터 포함)
                if (r.photos && r.photos.length > 0) {
                    const photoStrs = r.photos.map(p => {
                        const dateInfo = p.photoDate || '';
                        const tempStr = p.photoDate ? getTemporalStr(p.photoDate) : '';
                        const tpInfo = p.timepoint || 'Unspecified';
                        return `[${tpInfo}${dateInfo ? ' / ' + dateInfo : ''}${tempStr}] ${p.memo || 'No memo'}`;
                    });
                    aiText += `  - Researcher Memos (from Photos): ${photoStrs.join(' | ')}\n`;
                }
            });
        });

        const today = new Date();
        const dateStr = today.getFullYear() + String(today.getMonth()+1).padStart(2,'0') + String(today.getDate()).padStart(2,'0');
        const fileName = `AI_Research_Data_Cerebral_Aneurysm_${dateStr}.txt`;

        const blob = new Blob([aiText], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);

        statusText.innerHTML = `<span style="color:green;">✅ 데이터가 성공적으로 추출되어 다운로드되었습니다! (파일명: ${fileName})</span><br><span style="font-size:0.9rem; font-weight:normal; color:var(--ink-soft);">이 텍스트 파일을 AI 챗봇에 업로드하고 지시를 내려보세요.</span>`;

    } catch (e) {
        console.error(e);
        statusText.innerHTML = `<span style="color:red;">❌ 오류 발생: ${e.message}</span>`;
    } finally {
        btn.disabled = false;
        btn.style.background = '#8e24aa';
    }
}


function toggleAllLogs(source, targetClass) {
    const checkboxes = document.querySelectorAll('.' + targetClass);
    checkboxes.forEach(cb => cb.checked = source.checked);
}


function uploadDailyLogs() {
    alert("CSV 업로드 기능은 현재 준비중입니다.");
}

// 관리자 페이지 - MR 입력 줄 추가 함수
function addEdMrRow() {
    const list = document.getElementById('ed-mr-list');
    const mrOpts = ['-','D00','D0','D2','W1','W2','W3','W4','W5','W6','W7','W8','W9','W10','W11','W12','Death'];
    
    const div = document.createElement('div');
    div.className = 'ed-mr-row';
    div.style.display = 'flex';
    div.style.gap = '5px';
    div.style.marginBottom = '5px';
    
    div.innerHTML = `
        <select class="ed-mr-tp" style="width:90px; padding:5px;">
            ${mrOpts.map(opt => `<option value="${opt}">${opt}</option>`).join('')}
        </select>
        <input type="date" class="ed-mr-dt" style="padding:5px;">
        <select class="ed-mr-sz" style="width:80px; padding:5px;">
            <option value="" selected>-</option>
            <option value="None">None</option>
            <option value="Small">Small</option>
            <option value="Large">Large</option>
        </select>
        <select class="ed-mr-loc" style="width:60px; padding:5px;">
            <option value="-" selected>-</option>
            <option value="R">R</option>
            <option value="L">L</option>
            <option value="Both">Both</option>
        </select>
        <button class="btn-red btn-small" onclick="this.parentElement.remove()">X</button>
    `;
    list.appendChild(div);
}

// 1. 전역에 모달 행 추가 함수 정의 (A-com 추가 및 자동 보정)
const chEscAdm = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
window.addModalAreRow = function(data = {}) {
    const container = document.getElementById('modal-are-rows');
    const row = document.createElement('div');
    row.className = 'modal-are-row';
    row.style.display = 'flex'; 
    row.style.gap = '5px'; 
    row.style.marginBottom = '5px';
    row.style.alignItems = 'center';
    row.style.flexWrap = 'wrap';

    // 기존에 A-com을 우측 동맥(art)에서 선택했던 데이터가 있다면 자동으로 좌측(side)으로 보정
    if (data.art === 'A-com') {
        data.side = 'A-com';
        data.art = '-';
    }

    // BA 또는 A-com일 경우 두 번째 드롭다운(동맥) 비활성화
    const isNoSide = (data.side === 'BA' || data.side === 'A-com');

    // 그림에서 찍은 좌표·부위 이름 (are_map.js)
    if (typeof data.x === 'number' && typeof data.y === 'number') { row.dataset.x = data.x; row.dataset.y = data.y; }
    if (data.site) row.dataset.site = data.site;

    row.innerHTML = `
        <span class="are-no mono" style="min-width:14px; font-weight:bold; font-size:0.8rem;"></span>
        <select class="are-tp" style="padding:4px; flex:1 1 0; min-width:0; width:auto;">
            <option value="micro" ${data.type==='micro'?'selected':''}>Micro</option>
            <option value="macro" ${data.type==='macro'?'selected':''}>Macro</option>
            <option value="미확인" ${data.type==='미확인'?'selected':''}>미확인</option>
        </select>
        <select class="are-side" style="padding:4px; flex:1 1 0; min-width:0; width:auto;" onchange="this.nextElementSibling.disabled = (this.value === 'BA' || this.value === 'A-com'); if(this.value==='BA' || this.value === 'A-com') this.nextElementSibling.value='-';">
            <option value="R" ${data.side==='R'?'selected':''}>R</option>
            <option value="L" ${data.side==='L'?'selected':''}>L</option>
            <option value="BA" ${data.side==='BA'?'selected':''}>BA</option>
            <option value="A-com" ${data.side==='A-com'?'selected':''}>A-com</option>
            <option value="-" ${data.side==='-'?'selected':''}>좌우?</option>
        </select>
        <select class="are-art" style="padding:4px; flex:1 1 0; min-width:0; width:auto;" ${isNoSide ? 'disabled' : ''}>
            <option value="-">-</option>
            <option value="ACA" ${data.art==='ACA'?'selected':''}>ACA</option>
            <option value="ICA" ${data.art==='ICA'?'selected':''}>ICA</option>
            <option value="MCA" ${data.art==='MCA'?'selected':''}>MCA</option>
            <option value="PCA" ${data.art==='PCA'?'selected':''}>PCA</option>
            <option value="P-com" ${data.art==='P-com'?'selected':''}>P-com</option>
        </select>
        <span class="are-site" style="order:9; flex-basis:100%; padding-left:19px; font-size:0.72rem; color:var(--ink-soft);">${chEscAdm(data.site || '')}</span>
        <button class="btn-red btn-small" onclick="this.parentElement.remove()" style="padding:2px 6px;">X</button>
    `;
    container.appendChild(row);
};

// 2. 모달 열기 함수 (부원인 및 기타 입력창 JS 동적 생성)
window.openSimpleCod = async function(docId, currentCod, currentAre, currentDeathDate = '') {
    activeCodRatId = docId;
    
    let codSelect = document.getElementById('modal-cod');
    
    // --- [동적 UI 생성] HTML 수정 없이 기타창과 부원인 다중선택창 자동 생성 ---
    if (codSelect && !Array.from(codSelect.options).some(opt => opt.value === 'Other')) {
        const otherOpt = document.createElement('option');
        otherOpt.value = 'Other';
        otherOpt.innerText = '기타 (직접 입력)';
        codSelect.appendChild(otherOpt);
    }

    let extraWrap = document.getElementById('modal-cod-extra-wrap');
    if (codSelect && !extraWrap) {
        extraWrap = document.createElement('div');
        extraWrap.id = 'modal-cod-extra-wrap';
        extraWrap.innerHTML = `
            <div id="modal-cod-other-wrap" style="display:none; margin-top:5px;">
                <input type="text" id="modal-cod-other" placeholder="사망 원인을 직접 입력하세요" style="width:100%; padding:8px; border-radius:2px; border:1px solid var(--rule); box-sizing:border-box;">
            </div>
            <div style="margin-top:15px; padding-top:10px; border-top:1px dashed var(--rule);">
                <label style="display:block; font-size:0.85rem; font-weight:bold; margin-bottom:5px; color:var(--navy);">부원인 / 동반질환 (Secondary COD) <span style="font-weight:normal; color:var(--ink-soft);">- 다중 선택</span></label>
                <div style="display:flex; flex-wrap:wrap; gap:8px; background:var(--paper); padding:10px; border-radius:2px; border:1px solid var(--rule);">
                    <label style="cursor:pointer; font-size:0.85rem; display:flex; align-items:center; gap:4px;"><input type="checkbox" class="modal-cod-sec-chk" value="SAH"> SAH</label>
                    <label style="cursor:pointer; font-size:0.85rem; display:flex; align-items:center; gap:4px;"><input type="checkbox" class="modal-cod-sec-chk" value="Infarction"> Infarction</label>
                    <label style="cursor:pointer; font-size:0.85rem; display:flex; align-items:center; gap:4px;"><input type="checkbox" class="modal-cod-sec-chk" value="Vasospasm"> Vasospasm</label>
                    <label style="cursor:pointer; font-size:0.85rem; display:flex; align-items:center; gap:4px;"><input type="checkbox" class="modal-cod-sec-chk" value="Bleeding"> Bleeding</label>
                    <label style="cursor:pointer; font-size:0.85rem; display:flex; align-items:center; gap:4px;"><input type="checkbox" class="modal-cod-sec-chk" value="Seizure"> Seizure</label>
                </div>
            </div>
        `;
        codSelect.parentElement.appendChild(extraWrap);

        codSelect.addEventListener('change', function() {
            document.getElementById('modal-cod-other-wrap').style.display = this.value === 'Other' ? 'block' : 'none';
        });
    }
    // --------------------------------------------------------------------------
    
    const otherInput = document.getElementById('modal-cod-other');
    const otherWrap = document.getElementById('modal-cod-other-wrap');
    const standardCods = ['SAH', 'Infarction', 'Vasospasm', 'Sacrifice', 'Symptomatic Sacrifice', 'Abdominal Aorta Rupture', 'Thoracic Aorta Rupture', 'Surgical Failure', 'Protocol Deviation', 'Unknown', '-', ''];

    // 주원인(Primary) 데이터 세팅
    if (currentCod && currentCod !== '미기록') {
        if (standardCods.includes(currentCod)) {
            if(codSelect) codSelect.value = currentCod;
            if(otherWrap) otherWrap.style.display = 'none';
            if(otherInput) otherInput.value = '';
        } else {
            if(codSelect) codSelect.value = 'Other';
            if(otherWrap) otherWrap.style.display = 'block';
            if(otherInput) otherInput.value = currentCod;
        }
    } else {
        if(codSelect) codSelect.value = '';
        if(otherWrap) otherWrap.style.display = 'none';
        if(otherInput) otherInput.value = '';
    }

    let main = '', cMicro = 0, cMacro = 0, cUnk = 0;
    if(currentAre && currentAre !== '미기록') {
        main = currentAre.split(' ')[0];
        if (currentAre.includes('micro:')) {
            const matchMicro = currentAre.match(/micro:(\d+)/);
            const matchMacro = currentAre.match(/macro:(\d+)/);
            const matchUnk = currentAre.match(/미확인:(\d+)/);
            if(matchMicro) cMicro = Number(matchMicro[1]);
            if(matchMacro) cMacro = Number(matchMacro[1]);
            if(matchUnk) cUnk = Number(matchUnk[1]);
        } else {
            const s = currentAre.split(' ')[1];
            let sub = s ? s.replace(/[()]/g, '') : '';
            if(sub === 'micro') cMicro = 1;
            else if(sub === 'macro') cMacro = 1;
            else if(sub === '미확인') cUnk = 1;
        }
    }
    
    const mainSel = document.getElementById('modal-are-main');
    mainSel.onchange = null;
    const oldSub = document.getElementById('modal-are-sub');
    if(oldSub) oldSub.remove();
    const oldCountsBox = document.getElementById('modal-are-counts-box');
    if(oldCountsBox) oldCountsBox.remove();

    mainSel.value = main;
    mainSel.style.flex = 'none'; 
    mainSel.style.width = '100px'; 
    mainSel.style.height = '38px';
    mainSel.style.padding = '5px';
    
    const parentWrap = mainSel.parentElement;
    parentWrap.style.display = 'flex';
    parentWrap.style.flexWrap = 'wrap';
    parentWrap.style.gap = '10px';
    
    let areListBox = document.getElementById('modal-are-list-box');
    if(!areListBox) {
        areListBox = document.createElement('div');
        areListBox.id = 'modal-are-list-box';
        areListBox.style.width = '100%'; 
        areListBox.style.display = 'flex';
        areListBox.style.flexDirection = 'column';
        areListBox.style.gap = '10px';
        areListBox.style.background = '#f8f9fa';
        areListBox.style.padding = '10px 15px';
        areListBox.style.borderRadius = '2px';
        areListBox.style.border = '1px solid var(--rule)';
        areListBox.style.boxSizing = 'border-box';
        
        areListBox.innerHTML = `
            <div id="modal-are-map"></div>
            <div id="modal-are-rows"></div>
            <button type="button" class="btn-small btn-blue" onclick="addModalAreRow()" style="width:auto; min-width:120px; white-space:nowrap; padding:8px 15px; margin:0 auto; font-weight:bold;">+ 위치 추가</button>
        `;
        parentWrap.appendChild(areListBox);
        if (window.AreMap) window.modalAreMap = AreMap.mountEditor(document.getElementById('modal-are-map'), document.getElementById('modal-are-rows'), addModalAreRow);
        
        mainSel.addEventListener('change', function() {
            document.getElementById('modal-are-list-box').style.display = this.value === 'O' ? 'flex' : 'none';
        });
    }
    
    const rowContainer = document.getElementById('modal-are-rows');
    rowContainer.innerHTML = '<span style="color:var(--ink-soft); font-size:0.85rem;">기록을 불러오는 중...</span>'; 
    
    let areList = [];
    let codSecList = []; // 부원인 리스트
    let dbDeathDate = null;   // DB의 사망일. 호출하는 쪽이 없으면 오늘 날짜를 넘겨서, 생존 개체 사인 창에 오늘이 사망일로 채워졌다
    try {
        const docSnap = await db.collection("rats").doc(docId).get();
        if(docSnap.exists) {
            const rData = docSnap.data();
            dbDeathDate = rData.deathDate || '';
            if(rData.areList && Array.isArray(rData.areList)) areList = rData.areList;
            if(rData.codSec && Array.isArray(rData.codSec)) codSecList = rData.codSec; // DB에서 부원인 로드
        }
    } catch(e) { console.error("데이터 로딩 실패", e); }

    // 부원인 체크박스 틱 처리
    document.querySelectorAll('.modal-cod-sec-chk').forEach(chk => {
        chk.checked = codSecList.includes(chk.value);
    });

    rowContainer.innerHTML = ''; 
    
    if (main === 'O') {
        if (areList.length > 0) {
            areList.forEach(item => addModalAreRow(item));
        } else {
            for(let i=0; i<cMicro; i++) addModalAreRow({type:'micro'});
            for(let i=0; i<cMacro; i++) addModalAreRow({type:'macro'});
            for(let i=0; i<cUnk; i++) addModalAreRow({type:'미확인'});
        }
    }
    areListBox.style.display = main === 'O' ? 'flex' : 'none';
    if (window.modalAreMap) { window.modalAreMap.setActive(null); window.modalAreMap.render(); }

    let deathInputBox = document.getElementById('modal-death-date-box');
    if (!deathInputBox) {
        const modalContent = document.querySelector('#simple-cod-modal > div');
        if(modalContent) {
            const btnDiv = modalContent.querySelector('div[style*="justify-content: flex-end"]') || modalContent.lastElementChild;
            deathInputBox = document.createElement('div');
            deathInputBox.id = 'modal-death-date-box';
            deathInputBox.style.marginBottom = '15px';
            deathInputBox.innerHTML = `
                <label style="display:block; font-size:0.85rem; font-weight:bold; margin-bottom:5px; color:var(--navy);">사망일 (선택)</label>
                <input type="date" id="modal-death-date" style="width:100%; padding:8px; border:1px solid #C9C5B8; border-radius:2px; box-sizing:border-box;">
            `;
            modalContent.insertBefore(deathInputBox, btnDiv);
        }
    }
    if(document.getElementById('modal-death-date')) {
        // 사망일이 없으면 비워 둔다 (기본값으로 오늘을 넣지 않음)
        document.getElementById('modal-death-date').value = (dbDeathDate !== null ? dbDeathDate : currentDeathDate) || '';
    }

    const simpleCodModal = document.getElementById('simple-cod-modal');
    simpleCodModal.style.display = 'flex';
    simpleCodModal.style.zIndex = '1000000'; 
}

// 3. 데이터 저장 함수 (주원인 + 부원인 분리 저장)
window.saveSimpleCod = async function() {
    let cod = document.getElementById('modal-cod').value;
    if (cod === 'Other') {
        const otherInput = document.getElementById('modal-cod-other');
        if (otherInput) cod = otherInput.value.trim();
        if (!cod) return alert("기타 사망 원인을 직접 입력해주세요.");
    }
    
    // 부원인(Secondary) 데이터 추출
    let codSec = [];
    document.querySelectorAll('.modal-cod-sec-chk:checked').forEach(chk => {
        codSec.push(chk.value);
    });

    const areMain = document.getElementById('modal-are-main').value;
    const deathDateEl = document.getElementById('modal-death-date');
    
    if(!cod || !areMain) return alert("COD와 ARE를 모두 선택해주세요.");
    
    let areStr = '';
    let areCounts = { micro: 0, macro: 0, unk: 0 };
    let areList = [];
    
    if (areMain === 'O') {
        const rows = document.querySelectorAll('.modal-are-row');
        let detailStrs = [];
        
        rows.forEach(row => {
            const tp = row.querySelector('.are-tp').value;
            const side = row.querySelector('.are-side').value;
            const art = row.querySelector('.are-art').value;
            
            if(tp === 'micro') areCounts.micro++;
            else if(tp === 'macro') areCounts.macro++;
            else areCounts.unk++;
            
            const item = { type: tp, side: side, art: art };
            if (row.dataset.x !== undefined && row.dataset.x !== '') { item.x = Number(row.dataset.x); item.y = Number(row.dataset.y); }
            if (row.dataset.site) item.site = row.dataset.site;
            areList.push(item);
            detailStrs.push(`${tp} (${window.AreMap ? AreMap.locText(item) : side})`);
        });
        
        const joined = detailStrs.length > 0 ? detailStrs.join(', ') : `micro:${areCounts.micro}, macro:${areCounts.macro}, 미확인:${areCounts.unk}`;
        areStr = `O [${joined}]`;
        
    } else if (areMain === 'X') {
        areStr = 'X';
    }
    
    const updateData = {
        cod: cod,
        codSec: codSec, // 🌟 DB에 Secondary Array 별도 저장!
        are: areStr,
        areCounts: areCounts,
        areList: areList,
        codFull: `${cod} / ARE: ${areStr}`
    };
    
    if (deathDateEl && deathDateEl.value) {
        // 케이지에 살아 있는 개체의 사망은 여기서 저장하지 않는다 — 케이지별 입력으로 (global.js deathBlocked)
        const cur = await db.collection("rats").doc(activeCodRatId).get();
        // 사망일을 넘기면 그날 라운드 뒤에 죽은 개체는 여기서 받는다 (global.js deathBlocked 예외)
        if (cur.exists && cur.data().status !== '사망' && await deathBlocked(cur.data().ratId, deathDateEl.value)) {
            document.getElementById('simple-cod-modal').style.display = 'none';   // 케이지 입력으로 넘어갔으니 창은 닫는다
            return;
        }
        if (cur.exists && cur.data().status !== '사망' && typeof deathBlockedRecentMove === 'function' && await deathBlockedRecentMove(cur.data().ratId)) return;
        if (cur.exists && typeof checkRatDates === 'function' && deathDateEl.value !== String(cur.data().deathDate || '')) {   // 바꾼 사망일만 검사
            const dc = checkRatDates(cur.data(), { deathDate: deathDateEl.value });
            if (dc.errors.length) return alert('저장하지 않았습니다 — 날짜를 확인하세요:\n\n· ' + dc.errors.join('\n· '));
            if (dc.warns.length && !confirm('확인해주세요:\n\n· ' + dc.warns.join('\n· ') + '\n\n계속할까요?')) return;
        }
        updateData.deathDate = deathDateEl.value;
        updateData.status = '사망';
    }

    try {
        await db.collection("rats").doc(activeCodRatId).update(updateData);
        // 사망 처리면 케이지 재실도 닫는다 (열려 있으면 섭취량 마리·일이 계속 잡힘)
        if (updateData.status === '사망') {
            const rdoc = await db.collection("rats").doc(activeCodRatId).get();
            if (rdoc.exists && rdoc.data().ratId) {
                await closeOpenHousing(rdoc.data().ratId, '사망');
                // 사망일 = 발견일. 마지막 생존 확인일을 같이 남긴다 (global.js lastAliveDateFor)
                try { await db.collection("rats").doc(activeCodRatId).update({ lastAliveDate: await lastAliveDateFor(rdoc.data().ratId, updateData.deathDate) }); }
                catch (e) { console.warn('lastAliveDate 저장 실패', e); }
            }
        }
        alert("저장되었습니다.");
        document.getElementById('simple-cod-modal').style.display = 'none';
        clearRatsCache();
        loadDetailData();
    } catch(e) {
        console.error(e);
        alert("오류: " + e.message);
    }
}

// ==========================================
// 🚀 일회성 DB 마이그레이션 스크립트 (기존 쥐들 G1 그룹 부여)
// ==========================================
window.migrateToG1 = async function() {
    if(!confirm("기존 쥐 데이터와 모든 측정 기록의 ID에 'G1' 그룹을 부여합니다. 진행하시겠습니까? (데이터양에 따라 1~2분 정도 소요될 수 있습니다.)")) return;
    
    console.log("🚀 마이그레이션 시작... 잠시만 기다려주세요.");
    const collections = ["rats", "measurements", "dailyLogs", "doseLogs"];
    
    try {
        for (const col of collections) {
            const snap = await db.collection(col).get();
            let count = 0;
            
            // Firebase 과부하 방지를 위해 하나씩 순차적으로 안전하게 업데이트 진행
            for (const doc of snap.docs) {
                const oldId = doc.data().ratId;
                
                // ratId가 존재하고, 이미 'G숫자'로 끝나지 않는 경우에만 G1을 붙임
                // (실수로 두 번 실행해도 C0601G1G1이 되지 않도록 방지)
                if (oldId && !/G\d+$/.test(oldId)) {
                    await db.collection(col).doc(doc.id).update({ ratId: oldId + "G1" });
                    count++;
                }
            }
            console.log(`✅ [${col}] 컬렉션: ${count}개 데이터 업데이트 완료!`);
        }
        
        // 캐시 초기화
        if (typeof clearRatsCache === 'function') clearRatsCache();
        
        alert("🎉 모든 데이터에 G1 부여 마이그레이션이 완벽하게 끝났습니다!");
        console.log("🚀 마이그레이션 전체 완료");
        
    } catch(e) {
        console.error("에러 발생:", e);
        alert("업데이트 중 에러가 발생했습니다. 콘솔 창을 확인해주세요.");
    }
};