import { extension_settings, getContext } from '../../../extensions.js';
import { cleanUpMessage, eventSource, event_types, getNextMessageId, isStreamingEnabled, itemizedPrompts, saveChatDebounced, saveSettingsDebounced, updateMessageBlock } from '../../../../script.js';
import { removeReasoningFromString } from '../../../reasoning.js';
import { applyInjection, assemble, buildInjection, buildRecord, cleanText, parseStages, recoverStages, tagsOf } from './logic.js';
import { importPromptLibrary, presetMap, templateMap } from './prompt-library.js';
import { mountWorkbench, refreshFloorElapsed, renderFloorCard } from './ui.js';

const MODULE = 'single_pass_rewrite';
const CONFIG_URL = new URL('./config.json', import.meta.url);
const GENERATION_TYPES = new Set(['normal', 'swipe', 'regenerate']);
const DEFAULTS = { enabled: true, role: 'system', prefix: 'sr', commit: true, prefill: true, ticker: true, frontendPreview: true };
let defaults;
let configError = '';
let session;
let lastInjection;
let ui;

async function readDefaults() {
    const response = await fetch(CONFIG_URL, { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const templates = templateMap(data?.templates);
    const presets = presetMap(data?.presets);
    if (!templates || !presets || !Object.hasOwn(templates, data.defaultTemplate) || !Object.hasOwn(presets, data.defaultPreset)) {
        throw new Error('默认模板或方案格式无效');
    }
    return { templates, presets, activeTemplate: data.defaultTemplate, activePreset: data.defaultPreset };
}

function initializeSettings() {
    const settings = extension_settings[MODULE] ??= {};
    for (const [key, value] of Object.entries(DEFAULTS)) settings[key] ??= value;
    settings.prefix = tagsOf(settings.prefix).prefix;
    const libraries = [
        ['templates', 'activeTemplate', templateMap],
        ['presets', 'activePreset', presetMap],
    ];
    for (const [map, active, normalize] of libraries) {
        const saved = normalize(settings[map], defaults?.[map]);
        settings[map] = saved && Object.keys(saved).length ? saved : (normalize(defaults?.[map]) ?? Object.create(null));
        if (typeof settings[active] !== 'string' || !Object.hasOwn(settings[map], settings[active])) {
            const preferred = defaults?.[active];
            settings[active] = Object.hasOwn(settings[map], preferred) ? preferred : (Object.keys(settings[map])[0] ?? '');
        }
    }
    return settings;
}

function settings() {
    return extension_settings[MODULE];
}

function streamSupport() {
    if (getContext().mainApi !== 'openai') return '仅支持 Chat Completion';
    return isStreamingEnabled() ? '' : '请在酒馆启用流式传输';
}

function notify(text, kind = 'info') {
    window.toastr[kind](text, '单次流式自重写', { escapeHtml: true });
}

function isReply(message) {
    return message && !message.is_user && !message.is_system;
}

function activeSwipe(message) {
    return message.swipe_id ?? 0;
}

function candidateOf(message, swipeId) {
    if (swipeId === activeSwipe(message) && (swipeId === 0 || typeof message.swipes?.[swipeId] === 'string')) {
        return { text: message.mes, record: message.extra?.[MODULE] };
    }
    return { text: message.swipes?.[swipeId], record: message.swipe_info?.[swipeId]?.extra?.[MODULE] };
}

function readView(message, swipeId = activeSwipe(message)) {
    const { text, record } = candidateOf(message, swipeId);
    if (typeof text !== 'string') return null;
    if (record) {
        const status = record.status ?? (record.truncated ? 'incomplete' : 'complete');
        const cleaned = record.cleaned ?? true;
        const detached = cleaned && text.trim() !== assemble(record.before, record[record.view], record.after).trim();
        return { draft: '', critique: '', final: '', ...record, status, cleaned, detached, archived: true, commit: record.commit };
    }
    const parsed = parseStages(text, tagsOf(settings().prefix), { prefill: settings().prefill });
    return parsed ? { ...buildRecord(parsed, { at: 0 }), cleaned: false, detached: false, archived: false } : null;
}

function floors() {
    const list = [];
    const chat = getContext().chat;
    for (let id = chat.length - 1; id >= 0; id--) {
        const message = chat[id];
        if (!isReply(message) || session?.message === message) continue;
        const active = activeSwipe(message);
        const count = Math.max(active + 1, message.swipes?.length ?? 1);
        const versions = Array.from({ length: count }, (_, swipeId) => readView(message, swipeId));
        if (versions.some(Boolean)) list.push({ id, message, active, versions });
    }
    return list;
}

function writeCandidate(message, swipeId, record, text) {
    if (swipeId === activeSwipe(message)) {
        message.mes = text;
        (message.extra ??= {})[MODULE] = record;
    }
    if (typeof message.swipes?.[swipeId] === 'string') message.swipes[swipeId] = text;
    const swipe = message.swipe_info?.[swipeId];
    if (swipe) (swipe.extra ??= {})[MODULE] = { ...record };
}

function archiveCandidate(message, swipeId, current, raw) {
    const { text } = candidateOf(message, swipeId);
    if (typeof text !== 'string') return false;
    const { injection } = current;
    const prefill = Boolean(injection.prefill);
    const { parsed, recovered } = recoverStages(text, raw, injection.tags, { prefill });
    const record = buildRecord(parsed, injection);
    record.prefix = injection.tags.prefix;
    record.prefill = prefill;
    record.commit = current.commit;
    record.cleaned = current.commit && record.status === 'complete';
    if (record.cleaned && recovered) {
        const final = cleanUpMessage({
            getMessage: record.final, isImpersonate: false, isContinue: false,
            includeUserPromptBias: false, stoppingStrings: current.processor.stoppingStrings,
        });
        if (final.trim()) record.final = final;
        else record.cleaned = false;
    }
    const result = record.cleaned ? assemble(record.before, record.final, record.after) : text;
    writeCandidate(message, swipeId, record, result);
    return result !== text;
}

function reviseMessage(floor, swipeId, action) {
    const { id, message, versions } = floor;
    if (getContext().chat[id] !== message || session?.message === message || activeSwipe(message) !== swipeId) return;
    const view = versions[swipeId];
    if (!view?.archived) return;
    if (action === 'forget') {
        if (!window.confirm('清除当前候选的重写记录？聊天正文会保留。')) return;
        delete message.extra[MODULE];
        const extra = message.swipe_info?.[swipeId]?.extra;
        if (extra) delete extra[MODULE];
    } else {
        if (!view.cleaned || !view[action]) return;
        const label = action === 'draft' ? '初稿' : '终稿';
        const editNotice = view.detached ? '当前正文已编辑。' : '';
        if (!window.confirm(`${editNotice}将当前候选的聊天正文换成${label}？`)) return;
        const record = { ...message.extra[MODULE], view: action };
        writeCandidate(message, swipeId, record, assemble(record.before, record[action], record.after));
        updateMessageBlock(id, message);
    }
    saveChatDebounced();
    refreshFloor(id);
}

function stripForDisplay(text, context) {
    if (context.isUser || context.isSystem || context.isReasoning) return text;
    const id = Number(context.messageId);
    const current = session?.processor.messageId === id ? session : null;
    if (current && belongsToChat(current)) {
        return cleanText(text, current.injection.tags, {
            prefill: Boolean(current.injection.prefill), streaming: !current.processor.isFinished,
        });
    }
    const record = getContext().chat[id]?.extra?.[MODULE];
    return cleanText(text, tagsOf(record?.prefix ?? settings().prefix), { prefill: record?.prefill ?? settings().prefill });
}

function belongsToChat(current) {
    const context = getContext();
    return context.chat === current.chat && context.getCurrentChatId() === current.chatId;
}

function cleanHistory(messages, chat) {
    const tags = tagsOf(settings().prefix);
    const known = new Map();
    for (const message of chat) {
        const record = message.extra?.[MODULE];
        if (record?.status === 'complete' && !record.cleaned) known.set(message.mes, record);
    }
    const clean = text => {
        const record = known.get(text);
        return record ? cleanText(text, tagsOf(record.prefix), { prefill: record.prefill }) : cleanText(text, tags);
    };
    for (const message of messages) {
        if (message.role !== 'assistant') continue;
        if (typeof message.content === 'string') {
            message.content = clean(message.content);
        } else if (Array.isArray(message.content)) {
            message.content = message.content.map(part => part?.type === 'text' && typeof part.text === 'string'
                ? { ...part, text: clean(part.text) }
                : part);
        }
    }
}

/** 酒馆发送前的最后一个公开事件。其消息数组与主聊天提示词记录共享消息对象。 */
function onRequest(request) {
    const context = getContext();
    const processor = context.streamingProcessor;
    if (!request.stream || request.json_schema || !GENERATION_TYPES.has(request.type) || processor?.type !== request.type) return;
    if (!Array.isArray(request.messages) || context.mainApi !== 'openai' || processor.messageId !== -1) return;

    // 其他扩展也能触发同一事件。只处理酒馆为当前楼层装配的主聊天请求。
    const id = getNextMessageId(request.type);
    const prompt = itemizedPrompts.find(item => item.mesId === id)?.rawPrompt;
    if (!Array.isArray(prompt)) return;
    const hostMessages = new Set(prompt);
    if (!request.messages.some(message => hostMessages.has(message))) return;
    request.messages = request.messages.map(message => ({ ...message }));
    cleanHistory(request.messages, context.chat);
    if (!settings().enabled) return;
    const injection = buildInjection(settings());
    if (!injection) return;

    const placement = applyInjection(request, injection);
    if (session) stopSession();
    const current = session = {
        chat: context.chat, chatId: context.getCurrentChatId(), processor, injection,
        commit: settings().commit, startedAt: performance.now(), message: null, swipeId: null,
        renderTimer: null, rawSwipes: [],
    };
    lastInjection = { injection, placement };
    ui.refreshStatus();
    current.elapsedTimer = setInterval(() => refreshElapsed(current), 1000);
}

function elapsedOf(current) {
    return (current.endedAt ?? performance.now()) - current.startedAt;
}

function refreshElapsed(current) {
    const elapsed = elapsedOf(current);
    ui.refreshElapsed(elapsed);
    if (current.message) refreshFloorElapsed(current.processor.messageId, elapsed);
}

function refreshFloor(id) {
    if (Number.isInteger(id) && id >= 0) refreshCardOnly(id);
    ui.refreshComparison();
}

function refreshVisibleFloors() {
    for (const element of document.querySelectorAll('#chat .mes[mesid]')) {
        refreshCardOnly(Number(element.getAttribute('mesid')));
    }
    ui.refreshComparison();
}

function refreshCardOnly(id) {
    const message = getContext().chat[id];
    const current = session?.message && session.message === message ? session : null;
    let view = null;
    if (current) {
        const { injection, processor } = current;
        const parsed = parseStages(processor.result, injection.tags, { prefill: Boolean(injection.prefill), streaming: true });
        view = buildRecord(parsed, { at: 0 });
        view.liveStage = parsed?.stages.final.present ? 'final' : (parsed?.stages.critique.present ? 'critique' : 'draft');
    } else if (settings().enabled && isReply(message)) {
        view = readView(message);
    }
    renderFloorCard(id, view, {
        elapsed: current ? elapsedOf(current) : null,
        ticker: settings().ticker,
        frontendPreview: settings().frontendPreview,
        open: origin => ui.open('compare', { message, origin }),
        message,
        candidate: message?.swipe_id ?? 0,
    });
}

function onToken(text) {
    const current = session;
    if (!current || !belongsToChat(current) || getContext().streamingProcessor !== current.processor) return;
    current.rawSwipes = current.processor.swipes.slice();
    const id = current.processor.messageId;
    const message = current.chat[id];
    if (!isReply(message)) return;
    if (current.message === null) {
        current.message = message;
        current.swipeId = activeSwipe(message);
        ui.refreshComparison();
    }
    if (current.renderTimer !== null) return;
    current.renderTimer = setTimeout(() => {
        current.renderTimer = null;
        if (session === current && current.chat[id] === message) refreshCardOnly(id);
    }, 100);
}

function stopSession() {
    const current = session;
    session = undefined;
    if (current) {
        clearTimeout(current.renderTimer);
        clearInterval(current.elapsedTimer);
    }
    ui.refreshStatus();
    return current;
}

function finishSession(id, completed) {
    const current = stopSession();
    if (!current || !belongsToChat(current)) return;
    const message = current.chat[id];
    if (!isReply(message) || (current.message && current.message !== message)) return;
    const swipeId = activeSwipe(message);
    if (current.swipeId !== null && current.swipeId !== swipeId) return;

    // 空占位不是模型回复。中断时只处理宿主已显示的内容。
    if (current.processor.result && message.mes && message.mes !== '...') {
        const raw = completed ? removeReasoningFromString(current.processor.result) : undefined;
        const changed = archiveCandidate(message, swipeId, current, raw);
        if (completed) {
            for (let offset = 1; offset <= current.processor.swipes.length; offset++) {
                const alternate = current.rawSwipes[offset - 1];
                archiveCandidate(message, swipeId + offset, current, alternate && removeReasoningFromString(alternate));
            }
        } else {
            saveChatDebounced();
        }
        if (changed || !completed) updateMessageBlock(id, message);
    }
    refreshFloor(id);
}

function onMessageReceived(id, type) {
    const current = session;
    if (current && current.processor.type === type && current.processor.messageId === id) {
        finishSession(id, !current.processor.isStopped);
    }
}

function onGenerationEnded() {
    const current = session;
    if (!current) return;
    current.endedAt ??= performance.now();
    clearInterval(current.elapsedTimer);
    refreshElapsed(current);
    // 正常结束和手动停止都可能先解锁，再由宿主写入最后一批文本并发 MESSAGE_RECEIVED。
    const { processor } = current;
    if (processor.messageId >= 0 && !processor.isStopped) return;
    finishSession(processor.messageId, false);
}

jQuery(async () => {
    try {
        defaults = await readDefaults();
    } catch (error) {
        configError = `默认配置读取失败（${error.message}）`;
        console.error('[SPR]', error);
    }
    const state = initializeSettings();
    ui = mountWorkbench({ state, floors, reviseMessage, streamSupport, notify,
        getStatus: () => ({ elapsed: session ? elapsedOf(session) : null, configError, lastInjection }),
        save: (refresh = false) => {
            saveSettingsDebounced();
            if (refresh) refreshVisibleFloors();
        },
        importLibrary: data => importPromptLibrary(data, state, defaults),
        resetLibrary: async () => {
            defaults = await readDefaults();
            configError = '';
            Object.assign(state, defaults, { templates: templateMap(defaults.templates), presets: presetMap(defaults.presets) });
        },
    });

    const formatter = getContext().messageFormatter;
    formatter.addHook(stripForDisplay, { stage: formatter.stage.BEFORE_REGEX, order: formatter.order.EARLY });
    eventSource.on(event_types.CHAT_COMPLETION_SETTINGS_READY, onRequest);
    eventSource.on(event_types.STREAM_TOKEN_RECEIVED, onToken);
    eventSource.makeFirst(event_types.MESSAGE_RECEIVED, onMessageReceived);
    eventSource.on(event_types.GENERATION_ENDED, onGenerationEnded);
    eventSource.on(event_types.GENERATION_STOPPED, onGenerationEnded);
    for (const event of [event_types.CHARACTER_MESSAGE_RENDERED, event_types.MESSAGE_UPDATED, event_types.MESSAGE_EDITED]) {
        eventSource.on(event, id => Number.isInteger(id) ? refreshFloor(id) : refreshVisibleFloors());
    }
    eventSource.on(event_types.MESSAGE_SWIPED, id => {
        const message = getContext().chat[id];
        // 酒馆已把旧候选的 extra 同步到 swipe_info，新候选不能继承这份记录。
        if (message?.extra && message.swipe_id === message.swipes?.length) delete message.extra[MODULE];
        ui.followActiveSwipe(message);
        refreshFloor(id);
    });
    eventSource.on(event_types.MESSAGE_SWIPE_DELETED, ({ messageId, swipeId }) => {
        ui.shiftDeletedSwipe(getContext().chat[messageId], swipeId);
        refreshFloor(messageId);
    });
    for (const event of [event_types.MESSAGE_DELETED, event_types.MORE_MESSAGES_LOADED]) {
        eventSource.on(event, refreshVisibleFloors);
    }
    eventSource.on(event_types.CHAT_CHANGED, () => {
        lastInjection = undefined;
        stopSession();
        ui.resetComparison();
        refreshVisibleFloors();
    });
    for (const event of [event_types.MAIN_API_CHANGED, event_types.SETTINGS_UPDATED, event_types.CHATCOMPLETION_SOURCE_CHANGED, event_types.CHATCOMPLETION_MODEL_CHANGED]) {
        eventSource.on(event, ui.refreshStatus);
    }
    document.querySelector('#stream_toggle')?.addEventListener('change', () => queueMicrotask(ui.refreshStatus));
    refreshVisibleFloors();
});
