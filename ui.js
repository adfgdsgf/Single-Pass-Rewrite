import libs from '../../../../lib.js';
import { buildInjection, tagsOf } from './logic.js';
import { mountPromptModules } from './prompt-modules-ui.js';

const TITLE = '单次流式自重写';
const STAGE_NAMES = { draft: '初稿', critique: '审校', final: '终稿' };
const REVIEW_STATES = { complete: '三段完成', incomplete: '标签不完整', unmatched: '未识别三段标签' };
const ARCHIVE_STATES = { cleaned: '正文已净化为终稿', incomplete: '未净化：三段未完整闭合', unmatched: '未净化：未识别三段标签', disabled: '未净化：净化选项关闭', unknown: '未净化：旧版归档' };
const PAGE_NAMES = ['edit', 'preview', 'compare'];

const floorCardKeys = new WeakMap();

function renderElapsed(element, elapsed, prefix = ' · ') {
    const text = elapsed === null ? '' : `${prefix}${Math.floor(elapsed / 1000)} 秒`;
    element.hidden = elapsed === null;
    if (element.textContent !== text) element.textContent = text;
}

export function refreshFloorElapsed(id, elapsed) {
    const element = document.querySelector(`#chat .mes[mesid="${id}"] .spr-card[data-state="streaming"] .spr-elapsed`);
    if (element) renderElapsed(element, elapsed);
}

function extractFrontendCode(text) {
    const value = String(text || '').trim();
    const fenced = value.match(/```(?:html|css|xhtml)?\s*([\s\S]*?)```/i);
    const source = (fenced ? fenced[1] : value).trim();
    if (!source || /<script\b|javascript\s*:|\son[a-z]+\s*=|<(?:iframe|object|embed)\b/i.test(source)) return '';
    const hasMarkup = /<\/?[a-z][^>]*>/i.test(source);
    const hasStyle = /(^|\n)\s*[.#]?[a-z][\w-]*\s*\{[\s\S]*\}/i.test(source);
    if (!hasMarkup && !hasStyle) return '';
    return hasMarkup ? source : `<style>${source}</style>`;
}

export function renderFloorCard(id, view, { elapsed, ticker, frontendPreview, open, message, candidate }) {
    const text = document.querySelector(`#chat .mes[mesid="${id}"] .mes_text`);
    if (!text) return;
    let card = text.parentElement.querySelector(':scope > .spr-card');
    if (!view) {
        card?.remove();
        return;
    }
    if (!card) {
        card = document.createElement('section');
        card.className = 'spr-card';
        card.innerHTML = `
            <span class="spr-card-status"><span class="spr-card-phase"></span><span class="spr-elapsed" hidden></span></span>
            <span class="spr-card-count"></span>
            <button type="button" class="spr-button spr-card-open">楼层对比</button>
            <div class="spr-card-ticker" hidden></div>
            <details class="spr-card-archive" hidden>
                <summary><span>初稿与审校</span></summary>
                <section data-stage="draft"><h4>初稿</h4><pre></pre><iframe class="spr-archive-preview" title="初稿前端预览" sandbox="" hidden></iframe></section>
                <section data-stage="critique"><h4>审校</h4><pre></pre><iframe class="spr-archive-preview" title="审校前端预览" sandbox="" hidden></iframe></section>
            </details>`;
        text.before(card);
    }
    const { liveStage } = view;
    card.dataset.state = liveStage ? 'streaming' : view.status;
    card.querySelector('.spr-card-phase').textContent = liveStage
        ? `正在写${STAGE_NAMES[liveStage]}`
        : (view.detached ? '正文已编辑 · 保留原重写记录' : view.archived
            ? ARCHIVE_STATES[view.cleaned ? 'cleaned' : view.commit === false ? 'disabled' : view.commit === true ? view.status : 'unknown']
            : REVIEW_STATES[view.status]);
    renderElapsed(card.querySelector('.spr-elapsed'), liveStage ? elapsed : null);
    card.querySelector('.spr-card-count').textContent = liveStage
        ? `${view.draft.length + view.critique.length + view.final.length} 字符`
        : `初稿 ${view.draft.length} → 终稿 ${view.final.length}`;
    const button = card.querySelector('.spr-card-open');
    button.hidden = Boolean(liveStage);
    button.onclick = () => open(button);
    const tail = card.querySelector('.spr-card-ticker');
    tail.hidden = !liveStage || !ticker;
    tail.textContent = tail.hidden ? '' : view[liveStage].trimEnd().split('\n').at(-1).slice(-90);

    const archive = card.querySelector('.spr-card-archive');
    const key = floorCardKeys.get(card);
    if (key?.message !== message || key?.candidate !== candidate || key?.at !== view.at) {
        archive.open = false;
        floorCardKeys.set(card, { message, candidate, at: view.at });
    }
    archive.hidden = Boolean(liveStage) || !(view.draft || view.critique);
    if (archive.hidden) archive.open = false;
    archive.querySelector('summary span').textContent = view.draft && view.critique
        ? '初稿与审校' : view.draft ? '初稿' : '审校';
    for (const stage of ['draft', 'critique']) {
        const section = archive.querySelector(`[data-stage="${stage}"]`);
        const content = archive.hidden ? '' : view[stage] || '';
        section.hidden = !content;
        const body = section.querySelector('pre');
        if (body.textContent !== content) body.textContent = content;
        const frame = section.querySelector('.spr-archive-preview');
        const code = frontendPreview ? extractFrontendCode(content) : '';
        const showPreview = Boolean(code);
        frame.hidden = !showPreview;
        body.hidden = showPreview;
        if (showPreview) frame.srcdoc = code;
    }
}

function mountLauncher(state, save, open) {
    const ball = document.createElement('button');
    ball.id = 'spr-ball';
    ball.type = 'button';
    ball.setAttribute('aria-haspopup', 'dialog');
    ball.setAttribute('aria-controls', 'spr-workbench');
    ball.innerHTML = '<i class="fa-solid fa-pen-nib" aria-hidden="true"></i><span class="spr-ball-dot" aria-hidden="true"></span><span class="spr-ball-elapsed" aria-hidden="true" hidden></span>';
    document.body.append(ball);

    const margin = 10;
    let press;
    const activate = () => open(undefined, { origin: ball });
    const clamp = (value, max) => Math.max(0, Math.min(max, value));
    function bounds() {
        const viewport = window.visualViewport;
        const width = viewport?.width ?? window.innerWidth;
        const height = viewport?.height ?? window.innerHeight;
        return {
            left: (viewport?.offsetLeft ?? 0) + margin,
            top: (viewport?.offsetTop ?? 0) + margin,
            x: Math.max(0, width - ball.offsetWidth - 2 * margin),
            y: Math.max(0, height - ball.offsetHeight - 2 * margin),
        };
    }
    function place(x, y) {
        ball.style.left = `${x}px`;
        ball.style.top = `${y}px`;
    }
    function restore() {
        const area = bounds();
        const saved = state.ballPosition;
        const x = Number.isFinite(saved?.x) ? clamp(saved.x, 1) * area.x : clamp(area.x - 8, area.x);
        const y = Number.isFinite(saved?.y) ? clamp(saved.y, 1) * area.y : clamp(area.y - 206, area.y);
        place(area.left + x, area.top + y);
    }
    function reset() {
        delete state.ballPosition;
        restore();
        save();
    }
    function move(event) {
        const dx = event.clientX - press.x;
        const dy = event.clientY - press.y;
        const threshold = event.pointerType === 'touch' ? 12 : 6;
        if (!press.moved && Math.hypot(dx, dy) <= threshold) return;
        press.moved = true;
        ball.classList.add('is-dragging');
        const area = bounds();
        place(area.left + clamp(press.left + dx - area.left, area.x), area.top + clamp(press.top + dy - area.top, area.y));
    }
    ball.addEventListener('pointerdown', event => {
        if (!event.isPrimary || event.button !== 0 || press) return;
        const { left, top } = ball.getBoundingClientRect();
        press = { id: event.pointerId, x: event.clientX, y: event.clientY, left, top, moved: false };
        ball.setPointerCapture(event.pointerId);
    });
    ball.addEventListener('pointermove', event => {
        if (press?.id === event.pointerId) move(event);
    });
    ball.addEventListener('pointerup', event => {
        if (press?.id !== event.pointerId) return;
        move(event);
        const { moved } = press;
        press = null;
        ball.classList.remove('is-dragging');
        // 触屏抬手后不一定还会派发 click。拖动和轻点都在这里结算。
        if (!moved) {
            activate();
            return;
        }
        const area = bounds();
        state.ballPosition = {
            x: area.x ? clamp((parseFloat(ball.style.left) - area.left) / area.x, 1) : 0,
            y: area.y ? clamp((parseFloat(ball.style.top) - area.top) / area.y, 1) : 0,
        };
        save();
    });
    function cancel(event) {
        if (press?.id !== event.pointerId) return;
        press = null;
        ball.classList.remove('is-dragging');
        restore();
    }
    ball.addEventListener('pointercancel', cancel);
    ball.addEventListener('lostpointercapture', cancel);
    ball.addEventListener('click', event => {
        if (event.detail === 0) activate();
    });
    window.addEventListener('resize', restore);
    window.visualViewport?.addEventListener('resize', restore);
    window.visualViewport?.addEventListener('scroll', restore);
    restore();
    return { ball, reset };
}

function option(value, label) {
    return new Option(label, String(value));
}

export function mountWorkbench({ state, floors, reviseMessage, streamSupport, notify, getStatus, save, importLibrary, resetLibrary }) {
    const dialog = document.createElement('dialog');
    dialog.id = 'spr-workbench';
    dialog.setAttribute('aria-labelledby', 'spr-title');
    dialog.innerHTML = `
        <header class="spr-header">
            <div class="spr-identity">
                <span class="spr-emblem fa-solid fa-pen-nib" aria-hidden="true"></span>
                <div><h2 id="spr-title">${TITLE}</h2><p id="spr-status"><span id="spr-status-phase"></span><span id="spr-status-elapsed" hidden></span><span id="spr-status-plan"></span></p></div>
            </div>
            <label class="spr-switch"><input id="spr-enabled" type="checkbox"> 启用</label>
            <button id="spr-close" type="button" class="spr-button spr-close" aria-label="关闭面板">×</button>
        </header>
        <div class="spr-tabs" role="tablist" aria-label="重写面板">
            <button type="button" role="tab" id="spr-tab-edit" aria-controls="spr-page-edit">方案编辑</button>
            <button type="button" role="tab" id="spr-tab-preview" aria-controls="spr-page-preview">注入预览</button>
            <button type="button" role="tab" id="spr-tab-compare" aria-controls="spr-page-compare">楼层对比</button>
        </div>
        <div class="spr-workspace">
            <section id="spr-page-edit" role="tabpanel" aria-labelledby="spr-tab-edit">
                <div class="spr-edit-grid">
                    <div class="spr-box spr-editor" data-library="presets">
                        <label class="spr-section-title" for="spr-presets">重写方案</label>
                        <select id="spr-presets" class="spr-select"></select>
                        <div class="spr-actions">
                            <button type="button" class="spr-button" data-library-action="new">新建</button>
                            <button type="button" class="spr-button" data-library-action="copy">复制</button>
                            <button type="button" class="spr-button" data-library-action="rename">改名</button>
                            <button type="button" class="spr-button" data-library-action="delete">删除</button>
                        </div>
                        <div id="spr-modules-editor"></div>
                    </div>
                    <div class="spr-box spr-editor" data-library="templates">
                        <label class="spr-section-title" for="spr-templates">协议模板</label>
                        <select id="spr-templates" class="spr-select"></select>
                        <div class="spr-actions">
                            <button type="button" class="spr-button" data-library-action="new">新建</button>
                            <button type="button" class="spr-button" data-library-action="copy">复制</button>
                            <button type="button" class="spr-button" data-library-action="rename">改名</button>
                            <button type="button" class="spr-button" data-library-action="delete">删除</button>
                        </div>
                        <textarea id="spr-template-text" aria-label="协议模板文本" spellcheck="false"></textarea>
                        <p class="spr-muted spr-tokens"><code>{{draft_tag}}</code> <code>{{critique_tag}}</code> <code>{{final_tag}}</code> <code>{{rules}}</code> <code>{{template}}</code> <code>{{preset}}</code></p>
                        <p class="spr-muted">用 <code>{{#rules}}…{{/rules}}</code> 包住专项要求的标题或说明，有模块生效时才发送这部分。</p>
                    </div>
                </div>
                <form id="spr-name-form" class="spr-box spr-options" hidden>
                    <label for="spr-name" id="spr-name-label"></label>
                    <div class="spr-actions">
                        <input id="spr-name" type="text" required maxlength="80" autocomplete="off">
                        <button type="submit" class="spr-button spr-primary">确定</button>
                        <button id="spr-cancel-name" type="button" class="spr-button">取消</button>
                    </div>
                    <p id="spr-name-error" class="spr-muted" role="alert"></p>
                </form>
                <details class="spr-box spr-settings-more">
                    <summary>注入与显示设置</summary>
                    <div class="spr-options">
                        <div class="spr-settings-grid">
                            <label>注入角色<select id="spr-role" class="spr-select"><option>system</option><option>user</option></select></label>
                            <label>标签前缀<input id="spr-prefix" type="text" required pattern="[a-zA-Z0-9_\\-]+" autocomplete="off" spellcheck="false"></label>
                        </div>
                        <label><input id="spr-prefill" type="checkbox"> 预填初稿开场标签（需通道支持）</label>
                        <label><input id="spr-commit" type="checkbox"> 将完整回复正文净化为终稿</label>
                        <label><input id="spr-ticker" type="checkbox"> 流式卡片显示最新一行</label>
                        <label><input id="spr-frontendPreview" type="checkbox"> 折叠区启用 HTML/CSS 前端预览</label>
                        <p class="spr-muted">改动自动保存。开场预填充和净化设置从下一次请求生效。</p>
                    </div>
                </details>
                <div class="spr-actions spr-library-tools">
                    <button id="spr-import" type="button" class="spr-button">导入方案</button>
                    <button id="spr-export" type="button" class="spr-button">导出方案</button>
                    <button id="spr-reset-library" type="button" class="spr-button">重载默认方案</button>
                    <button id="spr-reset-ball" type="button" class="spr-button">悬浮球归位</button>
                    <input id="spr-import-file" type="file" accept=".json,application/json" hidden>
                </div>
                <p id="spr-config-error" class="spr-muted" hidden></p>
            </section>
            <section id="spr-page-preview" role="tabpanel" aria-labelledby="spr-tab-preview" hidden>
                <div class="spr-box spr-preview">
                    <div class="spr-row">
                        <label for="spr-injection" class="spr-section-title">注入消息</label>
                        <button id="spr-copy-injection" type="button" class="spr-button">复制</button>
                    </div>
                    <p id="spr-preview-meta" class="spr-muted"></p>
                    <div id="spr-module-quick" hidden></div>
                    <textarea id="spr-injection" readonly spellcheck="false" placeholder="当前模板没有可注入的内容"></textarea>
                    <div>预填开场 <code id="spr-prefill-preview"></code></div>
                    <p class="spr-muted">发包时插入末尾连续的 assistant 消息之前，无此类消息时追加到末尾。预填充位于回复起点。</p>
                </div>
                <details id="spr-last" class="spr-box spr-preview" hidden>
                    <summary>最近一次注入</summary>
                    <p id="spr-last-meta" class="spr-muted"></p>
                    <textarea id="spr-last-text" aria-label="最近实际注入的消息" readonly spellcheck="false"></textarea>
                </details>
            </section>
            <section id="spr-page-compare" role="tabpanel" aria-labelledby="spr-tab-compare" hidden>
                <p id="spr-empty" class="spr-empty">当前聊天还没有重写记录。启用流式 Chat Completion 后生成一条回复即可在这里查看。</p>
                <div id="spr-review" hidden>
                    <div class="spr-box spr-review-tools">
                        <label>楼层<select id="spr-floor" class="spr-select"></select></label>
                        <label>候选（Swipe）<select id="spr-swipe" class="spr-select"></select></label>
                        <label class="spr-show-diff"><input id="spr-diff" type="checkbox"> 高亮差异</label>
                    </div>
                    <p id="spr-floor-meta" class="spr-muted" aria-live="polite"></p>
                    <div class="spr-comparison" aria-label="初稿与终稿">
                        <section class="spr-box spr-version spr-draft">
                            <header class="spr-row"><h3>初稿 <span id="spr-draft-size" class="spr-size"></span></h3><button type="button" class="spr-button" id="spr-copy-draft">复制</button></header>
                            <pre id="spr-draft" tabindex="0" aria-label="初稿正文"></pre>
                        </section>
                        <section class="spr-box spr-version spr-final">
                            <header class="spr-row"><h3>终稿 <span id="spr-final-size" class="spr-size"></span></h3><button type="button" class="spr-button" id="spr-copy-final">复制</button></header>
                            <pre id="spr-final" tabindex="0" aria-label="终稿正文"></pre>
                        </section>
                    </div>
                    <details id="spr-critique-box" class="spr-box spr-critique" hidden>
                        <summary>审校记录</summary><pre id="spr-critique" tabindex="0"></pre>
                    </details>
                    <div id="spr-message-actions" class="spr-actions" hidden>
                        <button id="spr-use-draft" type="button" class="spr-button">用初稿替换正文</button>
                        <button id="spr-use-final" type="button" class="spr-button">用终稿替换正文</button>
                        <button id="spr-forget" type="button" class="spr-button">清除归档</button>
                    </div>
                </div>
            </section>
        </div>
        <footer id="spr-feedback" role="status" hidden></footer>`;
    document.body.append(dialog);
    const $ = id => dialog.querySelector(`#spr-${id}`);
    let page = 'edit';
    let returnFocus;
    let feedbackTimer;
    let naming;
    let selectedMessage;
    let selectedSwipe = null;
    let currentFloor;
    let currentSwipe;
    let currentView;
    let lastCompared;
    const workspace = dialog.querySelector('.spr-workspace');
    const { ball, reset } = mountLauncher(state, save, open);
    const native = document.createElement('div');
    native.id = 'spr_settings';
    native.innerHTML = '<div class="inline-drawer"><div class="inline-drawer-toggle inline-drawer-header"><b>单次流式自重写</b><div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div></div><div class="inline-drawer-content"><button type="button" class="menu_button">打开重写面板</button><button type="button" class="menu_button">悬浮球归位</button></div></div>';
    (document.querySelector('#extensions_settings2') ?? document.querySelector('#extensions_settings'))?.append(native);
    const [nativeOpen, nativeReset] = native.querySelectorAll('button');
    nativeOpen.onclick = () => open('edit', { origin: nativeOpen });
    nativeReset.onclick = () => { reset(); notify('悬浮球已归位'); };
    const wand = document.createElement('button');
    wand.id = 'spr_wand';
    wand.type = 'button';
    wand.className = 'list-group-item flex-container flexGap5 interactable';
    wand.innerHTML = '<i class="fa-solid fa-pen-nib" aria-hidden="true"></i><span>单次流式自重写</span><span class="spr-wand-state"></span>';
    wand.setAttribute('aria-haspopup', 'dialog');
    wand.onclick = () => open(undefined, { origin: wand });
    document.querySelector('#extensionsMenu')?.append(wand);

    function feedback(message) {
        clearTimeout(feedbackTimer);
        $('feedback').hidden = false;
        $('feedback').textContent = message;
        feedbackTimer = setTimeout(() => { $('feedback').hidden = true; }, 3200);
    }

    async function copy(text, label) {
        try {
            await navigator.clipboard.writeText(text);
            feedback(`${label}已复制`);
        } catch {
            feedback('复制失败，可选中文字手动复制。');
        }
    }

    const ballElapsed = ball.querySelector('.spr-ball-elapsed');
    const statusElapsed = $('status-elapsed');
    function refreshElapsed(elapsed) {
        renderElapsed(ballElapsed, elapsed, '');
        renderElapsed(statusElapsed, elapsed);
    }

    function refreshStatus() {
        const { elapsed, configError } = getStatus();
        const unsupported = streamSupport();
        let status = 'ready';
        let text = '已就绪';
        if (elapsed !== null) {
            status = 'streaming';
            text = '流式重写中';
        } else if (!state.enabled) {
            status = 'off';
            text = '未启用';
        } else if (unsupported || !buildInjection(state)) {
            status = 'unavailable';
            text = unsupported || '模板无可注入内容';
        }
        ball.dataset.state = status;
        ball.title = `${TITLE} · ${text}（点击打开，拖动移动）`;
        ball.setAttribute('aria-label', `${TITLE} · ${text}`);
        $('status-phase').textContent = text;
        $('status-plan').textContent = state.activePreset ? ` · ${state.activePreset}` : '';
        refreshElapsed(elapsed);
        $('enabled').checked = state.enabled;
        $('config-error').textContent = configError;
        $('config-error').hidden = !configError;
        wand.querySelector('.spr-wand-state').textContent = text;
        if (dialog.open && page === 'preview') refreshPreview();
    }

    function refreshPreview() {
        const injection = buildInjection(state);
        const unavailable = !state.enabled ? '扩展未启用' : streamSupport();
        const message = injection?.message;
        $('injection').value = message?.content ?? '';
        $('copy-injection').disabled = !message;
        const note = unavailable ? ` · 当前不会发送（${unavailable}）` : '';
        const modules = injection?.hasRulesSlot ? `${injection.rulesCount} 条模块参与组合` : '当前模板未使用 {{rules}}';
        $('preview-meta').textContent = message
            ? `${message.role} · ${message.content.length} 字符 · ${state.activePreset} · ${modules}${note}`
            : `当前没有可注入的文本${note}`;
        $('prefill-preview').textContent = injection?.prefill || '无';
        const last = getStatus().lastInjection;
        $('last').hidden = !last;
        if (last) {
            const { index, total, prefillTarget } = last.placement;
            const prefill = { append: '接在末尾 assistant 消息内', message: '追加 assistant 消息', field: '服务商 assistant_prefill 字段' }[prefillTarget];
            $('last-meta').textContent = `${last.injection.message.role} · 请求第 ${index + 1} / ${total} 条 · ${last.injection.rulesCount} 条模块${prefill ? ` · ${prefill} ${last.injection.prefill}` : ''}`;
            $('last-text').value = last.injection.message.content;
        }
    }

    function paintComparison(view) {
        const draft = view?.draft ?? '';
        const final = view?.final ?? '';
        const diff = Boolean(state.compareDiff && draft && final);
        if (lastCompared?.draft === draft && lastCompared?.final === final && lastCompared?.diff === diff) return;
        lastCompared = { draft, final, diff };
        const left = $('draft');
        const right = $('final');
        if (diff && draft !== final) {
            const algorithm = new libs.DiffMatchPatch();
            const segments = algorithm.diff_main(draft, final);
            algorithm.diff_cleanupSemantic(segments);
            left.replaceChildren();
            right.replaceChildren();
            for (const [kind, text] of segments) {
                if (kind === 0) {
                    left.append(text);
                    right.append(text);
                } else {
                    const change = document.createElement(kind < 0 ? 'del' : 'ins');
                    change.textContent = text;
                    (kind < 0 ? left : right).append(change);
                }
            }
        } else {
            left.textContent = draft || '此候选没有初稿';
            right.textContent = final || '此候选没有终稿';
        }
        left.scrollTop = 0;
        right.scrollTop = 0;
        $('draft-size').textContent = `${draft.length} 字符`;
        $('final-size').textContent = `${final.length} 字符`;
    }

    function refreshComparison() {
        if (!dialog.open || page !== 'compare') return;
        const entries = floors();
        const match = entries.find(item => item.message === selectedMessage);
        currentFloor = match ?? entries[0];
        if (!match) selectedSwipe = null;
        const hasFloors = Boolean(currentFloor);
        $('empty').hidden = hasFloors;
        $('review').hidden = !hasFloors;
        if (!currentFloor) {
            selectedMessage = currentView = undefined;
            return;
        }
        const { id, message, active, versions } = currentFloor;
        selectedMessage = message;
        currentSwipe = selectedSwipe !== null && selectedSwipe < versions.length ? selectedSwipe : active;
        currentView = versions[currentSwipe];
        $('floor').replaceChildren(...entries.map(item => option(item.id, `#${item.id} · ${item.message.name || '角色'}`)));
        $('floor').value = String(id);
        $('swipe').replaceChildren(...versions.map((view, i) => option(i, `${i + 1} / ${versions.length}${i === active ? ' · 当前' : ''}${view ? '' : ' · 无记录'}`)));
        $('swipe').value = String(currentSwipe);
        const info = currentView ? [REVIEW_STATES[currentView.status], currentView.preset, currentView.template] : ['此候选没有重写记录'];
        if (currentView?.detached) info.push('聊天正文已编辑');
        if (currentView && !currentView.cleaned && currentView.status !== 'complete') info.push('生成文本已保留');
        $('floor-meta').textContent = info.filter(Boolean).join(' · ');
        $('diff').checked = Boolean(state.compareDiff);
        $('diff').disabled = !currentView?.draft || !currentView?.final;
        $('copy-draft').disabled = !currentView?.draft;
        $('copy-final').disabled = !currentView?.final;
        $('critique-box').hidden = !currentView?.critique;
        $('critique').textContent = currentView?.critique ?? '';
        $('message-actions').hidden = !currentView?.archived || currentSwipe !== active;
        $('use-draft').hidden = !currentView?.cleaned || !currentView.draft || (currentView.view === 'draft' && !currentView.detached);
        $('use-final').hidden = !currentView?.cleaned || !currentView.final || (currentView.view === 'final' && !currentView.detached);
        paintComparison(currentView);
    }

    function switchPage(next) {
        if (next !== page) {
            cancelName();
            workspace.scrollTop = 0;
        }
        page = next;
        for (const key of PAGE_NAMES) {
            const visible = key === page;
            $('tab-' + key).setAttribute('aria-selected', String(visible));
            $('tab-' + key).tabIndex = visible ? 0 : -1;
            $('page-' + key).hidden = !visible;
        }
        if (page === 'preview') refreshPreview();
        if (page === 'compare') refreshComparison();
    }

    function open(next = page, { message, origin } = {}) {
        if (!dialog.open) {
            returnFocus = origin;
            selectedMessage = message;
            selectedSwipe = null;
            workspace.scrollTop = 0;
            dialog.showModal();
        } else if (message) {
            selectedMessage = message;
            selectedSwipe = null;
        }
        refreshStatus();
        switchPage(next);
        $('tab-' + next).focus();
    }
    // 只让浏览器用 Esc 关闭面板，别把按键交给酒馆的停止生成快捷键。
    dialog.addEventListener('keydown', event => {
        if (event.key === 'Escape') event.stopPropagation();
    });
    dialog.addEventListener('close', () => {
        cancelName();
        $('feedback').hidden = true;
        if (returnFocus?.isConnected && returnFocus.getClientRects().length) returnFocus.focus();
    });
    $('close').onclick = () => dialog.close();
    for (const key of PAGE_NAMES) {
        const tab = $('tab-' + key);
        tab.onclick = () => switchPage(key);
        tab.addEventListener('keydown', event => {
            let index = PAGE_NAMES.indexOf(key);
            if (event.key === 'ArrowRight') index++;
            else if (event.key === 'ArrowLeft') index--;
            else if (event.key === 'Home') index = 0;
            else if (event.key === 'End') index = PAGE_NAMES.length - 1;
            else return;
            event.preventDefault();
            const next = PAGE_NAMES[(index + PAGE_NAMES.length) % PAGE_NAMES.length];
            switchPage(next);
            $('tab-' + next).focus();
        });
    }
    $('floor').onchange = () => {
        const selectedMessageId = Number($('floor').value);
        selectedMessage = floors().find(item => item.id === selectedMessageId)?.message;
        selectedSwipe = null;
        refreshComparison();
    };
    $('swipe').onchange = () => {
        selectedSwipe = Number($('swipe').value);
        refreshComparison();
    };
    $('diff').onchange = () => {
        state.compareDiff = $('diff').checked;
        save();
        paintComparison(currentView);
    };
    $('copy-injection').onclick = () => copy($('injection').value, '注入消息');
    $('copy-draft').onclick = () => copy(currentView.draft, '初稿');
    $('copy-final').onclick = () => copy(currentView.final, '终稿');
    for (const [button, action] of [['use-draft', 'draft'], ['use-final', 'final'], ['forget', 'forget']]) {
        $(button).onclick = () => reviseMessage(currentFloor, currentSwipe, action);
    }

    const modules = mountPromptModules($('modules-editor'), $('module-quick'), {
        state,
        onChange: () => {
            refreshStatus();
            save();
        },
    });
    const libraries = {
        presets: { active: 'activePreset', select: $('presets'), label: '方案' },
        templates: { active: 'activeTemplate', select: $('templates'), text: $('template-text'), label: '模板' },
    };
    function syncLibrary(key) {
        const { active, select, text } = libraries[key];
        const names = Object.keys(state[key]);
        select.replaceChildren(...names.map(name => option(name, name)));
        select.value = state[active];
        if (text) {
            text.value = state[key][state[active]] ?? '';
            text.disabled = !names.length;
        } else {
            modules.sync();
        }
        const editor = select.closest('.spr-editor');
        for (const button of editor.querySelectorAll('[data-library-action]')) {
            const action = button.dataset.libraryAction;
            button.disabled = action === 'delete' ? names.length <= 1 : action !== 'new' && !names.length;
        }
    }
    function syncLibraries() {
        for (const key of Object.keys(libraries)) syncLibrary(key);
        refreshStatus();
    }
    function cancelName() {
        naming = undefined;
        $('name-form').hidden = true;
        $('name-error').textContent = '';
    }
    for (const [key, { active, select, text, label }] of Object.entries(libraries)) {
        select.onchange = () => {
            cancelName();
            state[active] = select.value;
            syncLibrary(key);
            refreshStatus();
            save();
        };
        if (text) {
            text.oninput = () => {
                state[key][state[active]] = text.value;
                refreshStatus();
                save();
            };
        }
        select.closest('.spr-editor').addEventListener('click', event => {
            const action = event.target.closest('[data-library-action]')?.dataset.libraryAction;
            if (!action) return;
            cancelName();
            const name = state[active];
            const map = state[key];
            if (action === 'delete') {
                if (Object.keys(map).length <= 1 || !window.confirm(`删除${label}「${name}」？`)) return;
                delete map[name];
                state[active] = Object.keys(map)[0];
                syncLibraries();
                save();
                return;
            }
            naming = { key, active, name, action, label, origin: event.target.closest('button') };
            $('name-label').textContent = `${{ new: '新建', copy: '复制', rename: '改名' }[action]}${label}`;
            $('name').value = action === 'rename' ? name : action === 'copy' ? `${name} 副本` : '';
            $('name-form').hidden = false;
            $('name').focus();
            $('name').select();
        });
    }
    $('cancel-name').onclick = () => {
        const origin = naming?.origin;
        cancelName();
        origin?.focus();
    };
    $('name-form').onsubmit = event => {
        event.preventDefault();
        if (!naming) return;
        const { key, active, name, label, action } = naming;
        const map = state[key];
        const next = $('name').value.trim();
        if (!next || (Object.hasOwn(map, next) && !(action === 'rename' && next === name))) {
            $('name-error').textContent = !next ? `请输入${label}名称` : `已有同名${label}`;
            return;
        }
        if (next !== name) {
            if (action === 'new') {
                map[next] = key === 'presets' ? [] : '';
            } else {
                map[next] = action === 'copy' ? structuredClone(map[name]) : map[name];
                if (action === 'rename') delete map[name];
            }
            state[active] = next;
            syncLibraries();
            save();
        }
        cancelName();
        libraries[key].select.focus();
    };
    $('enabled').onchange = () => {
        state.enabled = $('enabled').checked;
        refreshStatus();
        save(true);
    };
    for (const key of ['prefill', 'commit', 'ticker', 'frontendPreview']) {
        $(key).checked = state[key];
        $(key).onchange = () => {
            state[key] = $(key).checked;
            save(key === 'frontendPreview');
        };
    }
    $('role').value = state.role;
    $('role').onchange = () => { state.role = $('role').value; save(); };
    $('prefix').value = state.prefix;
    $('prefix').onchange = () => {
        state.prefix = tagsOf($('prefix').value).prefix;
        $('prefix').value = state.prefix;
        save(true);
    };
    $('reset-ball').onclick = () => { reset(); feedback('悬浮球已归位'); };
    $('reset-library').onclick = async () => {
        if (!window.confirm('用默认配置覆盖当前的扩展模板和方案？')) return;
        const button = $('reset-library');
        button.disabled = true;
        try {
            await resetLibrary();
            cancelName();
            syncLibraries();
            save();
            feedback('默认模板和方案已重载');
        } catch (error) {
            feedback(`重载失败（${error.message}）`);
        } finally {
            button.disabled = false;
        }
    };
    $('export').onclick = () => {
        const { templates, presets, activeTemplate, activePreset } = state;
        const blob = new Blob([JSON.stringify({ templates, presets, activeTemplate, activePreset }, null, 2)], { type: 'application/json' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = 'single-pass-rewrite-config.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    };
    const input = $('import-file');
    $('import').onclick = () => input.click();
    input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) return;
        try {
            const data = JSON.parse(await file.text());
            if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('需要 JSON 对象');
            if (['templates', 'presets'].some(key => data[key] && Object.keys(data[key]).some(name => Object.hasOwn(state[key], name)))
                && !window.confirm('导入文件含有同名项目。覆盖同名的扩展方案或模板？')) return;
            importLibrary(data);
            cancelName();
            syncLibraries();
            save();
            feedback('配置已导入');
        } catch (error) {
            feedback(`导入失败（${error.message}）`);
        } finally {
            input.value = '';
        }
    };
    syncLibraries();
    switchPage(page);
    return {
        open, refreshStatus, refreshElapsed, refreshComparison,
        followActiveSwipe(message) {
            if (selectedMessage === message) selectedSwipe = null;
        },
        shiftDeletedSwipe(message, index) {
            if (!message || selectedMessage !== message) return;
            if (selectedSwipe === index) selectedSwipe = null;
            else if (selectedSwipe !== null && selectedSwipe > index) selectedSwipe--;
        },
        resetComparison() {
            selectedMessage = undefined;
            selectedSwipe = null;
        },
    };
}
