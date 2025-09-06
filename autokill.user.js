// ==UserScript==
// @name         FB KillSwitch • v2.8.3 (RU + индикаторы + learn + batch-off)
// @namespace    fb.killswitch.panel
// @version      2.8.4.1
// @updateURL    https://raw.githubusercontent.com/timurvolgaevent/killswitch/main/autokill.user.js
// @downloadURL  https://raw.githubusercontent.com/timurvolgaevent/killswitch/main/autokill.user.js
// @description  Быстрый refresh без дублей, Auto-Kill после подтверждённой перерисовки. Компактная RU-панель, выбор кнопки на странице, батч-выключение, верификация кликов и ротация логов.
// @match        https://www.facebook.com/adsmanager/*
// @match        https://business.facebook.com/adsmanager/*
// @match        https://adsmanager.facebook.com/adsmanager/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==
(function () {
  'use strict';

  /* ╭──────────────────────── Конфиг ────────────────────────╮ */
  const STORE_KEY = 'fb_killswitch_cfg_v283';
  const DEFAULT_REFRESH_SELECTOR =
    'button[aria-label*="Refresh table data"], [aria-label*="Обновить данные таблицы"], [aria-label*="Обновить таблицу"], [data-tooltip-content*="Refresh table data"], [data-tooltip-content*="Обновить данные таблицы"], [aria-label*="Güncelle"], [data-tooltip-content*="Güncelle"], [aria-label*="Aggiorna"], [data-tooltip-content*="Aggiorna"]';

  const DEF = {
    ver: 8,
    // поведение
    autoKillOnLoadPage: false,
    autoKillAfterXHR:   false,
    autoRefresh:        false,
    refreshMode:        'xhr',   // 'xhr' | 'page'
    refreshSec:         120,
    refreshSelector:    DEFAULT_REFRESH_SELECTOR,

    // безопасность/фильтры
    cooldownSec:        3600,    // не трогать один и тот же адсет чаще, чем раз в N сек
    safeLimit:          50,      // максимум выключений за проход (0 = без лимита)
    includeRegex:       '',
    excludeRegex:       '',
    dryRun:             false,
    sweepMode:          'visible'// 'visible' | 'scroll'
  };
  const CFG = migrate(load(STORE_KEY), DEF); save(STORE_KEY, CFG);

  /* ╭──────────────────────── Базовые селекторы/утилиты ─────╮ */
  const Q_ALL_TOGGLES = 'input[role="switch"][aria-label]';
  const ROW_SEL='div._3pzj', CELL_SEL='div._4lg0';
  const $ = (id)=>document.getElementById(id);
  const sleep = (ms)=>new Promise(r=>setTimeout(r,ms));
  const clamp = (v,min,max)=>Number.isNaN(v)?min:Math.min(max,Math.max(min,v));
  const esc = s=>String(s).replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));

  /* ╭──────────────────────── Состояние ─────────────────────╮ */
  const state={
    refreshTimer:null, refreshLeft:CFG.refreshSec,
    processed:load('fb_killswitch_processed_v28')||{},
    compiled:{ include:[], exclude:[] },
    refreshInFlight:false,
    lastRefreshAt:0,
    minGapSec:3
  };
  compileRegexes();

  /* ╭──────────────────────── Панель (RU) ───────────────────╮ */
  const hud = document.createElement('div');
  hud.innerHTML = `
  <div class="ks-panel">
    <div class="ks-head">
      <div class="ks-title">KillSwitch 2.8.3</div>
      <div class="ks-ind">
        <span id="ind_mode"   class="ks-badge ks-mute">Режим: —</span>
        <span id="ind_auto"   class="ks-badge ks-mute">Автообновление: выкл</span>
        <span id="ind_state"  class="ks-badge ks-mute">Состояние: ожидание</span>
        <span id="ind_next"   class="ks-badge ks-mute">Следующее: —</span>
        <span id="ind_last"   class="ks-badge ks-mute">Последнее: —</span>
      </div>
    </div>

    <div class="ks-row">
      <button id="ks_kill" class="ks-btn ks-danger">Выключить все включённые (на странице)</button>
      <label class="ks-chk"><input type="checkbox" id="ks_auto_kill_page"> Авто-выключение при загрузке страницы</label>
      <label class="ks-chk"><input type="checkbox" id="ks_auto_kill_xhr"> Авто-выключение после XHR</label>
      <label class="ks-chk"><input type="checkbox" id="ks_dry"> Тестовый режим (без кликов)</label>
    </div>

    <div class="ks-row">
      <div class="ks-block">
        <div class="ks-label">Способ обновления</div>
        <label class="ks-chk"><input type="radio" name="ks_mode" value="xhr"> Клик «Обновить таблицу» (XHR)</label>
        <label class="ks-chк"><input type="radio" name="ks_mode" value="page"> Полная перезагрузка страницы</label>
      </div>
      <div class="ks-block">
        <div class="ks-label">Автообновление</div>
        <label class="ks-chк"><input type="checkbox" id="ks_auto_refresh"> Включить автообновление</label>
        <div class="ks-inline">Интервал (сек): <input type="number" id="ks_refresh_sec" min="5" step="5" class="ks-num" value="${CFG.refreshSec}"></div>
        <div class="ks-inline">Обратный отсчёт: <b id="ks_countdown">—</b></div>
      </div>
    </div>

    <div class="ks-row">
      <div class="ks-block ks-wide">
        <div class="ks-label">Кнопка «Обновить таблицу» — CSS-селектор</div>
        <input type="text" id="ks_refresh_selector" class="ks-text" value="${esc(CFG.refreshSelector)}" placeholder="${DEFAULT_REFRESH_SELECTOR}">
        <div class="ks-actions">
          <button id="ks_test_refresh" class="ks-btn">Тест XHR</button>
          <button id="ks_learn" class="ks-btn">Выбрать кнопку на странице</button>
          <button id="ks_open_logs" class="ks-btn">Открыть логи</button>
          <button id="ks_export_logs" class="ks-btn">Скачать логи</button>
        </div>
      </div>
    </div>

    <div class="ks-row">
      <div class="ks-block">
        <div class="ks-label">Режим обхода таблицы</div>
        <select id="ks_sweep" class="ks-num">
          <option value="visible">Только видимые строки</option>
          <option value="scroll">Со скроллом по таблице</option>
        </select>
      </div>
      <div class="ks-block">
        <div class="ks-label">Безопасность</div>
        <div class="ks-inline">Кулдаун (сек): <input type="number" id="ks_cool" min="0" step="5" class="ks-num" value="${CFG.cooldownSec}"></div>
        <div class="ks-inline">Safe-limit: <input type="number" id="ks_safe" min="0" step="1" class="ks-num" value="${CFG.safeLimit}"></div>
      </div>
      <div class="ks-block ks-wide">
        <div class="ks-label">Фильтры по названию адсета (RegExp)</div>
        <div class="ks-inline" style="gap:6px;display:flex;flex-wrap:wrap">
          <span>Включить (include):</span>
          <input type="text" id="ks_inc" class="ks-text" placeholder="(?i)prospect;brand" value="${esc(CFG.includeRegex)}">
          <span>Исключить (exclude):</span>
          <input type="text" id="ks_exc" class="ks-text" placeholder="(?i)test;retarget" value="${esc(CFG.excludeRegex)}">
        </div>
      </div>
    </div>

    <div class="ks-log" id="ks_log"></div>
    <div class="ks-foot">Alt+X — Выключить • Alt+R — Обновить • Alt+L — Логи</div>
  </div>
  `;
  document.body.appendChild(hud);
  injectStyles();

  /* ── ссылки на элементы */
  const el = {
    kill: $('ks_kill'),
    autoKillPage: $('ks_auto_kill_page'),
    autoKillXHR:  $('ks_auto_kill_xhr'),
    dry:          $('ks_dry'),
    autoRef:      $('ks_auto_refresh'),
    refSec:       $('ks_refresh_sec'),
    countdown:    $('ks_countdown'),
    refSel:       $('ks_refresh_selector'),
    test:         $('ks_test_refresh'),
    learn:        $('ks_learn'),
    openLogs:     $('ks_open_logs'),
    export:       $('ks_export_logs'),
    cool:         $('ks_cool'),
    safe:         $('ks_safe'),
    inc:          $('ks_inc'),
    exc:          $('ks_exc'),
    sweep:        $('ks_sweep'),
    log:          $('ks_log'),
    radiosMode:   Array.from(document.querySelectorAll('input[name="ks_mode"]')),
    ind_mode:     $('ind_mode'),
    ind_auto:     $('ind_auto'),
    ind_state:    $('ind_state'),
    ind_next:     $('ind_next'),
    ind_last:     $('ind_last')
  };

  /* ── применяем конфиг */
  el.autoKillPage.checked = CFG.autoKillOnLoadPage;
  el.autoKillXHR.checked  = CFG.autoKillAfterXHR;
  el.autoRef.checked      = CFG.autoRefresh;
  el.dry.checked          = CFG.dryRun;
  el.sweep.value          = CFG.sweepMode;
  (el.radiosMode.find(r=>r.value===CFG.refreshMode)||el.radiosMode[0]).checked=true;
  updateBadges({boot:true});

  /* ╭──────────────────────── ЛОГИ + индикаторы ────────────╮ */
  function log(msg, level='info'){
    const ts = new Date().toLocaleTimeString();
    const line = document.createElement('div');
    line.className = `ks-line ks-${level}`;
    line.textContent = `[${ts}] ${msg}`;
    el.log.appendChild(line);
    // Ротация логов: держим максимум 800 строк, срезаем до 400
    if (el.log.childElementCount > 800){
      const excess = el.log.childElementCount - 400;
      for (let i=0;i<excess;i++) el.log.removeChild(el.log.firstChild);
    }
    el.log.scrollTop = el.log.scrollHeight;
    (level==='error'?console.error:level==='warn'?console.warn:console.log)(`[KillSwitch] ${msg}`);
  }
  function setBadge(node, text, tone='mute'){
    node.textContent = text;
    node.className = `ks-badge ks-${tone}`;
  }
  function updateBadges({stateText, stateTone, next, last, mode, auto, boot}={}){
    if (mode) setBadge(el.ind_mode, `Режим: ${mode==='xhr'?'XHR-кнопка':'Перезагрузка'}`, 'info');
    if (auto!==undefined) setBadge(el.ind_auto, `Автообновление: ${auto?'включено':'выключено'}`, auto?'ok':'mute');
    if (stateText) setBadge(el.ind_state, `Состояние: ${stateText}`, stateTone||'mute');
    if (next!==undefined) setBadge(el.ind_next, `Следующее: ${next}`, 'info');
    if (last!==undefined) setBadge(el.ind_last, `Последнее: ${last}`, 'info');
    if (boot){
      setBadge(el.ind_mode, `Режим: ${getRefreshMode()==='xhr'?'XHR-кнопка':'Перезагрузка'}`, 'info');
      setBadge(el.ind_auto, `Автообновление: ${CFG.autoRefresh?'включено':'выключено'}`, CFG.autoRefresh?'ok':'mute');
      setBadge(el.ind_state, 'Состояние: ожидание', 'mute');
      setBadge(el.ind_next, 'Следующее: —', 'info');
      setBadge(el.ind_last, 'Последнее: —', 'info');
    }
  }

  /* ╭──────────────────────── Фильтры/кулдаун ───────────────╮ */
  function compileRegexes(){
    const parseList = (s)=> (s||'').split(/[,;]\s*|^\s*$/).filter(Boolean).map(raw=>{
      let body=raw, flags=''; const m=raw.match(/^\(\?([a-z]+)\)/i);
      if (m){ flags=m[1]; body=raw.slice(m[0].length); }
      try { return new RegExp(body, flags); } catch { return null; }
    }).filter(Boolean);
    state.compiled.include = parseList(CFG.includeRegex);
    state.compiled.exclude = parseList(CFG.excludeRegex);
  }
  function passFilters(name){
    for (const rx of state.compiled.exclude) if (rx.test(name)) return {ok:false, reason:`exclude ${rx}`};
    if (state.compiled.include.length>0){
      const hit = state.compiled.include.some(rx => rx.test(name));
      if (!hit) return {ok:false, reason:'not in include'};
    }
    return {ok:true};
  }
  function hashRowKey(row){
    const link=row?.querySelector('a[href*="adset_id="], a[href*="/adset/"]');
    if (link) return link.getAttribute('href').replace(/^[^?]*\?/, '').replace(/[^\w=:/.-]+/g,'').slice(0,256);
    const name=(row?.querySelector(CELL_SEL+':nth-of-type(3)')?.innerText||'').trim();
    return 'name:'+name;
  }
  function withinCooldown(key){
    const last = state.processed[key];
    if (!last) return false;
    const diffSec = (Date.now() - Date.parse(last)) / 1000;
    return diffSec < CFG.cooldownSec;
  }
  function markProcessed(key){
    state.processed[key] = new Date().toISOString();
    save('fb_killswitch_processed_v28', state.processed);
  }

  /* ╭──────────────────────── Батч-выключение ───────────────╮ */
  function safeGetName(row){
    let name='(без имени)';
    if (!row) return name;
    const c=row.querySelectorAll(CELL_SEL);
    if (c[2]) name=(c[2].innerText||'').trim();
    if (!name || name==='(без имени)'){
      const gridRow = row.closest('[role="row"]') || row;
      const cells = gridRow.querySelectorAll('[role="gridcell"]');
      if (cells[2]) name = (cells[2].innerText||'').trim() || name;
    }
    return name;
  }

  async function clickAndVerifyToggle(t){
    const wasOn = t.checked || t.getAttribute('aria-checked')==='true';
    if (!wasOn) return true;
    if (!CFG.dryRun){
      t.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));
      t.click();
      t.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
    }
    const t0 = performance.now();
    while (performance.now()-t0 < 2200){
      const nowOn = t.checked || t.getAttribute('aria-checked')==='true';
      if (!nowOn) return true;
      await sleep(120);
    }
    // одна повторная попытка
    if (!CFG.dryRun){ t.click(); }
    await sleep(200);
    const nowOn = t.checked || t.getAttribute('aria-checked')==='true';
    return !nowOn;
  }

  // Снимаем все видимые «включённые» тумблеры одной волной (с проверкой Safe-limit/кулдауна/фильтров)
  async function killVisibleBatch(){
    const toggles = Array.from(document.querySelectorAll(Q_ALL_TOGGLES));
    const items = [];
    for (const t of toggles){
      const isOn = t.checked || t.getAttribute('aria-checked')==='true';
      if (!isOn || t.disabled) continue;
      const row = t.closest(ROW_SEL) || t.closest('[role="row"]') || t.closest('div');
      const name = safeGetName(row);
      const key  = hashRowKey(row);
      const f = passFilters(name); if (!f.ok) continue;
      if (withinCooldown(key)) continue;
      items.push({t,row,name,key});
    }

    if (items.length===0){ log('Включённых тумблеров на странице не найдено.','info'); return {off:0,total:0}; }

    // применяем Safe-limit
    let plan = items;
    if (CFG.safeLimit>0) plan = items.slice(0, CFG.safeLimit);

    log(`Батч-выключение: найдено включённых=${items.length}. К выключению в этом проходе=${plan.length}${CFG.safeLimit>0?` (Safe-limit=${CFG.safeLimit})`:''}.`);

    // Первая волна кликов — быстро по всем
    if (!CFG.dryRun){
      for (const it of plan){
        it.t.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));
        it.t.click();
        it.t.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
      }
    }

    // Верификация/повтор по каждому
    let turned=0;
    for (const it of plan){
      const ok = await clickAndVerifyToggle(it.t);
      if (ok){
        turned++;
        markProcessed(it.key);
        log(`${CFG.dryRun?'[DRY] ':''}Отключён адсет: "${it.name}"`);
      } else {
        log(`Не удалось подтвердить выключение: "${it.name}" (возможна блокировка/лаг).`, 'warn');
      }
      // лёгкий троттлинг верификации, чтобы не душить UI
      await sleep(40);
    }

    log(`Итог батча: выключено ${turned} из ${plan.length}. Пропущено по кулдауну/фильтрам: ${items.length - plan.length}.`);
    return {off:turned,total:plan.length};
  }

  function findTableScrollContainer(){
    // приоритет — grid
    const grid = document.querySelector('[role="grid"]');
    if (grid && grid.scrollHeight>grid.clientHeight+50) return grid;
    const nodes=Array.from(document.querySelectorAll('div'));
    let best=null,bestScore=0;
    for (const n of nodes){
      const s=getComputedStyle(n);
      if (!/(auto|scroll)/.test(s.overflowY)) continue;
      const score=n.scrollHeight*n.clientWidth;
      if (score>bestScore && n.clientHeight>200){ best=n; bestScore=score; }
    }
    return best;
  }

  async function killSweep(){
    const stats={off:0,total:0};
    if (CFG.sweepMode==='visible'){
      const r = await killVisibleBatch(); stats.off+=r.off; stats.total+=r.total;
    } else {
      const cont=findTableScrollContainer();
      if (!cont){ log('Контейнер таблицы не найден — выключаю только видимые.','warn'); const r=await killVisibleBatch(); stats.off+=r.off; stats.total+=r.total; }
      else {
        const total=cont.scrollHeight, step=Math.max(200,Math.floor(cont.clientHeight*0.85));
        let y=0, passes=0, maxPasses=Math.ceil(total/step)+2;
        log(`Автопрокрутка: высота=${total}, шаг=${step}, проходов≈${maxPasses-1}`);
        while (y<=total+5){
          cont.scrollTo({top:y,behavior:'auto'}); await sleep(250);
          const r = await killVisibleBatch(); stats.off+=r.off; stats.total+=r.total;
          if (CFG.safeLimit>0 && stats.off>=CFG.safeLimit){ log('Достигнут Safe-limit за проход.','warn'); break; }
          y+=step; passes++; if (passes>maxPasses) break;
        }
        cont.scrollTo({top:0,behavior:'auto'});
      }
    }
    log(`Итог прохода: выключено ${stats.off} (план=${stats.total}, Safe-limit=${CFG.safeLimit||'∞'}).`);
  }

  /* ╭──────────────────────── Обновление таблицы ───────────╮ */
  function getRefreshMode(){ const r=el.radiosMode.find(x=>x.checked); return r? r.value : 'xhr'; }
  function findRefreshButton(){
    const sel=(el.refSel.value || DEFAULT_REFRESH_SELECTOR).trim();
    try{ return document.querySelector(sel); }catch{ return null; }
  }
  function clickTableRefresh(){
    const btn=findRefreshButton();
    if (!btn){ log('Кнопка «Обновить таблицу» не найдена по селектору.', 'warn'); return false; }
    btn.scrollIntoView({block:'center',inline:'nearest'});
    btn.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));
    btn.click();
    btn.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
    log('Отправлен клик «Обновить таблицу».');
    return true;
  }
  function tableContainer(){
    const cand = Array.from(document.querySelectorAll('[role="grid"],[data-visualcompletion="ignore-dynamic"]'))
      .filter(n=>n.getBoundingClientRect().height>200);
    return cand[0] || document.body;
  }
  function waitForStableDom(container, quietMs=400, overallMs=4000){
    return new Promise(resolve=>{
      let lastChange = performance.now();
      const obs = new MutationObserver(() => { lastChange = performance.now(); });
      obs.observe(container, { childList:true, subtree:true });
      const timer = setInterval(() => {
        if (performance.now() - lastChange >= quietMs){ clearInterval(timer); obs.disconnect(); resolve(true); }
      }, 100);
      setTimeout(()=>{ clearInterval(timer); obs.disconnect(); resolve(false); }, overallMs);
    });
  }
  function sniffUpdatedLabel(){
    const elx = document.querySelector('[aria-live="polite"], [aria-live="assertive"], [data-testid*="update"], [class*="lastUpdate"], [class*="updated"]');
    if (!elx) return false;
    const t=(elx.innerText||'').toLowerCase();
    return /updated|обновлено|только что/i.test(t);
  }
  async function observeTableRedraw_fast(){
    const cont = tableContainer();
    const readyQuick = await new Promise(resolve=>{
      let done=false;
      const obs=new MutationObserver(muts=>{
        if (done) return;
        const added=muts.some(m=>Array.from(m.addedNodes||[]).some(node =>
          node.nodeType===1 && (node.matches?.(ROW_SEL) || node.querySelector?.(Q_ALL_TOGGLES))
        ));
        if (added){ done=true; obs.disconnect(); resolve(true); }
      });
      obs.observe(cont,{childList:true,subtree:true});
      setTimeout(()=>{ if(!done){ obs.disconnect(); resolve(false); } }, 2000);
    });
    if (readyQuick) return {ready:true, reason:'observer'};
    if (sniffUpdatedLabel()) return {ready:true, reason:'label'};
    const stable = await waitForStableDom(cont, 400, 4000);
    return {ready:stable, reason: stable ? 'stable' : 'timeout'};
  }
  async function refreshAndMaybeKill(){
    const now = Date.now();
    if (state.refreshInFlight){ log('Пропуск: предыдущий цикл ещё идёт.','warn'); return; }
    if ((now - state.lastRefreshAt) < state.minGapSec*1000){
      log(`Пропуск: с прошлого обновления прошло меньше ${state.minGapSec} сек.`, 'warn'); return;
    }
    state.refreshInFlight = true;
    state.lastRefreshAt = now;
    el.test.disabled = true;
    updateBadges({stateText:'обновляю…', stateTone:'prog'});
    try{
      const clicked = clickTableRefresh();
      if (!clicked){ updateBadges({stateText:'кнопка не найдена', stateTone:'warn'}); return; }
      const {ready, reason} = await observeTableRedraw_fast();
      if (ready){
        log(`Таблица готова (${reason}).`);
        updateBadges({stateText:'готово', stateTone:'ok', last:`${new Date().toLocaleTimeString()} (${reason})`});
        if (el.autoKillXHR.checked){
          log('Авто-выключение после XHR: старт.');
          await killSweep();
        }
      } else {
        log('Перерисовка не подтверждена (таймаут).','warn');
        updateBadges({stateText:'таймаут', stateTone:'warn', last:`${new Date().toLocaleTimeString()} (timeout)`});
      }
    } catch (e){
      log(`Ошибка цикла обновления: ${e?.message||e}`, 'error');
      updateBadges({stateText:'ошибка', stateTone:'err', last:`${new Date().toLocaleTimeString()} (error)`});
    } finally {
      state.refreshInFlight = false;
      el.test.disabled = false;
    }
  }

  /* ╭──────────────────────── Таймер автообновления ────────╮ */
  function startRefreshCountdown(){
    stopRefreshCountdown();
    state.refreshLeft = clamp(parseInt(el.refSec.value,10), 5, 3600);
    el.refSec.value = state.refreshLeft;
    updateBadges({mode:getRefreshMode(), auto:true});
    el.countdown.textContent = `${state.refreshLeft} сек`;
    state.refreshTimer = setInterval(async ()=>{
      state.refreshLeft -= 1;
      el.countdown.textContent = `${state.refreshLeft} сек`;
      updateBadges({next:`через ${state.refreshLeft} сек`});
      if (state.refreshLeft<=0){
        if (getRefreshMode()==='xhr'){
          await refreshAndMaybeKill();
          state.refreshLeft = clamp(parseInt(el.refSec.value,10), 5, 3600);
          el.countdown.textContent = `${state.refreshLeft} сек`;
          updateBadges({next:`через ${state.refreshLeft} сек`});
        } else {
          updateBadges({stateText:'перезагружаю страницу…', stateTone:'prog'});
          location.reload();
        }
      }
    }, 1000);
  }
  function stopRefreshCountdown(){
    if (state.refreshTimer) clearInterval(state.refreshTimer);
    state.refreshTimer=null;
    el.countdown.textContent='—';
    updateBadges({auto:false, next:'—'});
  }

  /* ╭──────────────────────── Learn-mode: выбор кнопки ──────╮ */
  let learnMode = null;

  function cssEscAttr(s){ return String(s).replace(/["\\]/g, m => `\\${m}`); }

  function buildRobustSelector(el) {
    if (!el || el === document || el === window) return null;

    // 1) устойчивые атрибуты на самом элементе
    const aria = el.getAttribute('aria-label');
    const tip  = el.getAttribute('data-tooltip-content');
    if (aria) return `[aria-label*="${cssEscAttr(aria)}"]`;
    if (tip)  return `[data-tooltip-content*="${cssEscAttr(tip)}"]`;

    // 2) тип/роль
    const role = el.getAttribute('role');
    const name = el.tagName.toLowerCase();
    if (role === 'button') return `[role="button"]`;
    if (name === 'button')  return 'button';

    // 3) ближайшая кнопка/кнопкоподобный
    const btn = el.closest('button,[role="button"]');
    if (btn) return buildRobustSelector(btn);

    // 4) короткий путь вверх по дереву (на случай нестандартной разметки)
    return shortCssPath(el);
  }

  function shortCssPath(el) {
    const parts = [];
    let node = el;
    for (let i=0; i<4 && node && node.nodeType === 1; i++) {
      const name = node.tagName.toLowerCase();
      if (name === 'html' || name === 'body') break;
      let sel = name;

      const attrs = ['aria-label','data-tooltip-content','data-testid','title'];
      for (const a of attrs) {
        const v = node.getAttribute(a);
        if (v && v.length <= 40) { sel += `[${a}*="${cssEscAttr(v)}"]`; break; }
      }

      const parent = node.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter(n => n.tagName === node.tagName);
        if (siblings.length > 1) {
          const idx = siblings.indexOf(node) + 1;
          sel += `:nth-of-type(${idx})`;
        }
      }
      parts.unshift(sel);
      node = node.parentElement;
    }
    return parts.length ? parts.join(' > ') : null;
  }

  function addLearnOverlay() {
    const overlay = document.createElement('div');
    overlay.id = 'ks_learn_overlay';
    overlay.style.cssText = `position:fixed;inset:0;z-index:999998;pointer-events:none;`;
    const highlight = document.createElement('div');
    highlight.id = 'ks_learn_hi';
    highlight.style.cssText = `
      position:fixed;border:2px solid #2aa6cb;outline:9999px solid rgba(42,166,203,.15);
      border-radius:8px;pointer-events:none;transition:all .06s ease;z-index:999999;
    `;
    overlay.appendChild(highlight);
    document.body.appendChild(overlay);
    return { overlay, highlight };
  }

  function startLearnMode() {
    if (learnMode) return;
    log('Режим выбора: наведите курсор на кнопку «Обновить таблицу» и кликните. Esc — отмена.');
    updateBadges({stateText:'режим выбора…', stateTone:'prog'});

    const { overlay, highlight } = addLearnOverlay();
    let lastEl = null;

    const move = (e) => {
      const el = document.elementFromPoint(e.clientX, e.clientY);
      if (!el || el === lastEl) return;
      lastEl = el;
      const r = el.getBoundingClientRect();
      highlight.style.left = `${r.left - 2}px`;
      highlight.style.top = `${r.top - 2}px`;
      highlight.style.width = `${r.width + 4}px`;
      highlight.style.height = `${r.height + 4}px`;
    };

    const click = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const el = document.elementFromPoint(e.clientX, e.clientY);
      stopLearnMode();
      const sel = buildRobustSelector(el);
      if (!sel) { log('Не удалось построить селектор для выбранного элемента.','error'); updateBadges({stateText:'выбор не удался', stateTone:'err'}); return; }
      el_refSel_set(sel);
      log(`Селектор сохранён: ${sel}`);
      setTimeout(()=> el.test.click(), 50); // мгновенная проверка
    };

    const key = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); stopLearnMode(); log('Режим выбора отменён.'); }
    };

    function stopLearnMode() {
      if (!learnMode) return;
      window.removeEventListener('mousemove', move, true);
      window.removeEventListener('click', click, true);
      window.removeEventListener('keydown', key, true);
      learnMode.overlay?.remove();
      learnMode = null;
      updateBadges({stateText:'ожидание', stateTone:'mute'});
    }

    learnMode = { overlay, stop: stopLearnMode };
    window.addEventListener('mousemove', move, true);
    window.addEventListener('click', click, true);
    window.addEventListener('keydown', key, true);
  }

  function el_refSel_set(sel){
    el.refSel.value = sel;
    persist();
  }

  (function injectLearnStyle(){
    const st = document.createElement('style');
    st.textContent = `
      #ks_learn_overlay{background:transparent}
      #ks_learn_hi{box-shadow:0 0 0 9999px rgba(10,20,30,.25)}
    `;
    document.head.appendChild(st);
  })();

  /* ╭──────────────────────── События/персист ──────────────╮ */
  function persist(){
    CFG.autoKillOnLoadPage = el.autoKillPage.checked;
    CFG.autoKillAfterXHR   = el.autoKillXHR.checked;
    CFG.autoRefresh        = el.autoRef.checked;
    CFG.refreshMode        = getRefreshMode();
    CFG.refreshSec         = clamp(parseInt(el.refSec.value,10),5,3600);
    CFG.refreshSelector    = (el.refSel.value||DEFAULT_REFRESH_SELECTOR).trim();
    CFG.cooldownSec        = clamp(parseInt(el.cool.value,10),0,86400);
    CFG.safeLimit          = clamp(parseInt(el.safe.value,10),0,100000);
    CFG.includeRegex       = el.inc.value||'';
    CFG.excludeRegex       = el.exc.value||'';
    CFG.dryRun             = el.dry.checked;
    CFG.sweepMode          = el.sweep.value;
    save(STORE_KEY, CFG); compileRegexes();
    updateBadges({mode:CFG.refreshMode, auto:CFG.autoRefresh});
  }

  el.kill.addEventListener('click', async ()=>{ log('Ручное батч-выключение — старт.'); await killSweep(); });
  el.autoKillPage.addEventListener('change', persist);
  el.autoKillXHR .addEventListener('change', persist);
  el.dry.addEventListener('change', persist);
  el.sweep.addEventListener('change', persist);
  el.refSel.addEventListener('change', persist);
  el.cool.addEventListener('change', ()=>{ persist(); log(`Кулдаун установлен: ${CFG.cooldownSec} сек.`); });
  el.safe.addEventListener('change', ()=>{ persist(); log(`Safe-limit: ${CFG.safeLimit||'∞'}.`); });
  el.inc .addEventListener('change', ()=>{ persist(); log('Фильтр include обновлён.'); });
  el.exc .addEventListener('change', ()=>{ persist(); log('Фильтр exclude обновлён.'); });

  el.autoRef.addEventListener('change', ()=>{
    persist();
    if (el.autoRef.checked) startRefreshCountdown(); else { stopRefreshCountdown(); log('Автообновление выключено.'); }
  });
  el.refSec.addEventListener('change', ()=>{ persist(); if (el.autoRef.checked){ log(`Интервал: ${CFG.refreshSec} сек (перезапуск таймера).`); startRefreshCountdown(); }});
  el.test.addEventListener('click', async ()=>{ log('Тест XHR…'); await refreshAndMaybeKill(); });
  el.learn.addEventListener('click', (e)=>{ e.preventDefault(); startLearnMode(); });

  el.openLogs.addEventListener('click', ()=>window.open().document.write(`<pre style="white-space:pre-wrap;font:13px monospace">${esc(el.log.innerText)}</pre>`));
  el.export.addEventListener('click', ()=>{
    const blob=new Blob([el.log.innerText],{type:'text/plain;charset=utf-8'});
    const a=document.createElement('a'); a.href=URL.createObjectURL(blob);
    a.download=`killswitch_logs_${new Date().toISOString().replace(/[:.]/g,'-')}.txt`; a.click(); URL.revokeObjectURL(a.href);
  });

  window.addEventListener('keydown',(e)=>{
    if (!e.altKey) return; const k=e.key.toLowerCase();
    if (k==='x'){ e.preventDefault(); el.kill.click(); }
    if (k==='r'){ e.preventDefault(); el.test.click(); }
    if (k==='l'){ e.preventDefault(); el.openLogs.click(); }
  });

  window.addEventListener('load', async ()=>{
    log('Панель KillSwitch загружена.');
    if (CFG.autoKillOnLoadPage){ log('Авто-выключение при загрузке — старт.'); await sleep(300); await killSweep(); }
    if (CFG.autoRefresh) startRefreshCountdown(); else updateBadges({next:'—'});
  });

  /* ╭──────────────────────── Стили (компакт) ──────────────╮ */
  function injectStyles(){
    const css = `
      .ks-panel{position:fixed;right:20px;bottom:20px;width:440px;max-height:60vh;overflow:hidden;z-index:999999;
        background:#0f1115;color:#e9edf1;border:1px solid rgba(255,255,255,.12);border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,.35);
        font:13px/1.4 system-ui,-apple-system,Segoe UI,Roboto,Ubuntu,"Helvetica Neue",Arial,sans-serif}
      .ks-head{display:flex;justify-content:space-between;align-items:flex-start;gap:8px;padding:10px 12px;border-bottom:1px solid rgba(255,255,255,.08)}
      .ks-title{font-weight:700;opacity:.95}
      .ks-ind{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}
      .ks-badge{padding:2px 8px;border-radius:999px;font-size:12px;border:1px solid transparent}
      .ks-ok{background:#12391f;border-color:#1e8e3e;color:#a5f2b8}
      .ks-prog{background:#16263c;border-color:#2b6cb0;color:#b9d8ff}
      .ks-warn{background:#3c3116;border-color:#b0892b;color:#ffe3a6}
      .ks-err{background:#3c1616;border-color:#c62828;color:#ffc1c1}
      .ks-info{background:#0f2b3a;border-color:#2aa6cb;color:#bdefff}
      .ks-mute{background:#1a1e27;border-color:#2b3443;color:#a9b0bb}

      .ks-row{display:flex;gap:10px;align-items:flex-start;flex-wrap:wrap;padding:10px 12px}
      .ks-block{display:flex;flex-direction:column;gap:6px}
      .ks-block.ks-wide{flex:1 1 100%}
      .ks-label{opacity:.8;font-size:12px}
      .ks-btn{padding:7px 12px;border:none;border-radius:8px;cursor:pointer;font-weight:600;background:#2d3443;color:#fff}
      .ks-btn.ks-danger{background:#c62828}
      .ks-btn:disabled{opacity:.6;cursor:not-allowed}
      .ks-chk{display:flex;align-items:center;gap:6px;user-select:none}
      .ks-inline{opacity:.95}
      .ks-num,.ks-text{padding:6px 8px;border-radius:8px;border:1px solid rgba(255,255,255,.2);background:#0f131a;color:#e9edf1}
      .ks-num{width:100px}
      .ks-text{flex:1;min-width:240px}
      .ks-actions{display:flex;gap:8px;flex-wrap:wrap}

      .ks-log{max-height:25vh;min-height:12vh;overflow:auto;padding:8px 12px;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,"Liberation Mono","Courier New",monospace;background:#0b0e14;border-top:1px solid rgba(255,255,255,.08)}
      .ks-line{padding:2px 0;white-space:pre-wrap;word-break:break-word}
      .ks-line.ks-error{color:#ff6b6b}.ks-line.ks-warn{color:#ffd166}
      .ks-foot{padding:8px 12px;opacity:.7;font-size:12px;border-top:1px solid rgba(255,255,255,.08)}
    `;
    const style=document.createElement('style'); style.textContent=css; document.head.appendChild(style);
  }

  /* ╭──────────────────────── Хранение/миграция ────────────╮ */
  function load(k){ try { return JSON.parse(localStorage.getItem(k)||''); } catch { return null; } }
  function save(k,v){ localStorage.setItem(k, JSON.stringify(v)); }
  function migrate(cfg, def){
    if (!cfg || typeof cfg!=='object') return {...def};
    const out={...def, ...cfg}; out.ver = def.ver;
    if (!('cooldownSec' in out) && 'cooldownMin' in out){
      const m=parseInt(out.cooldownMin,10); out.cooldownSec = Number.isFinite(m) ? Math.max(0,m)*60 : def.cooldownSec;
    }
    if (!('refreshSelector' in out)) out.refreshSelector = DEFAULT_REFRESH_SELECTOR;
    return out;
  }
})();
