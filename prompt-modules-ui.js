import { composeRules } from './prompt-library.js';

export function mountPromptModules(editor, quick, { state, onChange }) {
    editor.innerHTML = `
        <div class="spr-row">
            <h3 id="spr-module-title">提示词模块</h3>
            <button type="button" class="spr-button" id="spr-module-add">新增模块</button>
        </div>
        <p class="spr-muted" id="spr-module-count" aria-live="polite"></p>
        <div class="spr-module-list" id="spr-module-list" role="group" aria-labelledby="spr-module-title"></div>
        <div class="spr-module-detail" id="spr-module-detail" hidden>
            <label for="spr-module-name">模块名称</label>
            <input type="text" id="spr-module-name">
            <label for="spr-module-text">提示词</label>
            <textarea id="spr-module-text" spellcheck="false"></textarea>
            <div class="spr-actions">
                <button type="button" class="spr-button" id="spr-module-up">上移</button>
                <button type="button" class="spr-button" id="spr-module-down">下移</button>
                <button type="button" class="spr-button" id="spr-module-duplicate">复制</button>
                <button type="button" class="spr-button" id="spr-module-delete">删除</button>
            </div>
        </div>
        <details id="spr-module-sources" hidden>
            <summary>从其他方案复制模块</summary>
            <label for="spr-module-source">来源方案</label>
            <select id="spr-module-source" class="spr-select"></select>
            <div class="spr-module-source-list" id="spr-module-source-list"></div>
            <button type="button" class="spr-button" id="spr-module-copy-selected">复制到当前方案</button>
        </details>`;
    quick.innerHTML = '<h3 id="spr-module-quick-title">提示词模块</h3><div class="spr-module-quick-list" role="group" aria-labelledby="spr-module-quick-title"></div>';

    const $ = id => editor.querySelector(`#spr-module-${id}`);
    const entries = () => state.presets[state.activePreset];
    const moduleName = (module, index) => module.name.trim() || `模块 ${index + 1}`;
    const quickList = quick.querySelector('.spr-module-quick-list');
    let selected = -1;
    let controls = [];

    function updateCount() {
        const modules = entries() ?? [];
        const { count } = composeRules(modules);
        $('count').textContent = modules.length ? `${count} / ${modules.length} 条参与组合。` : '此方案暂无模块。';
    }

    function makeToggle(name, checked) {
        const label = document.createElement('label');
        label.className = 'spr-module-toggle';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = checked;
        const text = document.createElement('span');
        text.textContent = name;
        label.append(input, text);
        return { label, input, text };
    }

    function selectModule(index) {
        selected = index;
        const module = entries()?.[index];
        $('detail').hidden = !module;
        controls.forEach(({ button }, i) => button.setAttribute('aria-expanded', String(i === index)));
        if (!module) return;
        $('name').value = module.name;
        $('text').value = module.content;
        $('up').disabled = index === 0;
        $('down').disabled = index === entries().length - 1;
    }

    function renderList() {
        const modules = entries();
        $('add').disabled = !modules;
        $('list').replaceChildren();
        quickList.replaceChildren();
        controls = (modules ?? []).map((module, index) => {
            const name = moduleName(module, index);
            const row = document.createElement('div');
            row.className = 'spr-module-row';
            const toggle = makeToggle('', module.enabled);
            toggle.input.setAttribute('aria-label', `启用 ${name}`);
            toggle.text.remove();
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'spr-button spr-module-pick';
            button.textContent = name;
            button.setAttribute('aria-controls', 'spr-module-detail');
            button.onclick = () => selectModule(selected === index ? -1 : index);
            row.append(toggle.label, button);
            $('list').append(row);
            const quickToggle = makeToggle(name, module.enabled);
            quickList.append(quickToggle.label);
            function toggleModule(input) {
                module.enabled = input.checked;
                toggle.input.checked = quickToggle.input.checked = module.enabled;
                updateCount();
                onChange();
            }
            toggle.input.onchange = () => toggleModule(toggle.input);
            quickToggle.input.onchange = () => toggleModule(quickToggle.input);
            return { button, toggle: toggle.input, quickName: quickToggle.text };
        });
        quick.hidden = controls.length === 0;
        selectModule(selected);
        updateCount();
    }

    function refreshSources() {
        const select = $('source');
        const previous = select.value;
        const names = Object.keys(state.presets).filter(name => name !== state.activePreset && state.presets[name].length);
        select.replaceChildren(...names.map(name => new Option(name, name)));
        if (names.includes(previous)) select.value = previous;
        $('sources').hidden = !entries() || !names.length;
        renderSourceList();
    }

    function renderSourceList() {
        const list = $('source-list');
        list.replaceChildren();
        const source = state.presets[$('source').value] ?? [];
        source.forEach((module, index) => {
            const { label, input } = makeToggle(moduleName(module, index), false);
            input.value = String(index);
            list.append(label);
        });
        updateCopyButton();
    }

    function updateCopyButton() {
        $('copy-selected').disabled = !$('source-list').querySelector('input:checked');
    }

    function updateSelectedName() {
        const controlsForModule = controls[selected];
        const name = moduleName(entries()[selected], selected);
        controlsForModule.button.textContent = name;
        controlsForModule.toggle.setAttribute('aria-label', `启用 ${name}`);
        controlsForModule.quickName.textContent = name;
    }

    function updateList(index) {
        selected = index;
        renderList();
        onChange();
    }

    $('name').oninput = () => {
        entries()[selected].name = $('name').value;
        updateSelectedName();
        onChange();
    };
    $('text').oninput = () => {
        entries()[selected].content = $('text').value;
        updateCount();
        onChange();
    };
    $('add').onclick = () => {
        const modules = entries();
        modules.push({ name: '新模块', content: '', enabled: true });
        updateList(modules.length - 1);
        $('name').focus();
        $('name').select();
    };
    $('duplicate').onclick = () => {
        const module = entries()[selected];
        entries().splice(selected + 1, 0, { ...module, name: `${moduleName(module, selected)} 副本`, enabled: false });
        updateList(selected + 1);
        $('name').focus();
    };
    $('delete').onclick = () => {
        const modules = entries();
        const index = selected;
        if (!window.confirm(`删除提示词模块「${moduleName(modules[index], index)}」？`)) return;
        modules.splice(index, 1);
        updateList(-1);
        (controls[Math.min(index, controls.length - 1)]?.button ?? $('add')).focus();
    };
    function move(step) {
        const modules = entries();
        const next = selected + step;
        if (next < 0 || next >= modules.length) return;
        [modules[selected], modules[next]] = [modules[next], modules[selected]];
        updateList(next);
        if (document.activeElement === document.body) controls[next].button.focus();
    }
    $('up').onclick = () => move(-1);
    $('down').onclick = () => move(1);
    $('source').onchange = renderSourceList;
    $('source-list').onchange = updateCopyButton;
    $('copy-selected').onclick = () => {
        const target = entries();
        const source = state.presets[$('source').value];
        const selectedCopies = [...$('source-list').querySelectorAll('input:checked')];
        if (!target || !source || !selectedCopies.length) return;
        const start = target.length;
        for (const input of selectedCopies) target.push({ ...source[Number(input.value)] });
        updateList(start);
        renderSourceList();
        $('sources').open = false;
        controls[start].button.focus();
    };

    return {
        sync() {
            selected = -1;
            renderList();
            refreshSources();
        },
    };
}
