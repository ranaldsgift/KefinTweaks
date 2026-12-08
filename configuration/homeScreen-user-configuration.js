// KefinTweaks User Home Screen Configuration
// Allows users to customize their home screen by re-ordering and enabling/disabling sections

(function() {
    'use strict';

    const LOG = (...args) => console.log('[KefinTweaks User HomeScreen Config]', ...args);
    const WARN = (...args) => console.warn('[KefinTweaks User HomeScreen Config]', ...args);
    const ERR = (...args) => console.error('[KefinTweaks User HomeScreen Config]', ...args);

    // All Jellyfin home section base IDs (homesection0-8)
    const JELLYFIN_HOME_SECTIONS = [
        'smalllibrarytiles',
        'librarybuttons',
        'resume',
        'resumeaudio',
        'resumebook',
        'nextup',
        'latestmedia',
        'livetv',
        'activerecordings'
    ];

    // Jellyfin native defaults when CustomPrefs has no/empty homesectionN
    // (jellyfin-web DEFAULT_SECTIONS / DisplayPreferencesController)
    const DEFAULT_NATIVE_HOME_SECTIONS = [
        'smalllibrarytiles',
        'resume',
        'resumeaudio',
        'resumebook',
        'livetv',
        'nextup',
        'latestmedia',
        'none',
        'none',
        'none'
    ];

    /**
     * Resolve a single native homesection slot the same way Jellyfin web does:
     * present non-empty value wins; otherwise use DEFAULT_NATIVE_HOME_SECTIONS[index].
     * Explicit "none" is kept (truthy string).
     */
    function resolveHomesectionValue(customPrefs, index) {
        const raw = customPrefs?.[`homesection${index}`];
        if (raw != null && String(raw).trim() !== '') {
            return String(raw).toLowerCase();
        }
        return DEFAULT_NATIVE_HOME_SECTIONS[index] || 'none';
    }

    // Map Jellyfin sections to their KefinTweaks equivalents
    // When a KefinTweaks section exists, it replaces the Jellyfin section in the UI
    const JELLYFIN_HOME_SECTIONS_MAP = {
        'smalllibrarytiles': 'my-media',
        'librarybuttons': 'my-media-small',
        'resume': 'continueWatching',
        'nextup': 'nextUp',
        'latestmedia': 'recently-added*' // Pattern match - any section starting with 'recently-added-'
    };

    /**
     * User whose Home prefs are being edited on mypreferenceshome / userpreferences.
     * Prefers ?userId= from the hash or query (admin editing another user); else session user.
     */
    /**
     * Resolve whose display prefs to load/save (URL userId or current user).
     * Always waits for login first so ApiClient has a current user before peeking.
     * Callers must await.
     */
    async function resolvePreferencesTargetUserId() {
        if (window.userHelper?.waitForLogin) {
            await window.userHelper.waitForLogin();
        }
        try {
            const hash = String(window.location.hash || '');
            const search = String(window.location.search || '');
            const tryParse = (src) => {
                if (!src) return null;
                const qIndex = src.indexOf('?');
                const queryPart = qIndex >= 0 ? src.slice(qIndex + 1) : src.replace(/^[?#]/, '');
                if (!queryPart) return null;
                try {
                    const params = new URLSearchParams(queryPart);
                    const id = params.get('userId');
                    if (id) return decodeURIComponent(String(id).replace(/\+/g, ' '));
                } catch (_) { /* fall through */ }
                const match = src.match(/[?&]userId=([^&]+)/i);
                if (match?.[1]) {
                    return decodeURIComponent(match[1].replace(/\+/g, ' '));
                }
                return null;
            };
            return tryParse(hash) || tryParse(search) || window.ApiClient?.getCurrentUserId?.() || null;
        } catch (_) {
            return window.ApiClient?.getCurrentUserId?.() || null;
        }
    }

    async function getEditorDisplayPreferences() {
        const userId = await resolvePreferencesTargetUserId();
        if (!userId) return null;
        const currentId = window.ApiClient?.getCurrentUserId?.();
        if (userId !== currentId && window.userHelper?.getUserDisplayPreferencesForUser) {
            return window.userHelper.getUserDisplayPreferencesForUser(userId);
        }
        if (!window.userHelper?.getUserDisplayPreferences) return null;
        const { promise } = await window.userHelper.getUserDisplayPreferences();
        return promise;
    }

    async function saveEditorDisplayPreferences(displayPrefs) {
        const userId = await resolvePreferencesTargetUserId();
        if (!userId || !displayPrefs) return false;
        if (window.userHelper?.updateDisplayPreferencesForUser) {
            return window.userHelper.updateDisplayPreferencesForUser(userId, displayPrefs, {
                updateCache: userId === window.ApiClient?.getCurrentUserId?.()
            });
        }
        return !!(await window.userHelper?.updateDisplayPreferences?.(displayPrefs));
    }

    /**
     * Flatten section groups into a flat array
     */
    function flattenSectionGroups(groups) {
        if (!Array.isArray(groups)) return [];
        const flattened = [];
        groups.forEach(group => {
            if (group && Array.isArray(group.sections)) {
                flattened.push(...group.sections);
            }
        });
        return flattened;
    }

    const SECTION_PREF_FIELD_COUNT = 21;
    const DEFAULT_PINNED_LIST_NAME = 'Pinned';
    const PINNED_LIST_ID_PREFIX = 'pinned-list-';
    const PINNED_PARENT_ID_PREFIX = 'pinned-parent-';
    /** Flex order slot for newly created pinned sections (admins can tune later). */
    const PINNED_DEFAULT_ORDER = 5;

    /** Live editor sections for native Save outbound merge (User > Home). */
    let activeUserHomeEditorSections = null;

    /** One-shot ApiClient.updateDisplayPreferences arm state. */
    let nativeHomeSaveMergeState = null;

    function createEmptyHomeScreen() {
        return {
            sections: [],
            pinnedLists: [],
            pinnedParents: []
            // pairNativeHomeSections omitted until user dirties the field
        };
    }

    function getServerPairNativeHomeSectionsDefault() {
        const settings = window.KefinHomeScreen?.getConfig?.()?.USER_HOME_SCREEN_SETTINGS
            || window.KefinHomeConfig2?.USER_HOME_SCREEN_SETTINGS
            || {};
        return settings.pairNativeHomeSections !== false;
    }

    /**
     * Effective pair-native setting: user override if present, else server default.
     */
    function resolvePairNativeHomeSections(homeScreen) {
        if (homeScreen && typeof homeScreen.pairNativeHomeSections === 'boolean') {
            return homeScreen.pairNativeHomeSections;
        }
        return getServerPairNativeHomeSectionsDefault();
    }

    /**
     * Disable all native Jellyfin home section slots (homesection0–9 = none).
     */
    function disableAllNativeHomeSections(customPrefs, { syncUi = false } = {}) {
        const prefs = customPrefs || {};
        let changed = false;
        for (let i = 0; i <= 9; i++) {
            const key = `homesection${i}`;
            const prev = prefs[key];
            const prevNorm = (!prev || prev === '') ? 'none' : String(prev).toLowerCase();
            if (prevNorm !== 'none' || prefs[key] !== 'none') {
                prefs[key] = 'none';
                if (prevNorm !== 'none' || prev !== 'none') changed = true;
            }
        }
        if (syncUi) {
            for (let i = 0; i <= 9; i++) {
                setNativeHomeSectionSelect(findNativeHomeSectionSelect(i + 1), 'none');
            }
        }
        if (changed) {
            LOG('Disabled all Jellyfin homesectionN (pair native off)');
        }
        return { slots: Array(10).fill('none'), changed };
    }

    function syncNativeHomeSectionsFromKefin(sections, customPrefs, homeScreen, { syncUi = false } = {}) {
        if (resolvePairNativeHomeSections(homeScreen)) {
            return enableJellyfinSectionsFromKefin(sections, customPrefs, { syncUi });
        }
        return disableAllNativeHomeSections(customPrefs, { syncUi });
    }

    function slugifyPinnedName(name) {
        return String(name || '')
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '') || 'list';
    }

    function getPinnedListSectionId(listName) {
        return `${PINNED_LIST_ID_PREFIX}${slugifyPinnedName(listName)}`;
    }

    function getPinnedParentSectionId(parentId) {
        return `${PINNED_PARENT_ID_PREFIX}${parentId}`;
    }

    function parseSectionPrefString(str) {
        if (!str || typeof str !== 'string') return null;
        const parts = str.split(';');
        while (parts.length < SECTION_PREF_FIELD_COUNT) parts.push('');
        const id = parts[0];
        if (!id) return null;
        const enabledRaw = parts[1];
        const enabled = enabledRaw === '' ? true : enabledRaw === 'true';
        const result = { id, enabled };
        if (parts[2] !== '') {
            const order = parseInt(parts[2], 10);
            if (!Number.isNaN(order)) result.order = order;
        }
        if (parts[3] !== '') {
            const ttl = parseInt(parts[3], 10);
            if (!Number.isNaN(ttl)) result.ttl = ttl;
        }
        if (parts[4] !== '') result.cardFormat = parts[4];
        if (parts[5] !== '') {
            if (parts[5] === 'true') result.animationEnabled = true;
            else if (parts[5] === 'false') result.animationEnabled = false;
        }
        if (parts[6] === 'true') result.hideName = true;
        else if (parts[6] === 'false') result.hideName = false;
        if (parts[7] === 'true') result.hideCardTitles = true;
        else if (parts[7] === 'false') result.hideCardTitles = false;
        if (parts[8] !== '') result.cardTitlePosition = parts[8];
        if (parts[9] !== '') result.borderStyle = parts[9];
        if (parts[10] !== '') result.spotlightLayout = parts[10];
        if (parts[11] !== '') result.spotlightSize = parts[11];
        if (parts[12] !== '') {
            const tileCount = parseInt(parts[12], 10);
            if (!Number.isNaN(tileCount)) result.spotlightTileCount = tileCount;
        }
        // Field 13: itemsLayout row|grid (legacy true→grid, false/empty→row)
        if (parts[13] === 'true' || parts[13] === 'grid') result.itemsLayout = 'grid';
        else if (parts[13] === 'row' || parts[13] === 'false') result.itemsLayout = 'row';
        if (parts[14] !== '') result.cardTitleCapitalization = parts[14];
        if (parts[15] !== '') result.cardTitleFontFamily = parts[15];
        if (parts[16] !== '') result.cardTitleFontSize = parts[16];
        // Field 17: borderColor CSS color string
        if (parts[17] !== '') result.borderColor = parts[17];
        // Field 18: cardTitleColor CSS color string
        if (parts[18] !== '') result.cardTitleColor = parts[18];
        // Field 19: useGaplessCards
        if (parts[19] === 'true') result.useGaplessCards = true;
        else if (parts[19] === 'false') result.useGaplessCards = false;
        // Field 20: renderMode Normal|Spotlight|Random
        if (parts[20] !== '') {
            const renderMode = normalizeRenderMode(parts[20]);
            if (renderMode) result.renderMode = renderMode;
        }
        return result;
    }

    const RENDER_MODES = ['Normal', 'Spotlight', 'Random'];

    function normalizeRenderMode(value) {
        if (value == null || value === '') return null;
        const lower = String(value).trim().toLowerCase();
        return RENDER_MODES.find(mode => mode.toLowerCase() === lower) || null;
    }

    function resolveRenderMode(section) {
        return normalizeRenderMode(section?.renderMode)
            || (section?.spotlight === true ? 'Spotlight' : 'Normal');
    }

    function normalizeItemsLayout(value) {
        if (value === true || value === 'true' || value === 'grid') return 'grid';
        return 'row';
    }

    function appendBoolPrefField(fields, value, serverValue, serverKnown) {
        // Empty inherits the server value. A bool is stored only when it differs, or when
        // this is a re-serialize without server context and the pref already has an explicit value.
        if (value === undefined) {
            fields.push('');
            return;
        }
        const bool = value === true;
        if (serverKnown && bool === (serverValue === true)) {
            fields.push('');
            return;
        }
        fields.push(bool ? 'true' : 'false');
    }

    function appendPrefField(fields, value, serverValue, serverKnown) {
        // Empty inherits the server value. Store a value when it differs from the server,
        // or when re-serializing an existing explicit pref without server context.
        if (value == null || value === '') {
            fields.push('');
            return;
        }
        if (serverKnown) {
            const serverNorm = serverValue == null || serverValue === '' ? '' : String(serverValue);
            if (String(value) === serverNorm) {
                fields.push('');
                return;
            }
        }
        fields.push(String(value));
    }

    function isCustomSectionForPref(section) {
        if (!section) return false;
        if (section.isCustom === true) return true;
        if (section.dataset?.customSection === 'true') return true;
        const type = String(section.type || '').toLowerCase();
        if (type === 'custom' || type === 'custom-discovery') return true;
        return String(section.id || section.sectionId || '').startsWith('custom');
    }

    function isDiscoverySectionForPref(section) {
        if (!section) return false;
        if (section.dataset?.discoverySection === 'true') return true;
        if (section.discoveryEnabled === true || section.discoverySection === true) return true;
        if (section.discoveryType) return true;
        const type = String(section.type || '').toLowerCase();
        return type === 'discovery' || type === 'custom-discovery';
    }

    /** Home-surface sections persist layout in kefinTweaks.homeScreen; everything else uses sectionState. */
    function isHomeScreenSection(sectionOrType) {
        const t = typeof sectionOrType === 'string'
            ? sectionOrType
            : (sectionOrType?.type || '');
        const normalized = String(t).toLowerCase();
        // Unspecified type defaults to home surface (legacy sections / missing attrs)
        if (!normalized) return true;
        return ['home', 'seasonal', 'discovery'].includes(normalized);
    }

    function createEmptySectionState() {
        return { sections: [] };
    }

    function parseKefinTweaksSectionState(customPrefs) {
        if (!customPrefs) return createEmptySectionState();
        try {
            const parsed = typeof window.userHelper?.parseKefinTweaks === 'function'
                ? window.userHelper.parseKefinTweaks(customPrefs)
                : (() => {
                    const raw = customPrefs.kefinTweaks;
                    if (!raw) return null;
                    try {
                        return typeof raw === 'string' ? JSON.parse(raw) : raw;
                    } catch (e) {
                        return null;
                    }
                })();
            const ss = parsed?.sectionState;
            if (!ss || typeof ss !== 'object') return createEmptySectionState();
            return {
                sections: Array.isArray(ss.sections) ? ss.sections.filter((s) => typeof s === 'string') : []
            };
        } catch (e) {
            WARN('Failed to parse kefinTweaks sectionState:', e);
            return createEmptySectionState();
        }
    }

    async function saveKefinTweaksSectionState(sectionState, displayPrefs) {
        try {
            if (displayPrefs?.CustomPrefs && window.userHelper?.parseKefinTweaks) {
                const kefin = window.userHelper.parseKefinTweaks(displayPrefs);
                kefin.sectionState = sectionState || createEmptySectionState();
                displayPrefs.CustomPrefs.kefinTweaks = JSON.stringify(kefin);
                const ok = await saveEditorDisplayPreferences(displayPrefs);
                if (ok) LOG('kefinTweaks sectionState saved');
                return ok;
            }
            if (!window.userHelper?.setKefinTweaksFeature) {
                ERR('userHelper.setKefinTweaksFeature not available');
                return false;
            }
            const ok = await window.userHelper.setKefinTweaksFeature('sectionState', sectionState || createEmptySectionState());
            if (ok) LOG('kefinTweaks sectionState saved');
            return ok;
        } catch (e) {
            ERR('Error saving kefinTweaks sectionState:', e);
            return false;
        }
    }

    function findPrefStringInSections(sections, sectionId) {
        const storedId = getStoredSectionPrefId({ id: sectionId });
        if (!storedId) return null;
        return (sections || []).find((s) => {
            const pref = parseSectionPrefString(s);
            return pref?.id && getPrefDedupeKey(pref) === storedId;
        }) || null;
    }

    /**
     * Pref storage key for a section.
     * Non-custom discovery sections share one bucket keyed by the ID prefix
     * before the first hyphen (e.g. genreMovies-123-abc → genreMovies).
     * Custom discovery and all other sections keep the full ID.
     */
    function getStoredSectionPrefId(section) {
        const id = section?.id || section?.sectionId || '';
        if (!id) return id;
        if (isDiscoverySectionForPref(section) && !isCustomSectionForPref(section)) {
            const hyphen = id.indexOf('-');
            return hyphen === -1 ? id : id.slice(0, hyphen);
        }
        return id;
    }

    const DISCOVERY_INSTANCE_PREF_PATTERN = /^(.+)-(\d{10,})-([a-zA-Z0-9]+)$/;

    function isDiscoveryInstancePrefId(id) {
        if (!id || isCustomSectionForPref({ id })) return false;
        if (String(id).startsWith('pinned-')) return false;
        if (String(id).startsWith('recently-added-')) return false;
        if (String(id).startsWith('popular-genres-')) return false;
        return DISCOVERY_INSTANCE_PREF_PATTERN.test(String(id));
    }

    function getPrefDedupeKey(prefOrId) {
        const id = typeof prefOrId === 'string' ? prefOrId : prefOrId?.id;
        if (!id) return '';
        if (isDiscoveryInstancePrefId(id)) {
            return id.slice(0, id.indexOf('-'));
        }
        return id;
    }

    function prefStringRichness(prefString) {
        if (!prefString) return 0;
        const parts = String(prefString).split(';');
        let score = 0;
        for (let i = 2; i < parts.length; i++) {
            if (parts[i] !== '') score += 1;
        }
        return score;
    }

    function normalizePrefStringToDedupeKey(prefString) {
        const pref = parseSectionPrefString(prefString);
        if (!pref?.id) return prefString;
        const key = getPrefDedupeKey(pref);
        if (!key || pref.id === key) return prefString;
        const parts = prefString.split(';');
        parts[0] = key;
        return parts.join(';');
    }

    function sanitizeHomeScreenSections(homeScreen) {
        const home = homeScreen || createEmptyHomeScreen();
        const input = Array.isArray(home.sections) ? home.sections : [];
        const bestByKey = new Map();

        input.forEach((prefString, index) => {
            const pref = parseSectionPrefString(prefString);
            if (!pref?.id) return;
            const key = getPrefDedupeKey(pref);
            if (!key) return;
            const score = prefStringRichness(prefString);
            const isInstance = isDiscoveryInstancePrefId(pref.id);
            const existing = bestByKey.get(key);
            if (!existing) {
                bestByKey.set(key, { prefString, score, index, isInstance });
                return;
            }
            const better = score > existing.score
                || (score === existing.score && index > existing.index)
                || (!isInstance && existing.isInstance);
            if (better) {
                bestByKey.set(key, { prefString, score, index, isInstance });
            }
        });

        const ordered = [...bestByKey.entries()]
            .sort((a, b) => a[1].index - b[1].index)
            .map(([key, entry]) => normalizePrefStringToDedupeKey(entry.prefString));

        const removedCount = input.length - ordered.length;
        return {
            homeScreen: {
                ...home,
                sections: ordered
            },
            removedCount,
            changed: removedCount > 0
        };
    }

    function sectionConfigRichness(section) {
        if (!section) return 0;
        let score = 0;
        if (section.name) score += 1;
        if (section.queries?.length || section.items?.length) score += 2;
        if (section.jellyfinId || section.renderMode) score += 1;
        return score;
    }

    function deduplicateHomeScreenSections(sections) {
        if (!Array.isArray(sections)) return [];
        const result = [];
        const byId = new Map();
        sections.forEach((section) => {
            const id = section?.id;
            if (!id) return;
            const existing = byId.get(id);
            if (!existing) {
                byId.set(id, section);
                result.push(section);
                return;
            }
            if (sectionConfigRichness(section) > sectionConfigRichness(existing)) {
                const idx = result.indexOf(existing);
                if (idx >= 0) result[idx] = section;
                byId.set(id, section);
            }
        });
        return result;
    }

    let sanitizePersistInFlight = false;

    function serializeSectionPref(sectionId, enabled, overrides = {}, serverDefaults = {}) {
        const known = (key) => Object.prototype.hasOwnProperty.call(serverDefaults, key);
        const fields = [sectionId, enabled === false ? 'false' : 'true'];
        appendPrefField(fields, overrides.order, serverDefaults.order, known('order'));
        appendPrefField(fields, overrides.ttl, serverDefaults.ttl, known('ttl'));
        appendPrefField(fields, overrides.cardFormat, serverDefaults.cardFormat, known('cardFormat'));
        let anim = overrides.animationEnabled;
        if (anim === undefined && overrides.panAnimation !== undefined) anim = overrides.panAnimation;
        const serverAnim = serverDefaults.animationEnabled ?? serverDefaults.panAnimation;
        appendBoolPrefField(fields, anim, serverAnim, known('animationEnabled') || known('panAnimation'));
        appendBoolPrefField(fields, overrides.hideName, serverDefaults.hideName, known('hideName'));
        appendBoolPrefField(fields, overrides.hideCardTitles, serverDefaults.hideCardTitles, known('hideCardTitles'));
        appendPrefField(fields, overrides.cardTitlePosition, serverDefaults.cardTitlePosition, known('cardTitlePosition'));
        appendPrefField(fields, overrides.borderStyle, serverDefaults.borderStyle, known('borderStyle'));
        appendPrefField(fields, overrides.spotlightLayout, serverDefaults.spotlightLayout, known('spotlightLayout'));
        appendPrefField(fields, overrides.spotlightSize, serverDefaults.spotlightSize, known('spotlightSize'));
        appendPrefField(fields, overrides.spotlightTileCount, serverDefaults.spotlightTileCount, known('spotlightTileCount'));
        {
            const layoutKnown = known('itemsLayout') || known('gridExpanded');
            const hasLayoutOverride = overrides.itemsLayout === 'grid' || overrides.itemsLayout === 'row'
                || overrides.gridExpanded === true;
            const layout = hasLayoutOverride
                ? normalizeItemsLayout(overrides.itemsLayout ?? overrides.gridExpanded)
                : null;
            // Empty inherits the server layout. 'true' is grid for legacy readers; 'row' is an explicit row override.
            if (!hasLayoutOverride) fields.push('');
            else if (!layoutKnown) {
                fields.push(layout === 'grid' ? 'true' : 'row');
            } else {
                const serverLayout = normalizeItemsLayout(
                    serverDefaults.itemsLayout ?? (serverDefaults.gridExpanded === true ? 'grid' : 'row')
                );
                if (layout === serverLayout) fields.push('');
                else fields.push(layout === 'grid' ? 'true' : 'row');
            }
        }
        appendPrefField(fields, overrides.cardTitleCapitalization, serverDefaults.cardTitleCapitalization, known('cardTitleCapitalization'));
        appendPrefField(fields, overrides.cardTitleFontFamily, serverDefaults.cardTitleFontFamily, known('cardTitleFontFamily'));
        appendPrefField(fields, overrides.cardTitleFontSize, serverDefaults.cardTitleFontSize, known('cardTitleFontSize'));
        appendPrefField(fields, overrides.borderColor, serverDefaults.borderColor, known('borderColor'));
        appendPrefField(fields, overrides.cardTitleColor, serverDefaults.cardTitleColor, known('cardTitleColor'));
        appendBoolPrefField(fields, overrides.useGaplessCards, serverDefaults.useGaplessCards, known('useGaplessCards'));
        appendPrefField(
            fields,
            normalizeRenderMode(overrides.renderMode),
            normalizeRenderMode(serverDefaults.renderMode) || 'Normal',
            known('renderMode')
        );
        return fields.join(';');
    }

    function parsePinnedListString(str) {
        if (!str || typeof str !== 'string') return null;
        const parts = str.split(';');
        const name = parts[0];
        if (!name) return null;
        return { name, ids: parts.slice(1).filter(Boolean) };
    }

    function serializePinnedList(name, ids) {
        const uniqueIds = [...new Set((ids || []).filter(Boolean))];
        return [name, ...uniqueIds].join(';');
    }

    function parsePinnedParentString(str) {
        if (!str || typeof str !== 'string') return null;
        const parts = str.split(';');
        const name = parts[0];
        const parentId = parts[1];
        const parentType = parts[2] || null;
        if (!name || !parentId) return null;
        return { name, parentId, parentType };
    }

    function serializePinnedParent(name, parentId, parentType) {
        if (parentType) return `${name};${parentId};${parentType}`;
        return `${name};${parentId}`;
    }

    function buildPinnedParentQueryOptions(parent) {
        const parentId = parent?.parentId;
        const parentType = parent?.parentType;
        const base = {
            Limit: 16,
            SortBy: 'Random'
        };
        if (!parentId) return base;

        if (parentType === 'Genre' || parentType === 'MusicGenre') {
            const opts = { ...base, GenreIds: [parentId], Recursive: true };
            if (parentType === 'Genre') {
                opts.IncludeItemTypes = ['Movie', 'Series'];
            }
            return opts;
        }
        if (parentType === 'Studio') {
            return {
                ...base,
                StudioIds: [parentId],
                Recursive: true,
                IncludeItemTypes: ['Movie', 'Series']
            };
        }
        if (parentType === 'Person') {
            return {
                ...base,
                PersonIds: [parentId],
                Recursive: true,
                IncludeItemTypes: ['Movie', 'Series']
            };
        }
        if (parentType === 'Tag') {
            return {
                ...base,
                Tags: [parent.name].filter(Boolean),
                Recursive: true,
                IncludeItemTypes: ['Movie', 'Series']
            };
        }
        if (parentType === 'Series') {
            return { ...base, ParentId: parentId, ExcludeItemTypes: ['Season'] };
        }
        if (parentType === 'MusicArtist') {
            return { ...base, ParentId: parentId, ExcludeItemTypes: ['Audio'] };
        }
        return { ...base, ParentId: parentId };
    }

    function buildPinnedParentViewMoreUrl(parent, serverId) {
        const id = parent?.parentId;
        if (!id) return null;
        const sid = serverId != null ? String(serverId) : '';
        const type = parent?.parentType;
        if (type === 'Genre' || type === 'MusicGenre') {
            return `#/list.html?genreId=${encodeURIComponent(id)}&serverId=${encodeURIComponent(sid)}`;
        }
        if (type === 'Studio') {
            return `#/list.html?studioId=${encodeURIComponent(id)}&serverId=${encodeURIComponent(sid)}`;
        }
        return `#/details?id=${encodeURIComponent(id)}&serverId=${encodeURIComponent(sid)}`;
    }

    function migrateLegacyKefinHomeScreen(customPrefs) {
        const homeScreen = createEmptyHomeScreen();
        let legacy = [];
        if (customPrefs.kefinHomeScreen) {
            try {
                legacy = typeof customPrefs.kefinHomeScreen === 'string'
                    ? JSON.parse(customPrefs.kefinHomeScreen)
                    : (Array.isArray(customPrefs.kefinHomeScreen) ? customPrefs.kefinHomeScreen : []);
            } catch (e) {
                legacy = [];
            }
        }
        if (Array.isArray(legacy)) {
            legacy.forEach(entry => {
                if (!entry?.id) return;
                homeScreen.sections.push(serializeSectionPref(
                    entry.id,
                    entry.enabled !== false,
                    { order: entry.order },
                    {}
                ));
            });
        }
        return homeScreen;
    }

    function parseKefinTweaksHomeScreenRaw(customPrefs) {
        if (!customPrefs) return createEmptyHomeScreen();
        const parsed = typeof window.userHelper?.parseKefinTweaks === 'function'
            ? window.userHelper.parseKefinTweaks(customPrefs)
            : (() => {
                const raw = customPrefs.kefinTweaks;
                if (!raw) return null;
                try {
                    return typeof raw === 'string' ? JSON.parse(raw) : raw;
                } catch (e) {
                    WARN('Failed to parse kefinTweaks homeScreen:', e);
                    return null;
                }
            })();
        if (parsed) {
            const hs = parsed?.homeScreen || (Array.isArray(parsed?.sections) ? parsed : null);
            if (hs) {
                const result = {
                    sections: Array.isArray(hs.sections) ? [...hs.sections] : [],
                    pinnedLists: Array.isArray(hs.pinnedLists) ? [...hs.pinnedLists] : [],
                    pinnedParents: Array.isArray(hs.pinnedParents) ? [...hs.pinnedParents] : []
                };
                if (typeof hs.pairNativeHomeSections === 'boolean') {
                    result.pairNativeHomeSections = hs.pairNativeHomeSections;
                }
                return result;
            }
        }
        return migrateLegacyKefinHomeScreen(customPrefs);
    }

    function hasStoredKefinHomeScreenPreferences(customPrefs) {
        if (!customPrefs) return false;
        if (customPrefs.kefinHomeScreen !== undefined) return true;

        const parsed = typeof window.userHelper?.parseKefinTweaks === 'function'
            ? window.userHelper.parseKefinTweaks(customPrefs)
            : (() => {
                const raw = customPrefs.kefinTweaks;
                if (!raw) return null;
                try {
                    return typeof raw === 'string' ? JSON.parse(raw) : raw;
                } catch (e) {
                    WARN('Failed to check stored kefinTweaks homeScreen:', e);
                    return null;
                }
            })();

        return !!parsed && (
            Object.prototype.hasOwnProperty.call(parsed, 'homeScreen')
            || Array.isArray(parsed.sections)
        );
    }

    function parseAndSanitizeKefinTweaksHomeScreen(customPrefs) {
        return sanitizeHomeScreenSections(parseKefinTweaksHomeScreenRaw(customPrefs));
    }

    function parseKefinTweaksHomeScreen(customPrefs) {
        return parseAndSanitizeKefinTweaksHomeScreen(customPrefs).homeScreen;
    }

    function getSectionPrefMap(homeScreen) {
        const map = new Map();
        (homeScreen?.sections || []).forEach(str => {
            const pref = parseSectionPrefString(str);
            if (!pref?.id) return;
            map.set(getPrefDedupeKey(pref), pref);
        });
        return map;
    }

    function upsertSectionPref(homeScreen, prefInput) {
        const home = homeScreen || createEmptyHomeScreen();
        const pref = typeof prefInput === 'string' ? parseSectionPrefString(prefInput) : prefInput;
        if (!pref?.id) return home;
        const storedKey = getPrefDedupeKey(pref);
        let serialized = typeof prefInput === 'string'
            ? prefInput
            : serializeSectionPref(storedKey, pref.enabled !== false, pref, pref.serverDefaults || {});
        serialized = normalizePrefStringToDedupeKey(serialized);
        const idx = home.sections.findIndex(s => {
            const existing = parseSectionPrefString(s);
            return existing?.id && getPrefDedupeKey(existing) === storedKey;
        });
        if (idx >= 0) home.sections[idx] = serialized;
        else home.sections.push(serialized);
        return home;
    }

    function removeSectionPref(homeScreen, sectionId) {
        const home = homeScreen || createEmptyHomeScreen();
        if (!sectionId) return home;
        const targetKey = getPrefDedupeKey(sectionId);
        home.sections = (home.sections || []).filter(s => {
            const pref = parseSectionPrefString(s);
            return !pref?.id || getPrefDedupeKey(pref) !== targetKey;
        });
        return home;
    }

    function setToastMessage(handle, message) {
        if (!handle?.element) return;
        const richMessage = handle.element.querySelector('.kefin-toast-message');
        if (richMessage) {
            richMessage.textContent = message;
        } else {
            handle.element.textContent = message;
        }
    }

    function createProgressToast(total) {
        const initialMessage = `Updating... (0/${total})`;
        if (!window.KefinTweaksToaster?.toast) {
            LOG(initialMessage);
            return {
                update(done) {
                    LOG(`Updating... (${done}/${total})`);
                },
                finish(done, failed) {
                    LOG(failed
                        ? `Updated ${done - failed}/${total} users (${failed} failed)`
                        : `Updated ${total} users`);
                }
            };
        }

        const handle = window.KefinTweaksToaster.toast(initialMessage, null, false);
        return {
            update(done) {
                setToastMessage(handle, `Updating... (${done}/${total})`);
            },
            finish(done, failed) {
                setToastMessage(
                    handle,
                    failed
                        ? `Updated ${done - failed}/${total} users (${failed} failed)`
                        : `Updated ${total} users`
                );
                setTimeout(() => handle?.dismiss?.(), 2500);
            }
        };
    }

    async function listServerUsers() {
        if (typeof ApiClient?.getUsers === 'function') {
            return ApiClient.getUsers();
        }
        const response = await fetch(`${ApiClient.serverAddress()}/Users`, {
            headers: { 'Authorization': window.apiHelper.getAuthHeader() }
        });
        if (!response.ok) throw new Error(`Failed to list users: ${response.status}`);
        return response.json();
    }

    async function saveHomeScreenForUser(userId, homeScreen, displayPrefs) {
        if (!displayPrefs) {
            displayPrefs = await window.userHelper.getUserDisplayPreferencesForUser(userId);
        }
        if (!displayPrefs.CustomPrefs) displayPrefs.CustomPrefs = {};
        const kefin = window.userHelper.parseKefinTweaks(displayPrefs);
        kefin.homeScreen = homeScreen;
        displayPrefs.CustomPrefs.kefinTweaks = JSON.stringify(kefin);
        const updateCache = userId === ApiClient.getCurrentUserId();
        return window.userHelper.updateDisplayPreferencesForUser(userId, displayPrefs, { updateCache });
    }

    /**
     * Remove one section override row from every user's homeScreen.sections.
     * @param {string} sectionId - Pref storage id (use getStoredSectionPrefId for discovery templates)
     * @param {{ onProgress?: Function }} [options]
     */
    async function updateUserHomeScreenSectionConfiguration(sectionId, options = {}) {
        if (!sectionId) return { done: 0, total: 0, failed: 0 };
        const users = await listServerUsers();
        const total = users.length;
        let done = 0;
        let failed = 0;
        const progressToast = createProgressToast(total);
        for (const user of users) {
            const userId = user.Id || user.id;
            const userName = user.Name || user.name || userId;
            try {
                const prefs = await window.userHelper.getUserDisplayPreferencesForUser(userId);
                let homeScreen = parseKefinTweaksHomeScreen(prefs?.CustomPrefs);
                const before = homeScreen.sections.length;
                homeScreen = removeSectionPref(homeScreen, sectionId);
                if (homeScreen.sections.length !== before) {
                    await saveHomeScreenForUser(userId, homeScreen, prefs);
                }
            } catch (e) {
                failed += 1;
                WARN(`Failed updating homeScreen section for ${userName}:`, e);
            }
            done += 1;
            options.onProgress?.({ done, total, failed, userName });
            progressToast.update(done);
        }
        progressToast.finish(done, failed);
        return { done, total, failed };
    }

    /**
     * Resolve admin-enabled server catalog sections used to pack native homesectionN on Update.
     */
    function getServerEnabledSectionsForNativeSync() {
        const config = window.KefinHomeScreen?.getConfig?.();
        if (Array.isArray(config?.ENABLED_NORMAL_SECTIONS)) {
            return config.ENABLED_NORMAL_SECTIONS.filter((s) => s?.enabled === true);
        }
        const sectionsApi = window.KefinHomeScreen?.getSections;
        if (typeof sectionsApi === 'function') {
            const { enabledHomeSections = [] } = sectionsApi() || {};
            return (enabledHomeSections || []).filter((s) => s?.enabled === true);
        }
        return [];
    }

    /**
     * Clear all section overrides for every user (pins preserved) and rewrite homesection0–9
     * from the server-enabled catalog (honors each user's pairNativeHomeSections).
     * @param {{ onProgress?: Function }} [options]
     */
    async function updateUserHomeScreenConfiguration(options = {}) {
        const serverEnabledSections = getServerEnabledSectionsForNativeSync();
        const users = await listServerUsers();
        const total = users.length;
        let done = 0;
        let failed = 0;
        const progressToast = createProgressToast(total);
        for (const user of users) {
            const userId = user.Id || user.id;
            const userName = user.Name || user.name || userId;
            try {
                const prefs = await window.userHelper.getUserDisplayPreferencesForUser(userId);
                if (!prefs.CustomPrefs) prefs.CustomPrefs = {};
                const homeScreen = parseKefinTweaksHomeScreen(prefs.CustomPrefs);
                const hadOverrides = (homeScreen.sections || []).length > 0;
                homeScreen.sections = [];

                const jellyfinSync = syncNativeHomeSectionsFromKefin(
                    serverEnabledSections,
                    prefs.CustomPrefs,
                    homeScreen
                );

                if (hadOverrides || jellyfinSync.changed) {
                    await saveHomeScreenForUser(userId, homeScreen, prefs);
                }
            } catch (e) {
                failed += 1;
                WARN(`Failed updating homeScreen / native sections for ${userName}:`, e);
            }
            done += 1;
            options.onProgress?.({ done, total, failed, userName });
            progressToast.update(done);
        }
        progressToast.finish(done, failed);
        return { done, total, failed };
    }

    /**
     * All Jellyfin pairing ids for a catalog section (jellyfinId + jellyfinId2).
     * Falls back to map / recently-added-* when neither is set.
     * @returns {string[]} lowercased unique non-empty ids (excludes 'none')
     */
    function getSectionJellyfinIds(section) {
        if (!section) return [];
        const ids = [];
        const push = (value) => {
            if (value == null || value === '') return;
            const normalized = String(value).toLowerCase();
            if (!normalized || normalized === 'none') return;
            if (!ids.includes(normalized)) ids.push(normalized);
        };

        push(section.jellyfinId);
        push(section.jellyfinId2);

        if (!ids.length) {
            const id = section.id || '';
            if (id.startsWith('recently-added-')) {
                push('latestmedia');
            } else {
                for (const [jellyfinId, kefinId] of Object.entries(JELLYFIN_HOME_SECTIONS_MAP)) {
                    if (jellyfinId === 'latestmedia' && id.startsWith('recently-added-')) {
                        push('latestmedia');
                        break;
                    }
                    if (kefinId === id) {
                        push(jellyfinId);
                        break;
                    }
                }
            }
        }
        return ids;
    }

    function sectionMatchesNativeType(section, nativeType) {
        const type = String(nativeType || '').toLowerCase();
        if (!type || type === 'none') return false;
        return getSectionJellyfinIds(section).includes(type);
    }

    /**
     * Primary Jellyfin pairing id for a catalog section (first of getSectionJellyfinIds).
     */
    function resolveSectionJellyfinId(section) {
        const ids = getSectionJellyfinIds(section);
        return ids[0] || null;
    }

    /**
     * Pack enabled Kefin sections into 10 homesection slots via jellyfinId mapping.
     * kefinTweaks.homeScreen is the sole enable/order authority.
     * @returns {string[]} length 10, unused slots are 'none'
     */
    function buildHomesectionSlotsFromKefin(sections) {
        const collected = [];
        (sections || []).forEach((section) => {
            if (section.enabled !== true) return;
            const order = section.order || 0;
            getSectionJellyfinIds(section).forEach((jellyfinId) => {
                collected.push({ jellyfinId, order });
            });
        });

        collected.sort((a, b) => (a.order || 0) - (b.order || 0));
        const unique = collected.filter((entry, index, self) =>
            index === self.findIndex(s => s.jellyfinId === entry.jellyfinId)
        );

        const slots = [];
        for (let i = 0; i <= 9; i++) {
            slots.push(i < unique.length ? unique[i].jellyfinId : 'none');
        }
        return slots;
    }

    /**
     * Write homesection0–9 from enabled Kefin sections. Never enables/disables Kefin prefs.
     * @returns {{ slots: string[], changed: boolean }}
     */
    function enableJellyfinSectionsFromKefin(sections, customPrefs, { syncUi = false } = {}) {
        const prefs = customPrefs || {};
        const slots = buildHomesectionSlotsFromKefin(sections);
        let changed = false;

        for (let i = 0; i <= 9; i++) {
            const key = `homesection${i}`;
            const next = slots[i] || 'none';
            const prev = prefs[key];
            const prevNorm = (!prev || prev === '') ? 'none' : String(prev).toLowerCase();
            if (prevNorm !== next || prefs[key] !== next) {
                prefs[key] = next;
                if (prevNorm !== next || prev !== next) changed = true;
            }
        }

        if (syncUi) {
            for (let i = 0; i <= 9; i++) {
                setNativeHomeSectionSelect(findNativeHomeSectionSelect(i + 1), slots[i]);
            }
        }

        if (changed) {
            LOG('Synced Jellyfin homesectionN from Kefin homeScreen:', slots.filter(s => s !== 'none'));
        }
        return { slots, changed };
    }

    /**
     * Candidate Kefin sections for a native homesection type (inbound enable sync).
     * Matches jellyfinId or jellyfinId2 (e.g. resume/nextup both hit continueWatchingAndNextUp).
     * latestmedia also includes recently-added-* rows.
     */
    function resolveKefinCandidatesForNative(nativeType, catalogSections) {
        const type = String(nativeType || '').toLowerCase();
        if (!type || type === 'none') return [];
        const catalog = catalogSections || [];

        if (type === 'latestmedia') {
            return catalog.filter((s) => {
                const id = s?.id || '';
                return id.startsWith('recently-added-') || sectionMatchesNativeType(s, 'latestmedia');
            });
        }
        return catalog.filter((s) => sectionMatchesNativeType(s, type));
    }

    const RECENTLY_ADDED_PREFIX = 'recently-added-';
    const LATEST_EXCLUDE_VIEW_TYPES = new Set(['playlists', 'livetv', 'boxsets', 'channels', 'folders']);

    function cloneRecentlyAddedSection(section) {
        const next = { ...section };
        if (Array.isArray(section.queries)) {
            next.queries = section.queries.map((q) => ({
                ...q,
                queryOptions: q?.queryOptions ? { ...q.queryOptions } : {}
            }));
        }
        return next;
    }

    function applyHidePlayedInLatestToSection(section) {
        if (!Array.isArray(section.queries)) return section;
        section.queries = section.queries.map((q) => ({
            ...q,
            queryOptions: {
                ...(q.queryOptions || {}),
                IsPlayed: false
            }
        }));
        return section;
    }

    /** Template for a combined UserView recently-added row (id overwritten at bind). */
    function buildCombinedRecentlyAddedTemplate(collectionType) {
        const isMovies = collectionType === 'movies';
        return {
            id: '',
            name: isMovies ? 'Recently Added Movies' : 'Recently Added TV Shows',
            // Native Library Folders grouping produced this view ⇒ default on until user pref says otherwise
            enabled: true,
            order: 61,
            cardFormat: 'Poster',
            jellyfinId: 'latestmedia',
            userConfigurable: true,
            queries: [{
                path: '/Items/Latest',
                queryOptions: {
                    Fields: 'PrimaryImageAspectRatio,Path',
                    Limit: 16,
                    ImageTypeLimit: 1,
                    EnableImageTypes: 'Primary,Backdrop,Thumb'
                }
            }]
        };
    }

    async function fetchUserViewsItems() {
        const userId = await resolvePreferencesTargetUserId();
        if (!userId || !window.ApiClient) return [];
        if (window.ApiClient.getUserViews) {
            const result = await window.ApiClient.getUserViews({}, userId);
            if (Array.isArray(result)) return result;
            return result?.Items || [];
        }
        return [];
    }

    /**
     * Reshape recently-added-* for the viewing user to match native Latest:
     * UserViews membership, LatestItemsExcludes, combined UserView rows, HidePlayedInLatest.
     * Combined views use recently-added-{viewId}; defaults enabled when the view exists.
     * Returns in-memory clones only — does not persist queryOptions.
     */
    async function resolveRecentlyAddedSectionsForUser(sections) {
        const list = Array.isArray(sections) ? sections : [];
        let user = null;
        try {
            const targetId = await resolvePreferencesTargetUserId();
            const currentId = window.ApiClient?.getCurrentUserId?.();
            if (targetId && currentId && targetId !== currentId && typeof window.ApiClient?.getUser === 'function') {
                user = await window.ApiClient.getUser(targetId);
            } else {
                user = await window.ApiClient?.getCurrentUser?.();
            }
        } catch (e) {
            WARN('getCurrentUser failed during recently-added reshape:', e);
        }

        const hidePlayed = user?.Configuration?.HidePlayedInLatest === true;
        const excludes = new Set(
            (user?.Configuration?.LatestItemsExcludes || []).map((id) => String(id))
        );

        let userViews = [];
        try {
            userViews = await fetchUserViewsItems();
        } catch (e) {
            WARN('UserViews unavailable; applying HidePlayedInLatest only:', e);
            if (!hidePlayed) return list;
            return list.map((section) => {
                if (!String(section?.id || '').startsWith(RECENTLY_ADDED_PREFIX)) return section;
                return applyHidePlayedInLatestToSection(cloneRecentlyAddedSection(section));
            });
        }

        const physicalLibraryIds = new Set();
        try {
            if (window.dataHelper?.getLibraries) {
                const libs = await window.dataHelper.getLibraries();
                (libs || []).forEach((lib) => {
                    if (lib?.Id) physicalLibraryIds.add(String(lib.Id));
                });
            }
        } catch (_) { /* fall through */ }
        if (physicalLibraryIds.size === 0) {
            list.forEach((section) => {
                const id = String(section?.id || '');
                if (!id.startsWith(RECENTLY_ADDED_PREFIX)) return;
                const suffix = id.slice(RECENTLY_ADDED_PREFIX.length);
                // Skip legacy catalog shells (recently-added-grouped-*)
                if (!suffix || suffix.startsWith('grouped-')) return;
                physicalLibraryIds.add(suffix);
            });
        }

        const eligibleViews = (userViews || []).filter((view) => {
            if (!view?.Id) return false;
            if (excludes.has(String(view.Id))) return false;
            const ct = String(view.CollectionType || '').toLowerCase();
            if (ct && LATEST_EXCLUDE_VIEW_TYPES.has(ct)) return false;
            return true;
        });
        const eligibleViewIds = new Set(eligibleViews.map((view) => String(view.Id)));

        // Combined Movies/TV UserViews from native Library Folders grouping
        const combinedByType = new Map();
        eligibleViews.forEach((view) => {
            const ct = String(view.CollectionType || '').toLowerCase();
            if ((ct === 'movies' || ct === 'tvshows') && !physicalLibraryIds.has(String(view.Id))) {
                combinedByType.set(ct, view);
            }
        });

        const result = [];

        for (const section of list) {
            const id = String(section?.id || '');
            if (!id.startsWith(RECENTLY_ADDED_PREFIX)) {
                result.push(section);
                continue;
            }

            const viewId = id.slice(RECENTLY_ADDED_PREFIX.length);
            // Drop legacy grouped-* catalog shells; keep only eligible UserView ids
            if (!viewId || viewId.startsWith('grouped-') || !eligibleViewIds.has(viewId)) continue;

            const next = cloneRecentlyAddedSection(section);
            if (hidePlayed) applyHidePlayedInLatestToSection(next);
            result.push(next);
        }

        // Always synthesize combined UserView rows from UserViews (source of truth)
        for (const [ct, view] of combinedByType) {
            const sectionId = `${RECENTLY_ADDED_PREFIX}${view.Id}`;
            const next = cloneRecentlyAddedSection(buildCombinedRecentlyAddedTemplate(ct));
            next.id = sectionId;
            if (view.Name) next.name = `Recently Added ${view.Name}`;
            if (Array.isArray(next.queries)) {
                next.queries = next.queries.map((q) => ({
                    ...q,
                    queryOptions: {
                        ...(q.queryOptions || {}),
                        ParentId: view.Id
                    }
                }));
            }
            if (hidePlayed) applyHidePlayedInLatestToSection(next);
            result.push(next);
        }

        return result;
    }

    /**
     * Enable Kefin sections from native Jellyfin homesectionN (enable-only, no order changes).
     * If any candidate for a native type is already enabled, skip that type.
     * @returns {{ changed: boolean, enabledIds: string[] }}
     */
    function syncKefinEnabledFromNativeHomeSections(homeScreen, customPrefs, catalogSections) {
        const home = homeScreen || createEmptyHomeScreen();
        const prefs = customPrefs || {};
        const catalog = catalogSections || [];
        const prefMap = getSectionPrefMap(home);

        const nativeTypes = [];
        for (let i = 0; i <= 9; i++) {
            const raw = resolveHomesectionValue(prefs, i);
            if (!raw || String(raw).toLowerCase() === 'none') continue;
            nativeTypes.push(String(raw).toLowerCase());
        }
        const uniqueNative = [...new Set(nativeTypes)];
        if (!uniqueNative.length) return { changed: false, enabledIds: [] };

        function sectionIsEnabled(section) {
            if (!section?.id) return false;
            const storedId = getStoredSectionPrefId(section);
            const pref = prefMap.get(getPrefDedupeKey({ id: section.id }))
                || prefMap.get(getPrefDedupeKey({ id: storedId }));
            if (pref && pref.enabled !== undefined) return pref.enabled === true;
            return section.enabled === true;
        }

        const enabledIds = [];
        let changed = false;

        uniqueNative.forEach((nativeType) => {
            const candidates = resolveKefinCandidatesForNative(nativeType, catalog);
            if (!candidates.length) return;
            // Covered if any candidate is already on (includes continueWatchingAndNextUp)
            if (candidates.some(sectionIsEnabled)) return;

            candidates.forEach((section) => {
                // Never auto-enable the combined Continue Watching + Next Up row
                if (section.id === 'continueWatchingAndNextUp') return;

                const storedId = getStoredSectionPrefId(section);
                const existing = prefMap.get(getPrefDedupeKey({ id: section.id }))
                    || prefMap.get(getPrefDedupeKey({ id: storedId }))
                    || {};
                upsertSectionPref(home, {
                    ...existing,
                    id: storedId || section.id,
                    enabled: true
                });
                // Refresh map entry for subsequent checks in this pass
                const updated = parseSectionPrefString(
                    home.sections.find((s) => {
                        const p = parseSectionPrefString(s);
                        return p?.id && getPrefDedupeKey(p) === getPrefDedupeKey({ id: storedId || section.id });
                    })
                );
                if (updated) prefMap.set(getPrefDedupeKey(updated), updated);
                enabledIds.push(section.id);
                changed = true;
            });
        });

        if (changed) {
            LOG('Enabled Kefin sections from native homesectionN:', enabledIds);
        }
        return { changed, enabledIds };
    }

    /**
     * Full home screen config for the current user (server sections + pins + overrides).
     * kefinTweaks.homeScreen is sole enable source; Jellyfin homesectionN is rewritten to match.
     * @returns {Promise<{ sections: Array, homeScreen: Object, serverSections: Array, pinnedSections: Array }>}
     */
    async function getConfig() {
        const sectionsApi = window.KefinHomeScreen?.getSections;
        if (!sectionsApi) {
            throw new Error('KefinHomeScreen.getSections is not available');
        }
        const { enabledHomeSections = [], enabledDiscoverySections = [] } = await Promise.resolve(sectionsApi());
        const serverSections = [...enabledHomeSections];

        let customPrefs = {};
        let displayPrefs = null;
        if (window.userHelper?.getUserDisplayPreferences || window.userHelper?.getUserDisplayPreferencesForUser) {
            displayPrefs = await getEditorDisplayPreferences();
            customPrefs = displayPrefs?.CustomPrefs || {};
        }

        const hasStoredHomeScreenPreferences = hasStoredKefinHomeScreenPreferences(customPrefs);
        const sanitizeResult = parseAndSanitizeKefinTweaksHomeScreen(customPrefs);
        const homeScreen = sanitizeResult.homeScreen;

        if (sanitizeResult.changed && displayPrefs && !sanitizePersistInFlight) {
            sanitizePersistInFlight = true;
            try {
                await saveKefinTweaksHomeScreen(homeScreen, displayPrefs);
                LOG(`Sanitized homeScreen prefs: removed ${sanitizeResult.removedCount} duplicate/stale rows`);
            } finally {
                sanitizePersistInFlight = false;
            }
        }

        const pinnedSections = buildPinnedSectionConfigs(homeScreen);
        const serverSectionsById = new Map();
        serverSections.forEach((section) => {
            if (section?.id) serverSectionsById.set(section.id, section);
        });

        let sections = deduplicateHomeScreenSections([...serverSections, ...pinnedSections]);
        sections = applyUserSectionOverrides(sections, homeScreen, { serverSectionsById });

        // Inbound: enable Kefin sections from native homesectionN (enable-only; skip if any match already on)
        const inboundSync = hasStoredHomeScreenPreferences
            ? syncKefinEnabledFromNativeHomeSections(homeScreen, customPrefs, sections)
            : { changed: false, enabledIds: [] };
        if (inboundSync.changed) {
            sections = applyUserSectionOverrides(
                deduplicateHomeScreenSections([...serverSections, ...pinnedSections]),
                homeScreen,
                { serverSectionsById }
            );
            if (displayPrefs && !sanitizePersistInFlight) {
                sanitizePersistInFlight = true;
                try {
                    await saveKefinTweaksHomeScreen(homeScreen, displayPrefs);
                    LOG('Persisted Kefin enable flags from native homesectionN');
                } finally {
                    sanitizePersistInFlight = false;
                }
            }
        }

        // Align recently-added-* with native Latest (UserViews, excludes, combined views, HidePlayedInLatest)
        sections = await resolveRecentlyAddedSectionsForUser(sections);
        // Prefs must win over synthesized defaults (combined rows default enabled:true)
        sections = applyUserSectionOverrides(sections, homeScreen, { serverSectionsById });

        sections = sections.filter((section) => section.enabled || section.userConfigurable === true || section.userConfigurable === undefined);
        sections = deduplicateHomeScreenSections(sections);

        const jellyfinSync = syncNativeHomeSectionsFromKefin(sections, customPrefs, homeScreen, { syncUi: true });
        if (!hasStoredHomeScreenPreferences && displayPrefs) {
            if (!displayPrefs.CustomPrefs) displayPrefs.CustomPrefs = customPrefs;
            const kefin = typeof window.userHelper?.parseKefinTweaks === 'function'
                ? window.userHelper.parseKefinTweaks(displayPrefs)
                : {};
            kefin.homeScreen = homeScreen;
            displayPrefs.CustomPrefs.kefinTweaks = JSON.stringify(kefin);
            displayPrefs.CustomPrefs.kefinHomeScreen = JSON.stringify(homeScreenToLegacyArray(homeScreen));
        }

        if ((jellyfinSync.changed || !hasStoredHomeScreenPreferences) && displayPrefs && !sanitizePersistInFlight) {
            sanitizePersistInFlight = true;
            try {
                if (!displayPrefs.CustomPrefs) displayPrefs.CustomPrefs = customPrefs;
                const ok = await saveEditorDisplayPreferences(displayPrefs);
                if (ok) {
                    if (!hasStoredHomeScreenPreferences) {
                        LOG('Initialized user homeScreen preferences from server defaults');
                    }
                    if (jellyfinSync.changed) {
                        LOG('Persisted Jellyfin homesectionN from Kefin homeScreen');
                    }
                } else {
                    WARN('Failed to persist homeScreen preferences and Jellyfin homesectionN sync');
                }
            } finally {
                sanitizePersistInFlight = false;
            }
        }

        return {
            sections,
            homeScreen,
            serverSections,
            pinnedSections,
            enabledDiscoverySections
        };
    }

    function resolveSpotlightPresentationLocal(options = {}) {
        if (typeof window !== 'undefined' && window.cardBuilder?.resolveSpotlightPresentation) {
            return window.cardBuilder.resolveSpotlightPresentation({
                ...options,
                capForViewport: false
            });
        }
        const fullScreen = options.fullScreen === true;
        const layout = options.spotlightLayout ?? (fullScreen ? 'Borderless' : 'Border');
        const size = options.spotlightSize ?? (fullScreen ? 'full' : 'normal');
        let tileCount = options.tileCount;
        if (tileCount == null || tileCount < 1 || tileCount > 3) {
            tileCount = size === 'full' ? 1 : size === 'large' ? 2 : 3;
        }
        tileCount = Math.max(1, Math.min(3, Math.floor(tileCount)));
        return { layout, size, tileCount };
    }

    function isPinnedSectionId(id) {
        const value = String(id || '');
        return value.startsWith(PINNED_LIST_ID_PREFIX) || value.startsWith(PINNED_PARENT_ID_PREFIX);
    }

    function getServerSectionDefaults(section) {
        if (!section) return {};
        const id = String(section.id || '');
        const isPinned = isPinnedSectionId(id);
        // Pins are rebuilt as Normal/Poster on every load and are absent from the server catalog.
        // An already-overridden copy must not become the baseline, or a later full-pref save
        // (reorder) treats Spotlight as "unchanged" and drops the only stored mode.
        const source = isPinned
            ? { id: section.id, renderMode: 'Normal', cardFormat: 'Poster' }
            : section;
        const spotlight = source.spotlightConfig || {};
        const resolved = resolveSpotlightPresentationLocal(spotlight);
        const defaults = {
            renderMode: resolveRenderMode(source),
            order: isPinned ? PINNED_DEFAULT_ORDER : (source.order ?? 0),
            ttl: source.ttl,
            cardFormat: source.cardFormat,
            animationEnabled: spotlight.panAnimation !== false,
            panAnimation: spotlight.panAnimation !== false,
            hideName: source.hideName === true,
            hideCardTitles: source.cardTitleVisibility === 'hidden' || source.hideCardTitles === true,
            cardTitlePosition: source.cardTitlePosition || '',
            borderStyle: source.borderStyle || '',
            borderColor: source.borderColor || '',
            spotlightLayout: resolved.layout,
            spotlightSize: resolved.size,
            spotlightTileCount: resolved.tileCount,
            itemsLayout: (source.itemsLayout === 'grid' || source.gridExpanded === true) ? 'grid' : 'row',
            useGaplessCards: source.useGaplessCards === true,
            cardTitleCapitalization: source.cardTitleCapitalization || 'normal',
            cardTitleFontFamily: source.cardTitleFontFamily || 'default',
            cardTitleFontSize: source.cardTitleFontSize || 'normal',
            cardTitleColor: source.cardTitleColor || ''
        };
        return defaults;
    }

    function applyUserSectionOverrides(sections, homeScreen, options = {}) {
        const prefMap = getSectionPrefMap(homeScreen);
        const serverById = options.serverSectionsById || new Map();

        return sections.map(section => {
            const storedId = getStoredSectionPrefId(section);
            const pref = prefMap.get(getPrefDedupeKey({ id: section.id }))
                || prefMap.get(storedId);
            let next = { ...section };

            // UI pref: apply for all sections (not gated by userConfigurable)
            const serverItemsLayout = (section.itemsLayout === 'grid' || section.gridExpanded === true)
                ? 'grid'
                : (section.itemsLayout === 'row' ? 'row' : null);
            if (pref?.itemsLayout === 'grid' || pref?.gridExpanded === true) next.itemsLayout = 'grid';
            else if (pref?.itemsLayout === 'row') next.itemsLayout = 'row';
            else if (serverItemsLayout) next.itemsLayout = serverItemsLayout;
            else delete next.itemsLayout;
            delete next.gridExpanded;
            if (pref?.useGaplessCards === true) next.useGaplessCards = true;
            else if (pref?.useGaplessCards === false) next.useGaplessCards = false;
            else if (section.useGaplessCards === true) next.useGaplessCards = true;
            else if (section.useGaplessCards === false) next.useGaplessCards = false;
            else delete next.useGaplessCards;

            if (section.userConfigurable === false) return next;
            if (!pref) return next;
            // Catalog sections resolve to the original server row. Anything already overridden
            // keeps the defaults from the first pass. Recomputing from `section` would record
            // the user's own values as the baseline (pins are not in serverById).
            const serverSection = serverById.get(section.id) || serverById.get(storedId);
            const serverDefaults = serverSection
                ? getServerSectionDefaults(serverSection)
                : (section._userPrefDefaults || getServerSectionDefaults(section));
            if (pref.enabled !== undefined) next.enabled = pref.enabled;
            if (pref.renderMode !== undefined) {
                next.renderMode = pref.renderMode;
                next.spotlight = pref.renderMode === 'Spotlight';
            }
            if (pref.order !== undefined) next.order = pref.order;
            if (pref.ttl !== undefined) next.ttl = pref.ttl;
            if (pref.cardFormat !== undefined) next.cardFormat = pref.cardFormat;
            if (pref.animationEnabled !== undefined) {
                next.spotlightConfig = {
                    ...(next.spotlightConfig || {}),
                    panAnimation: pref.animationEnabled
                };
            }
            if (pref.hideName !== undefined) {
                if (pref.hideName) next.hideName = true;
                else delete next.hideName;
            }
            if (pref.hideCardTitles !== undefined) {
                if (pref.hideCardTitles) {
                    next.cardTitleVisibility = 'hidden';
                    delete next.hideCardTitles;
                } else {
                    delete next.cardTitleVisibility;
                    delete next.hideCardTitles;
                }
            }
            if (pref.cardTitlePosition !== undefined) {
                if (pref.cardTitlePosition && pref.cardTitlePosition !== 'default') {
                    next.cardTitlePosition = pref.cardTitlePosition;
                } else {
                    delete next.cardTitlePosition;
                }
            }
            if (pref.cardTitleCapitalization !== undefined) {
                if (pref.cardTitleCapitalization && pref.cardTitleCapitalization !== 'normal') {
                    next.cardTitleCapitalization = pref.cardTitleCapitalization;
                } else {
                    delete next.cardTitleCapitalization;
                }
            }
            if (pref.cardTitleFontFamily !== undefined) {
                if (pref.cardTitleFontFamily && pref.cardTitleFontFamily !== 'default') {
                    next.cardTitleFontFamily = pref.cardTitleFontFamily;
                } else {
                    delete next.cardTitleFontFamily;
                }
            }
            if (pref.cardTitleFontSize !== undefined) {
                if (pref.cardTitleFontSize && pref.cardTitleFontSize !== 'normal') {
                    next.cardTitleFontSize = pref.cardTitleFontSize;
                } else {
                    delete next.cardTitleFontSize;
                }
            }
            if (pref.borderStyle !== undefined) {
                if (pref.borderStyle) next.borderStyle = pref.borderStyle;
                else delete next.borderStyle;
            }
            if (pref.borderColor !== undefined) {
                if (pref.borderColor) next.borderColor = pref.borderColor;
                else delete next.borderColor;
            }
            if (pref.cardTitleColor !== undefined) {
                if (pref.cardTitleColor) next.cardTitleColor = pref.cardTitleColor;
                else delete next.cardTitleColor;
            }
            if (pref.spotlightLayout !== undefined || pref.spotlightSize !== undefined || pref.spotlightTileCount !== undefined) {
                next.spotlightConfig = { ...(next.spotlightConfig || {}) };
                if (pref.spotlightLayout !== undefined) {
                    next.spotlightConfig.spotlightLayout = pref.spotlightLayout;
                }
                if (pref.spotlightSize !== undefined) {
                    next.spotlightConfig.spotlightSize = pref.spotlightSize;
                }
                if (pref.spotlightTileCount !== undefined) {
                    next.spotlightConfig.tileCount = pref.spotlightTileCount;
                }
            }
            next._userPrefDefaults = serverDefaults;
            return next;
        });
    }

    function buildPinnedSectionConfigs(homeScreen) {
        const configs = [];

        (homeScreen?.pinnedLists || []).forEach(listStr => {
            const list = parsePinnedListString(listStr);
            if (!list || !list.ids.length) return;
            const sectionId = getPinnedListSectionId(list.name);
            configs.push({
                id: sectionId,
                name: list.name,
                enabled: true,
                order: PINNED_DEFAULT_ORDER,
                userConfigurable: true,
                renderMode: 'Normal',
                cardFormat: 'Poster',
                queries: [{
                    _sourceType: 'static',
                    queryOptions: { Ids: [...list.ids] }
                }]
            });
        });

        (homeScreen?.pinnedParents || []).forEach(parentStr => {
            const parent = parsePinnedParentString(parentStr);
            if (!parent) return;
            const sectionId = getPinnedParentSectionId(parent.parentId);
            configs.push({
                id: sectionId,
                name: parent.name,
                enabled: true,
                order: PINNED_DEFAULT_ORDER,
                userConfigurable: true,
                renderMode: 'Normal',
                cardFormat: 'Poster',
                queries: [{
                    queryOptions: buildPinnedParentQueryOptions(parent)
                }]
            });
        });

        return configs;
    }

    async function loadKefinTweaksHomeScreenFromDisplayPrefs(customPrefs) {
        return parseKefinTweaksHomeScreen(customPrefs);
    }

    async function saveKefinTweaksHomeScreen(homeScreen, displayPrefs = null) {
        if (!window.userHelper?.setKefinTweaksFeature) {
            ERR('userHelper.setKefinTweaksFeature not available');
            return false;
        }
        try {
            // If caller passed displayPrefs, still use merge-safe set so siblings are preserved.
            // Refresh cache first when prefs were already loaded to avoid stale overwrites.
            if (displayPrefs?.CustomPrefs) {
                const sanitized = sanitizeHomeScreenSections(homeScreen).homeScreen;
                const kefin = window.userHelper.parseKefinTweaks(displayPrefs);
                kefin.homeScreen = sanitized;
                displayPrefs.CustomPrefs.kefinTweaks = JSON.stringify(kefin);
                displayPrefs.CustomPrefs.kefinHomeScreen = JSON.stringify(homeScreenToLegacyArray(sanitized));
                const ok = await saveEditorDisplayPreferences(displayPrefs);
                if (ok) LOG('kefinTweaks homeScreen saved');
                return ok;
            }
            const ok = await window.userHelper.setKefinTweaksFeature('homeScreen', homeScreen);
            if (ok) LOG('kefinTweaks homeScreen saved');
            return ok;
        } catch (e) {
            ERR('Error saving kefinTweaks homeScreen:', e);
            return false;
        }
    }

    /**
     * Persist kefinTweaks.homeScreen and rewrite Jellyfin homesection0–9 to match
     * (same outbound pairing as saveUserPreferences / getConfig). Single displayPrefs write.
     * Used by the home section configure popover after order/enable changes.
     * @param {Object} homeScreen
     * @returns {Promise<boolean>}
     */
    async function saveKefinTweaksHomeScreenAndSyncNative(homeScreen) {
        if (!window.userHelper?.getUserDisplayPreferences && !window.userHelper?.getUserDisplayPreferencesForUser) {
            ERR('userHelper not available for homeScreen + native sync save');
            return false;
        }
        try {
            const displayPrefs = await getEditorDisplayPreferences();
            if (!displayPrefs) {
                ERR('Could not load display preferences for homeScreen + native sync');
                return false;
            }
            if (!displayPrefs.CustomPrefs) displayPrefs.CustomPrefs = {};

            const sanitized = sanitizeHomeScreenSections(homeScreen).homeScreen;
            const kefin = typeof window.userHelper?.parseKefinTweaks === 'function'
                ? window.userHelper.parseKefinTweaks(displayPrefs)
                : {};
            kefin.homeScreen = sanitized;
            displayPrefs.CustomPrefs.kefinTweaks = JSON.stringify(kefin);
            displayPrefs.CustomPrefs.kefinHomeScreen = JSON.stringify(homeScreenToLegacyArray(sanitized));

            // Build effective sections for slot packing (no inbound native→Kefin enable pass)
            let sections = [];
            const sectionsApi = window.KefinHomeScreen?.getSections;
            if (typeof sectionsApi === 'function') {
                const sectionsResult = await Promise.resolve(sectionsApi());
                const { enabledHomeSections = [] } = sectionsResult || {};
                const serverSections = [...enabledHomeSections];
                const pinnedSections = buildPinnedSectionConfigs(sanitized);
                const serverSectionsById = await buildServerSectionsById();
                serverSections.forEach((section) => {
                    if (section?.id && !serverSectionsById.has(section.id)) {
                        serverSectionsById.set(section.id, section);
                    }
                });
                sections = deduplicateHomeScreenSections([...serverSections, ...pinnedSections]);
                sections = applyUserSectionOverrides(sections, sanitized, { serverSectionsById });
                try {
                    sections = await resolveRecentlyAddedSectionsForUser(sections);
                    sections = applyUserSectionOverrides(sections, sanitized, { serverSectionsById });
                } catch (e) {
                    WARN('resolveRecentlyAddedSectionsForUser failed during native sync save:', e);
                }
                sections = sections.filter((section) => (
                    section.enabled
                    || section.userConfigurable === true
                    || section.userConfigurable === undefined
                ));
                sections = deduplicateHomeScreenSections(sections);
            } else {
                WARN('KefinHomeScreen.getSections unavailable; saving homeScreen without native slot rebuild');
            }

            if (sections.length) {
                syncNativeHomeSectionsFromKefin(
                    sections,
                    displayPrefs.CustomPrefs,
                    sanitized,
                    { syncUi: false }
                );
            }

            const ok = await saveEditorDisplayPreferences(displayPrefs);
            if (ok) LOG('kefinTweaks homeScreen saved (+ native homesectionN sync)');
            else ERR('Failed to save homeScreen + native sync');
            return ok;
        } catch (e) {
            ERR('Error saving homeScreen + syncing native homesectionN:', e);
            return false;
        }
    }

    /**
     * Persist items layout UI preference for a section (row|grid).
     * Home / seasonal / discovery → kefinTweaks.homeScreen; otherwise → kefinTweaks.sectionState.
     * Patches field 13 of the existing pref string so other overrides are preserved.
     * @param {string} sectionId
     * @param {string|boolean} layout - 'row'|'grid', or legacy true→grid
     * @param {{ type?: string }} [options]
     * @returns {Promise<boolean>}
     */
    async function saveSectionItemsLayout(sectionId, layout, options = {}) {
        if (!sectionId) return false;
        try {
            if (!window.userHelper?.getUserDisplayPreferences && !window.userHelper?.getUserDisplayPreferencesForUser) {
                ERR('userHelper not available');
                return false;
            }
            const sectionEl = typeof document !== 'undefined'
                ? [...document.querySelectorAll('[data-section-id]')].find((el) => el.dataset.sectionId === String(sectionId))
                : null;
            const typeHint = options.type
                || sectionEl?.getAttribute?.('data-section-type')
                || sectionEl?.dataset?.sectionType
                || '';
            // series-episodes (and other non-home) must not fall through empty type → homeScreen
            const resolvedType = typeHint
                || (String(sectionId).startsWith('series-episodes-') ? 'series-episodes' : 'home');
            const storedId = getStoredSectionPrefId(sectionEl
                ? { id: sectionId, dataset: sectionEl.dataset, type: resolvedType }
                : { id: sectionId, type: resolvedType });
            const displayPrefs = await getEditorDisplayPreferences();
            const useHomeScreen = isHomeScreenSection(resolvedType);
            let bucket = useHomeScreen
                ? parseKefinTweaksHomeScreen(displayPrefs?.CustomPrefs)
                : parseKefinTweaksSectionState(displayPrefs?.CustomPrefs);
            const raw = findPrefStringInSections(bucket.sections, storedId)
                || findPrefStringInSections(bucket.sections, sectionId);
            const parts = (raw || `${storedId};true`).split(';');
            while (parts.length < SECTION_PREF_FIELD_COUNT) parts.push('');
            parts[0] = storedId;
            if (parts[1] === '') parts[1] = 'true';
            const normalized = normalizeItemsLayout(layout);
            // 'true' is grid for legacy readers; 'row' is an explicit row override. Empty is not written here.
            parts[13] = normalized === 'grid' ? 'true' : 'row';
            if (useHomeScreen) {
                bucket = upsertSectionPref(bucket, parts.join(';'));
                return await saveKefinTweaksHomeScreen(bucket, displayPrefs);
            }
            bucket = upsertSectionPref(bucket, parts.join(';'));
            return await saveKefinTweaksSectionState({ sections: bucket.sections || [] }, displayPrefs);
        } catch (e) {
            ERR('Error saving itemsLayout preference:', e);
            return false;
        }
    }

    /**
     * Persist useGaplessCards UI preference for a section (field 19).
     * @param {string} sectionId
     * @param {boolean} useGaplessCards
     * @param {{ type?: string }} [options]
     * @returns {Promise<boolean>}
     */
    async function saveSectionUseGaplessCards(sectionId, useGaplessCards, options = {}) {
        if (!sectionId) return false;
        try {
            if (!window.userHelper?.getUserDisplayPreferences && !window.userHelper?.getUserDisplayPreferencesForUser) {
                ERR('userHelper not available');
                return false;
            }
            const sectionEl = typeof document !== 'undefined'
                ? [...document.querySelectorAll('[data-section-id]')].find((el) => el.dataset.sectionId === String(sectionId))
                : null;
            const typeHint = options.type
                || sectionEl?.getAttribute?.('data-section-type')
                || sectionEl?.dataset?.sectionType
                || '';
            const resolvedType = typeHint
                || (String(sectionId).startsWith('series-episodes-') ? 'series-episodes' : 'home');
            const storedId = getStoredSectionPrefId(sectionEl
                ? { id: sectionId, dataset: sectionEl.dataset, type: resolvedType }
                : { id: sectionId, type: resolvedType });
            const displayPrefs = await getEditorDisplayPreferences();
            const useHomeScreen = isHomeScreenSection(resolvedType);
            let bucket = useHomeScreen
                ? parseKefinTweaksHomeScreen(displayPrefs?.CustomPrefs)
                : parseKefinTweaksSectionState(displayPrefs?.CustomPrefs);
            const raw = findPrefStringInSections(bucket.sections, storedId)
                || findPrefStringInSections(bucket.sections, sectionId);
            const parts = (raw || `${storedId};true`).split(';');
            while (parts.length < SECTION_PREF_FIELD_COUNT) parts.push('');
            parts[0] = storedId;
            if (parts[1] === '') parts[1] = 'true';
            parts[19] = useGaplessCards === true ? 'true' : (useGaplessCards === false ? 'false' : '');
            if (useHomeScreen) {
                bucket = upsertSectionPref(bucket, parts.join(';'));
                return await saveKefinTweaksHomeScreen(bucket, displayPrefs);
            }
            bucket = upsertSectionPref(bucket, parts.join(';'));
            return await saveKefinTweaksSectionState({ sections: bucket.sections || [] }, displayPrefs);
        } catch (e) {
            ERR('Error saving useGaplessCards preference:', e);
            return false;
        }
    }

    /**
     * Read itemsLayout from homeScreen or sectionState for a section id.
     * @param {string} sectionId
     * @param {{ type?: string }} [options]
     * @returns {Promise<'row'|'grid'|null>}
     */
    async function loadSectionItemsLayout(sectionId, options = {}) {
        if (!sectionId) return null;
        try {
            if (!window.userHelper?.getUserDisplayPreferences && !window.userHelper?.getUserDisplayPreferencesForUser) return null;
            const displayPrefs = await getEditorDisplayPreferences();
            const typeHint = options.type
                || (String(sectionId).startsWith('series-episodes-') ? 'series-episodes' : 'home');
            const bucket = isHomeScreenSection(typeHint)
                ? parseKefinTweaksHomeScreen(displayPrefs?.CustomPrefs)
                : parseKefinTweaksSectionState(displayPrefs?.CustomPrefs);
            const storedId = getStoredSectionPrefId({ id: sectionId, type: typeHint });
            const raw = findPrefStringInSections(bucket.sections, storedId)
                || findPrefStringInSections(bucket.sections, sectionId);
            if (!raw) return null;
            const pref = parseSectionPrefString(raw);
            return pref?.itemsLayout || null;
        } catch (e) {
            WARN('Error loading itemsLayout preference:', e);
            return null;
        }
    }

    /** @deprecated Use saveSectionItemsLayout */
    async function saveSectionGridExpanded(sectionId, gridExpanded) {
        if (gridExpanded === 'row' || gridExpanded === 'grid') {
            return saveSectionItemsLayout(sectionId, gridExpanded);
        }
        return saveSectionItemsLayout(sectionId, gridExpanded === true ? 'grid' : 'row');
    }

    function homeScreenToLegacyArray(homeScreen) {
        const seen = new Set();
        return (homeScreen?.sections || []).map(str => {
            const pref = parseSectionPrefString(str);
            if (!pref) return null;
            const key = getPrefDedupeKey(pref);
            if (!key || seen.has(key)) return null;
            seen.add(key);
            return {
                id: key,
                enabled: pref.enabled !== false,
                order: pref.order ?? 0
            };
        }).filter(Boolean);
    }

    /**
     * Get Jellyfin default sections from display preferences
     */
    function getJellyfinSectionsFromPrefs(displayPrefs) {
        const sections = [];
        const customPrefs = displayPrefs?.CustomPrefs || {};
        
        // Build a set of all base IDs that appear in any homesectionN field (0-9)
        const enabledBaseIds = new Set();
        for (let i = 0; i <= 9; i++) {
            const homesectionValue = resolveHomesectionValue(customPrefs, i);
            if (homesectionValue && homesectionValue !== 'none') {
                enabledBaseIds.add(homesectionValue);
            }
        }
        
        // Parse user home screen section preferences
        const homeScreen = parseKefinTweaksHomeScreen(customPrefs);
        const kefinHomeScreen = homeScreenToLegacyArray(homeScreen);
        
        // Process each Jellyfin section
        JELLYFIN_HOME_SECTIONS.forEach((baseId, index) => {
            const homesectionKey = `homesection${index}`;
            
            // Section is enabled if its base ID appears in ANY homesectionN field (0-8)
            const isEnabled = enabledBaseIds.has(baseId);
            
            // Get order and enabled status from kefinHomeScreen if available
            let order = 0;
            let enabledFromPrefs = isEnabled; // Default to homesectionN value
            
            if (Array.isArray(kefinHomeScreen) && kefinHomeScreen.length > 0) {
                // Look for section by base ID (new format) or homesectionKey (old format for backward compatibility)
                const sectionPref = kefinHomeScreen.find(s => 
                    s.id === baseId || s.id === homesectionKey
                );
                if (sectionPref) {
                    if (sectionPref.order !== undefined) {
                        order = sectionPref.order;
                    }
                    if (sectionPref.enabled !== undefined) {
                        enabledFromPrefs = sectionPref.enabled;
                    }
                }
            }
            
            sections.push({
                id: baseId, // Use base ID directly, no -jellyfin suffix
                name: getJellyfinSectionName(baseId),
                enabled: enabledFromPrefs,
                order: order,
                hidden: false,
                isJellyfin: true,
                jellyfinBaseId: baseId, // Track the Jellyfin base ID
                homesectionKey: homesectionKey // Keep for backward compatibility
            });
        });
        
        return sections;
    }

    /**
     * Get display name for Jellyfin section
     */
    function getJellyfinSectionName(baseId) {
        const names = {
            'smalllibrarytiles': 'My Media',
            'librarybuttons': 'My Media (small)',
            'resume': 'Continue Watching',
            'resumeaudio': 'Continue Listening',
            'resumebook': 'Continue Reading',
            'nextup': 'Next Up',
            'latestmedia': 'Recently Added Media',
            'livetv': 'Live TV',
            'activerecordings': 'Active Recordings',
            'none': 'None'
        };
        return names[baseId] || baseId;
    }

    /** Label aliases for matching native select options across Jellyfin versions. */
    function getJellyfinSectionLabelAliases(baseId) {
        const primary = getJellyfinSectionName(baseId);
        const aliases = {
            resume: ['Continue Watching', 'Resume'],
            resumeaudio: ['Continue Listening', 'Resume Audio'],
            resumebook: ['Continue Reading', 'Resume Book'],
            latestmedia: ['Recently Added Media', 'Latest Media'],
            none: ['None']
        };
        const list = aliases[baseId] || (primary ? [primary] : []);
        if (primary && !list.includes(primary)) list.unshift(primary);
        return list;
    }

    function findNativeHomeSectionSelect(index1Based) {
        const id = `selectHomeSection${index1Based}`;
        const scoped = document.querySelector(`.homeScreenSettingsContainer #${id}`);
        if (scoped) return scoped;
        const page = document.querySelector('.libraryPage:not(.hide)');
        if (page) {
            const inPage = page.querySelector(`#${id}`);
            if (inPage) return inPage;
        }
        return document.getElementById(id);
    }

    /**
     * Resolve the option value to set on a native home-section select.
     * v12 often uses empty value="" for the default/selected option; match by label when needed.
     */
    function resolveNativeHomeSectionOptionValue(select, jellyfinId) {
        if (!select) return null;
        const target = (!jellyfinId || jellyfinId === 'none') ? 'none' : String(jellyfinId).toLowerCase();
        const options = Array.from(select.options || []);

        if (target !== 'none') {
            const byValue = options.find(o => o.value === target);
            if (byValue) return byValue.value;
        } else {
            const noneByValue = options.find(o => o.value === 'none');
            if (noneByValue) return noneByValue.value;
        }

        const labels = getJellyfinSectionLabelAliases(target).map(l => l.toLowerCase());
        const byLabel = options.find(o => labels.includes(String(o.textContent || '').trim().toLowerCase()));
        if (byLabel) return byLabel.value;

        if (target === 'none') return 'none';
        return null;
    }

    function setNativeHomeSectionSelect(select, jellyfinId) {
        if (!select) return;
        const value = resolveNativeHomeSectionOptionValue(select, jellyfinId);
        if (value === null) return;
        try {
            select.value = value;
            select.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
        } catch (e) {
            WARN('Failed to sync native home section select UI:', e);
        }
    }

    /**
     * Load user preferences from display preferences
     * @param {Object} displayPrefs - Optional display preferences object to use instead of fetching
     */
    async function loadUserPreferences(displayPrefs = null) {
        try {
            if (!displayPrefs) {
                if (!window.userHelper || (!window.userHelper.getUserDisplayPreferences && !window.userHelper.getUserDisplayPreferencesForUser)) {
                    WARN('userHelper not available');
                    return { kefinHomeScreen: [], homesections: {} };
                }

                displayPrefs = await getEditorDisplayPreferences();
            }
            
            if (!displayPrefs || !displayPrefs.CustomPrefs) {
                return { kefinHomeScreen: [], homesections: {} };
            }

            const customPrefs = displayPrefs.CustomPrefs;
            const homeScreen = parseKefinTweaksHomeScreen(customPrefs);
            const kefinHomeScreen = homeScreenToLegacyArray(homeScreen);

            // Extract homesectionN values (Jellyfin defaults when keys absent/empty)
            const homesections = {};
            for (let i = 0; i <= 9; i++) {
                const key = `homesection${i}`;
                homesections[key] = resolveHomesectionValue(customPrefs, i);
            }

            return {
                homeScreen,
                kefinHomeScreen: Array.isArray(kefinHomeScreen) ? kefinHomeScreen : [],
                homesections: homesections
            };
        } catch (error) {
            ERR('Error loading user preferences:', error);
            return { homeScreen: createEmptyHomeScreen(), kefinHomeScreen: [], homesections: {} };
        }
    }

    function mergeEditorSectionsIntoHomeScreen(homeScreen, editorSections, serverSectionsById) {
        const home = homeScreen || createEmptyHomeScreen();
        const editorIds = new Set(editorSections.map(s => getStoredSectionPrefId(s)));
        const kept = (home.sections || []).filter(str => {
            const pref = parseSectionPrefString(str);
            if (!pref?.id) return false;
            return !editorIds.has(getPrefDedupeKey(pref));
        });
        const updated = editorSections.map(section => {
            const storedId = getStoredSectionPrefId(section);
            const serverSection = serverSectionsById.get(section.id) || section;
            const existingRaw = (home.sections || []).find(s => {
                const pref = parseSectionPrefString(s);
                return pref?.id && getPrefDedupeKey(pref) === storedId;
            });
            const existing = parseSectionPrefString(existingRaw) || {};
            const serverDefaults = section._userPrefDefaults
                || getServerSectionDefaults(serverSection);
            return serializeSectionPref(
                storedId,
                section.enabled !== false,
                { ...existing, order: section.order },
                serverDefaults
            );
        });
        return sanitizeHomeScreenSections({
            ...home,
            sections: [...kept, ...updated]
        }).homeScreen;
    }

    /**
     * Sync patch for outbound DisplayPreferences CustomPrefs from live editor sections.
     * Uses the outbound prefs shell when provided; otherwise userHelper/localStorage cache.
     * @returns {{ kefinTweaks: string, kefinHomeScreen: string }|null}
     */
    function buildKefinCustomPrefsPatch(sections, customPrefsShell) {
        if (!Array.isArray(sections) || sections.length === 0) return null;

        let customPrefs = customPrefsShell && typeof customPrefsShell === 'object'
            ? customPrefsShell
            : null;
        if (!customPrefs) {
            try {
                if (window.LocalStorageCache) {
                    const cache = new window.LocalStorageCache();
                    const cached = cache.get('userDisplayPreferences');
                    if (cached?.CustomPrefs) customPrefs = { ...cached.CustomPrefs };
                }
            } catch (_) { /* ignore */ }
        }
        if (!customPrefs) customPrefs = {};

        const existingHomeScreen = parseKefinTweaksHomeScreen(customPrefs);
        const serverMap = new Map();
        sections.forEach((s) => {
            if (s?.id) serverMap.set(s.id, s);
        });
        const homeScreen = mergeEditorSectionsIntoHomeScreen(existingHomeScreen, sections, serverMap);
        const kefin = typeof window.userHelper?.parseKefinTweaks === 'function'
            ? window.userHelper.parseKefinTweaks(customPrefs)
            : {};
        kefin.homeScreen = homeScreen;
        return {
            kefinTweaks: JSON.stringify(kefin),
            kefinHomeScreen: JSON.stringify(homeScreenToLegacyArray(homeScreen))
        };
    }

    function findDisplayPrefsArg(args) {
        if (!args || !args.length) return null;
        for (let i = 0; i < args.length; i++) {
            const a = args[i];
            if (a && typeof a === 'object' && !Array.isArray(a) && ('CustomPrefs' in a || 'Id' in a || 'Client' in a)) {
                return a;
            }
        }
        // jellyfin-apiclient: (id, prefs, userId, client) — prefs often at [1]
        if (args[1] && typeof args[1] === 'object' && !Array.isArray(args[1])) return args[1];
        return null;
    }

    function applyKefinPatchToDisplayPrefs(prefs, sections) {
        if (!prefs || !Array.isArray(sections) || !sections.length) return false;
        if (!prefs.CustomPrefs || typeof prefs.CustomPrefs !== 'object') {
            prefs.CustomPrefs = {};
        }
        const patch = buildKefinCustomPrefsPatch(sections, prefs.CustomPrefs);
        if (!patch) return false;
        prefs.CustomPrefs.kefinTweaks = patch.kefinTweaks;
        prefs.CustomPrefs.kefinHomeScreen = patch.kefinHomeScreen;
        return true;
    }

    function disarmNativeHomeSaveKefinMerge() {
        const state = nativeHomeSaveMergeState;
        nativeHomeSaveMergeState = null;
        if (!state) return;
        if (state.timeoutId != null) {
            clearTimeout(state.timeoutId);
            state.timeoutId = null;
        }
        const apiClient = state.apiClient;
        if (apiClient && state.original
            && apiClient.updateDisplayPreferences !== state.original
            && typeof state.original === 'function') {
            apiClient.updateDisplayPreferences = state.original;
        }
    }

    /**
     * One-shot: next ApiClient.updateDisplayPreferences merges live Kefin CustomPrefs, then disarms.
     */
    function armNativeHomeSaveKefinMerge({ getSections, timeoutMs = 2000 } = {}) {
        const apiClient = window.ApiClient;
        if (!apiClient || typeof apiClient.updateDisplayPreferences !== 'function') {
            WARN('armNativeHomeSaveKefinMerge: ApiClient.updateDisplayPreferences unavailable');
            return false;
        }

        // Already armed: refresh callback / reset timeout; do not stack wrappers
        if (nativeHomeSaveMergeState) {
            nativeHomeSaveMergeState.getSections = getSections;
            if (nativeHomeSaveMergeState.timeoutId != null) {
                clearTimeout(nativeHomeSaveMergeState.timeoutId);
            }
            nativeHomeSaveMergeState.timeoutId = setTimeout(() => {
                if (nativeHomeSaveMergeState) {
                    LOG('Native Save Kefin merge: timeout disarm (no DisplayPreferences flush)');
                    disarmNativeHomeSaveKefinMerge();
                }
            }, timeoutMs);
            return true;
        }

        const original = apiClient.updateDisplayPreferences.bind(apiClient);
        const state = {
            apiClient,
            original,
            getSections,
            timeoutId: null
        };
        nativeHomeSaveMergeState = state;

        apiClient.updateDisplayPreferences = function (...args) {
            try {
                const sections = typeof state.getSections === 'function' ? state.getSections() : null;
                const prefs = findDisplayPrefsArg(args);
                if (prefs && Array.isArray(sections) && sections.length) {
                    const ok = applyKefinPatchToDisplayPrefs(prefs, sections);
                    if (ok) LOG('Merged live kefinTweaks into outbound DisplayPreferences');
                }
            } catch (e) {
                ERR('Failed to merge kefinTweaks into outbound DisplayPreferences:', e);
            }
            disarmNativeHomeSaveKefinMerge();
            return original(...args);
        };

        state.timeoutId = setTimeout(() => {
            if (nativeHomeSaveMergeState === state) {
                LOG('Native Save Kefin merge: timeout disarm (no DisplayPreferences flush)');
                disarmNativeHomeSaveKefinMerge();
            }
        }, timeoutMs);

        LOG('Armed one-shot DisplayPreferences Kefin merge');
        return true;
    }

    /**
     * Map discovery section ids → parent group { groupId, groupName } for User > Home badges.
     * Includes DISCOVERY_SECTION_GROUPS and discoveryEnabled sections in CUSTOM_SECTION_GROUPS.
     * @param {Object} mergedConfig
     * @returns {Map<string, { groupId: string, groupName: string }>}
     */
    function buildDiscoverySectionGroupMap(mergedConfig) {
        const map = new Map();
        if (!mergedConfig) return map;

        const stampGroup = (group, discoveryOnly) => {
            const groupId = String(group?.id || '');
            const groupName = String(group?.name || groupId || 'Unnamed Group');
            (group?.sections || []).forEach((section) => {
                if (!section?.id) return;
                if (discoveryOnly && section.discoveryEnabled !== true) return;
                map.set(section.id, { groupId, groupName });
            });
        };

        (mergedConfig.DISCOVERY_SECTION_GROUPS || []).forEach((group) => stampGroup(group, false));
        (mergedConfig.CUSTOM_SECTION_GROUPS || []).forEach((group) => stampGroup(group, true));
        return map;
    }

    function buildServerSectionsByIdFromConfig(mergedConfig) {
        const map = new Map();
        if (!mergedConfig) return map;
        const allGroups = [
            ...(mergedConfig.HOME_SECTION_GROUPS || []),
            ...(mergedConfig.SEASONAL_SECTION_GROUPS || []),
            ...(mergedConfig.DISCOVERY_SECTION_GROUPS || []),
            ...(mergedConfig.CUSTOM_SECTION_GROUPS || [])
        ];
        flattenSectionGroups(allGroups).forEach(section => {
            if (section?.id) map.set(section.id, section);
        });
        return map;
    }

    async function buildServerSectionsById() {
        if (!window.KefinHomeScreen?.getConfig) return new Map();
        try {
            const mergedConfig = await window.KefinHomeScreen.getConfig();
            return buildServerSectionsByIdFromConfig(mergedConfig);
        } catch (e) {
            WARN('Could not build server sections map:', e);
            return new Map();
        }
    }

    /**
     * Merge user preferences with sections (editor helper for Jellyfin native rows).
     * Kefin enable/disable comes from homeScreen prefs / catalog defaults only —
     * Jellyfin enable/order for native rows comes from CustomPrefs.homesectionN;
     * Kefin enable is owned by homeScreen prefs (see enableJellyfinSectionsFromKefin).
     */
    function mergeUserPreferences(sections, userPrefs, mergedConfig = null, displayPrefs = null) {
        const homeScreen = userPrefs.homeScreen || parseKefinTweaksHomeScreen(displayPrefs?.CustomPrefs);
        const prefMap = getSectionPrefMap(homeScreen);
        const customPrefs = displayPrefs?.CustomPrefs || {};

        // Build set of base IDs that appear in ANY homesectionN field (0-9) for Jellyfin sections
        const enabledJellyfinBaseIds = new Set();
        for (let i = 0; i <= 9; i++) {
            const homesectionValue = resolveHomesectionValue(customPrefs, i);
            if (homesectionValue && homesectionValue !== 'none') {
                enabledJellyfinBaseIds.add(homesectionValue);
            }
        }

        // Helper to get default enabled status from config
        const getDefaultEnabled = (sectionId) => {
            if (!mergedConfig) return true; // Default to enabled if no config
            
            // Search through all section groups
            const allGroups = [
                ...(mergedConfig.HOME_SECTION_GROUPS || []),
                ...(mergedConfig.SEASONAL_SECTION_GROUPS || []),
                ...(mergedConfig.DISCOVERY_SECTION_GROUPS || []),
                ...(mergedConfig.CUSTOM_SECTION_GROUPS || [])
            ];
            
            for (const group of allGroups) {
                if (group.sections) {
                    const section = group.sections.find(s => s.id === sectionId);
                    if (section) {
                        return section.enabled !== false;
                    }
                }
            }
            
            return true; // Default to enabled if not found
        };

        // Helper to check if a section ID is a Jellyfin section
        const isJellyfinSection = (sectionId) => {
            return JELLYFIN_HOME_SECTIONS.includes(sectionId);
        };

        // Update sections with user preferences
        return sections.map(section => {
            const sectionId = section.id;
            let isEnabled;
            
            // For Jellyfin sections, check if base ID appears in any homesectionN field
            if (section.isJellyfin || isJellyfinSection(sectionId)) {
                const baseId = section.jellyfinBaseId || sectionId;
                isEnabled = enabledJellyfinBaseIds.has(baseId);
            } else {
                const pref = prefMap.get(getPrefDedupeKey({ id: sectionId }))
                    || prefMap.get(sectionId);
                const hasUserEnabledPref = pref && pref.enabled !== undefined;
                isEnabled = hasUserEnabledPref
                    ? pref.enabled
                    : getDefaultEnabled(sectionId);
            }
            
            const pref = prefMap.get(getPrefDedupeKey({ id: sectionId }))
                || prefMap.get(sectionId);
            const userOrder = pref?.order;
            
            return {
                ...section,
                enabled: isEnabled,
                order: userOrder !== undefined ? userOrder : (section.order || 0)
            };
        });
    }

    /**
     * Save user preferences to display preferences
     * @param {Array} sections
     * @param {{ pairNativeHomeSections?: boolean|null }} [options]
     *   pairNativeHomeSections: true/false to set override; null/undefined to leave unchanged;
     *   pass 'default' symbol via omitOverride to clear dirty override
     */
    async function saveUserPreferences(sections, options = {}) {
        try {
            if (!window.userHelper || (!window.userHelper.getUserDisplayPreferences && !window.userHelper.getUserDisplayPreferencesForUser)) {
                ERR('userHelper not available');
                return false;
            }

            // Get display preferences for the user being edited (URL userId or session)
            const displayPrefs = await getEditorDisplayPreferences();
            
            if (!displayPrefs) {
                ERR('Could not load display preferences');
                return false;
            }

            if (!displayPrefs.CustomPrefs) {
                displayPrefs.CustomPrefs = {};
            }

            const customPrefs = displayPrefs.CustomPrefs;

            // Build kefinTweaks.homeScreen with sparse section strings
            const existingHomeScreen = parseKefinTweaksHomeScreen(customPrefs);
            const serverSectionsById = await buildServerSectionsById();
            const homeScreen = sanitizeHomeScreenSections(
                mergeEditorSectionsIntoHomeScreen(existingHomeScreen, sections, serverSectionsById)
            ).homeScreen;

            // Preserve or update dirty-only pairNativeHomeSections
            if (Object.prototype.hasOwnProperty.call(options, 'pairNativeHomeSections')) {
                const serverDefault = getServerPairNativeHomeSectionsDefault();
                const next = options.pairNativeHomeSections;
                if (next === null || next === undefined) {
                    delete homeScreen.pairNativeHomeSections;
                } else if (next === serverDefault) {
                    delete homeScreen.pairNativeHomeSections;
                } else {
                    homeScreen.pairNativeHomeSections = next === true;
                }
            } else if (typeof existingHomeScreen.pairNativeHomeSections === 'boolean') {
                homeScreen.pairNativeHomeSections = existingHomeScreen.pairNativeHomeSections;
            }

            const kefin = typeof window.userHelper?.parseKefinTweaks === 'function'
                ? window.userHelper.parseKefinTweaks(customPrefs)
                : {};
            kefin.homeScreen = homeScreen;
            customPrefs.kefinTweaks = JSON.stringify(kefin);
            customPrefs.kefinHomeScreen = JSON.stringify(homeScreenToLegacyArray(homeScreen));

            // Rewrite Jellyfin homesectionN (+ native selects) from enabled Kefin sections
            syncNativeHomeSectionsFromKefin(sections, customPrefs, homeScreen, { syncUi: true });

            // Save
            const success = await saveEditorDisplayPreferences(displayPrefs);
            if (success) {
                LOG('User preferences saved successfully');
                window.homeScreen3?.notifyUserHomePreferencesChanged?.('userHomePrefsSaved');
            } else {
                ERR('Failed to save user preferences');
            }
            return success;
        } catch (error) {
            ERR('Error saving user preferences:', error);
            return false;
        }
    }

    /**
     * Wait until admin homeScreen-configuration has registered getSections/getConfig.
     * Injector loads deps in parallel, so prefs can open before that API exists.
     */
    function waitForHomeScreenSectionsApi(timeoutMs = 15000, intervalMs = 100) {
        return new Promise((resolve) => {
            if (typeof window.KefinHomeScreen?.getSections === 'function'
                && typeof window.KefinHomeScreen?.getConfig === 'function') {
                resolve(true);
                return;
            }
            const start = Date.now();
            const timer = setInterval(() => {
                if (typeof window.KefinHomeScreen?.getSections === 'function'
                    && typeof window.KefinHomeScreen?.getConfig === 'function') {
                    clearInterval(timer);
                    resolve(true);
                    return;
                }
                if (Date.now() - start >= timeoutMs) {
                    clearInterval(timer);
                    resolve(false);
                }
            }, intervalMs);
        });
    }

    function delay(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    /**
     * Render user home sections editor
     */
    async function renderUserHomeSectionsEditor(container) {
        if (!container) {
            ERR('Container not provided');
            return;
        }

        activeUserHomeEditorSections = null;

        try {
            container.innerHTML = '<div class="listItemBodyText secondary">Loading home sections…</div>';

            const apiReady = await waitForHomeScreenSectionsApi();
            if (!apiReady) {
                ERR('KefinHomeScreen.getSections not available');
                container.innerHTML = '<div class="listItemBodyText secondary">Error loading editor. Please refresh the page.</div>';
                return;
            }

            if (!window.KefinTweaksUI || !window.KefinTweaksUI.renderHomeSectionsOrderEditor) {
                ERR('KefinTweaksUI.renderHomeSectionsOrderEditor not available');
                container.innerHTML = '<div class="listItemBodyText secondary">Error loading editor. Please refresh the page.</div>';
                return;
            }

            // Resolved Kefin sections only (no Jellyfin-native duplicate rows)
            const userConfig = await getConfig();
            let mergedHomeConfig = null;
            try {
                mergedHomeConfig = await window.KefinHomeScreen?.getConfig?.();
            } catch (e) {
                WARN('Could not load merged home config for editor labels:', e);
            }
            const discoveryFeatureEnabled = mergedHomeConfig?.DISCOVERY_SETTINGS?.enabled !== false;
            const serverSectionsById = buildServerSectionsByIdFromConfig(mergedHomeConfig);
            const discoveryGroupMap = buildDiscoverySectionGroupMap(mergedHomeConfig);

            const filterEditorSection = (s) => {
                if (s.userConfigurable === false) return false;
                // Keep hidden sections only when currently enabled
                if (s.hidden === true && s.enabled === false) return false;
                return true;
            };

            const normalizeEditorSectionType = (section) => {
                if (isDiscoverySectionForPref(section)) return 'discovery';
                const t = String(section.type || '').toLowerCase();
                if (t === 'seasonal') return 'seasonal';
                return 'home';
            };

            let homeSections = (userConfig.sections || []).filter(filterEditorSection);
            let discoverySections = [];
            if (discoveryFeatureEnabled && Array.isArray(userConfig.enabledDiscoverySections)) {
                discoverySections = applyUserSectionOverrides(
                    userConfig.enabledDiscoverySections.filter(filterEditorSection),
                    userConfig.homeScreen,
                    { serverSectionsById }
                ).map((section) => {
                    const groupMeta = discoveryGroupMap.get(section.id);
                    if (!groupMeta) return section;
                    return {
                        ...section,
                        discoveryGroupId: groupMeta.groupId,
                        discoveryGroupName: groupMeta.groupName
                    };
                });
            }

            let allSections = [...homeSections, ...discoverySections].map((section) => {
                const serverSection = serverSectionsById.get(section.id);
                const caption = section.caption || serverSection?.caption;
                const groupMeta = discoveryGroupMap.get(section.id);
                const next = {
                    ...section,
                    type: normalizeEditorSectionType(section),
                    ...(caption != null && caption !== '' ? { caption } : {})
                };
                if (groupMeta) {
                    next.discoveryGroupId = groupMeta.groupId;
                    next.discoveryGroupName = groupMeta.groupName;
                }
                return next;
            });

            // Sort by order
            allSections.sort((a, b) => (a.order || 0) - (b.order || 0));

            // Create editor HTML
            const editorHTML = window.KefinTweaksUI.renderHomeSectionsOrderEditor(allSections, {
                showUpDownButtons: true
            });

            const serverPairDefault = getServerPairNativeHomeSectionsDefault();
            const effectivePair = resolvePairNativeHomeSections(userConfig.homeScreen);
            const pairDescOn = 'Do NOT enable this if you use the official Jellyfin for Roku or Android TV clients. When this is enabled, your Home Screen on those clients will be empty and you will need to go to your User Settings to re-enable sections.';
            const pairDescOff = 'Do NOT enable this if you use the official Jellyfin for Roku or Android TV clients. When this is enabled, your Home Screen on those clients will be empty and you will need to go to your User Settings to re-enable sections.';
            const pairToggleHTML = typeof window.KefinTweaksUI?.buildToggleCard === 'function'
                ? window.KefinTweaksUI.buildToggleCard(
                    'kefin-user-pair-native-home-sections',
                    !effectivePair,
                    'Improve Home Screen Performance',
                    !effectivePair ? pairDescOn : pairDescOff,
                    { hintKey: 'pairNativeHomeSections' }
                )
                : '';

            container.innerHTML = `
                <div class="verticalSection verticalSection-extrabottompadding">
                    <div class="sectionTitleContainer" style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 0.5em;">
                        <h2 class="sectionTitle">Home Sections Order</h2>
                        <button type="button" class="emby-button raised kefin-restore-defaults-btn" title="Restore Defaults" aria-label="Restore Defaults">
                            <span class="restoreBtn" aria-hidden="true"></span>
                        </button>
                    </div>
                    ${editorHTML}
                    ${pairToggleHTML ? `
                        <div class="verticalSection" style="margin-top: 1.5em;" id="kefin-user-pair-native-wrap">
                            ${pairToggleHTML}
                        </div>
                    ` : ''}
                </div>
            `;

            // Pair-native toggle: dirty-only persist (INVERTED UI: on in UI means flag == false)
            const pairCheckbox = container.querySelector('#kefin-user-pair-native-home-sections');
            const pairCard = pairCheckbox?.closest('.kefin-toggle-card');
            if (pairCheckbox && pairCard) {
                const pairSwitch = pairCard.querySelector('.kefin-toggle-switch, .toggle-slider, button');
                // When the toggle appears "on" in the UI, the flag is actually false (inverse)
                const updatePairDesc = (checked) => {
                    // checked (UI "on") means flag === false
                    const desc = pairCard.querySelector('.kefin-toggle-card-desc');
                    if (desc) desc.textContent = checked ? pairDescOn : pairDescOff;
                };
                const onPairToggle = async () => {
                    // checked (UI 'on') means flag should be false
                    const flagValue = !pairCheckbox.checked;
                    updatePairDesc(pairCheckbox.checked);
                    if (typeof window.KefinTweaksUI?.updateToggleSwitchUI === 'function' && pairSwitch) {
                        window.KefinTweaksUI.updateToggleSwitchUI(pairSwitch, pairCheckbox.checked);
                    }
                    // For persistence: (flagValue === serverPairDefault) ? null : flagValue
                    await saveUserPreferences(allSections, {
                        pairNativeHomeSections: flagValue === serverPairDefault ? null : flagValue
                    });
                };
                pairSwitch?.addEventListener('click', (e) => {
                    e.preventDefault();
                    pairCheckbox.checked = !pairCheckbox.checked;
                    onPairToggle();
                });
                pairCheckbox.addEventListener('change', onPairToggle);

                // On initial render, enforce the correct description and checked value
                // (in case render logic needs to set checked/unchecked based on flag)
                // (Optional: If not already being handled by upstream render logic)
                //pairCheckbox.checked = !effectivePair;
                updatePairDesc(pairCheckbox.checked);
            }

            // Restore Defaults: confirm then clear kefinHomeScreen and re-render
            const restoreBtn = container.querySelector('.kefin-restore-defaults-btn');
            if (restoreBtn && window.ModalSystem) {
                restoreBtn.addEventListener('click', () => {
                    const modalId = 'kefin-user-homescreen-restore-defaults';
                    const content = '<p class="listItemBodyText">Restoring the default Home Screen Settings will override your existing settings. Are you sure you want to proceed?</p>';
                    const footer = `
                        <button type="button" class="emby-button button-cancel button-flat" onclick="window.ModalSystem.close('${modalId}')">Cancel</button>
                        <button type="button" class="emby-button raised button-submit" id="kefin-restore-defaults-confirm">Proceed</button>
                    `;
                    window.ModalSystem.create({
                        id: modalId,
                        title: 'Restore Defaults',
                        content: content,
                        footer: footer,
                        closeOnBackdrop: true,
                        closeOnEscape: true,
                        showCloseButton: true,
                        onOpen: (modal) => {
                            const confirmBtn = modal.dialogFooter && modal.dialogFooter.querySelector('#kefin-restore-defaults-confirm');
                            if (confirmBtn) {
                                confirmBtn.addEventListener('click', async () => {
                                    try {
                                        if (!window.userHelper || (!window.userHelper.getUserDisplayPreferences && !window.userHelper.getUserDisplayPreferencesForUser)) {
                                            WARN('userHelper not available');
                                            return;
                                        }
                                        const displayPrefs = await getEditorDisplayPreferences();
                                        if (!displayPrefs) {
                                            WARN('Could not load display preferences');
                                            return;
                                        }
                                        if (!displayPrefs.CustomPrefs) {
                                            displayPrefs.CustomPrefs = {};
                                        }
                                        const existing = parseKefinTweaksHomeScreen(displayPrefs.CustomPrefs);
                                        existing.sections = [];
                                        const kefin = typeof window.userHelper?.parseKefinTweaks === 'function'
                                            ? window.userHelper.parseKefinTweaks(displayPrefs)
                                            : {};
                                        kefin.homeScreen = existing;
                                        displayPrefs.CustomPrefs.kefinTweaks = JSON.stringify(kefin);
                                        displayPrefs.CustomPrefs.kefinHomeScreen = '[]';
                                        const ok = await saveEditorDisplayPreferences(displayPrefs);
                                        if (ok) {
                                            window.homeScreen3?.notifyUserHomePreferencesChanged?.('userHomePrefsRestoreDefaults');
                                            window.ModalSystem.close(modalId);
                                            await renderUserHomeSectionsEditor(container);
                                            if (window.KefinTweaksToaster && window.KefinTweaksToaster.toast) {
                                                window.KefinTweaksToaster.toast('Home Screen settings restored to defaults.');
                                            }
                                        } else {
                                            WARN('Failed to restore defaults');
                                        }
                                    } catch (e) {
                                        ERR('Error restoring defaults:', e);
                                    }
                                });
                            }
                        }
                    });
                });
            }

            // Setup event listeners
            // Find the sections-container which wraps both enabled and disabled lists
            const editorContainer = container.querySelector('.sections-container') || container.querySelector('.group-sections-list');
            if (editorContainer && window.KefinTweaksUI.setupOrderEditorListeners) {
                // Track current section state
                let currentSections = [...allSections];
                activeUserHomeEditorSections = currentSections;
                let isSaving = false;

                // Extract save logic into reusable function
                const performSave = async () => {
                    if (isSaving) return; // Prevent concurrent saves
                    isSaving = true;
                    
                    try {
                        // Read DOM order and update sections array
                        // Only read order from enabled sections list (disabled sections preserve their order)
                        const enabledList = container.querySelector('.enabled-sections-list') || editorContainer.querySelector('.enabled-sections-list');
                        const sectionIdToOrder = new Map();
                        
                        if (enabledList) {
                            // Get all section rows in enabled list in their current DOM order
                            const sectionRows = Array.from(enabledList.querySelectorAll('.section-row'));
                            
                            // Assign order values starting from 1, incrementing by 1 for each section in DOM order
                            sectionRows.forEach((row, index) => {
                                const sectionId = row.dataset.sectionId;
                                if (sectionId) {
                                    sectionIdToOrder.set(sectionId, index + 1);
                                }
                            });
                        }
                        
                        // Update order values in currentSections based on DOM order (only for enabled sections)
                        currentSections.forEach(section => {
                            const domOrder = sectionIdToOrder.get(section.id);
                            if (domOrder !== undefined) {
                                // Only update order if section is in enabled list
                                section.order = domOrder;
                            }
                            // Disabled sections keep their existing order value (not updated)
                        });
                        
                        await saveUserPreferences(currentSections);
                    } finally {
                        isSaving = false;
                    }
                };

                const handleToggleChange = async (sectionId, enabled) => {
                    const section = currentSections.find(s => (s.id || '') === sectionId);
                    if (section) {
                        section.enabled = enabled;
                    }
                    // Auto-save when toggle changes
                    await performSave();
                };

                // Setup listeners with auto-save on order changes
                window.KefinTweaksUI.setupOrderEditorListeners(editorContainer, {
                    onOrderChange: null, // Don't update order values during drag/drop, we'll read from DOM
                    onToggleChange: handleToggleChange,
                    getSectionOrder: null, // Not needed since we're not calculating orders
                    sections: currentSections,
                    onSave: performSave // Pass save function to be called on drag/drop and up/down
                });
            }

            LOG('User home sections editor rendered');
        } catch (error) {
            ERR('Error rendering user home sections editor:', error);
            container.innerHTML = '<div class="listItemBodyText secondary">Error loading editor. Please refresh the page.</div>';
        }
    }

    // Register onViewPage handler for mypreferenceshome page
    function registerPreferencesPageHandler() {
        if (!window.KefinTweaksUtils || !window.KefinTweaksUtils.onViewPage) {
            setTimeout(registerPreferencesPageHandler, 1000);
            return;
        }

        window.KefinTweaksUtils.onViewPage(async (view, element, hash) => {
            LOG('Preferences home page detected');

            let form = null;
            for (let attempt = 0; attempt < 20; attempt++) {
                form = document.querySelector('.libraryPage:not(.hide) .homeScreenSettingsContainer > form');
                if (form && form.firstChild) break;
                await delay(150);
            }

            if (!form || !form.firstChild) {
                WARN('Home settings form not ready');
                return;
            }

            if (form.dataset.kefinNativeSaveHook !== 'true') {
                form.dataset.kefinNativeSaveHook = 'true';
                form.addEventListener('submit', () => {
                    armNativeHomeSaveKefinMerge({
                        getSections: () => activeUserHomeEditorSections
                    });
                });
            }

            if (form.querySelector('#kefin-user-home-sections-editor')) {
                return;
            }

            const editorContainer = document.createElement('div');
            editorContainer.id = 'kefin-user-home-sections-editor';
            form.appendChild(editorContainer);
            await renderUserHomeSectionsEditor(editorContainer);
        }, {
            pages: ['mypreferenceshome', 'userpreferences']
        });

        LOG('Registered preferences page handler');
    }

    // Initialize
    registerPreferencesPageHandler();

    // Expose render function globally
    window.KefinUserHomeScreenConfig = {
        renderUserHomeSectionsEditor,
        parseKefinTweaksHomeScreen,
        parseSectionPrefString,
        serializeSectionPref,
        getStoredSectionPrefId,
        upsertSectionPref,
        removeSectionPref,
        applyUserSectionOverrides,
        buildPinnedSectionConfigs,
        saveKefinTweaksHomeScreen,
        saveKefinTweaksHomeScreenAndSyncNative,
        loadKefinTweaksHomeScreenFromDisplayPrefs,
        createEmptyHomeScreen,
        parsePinnedListString,
        serializePinnedList,
        parsePinnedParentString,
        serializePinnedParent,
        buildPinnedParentQueryOptions,
        buildPinnedParentViewMoreUrl,
        getPinnedListSectionId,
        getPinnedParentSectionId,
        getServerSectionDefaults,
        saveSectionItemsLayout,
        saveSectionUseGaplessCards,
        loadSectionItemsLayout,
        saveSectionGridExpanded,
        isHomeScreenSection,
        parseKefinTweaksSectionState,
        saveKefinTweaksSectionState,
        createEmptySectionState,
        normalizeItemsLayout,
        normalizeRenderMode,
        resolveRenderMode,
        DEFAULT_PINNED_LIST_NAME,
        PINNED_DEFAULT_ORDER,
        homeScreenToLegacyArray,
        getConfig,
        resolvePreferencesTargetUserId,
        enableJellyfinSectionsFromKefin,
        syncNativeHomeSectionsFromKefin,
        syncKefinEnabledFromNativeHomeSections,
        resolvePairNativeHomeSections,
        getServerPairNativeHomeSectionsDefault,
        buildHomesectionSlotsFromKefin,
        getSectionJellyfinIds,
        sectionMatchesNativeType,
        resolveSectionJellyfinId,
        resolveHomesectionValue,
        DEFAULT_NATIVE_HOME_SECTIONS,
        updateUserHomeScreenConfiguration,
        updateUserHomeScreenSectionConfiguration
    };

    LOG('User Home Screen Configuration loaded');

})();
