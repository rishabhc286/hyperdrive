package com.hyperdrive.agent.vfs;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Batch 10.6: file metadata the backend returned very recently, reused by {@link VfsReadService#open}
 * so that opening a file the drive just listed doesn't wait for another backend round trip.
 *
 * <ul>
 *   <li>Memory only. Keyed by mount generation, account and provider file id; an entry is only ever
 *       used by the mount generation (and so the metadata grant, i.e. the user) that fetched it.</li>
 *   <li>Lives at most {@link #TTL} (the VFS's own directory snapshot lifetime): the size the VFS
 *       expects at open comes from a listing at most that old anyway.</li>
 *   <li>Only complete entries are kept: ordinary downloadable files with a size and, for Dropbox, a
 *       revision. Anything else falls back to the backend lookup (unchanged Batch 9 behavior).</li>
 *   <li>Dropped on unmount, a new mount, disconnect of the account, and for one file when a read of it
 *       reports {@code file_changed}. Reuse never loosens version safety: Dropbox handles stay pinned
 *       to the revision (proven per response), Google reads still check the size per request.</li>
 * </ul>
 */
final class RecentMetadata {

    static final Duration TTL = Duration.ofSeconds(30);
    static final int MAX_ENTRIES = 20_000;

    private record Key(long generation, UUID accountId, String fileId) {
    }

    /** {@code tailHint}: Batch 10.7, the listed name had an MP4-family extension (the name is not kept). */
    private record Item(MetadataSource.FileMeta meta, Instant expiresAt, boolean tailHint) {
    }

    /** MP4 family: the index ("moov") is often at the end of the file. */
    static boolean mp4Family(String name) {
        if (name == null) {
            return false;
        }
        String n = name.toLowerCase(java.util.Locale.ROOT);
        return n.endsWith(".mp4") || n.endsWith(".m4v") || n.endsWith(".mov");
    }

    private final Clock clock;
    private final Map<Key, Item> items = new LinkedHashMap<>();
    /** Account providers learned from the accounts listing of each generation. */
    private final Map<Key, String> providers = new LinkedHashMap<>();
    private long generation = -1;
    final AtomicLong reused = new AtomicLong();
    final AtomicLong lookups = new AtomicLong();

    RecentMetadata(Clock clock) {
        this.clock = clock;
    }

    /** From {@code GET /api/v1/vfs/accounts}: which provider each account of this mount uses. */
    synchronized void accounts(long gen, Iterable<MetadataSource.Account> accounts) {
        if (!adopt(gen)) {
            return;
        }
        for (MetadataSource.Account a : accounts) {
            providers.put(new Key(gen, a.id(), ""), a.provider());
        }
    }

    /** From a directory listing page (only entries that carry everything an open needs). */
    synchronized void listed(long gen, UUID accountId, Iterable<MetadataSource.Entry> entries) {
        if (!adopt(gen)) {
            return;
        }
        String provider = providers.get(new Key(gen, accountId, ""));
        if (provider == null) {
            return; // provider unknown for this generation: never guess
        }
        for (MetadataSource.Entry e : entries) {
            if (e.canDownload() == null) {
                continue; // older backend without the open fields: nothing to reuse
            }
            put(gen, accountId, new MetadataSource.FileMeta(e.id(), provider, e.kind(), e.sizeBytes(), e.providerRevision(),
                    e.canDownload(), e.modifiedAt()), mp4Family(e.name()));
        }
    }

    /** From the backend's single-file lookup (a later open of the same file reuses it). */
    synchronized void fetched(long gen, UUID accountId, MetadataSource.FileMeta meta) {
        if (adopt(gen)) {
            Item old = items.get(new Key(gen, accountId, meta.id()));
            put(gen, accountId, meta, old != null && old.tailHint); // keep what the listing said about the type
        }
    }

    /** A recent, complete entry or null. */
    synchronized MetadataSource.FileMeta get(long gen, UUID accountId, String fileId) {
        if (gen != generation) {
            return null;
        }
        Key key = new Key(gen, accountId, fileId);
        Item item = items.get(key);
        if (item == null) {
            return null;
        }
        if (!clock.instant().isBefore(item.expiresAt)) {
            items.remove(key);
            return null;
        }
        reused.incrementAndGet();
        return item.meta;
    }

    /** Batch 10.7: whether this mount's recent listing showed the file as an MP4-family video. */
    synchronized boolean tailHint(long gen, UUID accountId, String fileId) {
        Item item = gen == generation ? items.get(new Key(gen, accountId, fileId)) : null;
        return item != null && item.tailHint && clock.instant().isBefore(item.expiresAt);
    }

    synchronized void forget(long gen, UUID accountId, String fileId) {
        items.remove(new Key(gen, accountId, fileId));
    }

    synchronized void forgetAccount(UUID accountId) {
        items.keySet().removeIf(k -> k.accountId.equals(accountId));
        providers.keySet().removeIf(k -> k.accountId.equals(accountId));
    }

    synchronized void clear() {
        items.clear();
        providers.clear();
    }

    synchronized int size() {
        return items.size();
    }

    private void put(long gen, UUID accountId, MetadataSource.FileMeta m, boolean tailHint) {
        if (m == null || m.id() == null || !"FILE".equals(m.kind()) || !m.canDownload() || m.sizeBytes() == null
                || m.sizeBytes() < 0 || ("DROPBOX".equals(m.provider()) && m.providerRevision() == null)) {
            return;
        }
        if (!"DROPBOX".equals(m.provider()) && !"GOOGLE_DRIVE".equals(m.provider())) {
            return;
        }
        Key key = new Key(gen, accountId, m.id());
        items.remove(key); // re-insert: newest last
        items.put(key, new Item(m, clock.instant().plus(TTL), tailHint));
        if (items.size() > MAX_ENTRIES) {
            Instant now = clock.instant();
            items.values().removeIf(i -> !now.isBefore(i.expiresAt));
            Iterator<Key> oldest = items.keySet().iterator();
            while (items.size() > MAX_ENTRIES && oldest.hasNext()) {
                oldest.next();
                oldest.remove();
            }
        }
    }

    /** A new mount generation: everything of older generations goes; a late answer of an older one is ignored. */
    private boolean adopt(long gen) {
        if (gen < generation) {
            return false;
        }
        if (gen > generation) {
            items.clear();
            providers.clear();
            generation = gen;
        }
        return true;
    }

    @Override
    public String toString() {
        return "RecentMetadata[size=" + size() + "]";
    }
}
