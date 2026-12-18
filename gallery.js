// Ace Character Grid - GPL-3.0-or-later

import { characters, deleteCharacter, selectCharacterById } from '../../../../script.js';
import { renderTemplateAsync } from '../../../../scripts/templates.js';

const { eventSource, eventTypes, getThumbnailUrl, translate, Popup, POPUP_TYPE, POPUP_RESULT } = SillyTavern.getContext();
const libraryEvents = [eventTypes.CHARACTER_EDITED, eventTypes.CHARACTER_RENAMED,
    eventTypes.CHARACTER_DUPLICATED, eventTypes.CHARACTER_DELETED];
const HASH_SEED = [2, 2, 0, 9, 8, 1].reduce((hash, value) => Math.imul(hash ^ value, 16777619), 2166136261);

function nameId(avatar) {
    let hash = HASH_SEED;
    for (let i = 0; i < avatar.length; i++) hash = Math.imul(hash ^ avatar.charCodeAt(i), 16777619);
    return `acg-name-${(hash >>> 0).toString(36)}`;
}

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

function icon(name) {
    const node = element('i', `fa-solid fa-${name}`);
    node.setAttribute('aria-hidden', 'true');
    return node;
}

function button(action, label, symbol) {
    const node = element('button');
    node.type = 'button';
    node.dataset.action = action;
    node.setAttribute('aria-label', label);
    node.title = label;
    if (symbol) node.append(icon(symbol));
    return node;
}

function favourite(character) {
    const value = character.data?.extensions?.fav ?? character.fav;
    return value === true || value === 'true' || value === 1;
}

function lastChat({ date_last_chat: value }) {
    return Number.isFinite(value) ? value : (typeof value === 'string' && Date.parse(value)) || 0;
}

function displayName(character) {
    return (typeof character.name === 'string' && character.name.trim()) || translate('Untitled character', 'acg.untitled');
}

function addDeleteButton(card, plate) {
    const remove = button('delete', translate('Delete', 'acg.delete'), 'trash-can');
    remove.className = 'acg-card__delete';
    plate.id = nameId(card.dataset.avatar);
    remove.setAttribute('aria-describedby', plate.id);
    card.append(remove);
}

function createCard(character, showDelete, warn) {
    const { avatar } = character;
    const name = displayName(character);
    const fav = favourite(character);
    const card = element('article', 'acg-card');
    card.dataset.avatar = avatar;
    const label = translate('Open chat with {name}', 'acg.open').replace('{name}', () => name);
    const open = button('open', fav ? `${label}. ${translate('Favourite', 'acg.favourite')}` : label);
    open.className = 'acg-card__open';
    open.title = name;

    const frame = element('span', 'acg-card__image-frame');
    const fallback = icon('user');
    fallback.classList.add('acg-card__fallback');
    frame.append(fallback);
    if (avatar !== 'none') {
        const image = element('img', 'acg-card__image');
        image.alt = '';
        image.draggable = false;
        image.loading = 'lazy';
        image.decoding = 'async';
        try {
            image.src = getThumbnailUrl('avatar', avatar);
            frame.append(image);
        } catch (error) {
            warn('thumbnail', error);
        }
    }
    const plate = element('span', 'acg-card__name');
    if (fav) {
        const star = icon('star');
        star.classList.add('acg-card__favourite');
        plate.append(star);
    }
    plate.append(element('span', 'acg-card__name-text', name));
    frame.append(plate);
    open.append(frame);
    card.append(open);
    if (showDelete) addDeleteButton(card, plate);
    return card;
}

function pager(page, pages, label) {
    const nav = element('nav', 'acg-pager');
    nav.setAttribute('aria-label', label);
    const previous = button('previous', translate('Previous', 'acg.previous'), 'arrow-left');
    const next = button('next', translate('Next', 'acg.next'), 'arrow-right');
    previous.append(element('span', '', previous.title));
    next.prepend(element('span', '', next.title));
    previous.disabled = page === 1;
    next.disabled = page === pages;
    const jump = element('select', 'acg-jump');
    jump.setAttribute('aria-label', translate('Go to page', 'acg.jump'));
    for (let i = 1; i <= pages; i++) jump.add(new Option(`${i} / ${pages}`, i, false, i === page));
    nav.append(previous, jump, next);
    return nav;
}

function bindGestures(root) {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    let press, revealed, blocked;

    function cancel(event) {
        if (!press || (event && press.id !== event.pointerId)) return;
        if (event && event.type !== 'pointerup') blocked = press.open;
        clearTimeout(press.timer);
        press = null;
    }

    function clear() {
        cancel();
        revealed?.classList.remove('acg-card--actions-visible');
        revealed = blocked = null;
    }

    root.addEventListener('pointerdown', event => {
        if (!event.isPrimary) {
            if (press) blocked = press.open;
            cancel();
            return;
        }
        if (event.target.closest('.acg-card__delete')) return;
        clear();
        const open = event.target.closest('.acg-card__open');
        if (!open || event.button !== 0 || event.pointerType === 'mouse' || root.hasAttribute('aria-busy')) return;
        open.setPointerCapture?.(event.pointerId);
        const timer = setTimeout(() => {
            blocked = open;
            revealed = open.closest('.acg-card');
            revealed.classList.add('acg-card--actions-visible');
        }, 420);
        press = { open, timer, id: event.pointerId, x: event.clientX, y: event.clientY };
    }, options);
    root.addEventListener('pointermove', event => {
        if (!press || event.pointerId !== press.id) return;
        if (Math.abs(event.clientX - press.x) > 10 || Math.abs(event.clientY - press.y) > 10) {
            blocked = press.open;
            cancel();
        }
    }, options);
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) root.addEventListener(type, cancel, options);
    root.addEventListener('contextmenu', event => {
        const open = event.target.closest('.acg-card__open');
        if (open && (open === press?.open || open === blocked)) event.preventDefault();
    }, options);
    return {
        clear,
        suppress: (target, event) => target === blocked && (event.detail !== 0 || Boolean(event.pointerType)),
        destroy() { clear(); controller.abort(); },
    };
}

export function mountGallery(settings, { isHome, onLeave, warn }) {
    const root = element('main');
    root.id = 'ace-character-grid-root';
    root.setAttribute('aria-label', 'Ace Character Grid');
    const region = element('div', 'acg-results');
    const status = element('span', 'acg-visually-hidden');
    status.setAttribute('role', 'status');
    root.append(region, status);
    let source = [];
    let records = [];
    let page = 1;
    let frame = 0;
    let dirty = false;
    let busy = false;
    let deleting = false;
    let destroyed = false;
    let gestures, confirmation;

    function render(reset = false) {
        gestures?.clear();
        const size = settings.pageSize;
        const pages = Math.max(1, Math.ceil(records.length / size));
        const label = translate('Page {page} of {pages}', 'acg.page');
        if (page > pages) reset = true;
        page = Math.max(1, Math.min(page, pages));
        const pageLabel = label.replace('{page}', page).replace('{pages}', pages);
        if (records.length) {
            const grid = element('div', 'acg-grid');
            const end = Math.min(page * size, records.length);
            for (let i = (page - 1) * size; i < end; i++) {
                grid.append(createCard(records[i], settings.showDelete, warn));
            }
            if (pages > 1) region.replaceChildren(grid, pager(page, pages, pageLabel));
            else region.replaceChildren(grid);
            status.textContent = pageLabel;
        } else {
            const empty = element('div', 'acg-empty');
            const title = translate('No characters yet', 'acg.empty');
            empty.append(icon('address-card'), element('strong', '', title));
            empty.append(element('span', '', translate('Import a character in SillyTavern to see it here.', 'acg.emptyHint')));
            status.textContent = title;
            region.replaceChildren(empty);
        }
        if (reset) root.scrollTop = 0;
    }

    function refresh() {
        dirty = false;
        source = characters.slice();
        records = source.filter(item => typeof item?.avatar === 'string' && item.avatar.trim())
            .sort((a, b) => lastChat(b) - lastChat(a));
        render();
    }

    function scheduleRefresh() {
        dirty = true;
        if (busy || frame || destroyed) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            if (!busy && isHome()) refresh();
        });
    }

    function drawerChanged() {
        if (dirty || destroyed) return;
        // Ignore drawer-only pagination.
        if (characters.length !== source.length || characters.some((item, i) => item !== source[i])) scheduleRefresh();
    }

    function changePage(next) {
        if (busy || next === page) return;
        page = next;
        render(true);
        region.querySelector('.acg-card__open')?.focus({ preventScroll: true });
    }

    function configure(key) {
        root.style.setProperty('--acg-columns', settings.gridColumns);
        root.style.setProperty('--acg-custom-gradient', settings.customGradient);
        root.style.setProperty('--acg-custom-text', settings.customText);
        root.dataset.auto = settings.gridColumns === 'auto';
        root.dataset.dense = Number(settings.gridColumns) >= 7;
        root.dataset.mobileColumns = settings.mobileColumns;
        root.dataset.cardTheme = settings.cardTheme;
        root.dataset.twoLines = settings.twoLines;
        if (!key || key === 'showDelete') {
            gestures?.destroy();
            gestures = settings.showDelete ? bindGestures(root) : null;
            for (const card of region.querySelectorAll('.acg-card')) {
                if (settings.showDelete) addDeleteButton(card, card.querySelector('.acg-card__name'));
                else card.querySelector('.acg-card__delete')?.remove();
            }
        } else if (key === 'pageSize') {
            page = 1;
            render(true);
        }
    }

    function missing() {
        status.textContent = translate('This character is no longer available.', 'acg.missing');
        globalThis.toastr?.warning(status.textContent);
        scheduleRefresh();
    }

    async function confirmDelete(character) {
        const { avatar } = character;
        const name = displayName(character);
        const content = await renderTemplateAsync('deleteConfirm');
        if (destroyed || !isHome() || !settings.showDelete) return;
        if (!content) throw new Error('Missing deletion template');
        const popup = new Popup(content, POPUP_TYPE.CONFIRM, '', { defaultResult: POPUP_RESULT.NEGATIVE });
        const title = translate('Delete “{name}”?', 'acg.deleteTitle').replace('{name}', () => name);
        popup.content.prepend(element('h3', '', title));
        const checkbox = popup.content.querySelector('#del_char_checkbox');
        const controller = new AbortController();
        confirmation = { popup, controller };
        const result = popup.show();
        popup.dlg.dispatchEvent(new CustomEvent('acg:delete-confirm', {
            bubbles: true, detail: { avatar, signal: controller.signal },
        }));
        if (await result !== POPUP_RESULT.AFFIRMATIVE || destroyed || !isHome() || !settings.showDelete) return;
        if (characters.find(item => item?.avatar === avatar) !== character || displayName(character) !== name) return missing();
        // Native deletion emits two chat changes.
        deleting = true;
        if (await deleteCharacter(avatar, { deleteChats: Boolean(checkbox?.checked) })) dirty = true;
    }

    async function act(target, action) {
        busy = true;
        root.setAttribute('aria-busy', 'true');
        try {
            const avatar = target.closest('.acg-card').dataset.avatar;
            const index = characters.findIndex(item => item?.avatar === avatar);
            if (index < 0) return missing();
            if (action === 'open') await selectCharacterById(index, { switchMenu: false });
            else if (settings.showDelete) await confirmDelete(characters[index]);
        } catch (error) {
            if (destroyed) return;
            warn(action, error);
            status.textContent = action === 'open' ? translate('Could not open this character.', 'acg.openError')
                : translate('Could not delete this character.', 'acg.deleteError');
            globalThis.toastr?.error(status.textContent);
        } finally {
            confirmation?.controller.abort();
            confirmation = null;
            deleting = busy = false;
            if (!destroyed) {
                root.removeAttribute('aria-busy');
                if (!isHome()) onLeave();
                else if (dirty) scheduleRefresh();
            }
        }
    }

    function handleClick(event) {
        const target = event.target.closest('button[data-action]');
        if (!target || target.disabled || busy || destroyed || !isHome()) return;
        const action = target.dataset.action;
        if (action === 'previous' || action === 'next') changePage(page + (action === 'next' ? 1 : -1));
        else if (action === 'open' || action === 'delete') {
            if (action === 'open' && gestures?.suppress(target, event)) return;
            void act(target, action);
        }
    }

    root.addEventListener('click', handleClick);
    root.addEventListener('error', event => {
        if (event.target.matches?.('.acg-card__image')) event.target.remove();
    }, true);
    region.addEventListener('change', event => {
        if (event.target.matches('.acg-jump')) changePage(Number(event.target.value));
    });
    configure();
    refresh();
    document.body.append(root);
    document.body.classList.add('acg-active');
    for (const event of libraryEvents) eventSource.on(event, scheduleRefresh);
    eventSource.on(eventTypes.CHARACTER_PAGE_LOADED, drawerChanged);

    return {
        configure,
        get deleting() { return deleting; },
        destroy() {
            destroyed = true;
            if (frame) cancelAnimationFrame(frame);
            confirmation?.controller.abort();
            const popup = confirmation?.popup;
            if (popup?.dlg.matches('[open]:not([closing])')) void popup.completeCancelled();
            gestures?.destroy();
            for (const event of libraryEvents) eventSource.removeListener(event, scheduleRefresh);
            eventSource.removeListener(eventTypes.CHARACTER_PAGE_LOADED, drawerChanged);
            root.remove();
            for (const image of region.querySelectorAll('img')) {
                if (!image.complete) image.removeAttribute('src');
            }
            region.replaceChildren();
            document.body.classList.remove('acg-active');
            source = records = [];
        },
    };
}
