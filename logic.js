/** 三段协议的解析、净化、归档和注入组装。此文件不依赖酒馆。 */
import { composeRules, renderRuleSections } from './prompt-library.js';

export const S_DRAFT = 'draft';
export const S_CRITIQUE = 'critique';
export const S_FINAL = 'final';
const STAGES = [S_DRAFT, S_CRITIQUE, S_FINAL];

export function tagsOf(prefix) {
    const name = String(prefix || 'sr').replace(/[^a-zA-Z0-9_-]/g, '') || 'sr';
    return { prefix: name, draft: `${name}_draft`, critique: `${name}_critique`, final: `${name}_final` };
}

/** 只读取协议标签。缺闭合时在下一个标签处结束该段，并标记为未完成。 */
export function parseStages(raw, tags, { prefill = false, streaming = false, allowUnclosedFinal = false } = {}) {
    if (typeof raw !== 'string' || !raw) return null;
    if (!raw.includes('<') && !(prefill && streaming)) return null;
    const names = STAGES.map(key => tags[key]);
    const tokens = new RegExp(`<(\\/?)(${names.join('|')})(\\s[^<>]*)?>`, 'gi');
    let token = tokens.exec(raw);
    if (!token && !(prefill && streaming)) return null;

    const stages = Object.fromEntries(STAGES.map(key => [key, { content: '', present: false, closed: false }]));
    if (!token) {
        stages.draft = { content: raw.trim(), present: true, closed: false };
        return { before: '', after: '', stages, status: 'incomplete' };
    }
    const indexOf = name => names.findIndex(tag => tag.toLowerCase() === name.toLowerCase());
    let before = raw.slice(0, token.index).trim();
    let active = -1;
    let order = -1;
    let start = 0;
    let end = tokens.lastIndex;
    let malformed = false;

    // 预填了初稿标签时，部分模型会省略它的闭合符，直接开始审校。
    // 只有下一段明确是审校/终稿时，才把两者之间原文确定地归为未加标签的初稿。
    if (prefill && !token[1] && indexOf(token[2]) > 0) {
        const draft = raw.slice(0, token.index).trim();
        if (draft) stages[S_DRAFT] = { content: draft, present: true, closed: true };
        before = '';
        order = 0;
    } else if (prefill && token[1] && indexOf(token[2]) === 0) {
        before = '';
        active = order = 0;
        stages[S_DRAFT].present = true;
    }

    do {
        const index = indexOf(token[2]);
        const stage = stages[STAGES[index]];
        if (token[1]) {
            if (token[3]?.trim()) malformed = true;
            if (index === active) {
                stage.content = raw.slice(start, token.index).trim();
                stage.closed = true;
                active = -1;
            } else {
                malformed = true;
            }
        } else {
            if (active >= 0) {
                stages[STAGES[active]].content = raw.slice(start, token.index).trim();
            } else if (order >= 0 && raw.slice(end, token.index).trim()) {
                malformed = true;
            }
            if (index <= order) malformed = true;
            order = Math.max(order, index);
            stage.present = true;
            active = index;
            start = tokens.lastIndex;
        }
        end = tokens.lastIndex;
    } while ((token = tokens.exec(raw)) !== null);

    if (active >= 0) {
        stages[STAGES[active]].content = raw.slice(start).trim();
        if (allowUnclosedFinal && active === STAGES.length - 1 && stages[S_DRAFT].closed && stages[S_CRITIQUE].closed && stages[S_FINAL].content) {
            stages[S_FINAL].closed = true;
        }
    }
    const complete = !malformed && STAGES.every(key => stages[key].closed && stages[key].content);
    if (complete && prefill && before) {
        // 已预填初稿开场；模型再次输出开标签前的文字也属于初稿。
        stages[S_DRAFT].content = assemble(before, stages[S_DRAFT].content);
        before = '';
    }

    return {
        before,
        after: active === -1 ? raw.slice(end).trim() : '',
        stages,
        status: complete ? 'complete' : 'incomplete',
    };
}

export function recoverStages(text, raw, tags, options = {}) {
    const finalOptions = { ...options, allowUnclosedFinal: true };
    const parsed = parseStages(text, tags, finalOptions);
    if (parsed?.status === 'complete' || !raw || raw === text) return { parsed, recovered: false };
    // Host output processing can remove protocol delimiters before the reply is saved.
    const original = parseStages(raw, tags, finalOptions);
    return original?.status === 'complete'
        ? { parsed: original, recovered: true }
        : { parsed, recovered: false };
}

export function assemble(before, body, after) {
    return [before, body, after].filter(part => typeof part === 'string' && part.trim()).join('\n\n');
}

export function cleanText(raw, tags, options = {}) {
    const parseOptions = options.streaming
        ? options
        : { ...options, allowUnclosedFinal: true };
    const parsed = parseStages(raw, tags, parseOptions);
    if (!parsed || (!options.streaming && parsed.status !== 'complete')) return raw;
    const body = parsed.stages.final.content || parsed.stages.draft.content;
    return assemble(parsed.before, body, parsed.after);
}

export function buildRecord(parsed, { preset = '', template = '', at = Date.now() } = {}) {
    const { before = '', after = '', stages, status = 'unmatched' } = parsed ?? {};
    return {
        before, after,
        draft: stages?.draft.content ?? '',
        critique: stages?.critique.content ?? '',
        final: stages?.final.content ?? '',
        view: status === 'complete' ? S_FINAL : S_DRAFT,
        status,
        preset, template, at,
    };
}

/** 预览和发包使用同一个注入描述。替换只扫描模板，方案文本与名称按字面插入。 */
export function buildInjection(settings) {
    const tags = tagsOf(settings.prefix);
    const template = settings.activeTemplate;
    const preset = settings.activePreset;
    const source = settings.templates?.[template];
    if (typeof source !== 'string' || !source.trim()) return null;
    const rules = composeRules(settings.presets?.[preset] ?? []);
    const hasRulesSlot = source.includes('{{rules}}');
    const slots = {
        draft_tag: tags.draft,
        critique_tag: tags.critique,
        final_tag: tags.final,
        rules: rules.text,
        template,
        preset,
    };
    const content = renderRuleSections(source, rules.count > 0)
        .replace(/\{\{(draft_tag|critique_tag|final_tag|rules|template|preset)\}\}/g, (_, slot) => slots[slot])
        .replace(/\r\n?/g, '\n')
        .trim();
    if (!content) return null;
    return {
        message: { role: settings.role === 'user' ? 'user' : 'system', content },
        prefill: settings.prefill ? `<${tags.draft}>` : '',
        tags, template, preset, hasRulesSlot,
        rulesCount: hasRulesSlot ? rules.count : 0,
    };
}

/** 仅修改本次请求。保留末尾 assistant 原有内容以及通道自带的预填充。 */
export function applyInjection(request, injection) {
    const { messages } = request;
    let index = messages.length;
    while (index > 0 && messages[index - 1]?.role === 'assistant') index--;
    messages.splice(index, 0, { ...injection.message });

    let prefillTarget = '';
    if (injection.prefill) {
        const last = messages.at(-1);
        const opener = injection.prefill;
        const addOpener = text => text.trimEnd().endsWith(opener) ? text : [text, opener].filter(Boolean).join('\n');
        if (typeof request.assistant_prefill === 'string') {
            request.assistant_prefill = addOpener(request.assistant_prefill);
            prefillTarget = 'field';
        } else if (last?.role === 'assistant' && typeof last.content === 'string' && !last.tool_calls) {
            last.content = addOpener(last.content);
            prefillTarget = 'append';
        } else {
            messages.push({ role: 'assistant', content: opener });
            prefillTarget = 'message';
        }
    }
    return { index, total: messages.length, prefillTarget };
}
