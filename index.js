// Ace Character Grid
// Copyright (C) 2026 aceenvw
// SPDX-License-Identifier: GPL-3.0-or-later

import { neutralCharacterName } from '../../../../script.js';
import { SAFETY_CHAT, system_message_types } from '../../../../scripts/system-messages.js';

const MODULE_NAME = 'ace-character-grid';
const EXTENSION_NAME = new URL('.', import.meta.url).pathname.split('/scripts/extensions/').pop().replace(/\/$/, '');
const defaults = {
    pageSize: 48, gridColumns: '6', mobileColumns: '2',
    cardTheme: 'dark', customGradient: '#08090b', customText: '#f5f5f6',
    showDelete: true, twoLines: false,
};
const choices = {
    pageSize: [24, 48, 96],
    gridColumns: ['auto', '3', '4', '5', '6', '7', '8', '9', '10'],
    mobileColumns: ['2', '3'],
    cardTheme: ['dark', 'light', 'custom'],
};
const { eventSource, eventTypes, saveSettingsDebounced } = SillyTavern.getContext();
const warn = (step, error) => console.warn(`[ACG] ${step}`, error);
let settings, drawer, gallery;
let ready = false;
let frame = 0;
let generation = 0;

function validated(key, value) {
    const fallback = defaults[key];
    if (typeof fallback === 'boolean') return typeof value === 'boolean' ? value : fallback;
    if (choices[key]) {
        const normalized = key === 'pageSize' ? Number(value) : String(value);
        return choices[key].includes(normalized) ? normalized : fallback;
    }
    return typeof value === 'string' && /^#[\da-f]{6}$/i.test(value) ? value.toLowerCase() : fallback;
}

function loadSettings(storage) {
    const saved = storage[MODULE_NAME];
    settings = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
    for (const key of Object.keys(defaults)) settings[key] = validated(key, settings[key]);
    storage[MODULE_NAME] = settings;
}

function changeSetting({ target }) {
    const key = target.dataset.setting;
    if (!Object.hasOwn(defaults, key)) return;
    const value = validated(key, target.type === 'checkbox' ? target.checked : target.value);
    if (settings[key] === value) return;
    settings[key] = value;
    if (key === 'cardTheme') drawer.querySelector('#acg_custom_colors').hidden = value !== 'custom';
    saveSettingsDebounced();
    gallery?.configure(key);
}

async function mountSettings(context) {
    const host = document.getElementById('extensions_settings') || document.getElementById('extensions_settings2');
    if (!host) return;
    const html = await context.renderExtensionTemplateAsync(EXTENSION_NAME, 'settings');
    if (!ready || !html) return;
    const template = document.createElement('template');
    template.innerHTML = html.trim();
    drawer = template.content.firstElementChild;
    for (const control of drawer.querySelectorAll('[data-setting]')) {
        const value = settings[control.dataset.setting];
        if (control.type === 'checkbox') control.checked = value;
        else control.value = value;
    }
    drawer.querySelector('#acg_custom_colors').hidden = settings.cardTheme !== 'custom';
    drawer.addEventListener('change', changeSetting);
    drawer.addEventListener('input', changeSetting);
    const anchor = host.querySelector('.ace-entry-track-settings');
    if (anchor) anchor.before(drawer);
    else host.append(drawer);
}

function atHome() {
    const { characterId, groupId, getCurrentChatId, chat, name2 } = SillyTavern.getContext();
    if (characterId != null || groupId != null || getCurrentChatId() !== undefined) return false;
    if (!chat.length) return name2 !== neutralCharacterName;
    if (chat.length === 1 && chat[0] === SAFETY_CHAT[0]) return true;
    return chat.length <= 2 && chat.every(message =>
        message.extra?.type === system_message_types.WELCOME_PROMPT ||
        message.extra?.type === system_message_types.ASSISTANT_MESSAGE);
}

function leaveHome() {
    generation++;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    gallery?.destroy();
    gallery = null;
}

function beforeChatChange() {
    if (gallery?.deleting && atHome()) return;
    leaveHome();
}

function showHome() {
    if (!ready || gallery || frame || !atHome()) return;
    const token = ++generation;
    // Wait for native temporary-chat handlers.
    frame = requestAnimationFrame(async () => {
        frame = 0;
        if (!atHome()) return;
        try {
            const { mountGallery } = await import('./gallery.js');
            if (ready && generation === token && atHome()) {
                gallery = mountGallery(settings, { isHome: atHome, onLeave: leaveHome, warn });
            }
        } catch (error) {
            warn('gallery', error);
        }
    });
}

function start() {
    if (ready) return;
    ready = true;
    const context = SillyTavern.getContext();
    loadSettings(context.extensionSettings);
    eventSource.makeFirst(eventTypes.CHAT_CHANGED, beforeChatChange);
    eventSource.on(eventTypes.CHAT_CHANGED, showHome);
    showHome();
    void mountSettings(context).catch(error => warn('settings', error));
}

export function cleanup() {
    ready = false;
    eventSource.removeListener(eventTypes.APP_READY, start);
    eventSource.removeListener(eventTypes.CHAT_CHANGED, beforeChatChange);
    eventSource.removeListener(eventTypes.CHAT_CHANGED, showHome);
    leaveHome();
    drawer?.remove();
    drawer = null;
}

eventSource.on(eventTypes.APP_READY, start);
