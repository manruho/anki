import { hasPendingCollectionWork, hasUnsavedCollectionChanges } from "@generated/post";
import { collectionRoot, collectionSentinelKey } from "./profile-storage";

const appPath = new URL(".", document.baseURI).pathname;
const localeKey = "anki-web-locale:" + appPath;
const profilesKey = "anki-web-profiles:" + appPath;
const tabProfileKey = "anki-web-tab-profile:" + appPath;
const locales = [
    "af", "ar", "be", "bg", "br", "ca", "cs", "da", "de", "el", "en", "en-GB", "eo", "es", "et", "eu", "fa",
    "fi", "fr", "ga-IE", "gl", "he", "hi-IN", "hr", "hu", "hy-AM", "id", "it", "ja", "jbo", "kab", "kk", "km",
    "ko", "la", "lv", "ml", "mn", "mr", "ms", "nb-NO", "nl", "oc", "or", "pl", "pt-BR", "pt-PT", "ro", "ru",
    "sat", "si", "sk", "sl", "sr", "sv-SE", "th", "tl", "tr", "tzm-MA", "ug", "uk", "ur", "uz", "vi", "yi",
    "zh-CN", "zh-TW",
];
export const browserLocales = locales.map((id) => ({
    id,
    name: new Intl.DisplayNames([id], { type: "language" }).of(id) ?? id,
}));

export function selectedLocale(): string {
    try {
        const locale = localStorage.getItem(localeKey);
        if (locale && locales.includes(locale)) return locale;
    } catch {
        // Fall back to the browser's preferred languages.
    }
    return "";
}

export function selectLocale(locale: string): void {
    requireIdleCollection();
    if (locale) localStorage.setItem(localeKey, locale);
    else localStorage.removeItem(localeKey);
    location.reload();
}

interface Profile {
    id: string;
    name: string;
}

interface ProfileSettings {
    activeId: string;
    profiles: Profile[];
    defaultName?: string;
}

const defaultProfile = { id: "", name: "Default" };

function profileList(settings: ProfileSettings): Profile[] {
    return [{ ...defaultProfile, name: settings.defaultName ?? defaultProfile.name }, ...settings.profiles];
}

export function listProfiles(): Profile[] {
    return profileList(readProfiles());
}

function readProfiles(): ProfileSettings {
    try {
        const raw = localStorage.getItem(profilesKey);
        if (raw) {
            const saved: ProfileSettings = JSON.parse(raw);
            const profiles = saved.profiles.filter((profile) =>
                typeof profile?.id === "string" && /^[a-f0-9-]{36}$/.test(profile.id) &&
                typeof profile.name === "string" && profile.name.trim().length > 0);
            const activeId = profiles.some(({ id }) => id === saved.activeId) ? saved.activeId : defaultProfile.id;
            const defaultName = typeof saved.defaultName === "string" ? saved.defaultName.trim() || undefined : undefined;
            return { activeId, profiles, defaultName };
        }
    } catch {
        // The original collection is still reachable if profile storage is unavailable.
    }
    return { activeId: defaultProfile.id, profiles: [] };
}

function openProfile(settings: ProfileSettings): void {
    requireIdleCollection();
    saveProfiles(settings);
    sessionStorage.setItem(tabProfileKey, settings.activeId);
    history.replaceState(history.state, "", "#study");
    location.reload();
}

function saveProfiles(settings: ProfileSettings): void {
    localStorage.setItem(profilesKey, JSON.stringify(settings));
}

function requireIdleCollection(): void {
    if (hasPendingCollectionWork()) {
        throw new Error("Wait for the collection operation to finish, then try again.");
    }
    if (hasUnsavedCollectionChanges()) {
        throw new Error("Retry saving the collection before changing language or profile.");
    }
}

function readTabProfile(): string {
    const { activeId, profiles } = readProfiles();
    try {
        const id = sessionStorage.getItem(tabProfileKey);
        if (id !== null && (id === defaultProfile.id || profiles.some((profile) => profile.id === id))) return id;
        sessionStorage.setItem(tabProfileKey, activeId);
    } catch {
        // Fall back to the last selected profile when tab storage is unavailable.
    }
    return activeId;
}

export const activeProfileId = readTabProfile();

export function selectProfile(id: string): void {
    const settings = readProfiles();
    if (id !== defaultProfile.id && !settings.profiles.some((profile) => profile.id === id)) {
        throw new Error("Requested profile does not exist.");
    }
    openProfile({ ...settings, activeId: id });
}

export function addProfile(name: string): void {
    const settings = readProfiles();
    name = name.trim();
    if (!name) return;
    if (profileList(settings).some((profile) => profile.name === name)) {
        throw new Error("A profile with that name already exists.");
    }
    const profile = { id: crypto.randomUUID(), name };
    openProfile({ ...settings, activeId: profile.id, profiles: [...settings.profiles, profile] });
}

export function renameProfile(id: string, name: string): void {
    requireIdleCollection();
    const settings = readProfiles();
    const profiles = profileList(settings);
    if (!profiles.some((profile) => profile.id === id)) throw new Error("Requested profile does not exist.");
    name = name.trim();
    if (!name) return;
    if (profiles.some((profile) => profile.id !== id && profile.name === name)) {
        throw new Error("A profile with that name already exists.");
    }
    if (id === defaultProfile.id) settings.defaultName = name;
    else settings.profiles = settings.profiles.map((profile) => profile.id === id ? { id, name } : profile);
    saveProfiles(settings);
}

export async function deleteProfile(id: string): Promise<void> {
    requireIdleCollection();
    if (id === defaultProfile.id || id === activeProfileId) {
        throw new Error("The original or active profile cannot be deleted.");
    }
    const root = collectionRoot(appPath, id);
    await navigator.locks.request(root, { ifAvailable: true }, async (lock) => {
        if (!lock) throw new Error("The collection is open in another tab. Close that tab and try again.");
        requireIdleCollection();
        if (!readProfiles().profiles.some((profile) => profile.id === id)) {
            throw new Error("Requested profile does not exist.");
        }
        await new Promise<void>((resolve, reject) => {
            const request = indexedDB.deleteDatabase(root);
            request.onsuccess = () => resolve();
            request.onerror = () => reject(request.error);
        });
        const settings = readProfiles();
        settings.profiles = settings.profiles.filter((profile) => profile.id !== id);
        if (settings.activeId === id) settings.activeId = defaultProfile.id;
        saveProfiles(settings);
        localStorage.removeItem(collectionSentinelKey(appPath, id));
    });
}
