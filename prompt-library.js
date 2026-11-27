/** 方案文本与开关存放在同一组有序模块中。名称只供编辑界面显示。 */
export function composeRules(modules) {
    const active = modules.filter(module => module.enabled && module.content.trim());
    return { text: active.map(module => module.content).join('\n'), count: active.length };
}

/** 模板可把标题和随规则出现的说明包在这一对标记中。 */
export function renderRuleSections(template, hasRules) {
    return template.replace(/\{\{#rules\}\}([\s\S]*?)\{\{\/rules\}\}/g, (_, section) => hasRules ? section : '');
}

function namedMap(value, normalize) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const result = Object.create(null);
    for (const [name, entry] of Object.entries(value)) {
        const normalized = normalize(entry, name);
        if (!name.trim() || normalized === null) return null;
        result[name] = normalized;
    }
    return result;
}

export function templateMap(value, defaults) {
    return namedMap(value, (text, name) => {
        if (typeof text !== 'string') return null;
        const builtin = defaults?.[name];
        // 只有未编辑过的旧内置模板才自动获得可选区块。
        return typeof builtin === 'string' && renderRuleSections(builtin, true) === text ? builtin : text;
    });
}

export function presetMap(value, defaults) {
    return namedMap(value, (entry, name) => {
        if (typeof entry === 'string') {
            const builtin = defaults?.[name];
            // 逐字匹配内置方案才拆分。自定义文本完整放入一条模块。
            if (Array.isArray(builtin) && composeRules(builtin).text === entry) return structuredClone(builtin);
            return entry ? [{ name: '原方案要求', content: entry, enabled: true }] : [];
        }
        if (!Array.isArray(entry) || !entry.every(module => module && typeof module.name === 'string'
            && typeof module.content === 'string' && typeof module.enabled === 'boolean')) return null;
        return entry.map(({ name, content, enabled }) => ({ name, content, enabled }));
    });
}

export function importPromptLibrary(data, state, defaults) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('需要 JSON 对象');
    const incoming = {};
    if (Object.hasOwn(data, 'templates')) incoming.templates = templateMap(data.templates, defaults?.templates);
    if (Object.hasOwn(data, 'presets')) incoming.presets = presetMap(data.presets, defaults?.presets);
    const keys = Object.keys(incoming);
    if (!keys.length) throw new Error('文件没有模板或方案');
    if (keys.some(key => !incoming[key])) throw new Error('模板必须是文本，方案必须是模块列表或旧版文本');
    for (const key of keys) {
        Object.assign(state[key], incoming[key]);
        const active = key === 'templates' ? 'activeTemplate' : 'activePreset';
        const requested = data[active];
        if (typeof requested === 'string' && Object.hasOwn(state[key], requested)) state[active] = requested;
        if (!Object.hasOwn(state[key], state[active])) state[active] = Object.keys(state[key])[0] ?? '';
    }
}
