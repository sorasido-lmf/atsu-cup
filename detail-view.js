// 大会詳細ページのコントローラ。?id= の大会の進行段階に応じて、
// 上部カード(進行中/過去) + 組み合わせ決定(matchup) or 対戦表(bracket) を出し分ける。
(function(){
  "use strict";
  const state = AtsuCup.state;
  const escapeHtml = AtsuCup.escapeHtml;
  const roundLabel = AtsuCup.roundLabel;
  AtsuCup.restore();

  const content = document.getElementById('content');
  const matchupSection = document.getElementById('matchupSection');
  const bracketSection = document.getElementById('bracketSection');
  const monsterSection = document.getElementById('monsterSection');
  const id = new URLSearchParams(location.search).get('id');
  // この大会を操作対象にする(state.people/matches等がこの大会を指すようになる)
  AtsuCup.setActive(id);

  let mode = 'view'; // 'view'|'editing'|'confirmEnd'|'confirmDelete'
  // 大会情報の編集直後、サーバーへの反映に失敗した場合のエラーメッセージ(表示用)。
  // 大会作成直後の反映失敗も、tournament-create.htmlからこのタブ内だけで一度引き継いで表示する
  let metaSyncError = sessionStorage.getItem('atsucup:syncError');
  if(metaSyncError) sessionStorage.removeItem('atsucup:syncError');
  // 編集ロック: 非ログイン中にDB(認証プール)大会を見ている、または大会が終了済み
  let readOnly = false;
  let finished = false; // 終了済み(status==='completed')
  function isGuestTournament(){ return AtsuCup.poolKindOfTournamentId(id)==='guest'; }
  function localTagHtml(){ return isGuestTournament() ? ' <span class="status-badge open" style="background:none; border:1px solid var(--line);">ローカル</span>' : ''; }
  // 公式大会/制限杯バッジ。並び順は呼び出し側で 公式大会→制限杯→進行中/完了→ローカル に固定する
  function flagBadgesHtml(t){
    const official = t && t.isOfficial ? '<span class="flag-badge official">🏅 公式大会</span> ' : '';
    const restricted = t && t.isRestricted ? '<span class="flag-badge restricted">🔒 制限杯</span> ' : '';
    return official + restricted;
  }
  function heldDateLine(iso){
    const d = iso ? new Date(iso).toLocaleDateString('ja-JP') : '';
    return d ? `<div class="cur-details tournament-date">開催日: ${d}</div>` : '';
  }

  function initials(name){ return (name||'').trim().charAt(0) || '?'; }
  function truncate(s, n){ return (s && s.length > n) ? s.slice(0,n-1)+'…' : (s||''); }
  // 終了済み。組み合わせ・勝敗の編集はロックし、リザルト(1〜4位)を出す。
  // ⚠️ 終了しても対戦表と3位決定戦は「あとから見たい」ので描画パスは進行中と共通にする
  // (2026-07-28にrenderPastを廃止。順位と全対戦結果をテキストで羅列する画面はresults.htmlと
  //  役割が重複していて見づらかった)
  function isFinished(){ const t=AtsuCup.activeT(); return !!(t && t.status==='completed'); }
  function recDefaultOf(name){ return AtsuCup.pool().userRecDefaults[name] !== false; }
  // 1回戦のどこか(a/b)に空き枠が残っているか(=まだ全枠埋まっていない)。
  // ⚠️ シード枠(bye:true)は保持者(a)の有無を問わず対象外にする(2026-07-27変更)。
  // 保持者なしの空シードを恒久的に許容する仕様のため、通常枠(bye:false)のa/bが
  // 埋まっていない場合のみ「まだ埋まっていない」とみなす。
  function round1HasEmpty(){
    if(!state.matches.length) return false;
    return state.matches[0].some(m=> !m.bye && (m.a===null || m.b===null));
  }
  // 全枠が空(名前も勝者も無い)のラウンドか。
  // 前のラウンドを編集し直しても、clearDownstreamFromは下流の「枠をnullに戻す」だけで
  // ラウンド配列自体は消さない。そのため state.matches の末尾に中身の無いラウンドが残る。
  // このようなラウンドは情報量が定義上ゼロなので、作り直しても失うものが存在しない。
  function roundIsEmptyShell(r){
    const round = state.matches[r];
    return !!round && round.every(m=> m.a===null && m.b===null && !m.winner);
  }
  // 「次のラウンドへ進む」の対象ラウンド。末尾から空の残骸ラウンドを読み飛ばし、
  // 実際に組み直すべき(中身のある)一番後ろのラウンドを返す。
  // ⚠️ 末尾ラウンド固定(state.matches.length-1)にしてはいけない。前のラウンドを編集し直すと
  // 空の残骸が末尾に残り、決勝(length===1)を見てしまって進行ボタンが永久に出なくなる
  // (2026-07-28に実際に発生: 準々決勝を決着させても準決勝へ進めず、「🎯次の対戦へ」も
  //  消えて画面から進行手段が完全に無くなった)。
  // ⚠️ 判定は「勝敗が入っていない」ではなく「全枠が空」であること。2回戦以降の枠は勝敗が
  // 入っていなくてもD&Dで手作業で並べ替えられる(slotDndEligibleが!winnerで通す)ため、
  // 「勝敗が無ければ組み直す」にするとその手作業を黙って壊してしまう。
  function advanceTargetRound(){
    let r = state.matches.length - 1;
    while(r > 0 && roundIsEmptyShell(r)) r--;
    return r;
  }
  // ログイン中に(ログインで削除されるはずの)練習用大会をURL直指定で開こうとしていないか。
  // 逆方向(非ログイン中にDB大会を開く)はブロックせず、読み取り専用(readOnly)として閲覧を許可する
  // (「過去の大会のログは閲覧のみ可」という要件のため)。
  function isCrossPool(){
    return isGuestTournament() && !AtsuCup.isGuestMode();
  }
  // 非ログイン中にDB(認証プール)大会を見ている: 保存はおろかローカル編集もさせない(編集UIを一切出さない)
  function isReadOnlyView(){
    return AtsuCup.poolKindOfTournamentId(id)==='auth' && AtsuCup.isGuestMode();
  }
  // 管理操作(💾進行状況を保存・🗑️削除)の可否。終了済みでもこの2つはしたいので、
  // 編集ロック(readOnly)とは別軸で判定する
  function canManage(){ return !isReadOnlyView(); }
  // 🗑️削除だけは admin 限定(2026-08-04)。大会1件ぶんの対戦結果がまとめて一覧から
  // 消える操作なので、editor には開けない。
  // ⚠️ ローカル(ゲスト)大会は除外する。サーバーに存在しないこの端末だけのデータで、
  //    admin限定にすると「自分で作った練習大会を自分で消せない」不合理な状態になる。
  // ⚠️ これはUIの出し分けに過ぎない。権限の実体は gas/Code.gs の canDeleteTournament_()
  function canDelete(){ return canManage() && (isGuestTournament() || AtsuCup.isAdmin()); }
  function renderBlocked(){
    hideSub(); content.style.display='block';
    content.innerHTML = `<div class="empty-state"><span class="big">🚫</span>この大会は表示できません。<br><a class="btn btn-ghost" href="tournaments.html" style="margin-top:12px;">大会一覧へ戻る</a></div>`;
  }

  document.getElementById('rosterCandidates').innerHTML = AtsuCup.pool().roster.map(n=>`<option value="${escapeHtml(n)}">`).join('');

  /* ================= ルート ================= */
  function render(){
    clearTapSel();
    if(!id){ renderNotFound(); return; }
    if(isCrossPool()){ renderBlocked(); return; }
    if(!AtsuCup.activeT()){ renderNotFound(); return; }
    finished = isFinished();
    // 終了済みの大会も、対戦表・3位決定戦は「あとから見たい」ため通常の描画パスを通す。
    // 編集操作だけをreadOnlyでロックし、管理操作(保存・削除)はcanManage()で別途出す
    readOnly = isReadOnlyView() || finished;
    if(mode === 'editing' && !readOnly){ renderEditForm(); return; }
    // ⚠️ 'view'へ丸めるのはeditingの時だけ。confirmDeleteまで潰すと、終了済み(=readOnly)で
    // 削除ボタンを押しても確認バナーが出ず、削除できない詰みになる
    mode = (readOnly && mode==='editing') ? 'view' : mode;
    renderLiveHeader();
    // 組み合わせ操作(まだ対戦が始まっておらず参加者がいる間)とトーナメント表を、必要に応じて両方表示する
    // readOnly中は組み合わせ決定(編集操作)を一切見せない
    const decidable = !readOnly && AtsuCup.bracketNotStarted() && state.people.length>0;
    const hasTree = state.matches.length>0 && state.matches[0].length>0;
    matchupSection.style.display = decidable ? 'block' : 'none';
    if(decidable) renderMatchup();
    bracketSection.style.display = hasTree ? 'block' : 'none';
    if(hasTree) renderBracket();
    // 参加者0で組み合わせも無いときは、何かしら表示する(readOnly中に画面が丸ごと空白に
    // なるバグの修正、2026-07-27)。ログイン中はエントリー誘導、readOnly中は閲覧のみの
    // 空き状態を表示する(以前はreadOnly中は何も表示されなかった)
    if(!decidable && !hasTree){
      matchupSection.style.display = 'block';
      if(readOnly){
        matchupSection.innerHTML = `<div class="empty-state"><span class="big"><img class="entry-empty-icon" src="assets/icons/headings/page-entry-v1.png" alt="" width="48" height="48"></span>${finished?'この大会は終了しています(対戦データがありません)。':'この大会にはまだエントリーがありません。(閲覧のみ)'}</div>`;
      }else{
        renderMatchup();
      }
    }
    renderMonsterPanel();
    // ⚠️ セッション切れの案内はここでは出さない(2026-07-28に共通化)。
    // atsucup-core.jsのinitSessionExpiredBannerが全ページ・全分岐で画面下部に固定表示するため、
    // ここで出すと同じ内容が同一画面に二重に出てしまう
  }

  function hideSub(){ matchupSection.style.display='none'; bracketSection.style.display='none'; monsterSection.style.display='none'; }

  /* ================= 参加者とモンスター ================= */
  // ⚠️ ここには参加者の追加/削除の導線を作らないこと。エントリー画面が1回戦決着後に
  //    ロックされる(locked())のは、進行中の対戦結果をresetDownstreamで壊さないための設計で、
  //    その抜け道をここに作ると同じ事故が起きる。変更できるのはモンスターだけ。
  function renderMonsterPanel(){
    if(!state.people.length){ monsterSection.style.display = 'none'; return; }
    monsterSection.style.display = 'block';
    // 🔴 ここだけ readOnly ではなく isReadOnlyView() で判定する(2026-08-09)。
    //    readOnly は終了(finished)も含むため、以前は大会が終わった瞬間に
    //    モンスターを記録する導線が全ページから消えていた。過去の大会は当然すべて
    //    終了済みなので、「使用率は出るが、そのデータを入れる場所がどこにも無い」状態だった。
    //    ⚠️ 編集できるのは monsterId だけ。組み合わせ・勝敗のロック(readOnly)は
    //       そのままにすること。上の警告どおり、ここに参加者の増減を持ち込まない。
    const editable = !isReadOnlyView();
    const set = state.people.filter(p=> p.monsterId).length;
    monsterSection.innerHTML = `
      <h2>参加者とモンスター</h2>
      <p class="hint" style="margin:2px 0 0;">${editable
        ? '名前の下のボタンから、その人が使ったモンスターを記録できます。対戦が始まった後でも、大会が終わった後でも変更できます。'
        : '記録されているモンスター(閲覧のみ)'}</p>
      <div class="count-badge" style="margin-top:10px;">🐾 記録済み: ${set} / ${state.people.length}人</div>
      <div class="mon-person-grid">
        ${sortedForDisplay(state.people).map(p=>{
          const chip = AtsuCup.monsterChip(p.monsterId);
          const cls = chip.state==='known' ? 'has-mon' : (chip.state==='unknown' ? 'unknown' : '');
          const inner = `<span class="nm">${escapeHtml(p.name)}</span>` + (editable
            ? `<button class="mon-chip ${cls}" data-mon="${escapeHtml(p.name)}" title="使ったモンスターを選ぶ">${escapeHtml(chip.text)}</button>`
            : `<span class="mon-chip ${cls}">${escapeHtml(chip.text)}</span>`);
          return `<div class="mon-person">${inner}</div>`;
        }).join('')}
      </div>
      ${editable ? `<div id="monsterSaveArea">${monsterSaveHtml()}</div><div class="js-save-status"></div>` : ''}
      ${monsterUsageHtml(set)}`;
    if(!editable) return;
    wireSaveButton(state.tournamentMeta.id);
    monsterSection.querySelectorAll('[data-mon]').forEach(el=>{
      el.addEventListener('click', ()=> openMonsterPicker(el.dataset.mon));
    });
  }

  // 未保存の変更がある間だけ、モンスター欄にも保存ボタンを出す。
  // 選んだだけではこの端末にしか残らないので、選んだ場所の近くで気付けるようにする
  function monsterSaveHtml(){
    if(!canManage() || AtsuCup.isGuestMode() || !hasUnsyncedChanges()) return '';
    return `<div class="inline-status is-warn" style="margin-top:12px;">まだサーバーに保存されていない変更があります。</div>
      <div class="row" style="margin-top:8px;">${saveButtonTag()}</div>`;
  }

  /* ---- 使用率(終了した大会だけ) ----
     進行中は出さない。参加者が途中で増えたりモンスターが差し替わったりする間は
     率が動き続けるので、確定していない数字を「傾向」として見せない。
     ⚠️ 率の分母は「モンスターが記録されている人数(set)」で、参加者数ではない。
        未記録を分母に入れると、記録が進むだけで全部の率が動いてしまう。
        set は呼び出し元と同じ値を受け取り、ここで数え直さない(2箇所で数えるとズレる) */
  function monsterUsageHtml(set){
    if(!finished) return '';
    const t = AtsuCup.activeT();
    const stats = t ? AtsuCup.computeMonsterStatsOfTournament(t) : [];
    const head = `<h3 style="margin:18px 0 0;">使用モンスターの傾向</h3>`;
    if(!stats.length){
      return `${head}<div class="empty-state" style="padding:12px 4px;">この大会にはモンスターの記録がありません。</div>`;
    }
    const opts = { total: set, unit: '人' };
    const sorted = stats.slice().sort((a,b)=>
      b.used - a.used || String(a.name||a.id).localeCompare(String(b.name||b.id),'ja'));
    return `${head}
      <p class="hint" style="margin:2px 0 0;">率の分母は「モンスターが記録されている ${set}人」です(未記録の人は含みません)。</p>
      ${MonsterStatsView.rollupHtml(stats, 'aura', AtsuCup.MONSTER_AURAS, 'オーラ色別', opts)}
      ${MonsterStatsView.rollupHtml(stats, 'kind', AtsuCup.MONSTER_KINDS, 'モン類別', opts)}
      ${MonsterStatsView.rollupHtml(stats, 'mainBlood', MonsterStatsView.valuesPresent(stats, 'mainBlood'), '主血統別', opts)}
      <div class="roll-label">使ったモンスター</div>
      ${sorted.map((s,i)=> MonsterStatsView.rowHtml(s, i+1, opts)).join('')}`;
  }

  // 🔴 表示だけ並べ替える。state.people の配列順は同期署名に順序込みで入るので絶対に変えない
  //    (tournament-entry.html の同名関数と同じ理由)
  function sortedForDisplay(list){
    const so = AtsuCup.pool().userSortOrder || {};
    return list.slice().sort((a,b)=> (Number(so[a.name])||0) - (Number(so[b.name])||0));
  }

  // 参加者1人のモンスターを選び直す。エントリー画面・途中参加からも同じ経路を通す
  function openMonsterPicker(name, onDone){
    const person = state.people.find(p=> p.name === name);
    if(!person) return;
    MonsterPickModal.open({
      currentId: person.monsterId || null,
      personName: name,
      onPick: (monsterId)=>{
        person.monsterId = monsterId || null;
        AtsuCup.persist();
        if(typeof onDone === 'function') onDone();
        renderMonsterPanel();
        // ⚠️ 終了済み大会の保存ボタンは「未反映の変更があるか」で出し分けている。モンスター欄だけ
        //    描き直すと、変更したのに対戦表側のボタンが隠れたままになる(2026-12-30修正)
        refreshSaveButtons();
      }
    });
  }

  function renderNotFound(){
    hideSub(); content.style.display='block';
    content.innerHTML = `<div class="empty-state"><span class="big">🔍</span>大会が見つかりません。<br><a class="btn btn-ghost" href="tournaments.html" style="margin-top:12px;">大会一覧へ戻る</a></div>`;
  }

  /* ================= 上部カード(進行中・終了済み共通) ================= */
  function renderLiveHeader(){
    content.style.display='block';
    const meta = state.tournamentMeta;
    const statusBadge = flagBadgesHtml(meta)
      + (finished ? `<span class="status-badge done">終了</span>`
        : state.winnerName ? `<span class="status-badge done">優勝者決定</span>`
        : `<span class="status-badge open">進行中</span>`)
      + localTagHtml();
    // 終了は実質取り消せないので、編集できなくなることを明示してから確認させる
    const confirmEndHtml = mode==='confirmEnd' ? `
      <div class="confirm-banner">
        ${state.winnerName
          ? "この大会を終了します。終了すると<b>組み合わせや勝敗の編集ができなくなります</b>(対戦表と3位決定戦は引き続き見られます)。よろしいですか？"
          : "この大会はまだ優勝者が決まっていません。終了すると<b>編集できなくなり、順位も記録されません</b>。それでも終了しますか？"}
        <div class="row"><button class="btn btn-primary" id="confirmEndBtn">終了する</button><button class="btn btn-ghost" id="cancelEndBtn">キャンセル</button></div>
      </div>` : '';
    // ゲスト(ローカル)大会は完全削除で戻せないが、DB大会はアーカイブ(復元可能)なので文言を分ける
    const confirmDeleteHtml = mode==='confirmDelete' ? `
      <div class="confirm-banner">${isGuestTournament()
          ? `「${escapeHtml(meta.title)}」を大会一覧から削除します。よろしいですか？(元に戻せません)`
          : `「${escapeHtml(meta.title)}」を大会一覧から削除します。よろしいですか？(データは残りますが一覧には出なくなります。復元が必要な場合は管理者にご連絡ください)`}
        <div class="row"><button class="btn btn-primary" id="confirmDeleteBtn">削除する</button><button class="btn btn-ghost" id="cancelDeleteBtn">キャンセル</button></div>
        <div id="deleteErrorArea"></div>
      </div>` : '';
    const syncErrorHtml = metaSyncError ? `<div class="empty-state" style="padding:9px 12px; margin-top:8px; font-size:12.5px; color:#ff6a6a;">⚠️ サーバーへの反映に失敗しました(${escapeHtml(metaSyncError)})。内容はこの端末には保存済みです。時間をおいて編集画面を開き直すか、対戦表の「進行状況を保存」でも反映できます。</div>` : '';
    content.innerHTML = `
      ${statusBadge}
      ${meta.posterUrl?`<img class="poster-img" src="${escapeHtml(meta.posterUrl)}" alt="poster">`:''}
      <div class="cur-title">${escapeHtml(meta.title)}</div>
      ${meta.details?`<div class="cur-details">${escapeHtml(meta.details)}</div>`:''}
      ${heldDateLine(meta.createdAt)}
      ${manageRowHtml()}
      ${confirmEndHtml}
      ${confirmDeleteHtml}
      ${syncErrorHtml}`;
    if(!canManage()) return;
    if(finished){
      // ⚠️ 非adminでは削除ボタン自体が存在しないので、配線する前に必ず存在確認する
      const delBtn = document.getElementById('deleteBtn');
      if(delBtn) delBtn.addEventListener('click', ()=>{ mode='confirmDelete'; renderLiveHeader(); });
      if(mode==='confirmDelete') wireDeleteConfirm(meta);
      return;
    }
    document.getElementById('editBtn').addEventListener('click', ()=>{ mode='editing'; render(); });
    document.getElementById('endBtn').addEventListener('click', ()=>{ mode='confirmEnd'; renderLiveHeader(); });
    if(mode==='confirmEnd'){
      document.getElementById('cancelEndBtn').addEventListener('click', ()=>{ mode='view'; renderLiveHeader(); });
      document.getElementById('confirmEndBtn').addEventListener('click', async ()=>{
        AtsuCup.endCurrentTournament();
        AtsuCup.setActive(id); // ⚠️ endCurrentTournamentがactiveIdを外すので、この画面用に張り直す
        mode='view'; metaSyncError=null; render();
        // ⚠️ 終了時は大会情報・エントリー・対戦表を「まとめて」サーバーへ送る。statusだけ送ると
        // 決勝を入力してすぐ終了した場合に対戦結果がこの端末から出られなくなる(第33回で実際に
        // 起きた詰み)。保存ボタンと同じ関数を通すので、他の端末との競合確認もそのまま働く
        if(!isGuestTournament()) await saveTournamentToGitHub(id);
      });
    }
  }

  // 管理操作の行。⚠️ ボタンが1つも無いなら <div class="row"> ごと出さないこと
  // (終了済み × 非admin で空の枠だけが残る)
  function manageRowHtml(){
    if(!canManage()) return '';
    if(!finished){
      return `<div class="row">
        <button class="btn btn-ghost" id="editBtn">編集する</button>
        <button class="btn btn-ghost" id="endBtn">この大会を終了する</button>
      </div>`;
    }
    if(!canDelete()){
      return `<p class="hint" style="margin:10px 0 0;">🔒 大会の削除は管理者のみ行えます。</p>`;
    }
    return `<div class="row">
      <button class="btn btn-ghost" id="deleteBtn" style="color:#ff7373;">🗑️ この大会を削除</button>
    </div>`;
  }

  // 削除の確認バナーの配線(終了済みのヘッダーから使う)
  function wireDeleteConfirm(meta){
    document.getElementById('cancelDeleteBtn').addEventListener('click', ()=>{ mode='view'; renderLiveHeader(); });
    document.getElementById('confirmDeleteBtn').addEventListener('click', async ()=>{
      if(isGuestTournament()){
        state.history = state.history.filter(x=>x.id!==meta.id);
        AtsuCup.persist();
        location.href='tournaments.html';
        return;
      }
      const btn = document.getElementById('confirmDeleteBtn');
      const errBox = document.getElementById('deleteErrorArea');
      btn.disabled = true; btn.textContent = '削除中...';
      try{
        await AtsuCup.archiveTournamentInData(meta.id);
        location.href='tournaments.html';
      }catch(e){
        errBox.innerHTML = `<div class="empty-state" style="padding:9px 12px; margin-top:8px; font-size:12.5px; color:#ff6a6a;">削除に失敗しました: ${escapeHtml((e&&e.message)||String(e))}</div>`;
        btn.disabled = false; btn.textContent = '削除する';
      }
    });
  }

  function renderEditForm(){
    hideSub(); content.style.display='block';
    const meta = state.tournamentMeta;
    let editOfficial = !!meta.isOfficial, editRestricted = !!meta.isRestricted;
    content.innerHTML = `
      <div class="video-card">
        <div class="field" style="margin-bottom:8px;"><label>大会名</label><input type="text" id="tfTitle" value="${escapeHtml(meta.title)}"></div>
        <div class="field" style="margin-bottom:8px;"><label>詳細・ルール</label><textarea id="tfDetails" style="min-height:100px;">${escapeHtml(meta.details||'')}</textarea></div>
        <div class="field" style="margin-bottom:8px;"><label>開催日</label><div class="date-input"><input type="date" id="tfHeldDate" value="${AtsuCup.dateInputValueOf(meta.createdAt)}"><span class="date-icon" role="button" tabindex="0" aria-label="カレンダーを開く">📅</span></div></div>
        <div class="field" style="margin-bottom:8px;"><label>告知ポスター画像</label><input type="file" id="tfPoster" accept="image/*"></div>
        ${isGuestTournament() ? '' : `<div class="field" style="margin-bottom:8px;">
          <button type="button" class="flag-toggle-btn official ${editOfficial?'on':'off'}" id="tfOfficial">🏅 公式大会</button>
          <button type="button" class="flag-toggle-btn restricted ${editRestricted?'on':'off'}" id="tfRestricted">🔒 制限杯</button>
        </div>`}
        <div class="row"><button class="btn btn-primary" id="tfSave">更新する</button><button class="btn btn-ghost" id="tfCancel">キャンセル</button></div>
      </div>`;
    const heldDateInput = document.getElementById('tfHeldDate');
    const dateIcon = content.querySelector('.date-icon');
    const openDatePicker = ()=>{ try{ heldDateInput.showPicker(); }catch(e){ heldDateInput.focus(); } };
    dateIcon.addEventListener('click', openDatePicker);
    dateIcon.addEventListener('keydown', ev=>{ if(ev.key==='Enter'||ev.key===' '){ ev.preventDefault(); openDatePicker(); } });
    document.getElementById('tfCancel').addEventListener('click', ()=>{ mode='view'; render(); });
    // トグルは他の入力欄を巻き込まないよう、ボタン自身のクラスだけ直接切り替える(ローカル大会では非表示のため無い)
    if(!isGuestTournament()){
      document.getElementById('tfOfficial').addEventListener('click', (ev)=>{
        editOfficial=!editOfficial; ev.currentTarget.classList.toggle('on', editOfficial); ev.currentTarget.classList.toggle('off', !editOfficial);
      });
      document.getElementById('tfRestricted').addEventListener('click', (ev)=>{
        editRestricted=!editRestricted; ev.currentTarget.classList.toggle('on', editRestricted); ev.currentTarget.classList.toggle('off', !editRestricted);
      });
    }
    document.getElementById('tfSave').addEventListener('click', async ()=>{
      const title = document.getElementById('tfTitle').value.trim();
      const details = document.getElementById('tfDetails').value.trim();
      const heldDate = document.getElementById('tfHeldDate').value;
      const fileInput = document.getElementById('tfPoster');
      if(!title){ alert('大会名を入力してください。'); return; }
      const saveBtn = document.getElementById('tfSave'); saveBtn.disabled=true; saveBtn.textContent='保存中...';
      try{
        let posterUrl = meta.posterUrl;
        if(fileInput.files && fileInput.files[0]){ posterUrl = await AtsuCup.resizeImageToDataUrl(fileInput.files[0], 900, 0.75); }
        const createdAt = AtsuCup.isoFromDateInputValue(heldDate);
        state.tournamentMeta = { id: meta.id, title, details, posterUrl, createdAt, isOfficial: editOfficial, isRestricted: editRestricted };
        AtsuCup.persist();
        metaSyncError = null;
        // DB(認証)大会は、編集内容もこのタイミングでサーバーへ反映する(参加者・対戦結果は
        // 従来通り「進行状況を保存」ボタンでのみ)。失敗してもこの端末には保存済みなので編集自体は継続する
        if(!isGuestTournament()){
          try{
            const r = await AtsuCup.saveTournamentMetaToData(meta.id);
            if(r.posterUploadError) metaSyncError = 'ポスター画像のアップロードに失敗しました('+r.posterUploadError+')。それ以外(大会名・詳細・開催日等)は反映済みです。';
          }
          catch(e){ metaSyncError = (e && e.message) || String(e); }
        }
        mode='view'; render();
      }catch(e){ alert('保存に失敗しました: '+(e.message||e)); saveBtn.disabled=false; saveBtn.textContent='更新する'; }
    });
  }


  /* ================= 組み合わせ決定(matchup) ================= */
  let matchupMode = 'view'; // 'view'|'confirmReset'|'confirmAuto'
  function renderMatchup(){
    const hasPeople = state.people.length>0;
    // ⚠️ 自動抽選もリセットと同じく確認を挟む。ワンタップで組み合わせごと作り直すため、
    //    誤タップするとそこまでの勝敗入力が消える(実際に事故が起きた)
    const confirmHtml = matchupMode==='confirmReset' ? `
      <div class="advance-warn">組み合わせをリセットしていいですか？(入力済みの勝敗もすべて消えます)
        <div class="row"><button class="btn btn-primary" id="confirmResetBtn">リセットする</button><button class="btn btn-ghost" id="cancelResetBtn">キャンセル</button></div>
      </div>`
      : matchupMode==='confirmAuto' ? `
      <div class="advance-warn">組み合わせを自動抽選していいですか？(入力済みの勝敗もすべて消えます)
        <div class="row"><button class="btn btn-primary" id="confirmAutoBtn">自動抽選する</button><button class="btn btn-ghost" id="cancelAutoBtn">キャンセル</button></div>
      </div>` : '';
    matchupSection.innerHTML = `
      <h2>組み合わせを決める</h2>
      <div id="peopleSummary"></div>
      ${hasPeople ? `
        <p class="hint" style="margin-top:14px;">下のトーナメント表の空いている枠をタップすると、エントリー者から相手を選べます。まとめて決めたい場合は自動抽選も使えます。</p>
        <div class="row">
          <button class="btn btn-primary" id="instantAutoBtn">⚡ ワンタップで自動抽選</button>
          <button class="btn btn-ghost" id="resetOrderBtn">🔄 リセット</button>
        </div>
        ${confirmHtml}
      ` : ''}`;

    if(hasPeople){
      document.getElementById('instantAutoBtn').addEventListener('click', ()=>{ matchupMode='confirmAuto'; renderMatchup(); });
      document.getElementById('resetOrderBtn').addEventListener('click', ()=>{ matchupMode='confirmReset'; renderMatchup(); });
      if(matchupMode==='confirmAuto'){
        document.getElementById('cancelAutoBtn').addEventListener('click', ()=>{ matchupMode='view'; renderMatchup(); });
        document.getElementById('confirmAutoBtn').addEventListener('click', ()=>{
          matchupMode='view';
          if(!state.people.length) return;
          state.matches = [AtsuCup.buildRound1(state.people.map(p=>p.name))];
          state.thirdPlaceMatch = null; state.winnerName = '';
          AtsuCup.persist();
          render();
        });
      }
      if(matchupMode==='confirmReset'){
        document.getElementById('cancelResetBtn').addEventListener('click', ()=>{ matchupMode='view'; renderMatchup(); });
        document.getElementById('confirmResetBtn').addEventListener('click', ()=>{ matchupMode='view'; AtsuCup.resetDownstream(); render(); });
      }
    }
    renderPeopleSummary();
  }

  function renderPeopleSummary(){
    const box = document.getElementById('peopleSummary');
    if(!box) return;
    if(!state.people.length){
      box.innerHTML = `<div class="empty-state"><span class="big"><img class="entry-empty-icon" src="assets/icons/headings/page-entry-v1.png" alt="" width="48" height="48"></span>参加者が選ばれていません。</div>
        <a class="btn btn-primary" style="width:100%;" href="tournament-entry.html?id=${encodeURIComponent(state.tournamentMeta.id)}"><img class="btn-page-icon" src="assets/icons/headings/page-entry-v1.png" alt="" width="24" height="24">大会エントリー</a>`;
      return;
    }
    const rec = state.people.filter(p=>p.rec).length;
    const entryHref = `tournament-entry.html?id=${encodeURIComponent(state.tournamentMeta.id)}`;
    box.innerHTML = `
      <span class="count-badge">参加: ${state.people.length}人</span>
      <span class="count-badge muted2">📹 撮影OK: ${rec}人</span>
      <span class="count-badge muted2">🚫 撮影不可: ${state.people.length-rec}人</span>
      <div class="row">
        <a class="btn btn-ghost" style="width:100%;" href="${entryHref}"><img class="btn-page-icon" src="assets/icons/headings/page-entry-v1.png" alt="" width="24" height="24">大会エントリー</a>
      </div>`;
  }

  /* ---- 1回戦の空き枠ピッカー(候補一覧＋ルーレット) ---- */
  // 1回戦のどの枠にもまだ入っていない参加者
  function unplacedEntrants(){
    const placed = new Set();
    (state.matches[0]||[]).forEach(m=>{ if(m.a) placed.add(m.a); if(m.b) placed.add(m.b); });
    return state.people.map(p=>p.name).filter(n=>!placed.has(n));
  }
  // 1回戦の中で、実際に対戦になる(=シードでない)カードの撮影不可同士の組数
  function nonRecClashCount(round1, recMap){
    return round1.filter(m=> !m.bye && m.a && m.b && !recMap[m.a] && !recMap[m.b]).length;
  }
  // 残っている空き枠と未配置者で「撮影不可同士ゼロ」を作り切れるかの余裕度。0以上なら作れる。
  //   ・相方が撮影不可の片側空き(A)には撮影可しか入れられない
  //   ・両側とも空き(B)には最低1人は撮影可が要る(もう片方は撮影不可でよい)
  //   ・シードの空き(S)は対戦にならないので、撮影不可を優先的にここへ逃がせる
  //     (撮影不可で埋めきれない分だけ撮影可を消費する)
  function nonRecSlack(round1, unplaced, recMap){
    const un = unplaced.filter(n=>!recMap[n]).length;
    const ur = unplaced.filter(n=> recMap[n]).length;
    let seedOpen=0, oneSideVsNonRec=0, bothSides=0;
    round1.forEach(m=>{
      if(m.bye){ if(m.a===null) seedOpen++; return; }
      const aEmpty = m.a===null, bEmpty = m.b===null;
      if(aEmpty && bEmpty) bothSides++;
      else if(aEmpty || bEmpty){
        const other = aEmpty ? m.b : m.a;
        if(!recMap[other]) oneSideVsNonRec++;
      }
    });
    return (ur - Math.max(0, seedOpen - un)) - (oneSideVsNonRec + bothSides);
  }
  // 指定の枠に対する候補リストを、撮影不可同士の対戦が生まれない方向へ絞り込んで返す。
  // ⚠️ 「今から埋める枠の相方」だけを見ると足りない。撮影可の人を撮影不可の相方として
  //    温存できず、あとから「相方が撮影不可なのに撮影可が枯渇した枠」が残るため。
  //    自動抽選(buildRound1)なら0にできる条件でも、1枠ずつ埋めると不可同士が生まれていた。
  //    そこで候補ごとに「入れた後、残りも不可同士ゼロで組み切れるか」まで見て3段階で絞る。
  function candidatesFor(m, side){
    const recMap = AtsuCup.recMapOf();
    const round1 = state.matches[0];
    const match = round1[m];
    let unplaced = unplacedEntrants();
    // シード枠は対戦にならないので、まず撮影不可を優先的にここへ逃がす(従来からの方針)
    if(match.bye){
      const nonRec = unplaced.filter(n=>!recMap[n]);
      if(nonRec.length) unplaced = nonRec;
    }
    const base = nonRecClashCount(round1, recMap);
    const evaluated = unplaced.map(name=>{
      const after = round1.map(c=>({...c}));
      if(after[m].bye) after[m].a = name; else after[m][side] = name;
      const rest = unplaced.filter(n=>n!==name);
      return {
        name,
        grew: nonRecClashCount(after, recMap) > base,      // その場で不可同士を作ってしまう
        solvable: nonRecSlack(after, rest, recMap) >= 0     // 残りも不可同士ゼロで組み切れる
      };
    });
    // ⚠️ 2段目を必ず挟むこと。1段目だけにして「該当なしなら全員」にすると、撮影不可が
    //    多すぎて解が存在しない大会で無制約のランダムに落ち、従来より悪化する(実測済み)
    let pool = evaluated.filter(x=> !x.grew && x.solvable);
    if(!pool.length) pool = evaluated.filter(x=> !x.grew);
    if(!pool.length) pool = evaluated;                      // 最終手段
    return pool.map(x=>x.name);
  }

  let slotPickerEl=null;
  function ensureSlotPickerStyle(){
    if(document.getElementById('slotPickStyle')) return;
    const s=document.createElement('style'); s.id='slotPickStyle';
    s.textContent=`
      .slotpick-overlay{ position:fixed; inset:0; background:rgba(5,3,10,.72); z-index:200; display:flex; align-items:flex-end; justify-content:center; }
      .slotpick-sheet{ width:100%; max-width:520px; max-height:80vh; overflow-y:auto; color:var(--fantasy-text); background:var(--pale-marble); border:1.5px solid var(--frame-brown); border-bottom:none; border-top-left-radius:20px; border-top-right-radius:20px; padding:20px 18px calc(20px + env(safe-area-inset-bottom)); }
      .slotpick-sheet h3{ margin:0 0 4px; font-size:16px; color:var(--dark-cocoa); }
      .slotpick-grid{ display:grid; grid-template-columns:repeat(3,1fr); gap:6px; margin-top:10px; }
      .slotpick-cand{ background:#fffdf7; border:1.5px solid var(--stone-beige); border-radius:10px; padding:9px 8px; font-weight:700; font-size:13px; color:var(--fantasy-text); cursor:pointer; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .slotpick-cand:active{ background:rgba(255,255,255,.08); }
      .slotpick-actions{ display:flex; gap:10px; margin-top:14px; }
      .slotpick-actions .btn{ flex:1; }
    `;
    document.head.appendChild(s);
  }
  function ensureSlotPickerEl(){
    ensureSlotPickerStyle();
    if(slotPickerEl) return;
    slotPickerEl=document.createElement('div'); slotPickerEl.className='slotpick-overlay'; slotPickerEl.style.display='none';
    document.body.appendChild(slotPickerEl);
    slotPickerEl.addEventListener('click', (ev)=>{ if(ev.target===slotPickerEl) closeSlotPicker(); });
  }
  function closeSlotPicker(){ if(slotPickerEl) slotPickerEl.style.display='none'; }
  // シードへの変更確認(既に片側に人がいる場合)。その人を自動的に不戦勝の保持者にする
  function showSeedConvertConfirm(m, holderName){
    slotPickerEl.innerHTML = `
      <div class="slotpick-sheet">
        <h3>🎫 シード(不戦勝)にする</h3>
        <p class="hint" style="margin-top:0;">「${escapeHtml(holderName)}」を不戦勝(シード)にして、この対戦枠を1つ減らします。よろしいですか？</p>
        <div class="slotpick-actions">
          <button class="btn btn-gold" id="seedConvertYes">シードにする</button>
          <button class="btn btn-ghost" id="seedConvertNo">キャンセル</button>
        </div>
      </div>`;
    document.getElementById('seedConvertYes').addEventListener('click', ()=>{
      convertCardToSeed(m, holderName);
      closeSlotPicker();
      renderTree(); renderExtras();
    });
    document.getElementById('seedConvertNo').addEventListener('click', closeSlotPicker);
  }
  function openSlotPicker(m, side){
    ensureSlotPickerEl();
    const match = state.matches[0][m];
    const recMap = AtsuCup.recMapOf();
    const allUnplaced = unplacedEntrants();
    const restricted = candidatesFor(m, side);
    const isRestricted = restricted.length !== allUnplaced.length;
    const place = (name)=>{
      if(match.bye){
        match.a = name; match.winner = name;
        if(state.matches[1]) AtsuCup.propagateWinnerDownstream(0, m, name);
      }
      else { match[side] = name; }
      AtsuCup.persist();
      closeSlotPicker();
      renderTree(); renderExtras();
    };
    // シードへの変更: 通常枠(!match.bye)でのみ表示。片側に既に人がいればその人を保持者にする
    // 確認を出し、両側とも空(シード統合で余った枠など)なら確認なしで即座に空シードにする
    const otherSide = side==='a' ? 'b' : 'a';
    const otherName = match[otherSide];
    const canConvertToSeed = !match.bye;
    slotPickerEl.innerHTML = `
      <div class="slotpick-sheet">
        <h3><img class="entry-label-icon" src="assets/icons/headings/page-entry-v1.png" alt="" width="24" height="24">エントリー者を選ぶ</h3>
        ${isRestricted ? `<p class="hint" style="margin-top:0; color:#ffb3b3;">撮影不可の偏りを避けるため、候補を絞っています。</p>` : `<p class="hint" style="margin-top:0;">タップでこの枠に入れます。</p>`}
        ${restricted.length ? `
          <div class="slotpick-grid">
            ${restricted.map(n=>`<button type="button" class="slotpick-cand" data-pick="${escapeHtml(n)}">${escapeHtml(n)} ${recMap[n]?'📹':'🚫'}</button>`).join('')}
          </div>` : `<div class="empty-state" style="padding:12px 4px;">選べる人がいません。</div>`}
        <div class="slotpick-actions">
          <button class="btn btn-gold" id="slotRouletteBtn" ${restricted.length?'':'disabled'}>🎲 ルーレットで決める</button>
          ${canConvertToSeed ? `<button class="btn btn-ghost" id="slotToSeedBtn">🎫 この枠をシード(不戦勝)にする</button>` : ''}
          <button class="btn btn-ghost" id="slotPickerCloseBtn">閉じる</button>
        </div>
      </div>`;
    slotPickerEl.style.display='flex';
    slotPickerEl.querySelectorAll('[data-pick]').forEach(btn=> btn.addEventListener('click', ()=> place(btn.dataset.pick)));
    slotPickerEl.querySelector('#slotPickerCloseBtn').addEventListener('click', closeSlotPicker);
    if(canConvertToSeed){
      slotPickerEl.querySelector('#slotToSeedBtn').addEventListener('click', ()=>{
        if(otherName !== null){ showSeedConvertConfirm(m, otherName); }
        else { convertCardToSeed(m, null); closeSlotPicker(); renderTree(); renderExtras(); }
      });
    }
    slotPickerEl.querySelector('#slotRouletteBtn').addEventListener('click', ()=>{
      openRouletteFor(restricted, (picked)=>{ place(picked); }, !!match.bye);
    });
  }

  /* ---- ルーレットモーダル(候補リスト＋結果コールバックを渡して使う汎用版) ---- */
  let rouletteEl=null, wheelCanvas=null, wheelCtx=null, currentRotation=0, spinning=false;
  let wheelCandidates=[], wheelOnPick=null;
  const WHEEL_COLORS=["#ff6a2b","#e8b34c","#7c4dff","#2bc9a0","#ff4d94","#4fb0e8","#a8e83b","#ff9145"];
  function ensureRouletteEl(){
    if(rouletteEl) return;
    rouletteEl=document.createElement('div'); rouletteEl.className='roulette-modal'; rouletteEl.style.display='none';
    rouletteEl.innerHTML=`
      <div class="roulette-backdrop" id="rouletteBackdrop"></div>
      <div class="roulette-card">
        <div class="wheel-holder"><div class="pointer"></div><canvas id="wheel" width="260" height="260"></canvas><div class="wheel-center">🐾</div></div>
        <div class="picked-banner" id="pickedBanner">&nbsp;</div>
        <div class="row" style="justify-content:center;"><button class="btn btn-gold" id="spinBtn">ルーレットを回す</button><button class="btn btn-ghost" id="rouletteCloseBtn">閉じる</button></div>
      </div>`;
    document.body.appendChild(rouletteEl);
    wheelCanvas=rouletteEl.querySelector('#wheel'); wheelCtx=wheelCanvas.getContext('2d');
    rouletteEl.querySelector('#rouletteBackdrop').addEventListener('click', closeRoulette);
    rouletteEl.querySelector('#rouletteCloseBtn').addEventListener('click', closeRoulette);
    rouletteEl.querySelector('#spinBtn').addEventListener('click', spin);
  }
  let wheelIsBye=false;
  // candidates(名前の配列)の中から1人選んでonPick(name)に渡す。呼び出し元が結果の反映方法を決める。
  // isBye=trueだとシード当選演出(紙吹雪)を出す。
  function openRouletteFor(candidates, onPick, isBye){
    if(!candidates.length) return;
    wheelCandidates = candidates.slice();
    wheelOnPick = onPick;
    wheelIsBye = !!isBye;
    ensureRouletteEl(); rouletteEl.style.display='flex'; rouletteEl.querySelector('#pickedBanner').innerHTML='&nbsp;';
    rouletteEl.querySelector('#spinBtn').disabled=false;
    drawWheel();
  }
  function closeRoulette(){ if(rouletteEl) rouletteEl.style.display='none'; }
  function drawWheel(){
    if(!wheelCtx) return;
    const list = wheelCandidates.length ? wheelCandidates : ["候補がいません"];
    const n=list.length, R=wheelCanvas.width/2;
    wheelCtx.clearRect(0,0,wheelCanvas.width,wheelCanvas.height); wheelCtx.save(); wheelCtx.translate(R,R); wheelCtx.rotate(currentRotation);
    const seg=(Math.PI*2)/n;
    for(let i=0;i<n;i++){ wheelCtx.beginPath(); wheelCtx.moveTo(0,0); wheelCtx.arc(0,0,R-4,i*seg,(i+1)*seg); wheelCtx.closePath(); wheelCtx.fillStyle=WHEEL_COLORS[i%WHEEL_COLORS.length]; wheelCtx.fill();
      wheelCtx.save(); wheelCtx.rotate(i*seg+seg/2); wheelCtx.textAlign='right'; wheelCtx.fillStyle='#160f08'; wheelCtx.font="bold 13px 'Noto Sans JP', sans-serif";
      const label=list[i].length>8?list[i].slice(0,7)+'…':list[i]; wheelCtx.fillText(label,R-16,5); wheelCtx.restore(); }
    wheelCtx.restore();
  }
  function spawnSeedParticles(){
    const holder=rouletteEl&&rouletteEl.querySelector('.wheel-holder'); if(!holder) return;
    const rect=holder.getBoundingClientRect(); const cx=rect.left+rect.width/2, cy=rect.top+rect.height/2; const emojis=['🎉','✨','⭐','🎊'];
    for(let i=0;i<10;i++){ const el=document.createElement('span'); el.className='seed-particle'; el.textContent=emojis[i%emojis.length];
      const a=Math.random()*Math.PI*2, d=80+Math.random()*110; el.style.left=cx+'px'; el.style.top=cy+'px'; el.style.setProperty('--dx',Math.cos(a)*d+'px'); el.style.setProperty('--dy',Math.sin(a)*d+'px'); document.body.appendChild(el); setTimeout(()=>el.remove(),950); }
  }
  function easeOutBackSpin(t,s){ const p=t-1; return 1+(s+1)*p*p*p+s*p*p; }
  function easeOutQuint(t){ const p=t-1; return p*p*p*p*p+1; }
  function easeOutElastic(t){ const c4=(2*Math.PI)/3; return t===0?0:t===1?1:Math.pow(2,-10*t)*Math.sin((t*10-0.75)*c4)+1; }
  function easeOutBounce(t){ const n1=7.5625,d1=2.75; if(t<1/d1)return n1*t*t; if(t<2/d1)return n1*(t-=1.5/d1)*t+0.75; if(t<2.5/d1)return n1*(t-=2.25/d1)*t+0.9375; return n1*(t-=2.625/d1)*t+0.984375; }
  const SPIN_STYLES=[ (t)=>easeOutBackSpin(t,0.7+Math.random()*1.3), (t)=>easeOutQuint(t), (t)=>easeOutElastic(t), (t)=>easeOutBounce(t) ];
  function spin(){
    if(spinning || !wheelCandidates.length) return;
    const spinBtn=rouletteEl.querySelector('#spinBtn'); const pickedBanner=rouletteEl.querySelector('#pickedBanner');
    spinning=true; spinBtn.disabled=true;
    const n=wheelCandidates.length, seg=(Math.PI*2)/n; const winnerIdx=Math.floor(Math.random()*n); const targetSegCenter=winnerIdx*seg+seg/2;
    const spinDir=Math.random()<0.3?-1:1; const extraSpins=4+Math.random()*4; const duration=2600+Math.random()*1500; const spinEase=SPIN_STYLES[Math.floor(Math.random()*SPIN_STYLES.length)];
    const baseRotation=currentRotation+spinDir*extraSpins*Math.PI*2; const correction=-Math.PI/2-(baseRotation%(Math.PI*2))-targetSegCenter; const finalRotation=baseRotation+correction;
    const startRotation=currentRotation, delta=finalRotation-startRotation, startTime=performance.now();
    function frame(now){ const t=Math.min(1,(now-startTime)/duration); currentRotation=startRotation+delta*spinEase(t); drawWheel();
      if(t<1){ requestAnimationFrame(frame); }
      else{
        currentRotation=finalRotation; drawWheel(); spinning=false; spinBtn.disabled=false;
        const picked=wheelCandidates[winnerIdx];
        pickedBanner.classList.toggle('seed', wheelIsBye);
        if(wheelIsBye){ pickedBanner.textContent='🎉 シード権獲得！ '+picked; spawnSeedParticles(); } else { pickedBanner.textContent='🎯 '+picked; }
        const onPick=wheelOnPick;
        setTimeout(()=>{ closeRoulette(); if(onPick) onPick(picked); }, 700);
      }
    }
    requestAnimationFrame(frame);
  }

  /* ================= 対戦表(bracket) ================= */
  const initialLeafCount = ()=> state.matches[0] ? state.matches[0].length*2 : 0;
  let TREE_ROW_H=40, BOX_H=30;
  const BOX_W=104, STUB_W=22, COL_GAP=6, COL_W=BOX_W+STUB_W+COL_GAP, PAD_LEFT=8, HEADER_H=22;
  // ⚠️ 以前はwindow.innerHeight基準の予算(avail)に無理に収めようとしており、
  // leafCount>24(24人超)では行高が18px程度まで縮む一方、枠高の下限は24pxのままだったため
  // 枠同士が縦に重なって表示される実描画バグになっていた(2026-07-27発覚)。
  // ビューポートに収めることは諦め、エントリー数ごとの固定の行高を使い、対戦表自体が
  // 必要なだけ縦に伸びてページ全体の通常スクロールに任せる方針に変更した
  // (このページの横スクロールは.tree-scrollのoverflow-x:autoで従来通り可能)。
  function computeRowH(){
    const lc=initialLeafCount();
    TREE_ROW_H = lc<=8?48 : lc<=16?36 : lc<=24?28 : 24;
    // 枠高は必ず行高より小さくする(最低4pxの隙間を確保し、重なりを構造的に防ぐ)
    BOX_H = Math.max(18, Math.min(TREE_ROW_H-4, 46));
  }
  function leafY(i){ return HEADER_H + (i+0.5)*TREE_ROW_H; }
  function jointY(r,i){ if(r===0) return (leafY(2*i)+leafY(2*i+1))/2; return (jointY(r-1,2*i)+jointY(r-1,2*i+1))/2; }
  function colLeft(r){ return PAD_LEFT + r*COL_W; }

  // 枠(r,m,side)がD&Dの対象(ドラッグ元/ドロップ先)として有効か。
  // 「後戻りできない進行」の単位をカード自身の決着有無にする: 決着済みのペアカードはロック、
  // シード枠(1回戦のbye)は勝敗という概念が無いので常に対象(b側の➕途中参加枠は別関数で描画するためここには来ない)
  function slotDndEligible(r, m, side){
    const match = state.matches[r] && state.matches[r][m];
    if(!match) return false;
    // 不戦勝(シード)にする、で決着した対戦のbyeは、通常の決着済み対戦と同じくロックする。
    // 本物のシード枠は1回戦にしか存在しないので、r===0 も条件に入れて2回戦以降の
    // 片側だけの不戦勝カード(b===nullのままbyeが立つ)を誤ってD&D対象にしないようにする
    if(r===0 && match.bye && match.b===null) return side==='a';
    return !match.winner;
  }

  // このスロットの供給元(前ラウンドのカード)が、決着もしておらず誰も入っていない=永久に埋まらないか。
  // 「前のラウンドがまだ進行中で一時的に相手が未定」なだけの枠と区別するために使う
  function slotSourceDead(r, m, side){
    if(r===0) return false;
    const card = state.matches[r][m];
    const src = side==='a' ? card.aSrc : card.bSrc;
    const up = (src===undefined || src===null) ? null : (state.matches[r-1]||[])[src];
    if(!up) return true;   // 供給元を辿れない古いデータは「埋まらない」側に倒す(行き止まりを作らないため)
    return !up.winner && !up.a && !up.b;
  }
  // カードが勝敗入力ボタンの対象か。
  // 'match'    = 両者そろった通常の勝敗入力(⚔️)
  // 'seedOnly' = 片側だけ埋まっていて相手が永久に入らない枠の不戦勝確定(🎫)
  function pickableCard(r, m){
    const card = state.matches[r] && state.matches[r][m];
    if(!card) return null;
    if(card.a && card.b) return 'match';
    if(r===0) return null;              // 1回戦の空き枠・シード枠は「タップで選ぶ」「➕」の担当
    const side = card.a ? 'a' : (card.b ? 'b' : null);
    if(!side) return null;              // 両側とも空のカードは対象外
    if(card.winner) return 'seedOnly';  // 決着後もリセットできるようボタンを残す
    return slotSourceDead(r, m, side==='a'?'b':'a') ? 'seedOnly' : null;
  }
  let treeSlotRects={}, lastSvgW=0, bRecMap={}, bHasUnplaced=false;
  function boxSvg(r,i,side,name,centerY,isWinner,isForced,hasWinner,dndOn,isSeedWin){
    const cLeft=colLeft(r), boxY=centerY-BOX_H/2;
    const isLoser = hasWinner && !isWinner;
    const fill=isWinner?'#fff2b8':'#fffdf7'; const stroke=isWinner?'#c89b3c':(isForced?'#d94b3d':'#d7c29a');
    const strokeW=isWinner?2.5:1.5;
    const nameFill='#3f2b18'; const weight=isWinner?'900':'700';
    const opacity=isLoser?0.52:1;
    const dash = isSeedWin ? ' stroke-dasharray="3 3"' : '';
    const seedTag = isSeedWin ? `<text class="tree-seed-tag" x="${cLeft+BOX_W-8}" y="${boxY+11}" font-size="9" font-style="italic" text-anchor="end" fill="#6f5a43">シード</text>` : '';
    const stateClass = isWinner ? ' is-winner' : (isLoser ? ' is-loser' : '');
    const forcedClass = isForced ? ' is-forced' : '';
    const seedClass = isSeedWin ? ' is-seed-win' : '';
    const displayName = `${isWinner?'★ ':''}${truncate(name,isWinner?6:7)}`;
    treeSlotRects[`${r}_${i}_${side}`]={x:cLeft,y:boxY,w:BOX_W,h:BOX_H};
    return `<g class="tree-slot${stateClass}${forcedClass}${seedClass}" data-r="${r}" data-m="${i}" data-side="${side}" opacity="${opacity}"${dndOn?' data-dnd="1"':''}>`
      +`<title>${escapeHtml(name)}${isWinner?'（勝者）':''}</title>`
      +`<rect x="${cLeft}" y="${boxY}" width="${BOX_W}" height="${BOX_H}" rx="6" fill="${fill}" stroke="${stroke}" stroke-width="${strokeW}"${dash}/>`
      +seedTag
      +`<text class="tree-name" x="${cLeft+8}" y="${centerY+4.5}" font-size="13" font-weight="${weight}" fill="${nameFill}">${escapeHtml(displayName)}</text>`
      +`<text x="${cLeft+BOX_W-8}" y="${centerY+4.5}" font-size="10.5" text-anchor="end">${bRecMap[name]?'📹':'🚫'}</text>`
      +`</g>`;
  }
  // 大会開始後に残っているシード空き枠(➕・WalkinModalで新規登録込みの飛び入り)。readOnly中は➕を出さない
  // 破線ボックス自体は、2回戦がまだ組まれていない間(aSrc/bSrc整合が問題にならない間)だけ、
  // 枠自体の位置移動(swapWholeCards)のドラッグ元になる(既存の名前D&Dとは別クラスで衝突回避)
  function byeBoxSvg(r,i,centerY){
    const cLeft=colLeft(r), boxY=centerY-BOX_H/2;
    treeSlotRects[`bye_${i}`]={x:cLeft,y:boxY,w:BOX_W,h:BOX_H};
    const addIcon = readOnly ? '' : `<text class="tree-add-icon" data-addm="${i}" x="${cLeft+BOX_W-6}" y="${centerY+5}" font-size="14" text-anchor="end">➕</text>`;
    const rect=`<rect class="tree-seed-box" x="${cLeft}" y="${boxY}" width="${BOX_W}" height="${BOX_H}" rx="6" fill="#f2ead8" stroke="#d7c29a" stroke-width="1.5" stroke-dasharray="3 3"/>`;
    const label=`<text class="tree-seed-label" x="${cLeft+8}" y="${centerY+4.5}" font-size="12" font-style="italic" fill="#6f5a43">シード</text>`;
    const canMoveCard = !readOnly && r===0 && state.matches.length===1;
    if(canMoveCard) return `<g class="tree-slot tree-card-drag" data-cardm="${i}">${rect}${label}</g>${addIcon}`;
    return rect+label+addIcon;
  }
  // シード保持者(a)がまだ決まっていない間のb側。➕から保持者を直接飛び入り登録できる(その場合は自動勝利で確定)。
  // readOnly中は➕を出さない。占有者がいないため、他の未定枠と同様に枠自体の位置移動のドラッグ元にもなる
  function byePlaceholderSvg(i, centerY){
    const cLeft=colLeft(0), boxY=centerY-BOX_H/2;
    const addIcon = readOnly ? '' : `<text class="tree-add-icon" data-addm="${i}" x="${cLeft+BOX_W-6}" y="${centerY+5}" font-size="14" text-anchor="end">➕</text>`;
    const rect=`<rect class="tree-seed-box" x="${cLeft}" y="${boxY}" width="${BOX_W}" height="${BOX_H}" rx="6" fill="#f2ead8" stroke="#d7c29a" stroke-width="1.5" stroke-dasharray="3 3"/>`;
    const label=`<text class="tree-seed-label" x="${cLeft+8}" y="${centerY+4.5}" font-size="12" font-style="italic" fill="#6f5a43">シード</text>`;
    const canMoveCard = !readOnly && state.matches.length===1;
    if(canMoveCard) return `<g class="tree-slot tree-card-drag" data-cardm="${i}">${rect}${label}</g>${addIcon}`;
    return rect+label+addIcon;
  }
  // 1回戦の空き枠: タップでエントリー者ピッカーを開く。D&Dのドロップ先にもなる。readOnly中は非インタラクティブな「未定」表示のみ。
  // 枠自体(この枠がどの位置にあるか)の位置移動のドラッグ元にもなる(名前ドラッグとはpointerdown対象が別なので衝突しない)。
  // dim=trueは「シード枠の保持者(a)未定側」。b側(byePlaceholderSvg)と同じ控えめな見た目に揃えるためのもので、
  // タップ自体は生きているので後から保持者を選ぶこともできる
  function slotTapBoxSvg(m,side,centerY,label,dim){
    const cLeft=colLeft(0), boxY=centerY-BOX_H/2;
    if(readOnly){
      return `<rect class="tree-pending-box" x="${cLeft}" y="${boxY}" width="${BOX_W}" height="${BOX_H}" rx="6" fill="#eee4cf" stroke="#d7c29a" stroke-width="1.5"/>`
        +`<text class="tree-pending-label" x="${cLeft+BOX_W/2}" y="${centerY+4.5}" font-size="12" text-anchor="middle" fill="#806c53">${dim?'シード':'未定'}</text>`;
    }
    treeSlotRects[`0_${m}_${side}`]={x:cLeft,y:boxY,w:BOX_W,h:BOX_H};
    const canMoveCard = state.matches.length===1;
    const cls = canMoveCard ? 'tree-slot tree-slot-tap tree-card-drag' : 'tree-slot tree-slot-tap';
    const cardAttr = canMoveCard ? ` data-cardm="${m}"` : '';
    const rectAttr = dim
      ? 'class="tree-seed-box" fill="#f2ead8" stroke="#d7c29a"'
      : 'class="tree-slot-action-box" fill="#fff8e7" stroke="#c89b3c"';
    const textSvg = dim
      ? `<text class="tree-seed-label" x="${cLeft+8}" y="${centerY+4.5}" font-size="12" font-style="italic" fill="#6f5a43">${escapeHtml(label)}</text>`
      : `<text class="tree-slot-action-label" x="${cLeft+BOX_W/2}" y="${centerY+4.5}" font-size="11.5" text-anchor="middle" fill="#5e4023">${escapeHtml(label)}</text>`;
    return `<g class="${cls}" data-r="0" data-m="${m}" data-side="${side}"${cardAttr}>`
      +`<rect x="${cLeft}" y="${boxY}" width="${BOX_W}" height="${BOX_H}" rx="6" ${rectAttr} stroke-width="1.5" stroke-dasharray="3 3"/>`
      +textSvg
      +`</g>`;
  }
  // 2回戦以降で、まだ勝ち上がりが決まっていない未確定枠。D&Dのドロップ先にもなる。
  // isSeed=trueは「不戦勝(シード)で決着したカードの、相手が入らない側」。もう誰も入らないので
  // スロット登録(=D&Dのドロップ先)はせず、1回戦のシード枠と同じ破線ボックスで描く
  function pendingBoxSvg(r,i,side,centerY,isSeed){
    const cLeft=colLeft(r), boxY=centerY-BOX_H/2;
    if(isSeed){
      return `<rect class="tree-seed-box" x="${cLeft}" y="${boxY}" width="${BOX_W}" height="${BOX_H}" rx="6" fill="#f2ead8" stroke="#d7c29a" stroke-width="1.5" stroke-dasharray="3 3"/>`
        +`<text class="tree-seed-label" x="${cLeft+8}" y="${centerY+4.5}" font-size="12" font-style="italic" fill="#6f5a43">シード</text>`;
    }
    treeSlotRects[`${r}_${i}_${side}`]={x:cLeft,y:boxY,w:BOX_W,h:BOX_H};
    return `<g class="tree-slot" data-r="${r}" data-m="${i}" data-side="${side}">`
      +`<rect class="tree-pending-box" x="${cLeft}" y="${boxY}" width="${BOX_W}" height="${BOX_H}" rx="6" fill="#eee4cf" stroke="#d7c29a" stroke-width="1.5"/>`
      +`<text class="tree-pending-label" x="${cLeft+BOX_W/2}" y="${centerY+4.5}" font-size="12" text-anchor="middle" fill="#806c53">？？？</text>`
      +`</g>`;
  }
  let treeCardRects={};
  function buildTreeSVG(){
    treeSlotRects={}; treeCardRects={}; bRecMap=AtsuCup.recMapOf();
    // シード枠の空きを「タップで選ぶ」に見せるかの判定に使う。枠の数だけ呼ぶと
    // people×カード数の二重ループになるため、bRecMapと同じく描画1回につき1度だけ計算する
    bHasUnplaced = unplacedEntrants().length > 0;
    const round0=state.matches[0]; const leafCount=round0.length*2; const totalRounds=Math.round(Math.log2(leafCount));
    const lastColRight=colLeft(totalRounds-1)+BOX_W+STUB_W; const svgW=lastColRight+40; const svgH=HEADER_H+leafCount*TREE_ROW_H; lastSvgW=svgW;
    let framesSvg='', linesSvg='', boxesSvg='', pickBtnSvg='', cardZoneSvg='';
    for(let r=0;r<totalRounds;r++){
      const round=state.matches[r]||[]; const matchCount=leafCount/Math.pow(2,r+1);
      const boxRight=colLeft(r)+BOX_W, joinX=boxRight+STUB_W;
      const frameX=colLeft(r)-4; const frameW=(r===totalRounds-1)?(BOX_W+8):COL_W;
      framesSvg+=`<rect class="tree-round-frame" x="${frameX}" y="${HEADER_H-2}" width="${frameW}" height="${svgH-HEADER_H}" rx="8" fill="none" stroke="#d7c29a" stroke-width="1"/>`;
      framesSvg+=`<text class="tree-round-label" x="${colLeft(r)+BOX_W/2}" y="14" font-size="11.5" font-weight="700" text-anchor="middle" fill="#5e4023">${escapeHtml(roundLabel(matchCount))}</text>`;
      for(let i=0;i<matchCount;i++){
        const m=round[i]; const centerY=jointY(r,i); const upY=centerY-TREE_ROW_H/2, downY=centerY+TREE_ROW_H/2;
        const isForced = m && m.a && m.b && !bRecMap[m.a] && !bRecMap[m.b];
        if(r===0){
          // シード枠の位置移動(swapWholeCards)のドロップ先ヒットテスト・ホバー表示用。
          // 通常枠/シード枠どちらの見た目でも、カード全体(a+b両側)を覆う不可視の判定領域を用意する
          const cardY=upY-BOX_H/2, cardH=(downY+BOX_H/2)-(upY-BOX_H/2);
          treeCardRects[i]={x:colLeft(0),y:cardY,w:BOX_W,h:cardH};
          cardZoneSvg+=`<rect class="tree-card-hoverzone" data-cardhover="${i}" x="${colLeft(0)}" y="${cardY}" width="${BOX_W}" height="${cardH}" rx="8" fill="none" stroke="transparent" stroke-width="3" pointer-events="none"/>`;
        }
        // カード内の短いコの字のみ(次カラムへ伸びる線は引かない)
        linesSvg+=`<path class="tree-connector" d="M${boxRight},${upY} H${joinX}" stroke="#8a6232" stroke-width="2" fill="none"/>`;
        linesSvg+=`<path class="tree-connector" d="M${boxRight},${downY} H${joinX}" stroke="#8a6232" stroke-width="2" fill="none"/>`;
        linesSvg+=`<path class="tree-connector" d="M${joinX},${upY} V${downY}" stroke="#8a6232" stroke-width="2" fill="none"/>`;
        [['a',m?m.a:null,upY],['b',m?m.b:null,downY]].forEach(([side,name,y])=>{
          if(name===null){
            if(r===0 && m && m.bye && side==='b'){
              // シード枠の空側(b): 保持者(a)が決まっていれば、途中参加として挑戦者を迎えられる(D&D対象外)。
              // 保持者未定の間も➕から直接保持者を飛び入り登録できる(自動勝利で確定)
              if(m.a){ boxesSvg+=byeBoxSvg(r,i,y); }
              else { boxesSvg+=byePlaceholderSvg(i,y); }
              return;
            }
            // シード枠の保持者(a)未定側。まだ枠に入っていないエントリー者が残っている間は
            // 「タップで選ぶ」として保持者を選べることを示す(新規作成直後はこちら。19人なら
            // 通常枠3枚+シード枠13枚のa側に人が入るので、そこに導線が必要)。
            // 全員配置済み=もう誰も入らない空シード枠(convertCardToSeed(m,null)で作ったもの)なら、
            // b側と同じ控えめな「シード」表示に揃えて、使っていない枠が操作を促さないようにする
            if(r===0 && m && m.bye){
              boxesSvg+=slotTapBoxSvg(i, side, y, bHasUnplaced?'タップで選ぶ':'シード', !bHasUnplaced);
              return;
            }
            if(r===0){ boxesSvg+=slotTapBoxSvg(i, side, y, 'タップで選ぶ'); return; } // 1回戦の空き枠は常にタップ可能
            // 不戦勝で決着済みのカードの空いている側は、1回戦のシード枠と同じ破線ボックスで描く
            boxesSvg+=pendingBoxSvg(r,i,side,y, !!(m && m.bye && m.winner)); return;
          }
          const isWinner=!!m.winner && m.winner===name; const hasWinner=!!m.winner;
          const dndOn = !readOnly && slotDndEligible(r,i,side);
          const isSeedWin = isWinner && !!m.bye; // 不戦勝(シード)にする、で決着した対戦の勝者側
          boxesSvg+=boxSvg(r,i,side,name,y,isWinner,isForced,hasWinner,dndOn,isSeedWin);
        });
        const pickKind = readOnly ? null : pickableCard(r,i);
        if(pickKind){
          const bx=boxRight+STUB_W/2;
          const icon = pickKind==='match' ? '⚔️' : '🎫'; // 片側だけの枠は不戦勝の確定なので札アイコンで区別する
          pickBtnSvg+=`<g class="tree-pick" data-r="${r}" data-m="${i}"><circle class="tree-pick-button" cx="${bx}" cy="${centerY}" r="11" fill="#fff2b8" stroke="#c89b3c" stroke-width="1.5"/><text x="${bx}" y="${centerY+4.5}" font-size="12" text-anchor="middle">${icon}</text></g>`;
        }
      }
    }
    let trophySvg=''; if(state.winnerName){ const fy=jointY(totalRounds-1,0); trophySvg=`<text x="${lastColRight+6}" y="${fy+8}" font-size="22">🏆</text>`; }
    return `<svg viewBox="0 0 ${svgW} ${svgH}" width="${svgW}" height="${svgH}" xmlns="http://www.w3.org/2000/svg"><rect class="tree-canvas-bg" x="0" y="0" width="${svgW}" height="${svgH}" fill="#f7f4ea"/>${framesSvg}${linesSvg}${boxesSvg}${pickBtnSvg}${cardZoneSvg}${trophySvg}</svg>`;
  }

  // 対戦開始後は「組み合わせを決める」欄ごと隠れて大会エントリーへの導線が消えるため、
  // 撮影可否・モンスターを途中で直せるよう対戦表の下にリンクを出す(参加者の増減はエントリー側でロック済み)
  function entryLinkAfterStartHtml(){
    if(readOnly || AtsuCup.bracketNotStarted()) return '';
    const href = `tournament-entry.html?id=${encodeURIComponent(state.tournamentMeta.id)}`;
    return `<div class="row" style="margin-top:12px;"><a class="btn btn-ghost" style="width:100%;" href="${href}"><img class="btn-page-icon" src="assets/icons/headings/page-entry-v1.png" alt="" width="24" height="24">大会エントリー(撮影可否・モンスターの変更)</a></div>`;
  }

  function renderBracket(){
    computeRowH();
    const hint = finished
      ? '終了した大会の対戦表(閲覧のみ)'
      : readOnly
      ? '対戦表(閲覧のみ)'
      : round1HasEmpty()
        ? '空いている枠をタップして、対戦相手を選んでください。名前をタップして移動先をタップ(またはドラッグ)で移動・入れ替え・取り消し、シード枠同士を重ねると1回戦の対戦にできます。'
        : '⚔️で勝敗入力・シード枠の➕で途中参加・名前をタップして移動先をタップ(またはドラッグ)で移動/入れ替え';
    bracketSection.innerHTML = `
      <div id="championArea"></div>
      <div class="tree-title" id="treeTitle" hidden>${escapeHtml(state.tournamentMeta.title||'トーナメント表')}</div>
      <p class="hint" style="margin:2px 0 8px;">${hint}</p>
      <div class="row" id="jumpRow" style="display:none; margin-bottom:8px;"><button class="btn btn-ghost" id="jumpNextBtn" style="width:100%;">🎯 次の対戦へ</button></div>
      <div class="tree-scroll" id="treeScroll"></div>
      <div id="advanceArea"></div>
      ${entryLinkAfterStartHtml()}
      <div class="row" style="margin-top:12px;">
        <button class="btn btn-ghost" id="saveBracketImgBtn">📸 画像で保存</button>
        <span id="saveBtnSlot" style="display:contents;">${canManage() ? saveButtonHtml() : ''}</span>
      </div>
      <div class="js-save-status"></div>
      <div id="noticeArea"></div>
      <div id="thirdPlaceArea"></div>`;
    document.getElementById('saveBracketImgBtn').addEventListener('click', saveBracketImg);
    if(canManage()) wireSaveButton(state.tournamentMeta.id);
    // ⚠️ リザルトはrenderExtrasから切り離す。renderExtrasはround1HasEmptyの早期returnで
    // championAreaを空にするため、組み合わせが埋まらないまま終了した大会でリザルトが消える
    renderResultBox(); renderTree(); renderExtras();
  }

  // サーバーへまだ送っていない変更があるか。remoteMetaの基準値(=前回サーバーに送った内容の署名)と
  // 今のローカル内容を突き合わせる。基準値が無い＝一度も送れていないので「未反映」と見なす
  function hasUnsyncedChanges(){
    const t = AtsuCup.activeT();
    if(!t) return false;
    const known = state.remoteMeta && state.remoteMeta[t.id];
    if(!known || !known.sig) return true;
    return AtsuCupData.syncSignatureOf(t) !== known.sig;
  }

  function medalOf(place){ return {1:'🥇',2:'🥈',3:'🥉',4:'🎖️'}[place] || ''; }
  function stripMedal(label){ return String(label||'').replace(/^[🥇🥈🥉🎖️]+\s*/,''); }
  // 決まっている1〜4位を [{place, name, label}] で返す(未確定は含まない)。
  // ヘッダー(進行中)とリザルト枠(終了後)の両方から使う
  function topPlacements(){
    const placements = AtsuCup.computePlacements({
      participants: state.people, championName: state.winnerName,
      matches: state.matches, thirdPlaceMatch: state.thirdPlaceMatch
    });
    // ⚠️ 順位→1人 の辞書にしないこと。3位決定戦をやらなかった大会は同率3位が2人いるので、
    //    上書きすると片方が画面から消える(2026-07-29修正)
    const byPlace = {1:[], 2:[], 3:[], 4:[]};
    Object.keys(placements).forEach(name=>{
      const info = placements[name];
      // ⚠️ computePlacementsのlabelは「🥇 優勝」のようにメダル絵文字込み(4位だけ絵文字なし)。
      // こちらでmedalOf()を前置するので、絵文字は剥がしておかないと二重表示になる
      if(info.place && info.place<=4) byPlace[info.place].push({ name, label: stripMedal(info.label) });
    });
    return [1,2,3,4].reduce((rows,p)=>
      rows.concat(byPlace[p].map(x=>({ place:p, name:x.name, label:x.label }))), []);
  }

  // 終了した大会のリザルト(1位〜4位)。対戦表の上に出す。
  // ⚠️ renderExtrasではなくrenderBracketから直接呼ぶこと(renderExtrasはround1HasEmptyで
  // 早期returnするため、そこに置くと組み合わせが埋まらないまま終了した大会で消える)
  function renderResultBox(){
    const area = document.getElementById('championArea');
    if(!area) return;
    const treeTitle = document.getElementById('treeTitle');
    if(treeTitle) treeTitle.hidden = true;
    if(!finished){ area.innerHTML=''; return; }
    const rows = topPlacements();
    if(!rows.length){
      // 優勝者も3位も決まらないまま終了した場合。results.htmlは行き止まりになるのでリンクも出さない
      area.innerHTML = `<div class="champion-box" style="margin-top:0; padding:14px;"><div class="cur-details" style="color:var(--muted); margin:0;">結果が記録されないまま終了しました。</div></div>`;
      return;
    }
    const list = rows.map(r=>
      `<div class="place-row ${r.place===1?'p1':''}"><span class="p">${medalOf(r.place)}</span><span style="flex:1;">${escapeHtml(r.name)}</span><span>${escapeHtml(r.label)}</span></div>`).join('');
    const link = state.winnerName
      ? `<a class="btn btn-gold" style="width:100%; margin-top:12px;" href="results.html?id=${encodeURIComponent(state.tournamentMeta.id)}">🏆 最終結果を見る(全順位)</a>` : '';
    area.innerHTML = `<div class="champion-box" style="margin-top:0; text-align:left; padding:16px 14px;">
      <div class="label" style="text-align:center; margin-bottom:10px;">Final Result</div>${list}${link}</div>`;
  }

  // ゲスト(練習用)大会はサーバーに保存できないため、ボタンの代わりに案内文を出す
  function saveButtonHtml(){
    if(AtsuCup.isGuestMode()) return '<p class="hint" style="margin:0; color:var(--muted);">ローカル大会のため、サーバーへの保存はできません。</p>';
    // 終了時にまとめて送っているので、終了済みで未反映の変更が無ければ押すものが無い。
    // ⚠️ 無条件に隠さないこと。送信に失敗した(オフライン等)場合はここが唯一の再送手段になる
    if(finished && !hasUnsyncedChanges()) return '';
    return saveButtonTag();
  }
  // 保存ボタンは対戦表とモンスター欄の2か所に出うるので、idではなくクラスで扱う
  function saveButtonTag(){ return '<button class="btn btn-gold js-save-btn">💾 進行状況を保存</button>'; }
  function wireSaveButton(tid){
    document.querySelectorAll('.js-save-btn').forEach(btn=>{ btn.onclick = ()=> saveTournamentToGitHub(tid); });
  }
  // 未反映の変更の有無が変わった時に、保存ボタンだけを出し直す(対戦表のスクロール位置を保つ)
  function refreshSaveButtons(){
    const slot = document.getElementById('saveBtnSlot');
    if(slot) slot.innerHTML = canManage() ? saveButtonHtml() : '';
    const area = document.getElementById('monsterSaveArea');
    if(area) area.innerHTML = monsterSaveHtml();
    wireSaveButton(state.tournamentMeta.id);
  }

  // 大会の内容を data/*.json(GitHub) へ保存する。対戦表は勝敗入力のたびに変わるため自動保存はせず、
  // 明示的なボタン操作でのみ書き込む(コミットの乱発と競合を避けるため)。
  async function saveTournamentToGitHub(tid){
    // ⚠️ 保存に成功すると終了済み大会では保存ボタンごと描き直すので、DOM参照は毎回取り直す
    const show = (msg, tone)=>{
      document.querySelectorAll('.js-save-status').forEach(box=>{
        box.innerHTML = msg ? `<div class="inline-status${tone?' is-'+tone:''}">${escapeHtml(msg)}</div>` : '';
      });
    };
    const setBtn = (disabled, label)=>{
      document.querySelectorAll('.js-save-btn').forEach(btn=>{ btn.disabled = disabled; btn.textContent = label; });
    };
    if(!GasDB.canWrite()){ show('ログインが必要です。「設定」画面からGoogleログインしてください。', 'error'); return; }
    const id = tid || (state.tournamentMeta && state.tournamentMeta.id);
    // 保存前に、他の端末が先に更新していないか確認する(検知しても「上書き」は常に選べる)
    const choice = await AtsuCup.confirmOverwriteIfRemoteNewer(id);
    if(choice === 'cancel'){ show('保存をやめました。', 'warn'); return; }
    if(choice === 'reload'){ location.reload(); return; }
    setBtn(true, '保存中...');
    show('保存中...(参加者・大会・対戦結果をスプレッドシートへ反映します)');
    try{
      const r = await AtsuCup.saveTournamentToData(id);
      const posterNote = r.posterUploadError ? `⚠️ ポスター画像のアップロードに失敗しました(${r.posterUploadError})。` : '';
      // 未反映の変更が無くなったので、不要になった保存ボタンを引っ込める
      refreshSaveButtons();
      show(`保存しました(エントリー${r.entries}件・対戦${r.matches}件${r.addedUsers?`・新規ユーザー${r.addedUsers}人`:''})${posterNote?' '+posterNote:''}`, r.posterUploadError ? 'warn' : 'ok');
    }catch(e){
      show('保存に失敗しました: ' + ((e && e.message) || e), 'error');
    }finally{
      setBtn(false, '💾 進行状況を保存');
    }
  }

  function renderTree(){
    clearTapSel(); // 描画し直すと選択中の枠が別の中身になっている可能性があるため、必ず解除する
    const ts=document.getElementById('treeScroll'); ts.innerHTML=buildTreeSVG(); ts.style.setProperty('--svg-natural-w', lastSvgW+'px');
    if(!readOnly) wireTreeInteractions();
  }
  function wireTreeInteractions(){
    document.querySelectorAll('#treeScroll .tree-pick').forEach(el=> el.addEventListener('click', ()=> { clearTapSel(); openMatchPickModal(+el.dataset.r, +el.dataset.m); }));
    document.querySelectorAll('#treeScroll .tree-add-icon').forEach(el=> el.addEventListener('click',(ev)=>{ ev.stopPropagation(); clearTapSel(); startAddChallenger(+el.dataset.addm); }));
    document.querySelectorAll('#treeScroll .tree-slot').forEach(el=> el.addEventListener('click', ()=> { if(dndJustDragged){ dndJustDragged=false; return; } onSlotTap(el); }));
    wireTreeDnd();
    wireTreeCardDnd();
  }
  // シード枠自体の未決着状態(自動勝利は除く)を判定。swapWholeCardsの移動先として有効かどうかに使う
  function cardMoveEligible(m){
    const t = state.matches[0] && state.matches[0][m];
    if(!t) return false;
    // 不戦勝(シード)にする、で決着した対戦(bye:trueだがb!==null)は通常の決着済み対戦と同様ロックする
    if(t.bye && t.b===null) return true;
    return !t.winner;
  }
  function wireTreeCardDnd(){
    ensureDndEls();
    document.querySelectorAll('#treeScroll .tree-card-drag').forEach(el=>{ el.addEventListener('pointerdown', onCardDndPointerDown); guardTouchScroll(el); });
  }
  // SVGの<g>に付けたtouch-action:noneが効かないブラウザでは、指を動かした瞬間にスクロールが始まり、
  // pointercancelが来てドラッグが途切れる。スクロールを止められるのはpointermoveではなく
  // touchmove(passive:false)のpreventDefault()だけ。
  // ⚠️ リスナーはタッチが始まる前に付けておくこと(開始後に足しても無視されるブラウザがある)。
  // ⚠️ 指が動いていないうちはpreventDefault()しない(タップのclickまで抑制されるため)
  function guardTouchScroll(el){
    el.addEventListener('touchmove', (ev)=>{
      if(!dndState || dndState.el!==el || !ev.cancelable) return;
      const t=ev.targetTouches[0];
      if(dndState.dragging || (t && Math.hypot(t.clientX-dndState.startX, t.clientY-dndState.startY) >= DND_THRESHOLD)) ev.preventDefault();
    }, { passive:false });
  }
  function onCardDndPointerDown(ev){
    if(ev.isPrimary===false) return; // 2本目の指で進行中のドラッグを上書きしない
    if(dndState) cleanupDnd();
    const el=ev.currentTarget;
    const m=+el.dataset.cardm;
    // ⚠️ ここでpreventDefault()しない: この要素は「タップで選ぶ」枠のclickリスナーとも同居しており、
    // pointerdownでpreventDefault()するとタッチ端末では以降のclickイベント一式が抑制され、
    // タップでピッカーが開かなくなる不具合になっていた(2026-07-27発覚)。スクロール抑制は
    // touch-action:none(CSS)と、動き出した後のtouchmove(guardTouchScroll)で行う
    try{ el.setPointerCapture(ev.pointerId); }catch(e){}
    dndState={ mode:'card', pointerId:ev.pointerId, srcR:0, srcM:m, srcSide:null, name:null, startX:ev.clientX, startY:ev.clientY, dragging:false, el, hoverTarget:null, hoverIsUnassign:false };
    el.addEventListener('pointermove', onDndPointerMove);
    el.addEventListener('pointerup', onDndPointerUp);
    el.addEventListener('pointercancel', onDndPointerCancel);
  }

  /* ---- エントリー枠のドラッグ&ドロップ(同ラウンド内の移動・入れ替え・選択解除) ---- */
  let dndState=null, dndGhostEl=null, dndUnassignEl=null, dndJustDragged=false;
  const DND_THRESHOLD=6; // これ以上動いたらタップではなくドラッグとみなす(px)
  function ensureDndEls(){
    if(!dndGhostEl){ dndGhostEl=document.createElement('div'); dndGhostEl.className='dnd-ghost'; dndGhostEl.style.display='none'; document.body.appendChild(dndGhostEl); }
    if(!dndUnassignEl){ dndUnassignEl=document.createElement('div'); dndUnassignEl.className='dnd-unassign-zone'; dndUnassignEl.textContent='🗑️ ここにドロップして枠を空にする'; document.body.appendChild(dndUnassignEl); }
  }
  function wireTreeDnd(){
    ensureDndEls();
    document.querySelectorAll('#treeScroll .tree-slot[data-dnd="1"]').forEach(el=>{ el.addEventListener('pointerdown', onDndPointerDown); guardTouchScroll(el); });
  }
  function onDndPointerDown(ev){
    if(ev.isPrimary===false) return;
    if(dndState) cleanupDnd();
    const el=ev.currentTarget;
    const r=+el.dataset.r, m=+el.dataset.m, side=el.dataset.side;
    const match=state.matches[r][m]; const name = side==='a'?match.a:match.b;
    if(!name) return;
    // ⚠️ 同上の理由でpreventDefault()しない(onCardDndPointerDownのコメント参照)
    try{ el.setPointerCapture(ev.pointerId); }catch(e){}
    dndState={ pointerId:ev.pointerId, srcR:r, srcM:m, srcSide:side, name, startX:ev.clientX, startY:ev.clientY, dragging:false, el, hoverTarget:null, hoverIsUnassign:false };
    el.addEventListener('pointermove', onDndPointerMove);
    el.addEventListener('pointerup', onDndPointerUp);
    el.addEventListener('pointercancel', onDndPointerCancel);
  }
  function startDndVisuals(){
    clearTapSel();
    dndState.el.classList.add('dragging');
    if(dndState.mode!=='card') dndUnassignEl.classList.add('active'); // 枠自体の移動では🗑️ゾーンは出さない(空にする概念が無いため)
    const recMap=AtsuCup.recMapOf();
    dndGhostEl.textContent = dndState.mode==='card' ? '🎫 シード枠を移動' : (dndState.name+' '+(recMap[dndState.name]?'📹':'🚫'));
    dndGhostEl.style.display='block';
  }
  function onDndPointerMove(ev){
    if(!dndState || ev.pointerId!==dndState.pointerId) return;
    const dx=ev.clientX-dndState.startX, dy=ev.clientY-dndState.startY;
    if(!dndState.dragging){
      if(Math.hypot(dx,dy) < DND_THRESHOLD) return;
      dndState.dragging = true;
      startDndVisuals();
    }
    dndGhostEl.style.left=ev.clientX+'px'; dndGhostEl.style.top=(ev.clientY-40)+'px';
    updateDndHover(ev.clientX, ev.clientY);
  }
  function clearHoverTarget(){
    if(dndState.hoverTarget){
      if(dndState.mode==='card'){
        const el=document.querySelector(`#treeScroll .tree-card-hoverzone[data-cardhover="${dndState.hoverTarget.m}"]`);
        if(el) el.classList.remove('drop-hover');
      } else {
        const {r,m,side}=dndState.hoverTarget;
        const el=document.querySelector(`#treeScroll .tree-slot[data-r="${r}"][data-m="${m}"][data-side="${side}"]`);
        if(el) el.classList.remove('drop-hover');
      }
    }
    dndState.hoverTarget=null;
  }
  function updateDndHover(clientX, clientY){
    if(dndState.mode==='card'){
      // 枠自体の移動: 🗑️ゾーンは対象外。round0の他マッチ全体(カード領域)をヒットテストする
      dndState.hoverIsUnassign=false;
      const svgEl=document.querySelector('#treeScroll svg');
      if(!svgEl){ clearHoverTarget(); return; }
      const ctm=svgEl.getScreenCTM();
      if(!ctm){ clearHoverTarget(); return; }
      const pt=svgEl.createSVGPoint(); pt.x=clientX; pt.y=clientY;
      const svgPt=pt.matrixTransform(ctm.inverse());
      let found=null;
      for(const key in treeCardRects){
        const m=+key;
        if(m===dndState.srcM) continue;
        if(!cardMoveEligible(m)) continue;
        const rect=treeCardRects[key];
        if(svgPt.x>=rect.x && svgPt.x<=rect.x+rect.w && svgPt.y>=rect.y && svgPt.y<=rect.y+rect.h){ found={m}; break; }
      }
      if(found){
        if(dndState.hoverTarget && dndState.hoverTarget.m!==found.m) clearHoverTarget();
        dndState.hoverTarget=found;
        const targetEl=document.querySelector(`#treeScroll .tree-card-hoverzone[data-cardhover="${found.m}"]`);
        if(targetEl) targetEl.classList.add('drop-hover');
      } else {
        clearHoverTarget();
      }
      return;
    }
    const uRect=dndUnassignEl.getBoundingClientRect();
    const overUnassign = clientX>=uRect.left && clientX<=uRect.right && clientY>=uRect.top && clientY<=uRect.bottom;
    dndUnassignEl.classList.toggle('drop-hover', overUnassign);
    if(overUnassign){ clearHoverTarget(); dndState.hoverIsUnassign=true; return; }
    dndState.hoverIsUnassign=false;

    const svgEl=document.querySelector('#treeScroll svg');
    if(!svgEl){ clearHoverTarget(); return; }
    const ctm=svgEl.getScreenCTM();
    if(!ctm){ clearHoverTarget(); return; }
    const pt=svgEl.createSVGPoint(); pt.x=clientX; pt.y=clientY;
    const svgPt=pt.matrixTransform(ctm.inverse());

    let found=null;
    for(const key in treeSlotRects){
      const parts=key.split('_'); if(parts.length!==3) continue; // 'bye_i'キーは対象外
      const rNum=+parts[0], mNum=+parts[1], sSide=parts[2];
      if(rNum!==dndState.srcR) continue; // 同ラウンド内のみ
      if(mNum===dndState.srcM && sSide===dndState.srcSide) continue; // 自分自身は除外
      if(!slotDndEligible(rNum, mNum, sSide)) continue;
      const rect=treeSlotRects[key];
      if(svgPt.x>=rect.x && svgPt.x<=rect.x+rect.w && svgPt.y>=rect.y && svgPt.y<=rect.y+rect.h){ found={r:rNum,m:mNum,side:sSide,key}; break; }
    }
    if(found){
      if(dndState.hoverTarget && dndState.hoverTarget.key!==found.key) clearHoverTarget();
      dndState.hoverTarget=found;
      const targetEl=document.querySelector(`#treeScroll .tree-slot[data-r="${found.r}"][data-m="${found.m}"][data-side="${found.side}"]`);
      if(targetEl) targetEl.classList.add('drop-hover');
    } else {
      clearHoverTarget();
    }
  }
  function unassignSlot(r,m,side){
    const match=state.matches[r][m];
    if(match.bye){ match.a=null; match.winner=null; if(state.matches[r+1]) AtsuCup.propagateWinnerDownstream(r,m,null); }
    else if(side==='a'){ match.a=null; } else { match.b=null; }
  }
  function swapSlots(r,m1,s1,m2,s2){
    const match1=state.matches[r][m1], match2=state.matches[r][m2];
    const name1 = s1==='a'?match1.a:match1.b, name2 = s2==='a'?match2.a:match2.b;
    if(r===0){
      if(s1==='a') match1.a=name2; else match1.b=name2;
      if(s2==='a') match2.a=name1; else match2.b=name1;
    } else {
      const src1 = s1==='a'?match1.aSrc:match1.bSrc, src2 = s2==='a'?match2.aSrc:match2.bSrc;
      if(s1==='a'){ match1.a=name2; match1.aSrc=src2; } else { match1.b=name2; match1.bSrc=src2; }
      if(s2==='a'){ match2.a=name1; match2.aSrc=src1; } else { match2.b=name1; match2.bSrc=src1; }
    }
    // シード枠が絡む場合はwinnerを保持者(a)に同期し、2回戦以降が既にあれば追従させる
    [[m1,s1,match1],[m2,s2,match2]].forEach(([mm,ss,mt])=>{
      if(r===0 && mt.bye && ss==='a'){
        mt.winner = mt.a;
        if(state.matches[1]) AtsuCup.propagateWinnerDownstream(0, mm, mt.a);
      }
    });
  }
  // シード枠(枠自体)の位置を丸ごと入れ替える。名前だけでなくbye/winner/videoごとカード全体を交換する。
  // 2回戦以降が組まれるとaSrc/bSrcの対応関係が実体とズレるため、wireTreeCardDndの発火条件
  // (state.matches.length===1)によって、この操作自体が1回戦のみに限定されている
  function swapWholeCards(m1,m2){
    const round0=state.matches[0];
    const tmp=round0[m1]; round0[m1]=round0[m2]; round0[m2]=tmp;
  }
  // シード同士をドラッグで組み合わせて1回戦の対戦にする。ドロップ先の枠に両者の対戦を作り(自動勝利
  // ではなく決着待ちの通常対戦にする)、ドラッグ元だった枠は空き枠(a/b両方null、タップで選べる通常枠)にする
  function mergeSeedsIntoMatch(srcM, tgtM){
    const round0=state.matches[0];
    const src=round0[srcM], tgt=round0[tgtM];
    round0[tgtM] = { a:tgt.a, b:src.a, winner:null, loser:null, video:'', bye:false };
    round0[srcM] = { a:null, b:null, winner:null, loser:null, video:'', bye:false };
  }
  // 「タップで選ぶ」の通常枠を、シード(不戦勝)枠に変更する。holderNameがあれば自動的に
  // その人を保持者(自動勝利)にする、nullなら保持者なしの空シードにする(2026-07-27追加。
  // 保持者なしの空シードを恒久的に許容する仕様のため、round1HasEmpty()もシード枠は
  // 保持者の有無を問わず対象外になっている)。飛び込み利用で対戦相手が見つからず枠が
  // 空いたまま先へ進めない、というケースに対応するための機能
  function convertCardToSeed(m, holderName){
    const round0 = state.matches[0];
    round0[m] = { a: holderName, b: null, winner: holderName, loser: null, video: '', bye: true };
    if(holderName && state.matches[1]) AtsuCup.propagateWinnerDownstream(0, m, holderName);
    AtsuCup.persist();
  }
  function moveCard(srcM, tgtM){
    const srcMatch=state.matches[0][srcM], tgtMatch=state.matches[0][tgtM];
    if(srcMatch.bye && tgtMatch.bye && srcMatch.a!==null && tgtMatch.a!==null){ mergeSeedsIntoMatch(srcM, tgtM); }
    else { swapWholeCards(srcM, tgtM); }
  }
  function commitDnd(){
    if(dndState.mode==='card'){
      if(dndState.hoverTarget){ moveCard(dndState.srcM, dndState.hoverTarget.m); }
      else { return; }
      AtsuCup.persist();
      renderTree(); renderExtras();
      return;
    }
    const {srcR,srcM,srcSide,hoverTarget,hoverIsUnassign}=dndState;
    if(hoverIsUnassign){ unassignSlot(srcR,srcM,srcSide); }
    else if(hoverTarget){ swapSlots(srcR,srcM,srcSide,hoverTarget.m,hoverTarget.side); }
    else { return; }
    AtsuCup.persist();
    renderTree(); renderExtras();
  }
  function cleanupDnd(){
    if(dndState){
      dndState.el.removeEventListener('pointermove', onDndPointerMove);
      dndState.el.removeEventListener('pointerup', onDndPointerUp);
      dndState.el.removeEventListener('pointercancel', onDndPointerCancel);
    }
    if(dndGhostEl) dndGhostEl.style.display='none';
    if(dndUnassignEl){ dndUnassignEl.classList.remove('active'); dndUnassignEl.classList.remove('drop-hover'); }
    document.querySelectorAll('#treeScroll .tree-slot.dragging, #treeScroll .tree-slot.drop-hover').forEach(el=>{ el.classList.remove('dragging'); el.classList.remove('drop-hover'); });
    document.querySelectorAll('#treeScroll .tree-card-drag.dragging, #treeScroll .tree-card-hoverzone.drop-hover').forEach(el=>{ el.classList.remove('dragging'); el.classList.remove('drop-hover'); });
    dndState=null;
  }
  function onDndPointerUp(ev){
    if(!dndState || ev.pointerId!==dndState.pointerId) return;
    const wasDragging=dndState.dragging;
    if(wasDragging){ commitDnd(); dndJustDragged=true; setTimeout(()=>{ dndJustDragged=false; }, 0); }
    cleanupDnd();
  }
  function onDndPointerCancel(ev){
    if(!dndState || ev.pointerId!==dndState.pointerId) return;
    cleanupDnd();
  }

  /* ---- タップでの移動・入れ替え(ドラッグが使えない端末向け。結果はD&Dと同じ) ----
     1回目のタップで動かす枠を選び、2回目のタップで移動先を決める。
     名前の枠を選ぶと名前の入れ替え、「シード」の破線枠を選ぶと枠自体の移動になる */
  let tapSel=null, tapBarEl=null;
  function ensureTapBar(){
    if(tapBarEl) return;
    tapBarEl=document.createElement('div'); tapBarEl.className='tap-move-bar';
    tapBarEl.innerHTML='<span class="tm-msg"></span><button type="button" class="btn btn-ghost" data-act="clear">🗑️ 枠を空にする</button><button type="button" class="btn btn-ghost" data-act="cancel">やめる</button>';
    tapBarEl.querySelector('[data-act="cancel"]').addEventListener('click', clearTapSel);
    tapBarEl.querySelector('[data-act="clear"]').addEventListener('click', ()=>{
      if(!tapSel || tapSel.mode!=='name') return;
      const {r,m,side}=tapSel;
      if(tapSelValid()){ unassignSlot(r,m,side); AtsuCup.persist(); }
      renderTree(); renderExtras();
    });
    document.body.appendChild(tapBarEl);
  }
  function clearTapSel(){
    tapSel=null;
    if(tapBarEl) tapBarEl.classList.remove('active');
    document.querySelectorAll('#treeScroll .tap-selected, #treeScroll .tap-target').forEach(el=> el.classList.remove('tap-selected','tap-target'));
  }
  // 選んでから確定するまでの間に、同期などで枠の中身が変わっていないか
  function tapSelValid(){
    if(tapSel.mode==='card') return state.matches.length===1 && cardMoveEligible(tapSel.m);
    const {r,m,side,name}=tapSel;
    return slotDndEligible(r,m,side) && state.matches[r][m][side]===name;
  }
  function selectTap(sel, el){
    clearTapSel(); ensureTapBar();
    tapSel=sel;
    el.classList.add('tap-selected');
    document.querySelectorAll('#treeScroll .tree-slot').forEach(o=>{ if(o!==el && tapTargetOf(o)) o.classList.add('tap-target'); });
    tapBarEl.querySelector('.tm-msg').textContent = sel.mode==='card' ? '「シード枠」の移動先をタップ' : `「${sel.name}」の移動先をタップ`;
    tapBarEl.querySelector('[data-act="clear"]').style.display = sel.mode==='card' ? 'none' : '';
    tapBarEl.classList.add('active');
  }
  // 選択中の枠の移動先として、タップされた枠が有効ならその位置を返す(D&Dのヒットテストと同じ条件)
  function tapTargetOf(el){
    if(tapSel.mode==='card'){
      const m=+(el.dataset.cardm!==undefined ? el.dataset.cardm : el.dataset.m);
      if(el.dataset.side && +el.dataset.r!==0) return null;
      return m!==tapSel.m && cardMoveEligible(m) ? {m} : null;
    }
    if(!el.dataset.side || +el.dataset.r!==tapSel.r) return null;
    const m=+el.dataset.m, side=el.dataset.side;
    if(m===tapSel.m && side===tapSel.side) return null;
    return slotDndEligible(tapSel.r, m, side) ? {m,side} : null;
  }
  function onSlotTap(el){
    if(tapSel){
      if(el.classList.contains('tap-selected')){ clearTapSel(); return; }
      const target=tapTargetOf(el);
      if(target){
        if(tapSelValid()){
          if(tapSel.mode==='card') moveCard(tapSel.m, target.m);
          else swapSlots(tapSel.r, tapSel.m, tapSel.side, target.m, target.side);
          AtsuCup.persist();
        }
        renderTree(); renderExtras();
        return;
      }
      clearTapSel(); // 移動先にできない枠をタップした場合は、選択をやめて通常のタップとして扱う
    }
    if(el.classList.contains('tree-slot-tap')){ openSlotPicker(+el.dataset.m, el.dataset.side); return; }
    if(el.dataset.dnd==='1'){
      const r=+el.dataset.r, m=+el.dataset.m, side=el.dataset.side, name=state.matches[r][m][side];
      if(name) selectTap({ mode:'name', r, m, side, name }, el);
      return;
    }
    if(el.classList.contains('tree-card-drag')) selectTap({ mode:'card', m:+el.dataset.cardm }, el);
  }

  let pendingChallengerM=null;
  function startAddChallenger(m){
    WalkinModal.open({
      excludeNames: (function(){ const s=new Set(); state.matches.forEach(round=>round.forEach(x=>{ if(x.a)s.add(x.a); if(x.b)s.add(x.b); })); return [...s]; })(),
      onPick: (name)=>{
        if(AtsuCup.hasDownstreamProgress(0)){
          pendingChallengerM={m,name};
          const area=document.getElementById('advanceArea');
          area.innerHTML=`<div class="advance-warn">この先のラウンドに進んだ対戦があります。途中参加者を入れると、その先の組み合わせはいったんリセットされます。よろしいですか？<div class="row"><button class="btn btn-primary" id="chYes">追加する</button><button class="btn btn-ghost" id="chNo">キャンセル</button></div></div>`;
          document.getElementById('chYes').addEventListener('click', ()=>{ AtsuCup.addChallengerToBye(0, pendingChallengerM.m, pendingChallengerM.name); const n=pendingChallengerM.name; pendingChallengerM=null; renderTree(); renderExtras(); askMonsterForNewcomer(n); });
          document.getElementById('chNo').addEventListener('click', ()=>{ pendingChallengerM=null; renderExtras(); });
        } else {
          AtsuCup.addChallengerToBye(0, m, name); renderTree(); renderExtras(); askMonsterForNewcomer(name);
        }
      }
    });
  }
  // 途中参加で入った人のモンスターを、その場で続けて選べるようにする。
  // 閉じた(選ばなかった)場合は未設定のまま進み、後から「参加者とモンスター」で直せる。
  // モンスターマスタが空の環境では出さない(選択肢の無いモーダルを見せない)
  function askMonsterForNewcomer(name){
    if(readOnly) return;
    if(!AtsuCup.selectableMonsters().length) return;
    openMonsterPicker(name);
  }

  async function saveBracketImg(){
    const svgStr=buildTreeSVG(); const blob=new Blob([svgStr],{type:'image/svg+xml;charset=utf-8'}); const url=URL.createObjectURL(blob);
    try{ const img=new Image(); await new Promise((res,rej)=>{ img.onload=res; img.onerror=rej; img.src=url; }); const canvas=document.createElement('canvas'); canvas.width=img.width; canvas.height=img.height; canvas.getContext('2d').drawImage(img,0,0);
      const cur=state.tournamentMeta; const nameForFile=(cur&&cur.title)?cur.title.replace(/[^\w぀-ヿ一-鿿]/g,''):'tournament'; const link=document.createElement('a'); link.download=`atsucup_bracket_${nameForFile}.png`; link.href=canvas.toDataURL('image/png'); link.click();
    }finally{ URL.revokeObjectURL(url); }
  }
  function findNextMatch(){
    for(let r=0;r<state.matches.length;r++){ for(let m=0;m<state.matches[r].length;m++){ const x=state.matches[r][m]; if(x.a&&x.b&&!x.winner) return {r,m,match:x}; } }
    // 通常の対戦が残っていなければ、相手が入らないまま決着していない枠(🎫)へ誘導する。
    // ここを拾わないと、その枠が原因で先へ進めない時に「次の対戦へ」が何も案内できなくなる
    for(let r=0;r<state.matches.length;r++){ for(let m=0;m<state.matches[r].length;m++){ const x=state.matches[r][m]; if(!x.winner && pickableCard(r,m)==='seedOnly') return {r,m,match:x}; } }
    if(state.thirdPlaceMatch&&!state.thirdPlaceMatch.winner&&state.thirdPlaceMatch.a&&state.thirdPlaceMatch.b) return {r:'third',m:0,match:state.thirdPlaceMatch};
    return null;
  }
  function pick(r,m,side){ if(r==='third'){ AtsuCup.pickThirdPlaceWinner(side); } else { AtsuCup.pickWinner(r,m,side); } renderTree(); renderExtras(); renderLiveHeader(); }
  function pickAsSeed(r,m,side){ AtsuCup.pickWinnerAsSeed(r,m,side); renderTree(); renderExtras(); renderLiveHeader(); }
  function openMatchPickModal(r,m){
    // 3位決定戦は state.matches の外(state.thirdPlaceMatch)にあるので取得元を分ける。
    // 名前の直タップで勝敗が入れ替わる誤操作を防ぐため、対戦表と同じモーダル方式に統一した(2026-07-28)
    const match = (r==='third') ? state.thirdPlaceMatch : (state.matches[r] && state.matches[r][m]);
    if(!match) return;
    if(r!=='third' && !pickableCard(r,m)) return; // 対戦表の⚔️/🎫ボタンと同じ判定で入口をそろえる
    // 片側だけ埋まっているカード(相手が永久に入らない枠)。この場合はA/Bの勝敗選択が意味を持たない
    // (3位決定戦はmaybeCreateThirdPlaceが両者の敗者が揃った時にしか作らないので常にnullになる)
    const soloSide = (match.a && match.b) ? null : (match.a ? 'a' : (match.b ? 'b' : null));
    if(!match.a && !match.b) return;
    const recMap=AtsuCup.recMapOf();
    ensureMatchModal();
    document.getElementById('modalMatchTitle').textContent =
      (r==='third') ? '🥉 3位決定戦' : AtsuCup.roundLabel(state.matches[r].length);
    const hintEl=document.getElementById('modalPickHint'), rowEl=document.getElementById('modalPickRow');
    const btnA=document.getElementById('modalPickA'), btnB=document.getElementById('modalPickB');
    // ⚠️ モーダル要素は使い回すため、通常モード側で表示状態を必ず元に戻すこと
    rowEl.style.display = soloSide ? 'none' : 'flex';
    if(soloSide){
      hintEl.textContent = match.winner
        ? `🎫 ${match.winner} の不戦勝で確定しています`
        : 'この枠には対戦相手が入りません。';
    }else{
      hintEl.textContent='勝った方をタップしてください';
      btnA.innerHTML=`<span class="nm">${escapeHtml(match.a)}</span><span>${recMap[match.a]?'📹':'🚫'}</span>`;
      btnB.innerHTML=`<span class="nm">${escapeHtml(match.b)}</span><span>${recMap[match.b]?'📹':'🚫'}</span>`;
      btnA.classList.toggle('winner',match.winner===match.a); btnB.classList.toggle('winner',match.winner===match.b);
      btnA.onclick=()=>{ pick(r,m,'a'); closeMatchModal(); }; btnB.onclick=()=>{ pick(r,m,'b'); closeMatchModal(); };
    }
    const resetBtn=document.getElementById('modalResetBtn');
    resetBtn.style.display = match.winner ? 'block' : 'none';
    resetBtn.onclick=()=>{
      // 3位決定戦は state.matches の外にあるので専用のリセットを使う
      if(r==='third'){ AtsuCup.resetThirdPlaceWinner(); } else { AtsuCup.resetMatchResult(r,m); }
      closeMatchModal(); renderTree(); renderExtras(); renderLiveHeader();
    };
    // 「不戦勝(シード)にする」: 実際に対戦させず片方を勝ち上がらせる(未決着の対戦のみ、3位決定戦は対象外)
    const seedRow=document.getElementById('modalSeedRow');
    const seedA=document.getElementById('modalSeedA'), seedB=document.getElementById('modalSeedB');
    const seedNote=document.getElementById('modalSeedNote');
    if(r!=='third' && !match.winner){
      seedRow.style.display='block';
      if(soloSide){
        // 勝敗行を隠しているので、シード行だけで完結する見た目にする(区切り線と余白を消す)
        seedRow.style.borderTop='none'; seedRow.style.marginTop='0'; seedRow.style.paddingTop='0';
        seedNote.textContent='前のラウンドが空のため、この枠には相手が入りません。不戦勝(シード)として次のラウンドへ進めます。';
        seedA.textContent=`🎫 ${truncate(match[soloSide],10)}の不戦勝で確定`;
        seedA.onclick=()=>{ pickAsSeed(r,m,soloSide); closeMatchModal(); };
        seedB.style.display='none';
      }else{
        seedRow.style.borderTop=''; seedRow.style.marginTop=''; seedRow.style.paddingTop='';
        seedNote.textContent='対戦せずに、不戦勝(シード)として進める場合:';
        seedB.style.display='';
        seedA.textContent=`🎫 ${truncate(match.a,10)}をシードにする`; seedB.textContent=`🎫 ${truncate(match.b,10)}をシードにする`;
        seedA.onclick=()=>{ pickAsSeed(r,m,'a'); closeMatchModal(); }; seedB.onclick=()=>{ pickAsSeed(r,m,'b'); closeMatchModal(); };
      }
    }else{
      seedRow.style.display='none';
    }
    document.getElementById('matchPickModal').style.display='flex';
  }
  let matchModalEl=null;
  function ensureMatchModal(){
    if(matchModalEl) return;
    matchModalEl=document.createElement('div'); matchModalEl.className='match-pick-modal'; matchModalEl.id='matchPickModal'; matchModalEl.style.display='none';
    matchModalEl.innerHTML=`<div class="match-pick-modal-backdrop" id="matchPickModalBackdrop"></div><div class="match-pick-modal-card"><div class="match-pick-modal-title" id="modalMatchTitle"></div><p class="hint" id="modalPickHint" style="margin-top:0; text-align:center;">勝った方をタップしてください</p><div class="match-pick-modal-row" id="modalPickRow"><button type="button" class="modal-pick-btn" id="modalPickA"></button><span class="vs-label">VS</span><button type="button" class="modal-pick-btn" id="modalPickB"></button></div><div id="modalSeedRow" style="display:none; margin-top:14px; padding-top:12px; border-top:1px solid var(--line);"><p class="hint" id="modalSeedNote" style="margin:0 0 8px; text-align:center;">対戦せずに、不戦勝(シード)として進める場合:</p><div class="row"><button type="button" class="btn btn-ghost" id="modalSeedA" style="flex:1;"></button><button type="button" class="btn btn-ghost" id="modalSeedB" style="flex:1;"></button></div></div><button type="button" class="btn btn-ghost" id="modalResetBtn" style="width:100%; margin-top:12px; display:none;">勝敗をリセット</button><button type="button" class="btn btn-ghost" id="modalCancelBtn" style="width:100%; margin-top:8px;">キャンセル</button></div>`;
    document.body.appendChild(matchModalEl);
    matchModalEl.querySelector('#matchPickModalBackdrop').addEventListener('click', closeMatchModal);
    matchModalEl.querySelector('#modalCancelBtn').addEventListener('click', closeMatchModal);
  }
  function closeMatchModal(){ if(matchModalEl) matchModalEl.style.display='none'; }
  function jumpToNextMatch(next){
    if(!next) return;
    if(next.r==='third'){ const el=document.getElementById('thirdPlaceCard'); if(el)el.scrollIntoView({behavior:'smooth',block:'center'}); return; }
    const zones=document.querySelectorAll(`#treeScroll .tree-pick[data-r="${next.r}"][data-m="${next.m}"]`); if(!zones.length) return;
    zones[0].scrollIntoView({behavior:'smooth',block:'center',inline:'nearest'}); zones.forEach(z=>{ z.classList.remove('tree-flash'); void z.getBoundingClientRect(); z.classList.add('tree-flash'); });
  }
  // 3位決定戦の名前ボタン(表示専用)。勝敗の入力は⚔️モーダル側で行う。
  // ⚠️ ここをタップ可能にしないこと。以前は名前の直タップで即座に勝者が入れ替わり、
  // 誤操作の原因になっていた(2026-07-28にモーダル方式へ統一)。✏️(名前のインライン編集)も廃止
  function pickBtnHtml(name,winner,recMap){
    const isWinner=winner===name;
    return `<div class="pick-btn ${isWinner?'winner':''}"><span class="pick-main"><span class="nm">${isWinner?'<span class="winner-star" aria-hidden="true">★</span> ':''}${escapeHtml(name)}</span><span>${recMap[name]?'📹':'🚫'}</span></span></div>`;
  }
  function swappedMatchIndices(r){
    if(r===0) return new Set(); const cur=state.matches[r]; if(!cur) return new Set(); const swapped=new Set();
    cur.forEach((m,i)=>{ if(m.aSrc===undefined) return; if(m.aSrc!==2*i||m.bSrc!==2*i+1) swapped.add(i); }); return swapped;
  }
  function renderExtras(){
    const recMap=AtsuCup.recMapOf();
    // 1回戦の枠がまだ埋まりきっていない間は、進行・警告・優勝などのUIを出さない
    if(round1HasEmpty()){
      document.getElementById('advanceArea').innerHTML='';
      document.getElementById('jumpRow').style.display='none';
      // 何も出ないと「ボタンが消えた」ようにしか見えないため、理由だけは必ず伝える。
      // 終了済み(readOnly)では埋める操作自体ができないので出さない
      // (シード枠は対象外。埋まっていないのは通常枠のa/bだけ)
      const emptySlots = state.matches[0].filter(m=> !m.bye && (m.a===null || m.b===null)).length;
      document.getElementById('noticeArea').innerHTML = readOnly ? '' :
        `<div class="warn-box">⚠️ 1回戦に空いている通常枠が${emptySlots}枠あります。枠をタップして埋めるか、シード枠に変更すると進行できます。</div>`;
      document.getElementById('thirdPlaceArea').innerHTML='';
      // ⚠️ championAreaはここでクリアしないこと(renderResultBoxの担当。クリアすると
      // 組み合わせが埋まらないまま終了した大会でリザルトが消える)
      return;
    }
    // 次のラウンドへ進む(readOnly中は進行操作を出さない)
    // ⚠️ 末尾ラウンド固定にしないこと(理由はadvanceTargetRoundのコメント参照)
    const advanceArea=document.getElementById('advanceArea'); const lastR=advanceTargetRound(); const lastRound=lastR>=0?state.matches[lastR]:null;
    if(readOnly){ advanceArea.innerHTML=''; }
    else if(lastRound && lastRound.length>1){
      const nextLabel=AtsuCup.roundLabel(lastRound.length/2);
      advanceArea.innerHTML=`<button class="btn btn-gold" id="advanceRoundBtn" style="width:100%; margin-top:10px;">▶ ${escapeHtml(nextLabel)}へ進む</button><div id="advanceConfirm"></div>`;
      const doAdvance=()=>{ AtsuCup.advanceRound(lastR); renderTree(); renderExtras(); };
      document.getElementById('advanceRoundBtn').onclick=()=>{
        const undecided=lastRound.filter(m=>m.a&&m.b&&!m.winner).length;
        // 相手が永久に入らない片側だけの枠も数える。放置したまま進むと次のラウンドが
        // 「？？？」のまま埋まらず、そこから先へ進めなくなるため(2026-07-27に実際に発生)
        const soloPending=lastRound.filter((m,i)=> !m.winner && pickableCard(lastR,i)==='seedOnly').length;
        // advanceRoundはslice(0,r+1)で下流を作り直すため3位決定戦・優勝がクリアされる。
        // 空の残骸ラウンドを読み飛ばして戻った場合、通常はそれらも存在しないはずだが、
        // 旧データ・同期経由の不整合で残っていることがあるので、その時だけ事前に知らせる
        const rebuilt = lastR < state.matches.length-1;
        const dropsRecord = rebuilt && !!(state.thirdPlaceMatch || state.winnerName);
        if(undecided>0 || soloPending>0 || dropsRecord){
          // 「〜件ありますが、」と繋がる件数の列挙と、独立した注意文を分けて組み立てる
          const counts=[];
          if(undecided>0) counts.push(`終了していない対戦が${undecided}件`);
          if(soloPending>0) counts.push(`相手が入らないまま決着していない枠が${soloPending}件(🎫で不戦勝にできます)`);
          const head = counts.length ? `${counts.join('、')}ありますが、` : '';
          const note = dropsRecord ? '⚠️ 3位決定戦・優勝の記録は作り直しになります。' : '';
          document.getElementById('advanceConfirm').innerHTML=`<div class="advance-warn">${note}${head}${escapeHtml(nextLabel)}を始めますか？(未決着カードの勝者は決まり次第この先の枠に自動で入ります)<div class="row"><button class="btn btn-primary" id="advanceYesBtn">進む</button><button class="btn btn-ghost" id="advanceNoBtn">キャンセル</button></div></div>`;
          document.getElementById('advanceYesBtn').onclick=doAdvance;
          document.getElementById('advanceNoBtn').onclick=()=>{ document.getElementById('advanceConfirm').innerHTML=''; };
        } else { doAdvance(); }
      };
    } else { advanceArea.innerHTML=''; }

    const next=findNextMatch(); const jumpRow=document.getElementById('jumpRow');
    if(next){ jumpRow.style.display='block'; document.getElementById('jumpNextBtn').onclick=()=>jumpToNextMatch(next); } else { jumpRow.style.display='none'; }

    let noticeHtml=''; const forced=AtsuCup.forcedPairsList();
    if(forced.length){ noticeHtml+=`<div class="warn-box">⚠️ 撮影OKの人が足りず、以下は撮影不可同士の対戦になっています:<br>`+forced.map(f=>`・${AtsuCup.roundLabel(state.matches[f.r].length)}: ${escapeHtml(f.a)} vs ${escapeHtml(f.b)}`).join('<br>')+`</div>`; }
    const swapNotes=[]; state.matches.forEach((round,r)=>{ swappedMatchIndices(r).forEach(i=>{ swapNotes.push(`・${AtsuCup.roundLabel(round.length)}: ${escapeHtml(round[i].a)} vs ${escapeHtml(round[i].b)}`); }); });
    if(swapNotes.length){ noticeHtml+=`<div class="swap-note">🔀 撮影不可の人が重ならないよう、以下の組み合わせを入れ替えました:<br>${swapNotes.join('<br>')}</div>`; }
    // 枠に入っていないエントリー者がいても進行はブロックしない仕様(2026-07-27)。
    // バグではなく意図した状態であることが分かるよう、情報として表示するのみ
    const unplacedCount = unplacedEntrants().length;
    if(unplacedCount>0){ noticeHtml+=`<p class="hint" style="margin:6px 0 0;">ℹ️ 枠に入っていないエントリー者: ${unplacedCount}人</p>`; }
    document.getElementById('noticeArea').innerHTML=noticeHtml;

    const thirdArea=document.getElementById('thirdPlaceArea');
    if(state.thirdPlaceMatch){
      const tp=state.thirdPlaceMatch;
      // 勝敗の入力は対戦表と同じ⚔️モーダルに揃える(名前の直タップでは入れ替わらない)。
      // ⚠️ #thirdPlaceCard の id は jumpToNextMatch のスクロール先なので必ず残すこと
      const pickBtn = readOnly ? '' :
        `<button type="button" class="btn btn-ghost" id="thirdPickBtn" style="width:100%; margin-top:10px;">⚔️ ${tp.winner?'勝敗を修正':'勝敗を入力'}</button>`;
      thirdArea.innerHTML=`<h3 class="section-title" style="margin-top:16px;">🥉 3位決定戦</h3><div class="video-card" id="thirdPlaceCard"><div class="match-pick-row">${pickBtnHtml(tp.a,tp.winner,recMap)}<span class="vs-label">VS</span>${pickBtnHtml(tp.b,tp.winner,recMap)}</div>${pickBtn}</div>`;
      const tpBtn = document.getElementById('thirdPickBtn');
      if(tpBtn) tpBtn.addEventListener('click', ()=> openMatchPickModal('third',0));
    } else { thirdArea.innerHTML=''; }

    // ⚠️ リザルト(championArea)はここでは触らない。renderExtrasは冒頭のround1HasEmptyで
    // 早期returnするため、ここに置くと組み合わせが埋まらないまま終了した大会でリザルトが消える。
    // 描画はrenderResultBox()がrenderBracketから直接行う
  }

  // pick-btn の CSS(3位決定戦で使用)を注入
  (function ensurePickBtnStyle(){
    const s=document.createElement('style');
    s.textContent=`.match-pick-row{display:flex; flex-direction:column; gap:6px;}
      .pick-btn{display:flex; align-items:center; gap:6px; min-width:0; background:#fffdf7; border:1px solid var(--stone-beige); border-radius:10px; color:var(--fantasy-text); font-weight:700; font-size:16px; padding:4px;}
      /* ⚠️ cursor:pointer や :active を付けないこと。3位決定戦の名前は表示専用で、
         勝敗の入力は⚔️モーダル側。押せそうに見えると誤タップを誘発する(2026-07-28) */
      .pick-main{flex:1; display:flex; align-items:center; gap:10px; min-width:0; padding:9px 8px; border-radius:8px;}
      .pick-btn span.nm{flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;}
      .pick-btn.winner{ background:linear-gradient(90deg,#fff2b8,#fffaf0); border-color:var(--antique-gold); color:var(--dark-cocoa); font-weight:900; }`;
    document.head.appendChild(s);
  })();

  render();
  // data/*.json(GitHub側=正)の取り込みが終わったら描き直す
  // ⚠️ 初めて開いた端末では、冒頭のsetActiveの時点で大会がまだ無く、プールが'guest'に決まってしまう。
  //    取り込み後に選び直さないと「大会が見つかりません」のままになる(2026-12-30修正)
  AtsuCup.ready.then(()=>{ if(!AtsuCup.activeT()) AtsuCup.setActive(id); render(); });
  // 🔴 roleはpingの応答でしか分からない。AtsuCup.isAdmin()はGasDB.getRole()
  //    (sessionStorageのキャッシュ)を見るだけなので、ensureRole()を一度も呼ばないと
  //    **adminでも常にfalseになり、🗑️削除ボタンが誰にも出なくなる**。
  //    未確定の間は安全側(非admin扱い)で描画し、確定してから描き直す
  const resolveRole = ()=>{
    if(typeof GasDB !== 'undefined' && GasDB.canWrite()) GasDB.ensureRole().then(()=> render());
  };
  resolveRole();
  // ログイン状態が変わったら(このタブ内で)、プール跨ぎガードや候補ロースターが変わるので描き直す
  if(typeof GoogleAuth !== 'undefined') GoogleAuth.onStateChange(()=>{ resolveRole(); render(); });
})();
