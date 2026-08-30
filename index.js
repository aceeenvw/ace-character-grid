// Ace Character Grid
// Copyright (C) 2026 aceenvw
// SPDX-License-Identifier: GPL-3.0-or-later

import { deleteCharacter } from '../../../../script.js';
import { Popup } from '../../../../scripts/popup.js';
import { renderTemplateAsync } from '../../../../scripts/templates.js';

const MODULE_NAME = 'ace-character-grid';
const EXTENSION_NAME = String(import.meta.url).match(/\/scripts\/extensions\/(.+)\/[^/]+$/)?.[1]
    || MODULE_NAME;
const ROOT_ID = 'ace-character-grid-root';
const SETTINGS_CLASS = 'ace-character-grid-settings';
const SETTINGS_ANCHOR = '.ace-entry-track-settings';
const BODY_CLASS = 'acg-active';
const TAG = 'ACG';

const DEFAULT_SETTINGS = Object.freeze({
    pageSize: 48,
    gridColumns: '6',
    cardTheme: 'dark',
    customGradient: '#08090b',
    customText: '#f5f5f6',
});

const PAGE_SIZE_VALUES = new Set([24, 48, 96]);
const GRID_COLUMN_VALUES = new Set(['auto', '3', '4', '5', '6', '7', '8', '9', '10']);
const CARD_THEME_VALUES = new Set(['dark', 'light', 'custom']);
const HEX_COLOR_PATTERN = /^#[\da-f]{6}$/i;

const STRINGS = {
    en: {
        title: 'Ace Character Grid',
        favourite: 'Favourite',
        open: 'Open chat with {name}',
        delete: 'Delete',
        deleteTitle: 'Delete the character?',
        previous: 'Previous',
        next: 'Next',
        page: 'Page {page} of {pages}',
        empty: 'No characters yet',
        emptyHint: 'Import a character in SillyTavern to see it here.',
        untitled: 'Untitled character',
        openError: 'Could not open this character.',
        deleteError: 'Could not delete this character.',
        missing: 'This character is no longer available.',
    },
    ru: {
        title: 'Сетка персонажей Ace',
        favourite: 'Избранное',
        open: 'Открыть чат с персонажем {name}',
        delete: 'Удалить',
        deleteTitle: 'Удалить персонажа?',
        previous: 'Назад',
        next: 'Вперёд',
        page: 'Страница {page} из {pages}',
        empty: 'Персонажей пока нет',
        emptyHint: 'Импортируйте персонажа в SillyTavern, чтобы увидеть его здесь.',
        untitled: 'Безымянный персонаж',
        openError: 'Не удалось открыть этого персонажа.',
        deleteError: 'Не удалось удалить этого персонажа.',
        missing: 'Этот персонаж больше недоступен.',
    },
};

const HASH_DELTAS = Uint8Array.of(2, 2, 0, 9, 8, 1);
const HASH_SEED = HASH_DELTAS.reduce(
    (hash, value) => Math.imul(hash ^ value, 16777619) >>> 0,
    2166136261,
);

const state = {
    context: null,
    settings: null,
    root: null,
    settingsRoot: null,
    records: null,
    recordByAvatar: new Map(),
    listeners: [],
    busyAvatars: new Set(),
    page: 1,
    renderFrame: 0,
    pressTimer: 0,
    pressStartX: 0,
    pressStartY: 0,
    pressRevealed: false,
    suppressOpenAvatar: '',
    settingsKey: '',
    uiLanguage: '',
    lifecycle: 0,
    ready: false,
};

const warn = (step, error) => console.warn(`[${TAG}] ${step}`, error);

function refreshContext() {
    state.context = SillyTavern.getContext();
    return state.context;
}

function getLanguage() {
    const locale = state.context?.getCurrentLocale?.() || 'en';
    return String(locale).toLowerCase().split(/[-_]/)[0] === 'ru' ? 'ru' : 'en';
}

function text(key, values = {}) {
    const value = STRINGS[getLanguage()]?.[key] ?? STRINGS.en[key] ?? key;
    return value.replace(/\{(\w+)\}/g, (match, name) => (
        Object.hasOwn(values, name) ? String(values[name]) : match
    ));
}

function loadSettings() {
    const context = refreshContext();
    const stored = context.extensionSettings[MODULE_NAME];

    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
        context.extensionSettings[MODULE_NAME] = structuredClone(DEFAULT_SETTINGS);
    }

    state.settings = context.extensionSettings[MODULE_NAME];
    if (!PAGE_SIZE_VALUES.has(Number(state.settings.pageSize))) {
        state.settings.pageSize = DEFAULT_SETTINGS.pageSize;
    } else {
        state.settings.pageSize = Number(state.settings.pageSize);
    }
    if (!GRID_COLUMN_VALUES.has(String(state.settings.gridColumns))) {
        state.settings.gridColumns = DEFAULT_SETTINGS.gridColumns;
    } else {
        state.settings.gridColumns = String(state.settings.gridColumns);
    }
    if (!CARD_THEME_VALUES.has(String(state.settings.cardTheme))) {
        state.settings.cardTheme = DEFAULT_SETTINGS.cardTheme;
    } else {
        state.settings.cardTheme = String(state.settings.cardTheme);
    }
    for (const key of ['customGradient', 'customText']) {
        const value = String(state.settings[key] ?? '');
        state.settings[key] = HEX_COLOR_PATTERN.test(value)
            ? value.toLowerCase()
            : DEFAULT_SETTINGS[key];
    }
}

function getSettingsKey() {
    return [
        state.settings.pageSize,
        state.settings.gridColumns,
        state.settings.cardTheme,
        state.settings.customGradient,
        state.settings.customText,
    ].join(':');
}

function stableId(value) {
    let hash = HASH_SEED;
    for (let index = 0; index < value.length; index += 1) {
        hash = Math.imul(hash ^ value.charCodeAt(index), 16777619) >>> 0;
    }
    return `acg-name-${hash.toString(36)}`;
}

function isFavourite(character) {
    const value = character?.data?.extensions?.fav ?? character?.fav;
    return value === true || value === 'true' || value === 1;
}

function toTimestamp(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? 0 : parsed;
}

function normalizeCharacters() {
    const context = refreshContext();
    const records = (Array.isArray(context.characters) ? context.characters : [])
        .map((character, sourceIndex) => {
            const avatarKey = typeof character?.avatar === 'string' ? character.avatar.trim() : '';
            if (!avatarKey) return null;

            let avatarUrl = '';
            try {
                avatarUrl = context.getThumbnailUrl('avatar', avatarKey);
            } catch (error) {
                warn('thumbnail', error);
            }

            return {
                avatarKey,
                avatarUrl,
                favourite: isFavourite(character),
                name: typeof character?.name === 'string' && character.name.trim()
                    ? character.name.trim()
                    : text('untitled'),
                dateLastChat: toTimestamp(character?.date_last_chat),
                sourceIndex,
            };
        })
        .filter(Boolean);

    records.sort((left, right) => (
        right.dateLastChat - left.dateLastChat || left.sourceIndex - right.sourceIndex
    ));
    state.recordByAvatar = new Map(records.map((record) => [record.avatarKey, record]));
    return records;
}

function getRecords() {
    state.records ??= normalizeCharacters();
    return state.records;
}

function getPageData() {
    const records = getRecords();
    const pageSize = Number(state.settings.pageSize);
    const pages = Math.max(1, Math.ceil(records.length / pageSize));
    state.page = Math.min(Math.max(1, state.page), pages);
    const start = (state.page - 1) * pageSize;
    return { items: records.slice(start, start + pageSize), pages, total: records.length };
}

function createIcon(className) {
    const icon = document.createElement('i');
    icon.className = className;
    icon.setAttribute('aria-hidden', 'true');
    return icon;
}

function createImage(record) {
    const frame = document.createElement('span');
    frame.className = 'acg-card__image-frame';

    const fallback = document.createElement('span');
    fallback.className = 'acg-card__fallback';
    fallback.append(createIcon('fa-solid fa-user'));
    frame.append(fallback);

    if (!record.avatarUrl) return frame;

    const image = document.createElement('img');
    image.className = 'acg-card__image';
    image.src = record.avatarUrl;
    image.alt = '';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.addEventListener('error', () => image.remove(), { once: true });
    frame.append(image);
    return frame;
}

function createCard(record) {
    const article = document.createElement('article');
    article.className = 'acg-card';

    const nameId = stableId(record.avatarKey);
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'acg-card__open';
    open.dataset.action = 'open';
    open.dataset.avatar = record.avatarKey;
    const openLabel = text('open', { name: record.name });
    open.setAttribute('aria-label', record.favourite
        ? `${openLabel}. ${text('favourite')}`
        : openLabel);
    open.title = record.name;
    open.disabled = state.busyAvatars.has(record.avatarKey);

    const name = document.createElement('span');
    name.id = nameId;
    name.className = 'acg-card__name';

    if (record.favourite) {
        const favourite = document.createElement('span');
        favourite.className = 'acg-card__favourite';
        favourite.setAttribute('aria-hidden', 'true');
        favourite.append(createIcon('fa-solid fa-star'));
        name.append(favourite);
    }

    const nameText = document.createElement('span');
    nameText.className = 'acg-card__name-text';
    nameText.textContent = record.name;
    name.append(nameText);

    const image = createImage(record);
    image.append(name);
    open.append(image);

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'acg-card__delete';
    remove.dataset.action = 'delete';
    remove.dataset.avatar = record.avatarKey;
    remove.setAttribute('aria-label', text('delete'));
    remove.setAttribute('aria-describedby', nameId);
    remove.disabled = state.busyAvatars.has(record.avatarKey);
    remove.append(createIcon('fa-solid fa-trash-can'));

    article.append(open, remove);
    return article;
}

function createPager(pages) {
    const pager = document.createElement('nav');
    pager.className = 'acg-pager';
    pager.setAttribute('aria-label', text('page', { page: state.page, pages }));

    const previous = document.createElement('button');
    previous.type = 'button';
    previous.dataset.action = 'previous';
    previous.disabled = state.page === 1;
    previous.append(createIcon('fa-solid fa-arrow-left'), document.createTextNode(text('previous')));

    const label = document.createElement('span');
    label.className = 'acg-pager__label';
    label.textContent = text('page', { page: state.page, pages });

    const next = document.createElement('button');
    next.type = 'button';
    next.dataset.action = 'next';
    next.disabled = state.page === pages;
    next.append(document.createTextNode(text('next')), createIcon('fa-solid fa-arrow-right'));

    pager.append(previous, label, next);
    return pager;
}

function ensureRoot() {
    let root = document.getElementById(ROOT_ID);
    if (!(root instanceof HTMLElement)) {
        root = document.createElement('section');
        root.id = ROOT_ID;
        root.hidden = true;
        root.setAttribute('aria-label', text('title'));
        root.addEventListener('click', handleRootClick);
        root.addEventListener('pointerdown', handlePointerDown);
        root.addEventListener('pointermove', handlePointerMove);
        root.addEventListener('pointerup', handlePointerEnd);
        root.addEventListener('pointercancel', handlePointerEnd);
        root.addEventListener('contextmenu', handleCardContextMenu);

        const heading = document.createElement('h1');
        heading.className = 'acg-visually-hidden';
        heading.textContent = text('title');

        const region = document.createElement('main');
        region.className = 'acg-results';

        const status = document.createElement('p');
        status.className = 'acg-status acg-visually-hidden';
        status.setAttribute('role', 'status');
        status.setAttribute('aria-live', 'polite');

        root.append(heading, region, status);
        document.body.append(root);
    }
    state.root = root;
    applyDisplayPreferences();
    return root;
}

function applyDisplayPreferences() {
    if (state.root && state.settings) {
        state.root.dataset.columns = state.settings.gridColumns;
        state.root.dataset.cardTheme = state.settings.cardTheme;
        state.root.style.setProperty('--acg-custom-gradient', state.settings.customGradient);
        state.root.style.setProperty('--acg-custom-text', state.settings.customText);
    }
}

function renderGallery() {
    const root = ensureRoot();
    const region = root.querySelector('.acg-results');
    if (!(region instanceof HTMLElement)) return;

    root.setAttribute('aria-label', text('title'));
    const heading = root.querySelector('h1');
    if (heading) heading.textContent = text('title');

    const { items, pages, total } = getPageData();
    const fragment = document.createDocumentFragment();

    if (items.length) {
        const grid = document.createElement('div');
        grid.className = 'acg-grid';
        items.forEach((record) => grid.append(createCard(record)));
        fragment.append(grid);
    } else {
        const empty = document.createElement('div');
        empty.className = 'acg-empty';
        const icon = createIcon('fa-solid fa-address-card');
        const title = document.createElement('strong');
        title.textContent = text('empty');
        const hint = document.createElement('span');
        hint.textContent = text('emptyHint');
        empty.append(icon, title, hint);
        fragment.append(empty);
    }

    if (total > Number(state.settings.pageSize)) {
        fragment.append(createPager(pages));
    }
    region.replaceChildren(fragment);
    state.uiLanguage = getLanguage();
}

function showError(key, error) {
    warn(key, error);
    const message = text(key);
    const status = state.root?.querySelector('.acg-status');
    if (status) status.textContent = message;
    globalThis.toastr?.error?.(message, text('title'));
}

function showNotice(key) {
    const message = text(key);
    const status = state.root?.querySelector('.acg-status');
    if (status) status.textContent = message;
    globalThis.toastr?.warning?.(message, text('title'));
}

function findCurrentCharacter(avatarKey) {
    const context = refreshContext();
    const characters = Array.isArray(context.characters) ? context.characters : [];
    return characters.findIndex((character) => character?.avatar === avatarKey);
}

async function openCharacter(record, button) {
    const lifecycle = state.lifecycle;
    const index = findCurrentCharacter(record.avatarKey);
    if (index < 0) {
        invalidateRecords();
        showNotice('missing');
        return;
    }

    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    try {
        await state.context.selectCharacterById(index, { switchMenu: false });
        if (state.ready && state.lifecycle === lifecycle) updateVisibility();
    } catch (error) {
        showError('openError', error);
    } finally {
        button.disabled = false;
        button.removeAttribute('aria-busy');
    }
}

async function confirmDelete(record, button) {
    if (state.busyAvatars.has(record.avatarKey)) return;
    const lifecycle = state.lifecycle;
    state.busyAvatars.add(record.avatarKey);
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');

    let deleteChats = false;
    let refresh = false;
    try {
        const content = await renderTemplateAsync('deleteConfirm');
        if (!state.ready || state.lifecycle !== lifecycle) return;
        const confirmed = await Popup.show.confirm(text('deleteTitle'), content, {
            onClose: () => {
                deleteChats = Boolean(document.getElementById('del_char_checkbox')?.checked);
            },
        });
        if (!confirmed || !state.ready || state.lifecycle !== lifecycle) return;

        if (findCurrentCharacter(record.avatarKey) < 0) {
            refresh = true;
            showNotice('missing');
            return;
        }

        refresh = true;
        await deleteCharacter(record.avatarKey, { deleteChats });
    } catch (error) {
        showError('deleteError', error);
    } finally {
        state.busyAvatars.delete(record.avatarKey);
        if (refresh) {
            invalidateRecords();
        } else if (button.isConnected) {
            button.disabled = false;
            button.removeAttribute('aria-busy');
        }
    }
}

function changePage(direction) {
    state.page += direction;
    renderGallery();
    state.root?.scrollTo({ top: 0, behavior: 'instant' });
}

function clearPressTimer() {
    window.clearTimeout(state.pressTimer);
    state.pressTimer = 0;
}

function handlePointerDown(event) {
    if (event.pointerType === 'mouse' || event.button !== 0) return;
    const open = event.target instanceof Element ? event.target.closest('.acg-card__open') : null;
    if (!(open instanceof HTMLButtonElement)) return;

    if (state.suppressOpenAvatar && !state.pressRevealed) state.suppressOpenAvatar = '';
    clearPressTimer();
    state.pressRevealed = false;
    open.setPointerCapture?.(event.pointerId);
    state.pressStartX = event.clientX;
    state.pressStartY = event.clientY;
    state.pressTimer = window.setTimeout(() => {
        const avatar = open.dataset.avatar || '';
        state.root?.querySelectorAll('.acg-card--actions-visible').forEach((card) => {
            card.classList.remove('acg-card--actions-visible');
        });
        open.closest('.acg-card')?.classList.add('acg-card--actions-visible');
        state.suppressOpenAvatar = avatar;
        state.pressRevealed = true;
        state.pressTimer = 0;
    }, 420);
}

function handlePointerMove(event) {
    if (!state.pressTimer) return;
    if (Math.abs(event.clientX - state.pressStartX) > 10
        || Math.abs(event.clientY - state.pressStartY) > 10) {
        clearPressTimer();
    }
}

function handlePointerEnd() {
    clearPressTimer();
    if (!state.pressRevealed) return;
    state.pressRevealed = false;
}

function handleCardContextMenu(event) {
    const open = event.target instanceof Element ? event.target.closest('.acg-card__open') : null;
    if (open instanceof HTMLButtonElement && open.dataset.avatar === state.suppressOpenAvatar) {
        event.preventDefault();
    }
}

function handleRootClick(event) {
    const button = event.target instanceof Element ? event.target.closest('button[data-action]') : null;
    if (!(button instanceof HTMLButtonElement) || button.disabled) return;

    if (button.dataset.action === 'previous') return changePage(-1);
    if (button.dataset.action === 'next') return changePage(1);

    const avatar = button.dataset.avatar || '';
    const record = state.recordByAvatar.get(avatar);
    if (!record) return;
    if (button.dataset.action === 'open' && state.suppressOpenAvatar === avatar) {
        state.suppressOpenAvatar = '';
        return;
    }
    if (button.dataset.action === 'open') {
        state.suppressOpenAvatar = '';
        void openCharacter(record, button);
    }
    if (button.dataset.action === 'delete') {
        if (state.suppressOpenAvatar === avatar) state.suppressOpenAvatar = '';
        void confirmDelete(record, button);
    }
}

function syncSettingsControls() {
    if (!state.settingsRoot || !state.settings) return;
    const pageSize = state.settingsRoot.querySelector('#acg_page_size');
    const columns = state.settingsRoot.querySelector('#acg_grid_columns');
    const cardTheme = state.settingsRoot.querySelector('#acg_card_theme');
    const customGradient = state.settingsRoot.querySelector('#acg_custom_gradient');
    const customText = state.settingsRoot.querySelector('#acg_custom_text');
    const customColors = state.settingsRoot.querySelector('#acg_custom_colors');
    if (pageSize instanceof HTMLSelectElement) pageSize.value = String(state.settings.pageSize);
    if (columns instanceof HTMLSelectElement) columns.value = state.settings.gridColumns;
    if (cardTheme instanceof HTMLSelectElement) cardTheme.value = state.settings.cardTheme;
    if (customGradient instanceof HTMLInputElement) customGradient.value = state.settings.customGradient;
    if (customText instanceof HTMLInputElement) customText.value = state.settings.customText;
    if (customColors instanceof HTMLElement) customColors.hidden = state.settings.cardTheme !== 'custom';
}

function handleSettingsChange(event) {
    const control = event.target;
    if (!(control instanceof HTMLSelectElement || control instanceof HTMLInputElement)) return;
    if (event.type === 'input' && control.type !== 'color') return;

    let changed = false;
    if (control.id === 'acg_page_size' && PAGE_SIZE_VALUES.has(Number(control.value))) {
        state.settings.pageSize = Number(control.value);
        state.page = 1;
        changed = true;
        if (isLibraryVisible()) renderGallery();
    }
    if (control.id === 'acg_grid_columns' && GRID_COLUMN_VALUES.has(control.value)) {
        state.settings.gridColumns = control.value;
        changed = true;
        applyDisplayPreferences();
    }
    if (control.id === 'acg_card_theme' && CARD_THEME_VALUES.has(control.value)) {
        state.settings.cardTheme = control.value;
        changed = true;
        applyDisplayPreferences();
        syncSettingsControls();
    }
    const colorSetting = {
        acg_custom_gradient: 'customGradient',
        acg_custom_text: 'customText',
    }[control.id];
    const colorValue = control.value.toLowerCase();
    if (colorSetting
        && HEX_COLOR_PATTERN.test(colorValue)
        && state.settings[colorSetting] !== colorValue) {
        state.settings[colorSetting] = colorValue;
        changed = true;
        applyDisplayPreferences();
    }
    if (changed) {
        state.settingsKey = getSettingsKey();
        state.context.saveSettingsDebounced();
    }
}

async function mountSettings(lifecycle) {
    const host = document.getElementById('extensions_settings')
        || document.getElementById('extensions_settings2');
    if (!host) return;

    const existing = document.querySelector(`.${SETTINGS_CLASS}`);
    if (existing instanceof HTMLElement) {
        const anchor = host.querySelector(SETTINGS_ANCHOR);
        if (anchor instanceof HTMLElement) anchor.before(existing);
        else if (existing.parentElement !== host) host.append(existing);
        state.settingsRoot = existing;
        syncSettingsControls();
        return;
    }

    const html = await state.context.renderExtensionTemplateAsync(EXTENSION_NAME, 'settings');
    if (!state.ready || state.lifecycle !== lifecycle) return;
    if (typeof html !== 'string') throw new Error('Settings template is unavailable.');
    const template = document.createElement('template');
    template.innerHTML = html.trim();
    const settingsRoot = template.content.querySelector(`.${SETTINGS_CLASS}`);
    if (!(settingsRoot instanceof HTMLElement)) return;

    settingsRoot.addEventListener('change', handleSettingsChange);
    settingsRoot.addEventListener('input', handleSettingsChange);
    const anchor = host.querySelector(SETTINGS_ANCHOR);
    if (anchor instanceof HTMLElement) anchor.before(settingsRoot);
    else host.append(settingsRoot);
    state.settingsRoot = settingsRoot;
    syncSettingsControls();
}

function isLibraryVisible() {
    return state.context?.getCurrentChatId?.() === undefined;
}

function scheduleGalleryRender() {
    if (state.renderFrame || !state.ready || !isLibraryVisible()) return;
    state.renderFrame = window.requestAnimationFrame(() => {
        state.renderFrame = 0;
        if (isLibraryVisible()) renderGallery();
    });
}

function invalidateRecords({ resetPage = false } = {}) {
    state.records = null;
    state.recordByAvatar.clear();
    if (resetPage) state.page = 1;
    scheduleGalleryRender();
}

function updateVisibility() {
    refreshContext();
    const visible = isLibraryVisible();
    const root = ensureRoot();
    root.hidden = !visible;
    document.body.classList.toggle(BODY_CLASS, visible);
    if (visible) scheduleGalleryRender();
    return visible;
}

function handleChatChanged() {
    if (updateVisibility()) invalidateRecords({ resetPage: true });
}

function handleSettingsUpdated() {
    const previousKey = state.settingsKey;
    loadSettings();
    const nextKey = getSettingsKey();
    const language = getLanguage();
    const settingsChanged = previousKey !== nextKey;
    const languageChanged = state.uiLanguage !== language;
    state.settingsKey = nextKey;
    syncSettingsControls();
    if (settingsChanged) applyDisplayPreferences();
    if (settingsChanged || languageChanged) scheduleGalleryRender();
}

function listen(eventName, handler, first = false) {
    if (!eventName) return;
    const source = state.context.eventSource;
    if (first) source.makeFirst(eventName, handler);
    else source.on(eventName, handler);
    state.listeners.push([source, eventName, handler]);
}

function registerEvents() {
    const events = state.context.eventTypes;
    listen(events.CHAT_CHANGED, handleChatChanged, true);
    listen(events.SETTINGS_UPDATED, handleSettingsUpdated);

    for (const eventName of [
        events.CHARACTER_EDITED,
        events.CHARACTER_DELETED,
        events.CHARACTER_DUPLICATED,
        events.CHARACTER_RENAMED,
        events.CHARACTER_PAGE_LOADED,
    ]) {
        listen(eventName, () => invalidateRecords());
    }
}

async function start() {
    if (state.ready) return;
    state.ready = true;
    const lifecycle = ++state.lifecycle;
    refreshContext();
    loadSettings();
    state.settingsKey = getSettingsKey();
    state.uiLanguage = getLanguage();
    ensureRoot();
    registerEvents();
    updateVisibility();

    try {
        await mountSettings(lifecycle);
    } catch (error) {
        warn('settings', error);
    }
}

function init() {
    refreshContext();
    listen(state.context.eventTypes.APP_READY, () => {
        void start().catch((error) => warn('start', error));
    });
}

export function cleanup() {
    state.lifecycle += 1;
    for (const [source, eventName, handler] of state.listeners) {
        source.removeListener?.(eventName, handler);
    }
    state.listeners = [];
    window.cancelAnimationFrame(state.renderFrame);
    window.clearTimeout(state.pressTimer);
    state.root?.remove();
    state.settingsRoot?.remove();
    document.body.classList.remove(BODY_CLASS);
    state.context = null;
    state.settings = null;
    state.root = null;
    state.settingsRoot = null;
    state.records = null;
    state.recordByAvatar.clear();
    state.busyAvatars.clear();
    state.page = 1;
    state.renderFrame = 0;
    state.pressTimer = 0;
    state.pressRevealed = false;
    state.suppressOpenAvatar = '';
    state.settingsKey = '';
    state.uiLanguage = '';
    state.ready = false;
}

try {
    init();
} catch (error) {
    warn('init', error);
}
