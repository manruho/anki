export function collectionRoot(scope: string, profileId: string): string {
    const root = "/anki-" + encodeURIComponent(scope);
    return profileId ? `${root}-profile-${profileId}` : root;
}

export function collectionSentinelKey(scope: string, profileId?: string): string {
    return `anki:collection-meta:${scope}${profileId ? `:${profileId}` : ""}`;
}
