import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyInjection, buildInjection, buildRecord, cleanText, parseStages, recoverStages, tagsOf } from './logic.js';
import { composeRules, importPromptLibrary, presetMap, templateMap } from './prompt-library.js';


const tags = tagsOf('sr');
const complete = '<sr_draft>初稿</sr_draft><sr_critique>审校</sr_critique><sr_final>终稿</sr_final>';

const settings = {
    prefix: 'rev-2', role: 'user', prefill: true,
    activeTemplate: '协议', activePreset: '自由',
    templates: { 协议: ' <{{draft_tag}}>\r\n{{rules}}\n{{preset}} ' },
    presets: { 自由: [{ name: '标点', content: '$& {{preset}}', enabled: true }] },
};

test('完整解析保留协议前后的文本和终稿之后的附加块', () => {
    const raw = `场景\n${complete}\n<status>状态</status>`;
    const parsed = parseStages(raw, tags);
    const record = buildRecord(parsed, { preset: '自由', at: 0 });
    assert.equal(record.status, 'complete');
    assert.equal(record.draft, '初稿');
    assert.equal(record.critique, '审校');
    assert.equal(record.final, '终稿');
    assert.equal(record.at, 0);
    assert.equal(cleanText(raw, tags), '场景\n\n终稿\n\n<status>状态</status>');
});

test('确认预填充后才识别省略初稿开场标签的增量', () => {
    const raw = '初稿</SR_DRAFT><SR_CRITIQUE>审校</SR_CRITIQUE><SR_FINAL>终稿</SR_FINAL>';
    assert.equal(parseStages(raw, tags, { prefill: true }).status, 'complete');
    assert.equal(cleanText(raw, tags, { prefill: true }), '终稿');
    assert.equal(parseStages(raw, tags).status, 'incomplete');
    assert.equal(cleanText(raw, tags), raw);
    assert.equal(parseStages('初稿', tags, { prefill: true, streaming: true }).stages.draft.content, '初稿');
    assert.equal(buildRecord(parseStages('普通回复', tags, { prefill: true })).status, 'unmatched');
    const explicit = `${complete}`;
    const explicitRecord = buildRecord(parseStages(explicit, tags, { prefill: true }));
    assert.equal(explicitRecord.status, 'complete');
    assert.equal(explicitRecord.draft, '初稿');
    assert.equal(explicitRecord.critique, '审校');
    assert.equal(explicitRecord.final, '终稿');
    assert.equal(cleanText(explicit, tags, { prefill: true }), '终稿');
    const unlabeledDraft = '未加标签的初稿。<sr_critique>审校</sr_critique><sr_final>单独的终稿。</sr_final>';
    const recoveredDraft = parseStages(unlabeledDraft, tags, { prefill: true });
    assert.equal(recoveredDraft.status, 'complete');
    assert.equal(recoveredDraft.stages.draft.content, '未加标签的初稿。');
    assert.equal(cleanText(unlabeledDraft, tags, { prefill: true }), '单独的终稿。');
    const restored = recoverStages(unlabeledDraft, unlabeledDraft, tags, { prefill: true });
    assert.equal(restored.recovered, false);
    assert.equal(restored.parsed.stages.draft.content, '未加标签的初稿。');
});

test('不完整、重复、乱序或错误闭合的协议保留原文', () => {
    const cases = [
        complete.replace('</sr_draft>', ''),
        complete.replace('</sr_final>', ''),
        complete.replace('<sr_critique>审校</sr_critique>', ''),
        complete.replace('<sr_critique>', '意外内容<sr_critique>'),
        complete + '<sr_final>重复</sr_final>',
        '<sr_final>终稿</sr_final><sr_draft>初稿</sr_draft><sr_critique>审校</sr_critique>',
        complete.replace('</sr_final>', '</sr_final invalid>'),
    ];
    for (const raw of cases) {
        assert.equal(parseStages(raw, tags).status, 'incomplete', raw);
        assert.equal(cleanText(raw, tags), raw);
    }
    const raw = complete.replace('</sr_final>', '');
    assert.equal(parseStages(raw, tags).stages.final.content, '终稿');
    assert.equal(cleanText(raw, tags, { streaming: true }), '终稿');
    assert.equal(cleanText(raw, tags), raw);
    assert.equal(parseStages('<sr_final_other>别的标签</sr_final_other>', tags), null);
});

test('启用初稿预填充后，将首个标签之前意外吐出的旧稿归入折叠初稿', () => {
    const beforeOpen = `修改前的草稿。${complete}`;
    const parsed = parseStages(beforeOpen, tags, { prefill: true });
    const record = buildRecord(parsed);
    assert.equal(record.status, 'complete');
    assert.equal(parsed.before, '');
    assert.equal(record.draft, '修改前的草稿。\n\n初稿');
    assert.equal(record.final, '终稿');
    assert.equal(cleanText(beforeOpen, tags, { prefill: true }), '终稿');

    const withoutPrefill = parseStages(beforeOpen, tags);
    assert.equal(withoutPrefill.before, '修改前的草稿。');
    assert.equal(cleanText(beforeOpen, tags), '修改前的草稿。\n\n终稿');
});

test('宿主视图处理丢失协议边界时仅从完整原始流恢复，不用猜测不完整正文', () => {
    const visible = '初稿审校终稿';
    const recovered = recoverStages(visible, complete, tags);
    assert.equal(recovered.recovered, true);
    assert.deepEqual(recovered.parsed.stages.final.content, '终稿');
    const incomplete = recoverStages(visible, complete.replace('</sr_final>', ''), tags);
    assert.equal(incomplete.recovered, false);
    assert.equal(incomplete.parsed, null);
});

test('注入文本规范换行且逐字保留规则里的占位符和替换符号', () => {
    const injection = buildInjection(settings);
    assert.deepEqual(injection.message, { role: 'user', content: '<rev-2_draft>\n$& {{preset}}\n自由' });
    assert.equal(injection.prefill, '<rev-2_draft>');
    assert.equal(buildInjection({ ...settings, activeTemplate: '不存在' }), null);
    const emptyRules = buildInjection({ ...settings, presets: { 自由: [] } });
    assert.equal(emptyRules.message.content, '<rev-2_draft>\n\n自由');
});

test('注入保留原有末尾消息和原生预填充，只添加一次开场标签', () => {
    const injection = buildInjection(settings);
    const messages = [{ role: 'user', content: '用户' }, { role: 'assistant', content: '原有预填内容' }];
    const append = { messages: structuredClone(messages) };
    assert.deepEqual(applyInjection(append, injection), { index: 1, total: 3, prefillTarget: 'append' });
    assert.deepEqual(append.messages.at(1), injection.message);
    assert.equal(append.messages.at(-1).content, '原有预填内容\n<rev-2_draft>');
    const native = { messages: structuredClone(messages), assistant_prefill: '原生预填内容' };
    assert.equal(applyInjection(native, injection).prefillTarget, 'field');
    assert.equal(native.assistant_prefill, '原生预填内容\n<rev-2_draft>');
    assert.deepEqual(native.messages.at(-1), messages.at(-1));
    const same = { messages: [messages[0]], assistant_prefill: '<rev-2_draft>' };
    applyInjection(same, injection);
    assert.equal(same.assistant_prefill, '<rev-2_draft>');
    const normal = { messages: [messages[0]] };
    assert.equal(applyInjection(normal, injection).prefillTarget, 'message');
    assert.deepEqual(normal.messages.at(-1), { role: 'assistant', content: '<rev-2_draft>' });
    const off = { messages: [messages[0]] };
    applyInjection(off, buildInjection({ ...settings, prefill: false }));
    assert.deepEqual(off.messages, [messages[0], injection.message]);
});

const moduleEntry = (name, content, enabled = true) => ({ name, content, enabled });

test('组装启用的非空模块，按列表顺序使用原文，并保持本轮注入快照', () => {
    const modules = [moduleEntry('第一条', '开头\n\n正文'), moduleEntry('停用条目', '不应发送', false),
        moduleEntry('空白条目', ' \t'), moduleEntry('最后一条', '字面量 {{preset}} $& {{#rules}}')];
    const state = { ...settings, presets: { 自由: modules } };
    const injection = buildInjection(state);
    assert.equal(injection.rulesCount, 2);
    assert.equal(injection.message.content, '<rev-2_draft>\n开头\n\n正文\n字面量 {{preset}} $& {{#rules}}\n自由');
    modules.reverse();
    modules[3].enabled = false;
    assert.match(injection.message.content, /开头\n\n正文/);
    assert.equal(buildInjection(state).rulesCount, 1);
    assert.doesNotMatch(buildInjection(state).message.content, /开头|不应发送|第一条|最后一条/);
});

test('全关时移除可选标题和引用，保留三段协议及自定义模板的其他段落', () => {
    const state = {
        ...settings, presets: { 自由: [moduleEntry('已关闭', '关闭模块文本', false)] },
        templates: { 协议: '按 <{{draft_tag}}> 输出。{{#rules}} 对照如下。{{/rules}}\n保留此行。{{#rules}}\n\n【专项要求】\n{{rules}}{{/rules}}' },
    };
    const injection = buildInjection(state);
    assert.equal(injection.rulesCount, 0);
    assert.equal(injection.hasRulesSlot, true);
    assert.equal(injection.message.content, '按 <rev-2_draft> 输出。\n保留此行。');
    const withoutSlot = buildInjection({ ...state, templates: { 协议: '<{{draft_tag}}>' } });
    assert.equal(withoutSlot.hasRulesSlot, false);
    assert.equal(withoutSlot.rulesCount, 0);
    assert.equal(withoutSlot.message.content, '<rev-2_draft>');
});

test('旧内置方案按原文拆分，改过的方案和协议完整保留，空模块列表可往返', () => {
    const original = '1. 保留原文。\n2. 限制视角。';
    const edited = `${original}\n\n自己的要求  \n`;
    const defaults = { presets: { 内置: [moduleEntry('保留', '1. 保留原文。'), moduleEntry('视角', '2. 限制视角。')] },
        templates: { 默认: '原协议{{#rules}}\n\n专项要求\n{{rules}}{{/rules}}' } };
    assert.deepEqual(presetMap({ 内置: original }, defaults.presets).内置, defaults.presets.内置);
    assert.deepEqual(presetMap({ 内置: edited }, defaults.presets).内置, [moduleEntry('原方案要求', edited)]);
    const presets = presetMap({ 内置: [], 自由: '', 停用: [moduleEntry('条目', '仍存储', false)] }, defaults.presets);
    assert.deepEqual(presetMap(JSON.parse(JSON.stringify(presets)), defaults.presets), presets);
    const templates = templateMap({ 默认: '原协议\n\n专项要求\n{{rules}}', 自定义: '原协议\n改过\n{{rules}}' }, defaults.templates);
    assert.equal(templates.默认, defaults.templates.默认);
    assert.equal(templates.自定义, '原协议\n改过\n{{rules}}');
    assert.equal(composeRules(presets.停用).text, '');
});

test('旧版导入与新版导出往返，非法条目不产生部分覆盖', () => {
    const state = { templates: templateMap({ 原模板: '{{rules}}' }), presets: presetMap({ 原方案: [] }), activeTemplate: '原模板', activePreset: '原方案' };
    const before = JSON.stringify(state);
    assert.throws(() => importPromptLibrary({ templates: { 新模板: '加入' }, presets: { 损坏: [{ name: '缺开关', content: '内容' }] } }, state), /模块列表/);
    assert.equal(JSON.stringify(state), before);
    importPromptLibrary(JSON.parse('{"presets":{"__proto__":"保留","旧方案":"行一\\n\\n行二"},"activePreset":"旧方案"}'), state);
    assert.equal(state.activePreset, '旧方案');
    assert.equal(composeRules(state.presets.旧方案).text, '行一\n\n行二');
    assert.equal(composeRules(state.presets.__proto__).text, '保留');
    state.presets.旧方案.push(moduleEntry('关闭', '$&', false));
    const restored = { templates: templateMap({}), presets: presetMap({}) };
    importPromptLibrary(JSON.parse(JSON.stringify(state)), restored);
    assert.deepEqual(restored, state);
});
